import { withHumanDeliveryContract } from "@multica/core/collaboration/test-fixtures";
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { configureAdminControlStorage } from "@multica/core/admin";
import { adminCollaborationDetailFixture as administrationIssue } from "@multica/core/admin/test-fixtures";
import { accountPath, parseAccountPath } from "@multica/core/paths";
import { NavigationProvider, type NavigationAdapter } from "../navigation";
import { renderWithI18n } from "../test/i18n";
import { ScrollRestorationProvider, type ScrollRestorationAdapter } from "../platform/scroll-restoration";
import { AccountWorkbenchPage } from "./account-workbench-page";

const id = "00000000-0000-4000-8000-000000000001";
vi.mock("@multica/core/auth", () => {
  const state = { status: "authenticated", user: { id: "00000000-0000-4000-8000-000000000001", name: "Viewer" } };
  return { useAuthStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), { getState: () => state }) };
});
const account = { user_id: id, name: "Handler", avatar_url: "", external: true };
const caps = { reference: true, read: true, comment: false, control_ai: true, submit_command: true, invite: false, transfer: false,
  remove_participants: false, leave: false, edit: false, edit_source_structure: false, reorder: false, change_status: false,
  complete: false, cancel: false, reopen: false, resolve_thread: false, react: false };
const issue = { human_delivery_version: 1, id, title: "Outside current list", description: "Shared history", status: "blocked", status_category: "blocked", priority: "none",
  source_workspace: { id, name: "Source", identifier: "SRC-1" }, creator: account, handler: account,
  collaboration_revision: "1", lifecycle_epoch: "1", session: { id, queue_state: "paused", control_version: "1" }, capabilities: caps };
const clients: QueryClient[] = [];
afterEach(() => { clients.splice(0).forEach((client) => client.clear()); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
vi.mock("../rich-content", () => ({ RichContent: ({ content }: { content: string }) => <p>{content}</p> }));

function mount(view: "current" | "participating" = "current", locale: "en" | "zh-Hans" = "en", issueId: string | null = id,
  restoration: ScrollRestorationAdapter = { get: () => undefined }, navigationInSidebar = false) {
  setApiInstance(new ApiClient("https://server.example"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const nav: NavigationAdapter = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), pathname: "/account", searchParams: new URLSearchParams(), hash: "", getShareableUrl: (path) => path };
  return renderWithI18n(<QueryClientProvider client={client}><NavigationProvider value={nav}><ScrollRestorationProvider adapter={restoration}>
    <AccountWorkbenchPage destination={{ view, issueId, commentId: null }} navigationInSidebar={navigationInSidebar} />
  </ScrollRestorationProvider></NavigationProvider></QueryClientProvider>, { locale });
}

it("keeps sidebar navigation separate while the participating welcome offers creation", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ items: [], total: 0, next_cursor: null })))));
  mount("participating", "en", null, { get: () => undefined }, true);
  expect(await screen.findByRole("heading", { name: "Participating" })).toBeInTheDocument();
  expect(screen.getByText("For cross-workspace collaboration. This feature is in Beta, and some functionality is still being developed.")).toBeVisible();
  expect(screen.queryByRole("navigation", { name: "Collaboration" })).not.toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "New collaboration issue" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Notifications/ })).not.toBeInTheDocument();
  expect(await screen.findByText("No participating issues yet.")).toBeInTheDocument();
});

it("offers an account-safe guide and participating entry only after the current queue is confirmed empty", async () => {
  const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ items: [], total: 0, next_cursor: null })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount("current", "en", null, { get: () => undefined }, true);
  const welcome = await screen.findByRole("region", { name: "What needs your attention next" });
  expect(within(welcome).getByRole("link", { name: "View participating issues" })).toHaveAttribute("href", accountPath({ view: "participating" }));
  expect(screen.queryByText("Select an issue to see its shared history.")).not.toBeInTheDocument();
  const guide = within(welcome).getByText("Read collaboration guide").closest("details")!;
  expect(guide).not.toHaveAttribute("open");
  await userEvent.click(within(guide).getByText("Read collaboration guide"));
  expect(guide).toHaveAttribute("open");
  expect(within(guide).getByText("You can handle issues shared with you without joining their source workspace.")).toBeVisible();
  expect(fetch.mock.calls.every(([url]) => String(url).includes("/api/me/workbench"))).toBe(true);
});

