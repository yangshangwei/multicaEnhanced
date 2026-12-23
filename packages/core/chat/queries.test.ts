import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

const listChatSessions = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../api", () => ({ api: { listChatSessions } }));

import type { TaskMessagePayload } from "../types/events";
import type { ChatSession } from "../types/chat";
import {
  applyTaskStreamDeltasBySeq,
  chatSessionsOptions,
  countUnreadChatSessions,
  isChatSessionSnoozed,
  isTaskMessageTaskId,
  isTaskMessageTimelineHeld,
  chatKeys,
  mergeTaskMessagesBySeq,
  sortChatSessions,
  taskMessagesOptions,
  unionTaskMessagesBySeq,
} from "./queries";

const msg = (seq: number): TaskMessagePayload => ({
  task_id: "task-1",
  issue_id: "issue-1",
  seq,
  type: "text",
  content: `m${seq}`,
});

describe("taskMessagesOptions", () => {
  it("recognizes a workspace-scoped held transcript without creating an unscoped cache", () => {
    const client = new QueryClient();
    client.setQueryData(chatKeys.taskMessages("task-1", "workspace-1"), [msg(1)]);
    expect(isTaskMessageTimelineHeld(client, "task-1")).toBe(true);
    expect(isTaskMessageTimelineHeld(client, "task-2")).toBe(false);
    expect(client.getQueryData(chatKeys.taskMessages("task-1"))).toBeUndefined();
    client.clear();
  });
  it("fetches task messages for persisted UUID task ids", () => {
    const taskId = "4a2e8d1c-7f9b-4e2a-9c1d-123456789abc";

    expect(isTaskMessageTaskId(taskId)).toBe(true);
    expect(taskMessagesOptions(taskId).enabled).toBe(true);
  });

  it("does not fetch task messages for optimistic task ids", () => {
    const taskId = "optimistic-optimistic-1778739487737";

    expect(isTaskMessageTaskId(taskId)).toBe(false);
    expect(taskMessagesOptions(taskId).enabled).toBe(false);
  });
});

