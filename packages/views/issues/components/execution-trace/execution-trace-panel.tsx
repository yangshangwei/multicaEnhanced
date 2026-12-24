"use client";

import { useCallback, useMemo, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  Clock,
  Cloud,
  ExternalLink,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  Laptop,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Network,
  RotateCcw,
  SkipForward,
  Square,
  Undo2,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { api, dispatchReasonCode } from "@multica/core/api";
import { runtimeDisplayName } from "@multica/core/runtimes";
import { useCustomPricingStore } from "@multica/core/runtimes/custom-pricing-store";
import type { AgentTask, TaskCheckpoint } from "@multica/core/types";
import { ActorAvatar } from "../../../common/actor-avatar";
import { TranscriptButton } from "../../../common/task-transcript";
import { CodeReviewButton } from "../../../code-review";
import { LiveElapsedTimer, useSharedSecondNow } from "../../../common/live-elapsed-timer";
import { RunTimeline } from "../../../common/task-transcript/run-timeline";
import { useFailureLabel } from "../../../common/task-failure";
import {
  cancelReasonLabel,
  failureReasonLabel,
} from "../../../agents/components/tabs/task-failure";
import {
  formatTokens,
  formatUsd,
  summarizeTaskUsageAcross,
} from "../../../runtimes/utils";
import { useT } from "../../../i18n";
import { IssueUsageDialog } from "../issue-usage-dialog";
import { TaskKnowledgePanel } from "../task-knowledge-panel";
import { TerminateTaskConfirmDialog } from "../terminate-task-confirm-dialog";
import { useTriggerText } from "../task-run-labels";
import {
  buildCorrectionMentionMarkdown,
  isActiveTaskStatus,
  taskDurationMs,
  type ExecutionStallState,
  type SemanticStage,
  type SemanticStageItem,
  type SingleRunTraceModel,
  type SquadRelayModel,
  type SquadTurn,
} from "./build-execution-trace";
import { useStageLabel } from "./issue-execution-banner";
import { SquadRelayTrack } from "./squad-relay-track";
import {
  ForkRetryDrawer,
  type ForkCheckpointMeta,
} from "./fork-retry-drawer";
import {
  computeLiveDurationMs,
  formatCompactDuration,
  LiveDurationText,
} from "./live-duration-text";
import type { LiveExecutionTraceState } from "./use-live-execution-trace";

interface ExecutionTracePanelProps {
  issueId: string;
  workspaceId: string;
  /** Optional issue identifier (e.g. MUL-248) shown in the usage breakdown dialog. */
  identifier?: string;
  trace: LiveExecutionTraceState;
  onSelectTask: (taskId: string | null) => void;
  /** Jumps and highlights the corresponding handoff comment in the issue timeline. */
  onJumpToComment?: (commentId: string) => void;
  /** Prefills the issue comment composer with a canonical @mention for quick guidance. */
  onPrefillComment?: (markdown: string) => void;
  /** Opens the interactive 3-column execution topology canvas dialog. */
  onOpenTopology?: () => void;
}

const ROLE_SLICE_BG = [
  "bg-skill-research",
  "bg-skill-engineering",
  "bg-skill-data",
  "bg-skill-operations",
  "bg-skill-quality",
  "bg-skill-other",
] as const;

function StepItemRow({
  item,
  onDrillDown,
}: {
  item: SemanticStageItem;
  onDrillDown: (seq: number) => void;
}) {
  const { t } = useT("issues");
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md border px-2 py-1 text-micro",
        item.status === "running"
          ? "border-info/40 bg-info/10 text-foreground"
          : item.status === "error"
            ? "border-destructive/40 bg-destructive/5 text-destructive-foreground"
            : "border-border/70 bg-muted/35 text-muted-foreground",
      )}
    >
      <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-1.5">
        {item.status === "running" ? (
          <span className="size-1.5 shrink-0 rounded-full bg-info motion-safe:animate-pulse" />
        ) : item.status === "error" ? (
          <CircleAlert className="size-3 shrink-0 text-destructive" />
        ) : (
          <Check className="size-3 shrink-0 text-success" />
        )}
        <span className="min-w-0 whitespace-pre-wrap font-mono text-micro">{item.label}</span>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {item.durationMs !== undefined && item.durationMs > 0 && (
          <span className="font-mono text-micro tabular-nums text-muted-foreground">
            {formatCompactDuration(item.durationMs)}
          </span>
        )}
        <button
          type="button"
          onClick={() => onDrillDown(item.seq)}
          className="inline-flex items-center gap-0.5 font-medium text-info hover:underline"
        >
          {t(($) => $.execution_trace.locate_log)}
          <ExternalLink className="size-2.5" />
        </button>
      </div>
    </div>
  );
}

function matchCheckpointForStage(
  stage: SemanticStage,
  checkpoints: readonly TaskCheckpoint[],
): TaskCheckpoint | null {
  if (checkpoints.length === 0) return null;
  let matched: TaskCheckpoint | null = null;
  if (stage.keyItems.length > 0) {
    let minSeq = stage.keyItems[0]!.seq;
    let maxSeq = stage.keyItems[0]!.seq;
    for (const item of stage.keyItems) {
      if (item.seq < minSeq) minSeq = item.seq;
      if (item.seq > maxSeq) maxSeq = item.seq;
    }
    for (const cp of checkpoints) {
      if (cp.seq >= minSeq && cp.seq <= maxSeq) {
        matched = cp;
      }
    }
    if (matched) return matched;
  }
  for (const cp of checkpoints) {
    if (cp.stage_kind === stage.kind) {
      matched = cp;
    }
  }
  return matched;
}