it.each(["current", "participating"] as const)("keeps the %s welcome and focus visible with one compact indicator during refresh", async (view) => {
  const empty = () => new Response(JSON.stringify({ items: [], total: 0, next_cursor: null }));
  const fetch = vi.fn(async () => empty());
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  vi.stubGlobal("desktopAPI", { pickDirectory: vi.fn() });
  const { container } = mount(view, "en", null, { get: () => undefined }, true);
  const action = view === "current"
    ? await screen.findByRole("link", { name: "View participating issues" })
    : await screen.findByRole("button", { name: "New collaboration issue" });
  action.focus();
  let resolve!: (response: Response) => void;
  fetch.mockImplementationOnce(() => new Promise<Response>(ready => { resolve = ready; }));
  act(() => { void clients.at(-1)!.invalidateQueries(); });
  await waitFor(() => expect(container.querySelectorAll('[data-slot="page-loading"][data-compact="true"]')).toHaveLength(1));
  expect(container.querySelectorAll('[data-slot="page-loading"]')).toHaveLength(1);
  expect(action).toBeVisible();
  expect(action).toHaveFocus();
  await act(async () => { resolve(empty()); });
  await waitFor(() => expect(container.querySelector('[data-slot="page-loading"]')).toBeNull());
  expect(action).toHaveFocus();
});

it("keeps saved search recovery on an empty queue instead of replacing it with a welcome", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ items: [], total: 0, next_cursor: null })))));
  mount("current", "en", null, { get: () => undefined, getViewState: (key) => key === "account-search" ? "old search" : undefined }, true);
  expect(await screen.findByText("No issues need your handling.")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "What needs your attention next" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(await screen.findByRole("region", { name: "What needs your attention next" })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("link", { name: "View participating issues" })).toHaveFocus());
});

it("opens the existing collaboration creation flow from the participating welcome", async () => {
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("creation-options")
    ? { human_delivery_version: 1, creation_enabled: true, sources: [], source: null, max_attachment_bytes: 104857600 }
    : { items: [], total: 0, next_cursor: null })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount("participating", "zh-Hans", null, { get: () => undefined }, true);
  const welcome = await screen.findByRole("region", { name: "一起推进，始终有迹可循" });
  expect(within(welcome).getByText("官网发布前的协作")).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => url.includes("creation-options"))).toBe(false);
  await userEvent.click(within(welcome).getByRole("button", { name: "新建协作任务" }));
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  expect(await screen.findByText("需要先拥有可创建任务的工作空间。已共享的任务仍可在此访问。")).toBeInTheDocument();
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes("creation-options"))).toBe(true));
});

it("keeps an open welcome creation dialog when the first participating issue arrives", async () => {
  let populated = false;
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("creation-options")
    ? { human_delivery_version: 1, creation_enabled: true, sources: [], source: null, max_attachment_bytes: 104857600 }
    : { items: populated ? [{ ...issue, updated_at: "2026-12-03T10:00:00Z" }] : [], total: populated ? 1 : 0, next_cursor: null })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount("participating", "en", null, { get: () => undefined }, true);
  await userEvent.click(await screen.findByRole("button", { name: "New collaboration issue" }));
  const dialog = await screen.findByRole("dialog");
  populated = true;
  await act(async () => { await clients.at(-1)!.invalidateQueries(); });
  await waitFor(() => expect(screen.getByText("Outside current list")).toBeInTheDocument());
  expect(screen.getByRole("dialog")).toBe(dialog);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Search loaded issues" })).toHaveFocus());
});

