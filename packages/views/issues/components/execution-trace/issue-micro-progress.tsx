"use client";

import { memo, useCallback, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Clock,
  RotateCcw,
  SkipForward,
  Undo2,
  XCircle,
} from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@multica/ui/components/ui/hover-card";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueExecutionSummariesOptions } from "@multica/core/agents/queries";
import type {
  IssueExecutionSummary,
  IssueExecutionSummaryRole,
  IssueExecutionSummaryRoleStatus,
} from "@multica/core/types";
import { useT } from "../../../i18n";
import { DEFAULT_STALL_THRESHOLD_MS } from "./build-execution-trace";

// Match IssueAgentActivityIndicator's dwell threshold (MUL-5189) so casual
// pointer travel across dense boards/lists does not pop hover cards open.
const OPEN_DELAY_MS = 900;
const CLOSE_DELAY_MS = 150;

// Shared 10s heartbeat for every mounted board card / list row so 50 active
// cards never spawn 50 independent timers.
const tickListeners = new Set<() => void>();
let sharedTickTimer: ReturnType<typeof setInterval> | null = null;
let sharedNowMs = Date.now();

function subscribeSharedTick(listener: () => void): () => void {
  tickListeners.add(listener);
  if (sharedTickTimer === null) {
    sharedNowMs = Date.now();
    sharedTickTimer = setInterval(() => {
      sharedNowMs = Date.now();
      for (const fn of tickListeners) fn();
    }, 10_000);
  }
  return () => {
    tickListeners.delete(listener);
    if (tickListeners.size === 0 && sharedTickTimer !== null) {
      clearInterval(sharedTickTimer);
      sharedTickTimer = null;
    }
  };
}

function useSharedBoardNow(active: boolean): number {
  const [now, setNow] = useState(() => sharedNowMs);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return subscribeSharedTick(() => setNow(sharedNowMs));
  }, [active]);
  return now;
}

function formatCompactMs(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins < 60) return `${mins}:${String(rem).padStart(2, "0")}`;
  const hours = Math.floor(mins / 60);
  return `${hours}h${String(mins % 60).padStart(2, "0")}m`;
}

function computeLiveDurationMs(summary: IssueExecutionSummary, nowMs: number): number {
  const isRunning = summary.status === "running";
  if (!isRunning || !summary.started_at) {
    return summary.total_duration_ms;
  }
  // For single-agent runs, live wall clock since started_at is exact;
  // for squads, base total_duration_ms already includes prior rounds, so bump
  // softly by elapsed time since the latest activity if it exceeds total.
  const startedMs = Date.parse(summary.started_at);
  if (!Number.isFinite(startedMs)) return summary.total_duration_ms;
  const elapsed = Math.max(0, nowMs - startedMs);
  return Math.max(summary.total_duration_ms, elapsed);
}

function computeSilentMs(summary: IssueExecutionSummary, nowMs: number): number {
  if (summary.status !== "running") return 0;
  const refIso = summary.last_activity_at ?? summary.started_at;
  if (!refIso) return 0;
  const refMs = Date.parse(refIso);
  if (!Number.isFinite(refMs)) return 0;
  return Math.max(0, nowMs - refMs);
}

type StripTone = "active" | "warn" | "danger" | "done" | "muted";

function resolveTone(summary: IssueExecutionSummary, isStalled: boolean): StripTone {
  if (summary.attention === "rework_limit" || summary.attention === "failed" || summary.status === "failed") {
    return "danger";
  }
  if (
    isStalled ||
    summary.attention === "rework" ||
    summary.attention === "waiting_directory" ||
    summary.status === "waiting_local_directory"
  ) {
    return "warn";
  }
  if (summary.status === "completed") {
    return "done";
  }
  if (summary.status === "queued" || summary.status === "dispatched") {
    return "muted";
  }
  return "active";
}

