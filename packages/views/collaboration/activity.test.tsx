import { withHumanDeliveryContract } from "@multica/core/collaboration/test-fixtures";
import { afterEach, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { collaborationScope } from "@multica/core/collaboration";
import type { AccountDestination } from "@multica/core/paths";
import { NavigationProvider } from "../navigation";
import { renderWithI18n } from "../test/i18n";
import { CollaborationActivity } from "./activity";

const id = "00000000-0000-4000-8000-000000000001";
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
vi.mock("@multica/core/auth", () => ({ useAuthStore: { getState: () => ({ user: { id: "00000000-0000-4000-8000-000000000001" } }) } }));
afterEach(() => { client.clear(); vi.unstubAllGlobals(); });

// Wire validation and malformed-event cases live in core/collaboration/activity-schema.test.ts.
it.each([
  { locale: "zh-Hans" as const, labels: ["已解决讨论", "已取消解决讨论", "已添加评论表情回应", "已移除评论表情回应", "已添加任务表情回应", "已移除任务表情回应"], openComment: "查看评论", unavailable: "此事件的详细记录暂不可用。" },
  { locale: "en" as const, labels: ["Thread resolved", "Thread reopened", "Comment reaction added", "Comment reaction removed", "Issue reaction added", "Issue reaction removed"], openComment: "Open comment", unavailable: "Detailed records are unavailable for this event." },
])("shows discussion actions, emoji and exact comment links in $locale", async ({ locale, labels, openComment, unavailable }) => {
  const events = [
    { kind: "discussion_comment_resolve", comment_id: id },
    { kind: "discussion_comment_unresolve", comment_id: id },
    { kind: "discussion_comment_add_reaction", comment_id: id, emoji: "👍" },
    { kind: "discussion_comment_remove_reaction", comment_id: id, emoji: "👍🏽" },
    { kind: "discussion_issue_add_reaction", comment_id: null, emoji: "🎉" },
    { kind: "discussion_issue_remove_reaction", comment_id: null, emoji: "❤️" },
  ];
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ issue_id: id, next_cursor: null,
    items: events.map((event, index) => ({ id: `00000000-0000-4000-8000-${String(index + 2).padStart(12, "0")}`, issue_id: id,
      event_seq: String(events.length - index), actor: { user_id: id, name: "yanfa1", avatar_url: "", external: false }, created_at: "2026-12-04T02:19:26Z",
      details_available: true, target: null, handoff: null, changes: [], ...event })),
  })))));
  renderWithI18n(<QueryClientProvider client={client}><NavigationProvider value={{ pathname: "/account", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: path => path }}>
    <CollaborationActivity scope={collaborationScope(id)} destination={{ view: "participating", issueId: id, commentId: null }} />
  </NavigationProvider></QueryClientProvider>, { locale });
  await screen.findByText(labels[0]!);
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(events.length);
  events.forEach((event, index) => {
    const row = within(rows[index]!);
    expect(row.getByText(labels[index]!)).toBeVisible();
    expect(row.getByText("yanfa1")).toBeVisible();
    if (event.emoji) expect(row.getByText(event.emoji)).toBeVisible();
    if (event.comment_id) expect(row.getByRole("link", { name: openComment })).toHaveAttribute("href", `/account?view=participating&issue=${id}#comment-${id}`);
    else expect(row.queryByRole("link", { name: openComment })).toBeNull();
  });
  expect(screen.queryByText(unavailable)).toBeNull();
});

it("reports activity read failures to the drawer entry and clears attention after retry", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("Offline"))
    .mockResolvedValue(new Response(JSON.stringify({ issue_id: id, items: [], next_cursor: null })));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const status = vi.fn();
  renderWithI18n(<QueryClientProvider client={client}><CollaborationActivity scope={collaborationScope(id)}
    destination={{ view: "participating", issueId: id, commentId: null }} onStatusChange={status} /></QueryClientProvider>);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load collaboration. Try again.");
  await waitFor(() => expect(status).toHaveBeenLastCalledWith({ attention: true }));
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(status).toHaveBeenLastCalledWith({ attention: false }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  [{ view: "participating", issueId: id, commentId: null, runId: id }, `/account?view=participating&issue=${id}#comment-${id}`],
  [{ view: "notifications", notificationView: "archived", notificationId: id, issueId: id, commentId: null, runId: id }, `/account?view=notifications&filter=archived&notification=${id}&issue=${id}#comment-${id}`],
  [{ view: "notifications", notificationView: "all", notificationId: id, issueId: id, commentId: null, informationHandoffId: id }, `/account?view=notifications&filter=all&notification=${id}&issue=${id}#comment-${id}`],
] satisfies [AccountDestination, string][])("keeps the originating page when opening a linked activity comment", async (destination, href) => {
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ issue_id: id, next_cursor: null, items: [{
    id, issue_id: id, event_seq: "1", kind: "comment_created", actor: null, created_at: "2026-11-21T10:00:00Z",
    details_available: true, target: null, handoff: null, comment_id: id, changes: [],
  }] })))));
  renderWithI18n(<QueryClientProvider client={client}><NavigationProvider value={{ pathname: "/account", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: path => path }}>
    <CollaborationActivity scope={collaborationScope(id)} destination={destination} />
  </NavigationProvider></QueryClientProvider>);
  expect(await screen.findByRole("link", { name: "Open comment" })).toHaveAttribute("href", href);
});

