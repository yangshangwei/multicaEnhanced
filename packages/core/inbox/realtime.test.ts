// @vitest-environment jsdom
import { createElement } from "react";
import { render, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { denyInboxWorkspace, useWorkspaceInboxRealtime } from "./realtime";

const subscribers = new Map<string, Set<(payload: unknown) => void>>();
const authListeners = new Set<() => void>();

vi.mock("../realtime/provider", () => ({
  useOptionalWS: () => ({
    subscribe: (event: string, fn: (payload: unknown) => void) => {
      let set = subscribers.get(event);
      if (!set) {
        set = new Set();
        subscribers.set(event, set);
      }
      set.add(fn);
      return () => {
        set?.delete(fn);
      };
    },
    subscribeScope: () => () => {},
    onAuthenticated: (fn: () => void) => {
      authListeners.add(fn);
      return () => {
        authListeners.delete(fn);
      };
    },
  }),
}));

function emit(event: string, payload?: unknown) {
  for (const fn of subscribers.get(event) ?? []) {
    fn(payload);
  }
}

function RealtimeHarness({ workspaceId }: { workspaceId: string }) {
  useWorkspaceInboxRealtime(workspaceId);
  return null;
}

it("clears every held workspace detail projection on membership denial without touching another workspace", async () => {
  const client = new QueryClient();
  const denied = "workspace-a", other = "workspace-b";
  const keys = [["inbox", denied, "list"], ["issues", denied, "detail", "issue"], ["issues", "timeline", "issue", denied], ["chat", "task-messages", "task", denied]];
  for (const key of keys) client.setQueryData(key, { private: true });
  client.setQueryData(["issues", other, "detail", "issue"], { private: "other" });
  denyInboxWorkspace(client, denied);
  for (const key of keys) {
    expect(client.getQueryData(key)).toBeUndefined();
    expect(client.getQueryState(key)?.error).toMatchObject({ status: 403 });
  }
  expect(client.getQueryData(["issues", other, "detail", "issue"])).toEqual({ private: "other" });
  client.clear();
});

describe("useWorkspaceInboxRealtime", () => {
  it("debounces gate invalidations and avoids churning actionable inbox on directory or intermediate review events", () => {
    vi.useFakeTimers();
    subscribers.clear();
    authListeners.clear();
    const client = new QueryClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    const view = render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RealtimeHarness, { workspaceId: "ws-1" }),
      ),
    );

    try {
      // Directory metadata and intermediate code-review snapshots must not refresh inbox-actionable.
      act(() => {
        emit("member:updated", { workspace_id: "ws-1" });
        emit("agent:status", { workspace_id: "ws-1" });
        emit("task:code_review_updated", {
          workspace_id: "ws-1",
          task_id: "task-1",
          issue_id: "issue-1",
          is_final: false,
        });
        vi.advanceTimersByTime(200);
      });

      const actionableCallsBefore = invalidateSpy.mock.calls.filter(([arg]) => {
        const key = (arg as { queryKey?: unknown[] } | undefined)?.queryKey;
        return Array.isArray(key) && key[0] === "inbox-actionable";
      });
      expect(actionableCallsBefore).toHaveLength(0);

      // Burst of branch adoption + approval events collapses into a single debounced inbox refresh.
      invalidateSpy.mockClear();
      act(() => {
        emit("task:branch_adopted", { workspace_id: "ws-1", task_id: "t-1" });
        emit("task:branch_adopted", { workspace_id: "ws-1", task_id: "t-2" });
        emit("approval:updated", { workspace_id: "ws-1", approval_id: "a-1" });
        vi.advanceTimersByTime(200);
      });

      const actionableCallsAfter = invalidateSpy.mock.calls.filter(([arg]) => {
        const key = (arg as { queryKey?: unknown[] } | undefined)?.queryKey;
        return Array.isArray(key) && key[0] === "inbox-actionable";
      });
      expect(actionableCallsAfter).toHaveLength(1);
    } finally {
      view.unmount();
      client.clear();
      vi.useRealTimers();
    }
  });

  it("Item 20: matches canonical ['workspaces', wsId, ...] keys and keeps directory caches intact on issue:updated", () => {
    vi.useFakeTimers();
    subscribers.clear();
    authListeners.clear();
    const client = new QueryClient();
    const wsId = "ws-canonical";
    const membersKey = ["workspaces", wsId, "members"] as const;
    const agentsKey = ["workspaces", wsId, "agents"] as const;
    const snapshotKey = ["workspaces", wsId, "agent-task-snapshot", "list"] as const;
    const summaryKey = ["workspaces", wsId, "issue-execution-summaries", "list"] as const;
    const agentTasksKey = ["workspaces", wsId, "agent-tasks", "agent-1"] as const;
    const issueKey = ["issues", wsId, "detail", "iss-1"] as const;

    client.setQueryData(membersKey, [{ id: "m-1" }]);
    client.setQueryData(agentsKey, [{ id: "a-1" }]);
    client.setQueryData(snapshotKey, []);
    client.setQueryData(summaryKey, []);
    client.setQueryData(agentTasksKey, []);
    client.setQueryData(issueKey, { id: "iss-1" });

    const view = render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RealtimeHarness, { workspaceId: wsId }),
      ),
    );

    try {
      // issue:updated must invalidate issues, NOT workspace members/agents directory caches.
      act(() => {
        emit("issue:updated", { status_changed: false });
        vi.advanceTimersByTime(200);
      });
      expect(client.getQueryState(issueKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(membersKey)?.isInvalidated).toBe(false);
      expect(client.getQueryState(agentsKey)?.isInvalidated).toBe(false);

      // member:updated / agent:status must invalidate canonical workspace directory keys.
      act(() => {
        emit("member:updated", { workspace_id: wsId });
        emit("agent:status", { workspace_id: wsId });
        vi.advanceTimersByTime(200);
      });
      expect(client.getQueryState(membersKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(agentsKey)?.isInvalidated).toBe(true);

      // task:running must invalidate canonical workspace task projection keys.
      act(() => {
        emit("task:running", { workspace_id: wsId, task_id: "t-1" });
        vi.advanceTimersByTime(200);
      });
      expect(client.getQueryState(snapshotKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(summaryKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(agentTasksKey)?.isInvalidated).toBe(true);
    } finally {
      view.unmount();
      client.clear();
      vi.useRealTimers();
    }
  });
});
