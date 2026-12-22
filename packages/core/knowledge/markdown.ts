export interface ParsedMarkdownKnowledgeImport {
  title: string;
  summary: string;
  tags: string[];
  content: string;
}

export interface FormatMarkdownKnowledgeExportInput {
  title: string;
  summary?: string;
  tags?: string[];
  content: string;
}

const MAX_TITLE_LEN = 240;
const MAX_SUMMARY_LEN = 1000;
const MAX_TAGS = 20;
const MAX_TAG_LEN = 48;

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeTags(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const cleaned = stripQuotes(entry)
      .replace(/^#+/, "")
      .trim()
      .toLowerCase()
      .slice(0, MAX_TAG_LEN);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function filenameToTitle(filename?: string): string {
  if (!filename) return "";
  const base = filename.split(/[\\/]/).pop() ?? "";
  return base.replace(/\.(md|markdown|txt)$/i, "").trim();
}

function parseFrontmatter(text: string): {
  title: string;
  summary: string;
  tags: string[];
  body: string;
} {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { title: "", summary: "", tags: [], body: normalized };
  }
  const endMatch = /\n---[ \t]*(?:\n|$)/.exec(normalized.slice(4));
  if (!endMatch) {
    return { title: "", summary: "", tags: [], body: normalized };
  }

  const fmBlock = normalized.slice(4, 4 + endMatch.index);
  const body = normalized.slice(4 + endMatch.index + endMatch[0].length);

  let title = "";
  let summary = "";
  const rawTags: string[] = [];
  let inTagsList = false;

  for (const line of fmBlock.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    if (inTagsList) {
      const listMatch = /^-\s+(.+)$/.exec(trimmed);
      if (listMatch && listMatch[1]) {
        rawTags.push(listMatch[1]);
        continue;
      }
      inTagsList = false;
    }

    const kvMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kvMatch) continue;
    const key = kvMatch[1]!.toLowerCase();
    const val = kvMatch[2]!.trim();

    if (key === "title" && val) {
      title = stripQuotes(val);
    } else if ((key === "summary" || key === "description") && val && !summary) {
      summary = stripQuotes(val);
    } else if (key === "tags" || key === "tag") {
      if (!val) {
        inTagsList = true;
      } else if (val.startsWith("[") && val.endsWith("]")) {
        const inner = val.slice(1, -1);
        for (const item of inner.split(",")) {
          if (item.trim()) rawTags.push(item);
        }
      } else {
        for (const item of val.split(",")) {
          if (item.trim()) rawTags.push(item);
        }
      }
    }
  }

  return {
    title,
    summary,
    tags: normalizeTags(rawTags),
    body,
  };
}

/**
 * Parses a local Markdown file into personal knowledge fields, extracting
 * YAML frontmatter (title, summary/description, tags) and leading `# H1`
 * heading with a fallback to the filename.
 */
export function parseMarkdownKnowledgeImport(
  rawText: string,
  filename?: string,
): ParsedMarkdownKnowledgeImport {
  const { title: fmTitle, summary, tags, body } = parseFrontmatter(rawText);
  let title = fmTitle;
  let content = body.trim();

  if (!title && content) {
    const lines = content.split("\n");
    const firstNonEmptyIdx = lines.findIndex((line) => line.trim().length > 0);
    if (firstNonEmptyIdx !== -1) {
      const h1Match = /^#\s+(.+?)\s*#*$/.exec(lines[firstNonEmptyIdx]!.trim());
      if (h1Match && h1Match[1]) {
        title = h1Match[1].trim();
        const remaining = [
          ...lines.slice(0, firstNonEmptyIdx),
          ...lines.slice(firstNonEmptyIdx + 1),
        ];
        content = remaining.join("\n").trim();
      }
    }
  }

  if (!title) {
    title = filenameToTitle(filename) || "Untitled Note";
  }

  return {
    title: title.slice(0, MAX_TITLE_LEN),
    summary: summary.slice(0, MAX_SUMMARY_LEN),
    tags,
    content,
  };
}

function escapeYamlScalar(value: string): string {
  const cleaned = value.replace(/\r?\n/g, " ").trim();
  if (/[:#[\]{}&*!|>'"%@`,?]|^\s|\s$/.test(cleaned)) {
    return JSON.stringify(cleaned);
  }
  return cleaned;
}

/**
 * Serializes a personal knowledge note into a clean standalone `.md` document
 * with YAML frontmatter when metadata is present.
 */
export function formatMarkdownKnowledgeExport(
  doc: FormatMarkdownKnowledgeExportInput,
): string {
  const title = doc.title.trim() || "Untitled Note";
  const summary = (doc.summary ?? "").trim();
  const tags = normalizeTags(doc.tags ?? []);
  const body = doc.content.replace(/\r\n?/g, "\n").trim();

  const lines: string[] = [];
  if (summary || tags.length > 0) {
    lines.push("---");
    lines.push(`title: ${escapeYamlScalar(title)}`);
    if (summary) {
      lines.push(`summary: ${escapeYamlScalar(summary)}`);
    }
    if (tags.length > 0) {
      lines.push(`tags: [${tags.map(escapeYamlScalar).join(", ")}]`);
    }
    lines.push("---", "");
  }

  const startsWithSameH1 =
    /^#\s+(.+?)\s*#*$/m.exec(body.split("\n")[0] ?? "")?.[1]?.trim() === title;
  if (!startsWithSameH1) {
    lines.push(`# ${title}`);
    if (body) {
      lines.push("", body);
    }
  } else if (body) {
    lines.push(body);
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Builds a cross-platform safe `.md` filename from a note title.
 */
export function buildKnowledgeExportFilename(title: string): string {
  const withoutControls = Array.from(title.trim(), (ch) =>
    ch.charCodeAt(0) <= 0x1f ? "/" : ch,
  ).join("");
  const sanitized = withoutControls
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .trim();
  return `${sanitized || "knowledge-note"}.md`;
}
