"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Ban,
  Bot,
  Check,
  Clock,
  Cloud,
  CornerDownRight,
  ExternalLink,
  FolderGit2,
  GitBranch,
  GitFork,
  Laptop,
  Loader2,
  MessageSquare,
  Network,
  Sparkles,
  Square,
  User,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogMaximize,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { api } from "@multica/core/api";
import {
  agentTaskSnapshotOptions,
  issueExecutionSummariesOptions,
  taskCheckpointsOptions,
} from "@multica/core/agents/queries";
import { useAdoptBranchMutation } from "@multica/core/agents";
import {
  childIssuesOptions,
  issueKeys,
  issueListOptions,
} from "@multica/core/issues/queries";
import { useWorkspacePaths } from "@multica/core/paths";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import {
  agentListOptions,
  memberListOptions,
} from "@multica/core/workspace/queries";
import type { AgentTask, Issue, TaskCheckpoint } from "@multica/core/types";
import { ActorAvatar } from "../../../common/actor-avatar";
import { TranscriptButton } from "../../../common/task-transcript";
import { AppLink } from "../../../navigation";
import { useT } from "../../../i18n";
import {
  formatTokens,
  formatUsd,
  summarizeTaskUsage,
} from "../../../runtimes/utils";
import { TaskKnowledgePanel } from "../task-knowledge-panel";
import { TerminateTaskConfirmDialog } from "../terminate-task-confirm-dialog";
import {
  buildExecutionTopology,
  buildTopologyStagePills,
  computeHighlightedTopology,
  type TopologyIssueMeta,
  type TopologyNodeSelection,
  type TopologyOriginNode,
  type TopologyRuntimeNode,
  type TopologyScope,
  type TopologyStagePill,
  type TopologyTaskNode,
} from "./build-execution-topology";
import { BranchComparePanel } from "./branch-compare-panel";
import {
  ForkRetryDrawer,
  isTaskAdoptable,
  type ForkCheckpointMeta,
} from "./fork-retry-drawer";

interface ExecutionTopologyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  defaultScope: TopologyScope;
  /** Optional initial view mode when opening the dialog (defaults to "graph"). */
  initialViewMode?: "graph" | "compare";
  /** Optional anchor issue when opened from issue detail or sub-issues header. */
  issue?: TopologyIssueMeta | null;
  /** Optional pre-loaded tasks for the anchor issue. */
  issueTasks?: readonly AgentTask[];
  /** Optional pre-loaded child issues of the anchor issue. */
  childIssues?: readonly Issue[];
}

interface ComputedCurve {
  id: string;
  d: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  midX: number;
  midY: number;
  kind: "left" | "right" | "fork";
  active: boolean;
  highlighted: boolean;
}

