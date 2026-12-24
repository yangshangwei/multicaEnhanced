"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { taskCheckpointsOptions } from "@multica/core/agents/queries";
import {
  chatKeys,
  contiguousTaskMessageSinceSeq,
  isTaskMessageTaskId,
  mergeTaskMessagesBySeq,
  taskMessagesOptions,
} from "@multica/core/chat/queries";
import { issueKeys } from "@multica/core/issues/queries";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import {
  agentListOptions,
  squadListOptions,
  squadMembersOptions,
} from "@multica/core/workspace/queries";
import type {
  Agent,
  AgentRuntime,
  AgentTask,
  Issue,
  SquadMember,
  TaskCheckpoint,
  TimelineEntry,
} from "@multica/core/types";
import type { TaskMessagePayload } from "@multica/core/types/events";
import { buildTimeline, type TimelineItem } from "../../../common/task-transcript/build-timeline";
import {
  DEFAULT_STALL_THRESHOLD_MS,
  buildSemanticStages,
  buildSquadRelayModel,
  detectExecutionStall,
  isActiveTaskStatus,
  resolveIssueSquad,
  type ExecutionStallState,
  type SingleRunTraceModel,
  type SquadRelayModel,
} from "./build-execution-trace";

export interface UseLiveExecutionTraceOptions {
  issue: Pick<Issue, "id" | "assignee_type" | "assignee_id">;
  workspaceId: string;
  enabled?: boolean;
  /** Optional explicit task id selected by the user (e.g. clicking a past squad turn). */
  selectedTaskId?: string | null;
  /** Issue timeline entries already loaded by IssueDetail, used for squad handoff insights. */
  comments?: readonly TimelineEntry[];
}

export interface LiveExecutionTraceState {
  tasks: AgentTask[];
  activeTasks: AgentTask[];
  hasTasks: boolean;
  hasActiveTask: boolean;
  /** Task currently displayed in micro-step detail (explicitly selected, else active, else latest). */
  focusTask: AgentTask | null;
  focusAgent: Agent | null;
  focusRuntime: AgentRuntime | null;
  focusItems: TimelineItem[];
  /** Ordered stage/step checkpoints captured for the focused task (Phase 2). */
  focusCheckpoints?: TaskCheckpoint[];
  singleRunTrace: SingleRunTraceModel | null;
  squadRelay: SquadRelayModel | null;
  stall: ExecutionStallState | null;
  agents: Agent[];
  runtimes: AgentRuntime[];
  /**
   * Snapshot timestamp taken on data change (NOT ticked every second).
   * Live elapsed clocks render through the leaf `<LiveElapsedTimer />` component
   * so parent views like IssueDetail incur 0 timer-driven re-renders.
   */
  nowMs: number;
  loadingFocusMessages: boolean;
}

function getLastActivityTimestampMs(
  task: AgentTask | null,
  items: readonly TimelineItem[],
): number | undefined {
  if (!task || task.status !== "running") return undefined;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const iso = items[i]?.created_at;
    if (iso) {
      const ms = Date.parse(iso);
      if (Number.isFinite(ms)) return ms;
    }
  }
  const fallbackIso = task.started_at ?? task.dispatched_at ?? task.created_at;
  if (!fallbackIso) return undefined;
  const ms = Date.parse(fallbackIso);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * One-shot timer for execution stall detection. Instead of ticking every second,
 * arms a single `setTimeout` for the exact remaining silence window until
 * `DEFAULT_STALL_THRESHOLD_MS` elapses, flipping state at most once per stall.
 */
function useExecutionStall(
  task: AgentTask | null,
  items: readonly TimelineItem[],
  enabled: boolean,
  thresholdMs = DEFAULT_STALL_THRESHOLD_MS,
): ExecutionStallState | null {
  const lastActivityMs = useMemo(
    () => getLastActivityTimestampMs(task, items),
    [task, items],
  );
  const [stallTriggerMs, setStallTriggerMs] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled || !task || task.status !== "running" || lastActivityMs === undefined) {
      setStallTriggerMs(null);
      return;
    }
    const now = Date.now();
    const elapsed = now - lastActivityMs;
    if (elapsed >= thresholdMs) {
      setStallTriggerMs(now);
      return;
    }
    setStallTriggerMs(null);
    const remaining = Math.max(0, thresholdMs - elapsed);
    const timer = setTimeout(() => {
      // Guard against 1ms OS timer jitter firing just shy of thresholdMs,
      // which would otherwise leave detectExecutionStall returning null forever.
      setStallTriggerMs(Math.max(Date.now(), lastActivityMs + thresholdMs));
    }, remaining);
    return () => clearTimeout(timer);
  }, [enabled, task, lastActivityMs, thresholdMs]);

  return useMemo(() => {
    if (!enabled || !task || task.status !== "running") return null;
    const referenceNow = stallTriggerMs ?? Date.now();
    return detectExecutionStall(task, items, referenceNow, thresholdMs);
  }, [enabled, task, items, stallTriggerMs, thresholdMs]);
}

/**
 * Aggregates live execution progress for both single-agent and AI-squad issues.
 * Shares `issueKeys.tasks` with ExecutionLogSection / IssueAgentHeaderChip and
 * observes `chatKeys.taskMessages` (written live by the global WS handler) for
 * the focused task with a one-shot seq-merged backfill per task transition.
 */
