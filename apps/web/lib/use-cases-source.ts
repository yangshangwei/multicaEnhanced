import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import GithubSlugger from "github-slugger";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { SupportedLocale } from "@multica/core/i18n";
import { mergeUseCasePagesWithEnglishFallback } from "./use-case-locale-fallback";

// Use-case content uses dot-suffixed MDX files (`<slug>.en.mdx`,
// `<slug>.zh.mdx`). The public route remains prefix-free; request locale is
// resolved through the same cookie/header path as the rest of the web app.
export const i18n = {
  languages: ["en", "zh"] as const,
  defaultLanguage: "en" as const,
};

export type UseCaseLang = (typeof i18n.languages)[number];

export function getUseCaseLangForLocale(locale: SupportedLocale): UseCaseLang {
  if (locale === "zh-Hans") return "zh";
  return "en";
}

// YAML auto-parses bare ISO dates (`updated_at: 2026-05-22`) into Date
// objects, which then fail `z.string()`. Preprocess to normalize Date back
// to a `YYYY-MM-DD` string so authors can write either form.
const dateString = z.preprocess(
  (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v),
  z.string(),
);

export const useCaseFrontmatterSchema = z.looseObject({
  title: z.string(),
  description: z.string().optional(),
  hero_image: z.string(),
  updated_at: dateString,
  category: z.string().optional(),
});

export type UseCaseFrontmatter = z.infer<typeof useCaseFrontmatterSchema>;

const useCaseScreenshotSchema = z.object({
  src: z
    .string()
    .min(1)
    .refine(
      (v) =>
        v.startsWith("/") ||
        v.startsWith("https://") ||
        v.startsWith("http://"),
      "Screenshot src must be a root-relative path or http(s) URL",
    ),
  alt: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  caption: z.string().optional(),
  priority: z.boolean().optional(),
});

export type UseCaseScreenshotProps = z.infer<typeof useCaseScreenshotSchema>;

export type UseCaseTocItem = {
  title: string;
  url: string;
  depth: number;
};

export type UseCaseBodySegment =
  | { type: "markdown"; content: string }
  | { type: "screenshot"; props: UseCaseScreenshotProps };

export type UseCasePageData = UseCaseFrontmatter & {
  body: string;
  toc: UseCaseTocItem[];
};

export type UseCasePage = {
  slugs: string[];
  url: string;
  locale: UseCaseLang;
  data: UseCasePageData;
};

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const FENCE_RE = /^\s*(```+|~~~+)/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const LANG_MDX_FILE_RE = /^(.+)\.(en|zh)\.mdx$/;
const JSX_ATTR_RE =
  /([a-zA-Z_][a-zA-Z0-9_-]*)(?:\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|\{((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^}])*)\}))?/g;

function unescapeQuotedString(value: string): string {
  return value.replace(/\\(["'\\])/g, "$1");
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|~~)(.+?)\1/g, "$2")
    .replace(/(^|\s)\*([^*]+)\*(?=\s|$)/g, "$1$2")
    .trim();
}

export function extractUseCaseToc(markdown: string): UseCaseTocItem[] {
  const slugger = new GithubSlugger();
  const toc: UseCaseTocItem[] = [];
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const char = marker[0]!;
      if (activeFenceChar === null) {
        activeFenceChar = char;
        activeFenceLen = marker.length;
      } else if (char === activeFenceChar && marker.length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      continue;
    }
    if (activeFenceChar !== null) continue;

    const headingMatch = HEADING_RE.exec(line);
    if (!headingMatch) continue;
    const depth = headingMatch[1]!.length;
    const title = stripInlineMarkdown(headingMatch[2]!);
    if (!title) continue;
    toc.push({
      title,
      url: `#${slugger.slug(title)}`,
      depth,
    });
  }

  return toc;
}

function parseScreenshotBlock(block: string): UseCaseScreenshotProps {
  const trimmed = block.trim();
  const inner = trimmed
    .replace(/^<Screenshot\b/, "")
    .replace(/\/\s*>$/, "")
    .trim();

  const raw: Record<string, unknown> = {};
  JSX_ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = JSX_ATTR_RE.exec(inner)) !== null) {
    const name = match[1]!;
    if (match[2] !== undefined) {
      raw[name] = unescapeQuotedString(match[2]);
    } else if (match[3] !== undefined) {
      raw[name] = unescapeQuotedString(match[3]);
    } else if (match[4] !== undefined) {
      const expr = match[4].trim();
      if (expr === "true") {
        raw[name] = true;
      } else if (expr === "false") {
        raw[name] = false;
      } else if (/^-?\d+(?:\.\d+)?$/.test(expr)) {
        raw[name] = Number(expr);
      } else if (
        (expr.startsWith('"') && expr.endsWith('"')) ||
        (expr.startsWith("'") && expr.endsWith("'"))
      ) {
        raw[name] = unescapeQuotedString(expr.slice(1, -1));
      } else {
        raw[name] = expr;
      }
    } else {
      raw[name] = true;
    }
  }

  return useCaseScreenshotSchema.parse(raw);
}

