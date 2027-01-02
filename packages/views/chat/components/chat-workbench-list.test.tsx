import { createRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createChatStore, registerChatStore } from "@multica/core/chat";
import { chatKeys } from "@multica/core/chat/queries";
import { I18nProvider } from "@multica/core/i18n/react";
import type { Agent, ChatSession } from "@multica/core/types";
import chat from "../../locales/en/chat.json";
import { ChatWorkbenchList } from "./chat-workbench-list";

vi.mock("../../common/actor-avatar", () => ({ ActorAvatar: () => null }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/agents", () => ({
  useWorkspacePresenceMap: () => ({ byAgent: new Map() }),
}));

function session(id: string, extra: Partial<ChatSession> = {}): ChatSession {
  return {
    id, title: id, workspace_id: "ws", creator_id: "me", agent_id: "a",
    status: "active", has_unread: false,
    created_at: "2026-01-02T03:00:00Z", updated_at: "2026-01-02T03:00:00Z",
    ...extra,
  };
}

const pinned = session("Design", { pinned: true });
const running = session("Speed", { agent_id: "b" });
const recent = session("Release", {
  has_unread: true, unread_count: 2,
  last_message: { content: "**Ready**\nfor review", created_at: "2026-01-03T09:00:00Z", role: "assistant" },
});
const sessions = [
  running, recent, pinned,
  session("Old", { status: "archived" }),
  session("Later", { snoozed_until: "2030-10-12T00:00:00Z" }),
];

function setup() {
  const store = createChatStore({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } });
  registerChatStore(store);
  const client = new QueryClient();
  client.setQueryData(chatKeys.pendingTasks("ws"), {
    tasks: [{ chat_session_id: running.id, task_id: "task", status: "running" }],
  });
  const onToggle = vi.fn();
  const onFocus = vi.fn();
  const searchRef = createRef<HTMLInputElement>();
  const agents = [{ id: "a", name: "Auditor" }, { id: "b", name: "Engineer" }] as Agent[];
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en" resources={{ en: { chat } }}>
        <ChatWorkbenchList
          sessions={sessions}
          agents={agents}
          sessionIds={[pinned.id, recent.id]}
          focusedId={pinned.id}
          onToggle={onToggle}
          onFocus={onFocus}
          searchRef={searchRef}
        />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { onFocus, onToggle, searchRef, store };
}

describe("ChatWorkbenchList", () => {
  it("selects an unchecked row, focuses a selected row and toggles separately without destructive actions", () => {
    const { onToggle, onFocus } = setup();
    const current = screen.getByRole("button", { name: /Design/ });
    expect(current).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("checkbox", { name: /Design/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Release/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Speed/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Speed/ }));
    fireEvent.click(screen.getByRole("button", { name: /Release/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Design/ }));
    expect(onToggle.mock.calls).toEqual([[running], [pinned]]);
    expect(onFocus.mock.calls).toEqual([[recent]]);
    expect(screen.queryByRole("button", { name: /Archive|Delete|Stop/ })).not.toBeInTheDocument();
  });

  it("keeps search independent of collapsed groups and excludes archived or snoozed chats", () => {
    const { searchRef, onToggle } = setup();
    const input = screen.getByRole("searchbox");
    expect(input).toBe(searchRef.current);
    expect(screen.getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
      expect.stringContaining("Design"), expect.stringContaining("Release"), expect.stringContaining("Speed"),
    ]);
    fireEvent.click(screen.getByRole("button", { name: /Pinned/ }));
    expect(screen.queryByRole("checkbox", { name: /Design/ })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: " desIGn " } });
    expect(screen.getByRole("checkbox", { name: /Design/ })).toBeChecked();
    fireEvent.change(input, { target: { value: "engineer" } });
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: /Speed/ })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "Later" } });
    expect(screen.getByText(chat.workbench.no_results)).toBeInTheDocument();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("updates each preview from its own draft and keeps status and unread cues", () => {
    const { store } = setup();
    const release = within(screen.getByRole("button", { name: /Release/ }));
    expect(release.getByText("Ready for review")).toBeInTheDocument();
    expect(release.getByRole("time")).toHaveAttribute("datetime", recent.last_message?.created_at);
    expect(release.getByLabelText(chat.session_history.row_subtitle.new_reply)).toHaveTextContent("2");
    expect(screen.getByText(chat.list.typing)).toBeInTheDocument();
    act(() => store.getState().setInputDraft(recent.id, "Follow up"));
    expect(release.getByText("Follow up")).toBeInTheDocument();
    expect(release.getByText(chat.workbench.draft)).toBeInTheDocument();
    expect(screen.getByText(chat.list.typing)).toBeInTheDocument();
    act(() => store.getState().clearInputDraft(recent.id));
    expect(release.getByText("Ready for review")).toBeInTheDocument();
  });

  it("keeps a running chat identifiable while displaying its unsent draft", () => {
    const { store } = setup();
    const speed = within(screen.getByRole("button", { name: /Speed/ }));
    act(() => store.getState().setInputDraft(running.id, "Next round"));
    expect(speed.getByText("Next round")).toBeInTheDocument();
    expect(speed.getByLabelText(chat.list.typing)).toBeInTheDocument();
  });
});
