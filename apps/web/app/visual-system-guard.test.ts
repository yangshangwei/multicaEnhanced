// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Static design-system guardrails for Web and Desktop product UI.
 *
 * Tailwind scans `.ts` files under `apps/web` just like application code, so
 * banned utility names must NEVER appear as contiguous literals in this file
 * (including in comments or test fixtures). Build every banned class string
 * and regex fragment dynamically at runtime so Tailwind never emits dead CSS
 * for classes this suite forbids.
 */

const repoRoot = resolve(process.cwd(), "../..");
const scanRoots = ["packages/ui", "packages/views", "apps/web", "apps/desktop/src"];
const skipDirs = new Set(["node_modules", ".next", "dist", "out", "build", ".turbo"]);

const SHADOW_TOKENS = ["surface", "menu", "floating"] as const;
const Z_TOKENS = [
  "sticky",
  "header",
  "sidebar",
  "floating",
  "modal",
  "popover",
  "tooltip",
  "toast",
] as const;

// ── shared scanning helpers ────────────────────────────────────────────────

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => "\n".repeat((block.match(/\n/g) ?? []).length))
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function collectFiles(
  dir: string,
  extensions: readonly string[],
  found: string[] = [],
): string[] {
  for (const entry of readdirSync(dir)) {
    if (skipDirs.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      collectFiles(path, extensions, found);
      continue;
    }
    if (!extensions.some((ext) => entry.endsWith(ext))) continue;
    if (/\.test\.tsx?$/.test(entry)) continue;
    found.push(path);
  }
  return found;
}

interface CachedFile {
  rel: string;
  ext: ".ts" | ".tsx" | ".css";
  source: string;
}

let cachedRepoFiles: CachedFile[] | null = null;

function getRepoFiles(): CachedFile[] {
  if (cachedRepoFiles) return cachedRepoFiles;
  const files: CachedFile[] = [];
  for (const root of scanRoots) {
    for (const path of collectFiles(resolve(repoRoot, root), [".ts", ".tsx", ".css"])) {
      const ext = path.endsWith(".tsx") ? ".tsx" : path.endsWith(".css") ? ".css" : ".ts";
      files.push({
        rel: relative(repoRoot, path),
        ext,
        source: readFileSync(path, "utf8"),
      });
    }
  }
  cachedRepoFiles = files;
  return files;
}

const lineOf = (source: string, index: number) =>
  source.slice(0, index).split("\n").length;