const STRIP_TONE_CLASS: Record<StripTone, string> = {
  active: "border-info/30 bg-info/5 text-info-foreground",
  warn: "border-warning/45 bg-warning/10 text-warning-foreground",
  danger: "border-destructive/45 bg-destructive/10 text-destructive-foreground",
  done: "border-success/35 bg-success/10 text-success-foreground",
  muted: "border-border bg-muted/40 text-muted-foreground",
};

function SquadRoleDot({ status, label }: { status: IssueExecutionSummaryRoleStatus; label: string }) {
  switch (status) {
    case "done":
      return (
        <span
          title={label}
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-success/15 text-success"
        >
          <Check className="size-2 stroke-[3]" />
        </span>
      );
    case "skipped":
      return (
        <span
          title={label}
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
        >
          <SkipForward className="size-2" />
        </span>
      );
    case "active":
      return (
        <span
          title={label}
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-info/20"
        >
          <span className="size-1.5 rounded-full bg-info animate-pulse" />
        </span>
      );
    case "needs_retest":
      return (
        <span
          title={label}
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-dashed border-info/60 bg-info/10 text-info"
        >
          <RotateCcw className="size-2" />
        </span>
      );
    case "returned":
      return (
        <span
          title={label}
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-warning/60 bg-warning/15 text-warning-foreground"
        >
          <Undo2 className="size-2" />
        </span>
      );
    case "failed":
      return (
        <span
          title={label}
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-destructive/60 bg-destructive/15 text-destructive-foreground"
        >
          <XCircle className="size-2" />
        </span>
      );
    default:
      return (
        <span
          title={label}
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full bg-muted/70"
        >
          <span className="size-1 rounded-full bg-muted-foreground/45" />
        </span>
      );
  }
}

function SingleStageBars({
  stageIndex,
  stageTotal,
  tone,
}: {
  stageIndex: number;
  stageTotal: number;
  tone: StripTone;
}) {
  const count = Math.min(Math.max(stageTotal, 2), 6);
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" aria-hidden="true">
      {Array.from({ length: count }, (_, idx) => {
        const isDone = tone === "done" || idx < stageIndex;
        const isCurrent = tone !== "done" && idx === stageIndex;
        return (
          <span
            key={idx}
            className={cn(
              "h-1.5 w-2.5 rounded-[2px]",
              isDone
                ? "bg-success"
                : isCurrent
                  ? tone === "danger"
                    ? "bg-destructive"
                    : tone === "warn"
                      ? "bg-warning"
                      : "bg-info animate-pulse"
                  : "bg-muted-foreground/25",
            )}
          />
        );
      })}
    </span>
  );
}

