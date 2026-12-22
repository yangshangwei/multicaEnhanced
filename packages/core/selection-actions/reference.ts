import type { SelectionExcerpt } from "./types";

export interface SelectionReference {
  id?: string;
  text: string;
  label: string;
  locatorPath?: string;
  kind?: "source_code";
}
export const SELECTION_REFERENCE_PREFIX = "<!-- multica-reference:v1:";
const END = "<!-- /multica-reference -->";
const SOURCE_CODE_LOCATOR_RE = /^\/[^/]+\/projects\/[^/]+\/code(?:\?|$)/;

export function isSourceCodeLocatorPath(path: string | undefined): boolean {
  return Boolean(path && SOURCE_CODE_LOCATOR_RE.test(path));
}

// Encode punctuation, not source prose. Entity decoding is a rendering concern;
// the wire must never contain a raw mention URI or executable Markdown token.
export function encodeReferenceText(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, (char) => `&#${char.charCodeAt(0)};`);
}
function decodeReferenceText(text: string): string {
  return text.replace(/&#(\d{1,3});/g, (entity, value: string) => {
    const code = Number(value);
    return code >= 33 && code <= 126 ? String.fromCharCode(code) : entity;
  });
}
function safeLocator(path: string | undefined): string | undefined {
  // Locators are constructed by the route owner, never taken from selected text.
  return path && /^\/(?!\/)[A-Za-z0-9_./?=#%&:+~-]+$/.test(path) ? path : undefined;
}

/** Ordinary Markdown remains readable if the editor extension is unavailable. */
export function serializeSelectionReference(reference: SelectionReference): string {
  const locatorPath = safeLocator(reference.locatorPath);
  const kind = reference.kind === "source_code" ? "source_code" : undefined;
  const metadata = encodeURIComponent(JSON.stringify({
    label: reference.label,
    ...(reference.id ? { id: reference.id } : {}),
    ...(locatorPath ? { locatorPath } : {}),
    ...(kind ? { kind } : {}),
  }));
  const source = locatorPath
    ? `[${encodeReferenceText(reference.label)}](${locatorPath})`
    : encodeReferenceText(reference.label);
  const body = reference.text.split("\n").map((line) => `> ${encodeReferenceText(line)}`).join("\n");
  return `${SELECTION_REFERENCE_PREFIX}${metadata} -->\n> ${source}\n>\n${body}\n${END}`;
}

export function parseSelectionReference(markdown: string): { raw: string; reference: SelectionReference } | null {
  if (!markdown.startsWith(SELECTION_REFERENCE_PREFIX)) return null;
  const headerEnd = markdown.indexOf(" -->\n");
  if (headerEnd < 0) return null;
  const end = markdown.indexOf(`\n${END}`, headerEnd);
  if (end < 0) return null;
  try {
    const value: unknown = JSON.parse(decodeURIComponent(markdown.slice(SELECTION_REFERENCE_PREFIX.length, headerEnd)));
    if (!value || typeof value !== "object" || !("label" in value) || typeof value.label !== "string") return null;
    const lines = markdown.slice(headerEnd + 5, end).split("\n");
    if (!lines[0]?.startsWith("> ") || lines[1] !== ">" || lines.length < 3 || lines.slice(2).some((line) => !line.startsWith("> "))) return null;
    const locatorPath = "locatorPath" in value && typeof value.locatorPath === "string" ? safeLocator(value.locatorPath) : undefined;
    const isSourceCode =
      ("kind" in value && value.kind === "source_code") ||
      isSourceCodeLocatorPath(locatorPath);
    return {
      raw: markdown.slice(0, end + END.length + 1),
      reference: {
        label: value.label,
        ...("id" in value && typeof value.id === "string" ? { id: value.id } : {}),
        text: lines.slice(2).map((line) => decodeReferenceText(line.slice(2))).join("\n"),
        ...(locatorPath ? { locatorPath } : {}),
        ...(isSourceCode ? { kind: "source_code" as const } : {}),
      },
    };
  } catch {
    return null;
  }
}

export function composeSelectionContent(
  excerpt: SelectionExcerpt,
  instructions: string,
  options: { note?: boolean } = {},
): string {
  const reference: SelectionReference = {
    text: excerpt.text,
    label: excerpt.label,
    ...(excerpt.locatorPath ? { locatorPath: excerpt.locatorPath } : {}),
    ...(excerpt.source.kind === "source_code" ? { kind: "source_code" as const } : {}),
  };
  return [options.note ? "/note" : "", instructions.trim(), serializeSelectionReference(reference)].filter(Boolean).join("\n\n");
}

/** Durable draft identity prevents a recovered handoff from appending twice. */
export function hasSelectionReference(markdown: string, id: string): boolean {
  let start = markdown.indexOf(SELECTION_REFERENCE_PREFIX);
  while (start >= 0) {
    const parsed = parseSelectionReference(markdown.slice(start));
    if (parsed?.reference.id === id) return true;
    start = markdown.indexOf(SELECTION_REFERENCE_PREFIX, start + (parsed?.raw.length ?? SELECTION_REFERENCE_PREFIX.length));
  }
  return false;
}
