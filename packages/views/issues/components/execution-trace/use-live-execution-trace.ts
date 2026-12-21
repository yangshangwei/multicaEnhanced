"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { taskCheckpointsOptions } from "@multica/core/agents/queries";
import {
  chatKeys,
  isTaskMessageTaskId,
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
  nowMs: number;
  loadingFocusMessages: boolean;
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

  // Tick every second only while at least one task is actively running.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled || !hasActiveTask) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled, hasActiveTask]);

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
      nowMs,
    });
  }, [resolvedSquad, squadMembers, tasks, agents, comments, nowMs]);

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
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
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
  useEffect(() => {
    if (!canFetchMessages) {
      setLoadingFocusMessages(false);
      return;
    }
    let cancelled = false;
    const existing = queryClient.getQueryData<TaskMessagePayload[]>(
      chatKeys.taskMessages(focusTaskId, workspaceId),
    );
    if (!existing || existing.length === 0) {
      setLoadingFocusMessages(true);
    }
    api
      .listTaskMessages(focusTaskId, { workspaceId })
      .then((msgs) => {
        if (cancelled) return;
        queryClient.setQueryData<TaskMessagePayload[]>(
          chatKeys.taskMessages(focusTaskId, workspaceId),
          msgs,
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
    () => buildTimeline(rawFocusMessages ?? []),
    [rawFocusMessages],
  );

  const singleRunTrace = useMemo<SingleRunTraceModel | null>(() => {
    if (!focusTask) return null;
    return buildSemanticStages(focusItems, focusTask, nowMs);
  }, [focusItems, focusTask, nowMs]);

  const stall = useMemo<ExecutionStallState | null>(
    () => detectExecutionStall(focusTask, focusItems, nowMs),
    [focusTask, focusItems, nowMs],
  );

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
    nowMs,
    loadingFocusMessages,
  };
}
