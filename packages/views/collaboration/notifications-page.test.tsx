import { withHumanDeliveryContract } from "@multica/core/collaboration/test-fixtures";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultScheduler, notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "@multica/core/api";
import type { CollaborationNotification, CollaborationNotificationView } from "@multica/core/collaboration";
import { accountPath, inboxPath, parseAccountPath, type AccountDestination, type AccountInboxDestination, type AccountNotificationsDestination } from "@multica/core/paths";
import { AppLink, NavigationProvider, type NavigationAdapter } from "../navigation";
import { ScrollRestorationProvider, type ScrollRestorationAdapter } from "../platform/scroll-restoration";
import { renderWithI18n } from "../test/i18n";
import { CollaborationNotificationsPage } from "./notifications-page";

// Core owns wire/filter matrices in api/collaboration-notifications.test.ts;
// this suite owns page wiring, notification identity, actions and recovery.
const viewerId = "00000000-0000-4000-8000-000000000001";
const issueId = "00000000-0000-4000-8000-000000000002";
const secondIssueId = "00000000-0000-4000-8000-000000000012";
const thirdIssueId = "00000000-0000-4000-8000-000000000022";
const fourthIssueId = "00000000-0000-4000-8000-000000000032";
const firstId = "00000000-0000-4000-8000-000000000003";
const secondId = "00000000-0000-4000-8000-000000000004";
const commentId = "00000000-0000-4000-8000-000000000005";
const secondCommentId = "00000000-0000-4000-8000-000000000006";
const runId = "00000000-0000-4000-8000-000000000007";
const bodyId = "00000000-0000-4000-8000-000000000008";
const timestamp = "2026-11-21T10:00:00Z";
const detailMount = vi.hoisted(() => vi.fn());
const realtime = vi.hoisted(() => vi.fn());
const resizableLayout = vi.hoisted(() => ({
  useDefaultLayout: vi.fn(),
  onLayoutChanged: vi.fn(),
}));
vi.mock("react-resizable-panels", () => ({
  useDefaultLayout: (options: unknown) => {
    resizableLayout.useDefaultLayout(options);
    return { defaultLayout: undefined, onLayoutChanged: resizableLayout.onLayoutChanged };
  },
}));
vi.mock("@multica/ui/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children, onLayoutChanged }: { children: React.ReactNode; onLayoutChanged?: (layout: Record<string, number>) => void }) => (
    <div data-testid="resizable-panel-group" data-has-layout-handler={onLayoutChanged ? "true" : "false"}>{children}</div>
  ),
  ResizablePanel: ({ children, id }: { children: React.ReactNode; id?: string }) => (
    <div data-testid={id ? `resizable-panel-${id}` : "resizable-panel"}>{children}</div>
  ),
  ResizableHandle: () => <div data-testid="resizable-handle" />,
}));
vi.mock("@multica/core/auth", () => {
  const state = { status: "authenticated", user: { id: "00000000-0000-4000-8000-000000000001", name: "Viewer" } };
  return { useAuthStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), { getState: () => state }) };
});
vi.mock("@multica/core/realtime", async (original) => ({ ...await original<typeof import("@multica/core/realtime")>(), useCollaborationRealtime: realtime }));
vi.mock("./collaboration-detail", () => ({ CollaborationDetail: ({ destination }: { destination: AccountDestination }) => {
  useEffect(() => { detailMount(destination.issueId); }, [destination.issueId]);
  return <div data-testid="collaboration-preview"><p>{destination.issueId}</p><p data-testid="preview-target">{destination.informationHandoffId ?? destination.runId ?? destination.commentId ?? destination.anchor ?? "issue"}</p><input aria-label="Preview draft" defaultValue="" /></div>;
} }));
const clients: QueryClient[] = [];
afterEach(() => { clients.splice(0).forEach((client) => client.clear()); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function notification(overrides: Partial<CollaborationNotification> = {}): CollaborationNotification {
  return { id: firstId, issue_id: issueId, event_seq: "10", kind: "assigned", is_mention: false,
    source_kind: "issue", source_id: null, issue_title: "Shared issue", can_open: true,
    created_at: timestamp, read_at: null, archived_at: null, ...overrides };
}
function destination(overrides: Partial<AccountNotificationsDestination> = {}): AccountNotificationsDestination {
  return { view: "notifications", notificationView: "unread", notificationId: null, issueId: null, commentId: null, ...overrides };
}
function page(items: CollaborationNotification[], view: CollaborationNotificationView = "unread", nextCursor: string | null = null, unreadCount = 1) {
  return new Response(JSON.stringify({ items, view, unread_count: unreadCount, next_cursor: nextCursor }));
}
function batchReceipt(updatedCount = 1, unreadCount = 0) {
  return new Response(JSON.stringify({ updated_count: updatedCount, unread_count: unreadCount }));
}
function mount(initial: AccountNotificationsDestination | AccountInboxDestination = destination(), locale: "en" | "zh-Hans" = "en", restoration: ScrollRestorationAdapter = { get: () => undefined }, embedded = false, isAnchorCommitAllowed?: () => boolean) {
  setApiInstance(new ApiClient("https://server.example"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const push = vi.fn();
  const replace = vi.fn();
  const content = (current: AccountNotificationsDestination | AccountInboxDestination, intent: Partial<NavigationAdapter> = {}) => {
    const url = new URL(accountPath(current), "https://server.example");
    const nav: NavigationAdapter = { pathname: url.pathname, searchParams: url.searchParams, hash: url.hash,
      push, replace, back: vi.fn(), getShareableUrl: (path) => path, ...intent };
    return <QueryClientProvider client={client}><NavigationProvider value={nav}><AppLink href="/account?view=current">Open another section</AppLink><ScrollRestorationProvider adapter={restoration}>
      <CollaborationNotificationsPage destination={current} embedded={embedded} isAnchorCommitAllowed={isAnchorCommitAllowed} />
    </ScrollRestorationProvider></NavigationProvider></QueryClientProvider>;
  };
  const rendered = renderWithI18n(content(initial), { locale });
  return { ...rendered, client, push, replace, navigate: (current: AccountNotificationsDestination | AccountInboxDestination, intent: Partial<NavigationAdapter> = {}) => rendered.rerender(content(current, intent)) };
}
function row(id: string) {
  const element = document.querySelector<HTMLElement>(`[data-notification-id="${id}"]`);
  if (!element) throw new Error(`Missing notification row ${id}`);
  return within(element);
}

it("previews a line-clamped information exchange without opening or reading it", async () => {
  const message = "Please include the numeric codes and the source of each value.";
  const item = notification({ kind: "information_returned", information_handoff_id: bodyId, information_preview: message });
  const fetch = vi.fn(async (_input: string, _options?: RequestInit) => page([item]));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount();
  const preview = await screen.findByText(message);
  Object.defineProperties(preview, { clientHeight: { value: 60 }, scrollHeight: { value: 100 } });

  await userEvent.hover(preview);
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip).toHaveTextContent("Shared issue");
  expect(tooltip).toHaveTextContent(message);
  expect(view.push).not.toHaveBeenCalled();
  expect(detailMount).not.toHaveBeenCalled();
  expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});

it("opens the exact information exchange from its preview without marking the notification read", async () => {
  const item = notification({ kind: "information_returned", information_handoff_id: bodyId, information_preview: "Only numeric codes are needed." });
  const fetch = vi.fn(async (_input: string, _options?: RequestInit) => page([item], "all"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount(destination({ notificationView: "all" }));
  const preview = await screen.findByText("Only numeric codes are needed.");
  const href = inboxPath({ source: "collaboration", inboxFilter: "all", notificationId: firstId, issueId, informationHandoffId: bodyId });
  expect(screen.getByRole("link", { name: "Shared issue" })).toHaveAttribute("href", href);
  await userEvent.click(preview);
  expect(view.push).toHaveBeenLastCalledWith(href);
  view.navigate(destination({ notificationView: "all", notificationId: firstId, issueId, informationHandoffId: bodyId }));
  expect(screen.getByTestId("preview-target")).toHaveTextContent(bodyId);
  expect(row(firstId).getByRole("button", { name: "Mark read" })).toBeVisible();
  expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});

it("dispatches the unread page with named filters and an unknown loading count", async () => {
  let resolve!: (response: Response) => void;
  const fetch = vi.fn((_input: string) => new Promise<Response>((ready) => { resolve = ready; }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount();
  expect(screen.getByRole("heading", { name: "Collaboration notifications" })).toBeInTheDocument();
  const filters = screen.getByRole("navigation", { name: "Notification views" });
  expect(within(filters).getByRole("link", { name: "Unread" })).toHaveAttribute("aria-current", "page");
  expect(within(filters).getByRole("link", { name: "All" })).toHaveAttribute("href", "/account?view=inbox&source=collaboration&filter=all");
  expect(within(filters).getByRole("link", { name: "Archived" })).toHaveAttribute("href", "/account?view=inbox&source=collaboration&filter=archived");
  expect(screen.getByRole("status", { name: "Loading notifications..." })).toBeInTheDocument();
  expect(screen.queryByText("0 unread")).not.toBeInTheDocument();
  expect(screen.queryByText("No unread notifications.")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Keep up with your collaboration" })).not.toBeInTheDocument();
  await act(async () => resolve(page([notification()])));
  expect(await screen.findByRole("link", { name: "Shared issue" })).toBeInTheDocument();
  expect(screen.getByText("1 unread")).toBeInTheDocument();
  expect(fetch.mock.calls.every(([url]) => String(url).includes("/api/me/collaboration-notifications"))).toBe(true);
});

it.each([
  ["unread", "No unread notifications."],
  ["all", "No notifications to review."],
  ["archived", "No archived notifications."],
] as const)("shows the complete %s empty state while preserving filter navigation", async (view, empty) => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([], view, null, 0))));
  mount(destination({ notificationView: view }));
  expect(await screen.findByText(empty)).toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "Notification views" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  const welcome = screen.getByRole("region", { name: "Keep up with your collaboration" });
  expect(within(welcome).getByRole("link", { name: "View current issues" })).toHaveAttribute("href", accountPath({ view: "current" }));
  expect(within(welcome).getByText("Read collaboration guide")).toBeInTheDocument();
  expect(within(welcome).getByText("Example")).toBeInTheDocument();
  expect(screen.queryByText("Select a notification to view its collaboration issue.")).not.toBeInTheDocument();
});

it("keeps the notification list root and keyboard focus when archiving the final unselected row reveals the welcome", async () => {
  let archived = false;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      archived = true;
      return batchReceipt(1, 0);
    }
    return page(archived ? [] : [notification()], "all", null, archived ? 0 : 1);
  })));
  mount(destination({ notificationView: "all" }));
  await screen.findByRole("link", { name: "Shared issue" });
  const root = screen.getByRole("region", { name: "Notifications" });
  const archive = row(firstId).getByRole("button", { name: "Archive" });
  archive.focus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByRole("region", { name: "Keep up with your collaboration" })).toBeInTheDocument();
  expect(document.querySelector("[data-tab-scroll-root=account-notifications-list]")).toBe(root);
  await waitFor(() => expect(root).toHaveFocus());
});

