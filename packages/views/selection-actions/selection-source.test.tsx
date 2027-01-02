import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PopupVisibilityProvider } from "@multica/ui/components/ui/popup-visibility";
import { renderWithI18n } from "../test/i18n";
import { SelectionSource, type SelectionSourceMetadata } from "./selection-source";

const mocks = vi.hoisted(() => ({
  valid: true,
  floating: true,
  scope: { server: "server", viewerId: "viewer", workspaceId: "workspace", generation: 1 },
  hydrate: vi.fn(), begin: vi.fn(), error: vi.fn(),
}));
vi.mock("@multica/core/chat", () => ({
  useChatStore: (select: (state: { floatingChatEnabled: boolean }) => unknown) => select({ floatingChatEnabled: mocks.floating }),
}));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ chat: () => "/space/chat" }) }));
vi.mock("../navigation", () => ({ useNavigation: () => ({ pathname: "/account" }) }));
vi.mock("@multica/core/selection-actions", () => ({
  captureSelectionScope: (workspaceId: string) => mocks.valid && workspaceId === mocks.scope.workspaceId ? mocks.scope : null,
  isSelectionScopeCurrent: () => mocks.valid,
  useSelectionActionStore: Object.assign(
    (selector: (state: {scope: typeof mocks.scope}) => unknown) => selector({ scope: mocks.scope }),
    { getState: () => ({ hydrate: mocks.hydrate, begin: mocks.begin }) },
  ),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));
const source: SelectionSourceMetadata = {
  source: { kind: "issue_comment", issueId: "issue", commentId: "comment" },
  label: "Issue comment", locatorPath: "/workspace/issues/issue#comment-comment", visibility: "workspace",
};
function Example({ visible = true, canCapture, inline = false }: { visible?: boolean; canCapture?: () => boolean; inline?: boolean }) {
  return <PopupVisibilityProvider visible={visible}>
    <SelectionSource workspaceId="workspace" source={source} canCapture={canCapture} inlineActions={inline}>
      {(actions) => <><p tabIndex={0}>selected excerpt</p>{actions}</>}
    </SelectionSource>
    <button>Unrelated action</button>
  </PopupVisibilityProvider>;
}
function selectText(keyboard = false) {
  const element = screen.getByText("selected excerpt");
  if (keyboard) element.focus();
  const range = document.createRange(); range.selectNodeContents(element);
  const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  if (keyboard) fireEvent.keyUp(element, { key: "Shift" });
  else fireEvent.pointerUp(element);
  return element;
}

beforeEach(() => {
  mocks.valid = true;
  mocks.floating = true;
  mocks.hydrate.mockReset().mockResolvedValue(true);
  mocks.begin.mockReset().mockReturnValue({ id: "operation" });
  mocks.error.mockClear();
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect(20, 20, 80, 20) });
});
afterEach(() => { document.getSelection()?.removeAllRanges(); vi.restoreAllMocks(); });

