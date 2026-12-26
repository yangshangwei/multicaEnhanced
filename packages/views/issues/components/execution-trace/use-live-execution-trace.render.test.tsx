import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentTask, Issue } from "@multica/core/types";
import { issueKeys } from "@multica/core/issues/queries";
import { useLiveExecutionTrace } from "./use-live-execution-trace";

vi.mock("@multica/core/api", () => ({
  api: {
    listTasksByIssue: vi.fn().mockResolvedValue([]),
    listTaskMessages: vi.fn().mockResolvedValue([]),
    listTaskCheckpoints: vi.fn().mockResolvedValue([]),
    listAgents: vi.fn().mockResolvedValue([]),
    listRuntimes: vi.fn().mockResolvedValue([]),
    listSquads: vi.fn().mockResolvedValue([]),
    listSquadMembers: vi.fn().mockResolvedValue([]),
  },
}));

describe("useLiveExecutionTrace render frequency", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("measures host re-renders during a 5-second running window", async () => {
    const wsId = "ws-1";
    const issue: Pick<Issue, "id" | "assignee_type" | "assignee_id"> = {
      id: "issue-1",
      assignee_type: "agent",
      assignee_id: "agent-1",
    };
    const runningTask = {
      id: "task-1",
      agent_id: "agent-1",
      runtime_id: "rt-1",
      issue_id: "issue-1",
      status: "running",
      priority: 0,
      started_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    } as AgentTask;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    queryClient.setQueryData(issueKeys.tasks(issue.id, wsId), [runningTask]);

    let renderCount = 0;
    function Host() {
      renderCount += 1;
      const trace = useLiveExecutionTrace({ issue, workspaceId: wsId });
      return <div data-has-active={String(trace.hasActiveTask)} />;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Host />
      </QueryClientProvider>,
    );

    // Flush initial React Query fetches & effect microtasks before measuring steady-state ticks.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    const baselineRenders = renderCount;

    // Advance 30 seconds (1s per tick, matching real browser interval cadence).
    for (let s = 0; s < 30; s += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
    }

    const timerDrivenRenders = renderCount - baselineRenders;
    console.log(
      `[BENCH useLiveExecutionTrace 30s idle running] timerDrivenRenders=${timerDrivenRenders}`,
    );

    expect(timerDrivenRenders).toBe(0);
  });

  it("flips stall state once when the 120s silence threshold elapses", async () => {
    const wsId = "ws-1";
    const issue: Pick<Issue, "id" | "assignee_type" | "assignee_id"> = {
      id: "issue-stall",
      assignee_type: "agent",
      assignee_id: "agent-1",
    };
    const runningTask = {
      id: "task-stall-1",
      agent_id: "agent-1",
      runtime_id: "rt-1",
      issue_id: "issue-stall",
      status: "running",
      priority: 0,
      started_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    } as AgentTask;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    queryClient.setQueryData(issueKeys.tasks(issue.id, wsId), [runningTask]);

    let latestStalled = false;
    let latestLastActivityMs: number | undefined;
    let renderCount = 0;
    function Host() {
      renderCount += 1;
      const trace = useLiveExecutionTrace({ issue, workspaceId: wsId });
      latestStalled = trace.stall?.isStalled === true;
      latestLastActivityMs = trace.stall?.lastActivityMs;
      return <div data-stalled={String(latestStalled)} />;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Host />
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(latestStalled).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(119_000);
    });
    expect(latestStalled).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(latestStalled).toBe(true);
    expect(latestLastActivityMs).toBe(Date.parse(runningTask.started_at!));

    // After flipping to stalled, the parent hook must remain at 0 timer re-renders
    // while leaf components tick the silence duration from lastActivityMs.
    const rendersAtStall = renderCount;
    await act(async () => {
      vi.advanceTimersByTime(180_000);
    });
    expect(renderCount - rendersAtStall).toBe(0);
  });
});
