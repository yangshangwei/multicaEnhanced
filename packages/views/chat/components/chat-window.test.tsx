import { forwardRef, useImperativeHandle, useRef } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { DRAFT_NEW_SESSION, useChatStore } from "@multica/core/chat";
import { chatKeys } from "@multica/core/chat/queries";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { projectKeys } from "@multica/core/projects/queries";
import { renderWithI18n } from "../../test/i18n";
import { ChatWindow } from "./chat-window";

function TestChatLauncher() {
  const isOpen = useChatStore((s) => s.isOpen);
  const toggle = useChatStore((s) => s.toggle);
  return (
    <button
      type="button"
      data-chat-launcher=""
      aria-haspopup="dialog"
      aria-controls="floating-chat-window"
      aria-expanded={isOpen}
      onClick={toggle}
    >
      Ask Multica
    </button>
  );
}

const requests = vi.hoisted(() => ({ sessions: vi.fn(), messages: vi.fn(), pending: vi.fn(), send: vi.fn() }));
vi.mock("@multica/core/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/api")>(),
  api: {
    listChatSessions: requests.sessions, listChatMessagesPage: requests.messages,
    listChatDraftRestores: vi.fn().mockResolvedValue([]), getPendingChatTask: requests.pending,
    sendChatMessage: requests.send,
  },
}));
vi.mock("@multica/core/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/chat")>();
  return {
    ...actual,
    useChatStore: actual.createChatStore({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }),
  };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1",
  useOptionalWorkspaceId: () => "ws-1" ,
}));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "user-1" } };
  return { useAuthStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), { getState: () => state }) };
});
vi.mock("@multica/core/agents", () => ({
  isAgentRuntimeBound: () => true,
  useAgentPresenceDetail: () => ({ availability: "online" }),
  useCustomizeConversationStartersHref: () => undefined,
  useWorkspaceAgentAvailability: () => "available",
}));
vi.mock("@multica/views/issues/components", () => ({ canAssignAgent: () => true }));
vi.mock("@multica/core/shortcuts", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/shortcuts")>(),
  useShortcut: () => null,
}));
vi.mock("@multica/core/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/logger")>();
  return { ...actual, createLogger: () => actual.noopLogger };
});
vi.mock("./use-chat-project-context-support", () => ({ useChatProjectContextSupport: () => true }));
vi.mock("./use-chat-context-items", () => ({ useChatContextItems: () => [] }));
vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("./chat-message-list", () => ({ ChatMessageList: ({ messages }: { messages: { id: string; content: string }[] }) => <div>{messages.map((message) => <p key={message.id} data-testid={message.id}>{message.content}</p>)}</div>, ChatMessageSkeleton: () => <p>Loading messages</p> }));
vi.mock("./chat-empty-state", () => ({ EmptyState: () => <p>Start a conversation</p> }));
vi.mock("./new-chat-button", () => ({ AgentPicker: () => <button type="button">Choose an agent</button> }));
vi.mock("../../editor", async () => ({
  ...await vi.importActual<typeof import("../../editor/use-upload-gate")>("../../editor/use-upload-gate"),
  ...await vi.importActual<typeof import("../../editor/use-composer-submit")>("../../editor/use-composer-submit"),
  useFileDropZone: () => ({ isDragOver: false, dropZoneProps: {} }),
  FileDropOverlay: () => null,
  // Tiptap has its own suite. Keep the actual ChatInput, draft store, portal
  // controls and focus handoff, with a native editor whose identity is visible.
  ContentEditor: forwardRef(function Editor({ value, onUpdate, showBubbleMenu, isVisible = true }: { value: string; onUpdate: (text: string) => void; showBubbleMenu?: boolean; isVisible?: boolean }, forwardedRef) {
    const ref = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(forwardedRef, () => ({
      focus: () => ref.current?.focus(),
      blur: () => ref.current?.blur(),
      getMarkdown: () => ref.current?.value ?? "",
      clearContent: () => { if (ref.current) ref.current.value = ""; },
      hasActiveUploads: () => false,
      flushPendingUpdate: () => null,
      adoptContent: (text: string) => { if (ref.current) ref.current.value = text; },
    }));
    return <>
      <textarea ref={ref} aria-label="Chat message" defaultValue={value} onChange={(event) => onUpdate(event.target.value)} />
      {isVisible && showBubbleMenu && <DropdownMenu>
        <DropdownMenuTrigger>Heading styles</DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem>Normal text</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>}
    </>;
  }),
}));
const geometry = vi.hoisted(() => ({ toggleExpand: vi.fn(), startDrag: vi.fn() }));
vi.mock("./use-chat-resize", () => ({
  useChatResize: () => ({ renderX: 30, renderY: 40, renderWidth: 480, renderHeight: 640, boundsReady: true, isDragging: false, ...geometry }),
}));

