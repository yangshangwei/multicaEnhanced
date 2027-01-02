import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectionOperation } from "@multica/core/selection-actions";

const h = vi.hoisted(() => ({
  operation: null as SelectionOperation | null,
  activeSessionId: null as string | null,
  current: true, floating: true, pathname: "/space/issues/issue", push: vi.fn(), close: vi.fn(), discard: vi.fn(), open: vi.fn(), active: vi.fn(),
  query: vi.fn(), send: vi.fn(), fail: false,
}));
vi.mock("@multica/core/selection-actions", () => ({
  isSelectionScopeCurrent: () => h.current,
  selectionSourceAccessOptions: () => ({ queryKey: ["source"] }),
  useSelectionActionStore: { getState: () => ({ operation: h.operation, operations: h.operation ? [h.operation] : [], update: (_id: string, _scope: unknown, patch: object) => { h.operation = { ...h.operation!, ...patch }; return true; } }) },
}));
vi.mock("@multica/core/chat", () => {
  const getState = () => ({ activeSessionId: h.activeSessionId, floatingChatEnabled: h.floating, setActiveSession: h.active, setOpen: h.open });
  return { useChatStore: Object.assign((select: (state: ReturnType<typeof getState>) => unknown) => select(getState()), { getState }) };
});
vi.mock("@multica/core/chat/selection-queries", () => ({ selectionChatSessionOptions: () => ({ queryKey: ["target"] }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ fetchQuery: h.query, invalidateQueries: vi.fn() }) }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ chat: () => "/space/chat" }),
}));
vi.mock("../navigation", () => ({ useNavigation: () => ({ pathname: h.pathname, push: h.push }) }));
vi.mock("../i18n", async () => {
  const strings = (await import("../locales/en/selection-actions.json")).default;
  return { useT: () => ({ t: (read: (value: typeof strings) => string) => read(strings) }) };
});
vi.mock("../selection-actions/excerpt-preview", () => ({ SelectionExcerptPreview: ({ excerpt }: { excerpt: { text: string } }) => <blockquote>{excerpt.text}</blockquote> }));
vi.mock("./components/new-chat-button", () => ({ AgentPicker: ({ onSelect }: { onSelect: (agent: { id: string }) => void }) => <button onClick={() => onSelect({ id: "agent" })}>choose agent</button> }));
vi.mock("./components/chat-input", () => ({ ChatInput: ({ draftKeyOverride, onSend, disabled }: { draftKeyOverride: string; disabled: boolean; onSend: (...args: unknown[]) => Promise<boolean> }) => <button disabled={disabled} data-testid="input" data-draft-key={draftKeyOverride} onClick={() => void onSend("question", undefined, vi.fn(), [])}>send</button> }));
vi.mock("./components/use-chat-controller", () => ({ useChatController: () => ({
  sessions: [{ id: "existing", title: "Existing conversation", status: "active" }], availableAgents: [], user: { id: "viewer" },
  activeAgent: h.operation?.targetId ? { id: "agent", name: "Agent" } : null, uploadEnabled: true,
  isAgentRuntimeBound: true, handleSend: h.send,
}) }));
import { SelectionChatActions } from "./selection-chat-actions";
function operation(action: "quote" | "ask"): SelectionOperation {
  return { id: "op", action, draftKey: "selection:op", scope: { server: "server", viewerId: "viewer", workspaceId: "workspace", generation: 0 }, excerpt: { version: 1, text: "selected", label: "source", source: { kind: "issue_description", issueId: "issue" }, visibility: "workspace", capturedAt: "now" }, revision: 0, status: "draft", execution: "none", handoff: "pending" };
}
beforeEach(() => {
  vi.clearAllMocks(); h.current = true; h.floating = true; h.activeSessionId = null; h.pathname = "/space/issues/issue";
  h.query.mockImplementation(async ({ queryKey }) => queryKey[0] === "source" ? true : { id: "existing", workspace_id: "workspace", status: "active" });
  h.send.mockImplementation(async () => { h.operation = { ...h.operation!, sessionId: "created", status: "saved" }; return true; });
});
describe("selection chat action handoff", () => {
  it("requires an explicit existing conversation and only opens its draft", async () => {
    h.operation = operation("quote"); render(<SelectionChatActions operation={h.operation} onClose={h.close} onDiscard={h.discard} />);
    expect(screen.getByRole("button", { name: "Quote and open chat" })).toBeDisabled();
    const picker = screen.getByRole("combobox", { name: "Choose conversation" });
    expect(screen.getByLabelText("Choose conversation", { exact: true })).toBe(picker);
    expect(picker).toHaveAttribute("aria-label", "Choose conversation");
    fireEvent.change(picker, { target: { value: "existing" } });
    expect(picker).toHaveAccessibleName("Choose conversation");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Quote and open chat" })); });
    expect(h.query).toHaveBeenCalledTimes(2); expect(h.operation.targetId).toBe("existing");
    expect(h.active).toHaveBeenCalledWith("existing"); expect(h.open).toHaveBeenCalledWith(true); expect(h.close).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled();
  });
  it("preselects the currently active conversation and supports discarding from the dialog", () => {
    h.activeSessionId = "existing"; h.operation = operation("quote");
    render(<SelectionChatActions operation={h.operation} onClose={h.close} onDiscard={h.discard} />);
    expect(screen.getByRole("combobox", { name: "Choose conversation" })).toHaveValue("existing");
    expect(screen.getByRole("button", { name: "Quote and open chat" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(h.discard).toHaveBeenCalledOnce();
  });
  it("opens the chat page when floating chat is disabled without changing the preference", async () => {
    h.floating = false; h.operation = operation("quote"); render(<SelectionChatActions operation={h.operation} onClose={h.close} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "existing" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Quote and open chat" })); });
    expect(h.push).toHaveBeenCalledWith("/space/chat?session=existing"); expect(h.open).not.toHaveBeenCalled(); expect(h.floating).toBe(false);
  });
  it("does not replace a disappeared selected target with a new chat", async () => {
    h.operation = operation("quote"); h.query.mockResolvedValueOnce(true).mockResolvedValueOnce(null);
    render(<SelectionChatActions operation={h.operation} onClose={h.close} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "existing" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Quote and open chat" })); });
    expect(h.active).not.toHaveBeenCalled(); expect(h.send).not.toHaveBeenCalled(); expect(h.close).not.toHaveBeenCalled();
  });
  it("uses an independent question draft and opens the accepted session in place in the inbox", async () => {
    h.pathname = "/account";
    h.operation = { ...operation("ask"), targetId: "agent" };
    render(<SelectionChatActions operation={h.operation} onClose={h.close} />);
    expect(screen.getByText(/a floating window on this page/)).toBeVisible();
    expect(screen.getByTestId("input")).toHaveAttribute("data-draft-key", "selection:op"); expect(h.active).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByTestId("input")); });
    expect(h.active).toHaveBeenCalledWith("created"); expect(h.close).toHaveBeenCalledOnce();
    expect(h.open).toHaveBeenCalledWith(true);
    expect(h.push).not.toHaveBeenCalled();
  });
  it.each([["/space/chat", true], ["/account", false]] as const)("describes the chat page for %s with floating enabled=%s", (path, floating) => {
    h.pathname = path;
    h.floating = floating;
    h.operation = operation("ask");
    render(<SelectionChatActions operation={h.operation} onClose={h.close} />);
    expect(screen.getByText(/on the AI Chat page/)).toBeVisible();
    expect(screen.queryByText(/floating window/)).toBeNull();
  });
  it("retains an unknown first-send result and cannot submit it again", () => {
    h.operation = { ...operation("ask"), targetId: "agent", sessionId: "created", status: "unknown" };
    render(<SelectionChatActions operation={h.operation} onClose={h.close} />);
    expect(screen.getByTestId("input")).toBeDisabled(); expect(screen.getByRole("alert")).toHaveTextContent("Result unknown"); expect(h.send).not.toHaveBeenCalled();
  });
  it("keeps the ask draft closeable without a duplicate discard button", () => {
    h.operation = { ...operation("ask"), targetId: "agent" };
    render(<SelectionChatActions operation={h.operation} onClose={h.close} onDiscard={h.discard} />);
    expect(screen.queryByRole("button", { name: "Discard" })).not.toBeInTheDocument();
  });
  it("discards a late target lookup after identity changes", async () => {
    h.operation = operation("quote"); h.query.mockImplementation(async () => { h.current = false; return true; });
    render(<SelectionChatActions operation={h.operation} onClose={h.close} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "existing" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Quote and open chat" })); });
    expect(h.active).not.toHaveBeenCalled(); expect(h.close).not.toHaveBeenCalled();
  });
  it("opens the floating chat window in place from the unified inbox when floating chat is enabled", async () => {
    h.pathname = "/account";
    h.floating = true;
    h.operation = operation("quote");
    render(<SelectionChatActions operation={h.operation} onClose={h.close} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "existing" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Quote and open chat" })); });
    expect(h.active).toHaveBeenCalledWith("existing");
    expect(h.open).toHaveBeenCalledWith(true);
    expect(h.push).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledOnce();
  });
});
