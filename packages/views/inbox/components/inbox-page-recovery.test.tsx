import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { inboxKeys } from "@multica/core/inbox/queries";
import { useInboxFilterStore } from "@multica/core/inbox/filter-store";
import type { InboxItem } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { NavigationProvider } from "../../navigation";
import { InboxPage } from "./inbox-page";
import enInbox from "../../locales/en/inbox.json";

const mocks = vi.hoisted(() => ({
  listInbox: vi.fn(),
  listArchivedInbox: vi.fn(),
  listSnoozedInbox: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  compact: false,
}));

vi.mock("@multica/core/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@multica/core/api")>(),
  getApi: () => mocks,
  api: { listInbox: mocks.listInbox, listArchivedInbox: mocks.listArchivedInbox, listSnoozedInbox: mocks.listSnoozedInbox },
}));
vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "workspace-1",
  useOptionalWorkspaceId: () => "workspace-1",
}));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    inbox: () => "/acme/inbox",
    issueDetail: (id: string) => `/acme/issues/${id}`,
    triage: () => "/acme/triage",
    myIssues: () => "/acme/my-issues",
  }),
}));
vi.mock("@multica/ui/hooks/use-mobile", () => ({ useIsCompact: () => mocks.compact }));
vi.mock("react-resizable-panels", () => ({
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
}));
vi.mock("@multica/ui/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => null,
}));
vi.mock("../../issues/components", () => ({
  // The issue editor's own suite owns editing. This stand-in proves whether
  // inbox recovery preserves its child's mounted instance and unsent input.
  IssueDetail: ({ leadingAction }: { leadingAction?: ReactNode }) => <section aria-label="Issue detail">
    {leadingAction}
    <textarea aria-label="Reply draft" defaultValue="" />
  </section>,
  StatusIcon: () => null,
  issueHighlightMementoKey: (id: string) => `highlight:${id}`,
}));
vi.mock("./inbox-list", () => ({
  InboxList: ({ items, view, onSelect }: { items: InboxItem[]; view: string; onSelect: (item: InboxItem) => void }) => <div>
    {items.map((item) => <button key={item.id} onClick={() => onSelect(item)}>{item.title}</button>)}
    {items.length === 0 && <p>{view === "archived" ? "No archived notifications" : view === "snoozed" ? "No snoozed notifications" : "No notifications"}</p>}
  </div>,
}));
vi.mock("./inbox-filter-menu", () => ({ InboxFilterMenu: () => null }));
vi.mock("./inbox-list-item", () => ({ useTimeAgo: () => () => "just now" }));
vi.mock("./inbox-detail-label", () => ({ useTypeLabels: () => ({}) }));
vi.mock("./inbox-context-menu", () => ({ InboxContextMenuProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../modals/use-issue-limit-upgrade-prompt", () => ({ useIssueLimitUpgradePrompt: () => vi.fn() }));

const clients: QueryClient[] = [];
const notification: InboxItem = {
  id: "notification-1", workspace_id: "workspace-1", recipient_type: "member", recipient_id: "member-1",
  actor_type: "agent", actor_id: "agent-1", type: "new_comment", severity: "info", issue_id: "issue-1",
  title: "Review release checklist", body: null, issue_status: null, issue_priority: null,
  read: true, archived: false, created_at: "2026-10-09T00:00:00Z", details: null,
};

function renderInbox(archived: boolean, cached = false, selected = false, snoozed = false, seedOther = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  clients.push(client);
  const queryKey = snoozed ? inboxKeys.snoozed("workspace-1") : archived ? inboxKeys.archived("workspace-1") : inboxKeys.list("workspace-1");
  if (seedOther) {
    client.setQueryData(archived ? inboxKeys.list("workspace-1") : inboxKeys.archived("workspace-1"), []);
    if (!snoozed) client.setQueryData(inboxKeys.snoozed("workspace-1"), []);
    if (snoozed) client.setQueryData(inboxKeys.list("workspace-1"), []);
  }
  if (cached) client.setQueryData(queryKey, [{ ...notification, archived, ...(snoozed ? { snoozed_until: "2030-06-16T09:00:00Z", snooze_revision: 1 } : {}) }]);
  const params = new URLSearchParams();
  if (archived) params.set("view", "archived");
  if (snoozed) params.set("view", "snoozed");
  if (selected) params.set("issue", notification.issue_id!);
  const view = renderWithI18n(
    <QueryClientProvider client={client}>
      <NavigationProvider value={{ push: mocks.push, replace: mocks.replace, back: vi.fn(), pathname: "/acme/inbox", searchParams: params, hash: "", getShareableUrl: (path) => path }}>
        <InboxPage />
      </NavigationProvider>
    </QueryClientProvider>,
  );
  return { ...view, client, queryKey };
}

beforeEach(() => {
  mocks.listInbox.mockReset().mockResolvedValue([]);
  mocks.listArchivedInbox.mockReset().mockResolvedValue([]);
  mocks.listSnoozedInbox.mockReset().mockResolvedValue([]);
  mocks.replace.mockReset();
  mocks.push.mockReset();
  mocks.compact = false;
  useInboxFilterStore.setState({ filtersByWorkspace: {} });
});
afterEach(() => { for (const client of clients.splice(0)) client.clear(); });

describe("InboxPage query recovery", () => {
  it("keeps the snoozed URL through a cold error and retry", async () => {
    const snoozed = { ...notification, snoozed_until: "2030-06-16T09:00:00Z", snooze_revision: 1 };
    mocks.listSnoozedInbox.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue([snoozed]);
    renderInbox(false, false, true, true);

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load snoozed notifications");
    expect(screen.queryByText("No snoozed notifications")).not.toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("button", { name: notification.title })).toBeInTheDocument();
    expect(mocks.listSnoozedInbox).toHaveBeenCalledTimes(2);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("retains the successful empty snoozed view", async () => {
    renderInbox(false, false, false, true);

    expect(await screen.findByText("No snoozed notifications")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each([false, true])("retries a cold failure and preserves its selected URL (archived: %s)", async (archived) => {
    const request = archived ? mocks.listArchivedInbox : mocks.listInbox;
    request.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue([{ ...notification, archived }]);
    renderInbox(archived, false, true);
    expect(await screen.findByRole("alert")).toHaveTextContent(/load.*notifications/i);
    expect(screen.queryByRole("heading", { name: enInbox.welcome.title })).not.toBeInTheDocument();
    expect(screen.queryByText("No notifications")).not.toBeInTheDocument();
    expect(screen.queryByText("No archived notifications")).not.toBeInTheDocument();
    expect(screen.queryByText("Your inbox is empty")).not.toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: notification.title })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Reply draft" })).toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(2);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each([false, true])("retains cached notifications and an open reply through refresh failure (archived: %s)", async (archived) => {
    const user = userEvent.setup();
    const request = archived ? mocks.listArchivedInbox : mocks.listInbox;
    request.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue([{ ...notification, archived }]);
    const view = renderInbox(archived, true, true);
    const row = screen.getByRole("button", { name: notification.title });
    const editor = screen.getByRole("textbox", { name: "Reply draft" });
    await user.type(editor, "Keep my unsent reply");
    await act(async () => { await view.client.refetchQueries({ queryKey: view.queryKey, exact: true }); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh notifications");
    expect(screen.getByRole("button", { name: notification.title })).toBe(row);
    expect(screen.getByRole("textbox", { name: "Reply draft" })).toBe(editor);
    expect(editor).toHaveValue("Keep my unsent reply");
    expect(editor).toHaveFocus();
    expect(mocks.replace).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Reply draft" })).toBe(editor);
    expect(editor).toHaveValue("Keep my unsent reply");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("offers retry in the compact detail without discarding its reply", async () => {
    mocks.compact = true;
    mocks.listInbox.mockRejectedValue(new Error("Offline"));
    const view = renderInbox(false, true, true);
    const editor = screen.getByRole("textbox", { name: "Reply draft" });
    await userEvent.setup().type(editor, "Compact reply");
    await act(async () => { await view.client.refetchQueries({ queryKey: view.queryKey, exact: true }); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh notifications");
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "Reply draft" })).toBe(editor);
    expect(editor).toHaveValue("Compact reply");
  });

  it.each([false, true])("welcomes a confirmed empty inbox and keeps both navigation actions (compact: %s)", async (compact) => {
    mocks.compact = compact;
    renderInbox(false);
    expect(await screen.findByRole("heading", { name: enInbox.welcome.title })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Your inbox is empty")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: enInbox.welcome.open_issues }));
    expect(mocks.push).toHaveBeenCalledWith("/acme/my-issues");
    await userEvent.setup().click(screen.getByRole("button", { name: enInbox.welcome.open_snoozed }));
    expect(mocks.replace).toHaveBeenCalledWith("/acme/inbox?view=snoozed");
    expect(screen.getByText("No snoozed notifications")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: enInbox.welcome.title })).not.toBeInTheDocument();
  });

  it.each(["archived", "snoozed"] as const)("waits for %s history before showing a welcome", async (kind) => {
    let finish!: (items: InboxItem[]) => void;
    const request = kind === "archived" ? mocks.listArchivedInbox : mocks.listSnoozedInbox;
    request.mockImplementation(() => new Promise<InboxItem[]>((resolve) => { finish = resolve; }));
    const { client } = renderInbox(false, false, false, false, false);
    await waitFor(() => expect(client.getQueryData(inboxKeys.list("workspace-1"))).toEqual([]));
    expect(screen.queryByRole("heading", { name: enInbox.welcome.title })).not.toBeInTheDocument();
    await act(async () => finish([]));
    expect(await screen.findByRole("heading", { name: enInbox.welcome.title })).toBeInTheDocument();
  });

  it.each(["archived", "snoozed"] as const)("keeps the directory when %s history exists or cannot be read", async (kind) => {
    const request = kind === "archived" ? mocks.listArchivedInbox : mocks.listSnoozedInbox;
    request.mockResolvedValue([{ ...notification, archived: kind === "archived" }]);
    const { client } = renderInbox(false, false, false, false, false);
    const key = kind === "archived" ? inboxKeys.archived("workspace-1") : inboxKeys.snoozed("workspace-1");
    await waitFor(() => expect(client.getQueryData(key)).toHaveLength(1));
    expect(screen.getByText("No notifications")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: enInbox.welcome.title })).not.toBeInTheDocument();
    // An empty retained cache with a failed refresh is not proof of no history.
    act(() => { client.setQueryData(key, []); });
    request.mockRejectedValue(new Error("Unavailable"));
    await act(async () => { await client.refetchQueries({ queryKey: key, exact: true }); });
    expect(client.getQueryState(key)?.status).toBe("error");
    expect(screen.queryByRole("heading", { name: enInbox.welcome.title })).not.toBeInTheDocument();
  });

  it("does not present filtered empty results as a first-use inbox", async () => {
    useInboxFilterStore.getState().toggleUnreadOnly("workspace-1");
    renderInbox(false);
    expect(await screen.findByText("No notifications")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: enInbox.welcome.title })).not.toBeInTheDocument();
  });

  it("shows recovery after an empty inbox refresh fails", async () => {
    const { client, queryKey } = renderInbox(false);
    await screen.findByRole("heading", { name: enInbox.welcome.title });
    mocks.listInbox.mockRejectedValue(new Error("Offline"));
    await act(async () => { await client.refetchQueries({ queryKey, exact: true }); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh notifications");
    expect(screen.queryByRole("heading", { name: enInbox.welcome.title })).not.toBeInTheDocument();
  });

  it("defers archived and snoozed fetches while the main inbox has active notifications", async () => {
    mocks.listInbox.mockResolvedValue([notification]);
    renderInbox(false, false, false, false, false);
    await waitFor(() => expect(mocks.listInbox).toHaveBeenCalledTimes(1));
    expect(mocks.listArchivedInbox).not.toHaveBeenCalled();
    expect(mocks.listSnoozedInbox).not.toHaveBeenCalled();
  });
});
