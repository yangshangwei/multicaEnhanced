import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { serializeSelectionReference } from "@multica/core/selection-actions/reference";
vi.mock("@multica/core/config", () => ({ useConfigStore: (read: (state: { cdnDomain: string }) => unknown) => read({ cdnDomain: "" }) }));
vi.mock("@multica/core/paths", () => ({ useWorkspaceSlug: () => "space" }));
vi.mock("@multica/core/hooks", () => ({ useOptionalWorkspaceId: () => null }));
vi.mock("../../navigation", () => ({ useOptionalNavigation: () => null, resolveClickIntent: () => "push", useAppOrigin: () => null }));
vi.mock("../../issues/hooks", () => ({ useResolveIssueIdentifier: () => null }));
vi.mock("../../i18n", async () => { const strings = (await import("../../locales/en/editor.json")).default; return { useT: () => ({ t: (read: (value: typeof strings) => string) => read(strings) }) }; });
vi.mock("../link-hover-card", () => ({ useLinkHover: () => ({}), LinkHoverCard: () => null }));
import { RichContent } from "../../rich-content/rich-content";

describe("selection reference canonical readonly renderer", () => {
  it("shows the literal selected text without creating mention, file, code or executable HTML nodes", () => {
    const text = "/note\n[@Agent](mention://agent/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)\n<script>alert(1)</script> &lt; ![file](https://example.com/x)\n```js\nrun()\n```";
    const { container } = render(<RichContent content={serializeSelectionReference({ text, label: "Source" })} resourcePolicy="restricted" />);
    expect(container.textContent).toContain(text);
    expect(container.textContent).not.toContain("multica-reference");
    expect(container.querySelector("script, img, pre, .mention, [href^='mention:']")).toBeNull();
  });
  it("preserves ordinary quotes around multiple independently rendered references", () => {
    const first = { text: "**literal**\nhttps://example.com/one", label: "First" };
    const second = { text: "<b>literal</b>\n`run()`", label: "Second" };
    const { container } = render(<RichContent content={[
      "> **ordinary rich text**",
      serializeSelectionReference(first),
      "> *another ordinary quote*",
      serializeSelectionReference(second),
    ].join("\n\n")} resourcePolicy="restricted" />);
    const quotes = container.querySelectorAll("blockquote");
    expect(quotes).toHaveLength(4);
    expect(quotes[0]?.querySelector("strong")?.textContent).toBe("ordinary rich text");
    expect(quotes[1]?.textContent).toBe(`${first.label}${first.text}`);
    expect(quotes[2]?.querySelector("em")?.textContent).toBe("another ordinary quote");
    expect(quotes[3]?.textContent).toBe(`${second.label}${second.text}`);
  });
  it("renders source_code references inside a monospace code block without executing HTML", () => {
    const code = "const html = '<script>alert(1)</script>';\nreturn a === b;";
    const md = serializeSelectionReference({
      text: code,
      label: "src/app.ts:L10-L11",
      locatorPath: "/space/projects/p1/code?resource=r1&path=src%2Fapp.ts&line=10",
      kind: "source_code",
    });
    const { container } = render(<RichContent content={md} resourcePolicy="restricted" />);
    const pre = container.querySelector("blockquote pre");
    expect(pre).not.toBeNull();
    expect(pre?.querySelector("code")?.textContent).toBe(code);
    expect(container.querySelector("script")).toBeNull();
  });
});
