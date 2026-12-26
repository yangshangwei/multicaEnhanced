"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Ban,
  Bot,
  Check,
  Clock,
  Cloud,
  CornerDownRight,
  ExternalLink,
  GitBranch,
  GitFork,
  Laptop,
  Loader2,
  Network,
  Sparkles,
  Square,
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
  taskCheckpointsBatchOptions,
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
import { LiveElapsedTimer, useSharedSecondNow } from "../../../common/live-elapsed-timer";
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
  buildForkLineageRows,
  buildRuntimeLanes,
  buildTopologyStagePills,
  computeHighlightedTopology,
  type TopologyIssueMeta,
  type TopologyNodeSelection,
  type TopologyRuntimeNode,
  type TopologyScope,
  type TopologyStagePill,
  type TopologyTaskNode,
} from "./build-execution-topology";
import { DEFAULT_STALL_THRESHOLD_MS } from "./build-execution-trace";
import { computeLiveDurationMs } from "./live-duration-text";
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

type WorkbenchViewMode = "graph" | "compare" | "evidence";
type WorkspaceStatusFilter = "all" | "active" | "failed";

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

function taskSpineBorderClass(node: TopologyTaskNode): string {
  if (node.isStalled || node.status === "waiting_local_directory") {
    return "border-l-warning";
  }
  switch (node.status) {
    case "running":
    case "dispatched":
      return "border-l-info";
    case "completed":
      return "border-l-success";
    case "failed":
      return "border-l-destructive";
    default:
      return "border-l-border";
  }
}

function StalledTopologyBadge({
  node,
  t,
}: {
  node: TopologyTaskNode;
  t: IssuesT;
}) {
  const hasLiveAnchor = node.lastActivityMs !== undefined;
  const nowMs = useSharedSecondNow(hasLiveAnchor);
  const silentMs = computeLiveDurationMs(
    0,
    hasLiveAnchor ? [node.lastActivityMs!] : undefined,
    nowMs,
    node.silentMs,
  );
  return (
    <span
      title={t(($) => $.execution_trace.stall_badge, {
        duration: formatTopologyDuration(silentMs),
      })}
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-micro font-medium text-warning-foreground"
    >
      <Clock className="size-3 shrink-0" aria-hidden="true" />
      <span>{t(($) => $.execution_trace.topology_status_stalled)}</span>
    </span>
  );
}

function StalledTopologyStatusText({
  node,
  t,
}: {
  node: TopologyTaskNode;
  t: IssuesT;
}) {
  const hasLiveAnchor = node.lastActivityMs !== undefined;
  const nowMs = useSharedSecondNow(hasLiveAnchor);
  const silentMs = computeLiveDurationMs(
    0,
    hasLiveAnchor ? [node.lastActivityMs!] : undefined,
    nowMs,
    node.silentMs,
  );
  const label = t(($) => $.execution_trace.stall_badge, {
    duration: formatTopologyDuration(silentMs),
  });
  return (
    <span
      title={label}
      className="truncate font-medium text-warning-foreground"
    >
      {label}
    </span>
  );
}

function TaskStatusBadge({
  node,
  t,
}: {
  node: TopologyTaskNode;
  t: IssuesT;
}) {
  if (node.isStalled) {
    return <StalledTopologyBadge node={node} t={t} />;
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
          <span className="size-1.5 rounded-full bg-info motion-safe:animate-pulse" aria-hidden="true" />
          <span>{t(($) => $.execution_log.status_running)}</span>
        </span>
      );
    case "dispatched":
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-micro font-medium text-info">
          <span className="size-1.5 rounded-full bg-info motion-safe:animate-pulse" aria-hidden="true" />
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
                  ? "bg-info motion-safe:animate-pulse"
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
                    : "bg-info motion-safe:animate-pulse"
                  : "bg-muted-foreground/25",
          )}
        />
      ))}
    </span>
  );
}

