// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { createChatStore, DEFAULT_CHAT_WORKBENCH, registerChatStore } from "@multica/core/chat";
import { chatKeys } from "@multica/core/chat/queries";
import { agentApprovalKeys } from "@multica/core/agent-approvals/queries";
import { I18nProvider } from "@multica/core/i18n/react";
import type { ChatSession } from "@multica/core/types";
import chat from "../../locales/en/chat.json";
import type { ChatController } from "./use-chat-controller";
import type { ChatConversation } from "./chat-conversation";
import { ChatWorkbench } from "./chat-workbench";

vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ agentApprovals: () => "/ws/agents/approvals" }) }));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("./chat-workbench-list", () => ({ ChatWorkbenchList: () => null }));
vi.mock("./use-chat-controller", () => ({
  useChatController: ({ panelSessionId }: { panelSessionId: string }) => ({ activeSessionId: panelSessionId }),
}));
vi.mock("./chat-conversation", () => ({
  ChatConversation: ({ header }: ComponentProps<typeof ChatConversation>) => <>{header?.status}{header?.controls}</>,
}));

function session(id: string): ChatSession {
  return {
    id, title: id, workspace_id: "ws", creator_id: "me", agent_id: "same-agent",
    status: "active", has_unread: false, created_at: "2026-12-01", updated_at: "2026-12-01",
  };
}

function setup(sessionIds: string[]) {
  const storage = new Map<string, string>();
  const store = createChatStore({ storage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, value); },
    removeItem: (key) => { storage.delete(key); },
  } });
  registerChatStore(store);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  store.getState().setWorkbench("ws", "me", { ...DEFAULT_CHAT_WORKBENCH, layout: "overview", sessionIds });
  client.setQueryData(agentApprovalKeys.list("ws", "pending"), []);
  function ui(sessions: ChatSession[], loading = false) {
    const controller = {
      wsId: "ws", user: { id: "me" }, sessions, availableAgents: [], agents: [],
      sessionsHaveData: !loading, sessionsFetching: loading,
    } as unknown as ChatController;
    return (
      <QueryClientProvider client={client}>
        <I18nProvider locale="en" resources={{ en: { chat } }}>
          <ChatWorkbench controller={controller} newChatButton={null} feedback={null}
            onBack={vi.fn()} onStart={vi.fn()} onSnooze={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>
    );
  }
  return { client, ui, saved: () => store.getState().getWorkbench("ws", "me").sessionIds };
}

describe("ChatWorkbench", () => {
  it("keeps saved selection until history resolves and prunes stale, snoozed and archived chats", () => {
    const { ui, saved } = setup(["deleted", "archived", "later", "active"]);
    const view = render(ui([], true));
    expect(saved()).toEqual(["deleted", "archived", "later", "active"]);
    view.rerender(ui([
      { ...session("archived"), status: "archived" },
      { ...session("later"), snoozed_until: "2100-12-01T00:00:00Z" },
      session("active"),
    ]));
    expect(saved()).toEqual(["active"]);
    expect(screen.getByRole("article", { name: "active" })).toBeVisible();
    view.rerender(ui([]));
    expect(saved()).toEqual([]);
  });

  it("maps approval to the exact task, preserves mounted panels during filters and tracks changes", async () => {
    const { client, ui } = setup(["review", "running", "failed"]);
    client.setQueryData(chatKeys.pendingTask("running"), { task_id: "task-2" });
    client.setQueryData(chatKeys.messagesPage("review"), {
      pages: [{ messages: [{ role: "assistant", task_id: "task-1" }] }], pageParams: [null],
    });
    const key = agentApprovalKeys.list("ws", "pending");
    client.setQueryData(key, [{ status: "pending", task_id: "task-1", agent_id: "same-agent" }]);
    render(ui([session("review"), session("running"), {
      ...session("failed"), last_message: {
        role: "assistant", failure_reason: "agent_error", created_at: "2026-12-01", content: "",
      },
    }]));
    const review = screen.getByRole("article", { name: "review" });
    const running = screen.getByRole("article", { name: "running" });
    expect(within(review).getByRole("link", { name: "Needs review" })).toHaveAttribute("href", "/ws/agents/approvals");
    expect(within(running).getByText("Working")).toBeVisible();
    expect(within(screen.getByRole("article", { name: "failed" })).getByText("Failed")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Needs review 1/ }));
    expect(running).not.toBeVisible();
    client.setQueryData(key, []);
    fireEvent.click(await screen.findByRole("button", { name: "Show all" }));
    expect(screen.getByRole("article", { name: "running" })).toBe(running);
    expect(within(review).getByText("Completed")).toBeVisible();
  });
});