it("dispatches notifications before ordinary workbench reads", async () => {
  const fetch = vi.fn(async (_input: string) => new Response(JSON.stringify({ items: [], unread_count: 0, next_cursor: null, view: "unread" })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  setApiInstance(new ApiClient("https://server.example"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  renderWithI18n(<QueryClientProvider client={client}><NavigationProvider value={{ pathname: "/account", searchParams: new URLSearchParams("view=notifications&filter=unread"), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: (path) => path }}>
    <AccountWorkbenchPage destination={{ view: "notifications", notificationView: "unread", notificationId: null, issueId: null, commentId: null }} navigationInSidebar />
  </NavigationProvider></QueryClientProvider>);
  expect(await screen.findByRole("heading", { name: "Collaboration notifications" })).toBeInTheDocument();
  expect(await screen.findByText("No unread notifications.")).toBeInTheDocument();
  expect(fetch.mock.calls.every(([url]) => String(url).includes("/api/me/collaboration-notifications"))).toBe(true);
  expect(screen.queryByRole("region", { name: "Collaboration issues" })).not.toBeInTheDocument();
});

it("opens selected detail independently of an empty current list without workspace requests", async () => {
  const fetch = vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(
    url.includes("/api/me/workbench") ? { items: [], total: 0, next_cursor: null }
      : url.includes("/comments?") || url.includes("/activity?") ? { issue_id: id, items: [], next_cursor: null }
      : url.includes("/mention-targets") ? { protocol_version: 2, issue_id: id, participants: [], can_submit_commands: false, targets: [] } : issue,
  ), { status: 200 }));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  mount();
  expect(await screen.findByRole("heading", { name: "Outside current list" })).toBeInTheDocument();
  expect(screen.getByText("No issues need your handling.")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "What needs your attention next" })).not.toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Collaboration issues" })).getByRole("link", { name: "View participating issues" }))
    .toHaveAttribute("href", accountPath({ view: "participating", issueId: id }));
  expect(screen.getByText("This issue is outside the current list. You can continue viewing it here.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Resume all" })).toBeNull();
  expect(fetch.mock.calls.every(([url]) => !String(url).includes("/api/workspaces"))).toBe(true);
});

it("searches trimmed text across explicitly loaded pages and clears only search while retaining sorting and saved list state", async () => {
  const first = { ...issue, title: "Zulu task", updated_at: "2026-11-04T10:00:00Z" };
  const second = { ...first, id: "00000000-0000-4000-8000-000000000002", title: "Alpha task" };
  const third = { ...first, id: "00000000-0000-4000-8000-000000000003", title: "Beta task" };
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("/api/me/workbench")
    ? new URL(url).searchParams.has("cursor") ? { items: [third], total: 3, next_cursor: null }
      : { items: [first, second], total: 3, next_cursor: "next-page" }
    : { items: [], unread_count: 0, next_cursor: null })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const state = new Map([["account-search", "   Beta   "], ["account-sort", "title"]]);
  const setViewState = vi.fn((key: string, value: string | undefined) => { if (value !== undefined) state.set(key, value); });
  const restoration = { get: () => ({ top: 72, height: 1000 }), getViewState: (key: string) => state.get(key), setViewState };
  const view = mount("participating", "en", null, restoration);
  const list = screen.getByRole("region", { name: "Collaboration issues" });
  expect(await within(list).findByText("2 of 3 issues loaded")).toBeInTheDocument();
  expect(within(list).getByText("Matches: 0")).toBeInTheDocument();
  expect(within(list).getByText("Search covers loaded issues. Load more to include the rest.")).toBeInTheDocument();
  expect(within(list).getByText("No loaded issues match your search.")).toBeInTheDocument();
  expect(list.querySelector("[data-tab-scroll-root=account-list]")?.scrollTop).toBe(72);
  expect(fetch.mock.calls.filter(([url]) => url.includes("workbench"))).toHaveLength(1);
  await userEvent.click(within(list).getByRole("button", { name: "Load more" }));
  expect(await within(list).findByRole("link", { name: /Beta task/ })).toBeInTheDocument();
  expect(within(list).getByText("3 issues")).toBeInTheDocument();
  expect(within(list).getByText("Matches: 1")).toBeInTheDocument();
  expect(within(list).queryByText("Search covers loaded issues. Load more to include the rest.")).not.toBeInTheDocument();
  await userEvent.click(within(list).getByRole("button", { name: "Clear search" }));
  expect(within(list).getByRole("textbox", { name: "Search loaded issues" })).toHaveValue("");
  expect(within(list).getByRole("textbox", { name: "Search loaded issues" })).toHaveFocus();
  expect(within(list).getByRole("combobox", { name: "Sort" })).toHaveValue("title");
  expect(within(list).getAllByRole("link").map(link => link.textContent)).toEqual([
    expect.stringContaining("Alpha task"), expect.stringContaining("Beta task"), expect.stringContaining("Zulu task"),
  ]);
  expect(setViewState).toHaveBeenCalledExactlyOnceWith("account-search", "", undefined);
  expect(fetch.mock.calls.filter(([url]) => url.includes("workbench"))).toHaveLength(2);
  view.unmount();
  mount("participating", "en", null, restoration);
  expect(screen.getByRole("textbox", { name: "Search loaded issues" })).toHaveValue("");
  expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue("title");
});

