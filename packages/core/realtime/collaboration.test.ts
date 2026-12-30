import { withHumanDeliveryContract } from "../collaboration/test-server";
import { parseCollaborationIssue } from "../collaboration/schema";
// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "../api";
import { clearCollaborationAccess, collaborationAccessEpoch, collaborationIssueAccessDenied, collaborationKeys, collaborationScope, protectCollaborationRead } from "../collaboration/access";
import { collaborationIssueOptions } from "../collaboration/queries";
import { collaborationIssueFixture } from "../collaboration/test-fixtures";
import { executeCollaborationComment, prepareCollaborationComment } from "../collaboration/comment";
import { readCollaborationDrafts, saveCollaborationDraft } from "../collaboration/draft";
import { defaultStorage } from "../platform/storage";
import type { WSEventType } from "../types/events";
import { bindCollaborationRealtime } from "./collaboration";
import { issueKeys } from "../issues/queries";

const actor = "00000000-0000-4000-8000-000000000001";
const issueId = "00000000-0000-4000-8000-000000000002";
const requestId = "00000000-0000-4000-8000-000000000003";
const stored = vi.hoisted(() => new Map<string, string>());
const sessionStored = vi.hoisted(() => new Map<string, string>());
vi.mock("../auth", () => ({ useAuthStore: { getState: () => ({ user: { id: "00000000-0000-4000-8000-000000000001" } }) } }));
vi.mock("../platform/storage", () => ({
  defaultStorage: {
    keys: () => [...stored.keys()], getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key),
  },
  defaultSessionStorage: {
    keys: () => [...sessionStored.keys()], getItem: (key: string) => sessionStored.get(key) ?? null,
    setItem: (key: string, value: string) => sessionStored.set(key, value), removeItem: (key: string) => sessionStored.delete(key),
  },
}));

const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).reverse().forEach((dispose) => dispose()); stored.clear(); sessionStored.clear(); vi.unstubAllGlobals(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const change = (event_seq: string) => ({ issue_id: issueId, event_seq, collaboration_revision: "2", authority_epoch: "2" });
const receipt = { status: 201, code: "comment_created", protocol_version: 2, issue_id: issueId, comment_id: requestId, comment_revision: "1", event_id: requestId, event_seq: "3", targets: [] };

function setup() {
  setApiInstance(new ApiClient("https://server.example"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  cleanups.push(() => client.clear());
  const scope = collaborationScope(actor);
  const key = collaborationKeys.issue(scope, issueId);
  const issue = { ...collaborationIssueFixture, id: issueId, write_context: { participant_epoch: "1", account_epoch: "1" }, realtime: { event_seq: "1", authority_epoch: "1" } };
  client.setQueryData(key, issue);
  const handlers = new Map<WSEventType, (payload: unknown) => void>();
  let authenticated = () => {};
  const subscribeScope = vi.fn(() => () => {});
  const revalidateScope = vi.fn();
  const transport = {
    subscribe: (event, callback) => { handlers.set(event, callback); return () => { handlers.delete(event); }; },
    onAuthenticated: (callback) => { authenticated = callback; return () => {}; }, subscribeScope, revalidateScope,
  } satisfies Parameters<typeof bindCollaborationRealtime>[3];
  const bind = () => bindCollaborationRealtime(client, scope, issueId, transport);
  let dispose = bind();
  cleanups.push(() => dispose());
  const draft = prepareCollaborationComment(scope, parseCollaborationIssue(issue)!, requestId, "Private draft");
  return { client, scope, key, issue, draft, subscribeScope, revalidateScope, rebind: () => { dispose(); dispose = bind(); },
    emit: (event: WSEventType, payload: unknown) => handlers.get(event)?.(payload), reconnect: () => authenticated() };
}

it("subscribes once and preserves an original comment POST through ordinary updates", async () => {
  const f = setup();
  const sourceKey = issueKeys.detail(f.issue.source_workspace.id, issueId);
  f.client.setQueryData(sourceKey, { id: issueId, title: "Source snapshot" });
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }))));
  const pending = executeCollaborationComment(f.client, f.scope, f.draft);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([f.draft]);
  f.emit("collaboration:changed", change("2"));
  expect(collaborationAccessEpoch(f.client, f.scope, issueId)).toBe(0);
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([f.draft]);
  finish(json(receipt));
  await expect(pending).resolves.toEqual(receipt);
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([]);
  expect(f.subscribeScope).toHaveBeenCalledExactlyOnceWith("issue", issueId);
  expect(f.client.getQueryState(sourceKey)?.isInvalidated).toBe(true);
  expect(f.client.getQueryData(sourceKey)).toEqual({ id: issueId, title: "Source snapshot" });
});