it("shows a refresh failure instead of a welcome after a previously empty read", async () => {
  let fail = false;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => fail ? new Response("{}", { status: 503 }) : page([], "unread", null, 0))));
  mount();
  expect(await screen.findByRole("region", { name: "Keep up with your collaboration" })).toBeInTheDocument();
  fail = true;
  await userEvent.click(screen.getByRole("button", { name: "Refresh notifications" }));
  expect(await screen.findByText("Could not load collaboration. Try again.")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Keep up with your collaboration" })).not.toBeInTheDocument();
});

it.each(["unread", "all", "archived"] as const)("opens the exact %s notification from its description, date and card padding", async (notificationView) => {
  const item = notification({ source_kind: "comment", source_id: commentId,
    read_at: notificationView === "all" ? timestamp : null, archived_at: notificationView === "archived" ? timestamp : null });
  const fetch = vi.fn(async (_input: string, _options?: RequestInit) => page([item], notificationView));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount(destination({ notificationView }));
  const title = await screen.findByRole("link", { name: "Shared issue" });
  const card = title.closest("li")!;
  const href = `/account?view=inbox&source=collaboration&filter=${notificationView}&notification=${firstId}&issue=${issueId}#comment-${commentId}`;
  for (const target of [card.querySelector("p")!, card.querySelector("time")!, card]) {
    await userEvent.click(target);
    expect(view.push).toHaveBeenCalledExactlyOnceWith(href);
    view.push.mockClear();
  }
  expect(fetch.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
});

it("preserves title middle-click behavior and isolates notification action middle clicks", async () => {
  const fetch = vi.fn(async (_input: string, _options?: RequestInit) => page([notification()]));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount();
  const title = await screen.findByRole("link", { name: "Shared issue" });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    const titleClick = new MouseEvent("auxclick", { bubbles: true, button: 1, cancelable: true });
    fireEvent(title, titleClick);
    expect(titleClick.defaultPrevented).toBe(false);
    for (const action of ["Mark read", "Archive"]) {
      fireEvent(row(firstId).getByRole("button", { name: action }), new MouseEvent("auxclick", { bubbles: true, button: 1, cancelable: true }));
    }
    expect(open).not.toHaveBeenCalled();
    expect(view.push).not.toHaveBeenCalled();
    expect(fetch.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
  } finally { open.mockRestore(); }
});

it("retries a failed later page without losing loaded rows or calling a write", async () => {
  let laterReads = 0;
  const fetch = vi.fn(async (input: string, _options?: RequestInit) => {
    if (new URL(input).searchParams.has("cursor")) {
      laterReads += 1;
      return laterReads === 1 ? new Response("{}", { status: 503 }) : page([notification({ id: secondId, issue_id: secondIssueId, issue_title: "Older notification", event_seq: "9" })]);
    }
    return page([notification()], "unread", "older-page");
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount();
  expect(await screen.findByRole("link", { name: "Shared issue" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("Could not load collaboration. Try again.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Shared issue" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("link", { name: "Older notification" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  expect(laterReads).toBe(2);
  expect(fetch.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
});

it("keeps the list and same-issue draft mounted across exact notification selections", async () => {
  const items = [
    notification({ source_kind: "comment", source_id: commentId, issue_title: "First comment" }),
    notification({ id: secondId, issue_id: secondIssueId, event_seq: "9", source_kind: "comment", source_id: secondCommentId, issue_title: "Second comment" }),
    notification({ id: runId, issue_id: thirdIssueId, event_seq: "8", kind: "ai_failed", run_id: runId, issue_title: "Recorded run" }),
    notification({ id: bodyId, issue_id: fourthIssueId, event_seq: "7", source_kind: "body", issue_title: "Issue requirements" }),
  ];
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page(items, "unread", null, 4))));
  const view = mount();
  const first = await screen.findByRole("link", { name: "First comment" });
  const list = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-notifications-list]")!;
  list.scrollTop = 144;
  expect(first).toHaveAttribute("href", `/account?view=inbox&source=collaboration&filter=unread&notification=${firstId}&issue=${issueId}#comment-${commentId}`);
  expect(screen.getByRole("link", { name: "Recorded run" })).toHaveAttribute("href", `/account?view=inbox&source=collaboration&filter=unread&notification=${runId}&issue=${thirdIssueId}#run-${runId}`);
  expect(screen.getByRole("link", { name: "Issue requirements" })).toHaveAttribute("href", `/account?view=inbox&source=collaboration&filter=unread&notification=${bodyId}&issue=${fourthIssueId}#description`);
  await userEvent.click(first);
  expect(view.push).toHaveBeenCalledExactlyOnceWith(`/account?view=inbox&source=collaboration&filter=unread&notification=${firstId}&issue=${issueId}#comment-${commentId}`);
  view.navigate(destination({ notificationId: firstId, issueId, commentId }));
  const draft = screen.getByRole("textbox", { name: "Preview draft" });
  await userEvent.type(draft, "Keep this draft");
  view.navigate(destination({ notificationId: firstId, issueId, commentId: secondCommentId }));
  expect(document.querySelector("[data-tab-scroll-root=account-notifications-list]")).toBe(list);
  expect(list.scrollTop).toBe(144);
  expect(screen.getByRole("textbox", { name: "Preview draft" })).toBe(draft);
  expect(draft).toHaveValue("Keep this draft");
  expect(screen.getByTestId("preview-target")).toHaveTextContent(secondCommentId);
  expect(detailMount).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("link", { name: "Back to notifications" })).toHaveAttribute("href", "/account?view=inbox&source=collaboration&filter=unread");
  await userEvent.click(screen.getByRole("link", { name: "All" }));
  expect(view.push).toHaveBeenLastCalledWith("/account?view=inbox&source=collaboration&filter=all");
});

it("restores the notification list after data arrives without consuming it again on selection", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([notification()]))));
  const get = vi.fn((key: string) => key === "account-notifications-list" ? { top: 88, height: 1200 } : undefined);
  const view = mount(destination(), "en", { get });
  await screen.findByRole("link", { name: "Shared issue" });
  const list = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-notifications-list]")!;
  expect(list.scrollTop).toBe(88);
  list.scrollTop = 128;
  view.navigate(destination({ notificationId: firstId, issueId }));
  expect(list.scrollTop).toBe(128);
  expect(get.mock.calls.filter(([key]) => key === "account-notifications-list")).toHaveLength(1);
});