it("keeps the initial count unknown and does not call an incomplete empty page an empty queue", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn((url: string) => url.includes("workbench") ? new Promise<Response>(ready => { resolve = ready; })
    : Promise.resolve(new Response(JSON.stringify({ items: [], unread_count: 0, next_cursor: null }))))));
  mount("current", "en", null);
  const list = screen.getByRole("region", { name: "Collaboration issues" });
  expect(within(list).getByRole("status")).toHaveTextContent("Loading collaboration...");
  expect(list.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "What needs your attention next" })).not.toBeInTheDocument();
  expect(within(list).queryByText("0 issues")).not.toBeInTheDocument();
  await act(async () => resolve(new Response(JSON.stringify({ items: [], total: 1, next_cursor: "next-page" }))));
  expect(await within(list).findByText("0 of 1 issues loaded")).toBeInTheDocument();
  expect(list.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
  expect(within(list).queryByText("No issues need your handling.")).not.toBeInTheDocument();
  expect(within(list).getByRole("button", { name: "Load more" })).toBeEnabled();
  expect(screen.queryByRole("region", { name: "What needs your attention next" })).not.toBeInTheDocument();
});

it.each(["current", "participating"] as const)("keeps the %s list usable while the selected detail loads", async view => {
  let resolve!: (response: Response) => void;
  const detailResponse = new Promise<Response>(ready => { resolve = ready; });
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (url: string) => {
    if (url.includes("/api/me/workbench")) {
      return new Response(JSON.stringify({ items: [{ ...issue, updated_at: "2026-11-04T10:00:00Z" }], total: 1, next_cursor: null }));
    }
    if (new URL(url).pathname.endsWith(`/issues/${id}`)) return detailResponse;
    return new Response(JSON.stringify({ issue_id: id, items: [], next_cursor: null }));
  })));
  mount(view, "zh-Hans", id, { get: () => undefined }, true);
  const list = screen.getByRole("region", { name: "协作任务" });
  const detail = screen.getByRole("region", { name: "任务详情" });
  expect(await within(list).findByRole("link", { name: /Outside current list/ })).toBeInTheDocument();
  expect(list.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
  const loading = within(detail).getByRole("status");
  expect(loading).toHaveTextContent("正在加载协作任务...");
  expect(loading.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
  await act(async () => resolve(new Response(JSON.stringify(issue))));
  expect(await within(detail).findByRole("heading", { name: issue.title })).toBeInTheDocument();
  expect(loading).not.toBeInTheDocument();
});

it("does not hide selected detail or filter rows for whitespace-only Chinese search", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("workbench")
    ? { items: [{ ...issue, title: "已加载任务", updated_at: "2026-11-04T10:00:00Z" }], total: 1, next_cursor: null }
    : url.includes("/comments?") || url.includes("/activity?") ? { issue_id: id, items: [], next_cursor: null } : issue)))));
  mount("participating", "zh-Hans");
  const list = screen.getByRole("region", { name: "协作任务" });
  expect(await screen.findByRole("heading", { name: "Outside current list" })).toBeInTheDocument();
  const search = within(list).getByRole("textbox", { name: "搜索已加载的任务" });
  fireEvent.change(search, { target: { value: "不存在" } });
  expect(within(list).getByText("匹配结果：0")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Outside current list" })).toBeInTheDocument();
  fireEvent.change(search, { target: { value: "   " } });
  expect(within(list).getByRole("link", { name: /已加载任务/ })).toBeInTheDocument();
  await userEvent.click(within(list).getByRole("button", { name: "清空搜索" }));
  expect(search).toHaveFocus();
  expect(search).toHaveValue("");
});

it("clears denied detail and keeps the account list usable", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn().mockImplementation(async (url: string) => url.includes("/api/me/workbench")
    ? new Response(JSON.stringify({ items: [], total: 0, next_cursor: null }))
    : new Response(JSON.stringify({ error: "PRIVATE_DENIED_BODY" }), { status: 403 }))));
  mount("participating");
  expect(await screen.findByText("You no longer have access to this issue.")).toBeInTheDocument();
  const list = screen.getByRole("region", { name: "Collaboration issues" });
  await userEvent.click(within(list).getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.getByText("No participating issues yet.")).toBeInTheDocument());
  expect(screen.queryByText("PRIVATE_DENIED_BODY")).toBeNull();
  expect(screen.queryByText("Shared history")).toBeNull();
});