// The capture helper owns DOM boundary/serialization cases; this suite owns menu wiring and focus.
describe("SelectionSource", () => {
  it("distinguishes quoting from asking AI with icons and Chinese tooltips without losing the selection", async () => {
    const user = userEvent.setup();
    renderWithI18n(<Example inline />, { locale: "zh-Hans" });
    selectText();
    const toolbar = within(screen.getByRole("toolbar"));
    for (const name of ["引用到对话", "问 AI", "建任务", "更多"]) {
      expect(toolbar.getByRole("button", { name }).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    const quote = toolbar.getByRole("button", { name: "引用到对话" });
    await user.hover(quote);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("将选中文字添加到已有对话的草稿中");
    await user.unhover(quote);
    const ask = toolbar.getByRole("button", { name: "问 AI" });
    await user.hover(ask);
    await screen.findByText("在浮窗中新建对话，围绕选中文字提问");
    expect(ask).toHaveAccessibleDescription("在浮窗中新建对话，围绕选中文字提问");
    expect(mocks.begin).not.toHaveBeenCalled();
    await user.click(ask);
    expect(mocks.begin).toHaveBeenCalledExactlyOnceWith("ask", expect.objectContaining({ text: "selected excerpt" }), mocks.scope);
  });
  it("describes a new chat without promising a window when floating chat is off", async () => {
    mocks.floating = false;
    const user = userEvent.setup();
    renderWithI18n(<Example />, { locale: "zh-Hans" });
    selectText();
    await user.hover(screen.getByRole("button", { name: "问 AI" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("在新对话中围绕选中文字提问");
  });
  it("prepares the selected action only after an explicit click", async () => {
    const user = userEvent.setup(); renderWithI18n(<Example />); selectText();
    const menu = screen.getByRole("toolbar", { name: "Actions for selected text" });
    expect(within(menu).getAllByRole("button")).toHaveLength(4);
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
    expect(mocks.hydrate).not.toHaveBeenCalled();
    await user.click(within(menu).getByRole("button", { name: "Quote in chat" }));
    expect(mocks.begin).toHaveBeenCalledWith("quote", expect.objectContaining({ text: "selected excerpt", source: source.source, visibility: "workspace" }), mocks.scope);
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  });
  it("exposes the append action under the real More menu", async () => {
    const user = userEvent.setup(); renderWithI18n(<Example />); selectText();
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add to existing issue" }));
    expect(mocks.begin).toHaveBeenCalledWith("append_issue", expect.any(Object), mocks.scope);
  });
  it("keeps the portaled More item from activating the editor's container focus handler", async () => {
    const user = userEvent.setup();
    const focusEditor = vi.fn(() => {
      screen.getByText("selected excerpt").focus();
      document.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    // ContentEditor focuses its end on non-interactive container mousedown.
    // React portals retain this ancestor even though the menu lives in body.
    renderWithI18n(<div onMouseDown={(event) => {
      if (!(event.target as Element).closest("a, button, input, textarea, [role='button'], [data-node-view-wrapper]")) focusEditor();
    }}><Example inline /></div>);
    selectText(true);
    await user.click(screen.getByRole("button", { name: "More" }));
    const item = await screen.findByRole("menuitem", { name: "Add to existing issue" });
    expect(screen.getByRole("toolbar")).not.toContainElement(item);
    await user.click(item);
    expect(focusEditor).not.toHaveBeenCalled();
    expect(mocks.begin).toHaveBeenCalledExactlyOnceWith("append_issue", expect.objectContaining({ text: "selected excerpt" }), mocks.scope);
  });
  it("lets keyboard users enter the toolbar, navigate actions and restore source focus", async () => {
    const user = userEvent.setup(); renderWithI18n(<Example />); const element = selectText(true);
    await user.tab(); expect(screen.getByRole("button", { name: "Quote in chat" })).toHaveFocus();
    await user.keyboard("{ArrowRight}"); expect(screen.getByRole("button", { name: "Ask AI" })).toHaveFocus();
    await user.keyboard("{End}"); expect(screen.getByRole("button", { name: "More" })).toHaveFocus();
    await user.keyboard("{Home}"); expect(screen.getByRole("button", { name: "Quote in chat" })).toHaveFocus();
    await user.keyboard("{Escape}"); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument(); expect(element).toHaveFocus();
  });
  it("closes only More on the first Escape and does not steal unrelated focus", async () => {
    const user = userEvent.setup(); renderWithI18n(<Example />); selectText(true);
    await user.tab(); await user.keyboard("{End}{Enter}");
    expect(await screen.findByRole("menuitem")).toHaveFocus();
    await user.keyboard("{Escape}"); await waitFor(() => expect(screen.queryByRole("menuitem")).not.toBeInTheDocument());
    expect(screen.getByRole("toolbar")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Unrelated action" }));
    expect(screen.getByRole("button", { name: "Unrelated action" })).toHaveFocus();
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  });
  it("rechecks live editor state on action and after asynchronous hydration", async () => {
    let clean = true; const user = userEvent.setup(); renderWithI18n(<Example canCapture={() => clean} />); selectText();
    clean = false; await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(mocks.hydrate).not.toHaveBeenCalled(); expect(mocks.begin).not.toHaveBeenCalled();
    clean = true; selectText();
    let finish!: (ready: boolean) => void;
    mocks.hydrate.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    mocks.valid = false;
    await act(async () => finish(true));
    expect(mocks.begin).not.toHaveBeenCalled();
  });
  it("dismisses selection loss, input and IME composition while leaving copy untouched", () => {
    renderWithI18n(<Example />); const element = selectText();
    expect(fireEvent.copy(element)).toBe(true);
    act(() => { document.getSelection()?.removeAllRanges(); fireEvent(document, new Event("selectionchange")); });
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    selectText(); fireEvent.input(element); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    fireEvent.compositionStart(element); selectText(); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    fireEvent.compositionEnd(element); selectText(); expect(screen.getByRole("toolbar")).toBeInTheDocument();
  });
  it("keeps inline actions in the supplied editor slot and dismisses hidden retained popups", () => {
    const view = renderWithI18n(<Example inline />); const element = selectText();
    expect(element.parentElement).toContainElement(screen.getByRole("toolbar"));
    view.rerender(<Example inline visible={false} />); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    view.rerender(<Example inline />); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    expect(screen.getByText("selected excerpt")).toBe(element);
  });
});