function formatTopologyDuration(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `00:${String(secs).padStart(2, "0")}`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins < 60) {
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  const hours = Math.floor(mins / 60);
  return `${hours}:${String(mins % 60).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function OriginIcon({ kind }: { kind: TopologyOriginNode["kind"] }) {
  switch (kind) {
    case "parent_issue":
      return <FolderGit2 className="size-3.5 text-info" />;
    case "autopilot":
      return <Sparkles className="size-3.5 text-skill-research" />;
    case "chat":
      return <MessageSquare className="size-3.5 text-info" />;
    case "member":
      return <User className="size-3.5 text-info" />;
    default:
      return <Workflow className="size-3.5 text-muted-foreground" />;
  }
}

function normalizeTaskError(error: string | null | undefined): string {
  return error ? error.replace(/\s+/g, " ").trim() : "";
}

type IssuesT = ReturnType<typeof useT<"issues">>["t"];

function topologyStagePillLabel(
  kind: TopologyStagePill["stageKind"],
  t: IssuesT,
): string {
  switch (kind) {
    case "plan":
      return t(($) => $.execution_trace.topology_stage_plan);
    case "explore":
      return t(($) => $.execution_trace.topology_stage_explore);
    case "implement":
      return t(($) => $.execution_trace.topology_stage_implement);
    case "verify":
      return t(($) => $.execution_trace.topology_stage_verify);
    case "deliver":
      return t(($) => $.execution_trace.topology_stage_deliver);
    default:
      return t(($) => $.execution_trace.topology_stage_step);
  }
}

function roleStatusLabel(status: string, t: IssuesT): string {
  switch (status) {
    case "done":
      return t(($) => $.execution_trace.role_done);
    case "active":
      return t(($) => $.execution_trace.role_active);
    case "returned":
      return t(($) => $.execution_trace.role_returned);
    case "failed":
      return t(($) => $.execution_trace.role_failed);
    case "skipped":
      return t(($) => $.execution_trace.role_skipped);
    case "upcoming":
      return t(($) => $.execution_trace.role_upcoming);
    default:
      return status;
  }
}

function TaskStatusBadge({
  node,
  t,
}: {
  node: TopologyTaskNode;
  t: IssuesT;
}) {
  if (node.isStalled) {
    return (
      <span
        title={t(($) => $.execution_trace.stall_badge, {
          duration: formatTopologyDuration(node.silentMs),
        })}
        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-micro font-medium text-warning-foreground"
      >
        <Clock className="size-3 shrink-0" aria-hidden="true" />
        <span>{t(($) => $.execution_trace.topology_status_stalled)}</span>
      </span>
    );
  }

  switch (node.status) {
    case "failed": {
      const errText = normalizeTaskError(node.task.error);
      return (
        <span
          title={errText || t(($) => $.execution_trace.micro_failed)}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-micro font-medium text-destructive-foreground"
        >
          <XCircle className="size-3 shrink-0" aria-hidden="true" />
          <span>{t(($) => $.execution_log.status_failed)}</span>
        </span>
      );
    }
    case "completed":
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success/30 bg-success/10 px-1.5 py-0.5 text-micro font-medium text-success">
          <Check className="size-3 shrink-0" aria-hidden="true" />
          <span>{t(($) => $.execution_log.status_completed)}</span>
        </span>
      );
    case "cancelled":
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
          <Ban className="size-3 shrink-0" aria-hidden="true" />
          <span>{t(($) => $.execution_log.status_cancelled)}</span>
        </span>
      );
    case "waiting_local_directory":
      return (
        <span
          title={t(($) => $.execution_log.status_waiting_local_directory)}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-micro font-medium text-warning-foreground"
        >
          <Clock className="size-3 shrink-0" aria-hidden="true" />
          <span>{t(($) => $.execution_trace.topology_status_waiting_dir)}</span>
        </span>
      );
    case "running":
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-micro font-medium text-info">
          <span className="size-1.5 rounded-full bg-info animate-pulse" aria-hidden="true" />
          <span>{t(($) => $.execution_log.status_running)}</span>
        </span>
      );
    case "dispatched":
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-micro font-medium text-info">
          <span className="size-1.5 rounded-full bg-info animate-pulse" aria-hidden="true" />
          <span>{t(($) => $.execution_log.status_dispatched)}</span>
        </span>
      );
    case "queued":
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/70 px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
          <span className="size-1.5 rounded-full bg-muted-foreground/60" aria-hidden="true" />
          <span>{t(($) => $.execution_log.status_queued)}</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
          {String(node.status)}
        </span>
      );
  }
}

function MiniStageBars({
  node,
  t,
}: {
  node: TopologyTaskNode;
  t: IssuesT;
}) {
  const summary = node.summary;
  if (summary?.mode === "squad" && summary.roles && summary.roles.length > 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5">
        {summary.roles.slice(0, 5).map((r) => (
          <span
            key={r.agent_id}
            title={`${r.role_label} · ${roleStatusLabel(r.status, t)}`}
            className={cn(
              "size-2 rounded-full",
              r.status === "done"
                ? "bg-success"
                : r.status === "active"
                  ? "bg-info animate-pulse"
                  : r.status === "returned"
                    ? "bg-warning"
                    : r.status === "failed"
                      ? "bg-destructive"
                      : "bg-muted-foreground/30",
            )}
          />
        ))}
      </span>
    );
  }
  const stageTotal = summary?.stage_total ?? 4;
  const barCount = Math.min(stageTotal, 4);
  const stageIndex =
    node.status === "completed" ? stageTotal : (summary?.stage_index ?? 0);
  const clampedStageIdx = Math.min(stageIndex, Math.max(0, barCount - 1));
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {Array.from({ length: barCount }, (_, idx) => (
        <span
          key={idx}
          className={cn(
            "h-1 w-2.5 rounded-full",
            node.status === "completed" || idx < stageIndex
              ? "bg-success"
              : node.status === "failed" && idx === clampedStageIdx
                ? "bg-destructive"
                : idx === stageIndex && node.isActive
                  ? node.isStalled
                    ? "bg-warning"
                    : "bg-info animate-pulse"
                  : "bg-muted-foreground/25",
          )}
        />
      ))}
    </span>
  );
}

/**
 * Scheme B: 3-column interactive live execution topology canvas
 * (Origins -> Execution Tasks -> Runtimes) with animated SVG bezier curves and
 * a bottom 4-tile focused inspector dock. Supports both issue-scoped (parent +
 * sub-issues) and workspace-wide control-room views.
 */
export function ExecutionTopologyDialog({
  open,
  onOpenChange,
  workspaceId,
  defaultScope,
  initialViewMode = "graph",
  issue = null,
  issueTasks: providedIssueTasks,
  childIssues: providedChildIssues,
}: ExecutionTopologyDialogProps) {
  const { t } = useT("issues");
  const paths = useWorkspacePaths();

  const [scope, setScope] = useState<TopologyScope>(defaultScope);
  const [viewMode, setViewMode] = useState<"graph" | "compare">(initialViewMode);
  const [showArchived, setShowArchived] = useState(true);
  useEffect(() => {
    if (open) {
      setScope(defaultScope);
      setViewMode(initialViewMode);
    }
  }, [open, defaultScope, initialViewMode]);

  // 1s live timer while dialog is open and any task is active.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selection, setSelection] = useState<TopologyNodeSelection | null>(null);
  const [transcriptTask, setTranscriptTask] = useState<AgentTask | null>(null);
  const [stopTask, setStopTask] = useState<AgentTask | null>(null);
  const [stopping, setStopping] = useState(false);
  const [forkSourceTask, setForkSourceTask] = useState<AgentTask | null>(null);
  const [forkCheckpoint, setForkCheckpoint] =
    useState<ForkCheckpointMeta | null>(null);
  const adoptMutation = useAdoptBranchMutation(workspaceId);

  const { data: snapshotTasks = [] } = useQuery({
    ...agentTaskSnapshotOptions(workspaceId),
    enabled: open && !!workspaceId,
  });

  const { data: summaries = [] } = useQuery({
    ...issueExecutionSummariesOptions(workspaceId),
    enabled: open && !!workspaceId,
  });

  const { data: fetchedIssueTasks = [] } = useQuery({
    queryKey: issueKeys.tasks(issue?.id ?? "", workspaceId),
    queryFn: () => api.listTasksByIssue(issue!.id, { workspaceId }),
    enabled:
      open &&
      !!workspaceId &&
      !!issue?.id &&
      providedIssueTasks === undefined,
    staleTime: 30_000,
  });

  const { data: fetchedChildIssues = [] } = useQuery({
    ...childIssuesOptions(workspaceId, issue?.id ?? ""),
    enabled:
      open &&
      !!workspaceId &&
      !!issue?.id &&
      providedChildIssues === undefined,
  });

  const { data: workspaceIssues = [] } = useQuery({
    ...issueListOptions(workspaceId),
    enabled: open && !!workspaceId && scope === "workspace",
    staleTime: 30_000,
  });

  const { data: agents = [] } = useQuery({
    ...agentListOptions(workspaceId),
    enabled: open && !!workspaceId,
  });

  const { data: runtimes = [] } = useQuery({
    ...runtimeListOptions(workspaceId),
    enabled: open && !!workspaceId,
  });

  const { data: members = [] } = useQuery({
    ...memberListOptions(workspaceId),
    enabled: open && !!workspaceId,
  });

  const effectiveIssueTasks = providedIssueTasks ?? fetchedIssueTasks;
  const effectiveChildIssues = providedChildIssues ?? fetchedChildIssues;

  const memberNameById = useCallback(
    (id: string) =>
      members.find((m) => m.user_id === id || m.id === id)?.name ?? "",
    [members],
  );

  const issuesById = useMemo(() => {
    const map = new Map<string, TopologyIssueMeta>();
    if (issue) map.set(issue.id, issue);
    for (const child of effectiveChildIssues) {
      map.set(child.id, {
        id: child.id,
        identifier: child.identifier,
        title: child.title,
      });
    }
    for (const item of workspaceIssues) {
      if (!map.has(item.id)) {
        map.set(item.id, {
          id: item.id,
          identifier: item.identifier,
          title: item.title,
        });
      }
    }
    return map;
  }, [issue, effectiveChildIssues, workspaceIssues]);

  const scopedTasks = useMemo(() => {
    if (scope === "workspace") {
      return snapshotTasks;
    }
    if (!issue) return snapshotTasks;
    const childIds = new Set(effectiveChildIssues.map((c) => c.id));
    const childSnapshotTasks = snapshotTasks.filter(
      (task) => !!task.issue_id && childIds.has(task.issue_id),
    );
    return [...effectiveIssueTasks, ...childSnapshotTasks];
  }, [scope, snapshotTasks, issue, effectiveChildIssues, effectiveIssueTasks]);

  const graph = useMemo(
    () =>
      buildExecutionTopology({
        scope,
        tasks: scopedTasks,
        summaries,
        agents,
        runtimes,
        issuesById,
        currentIssueId: issue?.id,
        parentIssue: issue,
        resolveMemberName: memberNameById,
        nowMs,
      }),
    [
      scope,
      scopedTasks,
      summaries,
      agents,
      runtimes,
      issuesById,
      issue,
      memberNameById,
      nowMs,
    ],
  );

  useEffect(() => {
    if (!open || graph.activeTaskCount === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [open, graph.activeTaskCount]);

  // Keep a valid default selection (first visible active/current task) when
  // opening, switching scope, or toggling archived branch visibility.
  const visibleTasks = useMemo(
    () =>
      showArchived
        ? graph.tasks
        : graph.tasks.filter((n) => n.branchAdoptionState !== "archived"),
    [graph.tasks, showArchived],
  );

  const effectiveSelection = useMemo<TopologyNodeSelection | null>(() => {
    if (selection) {
      if (
        (selection.kind === "task" && visibleTasks.some((n) => n.id === selection.id)) ||
        (selection.kind === "origin" && graph.origins.some((n) => n.id === selection.id)) ||
        (selection.kind === "runtime" && graph.runtimes.some((n) => n.id === selection.id))
      ) {
        return selection;
      }
    }
    if (visibleTasks.length > 0) {
      return { kind: "task", id: visibleTasks[0]!.id };
    }
    if (graph.tasks.length > 0) {
      return { kind: "task", id: graph.tasks[0]!.id };
    }
    return null;
  }, [selection, visibleTasks, graph]);

  const highlight = useMemo(
    () => computeHighlightedTopology(graph, effectiveSelection),
    [graph, effectiveSelection],
  );

  // Measure real card port positions inside the scrollable canvas for exact bezier curves.
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const nodeElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const [curves, setCurves] = useState<ComputedCurve[]>([]);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });

  const registerNodeRef = useCallback(
    (key: string) => (el: HTMLElement | null) => {
      if (el) nodeElsRef.current.set(key, el);
      else nodeElsRef.current.delete(key);
    },
    [],
  );

  // Fetch per-task stage/step checkpoints for visible topology tasks (shares cache with ExecutionTracePanel).
  const checkpointQueries = useQueries({
    queries: graph.tasks.map((node) => ({
      ...taskCheckpointsOptions(workspaceId, node.id),
      enabled: open && viewMode === "graph" && !!workspaceId && !!node.id,
      retry: false,
    })),
  });

  const checkpointsByTaskId = useMemo(() => {
    const map = new Map<string, TaskCheckpoint[]>();
    graph.tasks.forEach((node, idx) => {
      const data = checkpointQueries[idx]?.data;
      if (data && data.length > 0) {
        map.set(node.id, data);
      }
    });
    return map;
  }, [graph.tasks, checkpointQueries]);

  const forkOriginCheckpointIds = useMemo(() => {
    const set = new Set<string>();
    for (const node of graph.tasks) {
      if (node.task.forked_from_checkpoint_id) {
        set.add(node.task.forked_from_checkpoint_id);
      }
    }
    return set;
  }, [graph.tasks]);

  const totalCheckpointsLoaded = useMemo(() => {
    let total = 0;
    for (const list of checkpointsByTaskId.values()) {
      total += list.length;
    }
    return total;
  }, [checkpointsByTaskId]);

  const recomputeCurves = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cRect = canvas.getBoundingClientRect();
    if (cRect.width === 0 || cRect.height === 0) return;
    const scrollLeft = canvas.scrollLeft;
    const scrollTop = canvas.scrollTop;

    const nextCurves: ComputedCurve[] = [];
    for (const edge of graph.edges) {
      const fromEl = nodeElsRef.current.get(`${edge.fromKind}:${edge.fromId}`);
      const toEl = nodeElsRef.current.get(`${edge.toKind}:${edge.toId}`);
      if (!fromEl || !toEl) continue;

      const fRect = fromEl.getBoundingClientRect();
      const tRect = toEl.getBoundingClientRect();

      if (edge.kind === "fork") {
        // Loop smoothly on the left gutter of the task column between source & forked task.
        const x1 = fRect.left - cRect.left + scrollLeft;
        const y1 = fRect.top - cRect.top + scrollTop + fRect.height / 2;
        const x2 = tRect.left - cRect.left + scrollLeft;
        const y2 = tRect.top - cRect.top + scrollTop + tRect.height / 2;
        const arcX = Math.min(x1, x2) - 24;
        const d = `M ${x1} ${y1} C ${arcX} ${y1}, ${arcX} ${y2}, ${x2} ${y2}`;
        nextCurves.push({
          id: edge.id,
          d,
          x1,
          y1,
          x2,
          y2,
          midX: arcX,
          midY: (y1 + y2) / 2,
          kind: "fork",
          active: edge.active,
          highlighted: highlight.edgeIds.has(edge.id),
        });
        continue;
      }

      const x1 = fRect.right - cRect.left + scrollLeft;
      const y1 = fRect.top - cRect.top + scrollTop + fRect.height / 2;
      const x2 = tRect.left - cRect.left + scrollLeft;
      const y2 = tRect.top - cRect.top + scrollTop + tRect.height / 2;
      const midX = (x1 + x2) / 2;
      const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;

      nextCurves.push({
        id: edge.id,
        d,
        x1,
        y1,
        x2,
        y2,
        midX,
        midY: (y1 + y2) / 2,
        kind: edge.fromKind === "origin" ? "left" : "right",
        active: edge.active,
        highlighted: highlight.edgeIds.has(edge.id),
      });
    }

    setCanvasSize({
      width: Math.max(canvas.scrollWidth, cRect.width),
      height: Math.max(canvas.scrollHeight, cRect.height),
    });
    setCurves(nextCurves);
  }, [graph.edges, highlight.edgeIds]);

  useLayoutEffect(() => {
    if (!open || viewMode !== "graph") return;
    const raf = requestAnimationFrame(recomputeCurves);
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") {
      return () => cancelAnimationFrame(raf);
    }
    const observer = new ResizeObserver(() => recomputeCurves());
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [
    open,
    viewMode,
    showArchived,
    totalCheckpointsLoaded,
    recomputeCurves,
    graph,
  ]);

  const handleOpenTaskFork = useCallback((task: AgentTask) => {
    setForkCheckpoint(null);
    setForkSourceTask(task);
  }, []);

  const handleOpenCheckpointFork = useCallback(
    (task: AgentTask, cp: TaskCheckpoint) => {
      setSelection({ kind: "task", id: task.id });
      setForkSourceTask(task);
      setForkCheckpoint({
        id: cp.id,
        seq: cp.seq,
        label: cp.label || cp.stage_kind,
        gitSnapshotSha: cp.git_snapshot_sha,
        status: cp.status,
      });
    },
    [],
  );

  const selectedTaskNode: TopologyTaskNode | null = useMemo(() => {
    if (!effectiveSelection) return null;
    if (effectiveSelection.kind === "task") {
      return graph.tasks.find((n) => n.id === effectiveSelection.id) ?? null;
    }
    // When clicking an origin or runtime, show its first linked task in the dock for quick inspection.
    return graph.tasks.find((n) => highlight.taskIds.has(n.id)) ?? null;
  }, [effectiveSelection, graph.tasks, highlight.taskIds]);

  const selectedRuntimeNode: TopologyRuntimeNode | null = useMemo(() => {
    if (effectiveSelection?.kind === "runtime") {
      return graph.runtimes.find((r) => r.id === effectiveSelection.id) ?? null;
    }
    if (selectedTaskNode) {
      return graph.runtimes.find((r) => r.id === selectedTaskNode.runtimeId) ?? null;
    }
    return null;
  }, [effectiveSelection, graph.runtimes, selectedTaskNode]);

  const handleConfirmStop = useCallback(async () => {
    if (!stopTask || stopping) return;
    setStopping(true);
    try {
      await api.cancelTask(stopTask.issue_id, stopTask.id, { workspaceId });
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : t(($) => $.execution_log.cancel_failed),
      );
    } finally {
      setStopping(false);
      setStopTask(null);
    }
  }, [stopTask, stopping, t, workspaceId]);

  const headerTitle =
    scope === "issue" && issue
      ? `${issue.identifier} · ${issue.title}`
      : t(($) => $.execution_trace.topology_workspace_title);

  const selectedUsage = useMemo(
    () => (selectedTaskNode ? summarizeTaskUsage(selectedTaskNode.task.usage) : null),
    [selectedTaskNode],
  );

  const stageNames = [
    t(($) => $.execution_trace.stage_explore),
    t(($) => $.execution_trace.stage_implement),
    t(($) => $.execution_trace.stage_verify),
    t(($) => $.execution_trace.stage_deliver),
  ];

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          showCloseButton={false}
          showMaximizeButton={false}
          className="flex h-[86vh] w-[92vw] max-w-6xl flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl"
        >
          {/* Top bar */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background">
                <Network className="size-4" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="truncate text-body font-semibold text-foreground">
                  {headerTitle}
                </DialogTitle>
                <p className="mt-0.5 truncate text-micro text-muted-foreground">
                  {t(($) => $.execution_trace.topology_subtitle, {
                    origins: graph.origins.length,
                    tasks: graph.tasks.length,
                    runtimes: graph.runtimes.length,
                  })}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {issue && (
                <div
                  role="tablist"
                  aria-label={t(($) => $.execution_trace.topology_scope_aria)}
                  className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5 text-micro"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scope === "issue"}
                    onClick={() => {
                      setScope("issue");
                      setSelection(null);
                    }}
                    className={cn(
                      "rounded-md px-2.5 py-1 font-medium transition-colors",
                      scope === "issue"
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(($) => $.execution_trace.topology_scope_issue)}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scope === "workspace"}
                    onClick={() => {
                      setScope("workspace");
                      setViewMode("graph");
                      setSelection(null);
                    }}
                    className={cn(
                      "rounded-md px-2.5 py-1 font-medium transition-colors",
                      scope === "workspace"
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(($) => $.execution_trace.topology_scope_workspace)}
                  </button>
                </div>
              )}

              {scope === "issue" &&
                issue &&
                (graph.hasForkBranches || effectiveIssueTasks.length >= 2) && (
                  <div className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5 text-micro">
                    <button
                      type="button"
                      onClick={() => setViewMode("graph")}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium transition-colors",
                        viewMode === "graph"
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t(($) => $.execution_trace.topology_view_graph)}
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode("compare")}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium transition-colors",
                        viewMode === "compare"
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t(($) => $.execution_trace.topology_view_compare)}
                    </button>
                  </div>
                )}

              {viewMode === "graph" && graph.archivedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowArchived((prev) => !prev)}
                  className="inline-flex h-7 items-center rounded-md border border-border bg-background px-2 text-micro font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {showArchived
                    ? t(($) => $.execution_trace.topology_hide_archived, {
                        count: graph.archivedCount,
                      })
                    : t(($) => $.execution_trace.topology_show_archived, {
                        count: graph.archivedCount,
                      })}
                </button>
              )}

              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-micro font-medium",
                  graph.activeTaskCount > 0
                    ? "border-success/35 bg-success/10 text-success"
                    : "border-border bg-muted/50 text-muted-foreground",
                )}
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    graph.activeTaskCount > 0
                      ? "bg-success animate-pulse"
                      : "bg-muted-foreground/50",
                  )}
                />
                {graph.activeTaskCount > 0
                  ? t(($) => $.execution_trace.topology_running_count, {
                      count: graph.activeTaskCount,
                    })
                  : t(($) => $.execution_trace.topology_idle)}
              </span>

              <div className="flex items-center gap-1">
                <DialogMaximize />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="max-sm:size-11 pointer-coarse:size-11"
                  onClick={() => onOpenChange(false)}
                  aria-label={t(($) => $.execution_trace.topology_close)}
                  title={t(($) => $.execution_trace.topology_close)}
                >
                  <X className="size-4" />
                </Button>
              </div>
            </div>
          </div>

          {/* Center 3-column dot-grid topology canvas OR Branch Compare panel */}
          <div className="flex-1 min-h-0 overflow-hidden bg-muted/20 p-4">
            {viewMode === "compare" && scope === "issue" && issue ? (
              <div className="h-full overflow-auto rounded-xl border border-border bg-background">
                <BranchComparePanel
                  workspaceId={workspaceId}
                  issueId={issue.id}
                  tasks={effectiveIssueTasks}
                  agents={agents}
                  nowMs={nowMs}
                  onForkTask={handleOpenTaskFork}
                  onOpenTranscript={(task) => setTranscriptTask(task)}
                />
              </div>
            ) : graph.tasks.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/70 p-8 text-center">
                <Network className="size-7 text-faint-foreground" />
                <p className="text-body font-medium text-foreground">
                  {t(($) => $.execution_trace.topology_empty_title)}
                </p>
                <p className="max-w-md text-caption text-muted-foreground">
                  {t(($) => $.execution_trace.topology_empty_desc)}
                </p>
              </div>
            ) : (
              <div
                ref={canvasRef}
                onScroll={recomputeCurves}
                className="relative h-full overflow-auto rounded-xl border border-border bg-background [background-image:radial-gradient(color-mix(in_oklab,var(--color-border)_85%,transparent)_1px,transparent_1px)] [background-size:18px_18px]"
              >
                {/* Dynamic SVG Bezier edge layer */}
                {canvasSize.width > 0 && (
                  <svg
                    className="pointer-events-none absolute left-0 top-0 z-0"
                    width={canvasSize.width}
                    height={canvasSize.height}
                    viewBox={`0 0 ${canvasSize.width} ${canvasSize.height}`}
                    aria-hidden="true"
                  >
                    {/* Draw non-highlighted edges beneath highlighted ones */}
                    {curves
                      .filter((c) => !c.highlighted)
                      .map((curve) => (
                        <path
                          key={curve.id}
                          d={curve.d}
                          fill="none"
                          stroke={
                            curve.kind === "fork"
                              ? "var(--skill-research)"
                              : curve.kind === "left"
                                ? "var(--skill-engineering)"
                                : "var(--skill-quality)"
                          }
                          strokeOpacity={effectiveSelection ? 0.35 : 0.65}
                          strokeWidth={1.6}
                          strokeDasharray={curve.active ? undefined : "5 4"}
                        />
                      ))}
                    {curves
                      .filter((c) => c.highlighted)
                      .map((curve) => {
                        const color =
                          curve.kind === "fork"
                            ? "var(--skill-research)"
                            : curve.kind === "left"
                              ? "var(--skill-engineering)"
                              : "var(--skill-quality)";
                        return (
                          <g key={curve.id}>
                            <path
                              d={curve.d}
                              fill="none"
                              stroke={color}
                              strokeWidth={2.6}
                              strokeLinecap="round"
                              strokeDasharray={curve.active ? undefined : "6 4"}
                            />
                            <circle cx={curve.x1} cy={curve.y1} r={3} fill={color} />
                            <circle cx={curve.x2} cy={curve.y2} r={3} fill={color} />
                            {curve.active && (
                              <>
                                <circle cx={curve.midX} cy={curve.midY} r={8} fill={color} opacity={0.18} />
                                <circle cx={curve.midX} cy={curve.midY} r={3.8} fill={color} />
                              </>
                            )}
                          </g>
                        );
                      })}
                  </svg>
                )}

                <div className="relative z-10 grid min-w-[780px] grid-cols-[minmax(200px,1fr)_minmax(300px,1.5fr)_minmax(200px,1fr)] gap-14 p-5">
                  {/* Column 1: Origins */}
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between px-1 text-micro font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-1.5 rounded-full bg-info" />
                        {t(($) => $.execution_trace.topology_col_origins)}
                      </span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-micro">
                        {graph.origins.length}
                      </span>
                    </div>
                    {graph.origins.map((origin) => {
                      const isSelected =
                        effectiveSelection?.kind === "origin" &&
                        effectiveSelection.id === origin.id;
                      const isHighlighted = highlight.originIds.has(origin.id);
                      return (
                        <button
                          key={origin.id}
                          ref={registerNodeRef(`origin:${origin.id}`)}
                          type="button"
                          onClick={() =>
                            setSelection({ kind: "origin", id: origin.id })
                          }
                          className={cn(
                            "flex flex-col gap-1.5 rounded-xl border bg-card p-3 text-left shadow-2xs transition-all",
                            isSelected
                              ? "border-info bg-info/5 ring-2 ring-info/25"
                              : isHighlighted
                                ? "border-info/50"
                                : "border-border opacity-70 hover:opacity-100",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-caption text-foreground">
                              <OriginIcon kind={origin.kind} />
                              <span className="truncate">{origin.label}</span>
                            </span>
                            <span className="shrink-0 rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 font-mono text-micro font-medium text-info">
                              {t(($) => $.execution_trace.topology_routes, {
                                count: origin.routeCount,
                              })}
                            </span>
                          </div>
                          <p className="truncate text-micro text-muted-foreground">
                            {origin.subtitle}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* Column 2: Execution Tasks */}
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between px-1 text-micro font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-1.5 rounded-full bg-info" />
                        {t(($) => $.execution_trace.topology_col_tasks)}
                      </span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-micro">
                        {graph.tasks.length}
                      </span>
                    </div>
                    {graph.tasks.map((node) => {
                      const isSelected =
                        effectiveSelection?.kind === "task" &&
                        effectiveSelection.id === node.id;
                      const isHighlighted = highlight.taskIds.has(node.id);
                      const normalizedError = normalizeTaskError(node.task.error);
                      const statusLine =
                        node.status === "failed"
                          ? normalizedError ||
                            t(($) => $.execution_trace.micro_failed)
                          : node.status === "cancelled"
                            ? t(($) => $.execution_log.status_cancelled)
                            : node.isStalled
                              ? t(($) => $.execution_trace.stall_badge, {
                                  duration: formatTopologyDuration(node.silentMs),
                                })
                              : node.status === "waiting_local_directory"
                                ? t(
                                    ($) =>
                                      $.execution_log
                                        .status_waiting_local_directory,
                                  )
                                : node.summary?.mode === "squad" &&
                                    node.summary.active_role_label
                                  ? node.summary.attention === "rework"
                                    ? t(
                                        ($) =>
                                          $.execution_trace.micro_squad_rework,
                                        {
                                          role: node.summary.active_role_label,
                                          round: node.summary.active_round ?? 2,
                                        },
                                      )
                                    : node.summary.active_role_label
                                  : node.summary?.current_action ||
                                    stageNames[node.summary?.stage_index ?? 0];
                      const showReworkLimitAlert =
                        node.summary?.attention === "rework_limit" &&
                        node.isLatestForIssue;
                      const reworkLimitMessage = showReworkLimitAlert
                        ? t(($) => $.execution_trace.attention_rework_limit, {
                            count: node.summary?.rework_count ?? 2,
                          })
                        : "";

                      if (!showArchived && node.branchAdoptionState === "archived") {
                        return null;
                      }

                      const stagePills = buildTopologyStagePills(
                        node,
                        checkpointsByTaskId.get(node.id) ?? [],
                        node.forkedFromTaskId
                          ? (checkpointsByTaskId.get(node.forkedFromTaskId) ?? [])
                          : [],
                        forkOriginCheckpointIds,
                      );

                      return (
                        <div
                          key={node.id}
                          ref={registerNodeRef(`task:${node.id}`)}
                          className={cn(
                            "flex flex-col overflow-hidden rounded-xl border bg-card shadow-2xs transition-all",
                            isSelected
                              ? "border-info bg-info/5 ring-2 ring-info/25"
                              : node.branchAdoptionState === "adopted"
                                ? "border-success/55 bg-success/5"
                                : isHighlighted
                                  ? "border-info/55"
                                  : "border-border opacity-70 hover:opacity-100",
                            node.branchAdoptionState === "archived" &&
                              !isSelected &&
                              "opacity-55 hover:opacity-90",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setSelection({ kind: "task", id: node.id })
                            }
                            className="flex w-full flex-col gap-2 p-3 text-left"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <ActorAvatar
                                  actorType="agent"
                                  actorId={node.agentId}
                                  size="xs"
                                />
                                <span className="truncate text-caption font-semibold text-foreground">
                                  {node.issueIdentifier
                                    ? `${node.issueIdentifier} · ${node.issueTitle}`
                                    : node.issueTitle}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {node.forkBranchLabel && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full border border-info/35 bg-info/10 px-1.5 py-0.5 font-mono text-micro font-medium text-info">
                                    <GitFork className="size-2.5" aria-hidden="true" />
                                    {node.forkBranchLabel}
                                  </span>
                                )}
                                {node.task.forked_from_checkpoint_id && (
                                  <span className="rounded-full border border-border bg-muted/60 px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
                                    {t(($) => $.execution_trace.topology_step_fork_badge)}
                                  </span>
                                )}
                                {node.branchAdoptionState === "adopted" && (
                                  <span className="rounded-full border border-success/35 bg-success/10 px-1.5 py-0.5 text-micro font-semibold text-success">
                                    {t(($) => $.execution_trace.adopt_badge_adopted)}
                                  </span>
                                )}
                                {node.branchAdoptionState === "archived" && (
                                  <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
                                    {t(($) => $.execution_trace.adopt_badge_archived)}
                                  </span>
                                )}
                                {node.runNumber !== null && !node.forkBranchLabel && (
                                  <span className="rounded-full border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-micro font-medium tabular-nums text-muted-foreground">
                                    #{node.runNumber}
                                  </span>
                                )}
                                {graph.showCurrentIssueBadge && node.isCurrent && (
                                  <span className="rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-micro font-medium text-info">
                                    {t(($) => $.execution_trace.topology_current_badge)}
                                  </span>
                                )}
                                <TaskStatusBadge node={node} t={t} />
                              </div>
                            </div>

                            {node.steeringPrompt && (
                              <div
                                title={node.steeringPrompt}
                                className="flex items-center gap-1 truncate rounded-md border border-dashed border-info/35 bg-info/5 px-2 py-1 text-micro text-foreground"
                              >
                                <Sparkles
                                  className="size-3 shrink-0 text-info"
                                  aria-hidden="true"
                                />
                                <span className="truncate">{node.steeringPrompt}</span>
                              </div>
                            )}

                            {/* Built-in stage progress / squad role dots */}
                            <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/35 px-2 py-1 text-micro">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <MiniStageBars node={node} t={t} />
                                <span
                                  title={statusLine}
                                  className={cn(
                                    "truncate",
                                    node.isStalled ||
                                      node.status === "waiting_local_directory"
                                      ? "font-medium text-warning-foreground"
                                      : node.status === "failed"
                                        ? "font-medium text-destructive"
                                        : node.status === "cancelled"
                                          ? "text-muted-foreground"
                                          : "text-foreground",
                                  )}
                                >
                                  {statusLine}
                                </span>
                              </div>
                              {showReworkLimitAlert && (
                                <span
                                  title={reworkLimitMessage}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-micro font-medium text-destructive-foreground"
                                >
                                  <AlertTriangle
                                    className="size-3 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {t(
                                      ($) =>
                                        $.execution_trace.topology_needs_human,
                                    )}
                                  </span>
                                </span>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
                              <span className="truncate">
                                {node.agentName}
                                {node.model ? ` · ${node.model}` : ""}
                              </span>
                              <span className="shrink-0 font-mono tabular-nums font-medium text-foreground">
                                {formatTopologyDuration(node.durationMs)}
                              </span>
                            </div>
                          </button>

                          {stagePills.length > 0 && (
                            <div
                              className="flex flex-wrap items-center gap-1 border-t border-border/60 bg-muted/20 px-3 py-2"
                              data-testid={`topology-stage-pills-${node.id}`}
                            >
                              {stagePills.map((pill) => {
                                const stageLabel = topologyStagePillLabel(
                                  pill.stageKind,
                                  t,
                                );
                                const shaShort =
                                  pill.checkpoint.status === "available" &&
                                  pill.checkpoint.git_snapshot_sha
                                    ? pill.checkpoint.git_snapshot_sha.slice(0, 7)
                                    : null;

                                if (pill.inherited) {
                                  const reusedLabel = t(
                                    ($) =>
                                      $.execution_trace.topology_checkpoint_reused,
                                    { seq: pill.checkpoint.seq },
                                  );
                                  return (
                                    <span
                                      key={pill.id}
                                      data-inherited="true"
                                      title={`${stageLabel} · ${reusedLabel}${shaShort ? ` (${shaShort})` : ""}`}
                                      className="inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-muted/40 px-2 py-0.5 text-micro text-muted-foreground"
                                    >
                                      <CornerDownRight
                                        className="size-2.5 shrink-0"
                                        aria-hidden="true"
                                      />
                                      <span>{stageLabel}</span>
                                      <span className="font-mono text-micro opacity-80">
                                        {reusedLabel}
                                      </span>
                                    </span>
                                  );
                                }

                                const tooltip = t(
                                  ($) =>
                                    $.execution_trace
                                      .topology_checkpoint_fork_tooltip,
                                  {
                                    stage: stageLabel,
                                    seq: pill.checkpoint.seq,
                                  },
                                );
                                return (
                                  <button
                                    key={pill.id}
                                    type="button"
                                    title={tooltip}
                                    aria-label={tooltip}
                                    onClick={() =>
                                      handleOpenCheckpointFork(
                                        node.task,
                                        pill.checkpoint,
                                      )
                                    }
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-micro font-medium transition-colors",
                                      pill.isForkOrigin
                                        ? "border-info/50 bg-info/10 text-info hover:bg-info/15"
                                        : "border-border bg-background text-foreground hover:border-info/50 hover:bg-info/10 hover:text-info",
                                    )}
                                  >
                                    <GitFork
                                      className="size-2.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span>{stageLabel}</span>
                                    <span className="font-mono text-micro opacity-80">
                                      {shaShort ?? `#${pill.checkpoint.seq}`}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Column 3: Runtimes / Workspaces */}
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between px-1 text-micro font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-1.5 rounded-full bg-success" />
                        {t(($) => $.execution_trace.topology_col_runtimes)}
                      </span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-micro">
                        {graph.runtimes.length}
                      </span>
                    </div>
                    {graph.runtimes.map((rt) => {
                      const isSelected =
                        effectiveSelection?.kind === "runtime" &&
                        effectiveSelection.id === rt.id;
                      const isHighlighted = highlight.runtimeIds.has(rt.id);
                      return (
                        <button
                          key={rt.id}
                          ref={registerNodeRef(`runtime:${rt.id}`)}
                          type="button"
                          onClick={() =>
                            setSelection({ kind: "runtime", id: rt.id })
                          }
                          className={cn(
                            "flex flex-col gap-1.5 rounded-xl border bg-card p-3 text-left shadow-2xs transition-all",
                            isSelected
                              ? "border-success bg-success/5 ring-2 ring-success/25"
                              : isHighlighted
                                ? "border-success/55"
                                : "border-border opacity-70 hover:opacity-100",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-caption font-semibold text-foreground">
                              {rt.mode === "cloud" ? (
                                <Cloud className="size-3.5 shrink-0 text-success" />
                              ) : (
                                <Laptop className="size-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <span className="truncate">{rt.label}</span>
                            </span>
                            <span
                              className={cn(
                                "shrink-0 rounded-full px-1.5 py-0.5 text-micro font-medium",
                                rt.onlineStatus === "online"
                                  ? "bg-success/10 text-success"
                                  : "bg-muted text-muted-foreground",
                              )}
                            >
                              {rt.onlineStatus === "online"
                                ? t(($) => $.execution_trace.topology_online)
                                : t(($) => $.execution_trace.topology_offline)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
                            <span>
                              {t(($) => $.execution_trace.topology_concurrency, {
                                count: rt.runningCount,
                              })}
                            </span>
                            {rt.queuedCount > 0 && (
                              <span className="font-medium text-warning-foreground">
                                {t(($) => $.execution_trace.topology_queued_count, {
                                  count: rt.queuedCount,
                                })}
                              </span>
                            )}
                          </div>
                          {rt.branches.length > 0 && (
                            <div className="flex items-center gap-1 truncate font-mono text-micro text-muted-foreground">
                              <GitBranch className="size-3 shrink-0" />
                              <span className="truncate">{rt.branches.join(", ")}</span>
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Bottom focused 4-tile detail dock */}
          {selectedTaskNode && (
            <div className="border-t border-border bg-card px-5 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="rounded-full border border-info/35 bg-info/10 px-2 py-0.5 text-micro font-medium text-info">
                    {effectiveSelection?.kind === "runtime"
                      ? t(($) => $.execution_trace.topology_col_runtimes)
                      : t(($) => $.execution_trace.topology_col_tasks)}
                  </span>
                  <span className="max-w-[360px] truncate text-body font-semibold text-foreground">
                    {selectedTaskNode.issueIdentifier
                      ? `${selectedTaskNode.issueIdentifier} · ${selectedTaskNode.issueTitle}`
                      : selectedTaskNode.issueTitle}
                  </span>
                  <TaskStatusBadge node={selectedTaskNode} t={t} />
                  {/* Compact inline stage trail */}
                  <div className="hidden items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-micro lg:inline-flex">
                    {stageNames.map((name, idx) => {
                      const activeIdx =
                        selectedTaskNode.status === "completed"
                          ? 4
                          : (selectedTaskNode.summary?.stage_index ?? 0);
                      const isDone = idx < activeIdx;
                      const isCurrent =
                        idx === activeIdx && selectedTaskNode.isActive;
                      const isFailedStage =
                        idx === Math.min(activeIdx, stageNames.length - 1) &&
                        selectedTaskNode.status === "failed";
                      return (
                        <span
                          key={name}
                          className="inline-flex items-center gap-1"
                        >
                          {idx > 0 && (
                            <span className="text-faint-foreground">→</span>
                          )}
                          <span
                            className={cn(
                              isDone
                                ? "font-medium text-success"
                                : isFailedStage
                                  ? "font-semibold text-destructive"
                                  : isCurrent
                                    ? "font-semibold text-info"
                                    : "text-muted-foreground",
                            )}
                          >
                            {isDone
                              ? "✓ "
                              : isFailedStage
                                ? "× "
                                : isCurrent
                                  ? "● "
                                  : ""}
                            {name}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {selectedTaskNode.issueId &&
                    selectedTaskNode.issueId !== issue?.id && (
                      <AppLink
                        href={paths.issueDetail(selectedTaskNode.issueId)}
                        onClick={() => onOpenChange(false)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-micro font-medium text-foreground transition-colors hover:bg-accent"
                      >
                        {t(($) => $.execution_trace.topology_open_issue)}
                        <ExternalLink className="size-3" />
                      </AppLink>
                    )}
                  {selectedTaskNode.issueId && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleOpenTaskFork(selectedTaskNode.task)}
                      className="h-7 gap-1 px-2.5 text-micro"
                    >
                      <GitFork className="size-3" />
                      {t(($) => $.execution_trace.fork_action)}
                    </Button>
                  )}
                  {selectedTaskNode.issueId &&
                    (graph.hasForkBranches ||
                      Boolean(selectedTaskNode.branchName)) &&
                    isTaskAdoptable(selectedTaskNode.task) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={adoptMutation.isPending}
                        onClick={async () => {
                          try {
                            await adoptMutation.mutateAsync({
                              issueId: selectedTaskNode.issueId,
                              taskId: selectedTaskNode.id,
                            });
                            toast.success(
                              t(($) => $.execution_trace.adopt_success_toast),
                            );
                          } catch (err) {
                            toast.error(
                              err instanceof Error
                                ? err.message
                                : t(($) => $.execution_trace.adopt_failed_toast),
                            );
                          }
                        }}
                        className="h-7 gap-1 border-success/40 px-2.5 text-micro text-success hover:bg-success/10 hover:text-success"
                      >
                        {adoptMutation.isPending ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Check className="size-3" />
                        )}
                        {t(($) => $.execution_trace.adopt_action)}
                      </Button>
                    )}
                  {selectedTaskNode.isActive && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={stopping}
                      onClick={() => setStopTask(selectedTaskNode.task)}
                      className="h-7 gap-1 border-destructive/30 px-2.5 text-micro text-destructive-foreground hover:bg-destructive/10 hover:text-destructive-foreground"
                    >
                      {stopping ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Square className="size-3" />
                      )}
                      {t(($) => $.execution_trace.stop_run)}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setTranscriptTask(selectedTaskNode.task)}
                    className="h-7 gap-1 px-2.5 text-micro"
                  >
                    {t(($) => $.execution_trace.open_full_log)}
                    <ExternalLink className="size-3" />
                  </Button>
                </div>
              </div>

              {/* Failure / rework-limit diagnostic notice for the selected run */}
              {(selectedTaskNode.status === "failed" ||
                (selectedTaskNode.summary?.attention === "rework_limit" &&
                  selectedTaskNode.isLatestForIssue)) && (
                <div className="mt-2.5 flex flex-col gap-1.5">
                  {selectedTaskNode.status === "failed" && (
                    <div
                      role="status"
                      className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-micro text-destructive-foreground"
                    >
                      <XCircle
                        className="mt-0.5 size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 break-words font-medium">
                        {normalizeTaskError(selectedTaskNode.task.error) ||
                          t(($) => $.execution_trace.attention_task_failed)}
                      </span>
                    </div>
                  )}
                  {selectedTaskNode.summary?.attention === "rework_limit" &&
                    selectedTaskNode.isLatestForIssue && (
                      <div
                        role="status"
                        className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-micro text-destructive-foreground"
                      >
                        <AlertTriangle
                          className="mt-0.5 size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 break-words font-medium">
                          {t(($) => $.execution_trace.attention_rework_limit, {
                            count: selectedTaskNode.summary.rework_count ?? 2,
                          })}
                        </span>
                      </div>
                    )}
                </div>
              )}

              {/* 4-column metadata grid (privacy-safe) */}
              <div className="mt-3 grid grid-cols-2 gap-2.5 md:grid-cols-4">
                <div className="rounded-lg border border-border bg-muted/35 px-3 py-2">
                  <div className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.topology_meta_agent)}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 truncate text-caption font-semibold text-foreground">
                    <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      {selectedTaskNode.agentName}
                      {selectedTaskNode.model ? ` / ${selectedTaskNode.model}` : ""}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-muted/35 px-3 py-2">
                  <div className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.topology_meta_runtime)}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 truncate text-caption font-semibold text-foreground">
                    {selectedRuntimeNode?.mode === "cloud" ? (
                      <Cloud className="size-3.5 shrink-0 text-success" />
                    ) : (
                      <Laptop className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate">
                      {selectedRuntimeNode?.label ?? "—"}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-muted/35 px-3 py-2">
                  <div className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.topology_meta_workdir)}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-caption font-medium text-foreground">
                    {[
                      selectedTaskNode.branchName,
                      selectedTaskNode.relativeWorkDir,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-muted/35 px-3 py-2">
                  <div className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.topology_meta_usage)}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-caption font-medium tabular-nums text-foreground">
                    {selectedUsage
                      ? `${formatTokens(selectedUsage.tokens)} (${formatUsd(selectedUsage.cost)}) · ${formatTopologyDuration(selectedTaskNode.durationMs)}`
                      : formatTopologyDuration(selectedTaskNode.durationMs)}
                  </div>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {transcriptTask && (
        <TranscriptButton
          task={transcriptTask}
          agentName={
            agents.find((a) => a.id === transcriptTask.agent_id)?.name ?? ""
          }
          isLive={transcriptTask.status === "running"}
          title={t(($) => $.execution_log.transcript_tooltip)}
          headerSlot={
            workspaceId && transcriptTask.issue_id ? (
              <TaskKnowledgePanel
                workspaceId={workspaceId}
                issueId={transcriptTask.issue_id}
                taskId={transcriptTask.id}
              />
            ) : undefined
          }
          renderButton={false}
          open
          onOpenChange={(isOpen) => {
            if (!isOpen) setTranscriptTask(null);
          }}
        />
      )}

      {forkSourceTask && (
        <ForkRetryDrawer
          open
          onOpenChange={(isOpen) => {
            if (!isOpen) {
              setForkSourceTask(null);
              setForkCheckpoint(null);
            }
          }}
          workspaceId={workspaceId}
          issueId={forkSourceTask.issue_id || issue?.id || ""}
          sourceTask={forkSourceTask}
          sourceLabel={`${agents.find((a) => a.id === forkSourceTask.agent_id)?.name ?? "Agent"}${forkSourceTask.fork_branch_label ? ` · ${forkSourceTask.fork_branch_label}` : ""}`}
          agents={agents}
          issueTasks={effectiveIssueTasks}
          checkpoint={forkCheckpoint}
          onForked={(created) => {
            setSelection({ kind: "task", id: created.id });
            setViewMode("graph");
          }}
        />
      )}

      <TerminateTaskConfirmDialog
        open={stopTask !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setStopTask(null);
        }}
        onConfirm={() => void handleConfirmStop()}
        showRunningNote={
          stopTask?.status === "running" ||
          stopTask?.status === "dispatched" ||
          stopTask?.status === "waiting_local_directory"
        }
      />
    </>
  );
}
