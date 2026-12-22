import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import { accountRouteKey, inboxPath, parseAccountPath, type AccountInboxDestination } from "@multica/core/paths";
import { useScopeHistoryStore } from "@multica/core/navigation";
import type { InboxEntry } from "@multica/core/inbox";
import type { CollaborationNotificationWindow } from "@multica/core/collaboration";
import type { InboxItem } from "@multica/core/types";
import { AppLink, NavigationProvider, useNavigation, type NavigationAdapter } from "../navigation";
import { ScrollRestorationProvider, type ScrollRestorationAdapter } from "../platform/scroll-restoration";
import { renderWithI18n } from "../test/i18n";
import { UnifiedInboxPage } from "./unified-inbox-page";

// Core entry.test.ts owns the decision matrix. This suite owns navigation races and panel admission.
const f = vi.hoisted(() => ({ entry: vi.fn(), list: vi.fn(), summary: vi.fn(), collab: vi.fn(), anchor: vi.fn(), window: vi.fn(), panelCommit: vi.fn(), ready: true, unavailable: false, workspaces: [{ id: "00000000-0000-4000-8000-000000000002", slug: "space", name: "Space" }] }));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ws = { id: id(2), slug: "space", name: "Space" };
vi.mock("@multica/core/workspace", () => ({ useWorkspaceList: () => ({ ready: f.ready, unavailable: f.unavailable, workspaces: f.ready ? f.workspaces : [], refetch: vi.fn() }) }));
vi.mock("@multica/core/collaboration", () => ({
  useCollaborationScope: () => ({ apiScope: "api", server: "server", userId: "00000000-0000-4000-8000-000000000001" }),
  collaborationNotificationsOptions: (_client: unknown, _scope: unknown, _view: unknown, position?: string) => ({ queryKey: position ? ["window", position] : ["notifications"], initialPageParam: undefined, queryFn: position ? f.window : f.collab, getNextPageParam: () => undefined, staleTime: 0 }),
  collaborationNotificationAnchorOptions: () => ({ queryKey: ["anchor"], queryFn: f.anchor, retry: false, staleTime: 0 }),
  collaborationIssueOptions: () => ({ queryKey: ["issue"], queryFn: async () => ({}) }),
}));
vi.mock("@multica/core/inbox", async (original) => ({ ...await original<typeof import("@multica/core/inbox")>(),
  inboxEntryOptions: () => ({ queryKey: ["entry"], queryFn: f.entry, retry: false, staleTime: 0 }),
  inboxListOptions: () => ({ queryKey: ["list"], queryFn: f.list, retry: false }),
  inboxUnreadSummaryOptions: () => ({ queryKey: ["summary"], queryFn: f.summary, retry: false, staleTime: 0 }),
  useWorkspaceInboxRealtime: vi.fn(),
}));
vi.mock("@multica/core/realtime", () => ({ useCollaborationRealtime: vi.fn() }));
vi.mock("../modals/registry", () => ({ ModalRegistry: () => null }));
vi.mock("../selection-actions/selection-action-host", () => ({ SelectionActionHost: () => <div data-testid="selection-action-host" /> }));
vi.mock("../chat/floating-chat", () => ({ FloatingChat: () => <div data-testid="floating-chat" /> }));
vi.mock("../collaboration/notifications-page", () => ({ CollaborationNotificationsPage: ({ headerSlot, renderHeader, isAnchorCommitAllowed }: { headerSlot?: ReactNode; renderHeader?: (actions: ReactNode) => ReactNode; isAnchorCommitAllowed?: () => boolean }) =>
  <div>{renderHeader ? renderHeader(<button type="button">Collaboration actions</button>) : headerSlot}Collaboration panel<button onClick={() => { if (isAnchorCommitAllowed?.() !== false) f.panelCommit(); }}>Commit pending anchor</button></div> }));
