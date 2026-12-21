/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import type { WSClient } from "../api/ws-client";
import { defaultStorage } from "../platform/storage";
import { issueKeys } from "../issues/queries";
import { chatKeys } from "../chat/queries";
import { inboxKeys } from "../inbox/queries";
import { runtimeKeys } from "../runtimes/queries";
import { workspaceWorkingAgentsKeys } from "../agents/queries";
import { workspaceKeys } from "../workspace/queries";
import { triageKeys } from "../triage/queries";
import { projectKeys } from "../projects/queries";
import { projectResourceKeys } from "../projects/resource-queries";
import { sourceCodeKeys } from "../source-code/queries";
import { issueStatusKeys } from "../issue-statuses/queries";
import {
  finishWorkspaceLeavePending,
  isWorkspaceLeavePending,
  markWorkspaceDeletePending,
  markWorkspaceLeavePending,
  unmarkWorkspaceDeletePending,
  unmarkWorkspaceLeavePending,
} from "../workspace/pending-delete";
import { canAccessProject, resetProjectAccessSession } from "../projects/access";
import { useRealtimeSync, type RealtimeSyncStores } from "./use-realtime-sync";

vi.mock("../platform/workspace-storage", () => ({
  getCurrentWsId: () => "ws-1",
  getCurrentSlug: () => "test-ws",
  // Draft stores are now loaded transitively (storage-cleanup → register-all-drafts)
  // so their persist wiring must resolve against this mock.
  createWorkspaceAwareStorage: (adapter: unknown) => adapter,
  registerForWorkspaceRehydration: () => {},
}));

vi.mock("../paths", () => ({
  useHasOnboarded: () => true,
  resolvePostAuthDestination: () => "/",
}));

function createMockWs(): WSClient {
  return {
    on: vi.fn(() => () => {}),
    onAny: vi.fn(() => () => {}),
    onReconnect: vi.fn(() => () => {}),
  } as unknown as WSClient;
}

function createStores(): RealtimeSyncStores {
  return {
    authStore: Object.assign(() => ({}), {
      getState: () => ({ user: { id: "u1" } }),
      subscribe: () => () => {},
      setState: () => {},
      destroy: () => {},
    }),
  } as unknown as RealtimeSyncStores;
}