export function splitUseCaseBody(markdown: string): UseCaseBodySegment[] {
  const segments: UseCaseBodySegment[] = [];
  const markdownLines: string[] = [];
  const lines = markdown.split(/\r?\n/);
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  const flushMarkdown = () => {
    const content = markdownLines.join("\n").trim();
    markdownLines.length = 0;
    if (content.length > 0) {
      segments.push({ type: "markdown", content });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const char = marker[0]!;
      if (activeFenceChar === null) {
        activeFenceChar = char;
        activeFenceLen = marker.length;
      } else if (char === activeFenceChar && marker.length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      markdownLines.push(line);
      continue;
    }

    if (activeFenceChar === null && /^\s*<Screenshot\b/.test(line)) {
      const blockLines = [line];
      let closed = /\/\s*>\s*$/.test(line);
      while (!closed && i + 1 < lines.length) {
        i += 1;
        const nextLine = lines[i]!;
        blockLines.push(nextLine);
        if (/\/\s*>\s*$/.test(nextLine)) {
          closed = true;
        }
      }
      if (closed) {
        flushMarkdown();
        segments.push({
          type: "screenshot",
          props: parseScreenshotBlock(blockLines.join("\n")),
        });
        continue;
      }
      markdownLines.push(...blockLines);
      continue;
    }

    markdownLines.push(line);
  }

  flushMarkdown();
  return segments;
}

export function parseUseCaseMdx(raw: string, sourceLabel: string): UseCasePageData {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = FRONTMATTER_RE.exec(normalized);
  if (!match) {
    throw new Error(`Use-case MDX is missing YAML frontmatter: ${sourceLabel}`);
  }

  const parsedYaml = parseYaml(match[1]!);
  const frontmatter = useCaseFrontmatterSchema.parse(parsedYaml);
  const body = normalized.slice(match[0].length).trim();
  const toc = extractUseCaseToc(body);

  return {
    ...frontmatter,
    body,
    toc,
  };
}

function collectMdxFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectMdxFiles(fullPath));
    } else if (entry.isFile() && LANG_MDX_FILE_RE.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

export function loadUseCasesFromDir(
  contentDir: string,
): Record<UseCaseLang, UseCasePage[]> {
  const byLang: Record<UseCaseLang, UseCasePage[]> = {
    en: [],
    zh: [],
  };

  for (const filePath of collectMdxFiles(contentDir)) {
    const relPath = relative(contentDir, filePath);
    const parts = relPath.split(sep);
    const filename = parts.pop()!;
    const match = LANG_MDX_FILE_RE.exec(filename);
    if (!match) continue;

    const baseSlug = match[1]!;
    const lang = match[2]! as UseCaseLang;
    const slugs = [...parts, baseSlug];
    const raw = readFileSync(filePath, "utf8");
    const data = parseUseCaseMdx(raw, relPath);

    byLang[lang].push({
      slugs,
      url: `/usecases/${slugs.join("/")}`,
      locale: lang,
      data,
    });
  }

  return byLang;
}

function resolveUseCasesContentDir(): string {
  const cwdCandidate = resolve(process.cwd(), "content/use-cases");
  if (existsSync(cwdCandidate)) return cwdCandidate;

  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const moduleCandidate = resolve(moduleDir, "../content/use-cases");
  if (existsSync(moduleCandidate)) return moduleCandidate;

  const monorepoCandidate = resolve(
    process.cwd(),
    "apps/web/content/use-cases",
  );
  return monorepoCandidate;
}

let cachedPages: Record<UseCaseLang, UseCasePage[]> | null = null;

function getAllUseCases(): Record<UseCaseLang, UseCasePage[]> {
  if (process.env.NODE_ENV === "production" && cachedPages) {
    return cachedPages;
  }
  const loaded = loadUseCasesFromDir(resolveUseCasesContentDir());
  if (process.env.NODE_ENV === "production") {
    cachedPages = loaded;
  }
  return loaded;
}

export const useCasesSource = {
  getPages(lang: UseCaseLang = i18n.defaultLanguage): UseCasePage[] {
    return getAllUseCases()[lang] ?? [];
  },
  getPage(
    slugs: string[],
    lang: UseCaseLang = i18n.defaultLanguage,
  ): UseCasePage | undefined {
    const target = slugs.join("/");
    return this.getPages(lang).find((page) => page.slugs.join("/") === target);
  },
};

export function getUseCasePagesForLocale(locale: SupportedLocale): UseCasePage[] {
  const lang = getUseCaseLangForLocale(locale);
  const pages = useCasesSource.getPages(lang);

  if (lang === i18n.defaultLanguage) return pages;

  return mergeUseCasePagesWithEnglishFallback(
    pages,
    useCasesSource.getPages(i18n.defaultLanguage),
  );
}

export function getUseCasePageForLocale(
  slugs: string[],
  locale: SupportedLocale,
): UseCasePage | undefined {
  const lang = getUseCaseLangForLocale(locale);
  const page = useCasesSource.getPage(slugs, lang);

  if (page || lang === i18n.defaultLanguage) return page;

  return useCasesSource.getPage(slugs, i18n.defaultLanguage);
}