it("preserves selected-detail scrolling during unrelated notification reads", async () => {
  const fetch = vi.fn(async () => page([notification()]));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationId: firstId, issueId }), "en", {
    get: (key) => key === "account-detail" ? { top: 42, height: 1200 } : undefined,
  });
  await screen.findByRole("link", { name: "Shared issue" });
  const detail = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-detail]")!;
  detail.scrollTop = 190;
  await userEvent.click(screen.getByRole("button", { name: "Refresh notifications" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh notifications" })).toBeEnabled());
  expect(document.querySelector("[data-tab-scroll-root=account-detail]")).toBe(detail);
  expect(detail.scrollTop).toBe(190);
});

it("consumes each matching history list offset once with a stable adapter, including zero", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([notification(), notification({ id: secondId, event_seq: "9" })]))));
  let active = firstId;
  const offsets = new Map([[firstId, 88], [secondId, 214]]);
  const view = mount(destination({ notificationId: firstId, issueId }), "en", {
    get: (key) => key === "account-notifications-list" ? { top: offsets.get(active) ?? 0, height: 1800 } : undefined,
  });
  await screen.findAllByRole("link", { name: "Shared issue" });
  const list = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-notifications-list]")!;
  expect(list.scrollTop).toBe(88);
  list.scrollTop = 163;
  active = secondId;
  view.navigate(destination({ notificationId: secondId, issueId }), { navigationKey: 1 });
  expect(list.scrollTop).toBe(163);
  active = firstId;
  view.navigate(destination({ notificationId: firstId, issueId }), { navigationKey: 2, isHistoryTraversal: true });
  expect(list.scrollTop).toBe(88);
  list.scrollTop = 179;
  await userEvent.click(screen.getByRole("button", { name: "Refresh notifications" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh notifications" })).toBeEnabled());
  expect(list.scrollTop).toBe(179);
  active = secondId;
  view.navigate(destination({ notificationId: secondId, issueId }), { navigationKey: 3, isHistoryTraversal: true });
  expect(list.scrollTop).toBe(214);
  offsets.set(firstId, 0);
  active = firstId;
  view.navigate(destination({ notificationId: firstId, issueId }), { navigationKey: 4, isHistoryTraversal: true });
  expect(list.scrollTop).toBe(0);
  expect(document.querySelector("[data-tab-scroll-root=account-notifications-list]")).toBe(list);
});

it("positions the selected row on scope resume when no list scroll memento exists", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => windowPage([notification()]))));
  const get = vi.fn(() => undefined);
  const selected = inboxDestination({ notificationId: firstId, issueId, windowPosition: windowToken() });
  const view = mount(selected, "en", { get });
  await screen.findByRole("link", { name: "Shared issue" });

  const list = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-notifications-list]")!;
  const selectedRow = document.querySelector<HTMLElement>(`[data-notification-id="${firstId}"]`)!;
  const bounds = (top: number, height: number): DOMRect => ({
    top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON: () => ({}),
  });
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(bounds(0, 200));
  vi.spyOn(selectedRow, "getBoundingClientRect").mockImplementation(() => bounds(300 - list.scrollTop, 100));

  view.navigate(selected, { isScopeResume: true, navigationKey: 5 });

  await waitFor(() => expect(get).toHaveBeenCalledWith("account-notifications-list"));
  await waitFor(() => expect(list.scrollTop).toBe(200));
});

it("preserves a zero list scroll memento instead of repositioning the selected row", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => windowPage([notification()]))));
  const get = vi.fn(() => ({ top: 0, height: 1200 }));
  const selected = inboxDestination({ notificationId: firstId, issueId, windowPosition: windowToken() });
  const view = mount(selected, "en", { get });
  await screen.findByRole("link", { name: "Shared issue" });

  const list = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-notifications-list]")!;
  const selectedRow = document.querySelector<HTMLElement>(`[data-notification-id="${firstId}"]`)!;
  const bounds = (top: number, height: number): DOMRect => ({
    top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON: () => ({}),
  });
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(bounds(0, 200));
  vi.spyOn(selectedRow, "getBoundingClientRect").mockImplementation(() => bounds(300 - list.scrollTop, 100));

  view.navigate(selected, { isScopeResume: true, navigationKey: 6 });

  await waitFor(() => expect(get).toHaveBeenCalledWith("account-notifications-list"));
  expect(list.scrollTop).toBe(0);
});

it("opens an exact target beyond the first page and preserves its preview when the row loads", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (input: string) => new URL(input).searchParams.has("cursor")
    ? page([notification({ id: secondId, event_seq: "9", kind: "ai_failed", run_id: runId, issue_title: "Older run" })])
    : page([notification()], "unread", "older-page"))));
  mount(destination({ notificationId: secondId, issueId, runId }));
  await screen.findByRole("link", { name: "Shared issue" });
  const preview = screen.getByRole("textbox", { name: "Preview draft" });
  await userEvent.type(preview, "Keep the deep-linked draft");
  expect(screen.getByTestId("preview-target")).toHaveTextContent(runId);
  expect(screen.queryByText("Issue unavailable")).not.toBeInTheDocument();
  expect(screen.queryByText("This notification is outside the current view. You can continue viewing its issue here.")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByRole("link", { name: "Older run" })).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("textbox", { name: "Preview draft" })).toBe(preview);
  expect(preview).toHaveValue("Keep the deep-linked draft");
  expect(detailMount).toHaveBeenCalledTimes(1);
});

it("refuses a known notification's mismatched issue route before reading or subscribing", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([notification()]))));
  const view = mount(destination({ notificationId: firstId, issueId: viewerId }));
  await screen.findByRole("link", { name: "Shared issue" });
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
  expect(realtime.mock.calls.every(([, selected]) => selected === null)).toBe(true);
  view.navigate(destination({ notificationId: firstId, issueId }));
  expect(screen.getByTestId("collaboration-preview")).toBeInTheDocument();
  expect(realtime).toHaveBeenLastCalledWith(expect.anything(), issueId);
});

it("keeps an empty intermediate page recoverable rather than declaring the view empty", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (input: string) => new URL(input).searchParams.has("cursor")
    ? page([notification()]) : page([], "unread", "older-page"))));
  mount();
  const more = await screen.findByRole("button", { name: "Load more" });
  expect(screen.queryByText("No unread notifications.")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Keep up with your collaboration" })).not.toBeInTheDocument();
  await userEvent.click(more);
  expect(await screen.findByRole("link", { name: "Shared issue" })).toBeInTheDocument();
});

it("keeps removed and unavailable notifications content-free even with a stale issue target", async () => {
  const items = [notification({ can_open: false, issue_title: null }),
    notification({ id: secondId, event_seq: "9", kind: "removed", can_open: false, issue_title: null }),
    notification({ id: runId, event_seq: "8", kind: "future_event", issue_title: "Other activity" })];
  const fetch = vi.fn(async (_input: string) => page(items, "unread", null, 3));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount(destination({ notificationId: firstId, issueId, commentId }));
  await screen.findByRole("link", { name: "Other activity" });
  expect(row(firstId).getByRole("link", { name: "Issue unavailable" })).toHaveAttribute("href", `/account?view=inbox&source=collaboration&filter=unread&notification=${firstId}`);
  expect(row(secondId).getByText("You were removed from this collaboration issue.")).toBeInTheDocument();
  expect(row(secondId).getByRole("button", { name: "Archive" })).toBeEnabled();
  expect(row(runId).getByText("Activity recorded")).toBeInTheDocument();
  expect(screen.queryByText("future_event")).not.toBeInTheDocument();
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
  expect(detailMount).not.toHaveBeenCalled();
  expect(realtime.mock.calls.every(([, selected]) => selected === null)).toBe(true);
  await userEvent.click(row(firstId).getByRole("link", { name: "Issue unavailable" }).closest("li")!);
  expect(view.push).toHaveBeenCalledExactlyOnceWith(`/account?view=inbox&source=collaboration&filter=unread&notification=${firstId}`);
  view.navigate(destination({ notificationId: secondId, issueId, runId }));
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
  expect(fetch.mock.calls.every(([url]) => String(url).includes("/collaboration-notifications"))).toBe(true);
});