function createWrapper(qc: QueryClient) {
  // Named function (not arrow) so react/display-name lint rule passes —
  // anonymous render-fn components break that rule even in test files.
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

describe("useRealtimeSync — ws instance change", () => {
  let qc: QueryClient;
  let stores: RealtimeSyncStores;
  let invalidateSpy: MockInstance<QueryClient["invalidateQueries"]>;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stores = createStores();
    invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  });

  it("refreshes each source workspace's snooze state even while another workspace is active", () => {
    vi.useFakeTimers();
    try {
      const ws = createMockWs();
      renderHook(() => useRealtimeSync(ws, stores), { wrapper: createWrapper(qc) });
      const onAny = vi.mocked(ws.onAny).mock.calls[0]?.[0];
      expect(onAny).toBeDefined();
      invalidateSpy.mockClear();
      onAny?.({ type: "inbox:updated", payload: { workspace_id: "ws-2" } });
      onAny?.({ type: "inbox:unread", payload: { workspace_id: "ws-3" } });
      vi.advanceTimersByTime(100);
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: inboxKeys.all("ws-2") });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: inboxKeys.all("ws-3") });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: inboxKeys.unreadSummary() });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: inboxKeys.all("ws-1") });
    } finally { vi.useRealTimers(); }
  });

  it("recovers all cached inbox workspaces after a reconnect", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), { wrapper: createWrapper(qc) });
    invalidateSpy.mockClear();
    vi.mocked(ws.onReconnect).mock.calls[0]?.[0]();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["inbox"] });
  });

  it("refreshes source snapshots only for the project whose binding changed", () => {
    vi.useFakeTimers();
    try {
      const ws = createMockWs();
      renderHook(() => useRealtimeSync(ws, stores), { wrapper: createWrapper(qc) });
      const onAny = vi.mocked(ws.onAny).mock.calls[0]![0];
      const file = sourceCodeKeys.file("ws-1", "p1", "r", "github_repo", "index.ts");
      const other = sourceCodeKeys.file("ws-1", "p2", "r2", "github_repo", "index.ts");
      qc.setQueryData(file, "original");
      qc.setQueryData(other, "unrelated");
      onAny({ type: "issue:updated", payload: { issue: { id: "i1", workspace_id: "ws-1" } } });
      vi.advanceTimersByTime(100);
      expect(qc.getQueryState(file)?.isInvalidated).toBe(false);

      onAny({ type: "project_resource:updated", payload: { project_id: "p1", resource: { id: "r" } } });
      vi.advanceTimersByTime(100);
      expect(qc.getQueryData(file)).toBeUndefined();
      expect(qc.getQueryData(other)).toBe("unrelated");
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: projectResourceKeys.list("ws-1", "p1") });
    } finally { vi.useRealTimers(); }
  });

  it("debounces ordinary issue updates into iteration projection invalidation", () => {
    vi.useFakeTimers();
    try {
      const ws = createMockWs(); renderHook(() => useRealtimeSync(ws, stores), { wrapper: createWrapper(qc) });
      const onAny = vi.mocked(ws.onAny).mock.calls[0]![0];
      invalidateSpy.mockClear();
      onAny({ type: "issue:updated", payload: { issue: { id: "i1", workspace_id: "ws-1", status: "done" } } });
      onAny({ type: "issue:updated", payload: { issue: { id: "i2", workspace_id: "ws-1", status: "todo" } } });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["iterations", "ws-1"] });
      vi.advanceTimersByTime(100);
      expect(invalidateSpy.mock.calls.filter(([filter]) => JSON.stringify(filter?.queryKey) === JSON.stringify(["iterations", "ws-1"]))).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("invalidates triage after reconnect and dispatches committed triage events", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), { wrapper: createWrapper(qc) });
    const handler = vi.mocked(ws.on).mock.calls.find(([event]) => event === "triage:updated")?.[1];
    expect(handler).toBeDefined();
    handler!({ workspace_id: "ws-2", issue_id: "i1" });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: triageKeys.all("ws-2") });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: issueKeys.all("ws-2") });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: projectKeys.all("ws-2") });
    invalidateSpy.mockClear();
    vi.mocked(ws.onReconnect).mock.calls[0]?.[0]();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: triageKeys.all("ws-1") });
  });

  it("refreshes a source member's lists on a content-free workspace collaboration tick", () => {
    vi.useFakeTimers();
    try {
      const ws = createMockWs();
      renderHook(() => useRealtimeSync(ws, stores), { wrapper: createWrapper(qc) });
      const onAny = vi.mocked(ws.onAny).mock.calls[0]![0];
      invalidateSpy.mockClear();
      onAny({ type: "collaboration:workbench_changed", payload: { issue: "private" } });
      vi.advanceTimersByTime(100);
      expect(invalidateSpy).not.toHaveBeenCalled();
      onAny({ type: "collaboration:workbench_changed", payload: {} });
      vi.advanceTimersByTime(100);
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: issueKeys.all("ws-1") });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: projectKeys.all("ws-1") });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["iterations", "ws-1"] });
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["issue:updated", { issue: { id: "i1", workspace_id: "ws-1", admission_status: "pending", revision: 2, title: "Edited" } }],
    ["issue:deleted", { issue_id: "i1" }],
    ["issue_labels:changed", { issue_id: "i1", labels: [], issue_revision: 2 }],
    ["issue_attachments:changed", { issue_id: "i1", issue_revision: 2 }],
    ["issue_metadata:changed", { issue_id: "i1", metadata: {}, issue_revision: 2 }],
    ["issue_properties:changed", { issue_id: "i1", properties: {}, issue_revision: 2 }],
    ["comment:created", { comment: { id: "c1", issue_id: "i1" }, issue_revision: 2 }],
    ["comment:updated", { comment: { id: "c1", issue_id: "i1" }, issue_revision: 2 }],
    ["comment:deleted", { comment_id: "c1", issue_id: "i1", issue_revision: 2 }],
    ["issue_reaction:added", { issue_id: "i1", issue_revision: 2 }],
    ["issue_reaction:removed", { issue_id: "i1", issue_revision: 2 }],
  ] as const)("refreshes only affected triage detail/lists after %s", (event, payload) => {
    const ws = createMockWs();
    const detail = triageKeys.detail("ws-1", "i1");
    const list = triageKeys.list("ws-1", { q: "Edited" });
    const otherDetail = triageKeys.detail("ws-1", "i2");
    const otherWorkspace = triageKeys.list("ws-2", {});
    const history = triageKeys.history("ws-1", {});
    qc.setQueryData(detail, { issue: { id: "i1", workspace_id: "ws-1", admission_status: "pending", revision: 1 } });
    for (const key of [list, otherDetail, otherWorkspace, history]) qc.setQueryData(key, {});
    renderHook(() => useRealtimeSync(ws, stores), { wrapper: createWrapper(qc) });
    const handler = vi.mocked(ws.on).mock.calls.find(([type]) => type === event)?.[1];
    handler!(payload);
    expect(qc.getQueryState(detail)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(list)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(otherDetail)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(otherWorkspace)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(history)?.isInvalidated).toBe(false);
  });

  it("skips invalidation on first non-null ws instance", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });

    // The main effect calls invalidateQueries for its own setup, but the
    // ws-instance-change effect should NOT have fired invalidation.
    // The only invalidateQueries calls should come from the main effect's
    // event handlers, not from the instance-change effect.
    // We verify by checking that no call was made with workspaceKeys.list()
    // pattern from the instance-change path (it logs a specific message).
    // Simpler: count calls — first mount with a ws should not trigger the
    // workspace-scoped bulk invalidation.
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("does not invalidate when ws goes from instance to null", () => {
    const ws1 = createMockWs();
    const { rerender } = renderHook(
      ({ ws }) => useRealtimeSync(ws, stores),
      { initialProps: { ws: ws1 as WSClient | null }, wrapper: createWrapper(qc) },
    );

    invalidateSpy.mockClear();
    rerender({ ws: null });

    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("invalidates exactly once when a new ws instance appears after null gap", () => {
    const ws1 = createMockWs();
    const { rerender } = renderHook(
      ({ ws }) => useRealtimeSync(ws, stores),
      { initialProps: { ws: ws1 as WSClient | null }, wrapper: createWrapper(qc) },
    );

    // Simulate workspace switch: ws -> null -> new ws
    invalidateSpy.mockClear();
    rerender({ ws: null });
    expect(invalidateSpy).not.toHaveBeenCalled();

    const ws2 = createMockWs();
    rerender({ ws: ws2 });

    // Should have called invalidateQueries for all workspace-scoped keys
    // (16 workspace-scoped [incl. property definitions] + 6 per-issue
    // prefixes + the workspace working-agents projection + issue execution
    // summary + 5 per-chat prefixes + 1 workspaceKeys.list() + 1
    // cross-workspace inbox unread summary + unified inbox entry + account
    // actionable inbox + triage + iterations + source code = 37 calls)
    expect(invalidateSpy).toHaveBeenCalledTimes(37);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: sourceCodeKeys.workspace("ws-1") });
    expect(invalidateSpy.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === "inbox-entry")).toHaveLength(1);
    expect(invalidateSpy.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === "inbox-actionable")).toHaveLength(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["iterations", "ws-1"] });
  });

  it("does not re-invalidate when rerendered with the same ws instance", () => {
    const ws1 = createMockWs();
    const { rerender } = renderHook(
      ({ ws }) => useRealtimeSync(ws, stores),
      { initialProps: { ws: ws1 as WSClient | null }, wrapper: createWrapper(qc) },
    );

    invalidateSpy.mockClear();
    // Rerender with same instance
    rerender({ ws: ws1 });

    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("invalidates chat, pins, labels, and invitations queries on ws instance change", () => {
    const ws1 = createMockWs();
    const { rerender } = renderHook(
      ({ ws }) => useRealtimeSync(ws, stores),
      { initialProps: { ws: ws1 as WSClient | null }, wrapper: createWrapper(qc) },
    );

    invalidateSpy.mockClear();
    rerender({ ws: null });

    const ws2 = createMockWs();
    rerender({ ws: ws2 });

    const calls = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey);
    expect(calls).toContainEqual(["chat", "ws-1"]);
    expect(calls).toContainEqual(["labels", "ws-1"]);
    expect(calls).toContainEqual(["workspaces", "ws-1", "invitations"]);
    // A catalog edit made while this client was disconnected is otherwise
    // invisible for the query's whole 5-minute staleTime.
    expect(calls).toContainEqual(issueStatusKeys.all("ws-1"));
  });

  it("invalidates agent projections when a daemon changes liveness", () => {
    vi.useFakeTimers();
    try {
      const ws = createMockWs();
      renderHook(() => useRealtimeSync(ws, stores), {
        wrapper: createWrapper(qc),
      });
      const onAny = vi.mocked(ws.onAny).mock.calls[0]?.[0];
      expect(onAny).toBeDefined();

      invalidateSpy.mockClear();
      onAny!({ type: "daemon:register", payload: {} } as never);
      vi.advanceTimersByTime(100);

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: runtimeKeys.all("ws-1"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: workspaceKeys.agents("ws-1"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("invalidates per-issue caches (no wsId in key) on ws instance change", () => {
    // These keys are not under the ["issues", wsId] prefix, so they need
    // their own invalidation on recovery — otherwise events missed while
    // disconnected leave them stale forever (staleTime: Infinity, #3953).
    const ws1 = createMockWs();
    const { rerender } = renderHook(
      ({ ws }) => useRealtimeSync(ws, stores),
      { initialProps: { ws: ws1 as WSClient | null }, wrapper: createWrapper(qc) },
    );

    invalidateSpy.mockClear();
    rerender({ ws: null });

    const ws2 = createMockWs();
    rerender({ ws: ws2 });

    const calls = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey);
    expect(calls).toContainEqual(["issues", "timeline"]);
    expect(calls).toContainEqual(["issues", "reactions"]);
    expect(calls).toContainEqual(["issues", "subscribers"]);
    expect(calls).toContainEqual(["issues", "usage"]);
    expect(calls).toContainEqual(["issues", "attachments"]);
    expect(calls).toContainEqual(["issues", "tasks"]);
  });

  it("invalidates per-chat-session caches (no wsId in key) on ws instance change", () => {
    // These keys are not under the ["chat", wsId] prefix, so they need their
    // own recovery invalidation when reconnecting after missed chat/task events.
    const ws1 = createMockWs();
    const { rerender } = renderHook(
      ({ ws }) => useRealtimeSync(ws, stores),
      { initialProps: { ws: ws1 as WSClient | null }, wrapper: createWrapper(qc) },
    );

    invalidateSpy.mockClear();
    rerender({ ws: null });

    const ws2 = createMockWs();
    rerender({ ws: ws2 });

    const calls = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey);
    expect(calls).toContainEqual(["chat", "messages"]);
    expect(calls).toContainEqual(["chat", "messages-page"]);
    expect(calls).toContainEqual(["chat", "pending-task"]);
    expect(calls).toContainEqual(["task-messages"]);
  });

  it("invalidates per-chat-session caches after an established ws reconnects", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    const reconnect = vi.mocked(ws.onReconnect).mock.calls[0]?.[0];
    expect(reconnect).toBeDefined();

    invalidateSpy.mockClear();
    reconnect!();

    const calls = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey);
    expect(calls).toContainEqual(chatKeys.messagesAll());
    expect(calls).toContainEqual(chatKeys.messagesPageAll());
    expect(calls).toContainEqual(chatKeys.pendingTaskAll());
  });

  it("invalidates one issue attachment cache after detached channel media binds", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    const attachmentChanged = vi
      .mocked(ws.on)
      .mock.calls.find(([event]) => event === "issue_attachments:changed")?.[1];
    expect(attachmentChanged).toBeDefined();

    (attachmentChanged as (payload: unknown) => void)({ issue_id: "issue-1" });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: issueKeys.attachments("issue-1"),
    });
  });
  it("refetches the status catalog after an admin changes it elsewhere", async () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    const onAny = vi.mocked(ws.onAny).mock.calls[0]?.[0];
    expect(onAny).toBeDefined();

    onAny!({ type: "issue_status:changed", payload: { action: "created" } } as never);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: issueStatusKeys.all("ws-1"),
    });
    // Deliberately NOT the issue caches. A row stores the status KEY; its name,
    // color and category are resolved from the catalog at render time, so no
    // cached issue field can go stale here. Dragging every board and list along
    // would turn one admin rename into a workspace-wide refetch storm on every
    // connected client. (MUL-6458)
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: issueKeys.all("ws-1"),
    });
  });

  it("ignores removed DingTalk group-route events", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    const onAny = vi.mocked(ws.onAny).mock.calls[0]?.[0];
    expect(onAny).toBeDefined();

    onAny!({ type: "dingtalk_group_route:updated", payload: {} } as never);

    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("invalidates the current workspace chat list when a channel creates a session", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    const sessionCreated = vi
      .mocked(ws.on)
      .mock.calls.find(([event]) => event === "chat:session_created")?.[1];
    expect(sessionCreated).toBeDefined();

    (sessionCreated as (payload: unknown) => void)({
      workspace_id: "ws-1",
      chat_session_id: "channel-session-1",
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: chatKeys.sessions("ws-1"),
    });

		invalidateSpy.mockClear();
		(sessionCreated as (payload: unknown) => void)({
			workspace_id: "ws-2",
			chat_session_id: "other-workspace-session",
		});
		expect(invalidateSpy).not.toHaveBeenCalled();
  });
});