vi.mock("./components/inbox-page", () => ({ InboxPage: ({ headerSlot, renderHeader }: { headerSlot?: ReactNode; renderHeader?: (actions: ReactNode) => ReactNode }) => <div>{renderHeader ? renderHeader(<button type="button">Inbox actions</button>) : headerSlot}Workspace panel</div> }));
vi.mock("./components/unified-actionable-view", () => ({
  UnifiedActionableView: ({ renderHeader, onBrowseAll, onFallbackToAll }: { renderHeader?: () => ReactNode; onBrowseAll?: () => void; onFallbackToAll?: () => void }) => (
    <div>
      {renderHeader?.()}
      Actionable panel
      <button type="button" onClick={onBrowseAll}>Browse all action</button>
      <button type="button" onClick={onFallbackToAll}>Simulate 404 fallback</button>
    </div>
  ),
}));

const clients: QueryClient[] = [];
beforeEach(() => {
  f.ready = true; f.unavailable = false;
  f.workspaces = [ws];
  useScopeHistoryStore.setState({ inboxOwner: null, inboxPaths: {}, recentInboxPath: null, inboxWorkspaceId: null, workspacePath: null });
  f.entry.mockResolvedValue(snapshot()); f.list.mockResolvedValue([snapshot().workspace.oldest_unread!.item]);
  f.summary.mockResolvedValue([]);
  f.collab.mockResolvedValue({ items: [], unread_count: 0 });
  f.anchor.mockResolvedValue(collaborationWindow()); f.window.mockResolvedValue(collaborationWindow());
});
afterEach(() => { clients.splice(0).forEach((client) => client.clear()); vi.clearAllMocks(); vi.unstubAllGlobals(); });
function snapshot(): InboxEntry {
  const item: InboxItem = { id: id(3), workspace_id: id(2), recipient_id: id(1), recipient_type: "member", actor_id: null, actor_type: "system", issue_id: id(4), type: "new_comment", severity: "info", title: "Ordinary", body: null, issue_status: null, read: false, archived: false, created_at: "2026-12-09T00:00:00Z", details: { comment_id: id(5) } };
  const candidate = { id: id(3), workspace_id: id(2), group_kind: "issue" as const, group_id: id(4), attention_at: item.created_at, attention_order: "1796774400000000", item };
  return { entry_version: 1, evaluated_at: "2026-12-09T10:00:00Z", workspace: { status: "ready", workspace_id: ws.id, unread_count: 1, active_count: 1, oldest_unread: candidate, newest_active: candidate }, collaboration: { status: "ready", unread_count: 0, active_count: 0, oldest_unread: null, newest_active: null } };
}
function collaborationSnapshot(): InboxEntry {
  const notification = { id: id(6), issue_id: id(7), event_seq: "1", kind: "comment", is_mention: false, source_kind: "comment" as const, source_id: id(8), issue_title: "Shared", can_open: true, created_at: "2026-12-08T00:00:00Z", read_at: null, archived_at: null };
  const candidate = { id: notification.id, attention_at: notification.created_at, attention_order: "1796688000000000", notification };
  return { ...snapshot(), collaboration: { status: "ready", unread_count: 1, active_count: 1, oldest_unread: candidate, newest_active: candidate } };
}
function collaborationWindow(): CollaborationNotificationWindow {
  return { window_version: 1, view: "unread", anchor_id: id(6), position_cursor: `ni1.position.${"a".repeat(43)}`, newer_cursor: null, next_cursor: null, unread_count: 1, items: [collaborationSnapshot().collaboration.oldest_unread!.notification] };
}
function OutsideNavigation() {
  const navigation = useNavigation();
  return <aside><AppLink href="/account?view=current">Open another section</AppLink>
    <button onClick={() => navigation.back()}>Browser back</button></aside>;
}
function mount(initial = inboxPath({ workspaceId: ws.id }), intent: Partial<NavigationAdapter> = {}, restoration: ScrollRestorationAdapter = { get: () => undefined }, seed?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }); clients.push(client);
  seed?.(client);
  const push = vi.fn(), replace = vi.fn();
  function tree(path: string, extra: Partial<NavigationAdapter> = {}) {
    const url = new URL(path, "https://test.invalid");
    const destination = parseAccountPath(path) as AccountInboxDestination;
    return <QueryClientProvider client={client}><NavigationProvider value={{ pathname: url.pathname, searchParams: url.searchParams, hash: url.hash, navigationKey: 1, push, replace, back: vi.fn(), getShareableUrl: (value) => value, ...intent, ...extra }}><OutsideNavigation /><ScrollRestorationProvider adapter={restoration}><UnifiedInboxPage destination={destination} /></ScrollRestorationProvider></NavigationProvider></QueryClientProvider>;
  }
  const rendered = renderWithI18n(tree(initial));
  return { client, push, replace, navigate: (path: string, extra: Partial<NavigationAdapter> = {}) => rendered.rerender(tree(path, extra)) };
}
it("validates the ordinary row before one exact navigation and ignores later unread refresh", async () => {
  const setViewState = vi.fn();
  const view = mount(undefined, {}, { get: () => undefined, setViewState });
  const loading = screen.getByRole("status");
  expect(loading).toHaveTextContent("Finding the oldest unread message...");
  expect(loading.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
  const target = inboxPath({ source: "workspace", workspaceId: ws.id, itemId: id(3), issueId: id(4), commentId: id(5), inboxFilter: "all" });
  await waitFor(() => expect(view.replace).toHaveBeenCalledWith(target));
  expect(setViewState).toHaveBeenCalledWith("inbox-bypass-filters", "true", accountRouteKey(target));
  expect(f.list).toHaveBeenCalled();
  act(() => view.client.setQueryData(["entry"], { ...snapshot(), collaboration: { ...snapshot().collaboration, unread_count: 20 } }));
  expect(view.replace).toHaveBeenCalledTimes(1);
  view.navigate(target);
  expect(await screen.findByText("Workspace panel")).toBeVisible();
  expect(loading).not.toBeInTheDocument();
  expect(screen.getAllByRole("heading", { name: "Inbox" })).toHaveLength(1);
});
it("revalidates the current representative even when a previous ordinary list is cached with infinite freshness", async () => {
  const view = mount(undefined, {}, undefined, (client) => client.setQueryData(["list"], [{ ...snapshot().workspace.oldest_unread!.item, id: id(9) }]));
  const target = inboxPath({ source: "workspace", workspaceId: ws.id, itemId: id(3), issueId: id(4), commentId: id(5), inboxFilter: "all" });
  await waitFor(() => expect(view.replace).toHaveBeenCalledExactlyOnceWith(target));
  expect(f.list).toHaveBeenCalled();
});
it("finishes the same entry when realtime replaces its joined query", async () => {
  let resolve!: (value: InboxEntry) => void;
  f.entry.mockImplementation(() => new Promise<InboxEntry>((done) => { resolve = done; }));
  const view = mount(undefined, {}, undefined, (client) => client.setQueryData(["entry"], snapshot()));
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(1));
  act(() => { void view.client.invalidateQueries({ queryKey: ["entry"] }); });
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(2));
  act(() => { void view.client.invalidateQueries({ queryKey: ["entry"] }); });
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(3));
  await act(async () => resolve(snapshot()));
  await waitFor(() => expect(view.replace).toHaveBeenCalledExactlyOnceWith(inboxPath({ source: "workspace", workspaceId: ws.id, itemId: id(3), issueId: id(4), commentId: id(5), inboxFilter: "all" })));
  expect(f.entry).toHaveBeenCalledTimes(3);
});
it("keeps a manual navigation ahead of the replacement entry request", async () => {
  let resolve!: (value: InboxEntry) => void;
  f.entry.mockImplementation(() => new Promise<InboxEntry>((done) => { resolve = done; }));
  const view = mount(undefined, {}, undefined, (client) => client.setQueryData(["entry"], snapshot()));
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(1));
  act(() => { void view.client.invalidateQueries({ queryKey: ["entry"] }); });
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(2));
  await userEvent.click(screen.getByRole("link", { name: "Open another section" }));
  await act(async () => resolve(snapshot()));
  expect(view.replace).not.toHaveBeenCalled();
  expect(f.entry).toHaveBeenCalledTimes(2);
});
it("does not restart a cancelled entry without a replacement", async () => {
  f.entry.mockImplementation(() => new Promise<InboxEntry>(() => {}));
  const view = mount(undefined, {}, undefined, (client) => client.setQueryData(["entry"], snapshot()));
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(1));
  await act(async () => { await view.client.cancelQueries({ queryKey: ["entry"] }); });
  expect(await screen.findByText("Could not compare both message sources. Retry or choose a source to browse.")).toBeVisible();
  expect(f.entry).toHaveBeenCalledTimes(1);
  expect(view.replace).not.toHaveBeenCalled();
});
it("surfaces a replacement query failure without retrying the entry", async () => {
  let reject!: (error: Error) => void;
  f.entry.mockImplementation(() => new Promise<InboxEntry>((_done, fail) => { reject = fail; }));
  const view = mount(undefined, {}, undefined, (client) => client.setQueryData(["entry"], snapshot()));
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(1));
  act(() => { void view.client.invalidateQueries({ queryKey: ["entry"] }); });
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(2));
  await act(async () => reject(new ApiError("Unavailable", 503, "Unavailable")));
  expect(await screen.findByText("Could not compare both message sources. Retry or choose a source to browse.")).toBeVisible();
  expect(screen.queryByText("Finding the oldest unread message...")).not.toBeInTheDocument();
  expect(f.entry).toHaveBeenCalledTimes(2);
  expect(view.replace).not.toHaveBeenCalled();
});
it("keeps ordinary target validation on the replacement list without recomputing the entry", async () => {
  let resolve!: (value: InboxItem[]) => void;
  f.list.mockImplementation(() => new Promise<InboxItem[]>((done) => { resolve = done; }));
  const view = mount(undefined, {}, undefined, (client) => client.setQueryData(["list"], [snapshot().workspace.oldest_unread!.item], { updatedAt: 1 }));
  await waitFor(() => expect(f.list).toHaveBeenCalledTimes(1));
  act(() => { void view.client.invalidateQueries({ queryKey: ["list"] }); });
  await waitFor(() => expect(f.list).toHaveBeenCalledTimes(2));
  await act(async () => resolve([snapshot().workspace.oldest_unread!.item]));
  await waitFor(() => expect(view.replace).toHaveBeenCalledTimes(1));
  expect(f.entry).toHaveBeenCalledTimes(1);
});
it("follows a replacement anchor while retaining its selected notification and window", async () => {
  let resolve!: (value: CollaborationNotificationWindow) => void;
  f.entry.mockResolvedValue(collaborationSnapshot());
  f.anchor.mockImplementation(() => new Promise<CollaborationNotificationWindow>((done) => { resolve = done; }));
  const view = mount(undefined, {}, undefined, (client) => {
    client.setQueryData(["anchor"], collaborationWindow());
    void client.fetchQuery({ queryKey: ["anchor"], queryFn: f.anchor, staleTime: 0 }).catch(() => undefined);
  });
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(1));
  act(() => { void view.client.invalidateQueries({ queryKey: ["anchor"], refetchType: "all" }); });
  await waitFor(() => expect(f.anchor).toHaveBeenCalledTimes(2));
  await act(async () => resolve(collaborationWindow()));
  await waitFor(() => expect(view.replace).toHaveBeenCalledExactlyOnceWith(inboxPath({ source: "collaboration", notificationId: id(6), issueId: id(7), commentId: id(8), inboxFilter: "unread", windowPosition: collaborationWindow().position_cursor })));
  expect(view.client.getQueryData(["window", collaborationWindow().position_cursor])).toMatchObject({ pages: [collaborationWindow()], pageParams: [undefined] });
  expect(f.entry).toHaveBeenCalledTimes(1);
});
it.each(["replacement", "cancel"])("handles %s during a remembered stable window read without selecting another message", async (action) => {
  let resolve!: (value: CollaborationNotificationWindow) => void;
  const data = collaborationSnapshot();
  data.workspace.oldest_unread = null; data.workspace.unread_count = 0;
  data.collaboration.oldest_unread = null; data.collaboration.unread_count = 0;
  f.entry.mockResolvedValue(data);
  f.window.mockImplementation(() => f.window.mock.calls.length <= 2
    ? new Promise<CollaborationNotificationWindow>((done) => { resolve = done; })
    : Promise.resolve(collaborationWindow()));
  const path = inboxPath({ source: "collaboration", notificationId: id(6), issueId: id(7), commentId: id(8), inboxFilter: "unread", windowPosition: collaborationWindow().position_cursor });
  useScopeHistoryStore.setState({ inboxOwner: JSON.stringify(["api", id(1)]), recentInboxPath: path });
  const key = ["window", collaborationWindow().position_cursor];
  const view = mount(undefined, {}, undefined, (client) => {
    client.setQueryData(key, { pages: [collaborationWindow()], pageParams: [undefined] });
    void client.fetchInfiniteQuery({ queryKey: key, queryFn: f.window, initialPageParam: undefined, getNextPageParam: () => undefined, staleTime: 0 }).catch(() => undefined);
  });
  await waitFor(() => expect(f.entry).toHaveBeenCalledTimes(1));
  if (action === "replacement") {
    act(() => { void view.client.invalidateQueries({ queryKey: key, refetchType: "all" }); });
    await waitFor(() => expect(f.window).toHaveBeenCalledTimes(2));
    await act(async () => resolve(collaborationWindow()));
    await waitFor(() => expect(view.replace).toHaveBeenCalledExactlyOnceWith(path));
  } else {
    await act(async () => { await view.client.cancelQueries({ queryKey: key }); });
    expect(await screen.findByText("Could not compare both message sources. Retry or choose a source to browse.")).toBeVisible();
    expect(f.window).toHaveBeenCalledTimes(1);
    expect(view.replace).not.toHaveBeenCalled();
  }
  expect(f.anchor).not.toHaveBeenCalled();
  expect(f.entry).toHaveBeenCalledTimes(1);
});
it("cancels a pending automatic request synchronously on a manual tab selection", async () => {
  let resolve!: (value: InboxEntry) => void;
  f.entry.mockImplementation(() => new Promise<InboxEntry>((done) => { resolve = done; }));
  const view = mount();
  await userEvent.click(screen.getByRole("tab", { name: /Collaboration/ }));
  expect(view.push).toHaveBeenCalledWith(inboxPath({ source: "collaboration", inboxFilter: "unread" }));
  await act(async () => resolve(snapshot()));
  expect(view.replace).not.toHaveBeenCalled();
});
it.each(["sidebar", "history"])("keeps a pending %s navigation ahead of a late automatic entry before the route commits", async (action) => {
  let resolve!: (value: InboxEntry) => void;
  f.entry.mockImplementation(() => new Promise<InboxEntry>((done) => { resolve = done; }));
  const view = mount();
  await waitFor(() => expect(resolve).toBeTypeOf("function"));
  await userEvent.click(action === "sidebar" ? screen.getByRole("link", { name: "Open another section" }) : screen.getByRole("button", { name: "Browser back" }));
  // An outgoing page can rerender while Next is still loading its replacement.
  view.navigate(inboxPath({ workspaceId: ws.id }));
  await act(async () => resolve(snapshot()));
  expect(view.replace).not.toHaveBeenCalled();
});
it("cancels entry during target validation when an outside navigation starts", async () => {
  let resolve!: (value: InboxItem[]) => void;
  f.list.mockImplementation(() => new Promise<InboxItem[]>((done) => { resolve = done; }));
  const view = mount();
  await waitFor(() => expect(resolve).toBeTypeOf("function"));
  await userEvent.click(screen.getByRole("link", { name: "Open another section" }));
  await act(async () => resolve([snapshot().workspace.oldest_unread!.item]));
  expect(view.replace).not.toHaveBeenCalled();
});
it("does not start entry when workspace discovery finishes after an outside navigation", async () => {
  f.ready = false;
  const view = mount();
  await userEvent.click(screen.getByRole("link", { name: "Open another section" }));
  f.ready = true;
  view.navigate(inboxPath({ workspaceId: ws.id }));
  await waitFor(() => expect(f.entry).toHaveBeenCalled());
  expect(view.replace).not.toHaveBeenCalled();
});
it("allows a pending automatic request to finish after clicking the noninteractive page background", async () => {
  let resolve!: (value: InboxEntry) => void;
  f.entry.mockImplementation(() => new Promise<InboxEntry>((done) => { resolve = done; }));
  const view = mount();
  await waitFor(() => expect(resolve).toBeTypeOf("function"));
  fireEvent.pointerDown(screen.getByRole("main"), { button: 0 });
  await act(async () => resolve(snapshot()));
  await waitFor(() => expect(view.replace).toHaveBeenCalledTimes(1));
});
it("blocks a child anchor immediately on source navigation and re-enables it for the next route", async () => {
  const path = inboxPath({ source: "collaboration", notificationId: id(6), issueId: id(7) });
  const view = mount(path);
  await screen.findByText("Collaboration panel");
  await userEvent.click(screen.getByRole("tab", { name: /Workspace/ }));
  expect(view.push).toHaveBeenCalledWith(inboxPath({ source: "workspace", workspaceId: ws.id, inboxFilter: "all" }));
  await userEvent.click(screen.getByRole("button", { name: "Commit pending anchor" }));
  expect(f.panelCommit).not.toHaveBeenCalled();
  view.navigate(path, { navigationKey: 2 });
  await userEvent.click(screen.getByRole("button", { name: "Commit pending anchor" }));
  expect(f.panelCommit).toHaveBeenCalledTimes(1);
});
it("blocks a child anchor on an outside navigation before the committed route changes", async () => {
  mount(inboxPath({ source: "collaboration", notificationId: id(6), issueId: id(7) }));
  await userEvent.click(screen.getByRole("link", { name: "Open another section" }));
  await userEvent.click(screen.getByRole("button", { name: "Commit pending anchor" }));
  expect(f.panelCommit).not.toHaveBeenCalled();
});
it("keeps a specified selection through refresh without creating an automatic entry", async () => {
  const path = inboxPath({ source: "workspace", workspaceId: ws.id, issueId: id(4), commentId: id(5) });
  const view = mount(path);
  await screen.findByText("Workspace panel");
  await act(async () => { await view.client.invalidateQueries({ queryKey: ["entry"] }); });
  expect(view.replace).not.toHaveBeenCalled();
});
it("recomputes an unavailable candidate at most once before committing", async () => {
  f.list.mockResolvedValue([]);
  const view = mount();
  await screen.findByText("Messages changed before opening. Choose a message from the list or retry.");
  expect(f.entry).toHaveBeenCalledTimes(2);
  expect(view.replace).not.toHaveBeenCalled();
});
it("keeps manual collaboration browsing available when workspace discovery fails", async () => {
  f.ready = false; f.unavailable = true;
  const view = mount();
  expect(await screen.findByText("Workspaces could not be loaded. Collaboration messages are still available.")).toBeVisible();
  await userEvent.click(screen.getByRole("tab", { name: /Collaboration/ }));
  expect(view.push).toHaveBeenCalledWith(inboxPath({ source: "collaboration", inboxFilter: "unread" }));
  expect(view.replace).not.toHaveBeenCalled();
});
it("shows desktop loading until the explicitly requested workspace is ready", async () => {
  vi.stubGlobal("desktopAPI", { pickDirectory: vi.fn() });
  f.ready = false;
  const path = inboxPath({ source: "workspace", workspaceId: ws.id });
  const view = mount(path);
  expect(await screen.findByRole("status")).toHaveAttribute("data-slot", "page-loading");
  expect(screen.queryByText("Workspace panel")).not.toBeInTheDocument();
  f.ready = true;
  view.navigate(path);
  expect(await screen.findByText("Workspace panel")).toBeInTheDocument();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(view.replace).not.toHaveBeenCalled();
});

