/**
 * Split streaming markdown into immutable top-level blocks plus the still-growing
 * active tail so completed paragraphs and code blocks can stay memoized while
 * only the final block re-parses on every token delta.
 *
 * Rules:
 * - Only splits on blank lines (`\n\n` or `\r\n\r\n`) at top level.
 * - Tracks CommonMark fenced code blocks (backticks `` ` `` and tildes `~`,
 *   >= 3 chars) so blank lines inside an open or closed fence never split the
 *   fence in half.
 * - Returns `{ stableBlocks: [], activeTail: content }` when there is only one
 *   block or the content is short, avoiding unnecessary wrapper overhead.
 */
export interface SplitMarkdownBlocks {
  stableBlocks: string[];
  activeTail: string;
}

const STREAM_SPLIT_MIN_CHARS = 600;

export function splitStableMarkdownBlocks(
  content: string,
  minChars: number = STREAM_SPLIT_MIN_CHARS,
): SplitMarkdownBlocks {
  if (!content || content.length < minChars) {
    return { stableBlocks: [], activeTail: content };
  }

  const lines = content.split("\n");
  const blocks: string[] = [];
  let currentLines: string[] = [];

  let openFenceChar: "`" | "~" | null = null;
  let openFenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trimStart();
    const indent = rawLine.length - trimmed.length;

    if (indent <= 3) {
      if (openFenceChar === null) {
        const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
        if (fenceMatch) {
          const marker = fenceMatch[1]!;
          const char = marker[0] as "`" | "~";
          // CommonMark: backtick info strings cannot contain backticks.
          const rest = trimmed.slice(marker.length);
          if (char === "~" || !rest.includes("`")) {
            openFenceChar = char;
            openFenceLen = marker.length;
          }
        }
      } else {
        const closeMatch =
          openFenceChar === "`"
            ? /^(`{3,})\s*$/.exec(trimmed)
            : /^(~{3,})\s*$/.exec(trimmed);
        if (closeMatch && closeMatch[1]!.length >= openFenceLen) {
          openFenceChar = null;
          openFenceLen = 0;
        }
      }
    }

    const isBlank = rawLine.trim().length === 0;
    if (isBlank && openFenceChar === null) {
      if (currentLines.length > 0) {
        blocks.push(currentLines.join("\n"));
        currentLines = [];
      }
      continue;
    }

    currentLines.push(rawLine);
  }

  if (currentLines.length > 0) {
    blocks.push(currentLines.join("\n"));
  }

  if (blocks.length <= 1) {
    return { stableBlocks: [], activeTail: content };
  }

  // Keep the last block as the active tail (it may still be growing token by
  // token). Everything before it is separated by a top-level blank line and
  // cannot be retroactively mutated by incoming deltas in standard streaming.
  const activeTail = blocks.pop() ?? "";
  return { stableBlocks: blocks, activeTail };
}
