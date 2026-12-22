// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildMergedPreviewMarkdown, computeLineDiff } from "./knowledge-diff";

describe("knowledge-diff", () => {
  it("builds merged markdown matching backend MergeKnowledgeMarkdown semantics", () => {
    expect(buildMergedPreviewMarkdown("# Base\n\nLine 1", "## New\n\nLine 2")).toBe(
      "# Base\n\nLine 1\n\n---\n\n## New\n\nLine 2",
    );
    expect(buildMergedPreviewMarkdown("", "## New")).toBe("## New");
    expect(buildMergedPreviewMarkdown("# Base", "")).toBe("# Base");
    expect(buildMergedPreviewMarkdown("# Base\n\nAlready here", "Already here")).toBe(
      "# Base\n\nAlready here",
    );
  });

  it("computes line-level additions and collapses long unchanged prefixes", () => {
    const base = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join("\n");
    const merged = buildMergedPreviewMarkdown(base, "## Addendum\n\nCheck locks.");
    const diff = computeLineDiff(base, merged, 2);

    expect(diff.removedCount).toBe(0);
    expect(diff.addedCount).toBe(6); // blank, ---, blank, ## Addendum, blank, Check locks.
    expect(diff.lines[0]?.kind).toBe("hunk");
    expect(diff.lines[0]?.collapsedCount).toBe(10);
    expect(diff.lines.some((l) => l.kind === "context" && l.text === "Line 12")).toBe(
      true,
    );
    expect(diff.lines.some((l) => l.kind === "added" && l.text === "Check locks.")).toBe(
      true,
    );
  });

  it("returns empty diff when draft content is already present in target", () => {
    const base = "# Existing\n\nExact takeaway.";
    const merged = buildMergedPreviewMarkdown(base, "Exact takeaway.");
    const diff = computeLineDiff(base, merged);
    expect(diff.lines).toEqual([]);
    expect(diff.addedCount).toBe(0);
    expect(diff.removedCount).toBe(0);
  });
});