describe("useRealtimeSync — queued chat promotion", () => {
  it("refetches the transcript when a queued prompt starts running", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ws = createMockWs();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    renderHook(() => useRealtimeSync(ws, createStores()), {
      wrapper: createWrapper(qc),
    });
    const dispatch = vi
      .mocked(ws.on)
      .mock.calls.find(([event]) => event === "task:dispatch")?.[1];
    expect(dispatch).toBeDefined();

    invalidate.mockClear();
    (dispatch as (payload: unknown) => void)({
      task_id: "task-follow-up",
      chat_session_id: "session-1",
    });

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: chatKeys.messages("session-1"),
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: chatKeys.messagesPage("session-1"),
    });
  });
});

describe("useRealtimeSync — Table server membership invalidation", () => {
  let qc: QueryClient;
  let stores: RealtimeSyncStores;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stores = createStores();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("invalidates Table queries after a task lifecycle event", () => {
    vi.useFakeTimers();
    const ws = createMockWs();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    const onAny = vi.mocked(ws.onAny).mock.calls[0]?.[0];
    expect(onAny).toBeDefined();

    onAny!({ type: "task:completed", payload: {} } as never);
    vi.advanceTimersByTime(100);

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: issueKeys.tableAll("ws-1"),
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: workspaceWorkingAgentsKeys.all("ws-1"),
    });
  });

  it("invalidates Table queries after a property definition changes", () => {
    const ws = createMockWs();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    const propertyUpdated = vi
      .mocked(ws.on)
      .mock.calls.find(([event]) => event === "property:updated")?.[1];
    expect(propertyUpdated).toBeDefined();

    (propertyUpdated as (payload: unknown) => void)({});

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: issueKeys.tableAll("ws-1"),
    });
  });
});