function useSingleStageShortLabel(kind: string | undefined): string {
  const { t } = useT("issues");
  switch (kind) {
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

function roleStatusShort(
  status: IssueExecutionSummaryRoleStatus,
  t: ReturnType<typeof useT<"issues">>["t"],
): string {
  switch (status) {
    case "done":
      return t(($) => $.execution_trace.role_done);
    case "skipped":
      return t(($) => $.execution_trace.role_skipped);
    case "active":
      return t(($) => $.execution_trace.role_active);
    case "needs_retest":
      return t(($) => $.execution_trace.role_needs_retest);
    case "returned":
      return t(($) => $.execution_trace.role_returned);
    case "failed":
      return t(($) => $.execution_trace.role_failed);
    default:
      return t(($) => $.execution_trace.role_upcoming);
  }
}

function MicroProgressHoverBody({
  summary,
  isStalled,
  silentMs,
  stageLabel,
}: {
  summary: IssueExecutionSummary;
  isStalled: boolean;
  silentMs: number;
  stageLabel: string;
}) {
  const { t } = useT("issues");

  if (summary.mode === "squad") {
    const roles: IssueExecutionSummaryRole[] = summary.roles ?? [];
    return (
      <div className="space-y-2 text-micro">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5">
          <span className="truncate font-semibold text-foreground">
            {summary.squad_name || t(($) => $.execution_trace.tab_squad_trace)}
          </span>
          {(summary.rework_count ?? 0) > 0 && (
            <span className="shrink-0 font-mono text-micro font-medium text-warning-foreground">
              {t(($) => $.execution_trace.micro_returns_count, {
                count: summary.rework_count ?? 0,
              })}
            </span>
          )}
        </div>
        {isStalled && (
          <div className="flex items-center gap-1 rounded bg-warning/15 px-1.5 py-1 text-warning-foreground">
            <Clock className="size-3 shrink-0" />
            <span>
              {t(($) => $.execution_trace.stall_badge, {
                duration: formatCompactMs(silentMs),
              })}
            </span>
          </div>
        )}
        <div className="space-y-1">
          {roles.map((role) => (
            <div key={role.agent_id} className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <SquadRoleDot status={role.status} label={role.role_label} />
                <span
                  className={cn(
                    "truncate",
                    role.status === "active"
                      ? "font-semibold text-info"
                      : role.status === "returned"
                        ? "font-medium text-warning-foreground"
                        : role.status === "skipped"
                          ? "text-muted-foreground"
                          : "text-foreground",
                  )}
                >
                  {role.role_label}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-micro text-muted-foreground">
                <span>{roleStatusShort(role.status, t)}</span>
                {role.duration_ms > 0 && (
                  <span className="font-mono tabular-nums">
                    {formatCompactMs(role.duration_ms)}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1.5 text-micro">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-semibold text-foreground">
          {summary.active_agent_name || t(($) => $.execution_trace.agent_fallback)}
        </span>
        <span className="font-mono text-micro text-muted-foreground">
          {summary.stage_index + 1}/{summary.stage_total}
        </span>
      </div>
      <div className="text-muted-foreground">{stageLabel}</div>
      {summary.current_action && (
        <div className="truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-micro text-foreground">
          {summary.current_action}
        </div>
      )}
      {isStalled && (
        <div className="flex items-center gap-1 text-warning-foreground">
          <Clock className="size-3 shrink-0" />
          <span>
            {t(($) => $.execution_trace.stall_badge, {
              duration: formatCompactMs(silentMs),
            })}
          </span>
        </div>
      )}
    </div>
  );
}

interface IssueMicroProgressProps {
  issueId: string;
  variant: "board" | "list";
  /** Rendered when no execution summary is available (e.g. legacy backend or quiet issue). */
  fallback?: ReactNode;
}

/**
 * Returns true when the workspace execution-summary projection carries an entry
 * for `issueId`. Used by board cards to avoid showing both the legacy corner
 * "Working" indicator and the richer bottom micro-progress strip at once.
 */
export function useHasIssueExecutionSummary(issueId: string): boolean {
  const wsId = useWorkspaceId();
  const select = useCallback(
    (summaries: IssueExecutionSummary[]) =>
      summaries.some((entry) => entry.issue_id === issueId),
    [issueId],
  );
  const { data = false } = useQuery({
    ...issueExecutionSummariesOptions(wsId),
    select,
  });
  return data;
}

/**
 * Compact spillover execution progress bar for board cards and issue list rows.
 * Subscribes to the workspace-wide projection with per-issue `select` so updates
 * only re-render the affected issue row/card.
 */
export const IssueMicroProgress = memo(function IssueMicroProgress({
  issueId,
  variant,
  fallback = null,
}: IssueMicroProgressProps) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();

  const select = useCallback(
    (summaries: IssueExecutionSummary[]) =>
      summaries.find((entry) => entry.issue_id === issueId) ?? null,
    [issueId],
  );
  const { data: summary = null } = useQuery({
    ...issueExecutionSummariesOptions(wsId),
    select,
  });

  const isRunning = summary?.status === "running";
  const nowMs = useSharedBoardNow(isRunning);
  const stageLabel = useSingleStageShortLabel(summary?.stage_kind);

  if (!summary) return <>{fallback}</>;

  const silentMs = computeSilentMs(summary, nowMs);
  const isStalled = silentMs >= DEFAULT_STALL_THRESHOLD_MS;
  const tone = resolveTone(summary, isStalled);
  const durationText = formatCompactMs(computeLiveDurationMs(summary, nowMs));
  const roles = summary.roles ?? [];

  let statusCopy = "";
  if (summary.attention === "rework_limit") {
    statusCopy = t(($) => $.execution_trace.micro_needs_human, {
      count: summary.rework_count ?? 2,
    });
  } else if (summary.status === "failed" || summary.attention === "failed") {
    statusCopy = t(($) => $.execution_trace.micro_failed);
  } else if (
    summary.status === "waiting_local_directory" ||
    summary.attention === "waiting_directory"
  ) {
    statusCopy = t(($) => $.execution_trace.micro_waiting_dir);
  } else if (isStalled) {
    statusCopy = t(($) => $.execution_trace.stall_badge, {
      duration: formatCompactMs(silentMs),
    });
  } else if (summary.mode === "squad") {
    if (summary.status === "completed") {
      statusCopy = t(($) => $.execution_trace.micro_squad_ready_review);
    } else if (summary.attention === "rework" && summary.active_role_label) {
      statusCopy = t(($) => $.execution_trace.micro_squad_rework, {
        role: summary.active_role_label,
        round: summary.active_round ?? 2,
      });
    } else if (summary.active_role_label) {
      statusCopy = summary.active_role_label;
    } else {
      statusCopy = summary.squad_name ?? t(($) => $.execution_trace.tab_squad_trace);
    }
  } else if (summary.status === "queued" || summary.status === "dispatched") {
    statusCopy = t(($) => $.execution_log.status_queued);
  } else {
    statusCopy = summary.current_action
      ? `${stageLabel} · ${summary.current_action}`
      : stageLabel;
  }

  const leadingGlyph =
    summary.mode === "squad" && roles.length > 0 ? (
      <span className="inline-flex shrink-0 items-center gap-0.5">
        {roles.slice(0, 6).map((role) => (
          <SquadRoleDot
            key={role.agent_id}
            status={role.status}
            label={role.role_label}
          />
        ))}
      </span>
    ) : (
      <SingleStageBars
        stageIndex={summary.stage_index}
        stageTotal={summary.stage_total}
        tone={tone}
      />
    );

  const chip =
    variant === "board" ? (
      <div
        data-testid="issue-micro-progress-board"
        className={cn(
          "mt-2 flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-micro leading-tight",
          STRIP_TONE_CLASS[tone],
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {tone === "danger" && (
            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
          )}
          {leadingGlyph}
          <span className="min-w-0 truncate font-medium">{statusCopy}</span>
        </div>
        <span className="shrink-0 font-mono text-micro font-semibold tabular-nums">
          {durationText}
        </span>
      </div>
    ) : (
      <span
        data-testid="issue-micro-progress-list"
        className={cn(
          "inline-flex h-5 max-w-[230px] shrink-0 items-center gap-1.5 rounded-full border px-2 text-micro leading-none",
          STRIP_TONE_CLASS[tone],
        )}
      >
        {tone === "danger" && (
          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
        )}
        {leadingGlyph}
        <span className="min-w-0 truncate font-medium">{statusCopy}</span>
        <span className="shrink-0 font-mono text-micro tabular-nums opacity-85">
          {durationText}
        </span>
      </span>
    );

  return (
    <HoverCard>
      <HoverCardTrigger delay={OPEN_DELAY_MS} closeDelay={CLOSE_DELAY_MS} render={chip} />
      <HoverCardContent side="bottom" align="start" className="w-64 p-2.5">
        <MicroProgressHoverBody
          summary={summary}
          isStalled={isStalled}
          silentMs={silentMs}
          stageLabel={stageLabel}
        />
      </HoverCardContent>
    </HoverCard>
  );
});
