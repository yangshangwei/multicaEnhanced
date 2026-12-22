// @vitest-environment node
import { describe, expect, it } from "vitest";
import { splitStableMarkdownBlocks } from "./markdown-blocks";

describe("splitStableMarkdownBlocks", () => {
  it("returns the full string as activeTail when below minChars", () => {
    const res = splitStableMarkdownBlocks("Para 1\n\nPara 2");
    expect(res.stableBlocks).toEqual([]);
    expect(res.activeTail).toBe("Para 1\n\nPara 2");
  });

  it("freezes completed paragraphs while leaving the trailing block active", () => {
    const md = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph still streaming";
    const res = splitStableMarkdownBlocks(md, 10);
    expect(res.stableBlocks).toEqual(["First paragraph.", "Second paragraph."]);
    expect(res.activeTail).toBe("Third paragraph still streaming");
  });

  it("never splits on blank lines inside a fenced code block", () => {
    const md = [
      "Intro paragraph.",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "Closing line",
    ].join("\n");
    const res = splitStableMarkdownBlocks(md, 10);
    expect(res.stableBlocks).toEqual([
      "Intro paragraph.",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
    ]);
    expect(res.activeTail).toBe("Closing line");
  });

  it("keeps an unclosed streaming fenced code block intact in activeTail", () => {
    const md = [
      "Intro paragraph.",
      "",
      "```python",
      "def foo():",
      "",
      "    return 42",
    ].join("\n");
    const res = splitStableMarkdownBlocks(md, 10);
    expect(res.stableBlocks).toEqual(["Intro paragraph."]);
    expect(res.activeTail).toBe("```python\ndef foo():\n\n    return 42");
  });
});