it("offers a valid workspace without silently replacing an unavailable explicit workspace", async () => {
  const view = mount(inboxPath({ source: "workspace", workspaceId: id(9) }));
  const picker = await screen.findByRole("combobox");
  expect(picker).toHaveValue("");
  expect(screen.queryByText("Workspace panel")).not.toBeInTheDocument();
  expect(view.push).not.toHaveBeenCalled();
  expect(view.replace).not.toHaveBeenCalled();
  expect(screen.getByRole("tab", { name: /Workspace/ })).toBeEnabled();
  await userEvent.selectOptions(picker, ws.id);
  expect(view.push).toHaveBeenCalledExactlyOnceWith(inboxPath({ source: "workspace", workspaceId: ws.id, inboxFilter: "all" }));
});
it("restores history without comparing unread messages", async () => {
  const view = mount(inboxPath({ workspaceId: ws.id }), { isHistoryTraversal: true });
  await waitFor(() => expect(view.replace).toHaveBeenCalledWith(inboxPath({ source: "workspace", workspaceId: ws.id, inboxFilter: "all" })));
  expect(view.replace).toHaveBeenCalledTimes(1);
});
it("displays unread counts in the workspace selector options", async () => {
  const secondWs = { id: id(10), slug: "second", name: "Second" };
  const thirdWs = { id: id(11), slug: "third", name: "Third" };
  f.workspaces = [ws, secondWs, thirdWs];
  f.summary.mockResolvedValue([
    { workspace_id: ws.id, count: 1 },
    { workspace_id: secondWs.id, count: 120 },
    { workspace_id: thirdWs.id, count: 0 },
  ]);
  mount(inboxPath({ source: "workspace", workspaceId: ws.id, inboxFilter: "all" }));
  const picker = await screen.findByRole("combobox");
  await waitFor(() => {
    const labels = Array.from(picker.querySelectorAll("option")).map((option) => option.textContent);
    expect(labels).toEqual(["Choose workspace", "Space · 1", "Second · 99+", "Third"]);
  });
});
it("mounts SelectionActionHost and FloatingChat only in the workspace inbox panel", async () => {
  mount(inboxPath({ source: "workspace", workspaceId: ws.id, inboxFilter: "all" }));
  expect(await screen.findByTestId("selection-action-host")).toBeInTheDocument();
  expect(screen.getByTestId("floating-chat")).toBeInTheDocument();
  mount(inboxPath({ source: "collaboration", inboxFilter: "unread" }));
  await waitFor(() => expect(screen.getByText("Collaboration panel")).toBeInTheDocument());
  expect(screen.getAllByTestId("selection-action-host")).toHaveLength(1);
  expect(screen.getAllByTestId("floating-chat")).toHaveLength(1);
});
it("reuses a fresh matching ordinary list and avoids eager summary or collaboration queries on single-workspace entry", async () => {
  const target = inboxPath({ source: "workspace", workspaceId: ws.id, itemId: id(3), issueId: id(4), commentId: id(5), inboxFilter: "all" });
  const view = mount(undefined, {}, undefined, (client) => client.setQueryData(["list"], [snapshot().workspace.oldest_unread!.item]));
  await waitFor(() => expect(view.replace).toHaveBeenCalledExactlyOnceWith(target));
  expect(f.list).not.toHaveBeenCalled();
  expect(f.summary).not.toHaveBeenCalled();
  expect(f.collab).not.toHaveBeenCalled();
});
it("lands on actionable when account.action_required_count > 0 and supports switching to All or 404 fallback", async () => {
  f.entry.mockResolvedValue({
    ...snapshot(),
    account: {
      action_required_count: 3,
      unread_count: 5,
      all_workspaces_unread_count: 4,
      all_workspaces_action_required_count: 2,
    },
  });
  const view = mount();
  const actionableTarget = inboxPath({ source: "actionable" });
  await waitFor(() => expect(view.replace).toHaveBeenCalledExactlyOnceWith(actionableTarget));
  view.navigate(actionableTarget);
  expect(await screen.findByText("Actionable panel")).toBeVisible();
  const actionableTab = screen.getByRole("tab", { name: /Actionable/ });
  expect(actionableTab).toHaveAttribute("aria-selected", "true");
  const actionableBadge = actionableTab.querySelector('[data-inbox-tab-badge="action-required"]');
  expect(actionableBadge?.textContent).toBe("3");
  expect(actionableBadge?.className).toContain("h-5");
  expect(actionableBadge?.className).toContain("min-w-5");
  expect(actionableBadge?.className).toContain("rounded-full");
  expect(actionableBadge?.className).toContain("group-data-active/inbox-tab:bg-surface");

  await userEvent.click(screen.getByRole("tab", { name: /^All/ }));
  expect(view.push).toHaveBeenCalledWith(inboxPath({ source: "workspace", workspaceId: ws.id, inboxFilter: "all" }));

  await userEvent.click(screen.getByRole("button", { name: "Simulate 404 fallback" }));
  expect(view.replace).toHaveBeenLastCalledWith(inboxPath({ source: "workspace", workspaceId: ws.id, inboxFilter: "all" }));
});