export function useLiveExecutionTrace({
  issue,
  workspaceId,
  enabled = true,
  selectedTaskId = null,
  comments = [],
}: UseLiveExecutionTraceOptions): LiveExecutionTraceState {
  const queryClient = useQueryClient();

  const { data: tasks = [] } = useQuery({
    queryKey: issueKeys.tasks(issue.id, workspaceId),
    queryFn: () => api.listTasksByIssue(issue.id, { workspaceId }),
    enabled: enabled && !!workspaceId && !!issue.id,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const activeTasks = useMemo(
    () => tasks.filter((t) => isActiveTaskStatus(t.status)),
    [tasks],
  );
  const hasActiveTask = activeTasks.length > 0;

  const { data: agents = [] } = useQuery({
    ...agentListOptions(workspaceId),
    enabled: enabled && !!workspaceId && tasks.length > 0,
  });

  const { data: runtimes = [] } = useQuery({
    ...runtimeListOptions(workspaceId),
    enabled: enabled && !!workspaceId && tasks.length > 0,
  });

  const { data: squads = [] } = useQuery({
    ...squadListOptions(workspaceId),
    enabled:
      enabled &&
      !!workspaceId &&
      (issue.assignee_type === "squad" || tasks.length >= 2),
  });

  const resolvedSquad = useMemo(
    () => resolveIssueSquad(issue, tasks, squads),
    [issue, tasks, squads],
  );

  const { data: squadMembers = [] } = useQuery({
    ...squadMembersOptions(workspaceId, resolvedSquad?.id ?? ""),
    enabled: enabled && !!workspaceId && !!resolvedSquad?.id,
  });

  const squadRelay = useMemo<SquadRelayModel | null>(() => {
    if (!resolvedSquad) return null;
    return buildSquadRelayModel({
      squad: resolvedSquad,
      members: squadMembers as SquadMember[],
      tasks,
      agents,
      comments,
      nowMs: Date.now(),
    });
  }, [resolvedSquad, squadMembers, tasks, agents, comments]);

  // Resolve the single task whose micro-steps we subscribe to.
  const focusTask = useMemo<AgentTask | null>(() => {
    if (tasks.length === 0) return null;
    if (selectedTaskId) {
      const explicit = tasks.find((t) => t.id === selectedTaskId);
      if (explicit) return explicit;
    }
    if (squadRelay?.activeTurn) return squadRelay.activeTurn.task;
    if (activeTasks.length > 0) return activeTasks[0]!;
    if (squadRelay && squadRelay.turns.length > 0) {
      return squadRelay.turns[squadRelay.turns.length - 1]!.task;
    }
    // Fall back to the newest task by created_at.
    return [...tasks].sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
    )[0]!;
  }, [tasks, selectedTaskId, squadRelay, activeTasks]);

  const focusTaskId = focusTask?.id ?? "";
  const focusTaskStatus = focusTask?.status ?? "";
  const canFetchMessages =
    enabled && !!focusTaskId && isTaskMessageTaskId(focusTaskId);

  // Read-only observer on the shared task-messages cache written by WS `task:message`.
  const { data: rawFocusMessages } = useQuery({
    ...taskMessagesOptions(focusTaskId, workspaceId),
    enabled: false,
  });

  const { data: focusCheckpoints = [] } = useQuery({
    ...taskCheckpointsOptions(workspaceId, focusTaskId),
    enabled: canFetchMessages && !!workspaceId,
    retry: false,
  });

  const [loadingFocusMessages, setLoadingFocusMessages] = useState(false);

  // One-shot seq-merged backfill when the focused task changes or transitions status.
  // Uses `?since=<lastSeq>` when messages are already cached so reconnects/status flips
  // only fetch the delta instead of re-downloading megabytes of historical output.
  useEffect(() => {
    if (!canFetchMessages) {
      setLoadingFocusMessages(false);
      return;
    }
    let cancelled = false;
    const existing = queryClient.getQueryData<TaskMessagePayload[]>(
      chatKeys.taskMessages(focusTaskId, workspaceId),
    );
    const sinceSeq = contiguousTaskMessageSinceSeq(existing);
    if (!existing || existing.length === 0) {
      setLoadingFocusMessages(true);
    }
    api
      .listTaskMessages(focusTaskId, {
        workspaceId,
        since: sinceSeq,
        mode: "summary",
      })
      .then((msgs) => {
        if (cancelled) return;
        queryClient.setQueryData<TaskMessagePayload[]>(
          chatKeys.taskMessages(focusTaskId, workspaceId),
          (prev) => (prev && prev.length > 0 ? mergeTaskMessagesBySeq(prev, msgs) : msgs),
        );
      })
      .catch(() => {
        // Silently ignore transient read failures; the live banner stays responsive
        // and the full transcript dialog surfaces actionable errors on click.
      })
      .finally(() => {
        if (!cancelled) setLoadingFocusMessages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canFetchMessages, focusTaskId, focusTaskStatus, queryClient, workspaceId]);

  const focusItems = useMemo(
    () => buildTimeline(rawFocusMessages ?? [], { lazyRedactOutput: true }),
    [rawFocusMessages],
  );

  const singleRunTrace = useMemo<SingleRunTraceModel | null>(() => {
    if (!focusTask) return null;
    return buildSemanticStages(focusItems, focusTask, Date.now());
  }, [focusItems, focusTask]);

  const stall = useExecutionStall(focusTask, focusItems, enabled);

  const focusAgent = useMemo(
    () => (focusTask ? agents.find((a) => a.id === focusTask.agent_id) ?? null : null),
    [agents, focusTask],
  );

  const focusRuntime = useMemo(
    () =>
      focusTask
        ? runtimes.find((r) => r.id === focusTask.runtime_id) ?? null
        : null,
    [runtimes, focusTask],
  );

  return {
    tasks,
    activeTasks,
    hasTasks: tasks.length > 0,
    hasActiveTask,
    focusTask,
    focusAgent,
    focusRuntime,
    focusItems,
    focusCheckpoints,
    singleRunTrace,
    squadRelay,
    stall,
    agents,
    runtimes,
    nowMs: Date.now(),
    loadingFocusMessages,
  };
}