it("provides translated workbench navigation", async () => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(url.includes("workbench") ? { items: [], total: 0, next_cursor: null } : issue)))));
  mount("current", "zh-Hans");
  expect(screen.getByRole("link", { name: "当前处理" })).toHaveAttribute("href", `/account?view=current&issue=${id}`);
  expect(screen.getByRole("link", { name: "我参与的" })).toBeInTheDocument();
});

it.each(["en", "zh-Hans"] as const)("renders persisted activity in %s with the original actor and before/after values", async locale => {
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(
    url.includes("workbench") ? { items: [], total: 0, next_cursor: null }
      : url.includes("/activity?") ? { issue_id: id, next_cursor: null, items: [{ id, issue_id: id, event_seq: "9007199254740993", kind: "issue_edited", actor: { ...account, name: "Original editor" }, created_at: "2026-10-18T00:00:00Z", details_available: true,
        target: null, handoff: null, comment_id: null, changes: [{ field: "title", before: "Previous title", after: "Updated title" }] }] }
      : url.includes("/comments?") ? { issue_id: id, items: [], next_cursor: null } : issue,
  )))));
  mount("current", locale);
  expect(await screen.findByText("Original editor")).toBeInTheDocument();
  expect(screen.getByText("Previous title")).toBeInTheDocument();
  expect(screen.getByText("Updated title")).toBeInTheDocument();
  const fullTime = new Date("2026-10-18T00:00:00Z").toLocaleString(locale, { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" });
  const time = screen.getByTitle(fullTime);
  expect(time).toHaveAttribute("datetime", "2026-10-18T00:00:00Z");
  expect(within(time).getByText(fullTime)).toHaveClass("sr-only");
});

it("keeps account administration on dedicated metadata reads and administration links", async () => {
  const api = new ApiClient("https://server.example");
  setApiInstance(api);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  configureAdminControlStorage({ getItem: () => null, setItem: vi.fn(), removeItem: vi.fn(), keys: () => [] });
  vi.spyOn(api, "getAdminMe").mockResolvedValue({ userId: id, organizationId: administrationIssue.scope,
    role: "super_admin", supported: true, allowedActions: [] });
  vi.spyOn(api, "getAdminCollaborationIssues").mockResolvedValue({ scope: administrationIssue.scope, items: [administrationIssue], nextCursor: null });
  vi.spyOn(api, "getAdminCollaborationIssue").mockResolvedValue(administrationIssue);
  vi.spyOn(api, "getAdminCollaborationMemoryVersions").mockResolvedValue({ scope: administrationIssue.scope, issueId: administrationIssue.issueId,
    currentVersion: "0", items: [], nextCursor: null });
  const ordinaryFetch = vi.fn().mockRejectedValue(new Error("Ordinary reads must not mount during administration"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(ordinaryFetch));
  const content = (path: string) => {
    const destination = parseAccountPath(path);
    if (!destination) throw new Error("Invalid administration test route");
    const nav: NavigationAdapter = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), pathname: "/account",
      searchParams: new URL(path, "https://server.example").searchParams, hash: "", getShareableUrl: value => value };
    return <QueryClientProvider client={client}><NavigationProvider value={nav}>
      <AccountWorkbenchPage destination={destination} />
    </NavigationProvider></QueryClientProvider>;
  };
  const view = renderWithI18n(content(accountPath({ administration: true })));
  const detailPath = accountPath({ administration: true, issueId: administrationIssue.issueId });
  expect(await screen.findByRole("link", { name: administrationIssue.identifier })).toHaveAttribute("href", detailPath);
  expect(ordinaryFetch).not.toHaveBeenCalled();
  view.rerender(content(detailPath));
  expect(await screen.findByRole("heading", { name: administrationIssue.identifier })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Back to collaborations" })).toHaveAttribute("href", accountPath({ administration: true }));
  expect(api.getAdminCollaborationIssue).toHaveBeenCalledWith(administrationIssue.issueId, { signal: expect.any(AbortSignal) });
  expect(ordinaryFetch).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Collaboration issues" })).not.toBeInTheDocument();
});