it("awaits read confirmation, retains the selected preview and recovers focus when its unread row leaves", async () => {
  let readAt: string | null = null;
  let confirm!: () => void;
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") return new Promise<Response>((ready) => { confirm = () => { readAt = timestamp; ready(batchReceipt(1, 1)); }; });
    return page([...(readAt ? [] : [notification()]), notification({ id: secondId, issue_id: secondIssueId, event_seq: "9", issue_title: "Still unread" })], "unread", null, readAt ? 1 : 2);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount(destination({ notificationId: firstId, issueId }));
  await screen.findByRole("link", { name: "Shared issue" });
  await userEvent.click(row(firstId).getByRole("button", { name: "Mark read" }));
  expect(row(firstId).getByText("Marking read...")).toBeInTheDocument();
  expect(row(firstId).getByRole("button", { name: "Archive" })).toBeDisabled();
  expect(row(secondId).getByRole("button", { name: "Mark read" })).toBeEnabled();
  expect(screen.getByRole("link", { name: "Shared issue" })).toBeInTheDocument();
  await act(async () => confirm());
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  expect(screen.getByTestId("collaboration-preview")).toBeInTheDocument();
  expect(screen.getByText("This notification is outside the current view. You can continue viewing its issue here.")).toBeInTheDocument();
  expect(screen.getByText("1 unread")).toBeInTheDocument();
  await waitFor(() => expect(document.querySelector("[data-tab-scroll-root=account-notifications-list]")).toHaveFocus());
  expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  expect(view.push).not.toHaveBeenCalled();
});

it("recovers to a stable list before a confirmed archive's final Query projection removes its row", async () => {
  let confirm!: () => void;
  let publishProjection!: () => void;
  let reads = 0;
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") return new Promise<Response>((ready) => {
      confirm = () => ready(batchReceipt(1, 0));
    });
    reads += 1;
    return reads === 1 ? page([notification()], "all") : new Promise<Response>((ready) => {
      publishProjection = () => ready(page([], "all", null, 0));
    });
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationView: "all", notificationId: firstId, issueId }));
  const link = await screen.findByRole("link", { name: "Shared issue" });
  const originalRow = link.closest("li")!;
  const list = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-notifications-list]")!;
  const archive = row(firstId).getByRole("button", { name: "Archive" });
  archive.focus();
  expect(archive).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await act(async () => confirm());
  await waitFor(() => expect(row(firstId).queryByRole("button", { name: "Archive" })).not.toBeInTheDocument());
  expect(originalRow.isConnected).toBe(true);
  expect(document.body).toHaveFocus();
  // The confirmed refetch can resolve before React commits its Query observer update.
  const notifications: Array<() => void> = [];
  notifyManager.setScheduler((callback) => notifications.push(callback));
  try {
    await act(async () => publishProjection());
    await waitFor(() => expect(document.body).not.toHaveFocus());
    expect(originalRow.isConnected).toBe(true);
    await act(async () => notifications.splice(0).forEach((callback) => callback()));
    await waitFor(() => expect(originalRow.isConnected).toBe(false));
    expect(list).toHaveFocus();
    expect(screen.getByTestId("collaboration-preview")).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  } finally {
    notifyManager.setScheduler(defaultScheduler);
    await act(async () => notifications.splice(0).forEach((callback) => callback()));
  }
});

it("keeps stable recovery after a confirmed archive when refetch fails, without retrying the write", async () => {
  let archived = false;
  let failRead = true;
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      archived = true;
      return batchReceipt(1, 0);
    }
    if (archived && failRead) return new Response("{}", { status: 503 });
    return page(archived ? [] : [notification()], "all", null, archived ? 0 : 1);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationView: "all", notificationId: firstId, issueId }));
  await screen.findByRole("link", { name: "Shared issue" });
  const archive = row(firstId).getByRole("button", { name: "Archive" });
  archive.focus();
  await userEvent.keyboard("{Enter}");
  await screen.findByText("Could not load collaboration. Try again.");
  expect(row(firstId).queryByRole("button", { name: "Archive" })).not.toBeInTheDocument();
  expect(row(firstId).getByRole("button", { name: "Mark read" })).toBeInTheDocument();
  expect(screen.queryByText("Could not archive this notification. Try again.")).not.toBeInTheDocument();
  const list = document.querySelector<HTMLElement>("[data-tab-scroll-root=account-notifications-list]")!;
  await waitFor(() => expect(list).toHaveFocus());
  failRead = false;
  await userEvent.click(screen.getByRole("button", { name: "Refresh notifications" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
});

it("preserves a live preview control's focus while a confirmed archive removes the notification", async () => {
  let archived = false;
  let confirm!: () => void;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") return new Promise<Response>((ready) => {
      confirm = () => { archived = true; ready(batchReceipt(1, 0)); };
    });
    return page(archived ? [] : [notification()], "all", null, archived ? 0 : 1);
  })));
  mount(destination({ notificationView: "all", notificationId: firstId, issueId }));
  await screen.findByRole("link", { name: "Shared issue" });
  const archive = row(firstId).getByRole("button", { name: "Archive" });
  archive.focus();
  await userEvent.keyboard("{Enter}");
  const draft = screen.getByRole("textbox", { name: "Preview draft" });
  await userEvent.type(draft, "Keep editing while the notification settles");
  await act(async () => confirm());
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  expect(draft).toHaveFocus();
  expect(draft).toHaveValue("Keep editing while the notification settles");
});

it("recovers within the surviving All row after confirmed read", async () => {
  let readAt: string | null = null;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      readAt = timestamp;
      return batchReceipt(1, 0);
    }
    return page([notification({ read_at: readAt })], "all", null, readAt ? 0 : 1);
  })));
  mount(destination({ notificationView: "all", notificationId: firstId, issueId }));
  const link = await screen.findByRole("link", { name: "Shared issue" });
  const read = row(firstId).getByRole("button", { name: "Mark read" });
  read.focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(row(firstId).queryByRole("button", { name: "Mark read" })).not.toBeInTheDocument());
  await waitFor(() => expect(link).toHaveFocus());
  expect(row(firstId).getByRole("button", { name: "Archive" })).toBeEnabled();
});

it.each([
  ["Mark read", "Could not mark this notification as read. Try again.", "Retry marking read"],
  ["Archive", "Could not archive this notification. Try again.", "Retry archiving"],
] as const)("keeps a failed %s visible and requires an explicit write retry after query recovery", async (action, error, retry) => {
  let failRead = false;
  let writes = 0;
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") { writes += 1; return new Response("{}", { status: 503 }); }
    return failRead ? new Response("{}", { status: 503 }) : page([notification()]);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount();
  await screen.findByRole("link", { name: "Shared issue" });
  await userEvent.click(row(firstId).getByRole("button", { name: action }));
  expect(await screen.findByText(error)).toBeInTheDocument();
  failRead = true;
  await userEvent.click(screen.getByRole("button", { name: "Refresh notifications" }));
  expect(await screen.findByText("Could not load collaboration. Try again.")).toBeInTheDocument();
  failRead = false;
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.queryByText("Could not load collaboration. Try again.")).not.toBeInTheDocument());
  expect(screen.getByText(error)).toBeInTheDocument();
  expect(writes).toBe(1);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    fireEvent(row(firstId).getByRole("button", { name: retry }), new MouseEvent("auxclick", { bubbles: true, button: 1, cancelable: true }));
    expect(open).not.toHaveBeenCalled();
    expect(writes).toBe(1);
  } finally { open.mockRestore(); }
  await userEvent.click(row(firstId).getByRole("button", { name: retry }));
  await waitFor(() => expect(writes).toBe(2));
  expect(view.push).not.toHaveBeenCalled();
});