function activityEvent(sequence: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(sequence + 20).padStart(12, "0")}`,
    issue_id: id, event_seq: String(sequence), kind: "created",
    actor: { user_id: id, name: "杨尚伟", avatar_url: "", external: false },
    created_at: "2026-12-04T10:00:00Z", details_available: true,
    target: null, handoff: null, comment_id: null, changes: [], ...overrides,
  };
}

function renderActivity(locale: "en" | "zh-Hans" = "en") {
  return renderWithI18n(<QueryClientProvider client={client}><NavigationProvider value={{ pathname: "/account", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: path => path }}>
    <CollaborationActivity scope={collaborationScope(id)} destination={{ view: "participating", issueId: id, commentId: null }} />
  </NavigationProvider></QueryClientProvider>, { locale });
}

// activity-presentation.test.ts owns timezone, ordering, filtering and identity matrices.
it.each([
  { locale: "en" as const, before: "In review", after: "Done", heading: "December 4, 2026", time: "December 4, 2026" },
  { locale: "zh-Hans" as const, before: "审核中", after: "已完成", heading: "2026年12月4日", time: "2026年12月4日" },
])("renders compact status changes, full accessible times and original handoff notes in $locale", async ({ locale, before, after, heading, time }) => {
  setApiInstance(new ApiClient("https://server.example"));
  const items = [
    activityEvent(3, { kind: "completed", changes: [{ field: "status", before: "in_review", after: "done" }] }),
    activityEvent(2, { kind: "information_returned", handoff: { id, purpose: "information_return", from: { user_id: id, name: "杨尚伟", avatar_url: "", external: false }, to: { user_id: id, name: "yanfa1", avatar_url: "", external: false }, note: "原始备注 **保留加粗**" } }),
    activityEvent(1, { created_at: "2026-12-03T10:00:00Z", kind: "status_changed", changes: [{ field: "status", before: "waiting_for_release", after: "in_progress" }] }),
  ];
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ issue_id: id, items, next_cursor: null })))));
  const { container } = renderActivity(locale);
  await screen.findByRole("heading", { name: heading });
  const rows = container.querySelectorAll<HTMLElement>("[data-activity-id]");
  expect(rows).toHaveLength(3);
  expect(within(rows[0]!).getByText(before)).toBeVisible();
  expect(within(rows[0]!).getByText(after)).toBeVisible();
  expect(rows[0]?.querySelector("time")).toHaveAttribute("datetime", "2026-12-04T10:00:00Z");
  expect(rows[0]?.querySelector("time .sr-only")).toHaveTextContent(time);
  expect(rows[0]?.querySelector("time")?.getAttribute("title")).toMatch(/\d{2}:\d{2}:\d{2}/);
  expect(within(rows[1]!).getByText("yanfa1")).toBeVisible();
  expect(within(rows[1]!).getByText("保留加粗").tagName).toBe("STRONG");
  expect(within(rows[2]!).getByText("waiting_for_release")).toBeVisible();
  expect(screen.queryByText("in_review")).toBeNull();
  expect(screen.queryByText("done", { exact: true })).toBeNull();
});

it("filters only loaded records, keeps pagination for no matches, and orders the loaded set without fetching everything", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const newest = activityEvent(3, { kind: "completed", changes: [{ field: "status", before: "in_review", after: "done" }] });
  const older = activityEvent(2, { kind: "status_changed", changes: [{ field: "status", before: "todo", after: "in_progress" }] });
  const comment = activityEvent(1, { kind: "comment_created", comment_id: id });
  const fetch = vi.fn(async (input: string) => {
    const cursor = new URL(input).searchParams.get("cursor");
    return new Response(JSON.stringify({ issue_id: id, items: cursor ? [comment] : [newest, older], next_cursor: cursor ? null : "older-events" }));
  });
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const { container } = renderActivity();
  await screen.findByText("Showing 2 of 2 loaded records");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Discussion" }));
  expect(screen.getByRole("button", { name: "Discussion" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("No matching records in the loaded activity.")).toBeVisible();
  expect(screen.getByText("Filtering and sorting apply to loaded records. Load more to include earlier activity.")).toBeVisible();
  expect(screen.getByText("Information handoff history", { selector: "summary" })).toBeVisible();
  expect(screen.queryByText("No activity yet.")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Load more" }));
  await screen.findByRole("link", { name: "Open comment" });
  expect(screen.getByText("1 record")).toBeVisible();
  expect(screen.queryByText("Filtering and sorting apply to loaded records. Load more to include earlier activity.")).toBeNull();
  await user.click(screen.getByRole("button", { name: "All" }));
  expect([...container.querySelectorAll("[data-activity-id]")].map(row => row.getAttribute("data-activity-id"))).toEqual([newest.id, older.id, comment.id]);
  await user.click(screen.getByRole("button", { name: "Newest first" }));
  expect(screen.getByRole("button", { name: "Oldest first" })).toBeVisible();
  expect([...container.querySelectorAll("[data-activity-id]")].map(row => row.getAttribute("data-activity-id"))).toEqual([comment.id, older.id, newest.id]);
  expect(fetch).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole("button", { name: "Handoffs" }));
  expect(screen.getByText("No records match this filter.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Show all activity" }));
  expect(container.querySelectorAll("[data-activity-id]")).toHaveLength(3);
});

it("does not claim an empty history when an empty loaded page has a cursor", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ issue_id: id, items: [], next_cursor: "older" })))));
  renderActivity();
  await screen.findByText("Showing 0 of 0 loaded records");
  expect(screen.queryByText("No activity yet.")).toBeNull();
  expect(screen.getByRole("button", { name: "Load more" })).toBeVisible();
});

it("retains stage, repair, edited-field and unavailable-event evidence in the default timeline", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const items = [
    activityEvent(4, { kind: "stage_roles_configured", stage: { role_revision: "123" } }),
    activityEvent(3, { kind: "information_repaired", information_repair: { handoff_id: id, previous_status: "blocked", restored_status: "todo", target_user_id: id, basis: { kind: "human_selected" } } }),
    activityEvent(2, { kind: "issue_edited", changes: [{ field: "description", before: "Original description", after: "Updated **description**" }, { field: "title", before: "Old title", after: "New title" }] }),
    activityEvent(1, { kind: "other", actor: null, details_available: false }),
  ];
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ issue_id: id, items, next_cursor: null })))));
  const { container } = renderActivity();
  await screen.findByText("Stage roles configured");
  const rows = container.querySelectorAll<HTMLElement>("[data-activity-id]");
  expect(within(rows[0]!).getByText("123")).toBeVisible();
  expect(within(rows[1]!).getByText("Blocked")).toBeVisible();
  expect(within(rows[1]!).getByText("Todo")).toBeVisible();
  expect(within(rows[1]!).getByText("Choose a working status")).toBeVisible();
  expect(within(rows[2]!).getByText("Original description")).toBeVisible();
  expect(within(rows[2]!).getByText("description").tagName).toBe("STRONG");
  expect(within(rows[2]!).getByText("Old title")).toBeVisible();
  expect(within(rows[2]!).getByText("New title")).toBeVisible();
  expect(within(rows[3]!).getByText("Detailed records are unavailable for this event.")).toBeVisible();
});

it("clears knowledgeCandidateId anchor when linking to a comment from a #knowledge-<uuid> deep-link", async () => {
  setApiInstance(new ApiClient("https://server.example"));
  const candidateId = "00000000-0000-4000-8000-000000000099";
  const commentId = "00000000-0000-4000-8000-000000000088";
  const items = [activityEvent(1, { kind: "comment_created", comment_id: commentId })];
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => new Response(JSON.stringify({ issue_id: id, items, next_cursor: null })))));
  renderWithI18n(<QueryClientProvider client={client}><NavigationProvider value={{ pathname: "/account", searchParams: new URLSearchParams(), hash: "", push: vi.fn(), replace: vi.fn(), back: vi.fn(), getShareableUrl: path => path }}>
    <CollaborationActivity scope={collaborationScope(id)} destination={{ view: "participating", issueId: id, commentId: null, knowledgeCandidateId: candidateId }} />
  </NavigationProvider></QueryClientProvider>);
  const link = await screen.findByRole("link", { name: "Open comment" });
  expect(link).toHaveAttribute("href", `/account?view=participating&issue=${id}#comment-${commentId}`);
});