it("refreshes source windows from issue events without copying a collaboration DTO", () => {
  const f = setup();
  const workspaceId = f.issue.source_workspace.id;
  const keys = [issueKeys.detail(workspaceId, issueId), [...issueKeys.tableAll(workspaceId), "rows"],
    issueKeys.children(workspaceId, "parent"), issueKeys.childrenByParents(workspaceId, ["parent"]),
    issueKeys.projectGantt(workspaceId, "project"), ["projects", workspaceId], ["iterations", workspaceId]];
  for (const key of keys) f.client.setQueryData(key, { source: true });
  const other = issueKeys.detail("other-workspace", "other-issue");
  f.client.setQueryData(other, { source: "other" });
  f.emit("collaboration:changed", change("2"));
  for (const key of keys) {
    expect(f.client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(f.client.getQueryData(key)).toEqual({ source: true });
  }
  expect(f.client.getQueryState(other)?.isInvalidated).toBe(false);
});

async function startNotificationPaging(direction: "next" | "previous" = "next") {
  const f = setup();
  const queryKey = [...collaborationKeys.notifications(f.scope), { view: "archived" }];
  const pages: number[] = [];
  const held = Promise.withResolvers<void>();
  const observer = new InfiniteQueryObserver(f.client, {
    queryKey,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const revision = pages.push(pageParam);
      if (revision === 2) await held.promise;
      signal.throwIfAborted();
      return { page: pageParam, revision };
    },
    getNextPageParam: (last) => last.page === 1 ? 2 : undefined,
    getPreviousPageParam: (first) => first.page === 1 ? 0 : undefined,
  });
  cleanups.push(observer.subscribe(() => {}));
  await observer.refetch();
  const page = direction === "next" ? observer.fetchNextPage() : observer.fetchPreviousPage();
  f.emit("collaboration:workbench_changed", {});
  return { ...f, observer, pages, release: async () => { held.resolve(); await page; } };
}

it("lets notification paging finish before refreshing both pages once for a burst of events", async () => {
  const f = await startNotificationPaging();
  try {
    f.emit("collaboration:workbench_changed", {});
    expect(f.observer.getCurrentResult().isFetchingNextPage).toBe(true);
    expect(f.pages).toEqual([1, 2]);
  } finally {
    await f.release();
  }
  await vi.waitFor(() => expect(f.observer.getCurrentResult().data?.pages).toEqual([
    { page: 1, revision: 3 }, { page: 2, revision: 4 },
  ]));
  expect(f.pages).toEqual([1, 2, 1, 2]);
});

it("does not replay a deferred notification refresh from an obsolete account binding", async () => {
  const f = await startNotificationPaging("previous");
  try {
    expect(f.observer.getCurrentResult().isFetchingPreviousPage).toBe(true);
    f.rebind();
  } finally {
    await f.release();
  }
  expect(f.pages).toEqual([1, 0]);
  expect(f.observer.getCurrentResult().data?.pages.map(({ page }) => page)).toEqual([0, 1]);
});

it("cancels a pending notification page immediately on access loss without replaying its deferred refresh", async () => {
  const f = await startNotificationPaging();
  clearCollaborationAccess(f.client, f.scope, issueId);
  expect(f.observer.getCurrentResult().data).toBeUndefined();
  await f.release();
  expect(f.pages).toEqual([1, 2]);
  expect(f.observer.getCurrentResult().data).toBeUndefined();
});