it("awaits archive confirmation without marking read and keeps the archived unread fact", async () => {
  let archivedAt: string | null = null;
  let confirm!: () => void;
  const fetch = vi.fn(async (input: string, options?: RequestInit) => {
    if (options?.method === "POST") return new Promise<Response>((ready) => { confirm = () => { archivedAt = timestamp; ready(batchReceipt(1, 0)); }; });
    const view = new URL(input).searchParams.get("view") === "archived" ? "archived" : "all";
    return page(view === "all" ? archivedAt ? [] : [notification()] : [notification({ archived_at: archivedAt })], view, null, archivedAt ? 0 : 1);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount(destination({ notificationView: "all", notificationId: firstId, issueId }));
  await screen.findByRole("link", { name: "Shared issue" });
  await userEvent.click(row(firstId).getByRole("button", { name: "Archive" }));
  expect(row(firstId).getByText("Archiving...")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Shared issue" })).toBeInTheDocument();
  await act(async () => confirm());
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  expect(screen.getByTestId("collaboration-preview")).toBeInTheDocument();
  view.navigate(destination({ notificationView: "archived" }));
  await screen.findByRole("link", { name: "Shared issue" });
  expect(row(firstId).getByText("Unread", { selector: ".sr-only" })).toBeInTheDocument();
  expect(row(firstId).getByRole("button", { name: "Mark read" })).toBeEnabled();
  expect(row(firstId).queryByRole("button", { name: "Archive" })).not.toBeInTheDocument();
  expect(row(firstId).getByRole("button", { name: "Unarchive" })).toBeEnabled();
  expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST").map(([input]) => new URL(input).pathname)).toEqual([`/api/me/collaboration-notifications/issues/${issueId}/archive`]);
  expect(view.push).not.toHaveBeenCalled();
});

it("unarchives an archived collaboration notification row and removes it from the archived view", async () => {
  let archivedAt: string | null = timestamp;
  const fetch = vi.fn(async (input: string, options?: RequestInit) => {
    const pathname = new URL(input).pathname;
    if (options?.method === "POST" && pathname === `/api/me/collaboration-notifications/issues/${issueId}/unarchive`) {
      archivedAt = null;
      return batchReceipt(1, 1);
    }
    const view = new URL(input).searchParams.get("view") === "archived" ? "archived" : "all";
    return page(
      view === "archived"
        ? (archivedAt ? [notification({ archived_at: archivedAt })] : [])
        : (archivedAt ? [] : [notification({ archived_at: null })]),
      view,
      null,
      archivedAt ? 0 : 1,
    );
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationView: "archived" }));
  await screen.findByRole("link", { name: "Shared issue" });
  await userEvent.click(row(firstId).getByRole("button", { name: "Unarchive" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST").map(([input]) => new URL(input).pathname)).toEqual([
    `/api/me/collaboration-notifications/issues/${issueId}/unarchive`,
  ]);
});

it("shows an unavailable filtered read instead of a false empty view on an older server", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ items: [], unread_count: 0, next_cursor: null })))));
  mount();
  expect(await screen.findByText("This collaboration response is unavailable. Refresh to check again.")).toBeInTheDocument();
  expect(screen.queryByText("No unread notifications.")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Keep up with your collaboration" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  expect(screen.getByRole("navigation", { name: "Notification views" })).toBeInTheDocument();
});

it("localizes recipient assignment, filters, timestamps and the list-return action", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([notification({ issue_title: "产品派单给开发" })]))));
  mount(destination({ notificationId: firstId, issueId }), "zh-Hans");
  expect(await screen.findByRole("heading", { name: "协作通知" })).toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "通知视图" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "全部" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "已归档" })).toBeInTheDocument();
  expect(await screen.findByText("任务已分配给你")).toBeInTheDocument();
  expect(screen.queryByText("已选择自己")).not.toBeInTheDocument();
  const time = document.querySelector("time")!;
  expect(time).toHaveAttribute("dateTime", timestamp);
  expect(time).toHaveAttribute("title", new Date(timestamp).toLocaleString("zh-Hans"));
  expect(screen.getByRole("link", { name: "返回通知列表" })).toHaveAttribute("href", "/account?view=inbox&source=collaboration&filter=unread");
});

function windowToken(direction: "position" | "newer" | "older" = "position", boundary = firstId) {
  const payload = { version: 1, viewer_id: viewerId, view: "unread", direction, created_at: timestamp, id: boundary, center_at: timestamp, center_id: firstId };
  return `ni1.${btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.${"a".repeat(43)}`;
}
function inboxDestination(overrides: Partial<AccountInboxDestination> = {}): AccountInboxDestination {
  return { view: "inbox", source: "collaboration", workspaceId: null, inboxFilter: "unread", itemId: null,
    notificationId: null, windowPosition: null, issueId: null, commentId: null, ...overrides };
}
function windowPage(items: CollaborationNotification[], { anchor = false, newer = false, older = false } = {}) {
  return new Response(JSON.stringify({ window_version: 1, view: "unread", anchor_id: anchor ? firstId : null, position_cursor: windowToken(),
    newer_cursor: newer ? windowToken("newer", items[0]!.id) : null, next_cursor: older ? windowToken("older", items.at(-1)!.id) : null,
    items, unread_count: items.length }));
}

it("gives collaboration titles a full-width row in narrow inbox panels", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => windowPage([
    notification({ issue_title: "协作通知标题".repeat(8), issue_status: "in_review" }),
  ]))));
  mount(inboxDestination(), "zh-Hans", undefined, true);

  const title = await screen.findByRole("link", { name: "协作通知标题".repeat(8) });
  const titleRow = title.parentElement!.parentElement!;
  const contentRow = titleRow.parentElement!;

  expect(title).toHaveClass("line-clamp-2", "@[280px]/inbox:line-clamp-none");
  expect(titleRow).toHaveClass("basis-full", "@[280px]/inbox:basis-auto");
  expect(contentRow).toHaveClass("flex-wrap", "@[280px]/inbox:flex-nowrap");
  expect(row(firstId).getByRole("button", { name: "标为已读" })).toBeInTheDocument();
  expect(row(firstId).getByText("审核中")).toBeInTheDocument();
});

it("anchors a new explicit inbox target, commits its stable window and hides the duplicated heading", async () => {
  const item = notification({ source_kind: "comment", source_id: commentId });
  const fetch = vi.fn(async (input: string, _init?: RequestInit) => windowPage([item], { anchor: new URL(input).searchParams.has("anchor") }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const selected = inboxDestination({ notificationId: firstId, issueId, commentId });
  const view = mount(selected, "en", undefined, true);
  expect(screen.queryByRole("heading", { name: "Collaboration notifications" })).not.toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "Notification views" })).toBeInTheDocument();
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
  const path = inboxPath({ ...selected, windowPosition: windowToken() });
  await waitFor(() => expect(view.replace).toHaveBeenCalledExactlyOnceWith(path));
  expect(new URL(fetch.mock.calls[0]![0]).searchParams.get("anchor")).toBe(firstId);
  const restored = parseAccountPath(path);
  if (restored?.view !== "inbox") throw new Error("Fixture route");
  view.navigate(restored);
  expect(await screen.findByRole("link", { name: "Shared issue" })).toHaveAttribute("aria-current", "true");
  expect(screen.getByTestId("preview-target")).toHaveTextContent(commentId);
  expect(screen.getByRole("link", { name: "Back to notifications" })).toHaveAttribute("href", inboxPath({ source: "collaboration", inboxFilter: "unread", windowPosition: windowToken() }));
  expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
});

it("does not replace a manual filter choice when its anchor response arrives late", async () => {
  let complete!: (value: Response) => void;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { complete = resolve; }))));
  const view = mount(inboxDestination({ notificationId: firstId, issueId }), "en", undefined, true);
  await waitFor(() => expect(complete).toBeTypeOf("function"));
  await userEvent.click(screen.getByRole("link", { name: "All" }));
  expect(view.push).toHaveBeenCalledWith(inboxPath({ source: "collaboration", inboxFilter: "all" }));
  await act(async () => complete(windowPage([notification()], { anchor: true })));
  expect(view.replace).not.toHaveBeenCalled();
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
});

