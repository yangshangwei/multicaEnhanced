export type DiffLineKind = "context" | "add" | "remove";

export interface DiffLine {
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface SplitDiffRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/**
 * Parses standard git unified diff output into structured hunks with old/new
 * line numbers. Skips file metadata headers (`diff --git`, `index`, `---`, `+++`).
 */
export function parseUnifiedDiff(patch: string): DiffHunk[] {
  if (!patch) return [];

  const rawLines = patch.replace(/\r\n/g, "\n").split("\n");
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] ?? "";
    const match = HUNK_HEADER_RE.exec(line);
    if (match) {
      oldLine = Number.parseInt(match[1] ?? "0", 10);
      newLine = Number.parseInt(match[2] ?? "0", 10);
      current = {
        header: line,
        oldStart: oldLine,
        newStart: newLine,
        lines: [],
      };
      hunks.push(current);
      continue;
    }

    if (!current) continue;
    // Ignore trailing empty string produced by final newline split.
    if (i === rawLines.length - 1 && line === "") continue;
    if (line.startsWith("\\ No newline at end of file")) continue;

    if (line.startsWith("+")) {
      current.lines.push({
        kind: "add",
        oldLine: null,
        newLine,
        text: line.slice(1),
      });
      newLine += 1;
    } else if (line.startsWith("-")) {
      current.lines.push({
        kind: "remove",
        oldLine,
        newLine: null,
        text: line.slice(1),
      });
      oldLine += 1;
    } else if (line.startsWith(" ")) {
      current.lines.push({
        kind: "context",
        oldLine,
        newLine,
        text: line.slice(1),
      });
      oldLine += 1;
      newLine += 1;
    }
  }

  return hunks;
}

/**
 * Aligns consecutive removed/added lines within a hunk into side-by-side pairs.
 */
export function buildSplitDiffRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];

  const flush = () => {
    const count = Math.max(removed.length, added.length);
    for (let i = 0; i < count; i++) {
      rows.push({
        left: removed[i] ?? null,
        right: added[i] ?? null,
      });
    }
    removed = [];
    added = [];
  };

  for (const line of lines) {
    if (line.kind === "remove") {
      removed.push(line);
    } else if (line.kind === "add") {
      added.push(line);
    } else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}