it("renders telemetry metadata, filters by status category, and focuses search on slash shortcut", async () => {
  const reviewItem = {
    ...issue,
    id: "00000000-0000-4000-8000-000000000011",
    title: "Pending acceptance task",
    status: "in_review",
    status_category: "in_review",
    priority: "high",
    source_workspace: { id, name: "Collab Lab", identifier: "COOP-104" },
    handler: { ...account, name: "Yang", external: true },
    updated_at: "2026-12-14T15:00:00Z",
  };
  const progressItem = {
    ...issue,
    id: "00000000-0000-4000-8000-000000000012",
    title: "Active implementation task",
    status: "in_progress",
    status_category: "in_progress",
    priority: "medium",
    source_workspace: { id, name: "Design Bench", identifier: "DES-08" },
    handler: { ...account, name: "Yang", external: false },
    updated_at: "2026-12-14T14:00:00Z",
  };
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (url: string) => new Response(JSON.stringify(
    url.includes("/api/me/workbench")
      ? { items: [reviewItem, progressItem], total: 2, next_cursor: null }
      : { items: [], unread_count: 0, next_cursor: null },
  )))));

  mount("current", "zh-Hans", null, { get: () => undefined }, true);
  const list = screen.getByRole("region", { name: "协作任务" });
  expect(await within(list).findByText("COOP-104")).toBeInTheDocument();
  expect(within(list).getByText("DES-08")).toBeInTheDocument();
  expect(within(list).getByText("外部协作者")).toBeInTheDocument();

  const filterGroup = within(list).getByRole("group", { name: "按状态筛选" });
  await userEvent.click(within(filterGroup).getByRole("button", { name: /审核中/ }));
  expect(within(list).getByRole("link", { name: /Pending acceptance task/ })).toBeInTheDocument();
  expect(within(list).queryByRole("link", { name: /Active implementation task/ })).not.toBeInTheDocument();
  expect(within(list).getByText("匹配结果：1")).toBeInTheDocument();

  await userEvent.click(within(filterGroup).getByRole("button", { name: /全部/ }));
  expect(within(list).getByRole("link", { name: /Active implementation task/ })).toBeInTheDocument();

  const search = within(list).getByRole("textbox", { name: "搜索已加载的任务" });
  expect(search).not.toHaveFocus();
  await userEvent.keyboard("/");
  expect(search).toHaveFocus();
});

it("highlights issues currently handled by the signed-in user in the participating list", async () => {
  const mine = {
    ...issue,
    id: "00000000-0000-4000-8000-000000000021",
    title: "My turn participating issue",
    status: "in_review",
    status_category: "in_review",
    source_workspace: { id, name: "Core", identifier: "CORE-12" },
    handler: { ...account, user_id: id, name: "Viewer", external: false },
    updated_at: "2026-12-14T15:00:00Z",
  };
  const others = {
    ...issue,
    id: "00000000-0000-4000-8000-000000000022",
    title: "Waiting on teammate issue",
    status: "in_progress",
    status_category: "in_progress",
    source_workspace: { id, name: "Core", identifier: "CORE-13" },
    handler: { ...account, user_id: "00000000-0000-4000-8000-000000000099", name: "Alice", external: false },
    updated_at: "2026-12-14T14:00:00Z",
  };
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async (url: string) => new Response(JSON.stringify(
    url.includes("/api/me/workbench")
      ? { items: [mine, others], total: 2, next_cursor: null }
      : { items: [], unread_count: 0, next_cursor: null },
  )))));

  mount("participating", "zh-Hans", null, { get: () => undefined }, true);
  const list = screen.getByRole("region", { name: "协作任务" });
  const myLink = await within(list).findByRole("link", { name: /My turn participating issue/ });
  const otherLink = within(list).getByRole("link", { name: /Waiting on teammate issue/ });
  expect(within(myLink).getByText("待我处理")).toBeInTheDocument();
  expect(within(otherLink).queryByText("待我处理")).not.toBeInTheDocument();
  expect(within(list).getAllByRole("button", { name: "任务操作" })).toHaveLength(2);
});