it("does not commit an anchor after a navigation outside the panel while the outgoing route remains mounted", async () => {
  let complete!: (value: Response) => void;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { complete = resolve; }))));
  const selected = inboxDestination({ notificationId: firstId, issueId });
  const view = mount(selected, "en", undefined, true);
  await waitFor(() => expect(complete).toBeTypeOf("function"));
  await userEvent.click(screen.getByRole("link", { name: "Open another section" }));
  expect(view.push).toHaveBeenCalledWith("/account?view=current");
  view.navigate(selected);
  await act(async () => complete(windowPage([notification()], { anchor: true })));
  expect(view.replace).not.toHaveBeenCalled();
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
});

it("does not commit a pending anchor after the host starts a source change before the route updates", async () => {
  let complete!: (value: Response) => void;
  let allowed = true;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { complete = resolve; }))));
  const view = mount(inboxDestination({ notificationId: firstId, issueId }), "en", undefined, true, () => allowed);
  await waitFor(() => expect(complete).toBeTypeOf("function"));
  allowed = false;
  await act(async () => complete(windowPage([notification()], { anchor: true })));
  expect(view.replace).not.toHaveBeenCalled();
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
});

it.each(["unsupported", "processed"] as const)("retains manual browsing and the explicit target after an %s anchor response", async (mode) => {
  const fetch = vi.fn(async (input: string, _init?: RequestInit) => {
    if (new URL(input).searchParams.has("anchor")) {
      return mode === "processed" ? new Response(JSON.stringify({ code: "anchor_unavailable" }), { status: 409 }) : page([notification()]);
    }
    return page(mode === "processed" ? [] : [notification()]);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount(inboxDestination({ notificationId: firstId, issueId }));
  expect(await screen.findByTestId("collaboration-preview")).toHaveTextContent(issueId);
  expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
  expect(fetch.mock.calls.some(([url]) => !new URL(url).searchParams.has("anchor"))).toBe(true);
  expect(fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  expect(view.replace).not.toHaveBeenCalled();
  expect(view.push).not.toHaveBeenCalled();
});

it("does not downgrade an anchor permission denial to manual private detail", async () => {
  const fetch = vi.fn(async (_input: string) => new Response(JSON.stringify({ code: "not_found" }), { status: 404 }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(inboxDestination({ notificationId: firstId, issueId }));
  await screen.findAllByRole("alert");
  expect(fetch.mock.calls).toHaveLength(1);
  expect(screen.queryByTestId("collaboration-preview")).not.toBeInTheDocument();
});

it("keeps a processed window target and draft across refresh without another anchor or automatic read", async () => {
  let processed = false;
  const fetch = vi.fn(async (_input: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      processed = true;
      return batchReceipt(1, 0);
    }
    return windowPage(processed ? [] : [notification()]);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const view = mount(inboxDestination({ notificationId: firstId, issueId, windowPosition: windowToken() }));
  await screen.findByRole("link", { name: "Shared issue" });
  const draft = screen.getByRole("textbox", { name: "Preview draft" });
  await userEvent.type(draft, "Keep this detail after processing");
  expect(fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  await userEvent.click(row(firstId).getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole("button", { name: "Refresh notifications" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh notifications" })).toBeEnabled());
  expect(screen.getByRole("textbox", { name: "Preview draft" })).toBe(draft);
  expect(draft).toHaveValue("Keep this detail after processing");
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(fetch.mock.calls.every(([url]) => !new URL(url).searchParams.has("anchor"))).toBe(true);
  expect(view.push).not.toHaveBeenCalled();
  expect(view.replace).not.toHaveBeenCalled();
});

it("preserves list position when prepending newer messages and keeps both directions explicit", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (input: string) => {
    const query = new URL(input).searchParams;
    if (query.has("newer_cursor")) return windowPage([notification({ id: secondId, issue_id: secondIssueId, issue_title: "Newer message" })]);
    return windowPage([notification()], { newer: true, older: true });
  })));
  mount(inboxDestination({ windowPosition: windowToken() }));
  await screen.findByRole("link", { name: "Shared issue" });
  const list = screen.getByRole("region", { name: "Notifications" });
  Object.defineProperty(list, "scrollHeight", { configurable: true, get: () => list.querySelectorAll("[data-notification-id]").length * 100 });
  list.scrollTop = 40;
  expect(screen.getByRole("button", { name: "Load older messages" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Load newer messages" }));
  await screen.findByRole("link", { name: "Newer message" });
  expect(list.scrollTop).toBe(140);
  expect(screen.queryByRole("button", { name: "Load newer messages" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Load older messages" })).toBeInTheDocument();
});

it("shows recovery for an empty stable window without claiming the whole notification collection is empty", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => windowPage([]))));
  mount(inboxDestination({ windowPosition: windowToken() }));
  expect(await screen.findByText("No messages near this position. Return to the latest messages to continue.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Return to latest messages" })).toHaveAttribute("href", inboxPath({ source: "collaboration", inboxFilter: "unread" }));
  expect(screen.queryByRole("region", { name: "Keep up with your collaboration" })).not.toBeInTheDocument();
});

it("keeps the visible row at its offset when a background window refresh adds messages above it", async () => {
  let refreshed = false;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => windowPage([
    ...(refreshed ? [notification({ id: commentId, issue_id: thirdIssueId, issue_title: "New arrival" })] : []),
    notification({ id: secondId, issue_id: secondIssueId, issue_title: "Earlier visible message" }), notification(),
  ]))));
  const view = mount(inboxDestination({ windowPosition: windowToken() }));
  await screen.findByRole("link", { name: "Shared issue" });
  const list = screen.getByRole("region", { name: "Notifications" });
  const bounds = (top: number, height: number): DOMRect => ({ top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON: () => ({}) });
  vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => bounds(0, 250));
  for (const item of list.querySelectorAll<HTMLElement>("[data-notification-id]")) {
    vi.spyOn(item, "getBoundingClientRect").mockImplementation(() => bounds([...list.querySelectorAll("[data-notification-id]")].indexOf(item) * 100 - list.scrollTop, 100));
  }
  list.scrollTop = 110;
  fireEvent.scroll(list);
  refreshed = true;
  await act(async () => { await view.client.invalidateQueries({ queryKey: ["collaboration"] }); });
  await screen.findByRole("link", { name: "New arrival" });
  expect(list.scrollTop).toBe(210);
  expect(view.push).not.toHaveBeenCalled();
  expect(view.replace).not.toHaveBeenCalled();
});

it("groups notifications into 3 collapsible attention tiers, auto-downgrades terminal issues, and renders status", async () => {
  const fourthId = "00000000-0000-4000-8000-000000000044";
  const fourthIssueId = "00000000-0000-4000-8000-000000000144";
  const items = [
    notification({ id: firstId, issue_id: issueId, kind: "ai_failed", issue_title: "Blocked AI task", issue_status: "in_progress", workspace_name: "Alpha" }),
    notification({ id: secondId, issue_id: secondIssueId, kind: "information_requested", issue_title: "Needs info decision", issue_status: "blocked" }),
    notification({ id: fourthId, issue_id: fourthIssueId, kind: "assigned", issue_title: "Assigned follow-up", issue_status: "in_progress" }),
    notification({ id: runId, issue_id: thirdIssueId, kind: "ai_failed", issue_title: "Done task downgraded", issue_status: "done" }),
  ];
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page(items, "unread", null, 4))));
  mount();

  await screen.findByRole("link", { name: "Blocked AI task" });
  const actionRequiredHeading = screen.getByRole("button", { name: "Action required 2" });
  const waitingHeading = screen.getByRole("button", { name: "Needs response & review 1" });
  const otherHeading = screen.getByRole("button", { name: "Other updates 1" });
  expect(actionRequiredHeading).toHaveAttribute("aria-expanded", "true");
  expect(waitingHeading).toHaveAttribute("aria-expanded", "true");
  expect(otherHeading).toHaveAttribute("aria-expanded", "true");

  expect(row(firstId).getByText("AI failed")).toBeInTheDocument();
  expect(row(firstId).getByText("In progress")).toBeInTheDocument();
  expect(row(secondId).getByText("Info requested")).toBeInTheDocument();
  expect(row(fourthId).getByText("Assigned")).toBeInTheDocument();
  expect(row(runId).getByText("Done")).toBeInTheDocument();
  expect(row(runId).queryByText("AI failed")).not.toBeInTheDocument();

  await userEvent.click(actionRequiredHeading);
  expect(actionRequiredHeading).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: "Blocked AI task" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Needs info decision" })).not.toBeInTheDocument();
  await userEvent.click(actionRequiredHeading);
  expect(await screen.findByRole("link", { name: "Blocked AI task" })).toBeInTheDocument();

  await userEvent.click(waitingHeading);
  expect(waitingHeading).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: "Assigned follow-up" })).not.toBeInTheDocument();
  await userEvent.click(waitingHeading);
  expect(await screen.findByRole("link", { name: "Assigned follow-up" })).toBeInTheDocument();

  await userEvent.click(otherHeading);
  expect(otherHeading).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: "Done task downgraded" })).not.toBeInTheDocument();
  await userEvent.click(otherHeading);
  expect(await screen.findByRole("link", { name: "Done task downgraded" })).toBeInTheDocument();
});

