import type {
  OptimizeIssueDescriptionResponse,
  PrepareIssueDraftResponse,
} from "../types";

const FILE_CARD_LINE = /^!file\[([^\]\r\n]+)\]\(((?:\/uploads\/|https?:\/\/|\/api\/attachments\/[0-9a-fA-F-]+\/download)[^)\s]+)\)$/;
const SINGLE_LINE_BREAK = /[\r\n\u2028\u2029]/u;

function bump(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function mapsEqual(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

/**
 * Extract a multiset of protected Markdown constructs (file cards, fenced code
 * blocks, inline code, images, mentions, links, and bare URLs) so local/gateway
 * model outputs satisfy the same content-preservation invariants as the server.
 */
export function extractProtectedMarkdownTokens(markdown: string): Map<string, number> {
  const counts = new Map<string, number>();
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const remainingLines: string[] = [];

  let inFence = false;
  let fenceMarker = "";
  let fenceInfo = "";
  let fenceBody: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence) {
      const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (fenceMatch) {
        inFence = true;
        fenceMarker = fenceMatch[1]!;
        fenceInfo = fenceMatch[2]!.trim();
        fenceBody = [];
        continue;
      }
      if (FILE_CARD_LINE.test(trimmed)) {
        bump(counts, `filecard:${trimmed}`);
        continue;
      }
      remainingLines.push(line);
    } else {
      const closeMatch = /^(`{3,}|~{3,})\s*$/.exec(trimmed);
      if (closeMatch && closeMatch[1]![0] === fenceMarker[0] && closeMatch[1]!.length >= fenceMarker.length) {
        bump(counts, `fence:${fenceInfo}:${fenceBody.join("\n")}`);
        inFence = false;
        fenceMarker = "";
        fenceInfo = "";
        fenceBody = [];
      } else {
        fenceBody.push(line);
      }
    }
  }
  if (inFence) {
    bump(counts, `fence:${fenceInfo}:${fenceBody.join("\n")}`);
  }

  let body = remainingLines.join("\n");

  // Inline code spans (replace with space so links inside code aren't double counted)
  body = body.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    bump(counts, `code:${code}`);
    return " ";
  });

  // Markdown images [dest]
  body = body.replace(/!\[[^\]]*\]\(([^)\s]+)\)/g, (_m, dest: string) => {
    bump(counts, `image:${dest}`);
    return " ";
  });

  // Markdown links [label](dest), locking mention text + destination
  body = body.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, label: string, dest: string) => {
    bump(counts, `link:${dest}`);
    if (dest.startsWith("mention:")) {
      bump(counts, `mention:${dest}:${label}`);
    }
    return " ";
  });

  // Bare URLs
  body.replace(/https?:\/\/[^\s<>()"']+/g, (url: string) => {
    bump(counts, `link:${url}`);
    return url;
  });

  return counts;
}

export function isProtectedMarkdownPreserved(before: string, after: string): boolean {
  return mapsEqual(extractProtectedMarkdownTokens(before), extractProtectedMarkdownTokens(after));
}

export function validateDescriptionAssistResult(
  sourceText: string,
  result: OptimizeIssueDescriptionResponse,
): boolean {
  const textLen = Array.from(result.text).length;
  if (result.text.trim().length === 0 || textLen > 30000) return false;
  if (result.questions.length > 5) return false;
  for (const q of result.questions) {
    const qLen = Array.from(q).length;
    if (q.trim().length === 0 || qLen > 500) return false;
  }
  return isProtectedMarkdownPreserved(sourceText, result.text);
}

export function validatePrepareDraftResult(
  sourceText: string,
  result: PrepareIssueDraftResponse,
): boolean {
  if (result.title.trim().length === 0 || SINGLE_LINE_BREAK.test(result.title) || Array.from(result.title).length > 500) {
    return false;
  }
  if (result.description.trim().length === 0 || Array.from(result.description).length > 30000) {
    return false;
  }
  if (result.criteria.length > 12) return false;
  const combinedLines = [result.title, "", result.description];
  for (const item of result.criteria) {
    if (item.text.trim().length === 0 || SINGLE_LINE_BREAK.test(item.text) || Array.from(item.text).length > 500) {
      return false;
    }
    if (item.source.trim().length === 0 || Array.from(item.source).length > 500 || !sourceText.includes(item.source)) {
      return false;
    }
    combinedLines.push(`- [ ] ${item.text}`);
  }
  return (
    isProtectedMarkdownPreserved(sourceText, result.description)
    && isProtectedMarkdownPreserved(sourceText, combinedLines.join("\n"))
  );
}