it("accepts only empty account invalidations and fences obsolete sessions", () => {
  const f = setup();
  const sourceKey = issueKeys.detail("source-workspace", issueId);
  f.client.setQueryData(sourceKey, { id: issueId });
  f.emit("collaboration:workbench_changed", { issue_id: issueId });
  expect(f.client.getQueryState(sourceKey)?.isInvalidated).toBe(false);
  f.emit("collaboration:workbench_changed", {});
  expect(f.client.getQueryState(sourceKey)?.isInvalidated).toBe(true);
  f.client.setQueryData(sourceKey, { id: issueId });
  setApiInstance(new ApiClient("https://another-server.example"));
  f.emit("collaboration:workbench_changed", {});
  expect(f.client.getQueryState(sourceKey)?.isInvalidated).toBe(false);
});

it("refreshes ordinary child references using a strict content-free hint without invalidating access or pending intent", () => {
  const f = setup();
  const otherKey = collaborationKeys.issue(f.scope, requestId);
  f.client.setQueryData(otherKey, { title: "Another shared issue" });
  saveCollaborationDraft(f.draft);
  for (const payload of [null, {}, { issue_id: "invalid" }, { issue_id: issueId, title: "PRIVATE_CHILD" }, { issue_id: issueId, event_seq: "2" }]) {
    f.emit("collaboration:children_changed", payload);
    expect(f.client.getQueryState(f.key)?.isInvalidated).toBe(false);
  }
  f.emit("collaboration:children_changed", { issue_id: issueId.toUpperCase() });
  expect(f.client.getQueryState(f.key)?.isInvalidated).toBe(true);
  expect(f.client.getQueryState(otherKey)?.isInvalidated).toBe(false);
  expect(f.client.getQueryData(f.key)).toEqual(f.issue);
  expect(collaborationAccessEpoch(f.client, f.scope, issueId)).toBe(0);
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([f.draft]);
  f.client.setQueryData(f.key, f.issue);
  setApiInstance(new ApiClient("https://replacement.example"));
  f.emit("collaboration:children_changed", { issue_id: issueId });
  expect(f.client.getQueryState(f.key)?.isInvalidated).toBe(false);
});

it("fences a pending POST and old GET before clearing revoked content and drafts", async () => {
  const f = setup();
  let finish!: (response: Response) => void;
  let oldGet!: (value: string) => void;
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn((_url, init) => init.method === "POST" ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(json({ code: "not_found" }, 404)))));
  const pending = executeCollaborationComment(f.client, f.scope, f.draft);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const oldRead = protectCollaborationRead(f.client, f.scope, issueId, () => new Promise<string>((resolve) => { oldGet = resolve; }));
  const cancelledEpochs: number[] = [];
  const cancel = f.client.cancelQueries.bind(f.client);
  vi.spyOn(f.client, "cancelQueries").mockImplementation((...args) => { cancelledEpochs.push(collaborationAccessEpoch(f.client, f.scope, issueId)); return cancel(...args); });
  f.emit("collaboration:access_changed", change("2"));
  expect(cancelledEpochs[0]).toBe(1);
  expect(f.client.getQueryData(f.key)).toBeUndefined();
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([]);
  finish(json(receipt)); oldGet("late private content");
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(oldRead).rejects.toMatchObject({ name: "AbortError" });
  expect(f.client.getQueryData(f.key)).toBeUndefined();
});

it("rebuilds source-member-only access after participant removal", async () => {
  const f = setup();
  const sourceOnly = { ...f.issue, write_context: null, realtime: { event_seq: "2", authority_epoch: "2" }, capabilities: {
    ...f.issue.capabilities, control_ai: false, submit_command: false, invite: false, transfer: false, remove_participants: false,
    edit: false, change_status: false, complete: false, cancel: false, reopen: false,
  } };
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => json(sourceOnly))));
  f.emit("collaboration:access_changed", change("2"));
  expect(f.client.getQueryData(f.key)).toBeUndefined();
  await vi.waitFor(() => expect(f.client.getQueryData(f.key)).toMatchObject({ write_context: null, capabilities: { read: true, control_ai: false } }));
  expect(collaborationIssueAccessDenied(f.client, f.scope, issueId)).toBe(false);
});