it.each(["current", "participating"] as const)(
  "supports pinning, snoozing with notes, reminding now, and archiving in the %s workbench list",
  async (view) => {
  const idA = "00000000-0000-4000-8000-000000000031";
  const idB = "00000000-0000-4000-8000-000000000032";
  type TriageState = {
    pinned_at: string | null;
    snoozed_until: string | null;
    snooze_note: string;
    reminded_at: string | null;
    archived_at: string | null;
  };
  const records = [
    {
      ...issue,
      id: idA,
      title: "Alpha workbench task",
      status: "in_progress",
      status_category: "in_progress",
      priority: "high",
      source_workspace: { id, name: "Core", identifier: "CORE-31" },
      handler: { ...account, name: "Viewer", external: false },
      updated_at: "2026-12-14T15:00:00Z",
      pinned_at: null,
      snoozed_until: null,
      snooze_note: "",
      reminded_at: null,
      archived_at: null,
    },
    {
      ...issue,
      id: idB,
      title: "Beta workbench task",
      status: "in_review",
      status_category: "in_review",
      priority: "medium",
      source_workspace: { id, name: "Core", identifier: "CORE-32" },
      handler: { ...account, name: "Viewer", external: false },
      updated_at: "2026-12-14T16:00:00Z",
      pinned_at: null,
      snoozed_until: null,
      snooze_note: "",
      reminded_at: null,
      archived_at: null,
    },
  ];
  const stateById = new Map<string, TriageState>(
    records.map((item) => [
      item.id,
      { pinned_at: null, snoozed_until: null, snooze_note: "", reminded_at: null, archived_at: null },
    ]),
  );
  const calls: Array<{ method: string; url: string; body: unknown }> = [];

  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url: input, body });
    const parsed = new URL(input);

    const triageMatch = parsed.pathname.match(/\/api\/me\/workbench\/issues\/([^/]+)\/(pin|snooze|unsnooze|archive)$/);
    if (triageMatch) {
      const [, targetId, action] = triageMatch;
      const current = stateById.get(targetId!);
      if (!current) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      const nowIso = "2026-12-15T06:00:00Z";
      if (action === "pin") {
        current.pinned_at = body?.pinned ? nowIso : null;
      } else if (action === "snooze") {
        current.snoozed_until = body?.snoozed_until ?? "2026-12-16T01:00:00Z";
        current.snooze_note = body?.note ?? "";
        current.reminded_at = null;
      } else if (action === "unsnooze") {
        current.snoozed_until = null;
        current.snooze_note = "";
        current.reminded_at = null;
      } else if (action === "archive") {
        if (body?.archived) {
          current.archived_at = nowIso;
          current.pinned_at = null;
          current.snoozed_until = null;
          current.snooze_note = "";
          current.reminded_at = null;
        } else {
          current.archived_at = null;
        }
      }
      return new Response(JSON.stringify({ issue_id: targetId, ...current }), { status: 200 });
    }

    if (parsed.pathname === "/api/me/workbench") {
      const filter = parsed.searchParams.get("filter") ?? "active";
      const enriched = records.map((item) => ({ ...item, ...stateById.get(item.id)! }));
      const activeItems = enriched
        .filter((item) => item.archived_at === null && item.snoozed_until === null)
        .sort((a, b) => {
          if (a.pinned_at && !b.pinned_at) return -1;
          if (!a.pinned_at && b.pinned_at) return 1;
          return b.updated_at.localeCompare(a.updated_at);
        });
      const snoozedItems = enriched.filter((item) => item.archived_at === null && item.snoozed_until !== null);
      const archivedItems = enriched.filter((item) => item.archived_at !== null);
      const items = filter === "snoozed" ? snoozedItems : filter === "archived" ? archivedItems : activeItems;
      return new Response(
        JSON.stringify({
          items,
          total: items.length,
          snoozed_count: snoozedItems.length,
          archived_count: archivedItems.length,
          next_cursor: null,
        }),
        { status: 200 },
      );
    }

    return new Response(JSON.stringify({ items: [], unread_count: 0, next_cursor: null }), { status: 200 });
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));

  mount(view, "zh-Hans", null, { get: () => undefined }, true);
  const backLabel = view === "current" ? "返回当前处理" : "返回我参与的";
  const list = screen.getByRole("region", { name: "协作任务" });
  const alphaLink = await within(list).findByRole("link", { name: /Alpha workbench task/ });
  const alphaRow = alphaLink.closest('[role="listitem"]')!;

  // 1. Pin Alpha -> grouped under 已置顶 above 其他任务
  await userEvent.click(within(alphaRow as HTMLElement).getByRole("button", { name: "置顶" }));
  expect(await within(list).findByText("已置顶")).toBeInTheDocument();
  expect(within(list).getByText("其他任务")).toBeInTheDocument();
  expect(within(list).getAllByRole("link").map((link) => link.textContent)).toEqual([
    expect.stringContaining("Alpha workbench task"),
    expect.stringContaining("Beta workbench task"),
  ]);
  expect(calls.some((c) => c.method === "PUT" && c.url.endsWith(`/api/me/workbench/issues/${idA}/pin`))).toBe(true);

  // 2. Snooze Alpha with a note -> moves to 已延后 sub-view
  const pinnedAlphaRow = within(list).getByRole("link", { name: /Alpha workbench task/ }).closest('[role="listitem"]')!;
  await userEvent.click(within(pinnedAlphaRow as HTMLElement).getByRole("button", { name: "延后" }));
  const snoozeDialog = await screen.findByRole("dialog");
  await userEvent.type(within(snoozeDialog).getByRole("textbox", { name: "延后备注（可选）" }), "等明日接口联调");
  await userEvent.click(within(snoozeDialog).getByRole("button", { name: /1 小时后/ }));
  expect(calls.some((c) => c.method === "POST" && c.url.endsWith(`/api/me/workbench/issues/${idA}/snooze`) && (c.body as { note?: string })?.note === "等明日接口联调")).toBe(true);

  await waitFor(() => {
    expect(within(list).queryByRole("link", { name: /Alpha workbench task/ })).not.toBeInTheDocument();
  });
  const snoozedEntry = await within(list).findByRole("button", { name: "已延后 1" });
  await userEvent.click(snoozedEntry);
  expect(await within(list).findByRole("button", { name: backLabel })).toBeInTheDocument();
  expect(await within(list).findByText(/将在 .* 提醒 · 等明日接口联调/)).toBeInTheDocument();

  // 3. Remind now -> returns Alpha to active list
  const snoozedAlphaRow = (await within(list).findByRole("link", { name: /Alpha workbench task/ })).closest('[role="listitem"]')!;
  await userEvent.click(within(snoozedAlphaRow as HTMLElement).getByRole("button", { name: "现在提醒" }));
  expect(calls.some((c) => c.method === "POST" && c.url.endsWith(`/api/me/workbench/issues/${idA}/unsnooze`))).toBe(true);
  expect(await within(list).findByRole("link", { name: /Alpha workbench task/ })).toBeInTheDocument();

  // 4. Archive Alpha -> moves to 已归档 sub-view and unarchive restores it
  const activeAlphaRow = (await within(list).findByRole("link", { name: /Alpha workbench task/ })).closest('[role="listitem"]')!;
  await userEvent.click(within(activeAlphaRow as HTMLElement).getByRole("button", { name: "归档" }));
  expect(calls.some((c) => c.method === "PUT" && c.url.endsWith(`/api/me/workbench/issues/${idA}/archive`))).toBe(true);
  await waitFor(() => {
    expect(within(list).queryByRole("link", { name: /Alpha workbench task/ })).not.toBeInTheDocument();
  });
  const archivedEntry = await within(list).findByRole("button", { name: "已归档 1" });
  await userEvent.click(archivedEntry);
  const archivedAlphaRow = (await within(list).findByRole("link", { name: /Alpha workbench task/ })).closest('[role="listitem"]')!;
  await userEvent.click(within(archivedAlphaRow as HTMLElement).getByRole("button", { name: "取消归档" }));
  expect(await within(list).findByRole("link", { name: /Alpha workbench task/ })).toBeInTheDocument();
});

it.each(["current", "participating"] as const)(
  "keeps the %s workbench list visible instead of welcome when active queue is empty but archived or snoozed items exist",
  async (view) => {
    vi.stubGlobal(
      "fetch",
      withHumanDeliveryContract(
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              items: [],
              total: 0,
              snoozed_count: 1,
              archived_count: 2,
              next_cursor: null,
            }),
          ),
        ),
      ),
    );
    mount(view, "zh-Hans", null, { get: () => undefined }, true);
    const list = screen.getByRole("region", { name: "协作任务" });
    expect(
      await within(list).findByText(
        view === "current" ? "暂无需要你处理的任务。" : "暂无参与的协作任务。",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "一起推进，始终有迹可循" })).not.toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "已延后 1" })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "已归档 2" })).toBeInTheDocument();
  },
);
