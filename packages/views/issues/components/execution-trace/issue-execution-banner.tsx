"use client";

import { AlertTriangle, ChevronRight, Clock, Sparkles } from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import { ActorAvatar } from "../../../common/actor-avatar";
import { formatDuration } from "../../../agents/components/agent-activity-hover-content";
import { useT } from "../../../i18n";
import { LiveElapsedTimer } from "../../../common/live-elapsed-timer";
import type { LiveExecutionTraceState } from "./use-live-execution-trace";
import { LiveDurationText } from "./live-duration-text";
import {
  isActiveTaskStatus,
  type SemanticStage,
  type SquadRoleNodeStatus,
} from "./build-execution-trace";

interface IssueExecutionBannerProps {
  trace: LiveExecutionTraceState;
  onOpenTrace: () => void;
  /** True when the live trace sidebar is already visible so the banner can collapse duplicate chrome. */
  tracePanelOpen?: boolean;
}

function roleDotClass(status: SquadRoleNodeStatus): string {
  switch (status) {
    case "done":
      return "bg-success";
    case "active":
      return "bg-info ring-2 ring-info/30 motion-safe:animate-pulse";
    case "returned":
      return "bg-warning";
    case "failed":
      return "bg-destructive";
    case "needs_retest":
      return "bg-info/50";
    case "skipped":
      return "bg-muted-foreground/30";
    default:
      return "bg-muted-foreground/25";
  }
}

export function useStageLabel(stage: SemanticStage | undefined): string {
  const { t } = useT("issues");
  if (!stage) return "";
  if (stage.customTitle) return stage.customTitle;
  switch (stage.kind) {
    case "explore":
      return t(($) => $.execution_trace.stage_explore);
    case "implement":
      return t(($) => $.execution_trace.stage_implement);
    case "verify":
      return t(($) => $.execution_trace.stage_verify);
    case "deliver":
      return t(($) => $.execution_trace.stage_deliver);
    default:
      return t(($) => $.execution_trace.stage_plan_fallback);
  }
}

/**
 * Compact one-line live progress strip docked above the issue body.
 * Self-hides when nothing is actively running and no squad escalation needs
 * attention, keeping settled issues completely quiet.
 */