it("preserves independent participation and pending intent when source membership is lost", async () => {
  const f = setup();
  saveCollaborationDraft(f.draft, defaultStorage);
  const current = { ...f.issue, capabilities: { ...f.issue.capabilities, edit_source_structure: false, reorder: false } };
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => json(current))));
  f.client.setQueryData([...f.key, "source-options"], { private: "source directory" });
  f.emit("collaboration:source_access_changed", { workspace_id: f.issue.source_workspace.id });
  expect(f.client.getQueryData([...f.key, "source-options"])).toBeUndefined();
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([f.draft]);
  await vi.waitFor(() => expect(f.client.getQueryData(f.key)).toMatchObject({ capabilities: { read: true, edit_source_structure: false } }));
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([f.draft]);
  expect(collaborationIssueAccessDenied(f.client, f.scope, issueId)).toBe(false);
});

it("revalidates on reconnect with GETs only and clears a missed revocation", async () => {
  const f = setup();
  const fetch = vi.fn(async () => json({ code: "not_found" }, 404));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const observer = new QueryObserver(f.client, { ...collaborationIssueOptions(f.client, f.scope, issueId), staleTime: Infinity });
  cleanups.push(observer.subscribe(() => {}));
  f.reconnect();
  await vi.waitFor(() => expect(collaborationIssueAccessDenied(f.client, f.scope, issueId)).toBe(true));
  expect(f.client.getQueryData(f.key)).toBeUndefined();
  expect(fetch.mock.calls.length).toBeGreaterThan(0);
  for (const [, init] of fetch.mock.calls as unknown as [string, RequestInit][]) expect(init.method ?? "GET").toBe("GET");
});

it("does not let an ordinary issue read bypass a revoked access fence", async () => {
  const f = setup();
  const fetch = vi.fn(async () => json(f.issue));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  clearCollaborationAccess(f.client, f.scope, issueId);

  await expect(f.client.fetchQuery(collaborationIssueOptions(f.client, f.scope, issueId))).rejects.toMatchObject({ status: 403 });

  expect(fetch).not.toHaveBeenCalled();
  expect(f.client.getQueryData(f.key)).toBeUndefined();
  expect(collaborationIssueAccessDenied(f.client, f.scope, issueId)).toBe(true);
});

it("ignores stale and malformed events without clearing a newer snapshot or its pending key", () => {
  const f = setup();
  f.client.setQueryData(f.key, { ...f.issue, realtime: { event_seq: "9007199254740994", authority_epoch: "2" } });
  saveCollaborationDraft(f.draft);
  f.emit("collaboration:access_changed", change("9007199254740993"));
  f.emit("collaboration:access_changed", { ...change("3"), event_seq: 3 });
  f.emit("subscribe_error", { scope: "issue", id: issueId, error: "lookup_failed" });
  f.emit("subscribe_error", { scope: "issue", id: issueId, error: "unknown_scope" });
  expect(collaborationAccessEpoch(f.client, f.scope, issueId)).toBe(0);
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([f.draft]);
});

it("does not apply old-session callbacks after replacing the API instance", () => {
  const f = setup();
  setApiInstance(new ApiClient("https://replacement.example"));
  f.emit("collaboration:access_changed", change("2"));
  expect(f.client.getQueryData(f.key)).toEqual(f.issue);
  expect(collaborationAccessEpoch(f.client, f.scope, issueId)).toBe(0);
});

it("rechecks a denied issue subscription when account membership changes again", async () => {
  const f = setup();
  vi.stubGlobal("fetch", withHumanDeliveryContract(vi.fn(async () => json({ code: "not_found" }, 404))));
  f.emit("subscribe_error", { scope: "issue", id: issueId, error: "forbidden" });
  f.emit("collaboration:workbench_changed", {});
  expect(f.revalidateScope).toHaveBeenCalledExactlyOnceWith("issue", issueId);
  f.emit("subscribe_ack", { scope: "issue", id: issueId });
  f.emit("collaboration:workbench_changed", {});
  expect(f.revalidateScope).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(collaborationIssueAccessDenied(f.client, f.scope, issueId)).toBe(true));
});

