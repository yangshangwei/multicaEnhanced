// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildSplitDiffRows, parseUnifiedDiff } from "./parse-unified-diff";

describe("parseUnifiedDiff", () => {
  it("returns empty array for empty patch", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
  });

  it("parses hunks, line numbers, additions, removals, and context lines", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,4 +10,5 @@ function demo() {",
      " const keep = 1;",
      "-const oldVal = 2;",
      "+const newVal = 3;",
      "+const extra = 4;",
      " return keep;",
      "\\ No newline at end of file",
      "",
    ].join("\n");

    const hunks = parseUnifiedDiff(patch);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]?.oldStart).toBe(10);
    expect(hunks[0]?.newStart).toBe(10);
    expect(hunks[0]?.lines).toEqual([
      { kind: "context", oldLine: 10, newLine: 10, text: "const keep = 1;" },
      { kind: "remove", oldLine: 11, newLine: null, text: "const oldVal = 2;" },
      { kind: "add", oldLine: null, newLine: 11, text: "const newVal = 3;" },
      { kind: "add", oldLine: null, newLine: 12, text: "const extra = 4;" },
      { kind: "context", oldLine: 12, newLine: 13, text: "return keep;" },
    ]);
  });

  it("pairs removed and added runs in split diff rows", () => {
    const hunks = parseUnifiedDiff(
      "@@ -1,2 +1,3 @@\n ctx\n-old1\n+new1\n+new2\n",
    );
    const rows = buildSplitDiffRows(hunks[0]?.lines ?? []);
    expect(rows).toHaveLength(3);
    expect(rows[0]?.left?.text).toBe("ctx");
    expect(rows[0]?.right?.text).toBe("ctx");
    expect(rows[1]?.left?.text).toBe("old1");
    expect(rows[1]?.right?.text).toBe("new1");
    expect(rows[2]?.left).toBeNull();
    expect(rows[2]?.right?.text).toBe("new2");
  });
});