it("reveals a newly selected ordinary update once and still allows its section to collapse", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([
    notification({ kind: "comment_created", issue_title: "Ordinary update" }),
  ], "all"))));
  const view = mount(destination({ notificationView: "all" }));

  const otherHeading = await screen.findByRole("button", { name: "Other updates 1" });
  expect(otherHeading).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(otherHeading);
  expect(otherHeading).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: "Ordinary update" })).not.toBeInTheDocument();
  view.navigate(destination({ notificationView: "all", notificationId: firstId, issueId }));
  expect(await screen.findByRole("link", { name: "Ordinary update" })).toHaveAttribute("aria-current", "true");
  await userEvent.click(otherHeading);
  expect(otherHeading).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTestId("collaboration-preview")).toBeInTheDocument();
  await userEvent.click(otherHeading);
  expect(await screen.findByRole("link", { name: "Ordinary update" })).toBeInTheDocument();
});

it("merges same-issue notifications with highest attention badge, merged count, and issue-level batch actions", async () => {
  let cleared = false;
  const items = [
    notification({ id: firstId, issue_id: issueId, kind: "comment_created", issue_title: "Merged task", issue_status: "in_review", created_at: "2026-11-21T10:05:00Z" }),
    notification({ id: secondId, issue_id: issueId, event_seq: "9", kind: "ai_failed", issue_title: "Merged task", issue_status: "in_review", created_at: "2026-11-21T10:00:00Z" }),
  ];
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      cleared = true;
      return batchReceipt(2, 0);
    }
    return page(cleared ? [] : items, "unread", null, cleared ? 0 : 2);
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount();

  await screen.findByRole("link", { name: "Merged task" });
  expect(document.querySelectorAll("[data-notification-id]")).toHaveLength(1);
  expect(row(firstId).getByText("AI failed")).toBeInTheDocument();
  expect(row(firstId).getByText("2 unread")).toBeInTheDocument();
  await userEvent.click(row(firstId).getByRole("button", { name: "Mark read" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Merged task" })).not.toBeInTheDocument());
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => new URL(url).pathname)).toEqual([
    `/api/me/collaboration-notifications/issues/${issueId}/read`,
  ]);
});

it("supports mark-all-read and archive-read batch controls in the header", async () => {
  let unreadCount = 2;
  let allRead = false;
  let archivedRead = false;
  const fetch = vi.fn(async (input: string, options?: RequestInit) => {
    const pathname = new URL(input).pathname;
    if (options?.method === "POST" && pathname.endsWith("/read-all")) {
      allRead = true;
      unreadCount = 0;
      return batchReceipt(2, 0);
    }
    if (options?.method === "POST" && pathname.endsWith("/archive-read")) {
      archivedRead = true;
      return batchReceipt(2, 0);
    }
    return page(
      archivedRead ? [] : [notification({ read_at: allRead ? timestamp : null })],
      "all",
      null,
      unreadCount,
    );
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationView: "all" }));

  await screen.findByRole("link", { name: "Shared issue" });
  const markAllButton = screen.getByRole("button", { name: "Mark all read" });
  expect(markAllButton).toBeEnabled();
  await userEvent.click(markAllButton);
  await waitFor(() => expect(markAllButton).toBeDisabled());

  await userEvent.click(screen.getByRole("button", { name: "Batch actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Archive read" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => new URL(url).pathname)).toEqual([
    "/api/me/collaboration-notifications/read-all",
    "/api/me/collaboration-notifications/archive-read",
  ]);
});

it("renders a resizable split pane sharing the inbox layout key when notifications are shown", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([notification()], "unread"))));
  mount(inboxPath({ source: "collaboration", inboxFilter: "unread" }) ? {
    view: "inbox",
    source: "collaboration",
    workspaceId: null,
    inboxFilter: "unread",
    issueId: null,
    itemId: null,
    notificationId: null,
    windowPosition: null,
    commentId: null,
  } : destination(), "en", { get: () => undefined }, true);

  await screen.findByRole("link", { name: "Shared issue" });
  expect(resizableLayout.useDefaultLayout).toHaveBeenCalledWith({ id: "multica_inbox_layout" });
  expect(screen.getByTestId("resizable-panel-group")).toHaveAttribute("data-has-layout-handler", "true");
  expect(screen.getByTestId("resizable-panel-list")).toBeInTheDocument();
  expect(screen.getByTestId("resizable-handle")).toBeInTheDocument();
  expect(screen.getByTestId("resizable-panel-detail")).toBeInTheDocument();
});

it("hides the resize handle and skips layout persistence on the empty welcome state", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page([], "unread", null, 0))));
  mount(destination({ notificationView: "unread" }));

  expect(await screen.findByRole("region", { name: "Keep up with your collaboration" })).toBeInTheDocument();
  expect(screen.getByTestId("resizable-panel-group")).toHaveAttribute("data-has-layout-handler", "false");
  expect(screen.getByTestId("resizable-panel-list")).toBeInTheDocument();
  expect(screen.queryByTestId("resizable-handle")).not.toBeInTheDocument();
  expect(screen.queryByTestId("resizable-panel-detail")).not.toBeInTheDocument();
});