export function IssueExecutionBanner({
  trace,
  onOpenTrace,
  tracePanelOpen = false,
}: IssueExecutionBannerProps) {
  const { t } = useT("issues");
  const {
    hasActiveTask,
    focusTask,
    focusAgent,
    singleRunTrace,
    squadRelay,
    stall,
    nowMs,
  } = trace;

  const activeStage = singleRunTrace
    ? singleRunTrace.stages[singleRunTrace.activeStageIndex]
    : undefined;
  const activeStageLabel = useStageLabel(activeStage);

  const showForAttention = squadRelay?.needsHumanAttention === true;
  if (!hasActiveTask && !showForAttention) return null;

  const actionPreview = singleRunTrace?.currentAction.label || "";
  const isWaitingDir = focusTask?.status === "waiting_local_directory";
  const isQueued =
    focusTask?.status === "queued" || focusTask?.status === "dispatched";

  // When the right-hand execution panel is already open and the run is healthy
  // (no stall, no waiting directory, no squad escalation), hide the top banner
  // so it never duplicates the sidebar or pushes issue content down.
  const hasUrgentAlert = showForAttention || !!stall || isWaitingDir;
  if (tracePanelOpen && !hasUrgentAlert) return null;

  // Squad banner variant
  if (squadRelay) {
    const activeTurn = squadRelay.activeTurn;
    const isWarning = squadRelay.needsHumanAttention || !!stall;

    return (
      <div className="shrink-0 border-b border-border/70 bg-background/80 px-4 py-2 md:px-8">
        <button
          type="button"
          onClick={onOpenTrace}
          className={cn(
            "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-left text-caption transition-colors",
            isWarning
              ? "border-warning/50 bg-warning/10 hover:bg-warning/15"
              : tracePanelOpen
                ? "border-border/70 bg-muted/30 hover:bg-muted/50"
                : "border-info/30 bg-info/5 hover:bg-info/10",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {stall ? (
              <Clock className="size-3.5 shrink-0 text-warning-foreground" />
            ) : squadRelay.needsHumanAttention ? (
              <AlertTriangle className="size-3.5 shrink-0 text-warning-foreground" />
            ) : (
              <span className="size-2 shrink-0 rounded-full bg-info motion-safe:animate-pulse" />
            )}
            <span className="shrink-0 font-semibold text-foreground">
              {squadRelay.squad.name}
            </span>
            {stall ? (
              <span className="shrink-0 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-micro font-medium text-warning-foreground">
                <LiveDurationText
                  activeStartedAtMs={
                    stall.lastActivityMs !== undefined
                      ? [stall.lastActivityMs]
                      : undefined
                  }
                  fallbackMs={stall.silentMs}
                  render={(duration) =>
                    t(($) => $.execution_trace.stall_badge, { duration })
                  }
                />
              </span>
            ) : (
              activeTurn?.isRework && (
                <span className="shrink-0 rounded-full border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-micro font-medium text-warning-foreground">
                  {t(($) => $.execution_trace.banner_rework_round, {
                    round: activeTurn.round,
                  })}
                </span>
              )
            )}
            <span className="min-w-0 truncate text-muted-foreground">
              {activeTurn
                ? actionPreview
                  ? t(($) => $.execution_trace.banner_squad_working_action, {
                      role: activeTurn.roleLabel,
                      action: actionPreview,
                    })
                  : t(($) => $.execution_trace.banner_squad_working, {
                      role: activeTurn.roleLabel,
                    })
                : t(($) => $.execution_trace.banner_attention_needed)}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {squadRelay.roles.length > 0 && (
              <div
                className="hidden items-center gap-1 sm:flex"
                aria-hidden="true"
              >
                {squadRelay.roles.slice(0, 7).map((role) => (
                  <span
                    key={role.agentId}
                    className={cn(
                      "size-2 rounded-full",
                      roleDotClass(role.status),
                    )}
                    title={role.roleLabel}
                  />
                ))}
              </div>
            )}
            <LiveDurationText
              completedMs={squadRelay.completedDurationMs}
              activeStartedAtMs={squadRelay.activeStartedAtMs}
              fallbackMs={squadRelay.totalDurationMs}
              className="font-mono text-micro font-medium tabular-nums text-info"
            />
            <span className="hidden items-center gap-0.5 text-micro font-medium text-foreground md:inline-flex">
              {t(($) => $.execution_trace.banner_view_trace)}
              <ChevronRight className="size-3" />
            </span>
          </div>
        </button>
      </div>
    );
  }

  // Single-agent banner variant
  if (!focusTask || !isActiveTaskStatus(focusTask.status)) return null;

  // Show elapsed wall-clock time for both running tasks and queued/waiting tasks
  // so the user always sees how long a run has been waiting or working.
  const elapsedText =
    focusTask.status === "running"
      ? formatDuration(
          focusTask.started_at ?? focusTask.dispatched_at ?? focusTask.created_at,
          nowMs,
        )
      : formatDuration(focusTask.created_at, nowMs);

  const stageStepText =
    singleRunTrace && activeStageLabel
      ? t(($) => $.execution_trace.banner_stage_progress, {
          current: singleRunTrace.activeStageIndex + 1,
          total: singleRunTrace.totalStageCount,
          stage: activeStageLabel,
        })
      : "";

  return (
    <div className="shrink-0 border-b border-border/70 bg-background/80 px-4 py-2 md:px-8">
      <button
        type="button"
        onClick={onOpenTrace}
        className={cn(
          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-left text-caption transition-colors",
          isWaitingDir || stall
            ? "border-warning/50 bg-warning/10 hover:bg-warning/15"
            : tracePanelOpen
              ? "border-border/70 bg-muted/30 hover:bg-muted/50"
              : "border-info/30 bg-info/5 hover:bg-info/10",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ActorAvatar actorType="agent" actorId={focusTask.agent_id} size="xs" />
          <span className="shrink-0 font-semibold text-foreground">
            {focusAgent?.name ?? t(($) => $.execution_trace.agent_fallback)}
          </span>
          {isWaitingDir ? (
            <span className="truncate text-warning-foreground">
              {t(($) => $.execution_log.status_waiting_local_directory)}
            </span>
          ) : isQueued ? (
            <span className="truncate text-muted-foreground">
              {t(($) => $.execution_log.status_queued)}
            </span>
          ) : stall ? (
            <>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/15 px-2 py-0.5 text-micro font-medium text-warning-foreground">
                <Clock className="size-3" />
                <LiveDurationText
                  activeStartedAtMs={
                    stall.lastActivityMs !== undefined
                      ? [stall.lastActivityMs]
                      : undefined
                  }
                  fallbackMs={stall.silentMs}
                  render={(duration) =>
                    t(($) => $.execution_trace.stall_badge, { duration })
                  }
                />
              </span>
              <span className="min-w-0 truncate text-micro text-warning-foreground">
                {t(($) => $.execution_trace.stall_hint_short)}
              </span>
            </>
          ) : (
            <>
              {!tracePanelOpen && stageStepText && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-info/10 px-2 py-0.5 text-micro font-medium text-info">
                  <Sparkles className="size-3" />
                  {stageStepText}
                </span>
              )}
              {actionPreview && (
                <span className="min-w-0 truncate font-mono text-micro text-muted-foreground">
                  {actionPreview}
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isActiveTaskStatus(focusTask.status) ? (
            <LiveElapsedTimer
              startedAt={
                focusTask.status === "running"
                  ? (focusTask.started_at ?? focusTask.dispatched_at ?? focusTask.created_at)
                  : focusTask.created_at
              }
              active
              className="font-mono text-micro font-medium tabular-nums text-info"
            />
          ) : (
            elapsedText && (
              <span className="font-mono text-micro font-medium tabular-nums text-info">
                {elapsedText}
              </span>
            )
          )}
          <span className="hidden items-center gap-0.5 text-micro font-medium text-foreground md:inline-flex">
            {t(($) => $.execution_trace.banner_view_trace)}
            <ChevronRight className="size-3" />
          </span>
        </div>
      </button>
    </div>
  );
}