describe("unionTaskMessagesBySeq", () => {
  it("keeps seqs the authoritative list never mentioned", () => {
    // A REST response snapshotted before seq 3 was persisted must not erase it.
    const united = unionTaskMessagesBySeq([msg(1), msg(3)], [msg(1), msg(2)]);

    expect(united.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it("lets the authoritative row win on conflict", () => {
    const live = { ...msg(1), content: "live" };
    const persisted = { ...msg(1), content: "persisted" };

    const united = unionTaskMessagesBySeq([live], [persisted]);

    expect(united).toEqual([persisted]);
  });

  it("preserves the base reference when nothing differs", () => {
    // Identity is what keeps a duplicate event from re-rendering every
    // subscriber — AssistantMessage memoizes its timeline on this array.
    const base = [msg(1), msg(2)];

    expect(unionTaskMessagesBySeq(base, [base[0]!, base[1]!])).toBe(base);
    expect(unionTaskMessagesBySeq(base, [])).toBe(base);
  });

  it("sorts by seq regardless of arrival order", () => {
    expect(unionTaskMessagesBySeq([msg(5)], [msg(3), msg(9)]).map((m) => m.seq))
      .toEqual([3, 5, 9]);
  });

  it("handles an empty or absent base", () => {
    expect(unionTaskMessagesBySeq(undefined, [msg(2), msg(1)]).map((m) => m.seq))
      .toEqual([1, 2]);
    expect(unionTaskMessagesBySeq([], [msg(1)]).map((m) => m.seq)).toEqual([1]);
  });
});

describe("mergeTaskMessagesBySeq", () => {
  it("backfills missing seqs and keeps the list seq-ordered", () => {
    const existing = [msg(1), msg(3)];
    const merged = mergeTaskMessagesBySeq(existing, [msg(2), msg(4)]);

    expect(merged.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
  });

  it("drops duplicate seqs and lets the existing entry win", () => {
    const existing = [{ ...msg(1), content: "ws" }];
    const merged = mergeTaskMessagesBySeq(existing, [
      { ...msg(1), content: "refetch" },
      msg(2),
    ]);

    expect(merged.map((m) => m.seq)).toEqual([1, 2]);
    expect(merged.find((m) => m.seq === 1)?.content).toBe("ws");
  });

  it("preserves the array reference when nothing new arrives", () => {
    const existing = [msg(1), msg(2)];

    // Empty incoming and fully-duplicate incoming must both no-op so React
    // Query observers don't re-render on replayed events.
    expect(mergeTaskMessagesBySeq(existing, [])).toBe(existing);
    expect(mergeTaskMessagesBySeq(existing, [msg(1), msg(2)])).toBe(existing);
  });

  it("replaces ephemeral streaming drafts in place when the authoritative seq arrives", () => {
    const draft = applyTaskStreamDeltasBySeq([], [
      { task_id: "task-1", issue_id: "issue-1", seq: 1, type: "text", content: "Hel" },
      { task_id: "task-1", issue_id: "issue-1", seq: 1, type: "text", content: "lo" },
    ]);
    expect(draft).toHaveLength(1);
    expect(draft[0]?.content).toBe("Hello");
    expect(draft[0]?._streaming).toBe(true);

    const authoritative: TaskMessagePayload = {
      task_id: "task-1",
      issue_id: "issue-1",
      seq: 1,
      type: "text",
      content: "Hello world",
      created_at: "2026-01-01T00:00:00Z",
    };
    const replaced = mergeTaskMessagesBySeq(draft, [authoritative]);
    expect(replaced).toEqual([authoritative]);
    expect(replaced[0]?._streaming).toBeUndefined();

    // Late out-of-order delta for the same seq must be ignored once persisted.
    const afterLateDelta = applyTaskStreamDeltasBySeq(replaced, [
      { task_id: "task-1", issue_id: "issue-1", seq: 1, type: "text", content: " stale" },
    ]);
    expect(afterLateDelta).toBe(replaced);
  });

  it("replaces ephemeral retry status in place and clears it once output resumes", () => {
    const first = applyTaskStreamDeltasBySeq([], [
      { task_id: "task-1", issue_id: "", seq: 0, type: "status", content: "HTTP 429 (1/10)" },
    ]);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ seq: 0, type: "status", content: "HTTP 429 (1/10)", _streaming: true });

    const second = applyTaskStreamDeltasBySeq(first, [
      { task_id: "task-1", issue_id: "", seq: 0, type: "status", content: "HTTP 429 (2/10)" },
    ]);
    expect(second).toHaveLength(1);
    expect(second[0]?.content).toBe("HTTP 429 (2/10)");

    const resumed = applyTaskStreamDeltasBySeq(second, [
      { task_id: "task-1", issue_id: "", seq: 1, type: "text", content: "PONG" },
    ]);
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toMatchObject({ seq: 1, type: "text", content: "PONG", _streaming: true });
  });
});

describe("sortChatSessions", () => {
  const session = (over: Partial<ChatSession>): ChatSession => ({
    id: "s",
    workspace_id: "w",
    agent_id: "a",
    creator_id: "c",
    title: "t",
    status: "active",
    has_unread: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
  });

  it("puts pinned sessions before unpinned ones regardless of activity", () => {
    const pinnedOld = session({ id: "pinned-old", pinned: true, updated_at: "2026-01-01T00:00:00Z" });
    const unpinnedNew = session({ id: "unpinned-new", pinned: false, updated_at: "2026-06-01T00:00:00Z" });

    const sorted = sortChatSessions([unpinnedNew, pinnedOld]);
    expect(sorted.map((s) => s.id)).toEqual(["pinned-old", "unpinned-new"]);
  });

  it("orders within each group by most-recent activity (last message wins over updated_at)", () => {
    const a = session({
      id: "a",
      updated_at: "2026-01-01T00:00:00Z",
      last_message: { content: "x", role: "assistant", created_at: "2026-06-02T00:00:00Z" },
    });
    const b = session({ id: "b", updated_at: "2026-06-01T00:00:00Z" });

    const sorted = sortChatSessions([b, a]);
    expect(sorted.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("does not mutate the input array", () => {
    const input = [session({ id: "1" }), session({ id: "2", pinned: true })];
    const snapshot = input.map((s) => s.id);
    sortChatSessions(input);
    expect(input.map((s) => s.id)).toEqual(snapshot);
  });
});

describe("countUnreadChatSessions", () => {
  const session = (over: Partial<ChatSession>): ChatSession => ({
    id: "s",
    workspace_id: "w",
    agent_id: "a",
    creator_id: "c",
    title: "t",
    status: "active",
    has_unread: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
  });

  it("counts only active sessions that have unread", () => {
    const sessions = [
      session({ id: "active-unread", status: "active", has_unread: true }),
      session({ id: "active-read", status: "active", has_unread: false }),
    ];

    expect(countUnreadChatSessions(sessions)).toBe(1);
  });

  it("excludes archived sessions even when they carry unread", () => {
    // The stuck-badge bug: an archived session keeps has_unread, but it is
    // hidden from the default list and read-only, so the badge must ignore it
    // (MUL-4372).
    const sessions = [
      session({ id: "archived-unread", status: "archived", has_unread: true }),
      session({ id: "active-unread", status: "active", has_unread: true }),
    ];

    expect(countUnreadChatSessions(sessions)).toBe(1);
  });

  it("returns 0 when the only unread sessions are archived", () => {
    const sessions = [
      session({ id: "archived-1", status: "archived", has_unread: true }),
      session({ id: "archived-2", status: "archived", has_unread: true }),
    ];

    expect(countUnreadChatSessions(sessions)).toBe(0);
  });

  it("ignores snoozed sessions and ranks reminded sessions by reminded_at", () => {
    const snoozed = session({
      id: "snoozed-1",
      has_unread: true,
      snoozed_until: "2026-12-13T09:00:00Z",
    });
    const reminded = session({
      id: "reminded-1",
      has_unread: true,
      reminded_at: "2026-12-12T10:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    });
    const older = session({
      id: "older-1",
      has_unread: false,
      updated_at: "2026-12-11T00:00:00Z",
    });
    expect(isChatSessionSnoozed(snoozed)).toBe(true);
    expect(isChatSessionSnoozed(reminded)).toBe(false);
    expect(countUnreadChatSessions([snoozed, reminded])).toBe(1);
    expect(sortChatSessions([older, reminded]).map((s) => s.id)).toEqual(["reminded-1", "older-1"]);
  });
});

describe("chatSessionsOptions", () => {
  it("passes the explicit workspaceId and signal to api.listChatSessions", async () => {
    listChatSessions.mockClear();
    const client = new QueryClient();
    await client.fetchQuery(chatSessionsOptions("ws-explicit"));
    expect(listChatSessions).toHaveBeenCalledWith(
      { status: "all" },
      expect.objectContaining({ workspaceId: "ws-explicit", signal: expect.any(AbortSignal) }),
    );
    client.clear();
  });
});