const clients: QueryClient[] = [];
const initialStore = useChatStore.getState();

function renderChat(withProject = false, cold = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  clients.push(client);
  client.setQueryData(workspaceKeys.agents("ws-1"), [{ id: "agent-1", name: "Multica", runtime_id: "runtime-1", owner_id: "user-1", archived_at: null }]);
  client.setQueryData(workspaceKeys.members("ws-1"), []);
  const projects = withProject ? [{ id: "project-1", title: "Launch Plan", icon: null, status: "in_progress" }] : [];
  client.setQueryData(projectKeys.list("ws-1"), { projects });
  if (withProject) useChatStore.setState({ selectedProjectId: "project-1" });
  if (!cold) client.setQueryData(chatKeys.sessions("ws-1"), []);
  client.setQueryData(chatKeys.pendingTasks("ws-1"), { tasks: [] });
  client.setQueryData(chatKeys.pendingTasksHasAny("ws-1"), { has_pending: false });
  const view = renderWithI18n(
    <QueryClientProvider client={client}>
      <button type="button">Page action</button>
      <ChatWindow />
      <TestChatLauncher />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  geometry.toggleExpand.mockClear();
  geometry.startDrag.mockClear();
  useChatStore.setState(initialStore, true);
  requests.sessions.mockReset();
  requests.messages.mockReset();
  requests.pending.mockReset();
  requests.send.mockReset();
});
afterEach(() => { for (const client of clients.splice(0)) client.clear(); vi.restoreAllMocks(); });

