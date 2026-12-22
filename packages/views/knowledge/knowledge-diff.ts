export type DiffLineKind = "context" | "added" | "removed" | "hunk";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  beforeLineNumber?: number;
  afterLineNumber?: number;
  collapsedCount?: number;
}

/**
 * Mirrors server `MergeKnowledgeMarkdown`: preserves existing target content
 * and appends new draft content cleanly with a Markdown divider unless already
 * contained verbatim.
 */
export function buildMergedPreviewMarkdown(
  baseContent: string,
  draftContent: string,
): string {
  const base = baseContent.trim();
  const add = draftContent.trim();
  if (!add) return base;
  if (!base) return add;
  if (base.includes(add)) return base;
  return `${base}\n\n---\n\n${add}`;
}

/**
 * Computes a compact line-level diff between `before` and `after` using LCS
 * for typical note lengths (with a clean prefix/suffix fallback for very large
 * inputs) and collapses long unchanged regions to `contextLines` around edits.
 */
export function computeLineDiff(
  before: string,
  after: string,
  contextLines = 2,
): { lines: DiffLine[]; addedCount: number; removedCount: number } {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");

  const raw: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;

  // Strip common prefix and suffix first to keep DP matrix tiny on large docs.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  for (let i = 0; i < prefix; i += 1) {
    raw.push({
      kind: "context",
      text: a[i]!,
      beforeLineNumber: i + 1,
      afterLineNumber: i + 1,
    });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  if (midA.length * midB.length <= 40_000) {
    // Classic LCS DP over the changed middle slice.
    const m = midA.length;
    const n = midB.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[i]![j] = dp[i + 1]![j + 1]! + 1;
        } else {
          dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        raw.push({
          kind: "context",
          text: midA[i]!,
          beforeLineNumber: prefix + i + 1,
          afterLineNumber: prefix + j + 1,
        });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        raw.push({
          kind: "removed",
          text: midA[i]!,
          beforeLineNumber: prefix + i + 1,
        });
        removedCount += 1;
        i += 1;
      } else {
        raw.push({
          kind: "added",
          text: midB[j]!,
          afterLineNumber: prefix + j + 1,
        });
        addedCount += 1;
        j += 1;
      }
    }
    while (i < m) {
      raw.push({
        kind: "removed",
        text: midA[i]!,
        beforeLineNumber: prefix + i + 1,
      });
      removedCount += 1;
      i += 1;
    }
    while (j < n) {
      raw.push({
        kind: "added",
        text: midB[j]!,
        afterLineNumber: prefix + j + 1,
      });
      addedCount += 1;
      j += 1;
    }
  } else {
    for (let i = 0; i < midA.length; i += 1) {
      raw.push({
        kind: "removed",
        text: midA[i]!,
        beforeLineNumber: prefix + i + 1,
      });
      removedCount += 1;
    }
    for (let j = 0; j < midB.length; j += 1) {
      raw.push({
        kind: "added",
        text: midB[j]!,
        afterLineNumber: prefix + j + 1,
      });
      addedCount += 1;
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const aIdx = a.length - suffix + s;
    const bIdx = b.length - suffix + s;
    raw.push({
      kind: "context",
      text: a[aIdx]!,
      beforeLineNumber: aIdx + 1,
      afterLineNumber: bIdx + 1,
    });
  }

  if (addedCount === 0 && removedCount === 0) {
    return { lines: [], addedCount: 0, removedCount: 0 };
  }

  // Collapse unchanged runs longer than 2 * contextLines + 1 into a hunk marker.
  const keep = new Uint8Array(raw.length);
  for (let idx = 0; idx < raw.length; idx += 1) {
    if (raw[idx]!.kind !== "context") {
      const start = Math.max(0, idx - contextLines);
      const end = Math.min(raw.length - 1, idx + contextLines);
      for (let k = start; k <= end; k += 1) {
        keep[k] = 1;
      }
    }
  }

  const collapsed: DiffLine[] = [];
  let skipped = 0;
  for (let idx = 0; idx < raw.length; idx += 1) {
    if (keep[idx] === 1) {
      if (skipped > 0) {
        collapsed.push({
          kind: "hunk",
          text: `... ${skipped} unchanged lines ...`,
          collapsedCount: skipped,
        });
        skipped = 0;
      }
      collapsed.push(raw[idx]!);
    } else {
      skipped += 1;
    }
  }
  if (skipped > 0) {
    collapsed.push({
      kind: "hunk",
      text: `... ${skipped} unchanged lines ...`,
      collapsedCount: skipped,
    });
  }

  return { lines: collapsed, addedCount, removedCount };
}