/** Walks to the `)` matching the `(` at `open`, or -1 if unbalanced. */
function matchingParen(source: string, open: number): number {
  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const classLiteral = /"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`/gs;

/**
 * One element's worth of classes: a whole `cn(...)` call, or a string/template
 * literal that is not already inside one.
 */
function classExpressions(source: string): { start: number; end: number }[] {
  const units: { start: number; end: number }[] = [];
  const calls: [number, number][] = [];

  for (const call of source.matchAll(/\bcn\(/g)) {
    const open = call.index + call[0].length - 1;
    const close = matchingParen(source, open);
    if (close < 0) continue;
    if (calls.some(([s, e]) => call.index >= s && close <= e)) continue;
    calls.push([call.index, close]);
    units.push({ start: call.index, end: close + 1 });
  }

  for (const literal of source.matchAll(classLiteral)) {
    if (calls.some(([s, e]) => literal.index >= s && literal.index < e)) continue;
    units.push({ start: literal.index, end: literal.index + literal[0].length });
  }

  return units;
}

/**
 * Finds the closing `>` of a JSX opening tag starting at `tagStart` (`<tag...`).
 * Handles `{...}` attribute expressions (including `=>` and nested strings) so
 * arrow functions or comparisons inside props do not prematurely terminate the tag.
 */
function findJsxOpeningTagEnd(
  source: string,
  tagStart: number,
): { end: number; selfClosing: boolean } | null {
  let braceDepth = 0;
  let quote: '"' | "'" | "`" | null = null;

  for (let i = tagStart + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      continue;
    }
    if (braceDepth === 0) {
      if (ch === "/" && source[i + 1] === ">") {
        return { end: i + 1, selfClosing: true };
      }
      if (ch === ">") {
        return { end: i, selfClosing: false };
      }
    }
  }
  return null;
}

const ariaHiddenAttr = /\baria-hidden\b(?!\s*=\s*(?:"false"|'false'|\{\s*false\s*\}))/;

/**
 * Returns the enclosing JSX opening tag slice if `pos` sits inside one, or null.
 */
function enclosingJsxOpeningTag(source: string, pos: number, endPos: number): string | null {
  let searchFrom = pos;
  while (searchFrom > 0) {
    const lt = source.lastIndexOf("<", searchFrom - 1);
    if (lt < 0) return null;
    if (!/^<[A-Za-z]/.test(source.slice(lt, lt + 2))) {
      searchFrom = lt;
      continue;
    }
    const tagEnd = findJsxOpeningTagEnd(source, lt);
    if (tagEnd && endPos <= tagEnd.end) {
      return source.slice(lt, tagEnd.end + 1);
    }
    searchFrom = lt;
  }
  return null;
}

// ── 1. Destructive contrast mismatch ───────────────────────────────────────

const destructiveTintRe = new RegExp(
  String.raw`(?<![\w-])(?:[\w:\[\]./-]*:)?` +
    ["bg", "destructive"].join("-") +
    String.raw`/(?:\d+|\[[^\]]+\])`,
);

const standaloneDestructiveTextRe = new RegExp(
  String.raw`(?<![\w-])(?:[\w:\[\]./-]*:)?` +
    ["text", "destructive"].join("-") +
    String.raw`(?!-foreground)\b`,
);

const destructiveTintPrefix = `${["bg", "destructive"].join("-")}/`;

function findDestructiveContrastMismatch(source: string): { line: number; found: string }[] {
  if (!source.includes(destructiveTintPrefix)) return [];
  const stripped = stripComments(source);
  const violations: { line: number; found: string }[] = [];

  for (const unit of classExpressions(stripped)) {
    const text = stripped.slice(unit.start, unit.end);
    if (!destructiveTintRe.test(text)) continue;
    const textMatch = standaloneDestructiveTextRe.exec(text);
    if (!textMatch) continue;
    violations.push({
      line: lineOf(stripped, unit.start + textMatch.index),
      found: textMatch[0],
    });
  }

  return violations;
}

// ── 2. Hardcoded Tailwind palette colors ───────────────────────────────────

const colorUtilities = ["text", "bg", "border", "ring", "fill", "stroke"];
const paletteFamilies = [
  "red",
  "green",
  "blue",
  "amber",
  "yellow",
  "emerald",
  "indigo",
  "violet",
  "purple",
  "pink",
  "rose",
  "orange",
  "cyan",
  "teal",
  "sky",
  "lime",
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
];

const hardcodedPaletteRe = new RegExp(
  String.raw`(?<![\w-])(?:${colorUtilities.join("|")})-(?:${paletteFamilies.join("|")})-\d+\b`,
  "g",
);

function findHardcodedPaletteColors(source: string): { line: number; found: string }[] {
  const stripped = stripComments(source);
  const violations: { line: number; found: string }[] = [];

  for (const match of stripped.matchAll(hardcodedPaletteRe)) {
    violations.push({
      line: lineOf(stripped, match.index),
      found: match[0],
    });
  }

  return violations;
}

// ── 3. Faint-foreground text misuse ────────────────────────────────────────

const faintToken = ["text", "faint", "foreground"].join("-");
const placeholderFaintRe = new RegExp(
  String.raw`(?<![\w-])placeholder:` + faintToken + String.raw`\b`,
  "g",
);
const faintClassTokenRe = new RegExp(String.raw`(?<![\w-])` + faintToken + String.raw`(?![\w-])`);
const textTagOpenRe = /<(p|span|label|td|th|h[1-6])(?=\s|>)/g;
const decorativeGlyphOnlyRe =
  /^(?:[—–\-·•/\\|→←↑↓›‹»«⋯….,:;+*×\u00b7\u2014\u2013\u2022\u2026\u22ef\s]|&(?:mdash|ndash|middot|bull|rsaquo|lsaquo|hellip);)+$/;

function findMatchingClosingTag(source: string, tagName: string, searchStart: number): number {
  const tagRe = new RegExp(String.raw`<(/?)${tagName}(?=\s|>|/)`, "g");
  tagRe.lastIndex = searchStart;
  let depth = 1;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(source)) !== null) {
    if (match[1] === "/") {
      depth -= 1;
      if (depth === 0) return match.index;
      continue;
    }
    const nestedEnd = findJsxOpeningTagEnd(source, match.index);
    if (!nestedEnd) return -1;
    if (!nestedEnd.selfClosing) depth += 1;
    tagRe.lastIndex = nestedEnd.end + 1;
  }

  return -1;
}

