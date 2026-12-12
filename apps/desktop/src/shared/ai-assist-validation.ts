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

function collectProtectedMarkdown(source: string): Map<string, number> {
  const counts = new Map<string, number>();
  const lines = source.split(/\r?\n/u);
  let inFence = false;
  let fenceMarker = "";
  let fenceLines: string[] = [];
  const nonFenceLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence) {
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (fenceMatch) {
        inFence = true;
        fenceMarker = fenceMatch[1]![0]!;
        fenceLines = [trimmed];
        continue;
      }
      if (FILE_CARD_LINE.test(trimmed)) {
        bump(counts, `file:${trimmed}`);
        continue;
      }
      nonFenceLines.push(line);
    } else {
      fenceLines.push(line);
      if (trimmed.startsWith(fenceMarker.repeat(3))) {
        bump(counts, `codeblock:${fenceLines.join("\n")}`);
        inFence = false;
        fenceMarker = "";
        fenceLines = [];
      }
    }
  }
  if (inFence && fenceLines.length > 0) {
    bump(counts, `codeblock:${fenceLines.join("\n")}`);
  }

  const body = nonFenceLines.join("\n");
  const withoutCode = body.replace(/`([^`\r\n]+)`/g, (_m, code: string) => {
    bump(counts, `code:${code}`);
    return " ";
  });
  const withoutImages = withoutCode.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, _alt: string, dest: string) => {
    bump(counts, `image:${dest}`);
    return " ";
  });
  const withoutLinks = withoutImages.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, dest: string) => {
    if (dest.startsWith("mention:")) {
      bump(counts, `mention:${dest}\0${label}`);
    } else {
      bump(counts, `link:${dest}`);
    }
    return " ";
  });
  for (const match of withoutLinks.matchAll(/https?:\/\/[^\s<>()"']+/g)) {
    bump(counts, `url:${match[0]}`);
  }
  return counts;
}

export function isProtectedMarkdownPreserved(source: string, output: string): boolean {
  return mapsEqual(collectProtectedMarkdown(source), collectProtectedMarkdown(output));
}

export function validateDescriptionAssistResult(
  sourceText: string,
  result: { text: string; questions: string[] },
): boolean {
  const text = result.text.trim();
  if (!text || text.length > 30_000) return false;
  if (result.questions.length > 3) return false;
  for (const q of result.questions) {
    if (!q.trim() || q.length > 300 || SINGLE_LINE_BREAK.test(q)) return false;
  }
  return isProtectedMarkdownPreserved(sourceText, result.text);
}

export function validatePrepareDraftResult(
  sourceText: string,
  result: { title: string; description: string; criteria: Array<{ text: string; source: string }> },
): boolean {
  const title = result.title.trim();
  const description = result.description.trim();
  if (!title || title.length > 200 || SINGLE_LINE_BREAK.test(title)) return false;
  if (!description || description.length > 30_000) return false;
  if (result.criteria.length > 8) return false;

  const combinedLines = [title, description];
  for (const item of result.criteria) {
    const text = item.text.trim();
    const src = item.source.trim();
    if (!text || text.length > 500 || SINGLE_LINE_BREAK.test(text)) return false;
    if (!src || src.length > 500 || !sourceText.includes(src)) return false;
    combinedLines.push(text);
  }

  return (
    isProtectedMarkdownPreserved(sourceText, result.description)
    && isProtectedMarkdownPreserved(sourceText, combinedLines.join("\n"))
  );
}