function TaskDurationLabel({ node }: { node: TopologyTaskNode }) {
  if (node.isActive) {
    return (
      <LiveElapsedTimer
        startedAt={node.task.started_at ?? node.task.dispatched_at ?? node.task.created_at}
        completedAt={node.task.completed_at}
        active
        className="shrink-0 font-mono font-medium tabular-nums text-foreground"
      />
    );
  }
  return (
    <span className="shrink-0 font-mono font-medium tabular-nums text-foreground">
      {formatTopologyDuration(node.durationMs)}
    </span>
  );
}

interface WorkbenchTaskCardProps {
  node: TopologyTaskNode;
  depth?: number;
  isSelected: boolean;
  isDimmed: boolean;
  showCurrentIssueBadge: boolean;
  stageNames: readonly string[];
  stagePills: readonly TopologyStagePill[];
  t: IssuesT;
  onSelect: () => void;
  onOpenCheckpointFork: (task: AgentTask, cp: TaskCheckpoint) => void;
}

function WorkbenchTaskCard({
  node,
  depth = 0,
  isSelected,
  isDimmed,
  showCurrentIssueBadge,
  stageNames,
  stagePills,
  t,
  onSelect,
  onOpenCheckpointFork,
}: WorkbenchTaskCardProps) {
  const normalizedError = normalizeTaskError(node.task.error);
  const ownRunNote =
    node.task.trigger_summary?.trim() || node.task.handoff_note?.trim() || "";
  const fallbackStageLabel =
    node.status === "completed"
      ? (stageNames[stageNames.length - 1] ?? stageNames[0])
      : stageNames[node.summary?.stage_index ?? 0];
  const statusLine =
    node.status === "failed"
      ? normalizedError || t(($) => $.execution_trace.micro_failed)
      : node.status === "cancelled"
        ? t(($) => $.execution_log.status_cancelled)
        : node.isStalled
          ? t(($) => $.execution_trace.stall_badge, {
              duration: formatTopologyDuration(node.silentMs),
            })
          : node.status === "waiting_local_directory"
            ? t(($) => $.execution_log.status_waiting_local_directory)
            : node.summary?.mode === "squad" && node.summary.active_role_label
              ? node.summary.attention === "rework"
                ? t(($) => $.execution_trace.micro_squad_rework, {
                    role: node.summary.active_role_label,
                    round: node.summary.active_round ?? 2,
                  })
                : node.summary.active_role_label
              : node.summary?.current_action ||
                ownRunNote ||
                fallbackStageLabel;

  const showReworkLimitAlert =
    node.summary?.attention === "rework_limit" && node.isLatestForIssue;
  const reworkLimitMessage = showReworkLimitAlert
    ? t(($) => $.execution_trace.attention_rework_limit, {
        count: node.summary?.rework_count ?? 2,
      })
    : "";

  return (
    <div
      style={depth > 0 ? { marginLeft: `${depth * 20}px` } : undefined}
      className={cn(
        "relative flex flex-col overflow-hidden rounded-lg border border-l-2 bg-card transition-colors",
        taskSpineBorderClass(node),
        isSelected
          ? "border-info/60 bg-info/5 ring-1 ring-info/30"
          : node.branchAdoptionState === "adopted"
            ? "border-success/45 bg-success/5"
            : "border-border hover:border-foreground/25",
        isDimmed && !isSelected && "opacity-65 hover:opacity-100",
        node.branchAdoptionState === "archived" &&
          !isSelected &&
          "opacity-55 hover:opacity-90",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full flex-col gap-1.5 px-3 py-2.5 text-left"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {depth > 0 && (
              <CornerDownRight
                className="size-3 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            )}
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
            {showCurrentIssueBadge && node.isCurrent && (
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
            className="flex items-center gap-1 truncate rounded border border-dashed border-info/35 bg-info/5 px-2 py-0.5 text-micro text-foreground"
          >
            <Sparkles
              className="size-3 shrink-0 text-info"
              aria-hidden="true"
            />
            <span className="truncate">{node.steeringPrompt}</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-micro">
          <div className="flex min-w-0 items-center gap-1.5">
            <MiniStageBars node={node} t={t} />
            {node.isStalled ? (
              <StalledTopologyStatusText node={node} t={t} />
            ) : (
              <span
                title={statusLine}
                className={cn(
                  "truncate",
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
            )}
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
              <span>{t(($) => $.execution_trace.topology_needs_human)}</span>
            </span>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
          <span className="truncate">
            {node.agentName}
            {node.model ? ` · ${node.model}` : ""}
          </span>
          <TaskDurationLabel node={node} />
        </div>
      </button>

      {stagePills.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1 border-t border-border/60 bg-muted/20 px-3 py-1.5"
          data-testid={`topology-stage-pills-${node.id}`}
        >
          {stagePills.map((pill) => {
            const stageLabel = topologyStagePillLabel(pill.stageKind, t);
            const shaShort =
              pill.checkpoint.status === "available" &&
              pill.checkpoint.git_snapshot_sha
                ? pill.checkpoint.git_snapshot_sha.slice(0, 7)
                : null;

            if (pill.inherited) {
              const reusedLabel = t(
                ($) => $.execution_trace.topology_checkpoint_reused,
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
              ($) => $.execution_trace.topology_checkpoint_fork_tooltip,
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
                onClick={() => onOpenCheckpointFork(node.task, pill.checkpoint)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-micro font-medium transition-colors",
                  pill.isForkOrigin
                    ? "border-info/50 bg-info/10 text-info hover:bg-info/15"
                    : "border-border bg-background text-foreground hover:border-info/50 hover:bg-info/10 hover:text-info",
                )}
              >
                <GitFork className="size-2.5 shrink-0" aria-hidden="true" />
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
}

/**
 * Single-plane Execution Workbench:
 * - Issue scope: pure-CSS fork lineage tree + checkpoint pills + inline compare.
 * - Workspace scope: per-runtime live swimlanes control room with status filter.
 * - Evidence view: embedded AgentTranscriptDialog inside the same Dialog shell
 *   (zero stacked full-screen dialogs, zero DOM-measurement SVG reflows).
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
  const [viewMode, setViewMode] = useState<WorkbenchViewMode>(initialViewMode);
  const [statusFilter, setStatusFilter] = useState<WorkspaceStatusFilter>("all");
  const [showArchived, setShowArchived] = useState(true);
  const [selection, setSelection] = useState<TopologyNodeSelection | null>(null);
  const [evidenceTask, setEvidenceTask] = useState<AgentTask | null>(null);
  const [stopTask, setStopTask] = useState<AgentTask | null>(null);
  const [stopping, setStopping] = useState(false);
  const [forkSourceTask, setForkSourceTask] = useState<AgentTask | null>(null);
  const [forkCheckpoint, setForkCheckpoint] =
    useState<ForkCheckpointMeta | null>(null);
  const adoptMutation = useAdoptBranchMutation(workspaceId);

  useEffect(() => {
    if (open) {
      setScope(defaultScope);
      setViewMode(initialViewMode);
      setEvidenceTask(null);
      setStatusFilter("all");
    }
  }, [open, defaultScope, initialViewMode]);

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

  // Snapshot timestamp once per data refresh; active task timers and stalled
  // silence counters render inside leaf components with zero parent re-renders.
  // One-shot stallRefreshNowMs flips once when a running node crosses the stall
  // threshold while the dialog stays open.
  const [stallRefreshNowMs, setStallRefreshNowMs] = useState<number | null>(
    null,
  );
  const snapshotNowMs = useMemo(
    () => Math.max(Date.now(), stallRefreshNowMs ?? 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, scopedTasks, summaries, stallRefreshNowMs],
  );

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
        nowMs: snapshotNowMs,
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
      snapshotNowMs,
    ],
  );

  useEffect(() => {
    if (!open) {
      setStallRefreshNowMs(null);
      return;
    }
    let nextThresholdAt = Infinity;
    for (const node of graph.tasks) {
      if (
        node.status === "running" &&
        !node.isStalled &&
        node.lastActivityMs !== undefined
      ) {
        const at = node.lastActivityMs + DEFAULT_STALL_THRESHOLD_MS;
        if (at < nextThresholdAt) nextThresholdAt = at;
      }
    }
    if (!Number.isFinite(nextThresholdAt)) return;
    const remaining = Math.max(0, nextThresholdAt - Date.now());
    const timer = setTimeout(() => {
      setStallRefreshNowMs(Math.max(Date.now(), nextThresholdAt));
    }, remaining);
    return () => clearTimeout(timer);
  }, [open, graph.tasks]);

  // Single batched request for all visible task checkpoints (eliminates N+1).
  const visibleTaskIdsForCheckpoints = useMemo(
    () => graph.tasks.map((node) => node.id),
    [graph.tasks],
  );
  const { data: batchCheckpointsMap = {} } = useQuery({
    ...taskCheckpointsBatchOptions(workspaceId, visibleTaskIdsForCheckpoints),
    enabled:
      open &&
      viewMode === "graph" &&
      !!workspaceId &&
      visibleTaskIdsForCheckpoints.length > 0,
    retry: false,
  });

  const checkpointsByTaskId = useMemo(() => {
    const map = new Map<string, TaskCheckpoint[]>();
    for (const [taskId, list] of Object.entries(batchCheckpointsMap)) {
      if (list && list.length > 0) {
        map.set(taskId, list);
      }
    }
    return map;
  }, [batchCheckpointsMap]);

  const forkOriginCheckpointIds = useMemo(() => {
    const set = new Set<string>();
    for (const node of graph.tasks) {
      if (node.task.forked_from_checkpoint_id) {
        set.add(node.task.forked_from_checkpoint_id);
      }
    }
    return set;
  }, [graph.tasks]);

  const visibleTasks = useMemo(() => {
    let list = showArchived
      ? graph.tasks
      : graph.tasks.filter((n) => n.branchAdoptionState !== "archived");
    if (scope === "workspace") {
      if (statusFilter === "active") {
        list = list.filter((n) => n.isActive);
      } else if (statusFilter === "failed") {
        list = list.filter((n) => n.status === "failed");
      }
    }
    return list;
  }, [graph.tasks, showArchived, scope, statusFilter]);

  const effectiveSelection = useMemo<TopologyNodeSelection | null>(() => {
    if (selection) {
      if (
        (selection.kind === "task" &&
          visibleTasks.some((n) => n.id === selection.id)) ||
        (selection.kind === "origin" &&
          graph.origins.some((n) => n.id === selection.id)) ||
        (selection.kind === "runtime" &&
          graph.runtimes.some((n) => n.id === selection.id))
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

  const forkRows = useMemo(
    () => buildForkLineageRows(visibleTasks),
    [visibleTasks],
  );

  const runtimeLanes = useMemo(
    () => buildRuntimeLanes(graph, visibleTasks),
    [graph, visibleTasks],
  );

  const selectedTaskNode: TopologyTaskNode | null = useMemo(() => {
    if (!effectiveSelection) return null;
    if (effectiveSelection.kind === "task") {
      return graph.tasks.find((n) => n.id === effectiveSelection.id) ?? null;
    }
    return graph.tasks.find((n) => highlight.taskIds.has(n.id)) ?? null;
  }, [effectiveSelection, graph.tasks, highlight.taskIds]);

  const selectedRuntimeNode: TopologyRuntimeNode | null = useMemo(() => {
    if (effectiveSelection?.kind === "runtime") {
      return graph.runtimes.find((r) => r.id === effectiveSelection.id) ?? null;
    }
    if (selectedTaskNode) {
      return (
        graph.runtimes.find((r) => r.id === selectedTaskNode.runtimeId) ?? null
      );
    }
    return null;
  }, [effectiveSelection, graph.runtimes, selectedTaskNode]);

  const handleOpenEvidence = useCallback((task: AgentTask) => {
    setEvidenceTask(task);
    setViewMode("evidence");
  }, []);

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
    () =>
      selectedTaskNode ? summarizeTaskUsage(selectedTaskNode.task.usage) : null,
    [selectedTaskNode],
  );

  const stageNames = useMemo(
    () => [
      t(($) => $.execution_trace.stage_explore),
      t(($) => $.execution_trace.stage_implement),
      t(($) => $.execution_trace.stage_verify),
      t(($) => $.execution_trace.stage_deliver),
    ],
    [t],
  );

  const activeEvidenceTask = evidenceTask ?? selectedTaskNode?.task ?? null;
  const showCompareTab =
    scope === "issue" &&
    Boolean(issue) &&
    (graph.hasForkBranches || effectiveIssueTasks.length >= 2);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          showCloseButton={false}
          showMaximizeButton={false}
          className="flex h-[86vh] w-[92vw] max-w-6xl flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl"
        >
          {/* Single-plane workbench top bar */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-5 py-3">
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
                      if (viewMode === "evidence") setViewMode("graph");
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

              {(showCompareTab || activeEvidenceTask) && (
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
                    {scope === "workspace"
                      ? t(($) => $.execution_trace.workbench_lanes_title)
                      : t(($) => $.execution_trace.topology_view_graph)}
                  </button>
                  {showCompareTab && (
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
                  )}
                  {activeEvidenceTask && (
                    <button
                      type="button"
                      onClick={() => handleOpenEvidence(activeEvidenceTask)}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium transition-colors",
                        viewMode === "evidence"
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t(($) => $.execution_trace.workbench_tab_evidence)}
                    </button>
                  )}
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
                      ? "bg-success motion-safe:animate-pulse"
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

          {/* Center workspace: Embedded Evidence | Branch Compare | Pure-CSS Fork Tree / Runtime Swimlanes */}
          {viewMode === "evidence" && activeEvidenceTask ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <TranscriptButton
                task={activeEvidenceTask}
                agentName={
                  agents.find((a) => a.id === activeEvidenceTask.agent_id)
                    ?.name ?? ""
                }
                isLive={activeEvidenceTask.status === "running"}
                title={t(($) => $.execution_log.transcript_tooltip)}
                headerSlot={
                  workspaceId && activeEvidenceTask.issue_id ? (
                    <TaskKnowledgePanel
                      workspaceId={workspaceId}
                      issueId={activeEvidenceTask.issue_id}
                      taskId={activeEvidenceTask.id}
                      variant="inline"
                    />
                  ) : undefined
                }
                renderButton={false}
                embedded
                open
                onBack={() => setViewMode("graph")}
                onOpenChange={(isOpen) => {
                  if (!isOpen) setViewMode("graph");
                }}
              />
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-hidden bg-muted/20 p-4">
              {viewMode === "compare" && scope === "issue" && issue ? (
                <div className="h-full overflow-auto rounded-xl border border-border bg-background">
                  <BranchComparePanel
                    workspaceId={workspaceId}
                    issueId={issue.id}
                    tasks={effectiveIssueTasks}
                    agents={agents}
                    nowMs={snapshotNowMs}
                    onForkTask={handleOpenTaskFork}
                    onOpenTranscript={handleOpenEvidence}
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
              ) : scope === "workspace" ? (
                /* Workspace scope: Per-Runtime Live Swimlanes Control Room */
                <div className="flex h-full flex-col gap-3 overflow-hidden">
                  <div className="flex shrink-0 items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-background p-0.5 text-micro">
                      {(
                        [
                          ["all", t(($) => $.execution_trace.workbench_filter_all)],
                          ["active", t(($) => $.execution_trace.workbench_filter_active)],
                          ["failed", t(($) => $.execution_trace.workbench_filter_failed)],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setStatusFilter(key)}
                          className={cn(
                            "rounded-md px-2.5 py-1 font-medium transition-colors",
                            statusFilter === key
                              ? "bg-muted text-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <span className="text-micro text-muted-foreground">
                      {t(($) => $.execution_trace.topology_col_runtimes)}:{" "}
                      <span className="font-mono font-medium text-foreground">
                        {runtimeLanes.length}
                      </span>
                    </span>
                  </div>

                  <div className="min-h-0 flex-1 space-y-3 overflow-auto pr-1">
                    {runtimeLanes.length === 0 ? (
                      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-border bg-card/60 text-caption text-muted-foreground">
                        {t(($) => $.execution_trace.topology_empty_title)}
                      </div>
                    ) : (
                      runtimeLanes.map(({ runtime: rt, tasks: laneTasks }) => {
                        const isRtSelected =
                          effectiveSelection?.kind === "runtime" &&
                          effectiveSelection.id === rt.id;
                        return (
                          <section
                            key={rt.id}
                            className={cn(
                              "overflow-hidden rounded-xl border bg-background",
                              isRtSelected
                                ? "border-success/60 ring-1 ring-success/25"
                                : "border-border",
                            )}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setSelection({ kind: "runtime", id: rt.id })
                              }
                              className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-3.5 py-2 text-left transition-colors hover:bg-muted/50"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                {rt.mode === "cloud" ? (
                                  <Cloud className="size-3.5 shrink-0 text-success" />
                                ) : (
                                  <Laptop className="size-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <span className="truncate text-caption font-semibold text-foreground">
                                  {rt.label}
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
                              <div className="flex items-center gap-3 text-micro text-muted-foreground">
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
                                {rt.branches.length > 0 && (
                                  <span className="hidden items-center gap-1 font-mono md:inline-flex">
                                    <GitBranch className="size-3 shrink-0" />
                                    <span className="max-w-[200px] truncate">
                                      {rt.branches.join(", ")}
                                    </span>
                                  </span>
                                )}
                              </div>
                            </button>

                            <div className="grid grid-cols-1 gap-2 p-3 md:grid-cols-2">
                              {laneTasks.map((node) => {
                                const stagePills = buildTopologyStagePills(
                                  node,
                                  checkpointsByTaskId.get(node.id) ?? [],
                                  node.forkedFromTaskId
                                    ? (checkpointsByTaskId.get(
                                        node.forkedFromTaskId,
                                      ) ?? [])
                                    : [],
                                  forkOriginCheckpointIds,
                                );
                                return (
                                  <WorkbenchTaskCard
                                    key={node.id}
                                    node={node}
                                    isSelected={
                                      effectiveSelection?.kind === "task" &&
                                      effectiveSelection.id === node.id
                                    }
                                    isDimmed={
                                      effectiveSelection !== null &&
                                      !highlight.taskIds.has(node.id)
                                    }
                                    showCurrentIssueBadge={
                                      graph.showCurrentIssueBadge
                                    }
                                    stageNames={stageNames}
                                    stagePills={stagePills}
                                    t={t}
                                    onSelect={() =>
                                      setSelection({
                                        kind: "task",
                                        id: node.id,
                                      })
                                    }
                                    onOpenCheckpointFork={
                                      handleOpenCheckpointFork
                                    }
                                  />
                                );
                              })}
                            </div>
                          </section>
                        );
                      })
                    )}
                  </div>
                </div>
              ) : (
                /* Issue scope: Pure-CSS Fork Lineage Tree + Runtime Strip */
                <div className="grid h-full min-h-0 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-[minmax(0,1fr)_17rem]">
                  {/* Primary column: Fork Lineage Tree */}
                  <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-background">
                    <div className="flex shrink-0 items-center justify-between border-b border-border/70 bg-muted/30 px-3.5 py-2 text-micro font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-1.5 rounded-full bg-info" />
                        {t(($) => $.execution_trace.topology_col_tasks)}
                      </span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-micro">
                        {forkRows.length}
                      </span>
                    </div>
                    <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
                      {forkRows.map(({ node, depth }) => {
                        const stagePills = buildTopologyStagePills(
                          node,
                          checkpointsByTaskId.get(node.id) ?? [],
                          node.forkedFromTaskId
                            ? (checkpointsByTaskId.get(node.forkedFromTaskId) ??
                              [])
                            : [],
                          forkOriginCheckpointIds,
                        );
                        return (
                          <WorkbenchTaskCard
                            key={node.id}
                            node={node}
                            depth={depth}
                            isSelected={
                              effectiveSelection?.kind === "task" &&
                              effectiveSelection.id === node.id
                            }
                            isDimmed={
                              effectiveSelection !== null &&
                              !highlight.taskIds.has(node.id)
                            }
                            showCurrentIssueBadge={graph.showCurrentIssueBadge}
                            stageNames={stageNames}
                            stagePills={stagePills}
                            t={t}
                            onSelect={() =>
                              setSelection({ kind: "task", id: node.id })
                            }
                            onOpenCheckpointFork={handleOpenCheckpointFork}
                          />
                        );
                      })}
                    </div>
                  </div>

                  {/* Secondary column: Linked Runtimes (privacy-safe) */}
                  <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-background">
                    <div className="flex shrink-0 items-center justify-between border-b border-border/70 bg-muted/30 px-3.5 py-2 text-micro font-semibold text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-1.5 rounded-full bg-success" />
                        {t(($) => $.execution_trace.topology_col_runtimes)}
                      </span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-micro">
                        {graph.runtimes.length}
                      </span>
                    </div>
                    <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
                      {graph.runtimes.map((rt) => {
                        const isSelected =
                          effectiveSelection?.kind === "runtime" &&
                          effectiveSelection.id === rt.id;
                        const isHighlighted = highlight.runtimeIds.has(rt.id);
                        return (
                          <button
                            key={rt.id}
                            type="button"
                            onClick={() =>
                              setSelection({ kind: "runtime", id: rt.id })
                            }
                            className={cn(
                              "flex w-full flex-col gap-1.5 rounded-lg border border-l-2 bg-card p-2.5 text-left transition-colors",
                              rt.onlineStatus === "online"
                                ? "border-l-success"
                                : "border-l-border",
                              isSelected
                                ? "border-success/60 bg-success/5 ring-1 ring-success/25"
                                : isHighlighted
                                  ? "border-success/40"
                                  : "border-border opacity-75 hover:opacity-100",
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
                                <span className="truncate">
                                  {rt.branches.join(", ")}
                                </span>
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
          )}

          {/* Bottom focused detail dock (shown on overview canvas) */}
          {viewMode === "graph" && selectedTaskNode && (
            <div className="border-t border-border bg-card px-5 py-3">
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
                                : t(
                                    ($) =>
                                      $.execution_trace.adopt_failed_toast,
                                  ),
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
                    onClick={() => handleOpenEvidence(selectedTaskNode.task)}
                    className="h-7 gap-1 px-2.5 text-micro"
                  >
                    {t(($) => $.execution_trace.open_full_log)}
                    <ExternalLink className="size-3" />
                  </Button>
                </div>
              </div>

              {(selectedTaskNode.status === "failed" ||
                (selectedTaskNode.summary?.attention === "rework_limit" &&
                  selectedTaskNode.isLatestForIssue)) && (
                <div className="mt-2 flex flex-col gap-1.5">
                  {selectedTaskNode.status === "failed" && (
                    <div
                      role="status"
                      className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-micro text-destructive-foreground"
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
                        className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-micro text-destructive-foreground"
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

              <div className="mt-2.5 grid grid-cols-2 gap-2 md:grid-cols-4">
                <div className="rounded-lg border border-border bg-muted/35 px-3 py-1.5">
                  <div className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.topology_meta_agent)}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 truncate text-caption font-semibold text-foreground">
                    <Bot className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      {selectedTaskNode.agentName}
                      {selectedTaskNode.model
                        ? ` / ${selectedTaskNode.model}`
                        : ""}
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-muted/35 px-3 py-1.5">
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

                <div className="rounded-lg border border-border bg-muted/35 px-3 py-1.5">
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

                <div className="rounded-lg border border-border bg-muted/35 px-3 py-1.5">
                  <div className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.topology_meta_usage)}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1 truncate font-mono text-caption font-medium tabular-nums text-foreground">
                    {selectedUsage ? (
                      <>
                        <span>
                          {`${formatTokens(selectedUsage.tokens)} (${formatUsd(selectedUsage.cost)}) ·`}
                        </span>
                        <TaskDurationLabel node={selectedTaskNode} />
                      </>
                    ) : (
                      <TaskDurationLabel node={selectedTaskNode} />
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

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