describe("useRealtimeSync — workspace:deleted self-initiated suppression", () => {
  let qc: QueryClient;
  let stores: RealtimeSyncStores;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stores = createStores();
  });

  afterEach(() => {
    unmarkWorkspaceDeletePending("ws-2");
    localStorage.clear();
  });

  // getCurrentWsId is mocked to "ws-1" at module level, so deleting "ws-2"
  // never enters the relocate branch — these tests only exercise the
  // storage-cleanup path, which is the observable difference between a
  // handled and a suppressed event.
  const dispatchWorkspaceDeleted = (ws: WSClient, workspaceId: string) => {
    const call = vi
      .mocked(ws.on)
      .mock.calls.find(([event]) => event === "workspace:deleted");
    expect(call).toBeDefined();
    (call![1] as (p: unknown) => void)({ workspace_id: workspaceId });
  };

  it("ignores the event for a delete this client initiated", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    qc.setQueryData(workspaceKeys.list(), [{ id: "ws-2", slug: "delete-me" }]);
    defaultStorage.setItem("multica_issue_draft:delete-me", "draft");

    markWorkspaceDeletePending("ws-2");
    dispatchWorkspaceDeleted(ws, "ws-2");

    // useDeleteWorkspace.onSuccess owns cleanup for self-initiated deletes;
    // the handler must not have touched storage.
    expect(defaultStorage.getItem("multica_issue_draft:delete-me")).toBe("draft");
  });

  it("still cleans up for a delete initiated elsewhere", () => {
    const ws = createMockWs();
    renderHook(() => useRealtimeSync(ws, stores), {
      wrapper: createWrapper(qc),
    });
    qc.setQueryData(workspaceKeys.list(), [{ id: "ws-2", slug: "delete-me" }]);
    defaultStorage.setItem("multica_issue_draft:delete-me", "draft");

    dispatchWorkspaceDeleted(ws, "ws-2");

    expect(defaultStorage.getItem("multica_issue_draft:delete-me")).toBeNull();
  });
});