it("places batch actions in renderHeader and keeps the embedded filter bar free of action buttons", async () => {
  const fetch = vi.fn(async () => page([notification()], "unread"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  setApiInstance(new ApiClient("https://server.example"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const current: AccountInboxDestination = {
    view: "inbox",
    source: "collaboration",
    workspaceId: null,
    inboxFilter: "unread",
    issueId: null,
    itemId: null,
    notificationId: null,
    windowPosition: null,
    commentId: null,
  };
  const url = new URL(accountPath(current), "https://server.example");
  const nav: NavigationAdapter = {
    pathname: url.pathname,
    searchParams: url.searchParams,
    hash: url.hash,
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    getShareableUrl: (path) => path,
  };
  renderWithI18n(
    <QueryClientProvider client={client}>
      <NavigationProvider value={nav}>
        <ScrollRestorationProvider adapter={{ get: () => undefined }}>
          <CollaborationNotificationsPage
            destination={current}
            embedded
            renderHeader={(actions, refresh) => (
              <div data-testid="embedded-header">
                {actions}
                <button type="button" onClick={() => refresh?.onRefresh()}>Header refresh</button>
              </div>
            )}
          />
        </ScrollRestorationProvider>
      </NavigationProvider>
    </QueryClientProvider>,
  );

  await screen.findByRole("link", { name: "Shared issue" });
  const header = screen.getByTestId("embedded-header");
  expect(within(header).getByRole("button", { name: "Mark all read" })).toBeInTheDocument();
  expect(within(header).getByRole("button", { name: "Batch actions" })).toBeInTheDocument();

  const filterNav = screen.getByRole("navigation", { name: "Notification views" });
  expect(within(filterNav).queryByRole("button")).not.toBeInTheDocument();

  const callsBeforeRefresh = fetch.mock.calls.length;
  await userEvent.click(within(header).getByRole("button", { name: "Header refresh" }));
  await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(callsBeforeRefresh));
});

// Pin/snooze wire validation lives in core api/collaboration-notifications.test.ts;
// this covers the list sections, the picker's revision and the snoozed view.
it("lists pinned tasks first, including a pin older than the loaded page, and toggles the pin by issue", async () => {
  let pinned = true;
  const newer = notification({ id: firstId, issue_id: issueId, kind: "comment_created", issue_title: "Fresh task", created_at: "2026-11-21T10:05:00Z" });
  const older = notification({ id: secondId, issue_id: secondIssueId, kind: "comment_created", issue_title: "Pinned task", created_at: "2026-11-01T10:00:00Z" });
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "PUT") {
      pinned = false;
      return new Response(JSON.stringify({ workspace_id: viewerId, group_kind: "issue", group_id: secondIssueId, pinned_at: null, pin_revision: 2 }));
    }
    const body = { items: [newer], view: "all", unread_count: 2, next_cursor: null,
      ...(pinned ? { pinned_items: [{ ...older, workspace_id: viewerId, pinned_at: timestamp, pin_revision: 1 }] } : {}) };
    return new Response(JSON.stringify(body));
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationView: "all" }));

  await screen.findByRole("link", { name: "Pinned task" });
  const order = [...document.querySelectorAll<HTMLElement>("[data-collaboration-group], [data-notification-id]")]
    .map((element) => element.dataset.collaborationGroup ?? element.dataset.notificationId);
  expect(order).toEqual(["pinned", secondId, "other", firstId]);
  await userEvent.click(row(secondId).getByRole("button", { name: "Unpin" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Pinned task" })).not.toBeInTheDocument());
  const put = fetch.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(new URL(put[0]).pathname).toBe(`/api/me/collaboration-notifications/issues/${secondIssueId}/pin`);
  expect(JSON.parse(String(put[1]!.body))).toEqual({ pinned: false, expected_revision: 1 });
  expect(document.querySelector('[data-collaboration-group="pinned"]')).toBeNull();
});

it("orders pinned failures and confirmations by pin time while keeping their attention badges", async () => {
  const items = [
    notification({ kind: "ai_failed", issue_title: "Failed run", pinned_at: "2026-11-21T11:00:00Z", pin_revision: 1 }),
    notification({ id: secondId, issue_id: secondIssueId, kind: "acceptance_submitted", issue_title: "Review submission",
      created_at: "2026-11-21T09:00:00Z", pinned_at: "2026-11-21T12:00:00Z", pin_revision: 1 }),
  ];
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => page(items, "unread", null, 2))));
  mount(inboxDestination(), "en", undefined, true);

  expect(await screen.findByRole("button", { name: "Pinned 2" })).toBeVisible();
  expect([...document.querySelectorAll<HTMLElement>("[data-notification-id]")].map((element) => element.dataset.notificationId))
    .toEqual([secondId, firstId]);
  expect(row(firstId).getByText("AI failed")).toBeVisible();
  expect(row(secondId).getByText("Needs acceptance")).toBeVisible();
  expect(document.querySelectorAll("[data-collaboration-group]")).toHaveLength(1);
});

it("moves pinned waiting collaboration groups above attention tiers and restores them when unpinned", async () => {
  let pinnedAt: string | null = null;
  let pinRevision = 0;
  const responseTask = notification({
    id: firstId,
    issue_id: issueId,
    issue_title: "Response task",
    kind: "assigned",
  });
  const confirmationTask = notification({
    id: secondId,
    issue_id: secondIssueId,
    issue_title: "Confirmation task",
    kind: "acceptance_submitted",
    created_at: "2026-11-21T09:00:00Z",
  });
  const ordinaryTask = notification({
    id: runId,
    issue_id: thirdIssueId,
    issue_title: "Ordinary task",
    kind: "comment_created",
    created_at: "2026-11-21T08:00:00Z",
  });
  const blockedTask = notification({ id: bodyId, issue_id: fourthIssueId, kind: "ai_failed", issue_title: "Blocked task" });
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "PUT") {
      const body = JSON.parse(String(options.body)) as { pinned: boolean };
      pinnedAt = body.pinned ? timestamp : null;
      pinRevision += 1;
      return new Response(JSON.stringify({
        workspace_id: viewerId,
        group_kind: "issue",
        group_id: issueId,
        pinned_at: pinnedAt,
        pin_revision: pinRevision,
      }));
    }
    const pinnedResponseTask = { ...responseTask, pinned_at: pinnedAt, pin_revision: pinRevision };
    return new Response(JSON.stringify({
      items: [pinnedResponseTask, confirmationTask, ordinaryTask, blockedTask],
      ...(pinnedAt ? { pinned_items: [pinnedResponseTask] } : {}),
      view: "all",
      unread_count: 4,
      next_cursor: null,
    }));
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationView: "all" }));

  await screen.findByRole("link", { name: "Response task" });
  const groupOrder = () => [...document.querySelectorAll<HTMLElement>("[data-collaboration-group], [data-notification-id]")]
    .map((element) => element.dataset.collaborationGroup ?? element.dataset.notificationId);
  const originalOrder = ["action_required", bodyId, secondId, "waiting", firstId, "other", runId];
  expect(groupOrder()).toEqual(originalOrder);

  await userEvent.click(row(firstId).getByRole("button", { name: "Pin" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Unpin" })).toBeInTheDocument());
  expect(groupOrder()).toEqual(["pinned", firstId, "action_required", bodyId, secondId, "other", runId]);

  const pinnedHeading = screen.getByRole("button", { name: "Pinned 1" });
  await userEvent.click(pinnedHeading);
  expect(pinnedHeading).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: "Response task" })).not.toBeInTheDocument();
  await userEvent.click(pinnedHeading);

  await userEvent.click(row(firstId).getByRole("button", { name: "Unpin" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Pinned 1" })).not.toBeInTheDocument());
  expect(groupOrder()).toEqual(originalOrder);
});

it("snoozes a task with the revision the picker rendered and removes it from the active list", async () => {
  let snoozed = false;
  const fetch = vi.fn(async (input: string, options?: RequestInit) => {
    if (options?.method === "POST" && new URL(input).pathname.endsWith("/snooze")) {
      const body = JSON.parse(String(options.body)) as { snoozed_until: string };
      snoozed = true;
      return new Response(JSON.stringify({ workspace_id: viewerId, group_kind: "issue", group_id: issueId, revision: 4,
        snoozed_until: body.snoozed_until, reminded_at: null, reminder_reason: null, undo_token: bodyId }));
    }
    return page(snoozed ? [] : [notification({ workspace_id: viewerId, snooze_revision: 3, pin_revision: 0 })], "unread");
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount();

  await screen.findByRole("link", { name: "Shared issue" });
  await userEvent.click(row(firstId).getByRole("button", { name: "Snooze..." }));
  await userEvent.click(await screen.findByRole("button", { name: /^In 1 hour/ }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  const post = fetch.mock.calls.find(([url, init]) => init?.method === "POST" && new URL(url).pathname.endsWith("/snooze"))!;
  expect(new URL(post[0]).pathname).toBe(`/api/me/collaboration-notifications/issues/${issueId}/snooze`);
  expect(JSON.parse(String(post[1]!.body))).toMatchObject({ expected_revision: 3 });
});

it("shows the reminder time in the snoozed view and restores the task with remind now", async () => {
  let reminded = false;
  const until = "2027-01-02T09:30:00Z";
  const fetch = vi.fn(async (_input: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      reminded = true;
      return new Response(JSON.stringify({ workspace_id: viewerId, group_kind: "issue", group_id: issueId, revision: 5,
        snoozed_until: null, reminded_at: timestamp, reminder_reason: "manual", undo_token: bodyId }));
    }
    return page(reminded ? [] : [notification({ workspace_id: viewerId, snoozed_until: until, snooze_revision: 4, snooze_note: "After the release" })], "snoozed");
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount(destination({ notificationView: "snoozed" }));

  await screen.findByRole("link", { name: "Shared issue" });
  expect(row(firstId).getByText(/^Reminds at/)).toHaveAttribute("title", "After the release");
  expect(screen.queryByRole("button", { name: "Mark all read" })).not.toBeInTheDocument();
  await userEvent.click(row(firstId).getByRole("button", { name: "Remind now" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "Shared issue" })).not.toBeInTheDocument());
  const post = fetch.mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(new URL(post[0]).pathname).toBe(`/api/me/collaboration-notifications/issues/${issueId}/unsnooze`);
  expect(JSON.parse(String(post[1]!.body))).toEqual({ expected_revision: 4 });
});
