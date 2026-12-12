// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  isProtectedMarkdownPreserved,
  validateDescriptionAssistResult,
  validatePrepareDraftResult,
} from "./assist-validation";

describe("assist-validation", () => {
  it("preserves file cards, mentions, links, images, and code blocks", () => {
    const source = [
      "Please review [spec](https://example.com/spec) with [@Alice](mention:member:1).",
      "Use `pnpm test` and check:",
      "```ts",
      "const x = 1;",
      "```",
      "!file[brief.pdf](/uploads/brief.pdf)",
    ].join("\n");

    const refined = [
      "Review [the updated spec](https://example.com/spec) together with [@Alice](mention:member:1).",
      "Run `pnpm test` before merging:",
      "```ts",
      "const x = 1;",
      "```",
      "!file[brief.pdf](/uploads/brief.pdf)",
    ].join("\n");

    expect(isProtectedMarkdownPreserved(source, refined)).toBe(true);
    expect(validateDescriptionAssistResult(source, { text: refined, questions: [] })).toBe(true);
  });

  it("rejects dropped file cards, altered mentions, or invented links", () => {
    const source = "Check [@Alice](mention:member:1)\n\n!file[brief.pdf](/uploads/brief.pdf)";
    expect(isProtectedMarkdownPreserved(source, "Check [@Alice](mention:member:1)")).toBe(false);
    expect(isProtectedMarkdownPreserved(source, "Check [@Bob](mention:member:1)\n\n!file[brief.pdf](/uploads/brief.pdf)")).toBe(false);
    expect(isProtectedMarkdownPreserved(source, `${source}\n[extra](https://example.com/extra)`)).toBe(false);
  });

  it("validates prepare-draft attribution and single-line constraints", () => {
    const source = "邀请链接 7 天后失效。\n\n!file[spec.pdf](/uploads/spec.pdf)";
    expect(validatePrepareDraftResult(source, {
      title: "支持邀请链接过期",
      description: "生成邀请链接并默认 7 天后过期。\n\n!file[spec.pdf](/uploads/spec.pdf)",
      criteria: [{ text: "链接在 7 天后失效", source: "7 天后失效" }],
    })).toBe(true);

    // Unattributed source must fail
    expect(validatePrepareDraftResult(source, {
      title: "支持邀请链接过期",
      description: "生成邀请链接。\n\n!file[spec.pdf](/uploads/spec.pdf)",
      criteria: [{ text: "链接在 7 天后失效", source: "30 天后失效" }],
    })).toBe(false);

    // Multi-line title must fail
    expect(validatePrepareDraftResult(source, {
      title: "Line 1\nLine 2",
      description: "生成邀请链接。\n\n!file[spec.pdf](/uploads/spec.pdf)",
      criteria: [],
    })).toBe(false);
  });
});
