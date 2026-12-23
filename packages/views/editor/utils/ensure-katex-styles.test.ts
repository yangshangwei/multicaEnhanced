// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasKatexSyntax } from "@multica/ui/markdown/utils";
import {
  containsMathSyntax,
  ensureKatexStyles,
  resetKatexStylesForTest,
} from "./ensure-katex-styles";

describe("containsMathSyntax", () => {
  it("returns false for empty or plain prose without math delimiters", () => {
    expect(containsMathSyntax("")).toBe(false);
    expect(containsMathSyntax("Hello world, plain markdown **bold** and `code`.")).toBe(false);
  });

  it("returns false for single currency amounts and spaced dollar text", () => {
    expect(containsMathSyntax("Costs $120/mo per seat")).toBe(false);
    expect(containsMathSyntax("Between $100 and $200 total")).toBe(false);
    expect(
      containsMathSyntax(
        "Revenue ≈ $120/mo gross (~$85 net of fees), 12 active subscriptions",
      ),
    ).toBe(false);
    expect(containsMathSyntax("Costs $100-$200 per month")).toBe(false);
    expect(containsMathSyntax("Escaped \\$x\\$ should not match")).toBe(false);
    expect(containsMathSyntax("Single $$ alone is not math")).toBe(false);
    expect(containsMathSyntax("Empty $$$$ is not math")).toBe(false);
    expect(containsMathSyntax("Whitespace $$   $$ is not math")).toBe(false);
  });

  it("detects display and inline double-dollar math", () => {
    expect(containsMathSyntax("$$x$$")).toBe(true);
    expect(containsMathSyntax("Inline $$E = mc^2$$ formula")).toBe(true);
    expect(containsMathSyntax("$$\n\\sum_{i=1}^n i\n$$")).toBe(true);
  });

  it("detects single-dollar inline math", () => {
    expect(containsMathSyntax("Formula $E=mc^2$ here")).toBe(true);
    expect(containsMathSyntax("$x$")).toBe(true);
  });

  it("detects LaTeX paren and bracket delimiters", () => {
    expect(containsMathSyntax("Inline \\(a^2 + b^2 = c^2\\) math")).toBe(true);
    expect(containsMathSyntax("Display \\[\\int_0^1 x\\,dx\\] math")).toBe(true);
  });
});

describe("hasKatexSyntax", () => {
  it("detects double-dollar, fenced math blocks, and math class HTML", () => {
    expect(hasKatexSyntax("$$E = mc^2$$")).toBe(true);
    expect(hasKatexSyntax("```math\nE = mc^2\n```")).toBe(true);
    expect(hasKatexSyntax("Intro\n~~~math\nx^2\n~~~")).toBe(true);
    expect(hasKatexSyntax('<code class="language-math">x</code>')).toBe(true);
    expect(hasKatexSyntax('<code class="math-inline">x</code>')).toBe(true);
  });

  it("ignores plain prose, single-dollar currency, and non-math fences", () => {
    expect(hasKatexSyntax("")).toBe(false);
    expect(hasKatexSyntax("We studied math yesterday.")).toBe(false);
    expect(
      hasKatexSyntax("Revenue ≈ $120/mo gross (~$85 net of fees), 12 active subscriptions"),
    ).toBe(false);
    expect(hasKatexSyntax("```ts\nconst math = 1;\n```")).toBe(false);
  });
});

describe("ensureKatexStyles", () => {
  afterEach(() => {
    resetKatexStylesForTest();
  });

  it("invokes the loader once and reuses the same promise across calls", async () => {
    const loader = vi.fn().mockResolvedValue({});

    const first = ensureKatexStyles(loader);
    const second = ensureKatexStyles(loader);

    expect(second).toBe(first);
    await expect(first).resolves.toBeUndefined();
    expect(loader).toHaveBeenCalledTimes(1);

    await ensureKatexStyles(loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("clears the cached promise on failure so a later call can retry", async () => {
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error("chunk load failed"))
      .mockResolvedValueOnce({});

    await expect(ensureKatexStyles(loader)).rejects.toThrow("chunk load failed");
    await expect(ensureKatexStyles(loader)).resolves.toBeUndefined();
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