function StageCard({
  stage,
  index,
  defaultExpanded,
  checkpoint,
  onDrillDown,
  onForkCheckpoint,
}: {
  stage: SemanticStage;
  index: number;
  defaultExpanded: boolean;
  checkpoint?: TaskCheckpoint | null;
  onDrillDown: (seq: number) => void;
  onForkCheckpoint?: (checkpoint: TaskCheckpoint) => void;
}) {
  const { t } = useT("issues");
  const title = useStageLabel(stage);
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const expanded = manualOpen ?? defaultExpanded;
  const hasDetail = stage.keyItems.length > 0 || stage.files.length > 0;

  const metaParts: string[] = [];
  if (stage.readCount > 0) {
    metaParts.push(
      t(($) => $.execution_trace.stat_reads, { count: stage.readCount }),
    );
  }
  if (stage.files.length > 0 && stage.writeCount > 0) {
    metaParts.push(
      t(($) => $.execution_trace.stat_files, { count: stage.files.length }),
    );
  } else if (stage.writeCount > 0) {
    metaParts.push(
      t(($) => $.execution_trace.stat_edits, { count: stage.writeCount }),
    );
  }
  if (stage.commandCount > 0) {
    metaParts.push(
      t(($) => $.execution_trace.stat_commands, { count: stage.commandCount }),
    );
  }

  return (
    <div
      className={cn(
        "border-l-2 pl-2.5 py-1.5 transition-colors",
        stage.status === "active"
          ? "rounded-r-lg border-l-info bg-info/5 pr-2"
          : stage.status === "failed"
            ? "rounded-r-lg border-l-destructive bg-destructive/5 pr-2"
            : stage.status === "done"
              ? "border-l-success/75 pr-1"
              : "border-l-border/80 pr-1 opacity-75",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <button
          type="button"
          disabled={!hasDetail}
          aria-expanded={hasDetail ? expanded : undefined}
          onClick={(e) => {
            if (e.detail > 1) return;
            setManualOpen((prev) => !(prev ?? defaultExpanded));
          }}
          onDoubleClick={(e) => {
            if (e.detail > 1) return;
            setManualOpen((prev) => !(prev ?? defaultExpanded));
          }}
          className={cn(
            "flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-left",
            hasDetail ? "cursor-pointer" : "cursor-default",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {stage.status === "done" ? (
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
                <Check className="size-2.5 stroke-[3]" />
              </span>
            ) : stage.status === "active" ? (
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-info/15">
                <span className="size-2 rounded-full bg-info motion-safe:animate-pulse" />
              </span>
            ) : stage.status === "failed" ? (
              <XCircle className="size-4 shrink-0 text-destructive" />
            ) : (
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/50 text-micro text-muted-foreground">
                {index + 1}
              </span>
            )}
            <span
              className={cn(
                "text-caption font-medium",
                stage.status === "active"
                  ? "text-info"
                  : stage.status === "pending"
                    ? "text-muted-foreground"
                    : "text-foreground",
              )}
            >
              {index + 1}. {title}
            </span>
          </div>

          <div className="ml-auto flex min-w-0 items-center gap-1.5 text-micro text-muted-foreground">
            {metaParts.length > 0 && (
              <span>{metaParts.join(" · ")}</span>
            )}
            {stage.durationMs > 0 && (
              <span className="shrink-0 font-mono tabular-nums">
                {formatCompactDuration(stage.durationMs)}
              </span>
            )}
            {hasDetail && (
              <ChevronRight
                className={cn(
                  "size-3 shrink-0 transition-transform",
                  expanded && "rotate-90",
                )}
              />
            )}
          </div>
        </button>

        {checkpoint && onForkCheckpoint && (
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-micro text-muted-foreground">
              {checkpoint.status === "available" && checkpoint.git_snapshot_sha
                ? checkpoint.git_snapshot_sha.slice(0, 7)
                : t(($) => $.execution_trace.fork_checkpoint_badge, {
                    seq: checkpoint.seq,
                  })}
            </span>
            <button
              type="button"
              onClick={() => onForkCheckpoint(checkpoint)}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-micro font-medium text-muted-foreground transition-colors hover:border-info/40 hover:bg-info/10 hover:text-info"
            >
              <GitFork className="size-2.5" aria-hidden="true" />
              <span>{t(($) => $.execution_trace.fork_from_stage)}</span>
            </button>
          </div>
        )}
      </div>

      {expanded && hasDetail && (
        <div className="mt-1.5 space-y-1.5 pl-6">
          {stage.files.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {stage.files.slice(0, 5).map((file) => (
                <span
                  key={file}
                  className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-micro text-muted-foreground"
                >
                  {file}
                </span>
              ))}
              {stage.files.length > 5 && (
                <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-micro text-muted-foreground">
                  +{stage.files.length - 5}
                </span>
              )}
            </div>
          )}
          {stage.keyItems.length > 0 && (
            <div className="space-y-1">
              {stage.keyItems.map((item) => (
                <StepItemRow
                  key={item.seq}
                  item={item}
                  onDrillDown={onDrillDown}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function FocusedRunMicroSteps({
  traceModel,
  loading,
  onDrillDown,
}: {
  traceModel: SingleRunTraceModel | null;
  loading: boolean;
  onDrillDown: (seq: number) => void;
}) {
  const { t } = useT("issues");
  if (loading && (!traceModel || traceModel.totalRawSteps === 0)) {
    return (
      <div className="flex items-center gap-2 py-2 text-micro text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        <span>{t(($) => $.execution_trace.loading_steps)}</span>
      </div>
    );
  }
  if (!traceModel || traceModel.totalRawSteps === 0) {
    return (
      <p className="py-1 text-micro text-muted-foreground">
        {t(($) => $.execution_trace.no_steps_yet)}
      </p>
    );
  }

  // Gather the most informative steps from active or populated stages for compact inline display.
  const activeStage = traceModel.stages[traceModel.activeStageIndex];
  const candidateItems =
    activeStage && activeStage.keyItems.length > 0
      ? activeStage.keyItems
      : traceModel.stages.flatMap((s) => s.keyItems).slice(-4);
  const touchedFiles = [
    ...new Set(traceModel.stages.flatMap((s) => s.files)),
  ].slice(0, 4);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-micro text-muted-foreground">
        <span>
          {t(($) => $.execution_trace.folded_raw_events, {
            count: traceModel.totalRawSteps,
          })}
        </span>
        {traceModel.currentAction.label && (
          <span className="whitespace-pre-wrap font-mono text-micro text-info">
            {traceModel.currentAction.label}
          </span>
        )}
      </div>

      {touchedFiles.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {touchedFiles.map((file) => (
            <span
              key={file}
              className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-micro text-muted-foreground"
            >
              {file}
            </span>
          ))}
        </div>
      )}

      {candidateItems.length > 0 && (
        <div className="space-y-1">
          {candidateItems.slice(-4).map((item) => (
            <StepItemRow key={item.seq} item={item} onDrillDown={onDrillDown} />
          ))}
        </div>
      )}
    </div>
  );
}

function StallWarningCard({
  stall,
  onLocateLastLog,
  onStop,
  guideLabel,
  onGuide,
}: {
  stall: ExecutionStallState;
  onLocateLastLog: () => void;
  onStop: () => void;
  guideLabel?: string;
  onGuide?: () => void;
}) {
  const { t } = useT("issues");
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-xl border border-warning/50 bg-warning/10 p-2.5 text-micro text-warning-foreground"
    >
      <div className="flex items-start gap-2">
        <Clock className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0">
          <div className="font-semibold">
            <LiveDurationText
              activeStartedAtMs={
                stall.lastActivityMs !== undefined
                  ? [stall.lastActivityMs]
                  : undefined
              }
              fallbackMs={stall.silentMs}
              render={(duration) =>
                t(($) => $.execution_trace.stall_title, { duration })
              }
            />
          </div>
          <div className="mt-0.5 leading-snug text-warning-foreground">
            {t(($) => $.execution_trace.stall_description)}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-5">
        <button
          type="button"
          onClick={onLocateLastLog}
          className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-background/85 px-2 py-0.5 text-micro font-medium text-foreground transition-colors hover:bg-background"
        >
          {t(($) => $.execution_trace.stall_locate_last)}
          <ExternalLink className="size-2.5" />
        </button>
        {onGuide && guideLabel && (
          <button
            type="button"
            onClick={onGuide}
            className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-background/85 px-2 py-0.5 text-micro font-medium text-foreground transition-colors hover:bg-background"
          >
            <MessageSquarePlus className="size-2.5" />
            {guideLabel}
          </button>
        )}
        <button
          type="button"
          onClick={onStop}
          className="inline-flex items-center gap-1 rounded-md border border-destructive/35 bg-background/85 px-2 py-0.5 text-micro font-medium text-destructive transition-colors hover:bg-background"
        >
          <Square className="size-2.5" />
          {t(($) => $.execution_trace.stop_run)}
        </button>
      </div>
    </div>
  );
}

function SquadTurnRow({
  turn,
  isFocused,
  isExpanded,
  traceModel,
  loadingMessages,
  runtimeLabel,
  retrying,
  onSelect,
  onDrillDown,
  onRetry,
  onJumpToComment,
}: {
  turn: SquadTurn;
  isFocused: boolean;
  isExpanded: boolean;
  traceModel: SingleRunTraceModel | null;
  loadingMessages: boolean;
  runtimeLabel: string | null;
  retrying: boolean;
  onSelect: () => void;
  onDrillDown: (seq: number) => void;
  onRetry: (taskId: string) => void;
  onJumpToComment?: (commentId: string) => void;
}) {
  const { t } = useT("issues");
  const { t: tAgents } = useT("agents");
  const diagnosticLabel = useFailureLabel(
    turn.task.failure_diagnostic_summary,
    turn.task.failure_reason,
  );
  const terminalReason =
    turn.task.status === "failed"
      ? (turn.task.failure_diagnostic_summary ||
        turn.task.failure_reason === "agent_error.model_not_found_or_unavailable"
          ? diagnosticLabel
          : failureReasonLabel(turn.task.failure_reason, tAgents))
      : turn.task.status === "cancelled"
        ? cancelReasonLabel(turn.task, tAgents)
        : null;
  const canRetry =
    turn.task.status === "failed" || turn.task.status === "cancelled";
  const { commitRefs, mustFixItems, commentId } = turn.handoff;

  return (
    <div
      className={cn(
        "rounded-lg border transition-colors",
        isFocused
          ? "border-info/45 bg-info/5"
          : turn.status === "returned"
            ? "border-warning/50 bg-warning/5"
            : turn.status === "failed"
              ? "border-destructive/45 bg-destructive/5"
              : "border-border bg-card",
      )}
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={(e) => {
          if (e.detail > 1) return;
          onSelect();
        }}
        onDoubleClick={(e) => {
          if (e.detail > 1) return;
          onSelect();
        }}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ActorAvatar actorType="agent" actorId={turn.agentId} size="xs" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  "text-caption font-semibold",
                  isFocused ? "text-info" : "text-foreground",
                )}
              >
                {t(($) => $.execution_trace.turn_label, {
                  number: turn.turnNumber,
                  role: turn.roleLabel,
                })}
              </span>
              {turn.isRework && (
                <span className="rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-micro font-medium text-warning-foreground">
                  {t(($) => $.execution_trace.rework_badge, { round: turn.round })}
                </span>
              )}
              {commitRefs[0] && (
                <span className="inline-flex items-center gap-0.5 rounded border border-border bg-muted/60 px-1 py-0.5 font-mono text-micro text-muted-foreground">
                  <GitCommitHorizontal className="size-2.5" />
                  {commitRefs[0]}
                </span>
              )}
              {mustFixItems.length > 0 && (
                <span className="rounded-full border border-warning/45 bg-warning/15 px-1.5 py-0.5 text-micro font-medium text-warning-foreground">
                  {t(($) => $.execution_trace.must_fix_count, {
                    count: mustFixItems.length,
                  })}
                </span>
              )}
            </div>
            {(terminalReason || turn.summaryText) && !isExpanded && (
              <div className="mt-0.5 text-micro text-muted-foreground">
                {terminalReason ?? turn.summaryText}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-micro">
          {turn.status === "active" ? (
            <span className="inline-flex items-center gap-1 font-medium text-info">
              <span className="size-1.5 rounded-full bg-info animate-pulse" />
              <LiveDurationText
                activeStartedAtMs={
                  turn.startedAtMs !== undefined ? [turn.startedAtMs] : undefined
                }
                fallbackMs={turn.durationMs}
                className="font-mono tabular-nums"
              />
            </span>
          ) : turn.status === "returned" ? (
            <span className="inline-flex items-center gap-0.5 font-medium text-warning-foreground">
              <Undo2 className="size-3" />
              <span className="font-mono tabular-nums">
                {formatCompactDuration(turn.durationMs)}
              </span>
            </span>
          ) : turn.status === "needs_retest" ? (
            <span className="inline-flex items-center gap-0.5 font-medium text-info">
              <RotateCcw className="size-3" />
              <span className="font-mono tabular-nums">
                {formatCompactDuration(turn.durationMs)}
              </span>
            </span>
          ) : turn.status === "failed" ? (
            <XCircle className="size-3.5 text-destructive" />
          ) : (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Check className="size-3 text-success" />
              <span className="font-mono tabular-nums">
                {formatCompactDuration(turn.durationMs)}
              </span>
            </span>
          )}
          <ChevronRight
            className={cn(
              "size-3 text-muted-foreground transition-transform",
              isExpanded && "rotate-90",
            )}
          />
        </div>
      </button>

      {isExpanded && (
        <div className="space-y-2 border-t border-border/60 px-2.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-muted-foreground">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span>{turn.agentName}</span>
              {runtimeLabel && (
                <>
                  <span>·</span>
                  <span>{runtimeLabel}</span>
                </>
              )}
              {turn.task.branch_name && (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-0.5 font-mono">
                    <GitBranch className="size-3 shrink-0" />
                    {turn.task.branch_name}
                  </span>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {commentId && onJumpToComment && (
                <button
                  type="button"
                  onClick={() => onJumpToComment(commentId)}
                  className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-micro font-medium text-foreground transition-colors hover:bg-accent"
                >
                  <MessageSquare className="size-2.5" />
                  {t(($) => $.execution_trace.jump_to_comment)}
                </button>
              )}
              {canRetry && (
                <button
                  type="button"
                  disabled={retrying}
                  onClick={() => onRetry(turn.task.id)}
                  className="inline-flex items-center gap-1 rounded border border-info/40 bg-info/10 px-1.5 py-0.5 text-micro font-medium text-info transition-colors hover:bg-info/15 disabled:opacity-50"
                >
                  {retrying ? (
                    <Loader2 className="size-2.5 animate-spin" />
                  ) : (
                    <RotateCcw className="size-2.5" />
                  )}
                  {t(($) => $.execution_trace.retry_turn)}
                </button>
              )}
            </div>
          </div>

          {mustFixItems.length > 0 && (
            <div className="space-y-1 rounded-md border border-warning/40 bg-warning/10 p-2 text-micro text-warning-foreground">
              <div className="font-semibold">
                {t(($) => $.execution_trace.must_fix_heading)}
              </div>
              <ul className="space-y-0.5 pl-3.5 text-micro leading-snug list-disc">
                {mustFixItems.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {terminalReason && (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1 text-micro text-destructive-foreground">
              {terminalReason}
            </div>
          )}
          <FocusedRunMicroSteps
            traceModel={traceModel}
            loading={loadingMessages}
            onDrillDown={onDrillDown}
          />
        </div>
      )}
    </div>
  );
}

function SquadTimeBreakdown({
  relay,
  onSelectTask,
}: {
  relay: SquadRelayModel;
  onSelectTask: (taskId: string) => void;
}) {
  const { t } = useT("issues");
  const hasActive = relay.activeStartedAtMs.length > 0;
  const liveNowMs = useSharedSecondNow(hasActive);
  const totalDurationMs = computeLiveDurationMs(
    relay.completedDurationMs,
    relay.activeStartedAtMs,
    liveNowMs,
    relay.totalDurationMs,
  );
  if (relay.roleTimeSlices.length === 0 || totalDurationMs <= 0) {
    return null;
  }

  const denominator = totalDurationMs > 0 ? totalDurationMs : 1;
  const slices = hasActive
    ? relay.roleTimeSlices.map((slice) => {
        const durationMs = computeLiveDurationMs(
          slice.completedDurationMs,
          slice.activeStartedAtMs,
          liveNowMs,
          slice.durationMs,
        );
        return {
          ...slice,
          durationMs,
          percentage: Math.max(4, Math.round((durationMs / denominator) * 100)),
        };
      })
    : relay.roleTimeSlices;

  return (
    <div className="rounded-xl border border-border bg-card p-2.5">
      <div className="flex items-center justify-between text-micro font-medium text-muted-foreground">
        <span>{t(($) => $.execution_trace.squad_time_breakdown)}</span>
        <span className="font-mono tabular-nums">
          {formatCompactDuration(totalDurationMs)}
        </span>
      </div>
      <div className="mt-2 flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
        {slices.map((slice) => (
          <button
            key={slice.id}
            type="button"
            disabled={!slice.latestTaskId}
            onClick={() => slice.latestTaskId && onSelectTask(slice.latestTaskId)}
            style={{ width: `${slice.percentage}%` }}
            title={`${slice.label} · ${formatCompactDuration(slice.durationMs)}`}
            className={cn(
              "h-full rounded-[2px] transition-opacity hover:opacity-80",
              ROLE_SLICE_BG[slice.colorIndex % ROLE_SLICE_BG.length],
              slice.latestTaskId ? "cursor-pointer" : "cursor-default",
            )}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-micro text-muted-foreground">
        {slices.map((slice) => (
          <span key={slice.id} className="inline-flex min-w-0 items-center gap-1">
            <span
              className={cn(
                "size-2 shrink-0 rounded-[2px]",
                ROLE_SLICE_BG[slice.colorIndex % ROLE_SLICE_BG.length],
              )}
            />
            <span>{slice.label}</span>
            <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
              {formatCompactDuration(slice.durationMs)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Right-sidebar Live Execution Trajectory panel (Scheme C).
 * Automatically adapts between single-agent semantic stages and AI-squad
 * multi-role relay + rework visualization while sharing one step engine.
 */
export function ExecutionTracePanel({
  issueId,
  workspaceId,
  identifier,
  trace,
  onSelectTask,
  onJumpToComment,
  onPrefillComment,
  onOpenTopology,
}: ExecutionTracePanelProps) {
  const { t } = useT("issues");
  const { t: tAgents } = useT("agents");
  useCustomPricingStore((s) => s.pricings);

  const taskStatusText = useCallback(
    (status: AgentTask["status"]): string => {
      switch (status) {
        case "queued":
          return t(($) => $.execution_log.status_queued);
        case "dispatched":
          return t(($) => $.execution_log.status_dispatched);
        case "waiting_local_directory":
          return t(($) => $.execution_log.status_waiting_local_directory);
        case "running":
          return t(($) => $.execution_log.status_running);
        case "completed":
          return t(($) => $.execution_log.status_completed);
        case "failed":
          return t(($) => $.execution_log.status_failed);
        case "cancelled":
          return t(($) => $.execution_log.status_cancelled);
        default:
          return status;
      }
    },
    [t],
  );

  const {
    tasks,
    agents,
    focusTask,
    focusAgent,
    focusRuntime,
    focusItems,
    focusCheckpoints = [],
    singleRunTrace,
    squadRelay,
    stall,
    nowMs,
    loadingFocusMessages,
  } = trace;

  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptSeq, setTranscriptSeq] = useState<number | null>(null);
  const [usageDialogOpen, setUsageDialogOpen] = useState(false);
  const [knowledgeDialogOpen, setKnowledgeDialogOpen] = useState(false);
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);
  const [forkSourceTask, setForkSourceTask] = useState<AgentTask | null>(null);
  const [forkCheckpoint, setForkCheckpoint] =
    useState<ForkCheckpointMeta | null>(null);
  const [collapsedTurnTaskId, setCollapsedTurnTaskId] = useState<string | null>(
    null,
  );

  const handleSelectTaskAndExpand = useCallback(
    (taskId: string) => {
      setCollapsedTurnTaskId(null);
      onSelectTask(taskId);
    },
    [onSelectTask],
  );

  const handleToggleSquadTurn = useCallback(
    (taskId: string) => {
      if (focusTask?.id === taskId) {
        setCollapsedTurnTaskId((prev) => (prev === taskId ? null : taskId));
        return;
      }
      setCollapsedTurnTaskId(null);
      onSelectTask(taskId);
    },
    [focusTask?.id, onSelectTask],
  );

  const triggerText = useTriggerText(
    focusTask ??
      ({
        id: "",
        agent_id: "",
        runtime_id: "",
        issue_id: issueId,
        status: "queued",
        priority: 0,
        dispatched_at: null,
        started_at: null,
        completed_at: null,
        result: null,
        error: null,
        created_at: "",
      } satisfies AgentTask),
  );

  const usageSummary = summarizeTaskUsageAcross(tasks.map((task) => task.usage));

  const handleOpenTranscript = useCallback((seq: number | null = null) => {
    setTranscriptSeq(seq);
    setTranscriptOpen(true);
  }, []);

  const handleSeekTimelineOffset = useCallback(
    (offsetMs: number) => {
      if (!focusTask || focusItems.length === 0) {
        handleOpenTranscript(null);
        return;
      }
      const startIso = focusTask.started_at ?? focusTask.dispatched_at ?? focusTask.created_at;
      const runStartMs = startIso ? Date.parse(startIso) : Number.NaN;
      if (!Number.isFinite(runStartMs)) {
        handleOpenTranscript(focusItems[0]?.seq ?? null);
        return;
      }
      const targetMs = runStartMs + offsetMs;
      let bestSeq: number | null = focusItems[0]?.seq ?? null;
      let bestDist = Infinity;
      for (const item of focusItems) {
        const at = item.created_at ? Date.parse(item.created_at) : Number.NaN;
        if (!Number.isFinite(at)) continue;
        const dist = Math.abs(at - targetMs);
        if (dist < bestDist) {
          bestDist = dist;
          bestSeq = item.seq;
        }
      }
      handleOpenTranscript(bestSeq);
    },
    [focusItems, focusTask, handleOpenTranscript],
  );

  const handleStopFocusTask = useCallback(async () => {
    if (!focusTask || stopping) return;
    setStopping(true);
    try {
      await api.cancelTask(issueId, focusTask.id, { workspaceId });
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : t(($) => $.execution_log.cancel_failed),
      );
    } finally {
      setStopping(false);
    }
  }, [focusTask, issueId, stopping, t, workspaceId]);

  const handleRetryTask = useCallback(
    async (taskId: string) => {
      if (retryingTaskId) return;
      setRetryingTaskId(taskId);
      try {
        await api.rerunIssue(issueId, taskId, { workspaceId });
      } catch (e) {
        toast.error(
          dispatchReasonCode(e) === "invocation_not_allowed"
            ? t(($) => $.execution_log.retry_blocked)
            : e instanceof Error
              ? e.message
              : t(($) => $.execution_log.retry_failed),
        );
      } finally {
        setRetryingTaskId(null);
      }
    },
    [issueId, retryingTaskId, t, workspaceId],
  );

  const handleIntervene = useCallback(() => {
    if (!onPrefillComment) return;
    if (squadRelay) {
      const md = buildCorrectionMentionMarkdown(
        squadRelay.leaderId,
        squadRelay.leaderName,
      );
      onPrefillComment(md);
      return;
    }
    if (focusTask) {
      const md = buildCorrectionMentionMarkdown(
        focusTask.agent_id,
        focusAgent?.name ?? t(($) => $.execution_trace.agent_fallback),
      );
      onPrefillComment(md);
    }
  }, [focusAgent?.name, focusTask, onPrefillComment, squadRelay, t]);

  const focusDiagnostic = useFailureLabel(
    focusTask?.failure_diagnostic_summary,
    focusTask?.failure_reason,
  );

  const orderedRuns = useMemo(
    () =>
      [...tasks].sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
      ),
    [tasks],
  );
  const focusRunNumber = useMemo(() => {
    if (!focusTask) return 1;
    const chronoIdx = [...tasks]
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .findIndex((item) => item.id === focusTask.id);
    return chronoIdx >= 0 ? chronoIdx + 1 : 1;
  }, [focusTask, tasks]);
  const agentNameById = useMemo(
    () => new Map(agents.map((a) => [a.id, a.name])),
    [agents],
  );

  if (!focusTask) {
    return (
      <div className="rounded-xl border border-dashed border-border p-4 text-center text-caption text-muted-foreground">
        {t(($) => $.execution_trace.empty)}
      </div>
    );
  }

  const focusIsActive = isActiveTaskStatus(focusTask.status);
  const focusCanRetry =
    focusTask.status === "failed" || focusTask.status === "cancelled";
  const runtimeLabel = focusRuntime ? runtimeDisplayName(focusRuntime) : null;
  const skippedRoles = squadRelay ? squadRelay.skippedRoles : [];
  const upcomingRoles = squadRelay
    ? squadRelay.roles.filter(
        (r) => r.status === "upcoming" || r.status === "needs_retest",
      )
    : [];

  const focusTerminalReason =
    focusTask.status === "failed"
      ? (focusTask.failure_diagnostic_summary ||
        focusTask.failure_reason === "agent_error.model_not_found_or_unavailable"
          ? focusDiagnostic
          : failureReasonLabel(focusTask.failure_reason, tAgents))
      : focusTask.status === "cancelled"
        ? cancelReasonLabel(focusTask, tAgents)
        : null;

  return (
    <div className="@container/trace @container/execution-log flex min-w-0 flex-col gap-3 wrap-anywhere">
      {/* Unified Run Switcher + Spend Pill (replaces duplicate ExecutionLogSection in Properties) */}
      <div className="group/execution-log-row flex items-center justify-between gap-2">
        <span className="sr-only">
          {taskStatusText(focusTask.status)}
          {focusTerminalReason ? ` · ${focusTerminalReason}` : ""}
        </span>
        {orderedRuns.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-micro font-medium text-foreground transition-colors hover:bg-muted/70"
                />
              }
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  focusIsActive
                    ? "bg-info motion-safe:animate-pulse"
                    : focusTask.status === "failed"
                      ? "bg-destructive"
                      : focusTask.status === "completed"
                        ? "bg-success"
                        : "bg-muted-foreground",
                )}
              />
              <span className="truncate">
                #{focusRunNumber} · {focusAgent?.name ?? t(($) => $.execution_trace.agent_fallback)}
              </span>
              {focusTask.forked_from_task_id && (
                <GitFork className="size-3 shrink-0 text-info" />
              )}
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              {orderedRuns.map((run) => {
                const isSelected = run.id === focusTask.id;
                const runAgentName =
                  agentNameById.get(run.agent_id) ??
                  t(($) => $.execution_trace.agent_fallback);
                const runStatusText = taskStatusText(run.status);
                return (
                  <DropdownMenuItem
                    key={run.id}
                    onClick={() => handleSelectTaskAndExpand(run.id)}
                    className={cn(
                      "flex items-center justify-between gap-2 text-caption",
                      isSelected && "bg-accent/60 font-medium",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          isActiveTaskStatus(run.status)
                            ? "bg-info"
                            : run.status === "failed"
                              ? "bg-destructive"
                              : run.status === "completed"
                                ? "bg-success"
                                : "bg-muted-foreground",
                        )}
                      />
                      <span className="truncate">{runAgentName}</span>
                    </span>
                    <span className="shrink-0 font-mono text-micro text-muted-foreground">
                      {runStatusText}
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <div className="flex min-w-0 items-center gap-1.5 text-micro font-medium text-muted-foreground">
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                focusIsActive
                  ? "bg-info motion-safe:animate-pulse"
                  : focusTask.status === "failed"
                    ? "bg-destructive"
                    : focusTask.status === "completed"
                      ? "bg-success"
                      : "bg-muted-foreground",
              )}
            />
            <span className="truncate text-foreground">
              {focusAgent?.name ?? t(($) => $.execution_trace.agent_fallback)}
            </span>
            {focusRuntime && (
              <span className="text-muted-foreground">
                · {runtimeLabel}
              </span>
            )}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          {usageSummary && (
            <button
              type="button"
              onClick={() => setUsageDialogOpen(true)}
              className="rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-micro tabular-nums text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
              title={t(($) => $.execution_log.usage_total_tooltip)}
            >
              {usageSummary.cost > 0
                ? formatUsd(usageSummary.cost)
                : formatTokens(usageSummary.tokens)}
            </button>
          )}
          <span className="font-mono text-micro tabular-nums text-muted-foreground">
            {squadRelay ? (
              <LiveDurationText
                completedMs={squadRelay.completedDurationMs}
                activeStartedAtMs={squadRelay.activeStartedAtMs}
                fallbackMs={squadRelay.totalDurationMs}
              />
            ) : focusIsActive ? (
              <LiveElapsedTimer
                startedAt={focusTask.started_at ?? focusTask.dispatched_at ?? focusTask.created_at}
                completedAt={focusTask.completed_at}
                active
              />
            ) : (
              formatCompactDuration(taskDurationMs(focusTask, nowMs))
            )}
          </span>
        </div>
      </div>
      {/* Mode 1: AI Squad relay + nested active member steps */}
      {squadRelay ? (
        <>
          <SquadRelayTrack
            relay={squadRelay}
            runtime={focusRuntime}
            selectedTaskId={focusTask.id}
            onSelectTask={handleSelectTaskAndExpand}
            onForkTask={(taskId) => {
              const target = tasks.find((item) => item.id === taskId) ?? focusTask;
              setForkCheckpoint(null);
              setForkSourceTask(target);
            }}
            onInterveneLead={onPrefillComment ? handleIntervene : undefined}
            onOpenTopology={onOpenTopology}
          />

          {stall && (
            <StallWarningCard
              stall={stall}
              onLocateLastLog={() => handleOpenTranscript(stall.lastSeq)}
              onStop={() => setConfirmStopOpen(true)}
              guideLabel={
                squadRelay
                  ? t(($) => $.execution_trace.guide_lead_short)
                  : t(($) => $.execution_trace.guide_agent_short)
              }
              onGuide={onPrefillComment ? handleIntervene : undefined}
            />
          )}

          <div className="space-y-1.5">
            {skippedRoles.map((skipped) => (
              <div
                key={skipped.agentId}
                className="flex items-start justify-between gap-2 rounded-lg border border-dashed border-border bg-muted/35 px-2.5 py-1.5 text-micro text-muted-foreground"
              >
                <div className="flex min-w-0 items-start gap-1.5">
                  <SkipForward className="mt-0.5 size-3 shrink-0" />
                  <div className="min-w-0">
                    <span className="font-medium text-foreground">
                      {t(($) => $.execution_trace.skipped_role_title, {
                        role: skipped.roleLabel,
                      })}
                    </span>
                    {skipped.reason && (
                      <div className="mt-0.5 text-micro text-muted-foreground">
                        {skipped.reason}
                      </div>
                    )}
                  </div>
                </div>
                {skipped.commentId && onJumpToComment && (
                  <button
                    type="button"
                    onClick={() => onJumpToComment(skipped.commentId!)}
                    className="inline-flex shrink-0 items-center gap-0.5 text-micro font-medium text-info hover:underline"
                  >
                    {t(($) => $.execution_trace.jump_to_comment)}
                  </button>
                )}
              </div>
            ))}

            {squadRelay.turns.map((turn) => {
              const isFocused = turn.task.id === focusTask.id;
              const isExpanded = isFocused && collapsedTurnTaskId !== turn.task.id;
              return (
                <SquadTurnRow
                  key={turn.task.id}
                  turn={turn}
                  isFocused={isFocused}
                  isExpanded={isExpanded}
                  traceModel={isFocused ? singleRunTrace : null}
                  loadingMessages={isFocused ? loadingFocusMessages : false}
                  runtimeLabel={isFocused ? runtimeLabel : null}
                  retrying={retryingTaskId === turn.task.id}
                  onSelect={() => handleToggleSquadTurn(turn.task.id)}
                  onDrillDown={(seq) => handleOpenTranscript(seq)}
                  onRetry={(taskId) => void handleRetryTask(taskId)}
                  onJumpToComment={onJumpToComment}
                />
              );
            })}

            {upcomingRoles.length > 0 && (
              <div className="flex items-center gap-1.5 rounded-lg border border-dashed border-border/80 bg-muted/20 px-2.5 py-1.5 text-micro text-muted-foreground">
                <CircleDashed className="size-3 shrink-0" />
                <span>
                  {t(($) => $.execution_trace.upcoming_handoff, {
                    roles: upcomingRoles.map((r) => r.roleLabel).join(" → "),
                  })}
                </span>
              </div>
            )}
          </div>

          <SquadTimeBreakdown
            relay={squadRelay}
            onSelectTask={handleSelectTaskAndExpand}
          />
        </>
      ) : (
        /* Mode 2: Single-agent mini topology + semantic stages + dual-lane timeline */
        <>
          {/* Compact 3-node topology strip */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl border border-border bg-card px-2.5 py-2 text-micro">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-muted-foreground">
                {triggerText}
              </span>
              <ArrowRight className="size-3 shrink-0 text-faint-foreground" />
              <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-info/35 bg-info/10 px-1.5 py-0.5 font-medium text-info">
                <ActorAvatar actorType="agent" actorId={focusTask.agent_id} size="xs" />
                <span>
                  {focusAgent?.name ?? t(($) => $.execution_trace.agent_fallback)}
                </span>
                {focusAgent?.model && (
                  <span className="text-muted-foreground">· {focusAgent.model}</span>
                )}
              </span>
              {(runtimeLabel || focusTask.branch_name) && (
                <>
                  <ArrowRight className="size-3 shrink-0 text-faint-foreground" />
                  <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-success/30 bg-success/10 px-1.5 py-0.5 text-success">
                    {focusRuntime?.runtime_mode === "cloud" ? (
                      <Cloud className="size-3 shrink-0" />
                    ) : (
                      <Laptop className="size-3 shrink-0" />
                    )}
                    <span>
                      {runtimeLabel ?? focusTask.branch_name}
                    </span>
                  </span>
                </>
              )}
            </div>
            {onOpenTopology && (
              <button
                type="button"
                onClick={onOpenTopology}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-micro font-medium text-muted-foreground transition-colors hover:border-info/40 hover:bg-info/10 hover:text-info"
              >
                <Network className="size-3" />
                <span>{t(($) => $.execution_trace.topology_open_button)}</span>
                <ArrowUpRight className="size-2.5" />
              </button>
            )}
          </div>

          {stall && (
            <StallWarningCard
              stall={stall}
              onLocateLastLog={() => handleOpenTranscript(stall.lastSeq)}
              onStop={() => setConfirmStopOpen(true)}
              guideLabel={
                squadRelay
                  ? t(($) => $.execution_trace.guide_lead_short)
                  : t(($) => $.execution_trace.guide_agent_short)
              }
              onGuide={onPrefillComment ? handleIntervene : undefined}
            />
          )}

          {focusTerminalReason && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/35 bg-destructive/5 px-2.5 py-1.5 text-micro text-destructive-foreground">
              <span className="min-w-0">{focusTerminalReason}</span>
              {focusCanRetry && (
                <button
                  type="button"
                  disabled={retryingTaskId === focusTask.id}
                  onClick={() => void handleRetryTask(focusTask.id)}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-destructive/35 bg-background/85 px-1.5 py-0.5 text-micro font-medium text-destructive-foreground transition-colors hover:bg-background disabled:opacity-50"
                >
                  {retryingTaskId === focusTask.id ? (
                    <Loader2 className="size-2.5 animate-spin" />
                  ) : (
                    <RotateCcw className="size-2.5" />
                  )}
                  {t(($) => $.execution_trace.retry_turn)}
                </button>
              )}
            </div>
          )}

          {focusTask.status === "waiting_local_directory" && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-micro text-warning-foreground">
              {t(($) => $.execution_log.status_waiting_local_directory)}
            </div>
          )}

          {/* Semantic stage cards */}
          <div className="space-y-1.5">
            {loadingFocusMessages &&
            (!singleRunTrace || singleRunTrace.totalRawSteps === 0) ? (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-3 text-micro text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                <span>{t(($) => $.execution_trace.loading_steps)}</span>
              </div>
            ) : (
              singleRunTrace?.stages.map((stage, idx) => (
                <StageCard
                  key={stage.id}
                  stage={stage}
                  index={idx}
                  defaultExpanded={
                    stage.status === "active" || stage.status === "failed"
                  }
                  checkpoint={matchCheckpointForStage(stage, focusCheckpoints)}
                  onDrillDown={(seq) => handleOpenTranscript(seq)}
                  onForkCheckpoint={(cp) => {
                    setForkSourceTask(focusTask);
                    setForkCheckpoint({
                      id: cp.id,
                      seq: cp.seq,
                      label: cp.label || stage.kind,
                      gitSnapshotSha: cp.git_snapshot_sha,
                      status: cp.status,
                    });
                  }}
                />
              ))
            )}
          </div>

          {/* Reuse RunTimeline dual-lane breakdown when the run is long enough */}
          {singleRunTrace?.lanes &&
            singleRunTrace.lanes.totalMs >= 15_000 &&
            singleRunTrace.totalRawSteps >= 3 && (
              <div className="rounded-xl border border-border bg-card p-2.5">
                <div className="mb-1.5 flex items-center justify-between text-micro font-medium text-muted-foreground">
                  <span>{t(($) => $.execution_trace.time_distribution)}</span>
                  <span className="font-mono tabular-nums">
                    {isActiveTaskStatus(focusTask.status) ? (
                      <LiveElapsedTimer
                        startedAt={focusTask.started_at ?? focusTask.dispatched_at ?? focusTask.created_at}
                        completedAt={focusTask.completed_at}
                        active
                      />
                    ) : (
                      formatCompactDuration(taskDurationMs(focusTask, nowMs))
                    )}
                  </span>
                </div>
                <RunTimeline
                  compact
                  lanes={singleRunTrace.lanes}
                  onSeek={handleSeekTimelineOffset}
                />
              </div>
            )}
        </>
      )}

      {/* Privacy-safe branch / workdir metadata + state-driven primary action & overflow menu */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-2.5">
        {(focusTask.branch_name || focusTask.relative_work_dir) && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-micro text-muted-foreground">
            {focusTask.relative_work_dir && (
              <span className="inline-flex items-center gap-1">
                <Folder className="size-3 shrink-0 text-faint-foreground" />
                <span>{focusTask.relative_work_dir}</span>
              </span>
            )}
            {focusTask.branch_name && (
              <span className="inline-flex items-center gap-1">
                <GitBranch className="size-3 shrink-0 text-faint-foreground" />
                <span>{focusTask.branch_name}</span>
              </span>
            )}
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {focusCanRetry ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleOpenTranscript(null)}
                className="h-7 gap-1 px-2.5 text-micro text-muted-foreground hover:text-foreground"
              >
                {t(($) => $.execution_trace.open_full_log)}
                <ExternalLink className="size-3" />
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={retryingTaskId === focusTask.id}
                onClick={() => void handleRetryTask(focusTask.id)}
                className="h-7 gap-1 px-2.5 text-micro font-medium"
              >
                {retryingTaskId === focusTask.id ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <RotateCcw className="size-3" />
                )}
                {t(($) => $.execution_trace.retry_turn)}
              </Button>
            </>
          ) : (
            <>
              {focusIsActive ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={stopping}
                  onClick={() => setConfirmStopOpen(true)}
                  className="h-7 gap-1 px-2.5 text-micro"
                >
                  {stopping ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Square className="size-3" />
                  )}
                  {t(($) => $.execution_trace.stop_run)}
                </Button>
              ) : (
                <CodeReviewButton task={focusTask} workspaceId={workspaceId} compact />
              )}
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => handleOpenTranscript(null)}
                className="h-7 gap-1 px-2.5 text-micro font-medium"
              >
                {t(($) => $.execution_trace.open_full_log)}
                <ExternalLink className="size-3" />
              </Button>
            </>
          )}

          {/* Overflow menu always anchored rightmost: secondary & infrequent actions */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={tAgents(($) => $.transcript.more_actions)}
                  className="h-7 w-7 shrink-0 text-muted-foreground"
                />
              }
            >
              <MoreHorizontal className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem
                onClick={() => {
                  setForkCheckpoint(null);
                  setForkSourceTask(focusTask);
                }}
                className="gap-2 text-caption"
              >
                <GitFork className="size-3.5" />
                <span>{t(($) => $.execution_trace.fork_action)}</span>
              </DropdownMenuItem>
              {onPrefillComment && (
                <DropdownMenuItem onClick={handleIntervene} className="gap-2 text-caption">
                  <MessageSquarePlus className="size-3.5" />
                  <span>
                    {squadRelay
                      ? t(($) => $.execution_trace.guide_lead_short)
                      : t(($) => $.execution_trace.guide_agent_short)}
                  </span>
                </DropdownMenuItem>
              )}
              {workspaceId && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setKnowledgeDialogOpen(true)}
                    className="gap-2 text-caption"
                  >
                    <BookMarked className="size-3.5" />
                    <span>{t(($) => $.taskKnowledge.triggerLabel)}</span>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {workspaceId && knowledgeDialogOpen && (
        <Dialog open={knowledgeDialogOpen} onOpenChange={setKnowledgeDialogOpen}>
          <DialogContent
            className="sm:max-w-lg"
            showMaximizeButton={false}
            closeLabel={t(($) => $.taskKnowledge.closeDialog)}
          >
            <DialogHeader>
              <DialogTitle>{t(($) => $.taskKnowledge.title)}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <TaskKnowledgePanel
                workspaceId={workspaceId}
                issueId={issueId}
                taskId={focusTask.id}
                variant="embedded"
                defaultOpen
              />
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}

      {usageDialogOpen && (
        <IssueUsageDialog
          open={usageDialogOpen}
          onOpenChange={setUsageDialogOpen}
          tasks={tasks}
          identifier={identifier ?? ""}
        />
      )}

      {/* Shared full transcript modal (supports single-step initialSeq drill-down) */}
      {transcriptOpen && (
        <TranscriptButton
          task={focusTask}
          agentName={focusAgent?.name ?? ""}
          isLive={focusTask.status === "running"}
          title={t(($) => $.execution_log.transcript_tooltip)}
          headerSlot={
            workspaceId ? (
              <TaskKnowledgePanel
                workspaceId={workspaceId}
                issueId={issueId}
                taskId={focusTask.id}
                variant="inline"
              />
            ) : undefined
          }
          renderButton={false}
          open={transcriptOpen}
          initialSeq={transcriptSeq}
          onOpenChange={(open) => {
            setTranscriptOpen(open);
            if (!open) setTranscriptSeq(null);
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
          issueId={issueId}
          sourceTask={forkSourceTask}
          sourceLabel={
            focusAgent && forkSourceTask.id === focusTask.id
              ? focusAgent.name
              : undefined
          }
          agents={agents}
          issueTasks={tasks}
          checkpoint={forkCheckpoint}
          onForked={(created) => onSelectTask(created.id)}
        />
      )}

      <TerminateTaskConfirmDialog
        open={confirmStopOpen}
        onOpenChange={setConfirmStopOpen}
        onConfirm={() => void handleStopFocusTask()}
        showRunningNote={
          focusTask.status === "running" ||
          focusTask.status === "dispatched" ||
          focusTask.status === "waiting_local_directory"
        }
      />
    </div>
  );
}