function isIconOnlyJsx(inner: string): boolean {
  let cursor = 0;
  let sawIcon = false;
  while (cursor < inner.length) {
    while (cursor < inner.length && /\s/.test(inner[cursor]!)) cursor += 1;
    if (cursor >= inner.length) break;
    if (inner[cursor] !== "<" || !/^<[A-Z]/.test(inner.slice(cursor, cursor + 2))) {
      return false;
    }
    const end = findJsxOpeningTagEnd(inner, cursor);
    if (!end || !end.selfClosing) return false;
    sawIcon = true;
    cursor = end.end + 1;
  }
  return sawIcon;
}

function isNonReadableFaintContent(inner: string): boolean {
  const trimmed = inner.trim();
  if (!trimmed) return true;

  // Bare decorative glyph or quoted literal expression like {"—"} or {'·'}.
  const literalGlyph = /^(?:\{\s*["']([^"']*)["']\s*\}|([^<{}>]+))$/.exec(trimmed);
  if (literalGlyph) {
    const text = (literalGlyph[1] ?? literalGlyph[2] ?? "").trim();
    if (!text || decorativeGlyphOnlyRe.test(text)) return true;
  }

  if (isIconOnlyJsx(trimmed)) return true;
  return false;
}

function findFaintTextMisuse(source: string): { line: number; found: string }[] {
  if (!source.includes(faintToken)) return [];
  const stripped = stripComments(source);
  const violations: { line: number; found: string }[] = [];

  for (const match of stripped.matchAll(placeholderFaintRe)) {
    violations.push({
      line: lineOf(stripped, match.index),
      found: match[0],
    });
  }

  for (const match of stripped.matchAll(textTagOpenRe)) {
    const tagName = match[1]!;
    const tagStart = match.index;
    const tagEnd = findJsxOpeningTagEnd(stripped, tagStart);
    if (!tagEnd || tagEnd.selfClosing) continue;

    const openTag = stripped.slice(tagStart, tagEnd.end + 1);
    if (!faintClassTokenRe.test(openTag)) continue;
    if (ariaHiddenAttr.test(openTag)) continue;

    const closeStart = findMatchingClosingTag(stripped, tagName, tagEnd.end + 1);
    if (closeStart < 0) continue;

    const inner = stripped.slice(tagEnd.end + 1, closeStart);
    if (isNonReadableFaintContent(inner)) continue;

    violations.push({
      line: lineOf(stripped, tagStart),
      found: `<${tagName}> with ${faintToken}`,
    });
  }

  return violations;
}

// ── 4. Hover-only interactive controls ─────────────────────────────────────

const opacityZeroRe = /([\w:[\]./-]*:)?opacity-0\b/g;
const hoverPrefixRe = /(?:^|:)(?:hover|group-hover|peer-hover|focus|active|disabled|aria-|data-|prev-)/;
const groupHoverRevealRe = /(?:[\w:[\]./-]*:)?group-hover(?:\/[\w-]+)?:opacity-100\b/;
const focusRevealRe =
  /(?:[\w:[\]./-]*:)?(?:group-focus(?:-within|-visible)?(?:\/[\w-]+)?|focus-within|focus-visible|focus):opacity-100\b/;

function hasRestingOpacityZero(text: string): boolean {
  for (const match of text.matchAll(opacityZeroRe)) {
    const prefix = match[1] ?? "";
    if (!hoverPrefixRe.test(prefix)) return true;
  }
  return false;
}