describe("useRealtimeSync — member:removed and member:added leave coordination", () => {
  let qc: QueryClient;
  let stores: RealtimeSyncStores;
  let onToast: ReturnType<typeof vi.fn<(message: string, type?: "info" | "error") => void>>;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stores = createStores();
    onToast = vi.fn();
  });

  afterEach(() => {
    unmarkWorkspaceLeavePending("ws-1");
    unmarkWorkspaceLeavePending("ws-2");
    resetProjectAccessSession(qc);
    qc.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const dispatchEvent = (ws: WSClient, eventName: string, payload: unknown) => {
    const call = vi
      .mocked(ws.on)
      .mock.calls.find(([event]) => event === eventName);
    expect(call).toBeDefined();
    (call![1] as (p: unknown) => void)(payload);
  };

  it("suppresses toast, storage wipe, project wipe, and relocate for a self-initiated leave", () => {
    const ws = createMockWs();
    const fetchQuerySpy = vi.spyOn(qc, "fetchQuery").mockResolvedValue([]);
    renderHook(() => useRealtimeSync(ws, stores, onToast), {
      wrapper: createWrapper(qc),
    });
    qc.setQueryData(workspaceKeys.list(), [{ id: "ws-1", slug: "test-ws" }]);
    defaultStorage.setItem("multica_issue_draft:test-ws", "draft");

    markWorkspaceLeavePending("ws-1");
    dispatchEvent(ws, "member:removed", {
      member_id: "m-1",
      user_id: "u1",
      workspace_id: "ws-1",
    });

    expect(defaultStorage.getItem("multica_issue_draft:test-ws")).toBe("draft");
    expect(canAccessProject("ws-1")).toBe(true);
    expect(onToast).not.toHaveBeenCalled();
    expect(fetchQuerySpy).not.toHaveBeenCalled();

    // Still suppressed during the post-success grace window.
    finishWorkspaceLeavePending("ws-1");
    dispatchEvent(ws, "member:removed", {
      member_id: "m-1",
      user_id: "u1",
      workspace_id: "ws-1",
    });

    expect(defaultStorage.getItem("multica_issue_draft:test-ws")).toBe("draft");
    expect(canAccessProject("ws-1")).toBe(true);
    expect(onToast).not.toHaveBeenCalled();
    expect(fetchQuerySpy).not.toHaveBeenCalled();
  });

  it("does not invalidate members for the departing workspace on member:removed echo", () => {
    vi.useFakeTimers();
    try {
      const ws = createMockWs();
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      renderHook(() => useRealtimeSync(ws, stores, onToast), {
        wrapper: createWrapper(qc),
      });

      const onAnyCall = vi.mocked(ws.onAny).mock.calls[0];
      expect(onAnyCall).toBeDefined();
      const emitAny = onAnyCall![0] as (msg: { type: string; payload: unknown }) => void;

      markWorkspaceLeavePending("ws-1");
      emitAny({
        type: "member:removed",
        payload: { member_id: "m-1", user_id: "u1", workspace_id: "ws-1" },
      });
      vi.advanceTimersByTime(200);

      expect(invalidateSpy).not.toHaveBeenCalledWith({
        queryKey: workspaceKeys.members("ws-1"),
      });

      // Once unmarked (e.g. leave failed or rejoined), normal member invalidation resumes.
      unmarkWorkspaceLeavePending("ws-1");
      emitAny({
        type: "member:removed",
        payload: { member_id: "m-2", user_id: "u2", workspace_id: "ws-1" },
      });
      vi.advanceTimersByTime(200);

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: workspaceKeys.members("ws-1"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the pending-leave mark on member:added rejoin so a later external removal is handled", () => {
    const ws = createMockWs();
    // Hold fetchQuery pending so jsdom does not invoke window.location.assign
    // while still proving relocateAfterWorkspaceLoss was invoked.
    const fetchQuerySpy = vi
      .spyOn(qc, "fetchQuery")
      .mockReturnValue(new Promise(() => {}));
    renderHook(() => useRealtimeSync(ws, stores, onToast), {
      wrapper: createWrapper(qc),
    });
    qc.setQueryData(workspaceKeys.list(), [{ id: "ws-1", slug: "test-ws" }]);
    defaultStorage.setItem("multica_issue_draft:test-ws", "draft");

    // Simulate a recently succeeded self-initiated leave still within grace.
    finishWorkspaceLeavePending("ws-1");
    expect(isWorkspaceLeavePending("ws-1")).toBe(true);

    // User rejoins the same workspace via invite/share link (`workspace_id` on `member`).
    dispatchEvent(ws, "member:added", {
      workspace_name: "Test WS",
      member: { id: "m-2", user_id: "u1", workspace_id: "ws-1" },
    });
    expect(isWorkspaceLeavePending("ws-1")).toBe(false);
    onToast.mockClear();

    // Later an admin removes the user from the rejoined active workspace.
    dispatchEvent(ws, "member:removed", {
      member_id: "m-2",
      user_id: "u1",
      workspace_id: "ws-1",
    });

    expect(defaultStorage.getItem("multica_issue_draft:test-ws")).toBeNull();
    expect(canAccessProject("ws-1")).toBe(false);
    expect(onToast).toHaveBeenCalledWith(
      "You were removed from this workspace",
      "info",
    );
    expect(fetchQuerySpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: workspaceKeys.list(), staleTime: 0 }),
    );
  });

  it("cleans up a non-active workspace without toasting or relocating away from the active workspace", () => {
    const ws = createMockWs();
    const fetchQuerySpy = vi.spyOn(qc, "fetchQuery").mockResolvedValue([]);
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    renderHook(() => useRealtimeSync(ws, stores, onToast), {
      wrapper: createWrapper(qc),
    });
    qc.setQueryData(workspaceKeys.list(), [
      { id: "ws-1", slug: "test-ws" },
      { id: "ws-2", slug: "other-ws" },
    ]);
    defaultStorage.setItem("multica_issue_draft:test-ws", "active-draft");
    defaultStorage.setItem("multica_issue_draft:other-ws", "other-draft");

    dispatchEvent(ws, "member:removed", {
      member_id: "m-2",
      user_id: "u1",
      workspace_id: "ws-2",
    });

    expect(defaultStorage.getItem("multica_issue_draft:other-ws")).toBeNull();
    expect(defaultStorage.getItem("multica_issue_draft:test-ws")).toBe(
      "active-draft",
    );
    expect(canAccessProject("ws-2")).toBe(false);
    expect(canAccessProject("ws-1")).toBe(true);
    expect(onToast).not.toHaveBeenCalled();
    expect(fetchQuerySpy).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: workspaceKeys.list(),
    });
  });

  it("falls back to the active workspace when workspace_id is omitted on older payloads", () => {
    const ws = createMockWs();
    const fetchQuerySpy = vi
      .spyOn(qc, "fetchQuery")
      .mockReturnValue(new Promise(() => {}));
    renderHook(() => useRealtimeSync(ws, stores, onToast), {
      wrapper: createWrapper(qc),
    });
    defaultStorage.setItem("multica_issue_draft:test-ws", "draft");

    dispatchEvent(ws, "member:removed", {
      member_id: "m-1",
      user_id: "u1",
    });

    expect(defaultStorage.getItem("multica_issue_draft:test-ws")).toBeNull();
    expect(canAccessProject("ws-1")).toBe(false);
    expect(onToast).toHaveBeenCalledWith(
      "You were removed from this workspace",
      "info",
    );
    expect(fetchQuerySpy).toHaveBeenCalledTimes(1);
  });
});

it("refreshes iteration settings dependencies when another client changes availability", () => {
  const qc = new QueryClient();
  const ws = createMockWs();
  renderHook(() => useRealtimeSync(ws, createStores()), { wrapper: createWrapper(qc) });
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  const handler = vi.mocked(ws.on).mock.calls.find(([event]) => event === "iteration:updated");
  expect(handler).toBeDefined();
  (handler![1] as (payload: unknown) => void)({ workspace_id: "ws-1" });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["triage", "ws-1", "settings"] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["projects", "ws-1", "planning-timezone"] });
  qc.clear();
});