it("does not clear refreshed account lists again when a denied issue subscription remounts", async () => {
  const f = setup();
  const fetch = vi.fn(async () => json({ code: "not_found" }, 404));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const listKey = [...collaborationKeys.notifications(f.scope), { view: "all" }];
  f.client.setQueryData(listKey, { items: [{ issue_title: "Private title" }] });
  saveCollaborationDraft(f.draft);
  const refused = { scope: "issue", id: issueId, error: "forbidden" };
  f.emit("subscribe_error", refused);
  await vi.waitFor(() => expect(f.client.isFetching()).toBe(0));
  expect(f.client.getQueryData(f.key)).toBeUndefined();
  expect(f.client.getQueryData(listKey)).toBeUndefined();
  expect(readCollaborationDrafts(f.draft.scope)).toEqual([]);
  const deniedEpoch = collaborationAccessEpoch(f.client, f.scope, issueId);
  const readCount = fetch.mock.calls.length;
  const redacted = { items: [{ issue_title: null, can_open: false }] };
  f.client.setQueryData(listKey, redacted);

  f.emit("subscribe_error", refused);
  f.rebind();
  f.emit("subscribe_error", refused);
  expect(collaborationAccessEpoch(f.client, f.scope, issueId)).toBe(deniedEpoch);
  expect(f.client.getQueryData(listKey)).toEqual(redacted);
  expect(f.client.getQueryData(f.key)).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(readCount);

  f.emit("collaboration:workbench_changed", {});
  expect(f.revalidateScope).toHaveBeenCalledExactlyOnceWith("issue", issueId);
  fetch.mockImplementation(async () => json(f.issue));
  f.emit("subscribe_ack", { scope: "issue", id: issueId });
  await vi.waitFor(() => expect(f.client.getQueryData(f.key)).toMatchObject({ id: issueId }));
  expect(collaborationIssueAccessDenied(f.client, f.scope, issueId)).toBe(false);
  f.emit("subscribe_ack", { scope: "issue", id: issueId });
  f.emit("collaboration:workbench_changed", {});
  expect(f.revalidateScope).toHaveBeenCalledTimes(1);

  fetch.mockImplementation(async () => json({ code: "not_found" }, 404));
  f.client.setQueryData(listKey, { items: [{ issue_title: "Private title again" }] });
  f.emit("subscribe_error", refused);
  expect(collaborationAccessEpoch(f.client, f.scope, issueId)).toBe(deniedEpoch + 1);
  expect(f.client.getQueryData(listKey)).toBeUndefined();
  expect(f.client.getQueryData(f.key)).toBeUndefined();
  await vi.waitFor(() => expect(f.client.isFetching()).toBe(0));
});

it("does not re-read or resubscribe a denied issue on follow-up access hints or authenticated remounts", async () => {
  const f = setup();
  const fetch = vi.fn(async () => json({ code: "not_found" }, 404));
  vi.stubGlobal("fetch", withHumanDeliveryContract(fetch));
  const listKey = [...collaborationKeys.notifications(f.scope), { view: "unread" }];
  f.client.setQueryData(listKey, { items: [{ issue_title: "Private title" }] });

  f.emit("collaboration:access_changed", { issue_id: issueId });
  await vi.waitFor(() => expect(f.client.isFetching()).toBe(0));
  expect(collaborationIssueAccessDenied(f.client, f.scope, issueId)).toBe(true);
  const readsAfterDenial = fetch.mock.calls.length;
  const subscribesAfterDenial = f.subscribeScope.mock.calls.length;

  f.emit("collaboration:access_changed", change("2"));
  await vi.waitFor(() => expect(f.client.isFetching()).toBe(0));
  expect(fetch).toHaveBeenCalledTimes(readsAfterDenial);

  const remountTransport = {
    subscribe: () => () => {},
    onAuthenticated: (callback: () => void) => { callback(); return () => {}; },
    subscribeScope: f.subscribeScope,
    revalidateScope: f.revalidateScope,
  };
  const dispose = bindCollaborationRealtime(f.client, f.scope, issueId, remountTransport);
  cleanups.push(dispose);
  await Promise.resolve();
  expect(f.subscribeScope).toHaveBeenCalledTimes(subscribesAfterDenial);
  expect(fetch).toHaveBeenCalledTimes(readsAfterDenial);
});