describe("ChatWindow visibility and focus", () => {
  // Focus transition and readiness cases live in use-chat-input-focus.test.ts.
  it("keeps the closed composer mounted, inert, and out of the accessibility tree", () => {
    const { container } = renderChat();
    const composer = container.querySelector("textarea");
    expect(composer).not.toBeNull();
    expect(composer?.closest("[inert]")).not.toBeNull();
    expect(composer?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByRole("textbox", { name: "Chat message" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "AI Chat" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore AI Chat" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask Multica" })).toBeEnabled();
  });

  it("moves and expands from the title bar without stealing clicks on its controls", async () => {
    const user = userEvent.setup();
    renderChat();
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    const dialog = screen.getByRole("dialog", { name: "AI Chat" });
    expect(dialog).toHaveAttribute("id", "floating-chat-window");
    expect(dialog).toHaveStyle({ left: "30px", top: "40px", width: "480px", height: "640px" });
    expect(dialog.querySelectorAll("[data-chat-resize-handle]")).toHaveLength(8);
    const bar = dialog.querySelector("[data-chat-titlebar]")!;
    fireEvent.pointerDown(bar, { button: 0 });
    fireEvent.doubleClick(bar);
    const button = within(dialog).getByRole("button", { name: "New chat", expanded: false });
    fireEvent.pointerDown(button);
    fireEvent.doubleClick(button);
    expect(geometry.startDrag).toHaveBeenCalledExactlyOnceWith(expect.anything(), "move");
    expect(geometry.toggleExpand).toHaveBeenCalledOnce();
    act(() => useChatStore.getState().setExpanded(true));
    expect(dialog.querySelector("[data-chat-resize-handle]")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Restore" })).toBeEnabled();
  });

  it("opens on the composer and restores the launcher without losing a draft", async () => {
    const user = userEvent.setup();
    renderChat();
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    const dialog = screen.getByRole("dialog", { name: "AI Chat" });
    const composer = within(dialog).getByRole("textbox", { name: "Chat message" });
    expect(composer).toHaveFocus();
    await user.type(composer, "Unsent chat draft");
    await user.click(within(dialog).getByRole("button", { name: "Minimize" }));
    expect(screen.queryByRole("dialog", { name: "AI Chat" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask Multica" })).toHaveFocus();
    const restore = screen.getByRole("button", { name: "Restore AI Chat" });
    expect(restore).toHaveTextContent("Draft");
    await user.click(restore);
    expect(restore).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Chat message" })).toBe(composer);
    expect(composer).toHaveValue("Unsent chat draft");
    expect(useChatStore.getState().inputDrafts[DRAFT_NEW_SESSION]).toBe("Unsent chat draft");
    expect(composer).toHaveFocus();
  });

  it("shows running and unread changes for the minimized session without opening it", async () => {
    const { client } = renderChat();
    const session = { id: "session-1", agent_id: "agent-1", title: "Current", status: "active", has_unread: false };
    act(() => {
      client.setQueryData(chatKeys.sessions("ws-1"), [session]);
      client.setQueryData(chatKeys.messagesPage(session.id), { pages: [{ messages: [] }], pageParams: [null] });
      client.setQueryData(chatKeys.pendingTask(session.id), { task_id: "task-1", status: "running" });
      useChatStore.getState().setActiveSession(session.id);
      useChatStore.getState().setOpen(true);
    });
    await userEvent.click(screen.getByRole("button", { name: "Minimize" }));
    const restore = screen.getByRole("button", { name: "Restore AI Chat" });
    expect(restore).toHaveTextContent("Running");
    act(() => {
      client.setQueryData(chatKeys.pendingTask(session.id), {});
      client.setQueryData(chatKeys.sessions("ws-1"), [{ ...session, has_unread: true }]);
    });
    await waitFor(() => expect(restore).toHaveTextContent("Unread"));
    expect(restore).not.toHaveTextContent("Running");
    expect(useChatStore.getState().isOpen).toBe(false);
  });

  it("dismisses an open history popup and returns focus when chat closes from a portal", async () => {
    const user = userEvent.setup();
    renderChat();
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    await user.click(screen.getByRole("button", { name: "New chat", expanded: false }));
    const emptyHistory = await screen.findByText("No previous chats");
    const popup = emptyHistory.closest<HTMLElement>('[data-slot="popover-content"]');
    act(() => { popup?.focus(); });
    expect(popup).toHaveFocus();
    act(() => { useChatStore.getState().setOpen(false); });
    await waitFor(() => expect(screen.queryByText("No previous chats")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Ask Multica" })).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "AI Chat" })).not.toBeInTheDocument();
  });

  it("closes the composer add menu without unmounting the editor or restoring a hidden trigger", async () => {
    const user = userEvent.setup();
    renderChat();
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    const composer = screen.getByRole("textbox", { name: "Chat message" });
    await user.type(composer, "Keep this draft");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("menuitem", { name: "Image or files" })).toBeInTheDocument();
    act(() => { useChatStore.getState().setOpen(false); });
    await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Image or files" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Ask Multica" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    expect(screen.getByRole("textbox", { name: "Chat message" })).toBe(composer);
    expect(composer).toHaveValue("Keep this draft");
  });

  it("dismisses the project picker while retaining its context and composer", async () => {
    const user = userEvent.setup();
    renderChat(true);
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    const composer = screen.getByRole("textbox", { name: "Chat message" });
    await user.type(composer, "Project draft");
    await user.click(screen.getByRole("button", { name: "Change project context" }));
    expect(await screen.findByPlaceholderText("Search projects...")).toBeInTheDocument();
    act(() => { useChatStore.getState().setOpen(false); });
    await waitFor(() => expect(screen.queryByPlaceholderText("Search projects...")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Ask Multica" })).toHaveFocus();
    expect(useChatStore.getState().selectedProjectId).toBe("project-1");
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    expect(screen.getByRole("textbox", { name: "Chat message" })).toBe(composer);
    expect(composer).toHaveValue("Project draft");
  });

  it("dismisses the retained editor's formatting popup without losing its draft", async () => {
    const user = userEvent.setup();
    renderChat();
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    const composer = screen.getByRole("textbox", { name: "Chat message" });
    await user.type(composer, "Formatted draft");
    await user.click(screen.getByRole("button", { name: "Heading styles" }));
    expect(await screen.findByRole("menuitem", { name: "Normal text" })).toBeInTheDocument();
    act(() => { useChatStore.getState().setOpen(false); });
    await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Normal text" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Ask Multica" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    expect(screen.getByRole("textbox", { name: "Chat message" })).toBe(composer);
    expect(composer).toHaveValue("Formatted draft");
  });
});


describe("Chat history query recovery", () => {
  it("distinguishes a cold failure from empty history and disables retry while fetching", async () => {
    let resolveRetry!: (sessions: []) => void;
    const request = requests.sessions
      .mockRejectedValueOnce(new Error("Offline"))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }));
    const user = userEvent.setup();
    renderChat(false, true);
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    await user.click(screen.getByRole("button", { name: "New chat", expanded: false }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load conversations");
    expect(screen.queryByText("No previous chats")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Retrying…" })).toBeDisabled();
    await act(async () => { resolveRetry([]); });
    expect(await screen.findByText("No previous chats")).toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("preserves the history row and composer draft after a cached refresh failure", async () => {
    const session = { id: "session-1", agent_id: "agent-1", title: "Keep this conversation", status: "active", updated_at: "2026-10-11T00:00:00Z", has_unread: false };
    requests.sessions.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue([]);
    const user = userEvent.setup();
    const { client } = renderChat();
    act(() => { client.setQueryData(chatKeys.sessions("ws-1"), [session]); });
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    const editor = screen.getByRole("textbox", { name: "Chat message" });
    await user.type(editor, "Keep my draft");
    await user.click(screen.getByRole("button", { name: "New chat", expanded: false }));
    const row = screen.getByText(session.title);
    await act(async () => { await client.refetchQueries({ queryKey: chatKeys.sessions("ws-1"), exact: true }); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh conversations");
    expect(screen.getByText(session.title)).toBe(row);
    expect(screen.getByRole("textbox", { name: "Chat message" })).toBe(editor);
    expect(editor).toHaveValue("Keep my draft");
    expect(screen.queryByText("No previous chats")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No previous chats")).toBeInTheDocument();
    expect(editor).toHaveValue("Keep my draft");
  });
});


// Real QueryClient owns the cold/cached retry lifecycle; page tests only check wiring.
describe("Chat message query recovery", () => {
  it.each([false, true])("keeps one bubble per send and Stop when history arrives before the receipt (repeated text: %s)", async (repeated) => {
    const user = userEvent.setup();
    const { client } = renderChat();
    const sessionId = "session-1";
    const text = "Retain this sending message";
    const receipt = { message_id: "message-1", task_id: "task-1", created_at: "2026-10-11T00:00:00Z" };
    const echoed = {
      id: receipt.message_id, chat_session_id: sessionId, role: "user", content: text,
      task_id: receipt.task_id, created_at: receipt.created_at,
    };
    const history = repeated ? [{ ...echoed, id: "earlier-message", task_id: "earlier-task" }] : [];
    const initialPage = { messages: history, has_more: false, limit: 50, next_cursor: null };
    const expectedCount = history.length + 1;
    let accept!: (value: typeof receipt) => void;
    requests.send.mockReturnValue(new Promise<typeof receipt>((resolve) => { accept = resolve; }));
    requests.messages.mockResolvedValue(initialPage);
    requests.pending.mockResolvedValue({});
    act(() => {
      client.setQueryData(chatKeys.sessions("ws-1"), [{ id: sessionId, agent_id: "agent-1", title: "Existing conversation", status: "active", has_unread: false }]);
      client.setQueryData(chatKeys.pendingTask(sessionId), {});
      client.setQueryData(chatKeys.messagesPage(sessionId), { pages: [initialPage], pageParams: [null] });
      useChatStore.getState().setActiveSession(sessionId);
    });
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    await user.type(screen.getByRole("textbox", { name: "Chat message" }), text);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getAllByText(text, { selector: "p" })).toHaveLength(expectedCount));

    await act(async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: chatKeys.messagesPage(sessionId) }),
        client.invalidateQueries({ queryKey: chatKeys.pendingTask(sessionId) }),
      ]);
    });
    expect(screen.getAllByText(text, { selector: "p" })).toHaveLength(expectedCount);
    expect(screen.getByRole("button", { name: /^Stop/ })).toBeInTheDocument();
    expect(requests.send).toHaveBeenCalledTimes(1);
    expect(requests.messages).toHaveBeenCalledTimes(1);
    expect(requests.pending).toHaveBeenCalledTimes(1);

    // Realtime can write the user message before the send request resolves.
    const updatedPage = { ...initialPage, messages: [...history, echoed] };
    requests.messages.mockResolvedValue(updatedPage);
    act(() => {
      client.setQueryData(chatKeys.messagesPage(sessionId), { pages: [updatedPage], pageParams: [null] });
    });
    expect(await screen.findByTestId(receipt.message_id)).toHaveTextContent(text);
    expect(screen.getAllByText(text, { selector: "p" })).toHaveLength(expectedCount);
    expect(screen.getByRole("button", { name: /^Stop/ })).toBeInTheDocument();
    await act(async () => { accept(receipt); });
    expect(screen.getAllByText(text, { selector: "p" })).toHaveLength(expectedCount);
  });

  it.each([false, true])("retries messages without replacing the draft (cached: %s)", async (cached) => {
    const user = userEvent.setup();
    const { client } = renderChat();
    const messagePage = { messages: [{ id: "message-1", content: "Retained message", role: "user", created_at: "2026-10-11T00:00:00Z" }], has_more: false };
    requests.messages.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(messagePage);
    act(() => {
      client.setQueryData(chatKeys.sessions("ws-1"), [{ id: "session-1", agent_id: "agent-1", title: "Existing conversation", status: "active", has_unread: false }]);
      client.setQueryData(chatKeys.pendingTask("session-1"), {});
      if (cached) client.setQueryData(chatKeys.messagesPage("session-1"), { pages: [messagePage], pageParams: [null] });
      useChatStore.getState().setActiveSession("session-1");
    });
    await user.click(screen.getByRole("button", { name: "Ask Multica" }));
    const editor = screen.getByRole("textbox", { name: "Chat message" });
    await user.type(editor, "Unsent reply");
    const message = cached ? screen.getByText("Retained message") : null;
    if (cached) await act(async () => { await client.refetchQueries({ queryKey: chatKeys.messagesPage("session-1"), exact: true }); });
    expect(await screen.findByRole("alert")).toHaveTextContent(cached ? "Could not refresh messages" : "Could not load messages");
    expect(screen.queryByText("Start a conversation")).not.toBeInTheDocument();
    if (cached) expect(screen.getByText("Retained message")).toBe(message);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByText("Retained message")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Chat message" })).toBe(editor);
    expect(editor).toHaveValue("Unsent reply");
    expect(useChatStore.getState().activeSessionId).toBe("session-1");
    expect(requests.messages).toHaveBeenCalledTimes(2);
  });
});