function findHoverOnlyInteractiveControls(source: string): { line: number; found: string }[] {
  if (!source.includes("group-hover")) return [];
  const stripped = stripComments(source);
  const violations: { line: number; found: string }[] = [];

  for (const unit of classExpressions(stripped)) {
    const text = stripped.slice(unit.start, unit.end);
    if (!hasRestingOpacityZero(text)) continue;
    const hoverMatch = groupHoverRevealRe.exec(text);
    if (!hoverMatch) continue;
    if (focusRevealRe.test(text)) continue;

    const openTag = enclosingJsxOpeningTag(stripped, unit.start, unit.end);
    if (openTag && ariaHiddenAttr.test(openTag)) continue;

    violations.push({
      line: lineOf(stripped, unit.start + hoverMatch.index),
      found: hoverMatch[0],
    });
  }

  return violations;
}

// ── 5. Reduced-motion CSS helpers ──────────────────────────────────────────

function extractReducedMotionBlocks(css: string): string[] {
  const stripped = stripComments(css);
  const blocks: string[] = [];
  const mediaRe = /@media[^{]*prefers-reduced-motion\s*:\s*reduce[^{]*\{/g;

  for (const match of stripped.matchAll(mediaRe)) {
    const openBrace = match.index + match[0].length - 1;
    let depth = 0;
    for (let i = openBrace; i < stripped.length; i += 1) {
      if (stripped[i] === "{") depth += 1;
      else if (stripped[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          blocks.push(stripped.slice(openBrace + 1, i));
          break;
        }
      }
    }
  }

  return blocks;
}

function hasKeyframesWithoutReducedMotion(css: string): boolean {
  const stripped = stripComments(css);
  if (!/@keyframes\b/.test(stripped)) return false;
  return !/prefers-reduced-motion\b/.test(stripped);
}

// ── 6. Retired bottom-right chat launcher clearance tokens/utilities ───────

const retiredLauncherTokens = [
  `--${["chat", "launcher", "clearance"].join("-")}`,
  `--${["chat", "launcher", "size"].join("-")}`,
  `--${["chat", "launcher", "inset"].join("-")}`,
  ["pe", "chat", "launcher"].join("-"),
  ["pb", "chat", "launcher"].join("-"),
  ["above", "chat", "launcher"].join("-"),
] as const;

const retiredLauncherRe = new RegExp(
  String.raw`(?:(?<![\w-])(?:${retiredLauncherTokens
    .slice(3)
    .join("|")})(?![\w-])|${retiredLauncherTokens.slice(0, 3).join("|")}(?![\w-]))`,
  "g",
);

function findRetiredLauncherClearance(source: string): { line: number; found: string }[] {
  const stripped = stripComments(source);
  const violations: { line: number; found: string }[] = [];

  for (const match of stripped.matchAll(retiredLauncherRe)) {
    violations.push({
      line: lineOf(stripped, match.index),
      found: match[0],
    });
  }

  return violations;
}

// ── the contract ───────────────────────────────────────────────────────────

describe("visual system guards", () => {
  describe("1. destructive contrast mismatch", () => {
    const tintBg = `${["bg", "destructive"].join("-")}/10`;
    const badText = ["text", "destructive"].join("-");
    const goodText = ["text", "destructive", "foreground"].join("-");

    describe("the detector itself", () => {
      it.each([
        ["same string literal", `<span className="${tintBg} ${badText}" />`],
        ["split cn() arguments", `<div className={cn("${tintBg}", "${badText}")} />`],
        ["hover destructive pair", `<button className="hover:${tintBg} hover:${badText}" />`],
      ])("catches %s", (_shape, source) => {
        expect(findDestructiveContrastMismatch(source).length).toBeGreaterThan(0);
      });

      it.each([
        ["destructive-foreground on tint", `<span className="${tintBg} ${goodText}" />`],
        ["hover destructive-foreground on tint", `<button className="hover:${tintBg} hover:${goodText}" />`],
        ["solid destructive button with white text", `<button className="bg-destructive text-white hover:${["bg", "destructive"].join("-")}/90" />`],
        ["destructive text alone on neutral surface", `<p className="${badText}">Error</p>`],
        ["comment mentioning old classes", `// replaced ${tintBg} ${badText}\nconst x = 1;`],
      ])("leaves %s alone", (_shape, source) => {
        expect(findDestructiveContrastMismatch(source)).toEqual([]);
      });
    });

    it("product UI pairs every tinted destructive surface with destructive-foreground", () => {
      const violations: string[] = [];
      for (const file of getRepoFiles()) {
        if (file.ext === ".css") continue;
        for (const { line, found } of findDestructiveContrastMismatch(file.source)) {
          violations.push(
            `${file.rel}:${line}  ${found}  (use ${goodText} on tinted destructive fills)`,
          );
        }
      }

      expect(
        violations,
        `Destructive contrast mismatches:\n${violations.join("\n")}`,
      ).toEqual([]);
    });
  });

  describe("2. hardcoded Tailwind palette colors", () => {
    describe("the detector itself", () => {
      it.each([
        ["bg palette utility", `<span className="${"bg"}-${"amber"}-500" />`],
        ["text palette utility with dark variant", `<span className="dark:${"text"}-${"emerald"}-400" />`],
        ["border palette utility", `<div className="${"border"}-${"red"}-500/30" />`],
        ["fill palette utility", `<svg className="${"fill"}-${"sky"}-500" />`],
      ])("catches %s", (_shape, source) => {
        expect(findHardcodedPaletteColors(source).length).toBeGreaterThan(0);
      });

      it.each([
        ["semantic status tokens", `<span className="bg-success/10 text-success-foreground border-warning/20" />`],
        ["skill category tokens", `<span className="bg-skill-research/12 text-skill-research" />`],
        ["CSS variable reference", `<span className="bg-[var(--find-match)] text-[var(--find-match-foreground)]" />`],
        ["comment mentioning old palette", `// migrated from ${"bg"}-${"emerald"}-500\nconst x = 1;`],
      ])("leaves %s alone", (_shape, source) => {
        expect(findHardcodedPaletteColors(source)).toEqual([]);
      });
    });

    it("product UI uses semantic tokens instead of hardcoded Tailwind palette colors", () => {
      const violations: string[] = [];
      for (const file of getRepoFiles()) {
        for (const { line, found } of findHardcodedPaletteColors(file.source)) {
          violations.push(
            `${file.rel}:${line}  ${found}  (use semantic status, neutral, brand, or skill tokens)`,
          );
        }
      }

      expect(
        violations,
        `Hardcoded Tailwind palette colors:\n${violations.join("\n")}`,
      ).toEqual([]);
    });
  });

  describe("3. faint-foreground text misuse", () => {
    const placeholderBad = `placeholder:${faintToken}`;

    describe("the detector itself", () => {
      it.each([
        ["placeholder with faint foreground", `<input className="text-body ${placeholderBad}" />`],
        ["paragraph with readable text", `<p className="text-caption ${faintToken}">No description</p>`],
        ["span with dynamic text expression", `<span className="${faintToken}">{count}</span>`],
        ["heading with faint foreground", `<h3 className="text-micro ${faintToken}">Section</h3>`],
        [
          "multiline cn() paragraph with readable text",
          `<p\n  className={cn(\n    "text-caption",\n    empty ? "${faintToken}" : "text-muted-foreground",\n  )}\n>\n  {summary}\n</p>`,
        ],
      ])("catches %s", (_shape, source) => {
        expect(findFaintTextMisuse(source).length).toBeGreaterThan(0);
      });

      it.each([
        ["em-dash empty cell marker", `<span className="text-caption ${faintToken}">—</span>`],
        ["middle-dot separator", `<span className="${faintToken}">·</span>`],
        ["slash separator", `<span className="${faintToken}">/</span>`],
        ["ellipsis glyph", `<span className="${faintToken}">⋯</span>`],
        ["aria-hidden decorative text", `<span aria-hidden="true" className="${faintToken}">{lineNumbers}</span>`],
        ["boolean aria-hidden span", `<span aria-hidden className="${faintToken}">01</span>`],
        ["icon component directly", `<ChevronRight className="size-4 ${faintToken}" />`],
        ["span wrapping icon only", `<span className="${faintToken}"><ChevronRight className="size-3" /></span>`],
      ])("leaves %s alone", (_shape, source) => {
        expect(findFaintTextMisuse(source)).toEqual([]);
      });
    });

    it("product UI reserves faint-foreground for icons and decorative glyphs, not readable text", () => {
      const violations: string[] = [];
      for (const file of getRepoFiles()) {
        if (file.ext === ".css") continue;
        for (const { line, found } of findFaintTextMisuse(file.source)) {
          violations.push(
            `${file.rel}:${line}  ${found}  (use text-muted-foreground for readable text)`,
          );
        }
      }

      expect(
        violations,
        `Readable text using faint-foreground:\n${violations.join("\n")}`,
      ).toEqual([]);
    });
  });

  describe("4. hover-only interactive controls", () => {
    const hoverReveal = `${"group"}-${"hover"}:opacity-100`;
    const namedHoverReveal = `${"group"}-${"hover"}/row:opacity-100`;

    describe("the detector itself", () => {
      it.each([
        ["plain hover-only button", `<button className="opacity-0 ${hoverReveal}">Edit</button>`],
        ["named group hover-only toolbar", `<div className={cn("opacity-0", "${namedHoverReveal}")}><button /></div>`],
        ["responsive hover-only control", `<button className="md:opacity-0 md:${hoverReveal}">Act</button>`],
      ])("catches %s", (_shape, source) => {
        expect(findHoverOnlyInteractiveControls(source).length).toBeGreaterThan(0);
      });

      it.each([
        ["group-focus-within paired", `<button className="opacity-0 ${hoverReveal} group-focus-within:opacity-100" />`],
        ["named group-focus-within paired", `<div className="opacity-0 ${namedHoverReveal} group-focus-within/row:opacity-100" />`],
        ["focus-visible paired", `<button className="opacity-0 ${hoverReveal} focus-visible:opacity-100" />`],
        ["focus-within paired", `<div className="opacity-0 ${hoverReveal} focus-within:opacity-100" />`],
        ["group-focus paired", `<span className="opacity-0 ${namedHoverReveal} group-focus/row:opacity-100" />`],
        ["aria-hidden decorative hover highlight", `<span aria-hidden className="pointer-events-none opacity-0 ${namedHoverReveal}" />`],
        ["aria-hidden true after className", `<span className="opacity-0 ${hoverReveal}" aria-hidden="true" />`],
      ])("leaves %s alone", (_shape, source) => {
        expect(findHoverOnlyInteractiveControls(source)).toEqual([]);
      });
    });

    it("every hover-revealed interactive control also reveals on keyboard focus", () => {
      const violations: string[] = [];
      for (const file of getRepoFiles()) {
        if (file.ext === ".css") continue;
        for (const { line, found } of findHoverOnlyInteractiveControls(file.source)) {
          violations.push(
            `${file.rel}:${line}  ${found}  (pair with group-focus-within / focus-within / focus-visible:opacity-100)`,
          );
        }
      }

      expect(
        violations,
        `Hover-only interactive controls missing keyboard focus reveal:\n${violations.join("\n")}`,
      ).toEqual([]);
    });
  });

  describe("5. tokens and reduced-motion completeness", () => {
    describe("the detector itself", () => {
      it("catches CSS with @keyframes but no prefers-reduced-motion block", () => {
        const css = `@keyframes pulse-demo { from { opacity: 0; } to { opacity: 1; } }`;
        expect(hasKeyframesWithoutReducedMotion(css)).toBe(true);
      });

      it("leaves CSS with matching prefers-reduced-motion alone", () => {
        const css = `
          @keyframes pulse-demo { from { opacity: 0; } to { opacity: 1; } }
          @media (prefers-reduced-motion: reduce) { .pulse-demo { animation: none; } }
        `;
        expect(hasKeyframesWithoutReducedMotion(css)).toBe(false);
      });

      it("leaves CSS without @keyframes alone", () => {
        expect(hasKeyframesWithoutReducedMotion(`.card { color: var(--foreground); }`)).toBe(false);
      });

      it("extracts selectors inside prefers-reduced-motion: reduce blocks", () => {
        const css = `
          .animate-in { animation-name: enter; }
          @media (prefers-reduced-motion: reduce) {
            .animate-in, .animate-out { animation: none !important; }
          }
        `;
        const blocks = extractReducedMotionBlocks(css).join("\n");
        expect(blocks).toContain(".animate-in");
        expect(blocks).toContain(".animate-out");
      });
    });

    it("defines every shadow and z-index token in tokens.css and registers them in tailwind-merge", () => {
      const tokens = readFileSync(resolve(repoRoot, "packages/ui/styles/tokens.css"), "utf8");
      const utils = readFileSync(resolve(repoRoot, "packages/ui/lib/utils.ts"), "utf8");

      for (const name of SHADOW_TOKENS) {
        expect(tokens, `--shadow-${name} missing from tokens.css`).toContain(
          `--shadow-${name}: var(--${name}-shadow);`,
        );
        expect(utils, `shadow "${name}" missing from tailwind-merge`).toContain(`"${name}"`);
      }

      for (const name of Z_TOKENS) {
        expect(tokens, `--z-${name} missing from tokens.css`).toMatch(
          new RegExp(String.raw`--z-${name}:\s*\d+;`),
        );
        expect(tokens, `--z-index-${name} missing from tokens.css`).toContain(
          `--z-index-${name}: var(--z-${name});`,
        );
        expect(utils, `z "${name}" missing from tailwind-merge`).toContain(`"${name}"`);
      }

      expect(utils, "shadow classGroup missing in tailwind-merge").toMatch(/\bshadow\s*:\s*\[/);
      expect(utils, "z classGroup missing in tailwind-merge").toMatch(/\bz\s*:\s*\[/);
    });

    it("covers tw-animate-css (.animate-in and .animate-out) under prefers-reduced-motion in base.css", () => {
      const baseCss = readFileSync(resolve(repoRoot, "packages/ui/styles/base.css"), "utf8");
      const reducedMotionBody = extractReducedMotionBlocks(baseCss).join("\n");

      expect(reducedMotionBody, ".animate-in must be covered by prefers-reduced-motion").toContain(
        ".animate-in",
      );
      expect(reducedMotionBody, ".animate-out must be covered by prefers-reduced-motion").toContain(
        ".animate-out",
      );
    });

    it("every CSS file with @keyframes in packages/ui and packages/views has prefers-reduced-motion", () => {
      const violations: string[] = [];
      for (const root of ["packages/ui", "packages/views"]) {
        for (const path of collectFiles(resolve(repoRoot, root), [".css"])) {
          const css = readFileSync(path, "utf8");
          if (hasKeyframesWithoutReducedMotion(css)) {
            violations.push(
              `${relative(repoRoot, path)}  (defines @keyframes without a prefers-reduced-motion rule)`,
            );
          }
        }
      }

      expect(
        violations,
        `CSS animations missing prefers-reduced-motion:\n${violations.join("\n")}`,
      ).toEqual([]);
    });
  });

  describe("6. retired bottom-right chat launcher clearance", () => {
    const clearanceVar = retiredLauncherTokens[0];
    const peUtil = retiredLauncherTokens[3];
    const pbUtil = retiredLauncherTokens[4];
    const aboveUtil = retiredLauncherTokens[5];

    describe("the detector itself", () => {
      it.each([
        ["clearance CSS variable", `<div className="max-w-[calc(100%-var(${clearanceVar}))]" />`],
        ["inline-end clearance utility", `<footer className="${peUtil} py-3" />`],
        ["bottom padding clearance utility", `<div className="max-md:${pbUtil}" />`],
        ["vertical offset clearance utility", `<div className="fixed ${aboveUtil} right-4" />`],
      ])("catches %s", (_shape, source) => {
        expect(findRetiredLauncherClearance(source).length).toBeGreaterThan(0);
      });

      it.each([
        ["standard spacing utilities", `<footer className="px-5 py-3" />`],
        ["data attribute for sidebar rail launcher", `<button data-chat-launcher="" />`],
        ["comment mentioning retired utility", `// removed ${peUtil} and ${clearanceVar}\nconst ok = true;`],
      ])("leaves %s alone", (_shape, source) => {
        expect(findRetiredLauncherClearance(source)).toEqual([]);
      });
    });

    it("product UI has zero bottom-right chat launcher clearance tokens or utilities", () => {
      const violations: string[] = [];
      for (const file of getRepoFiles()) {
        for (const { line, found } of findRetiredLauncherClearance(file.source)) {
          violations.push(
            `${file.rel}:${line}  ${found}  (bottom-right FAB was retired; remove clearance workarounds)`,
          );
        }
      }

      expect(
        violations,
        `Retired chat launcher clearance references:\n${violations.join("\n")}`,
      ).toEqual([]);
    });
  });
});
