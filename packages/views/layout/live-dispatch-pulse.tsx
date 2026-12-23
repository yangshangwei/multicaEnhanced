"use client";

import React, { useState } from "react";
import { Activity, Bot, ChevronRight, Server, ShieldAlert } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { agentApprovalListOptions } from "@multica/core/agent-approvals/queries";
import { deriveWorkloadDetail } from "@multica/core/agents/derive-presence";
import { agentTaskSnapshotOptions } from "@multica/core/agents/queries";
import { useModalStore } from "@multica/core/modals";
import { paths } from "@multica/core/paths";
import { useIsWorkspaceAccessDenied } from "@multica/core/projects";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import {
  isApprovalPending,
  type AgentApproval,
  type AgentRuntime,
  type AgentTask,
  type Workspace,
} from "@multica/core/types";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { AppLink } from "../navigation";
import {
  isDaemonAttentionState,
  useLocalDaemonStatus,
  type DaemonSupervisorState,
  type LocalDaemonStatus,
} from "../platform/use-local-daemon-status";

const EMPTY_TASKS: readonly AgentTask[] = [];
const EMPTY_APPROVALS: readonly AgentApproval[] = [];
const EMPTY_RUNTIMES: readonly AgentRuntime[] = [];

export type DispatchPulseSeverity = "attention" | "active" | "healthy" | "neutral";

export interface DispatchPulseSnapshot {
  severity: DispatchPulseSeverity;
  pendingApprovals: number;
  runningCount: number;
  queuedCount: number;
  onlineRuntimes: number;
  totalRuntimes: number;
  daemonAttention: boolean;
  runtimesOffline: boolean;
  badgeCount: number;
}

export function deriveDispatchPulseSnapshot({
  tasks,
  approvals,
  runtimes,
  daemon,
}: {
  tasks: readonly AgentTask[];
  approvals: readonly AgentApproval[];
  runtimes: readonly AgentRuntime[];
  daemon: LocalDaemonStatus;
}): DispatchPulseSnapshot {
  const pendingApprovals = approvals.filter((item) => isApprovalPending(item.status)).length;
  const { runningCount, queuedCount } = deriveWorkloadDetail(tasks);
  const totalRuntimes = runtimes.length;
  const onlineRuntimes = runtimes.filter((runtime) => runtime.status === "online").length;
  const daemonAttention = daemon.available && isDaemonAttentionState(daemon.state);
  const runtimesOffline = !daemon.available && totalRuntimes > 0 && onlineRuntimes === 0;

  let severity: DispatchPulseSeverity = "neutral";
  if (pendingApprovals > 0 || daemonAttention || runtimesOffline) {
    severity = "attention";
  } else if (
    runningCount > 0 ||
    queuedCount > 0 ||
    daemon.state === "starting" ||
    daemon.state === "installing_cli"
  ) {
    severity = "active";
  } else if ((daemon.available && daemon.running) || onlineRuntimes > 0) {
    severity = "healthy";
  }

  const badgeCount =
    pendingApprovals > 0 ? pendingApprovals : runningCount > 0 ? runningCount : queuedCount;

  return {
    severity,
    pendingApprovals,
    runningCount,
    queuedCount,
    onlineRuntimes,
    totalRuntimes,
    daemonAttention,
    runtimesOffline,
    badgeCount,
  };
}

function formatDaemonState(
  t: ReturnType<typeof useT<"layout">>["t"],
  state: DaemonSupervisorState | null,
): string {
  switch (state) {
    case "running":
      return t(($) => $.dispatch_pulse.daemon_state.running);
    case "starting":
      return t(($) => $.dispatch_pulse.daemon_state.starting);
    case "stopping":
      return t(($) => $.dispatch_pulse.daemon_state.stopping);
    case "installing_cli":
      return t(($) => $.dispatch_pulse.daemon_state.installing_cli);
    case "stopped":
      return t(($) => $.dispatch_pulse.daemon_state.stopped);
    case "auth_expired":
      return t(($) => $.dispatch_pulse.daemon_state.auth_expired);
    case "recovery_paused":
      return t(($) => $.dispatch_pulse.daemon_state.recovery_paused);
    case "cli_not_found":
      return t(($) => $.dispatch_pulse.daemon_state.cli_not_found);
    default:
      return t(($) => $.dispatch_pulse.daemon_state.unknown);
  }
}

function formatPulseSummary(
  t: ReturnType<typeof useT<"layout">>["t"],
  snapshot: DispatchPulseSnapshot,
  daemon: LocalDaemonStatus,
): string {
  if (snapshot.pendingApprovals > 0) {
    return t(($) => $.dispatch_pulse.approvals_pending, { count: snapshot.pendingApprovals });
  }
  if (snapshot.daemonAttention) {
    return formatDaemonState(t, daemon.state);
  }
  if (snapshot.runtimesOffline) {
    return t(($) => $.dispatch_pulse.runtimes_offline);
  }
  if (snapshot.runningCount > 0) {
    return t(($) => $.dispatch_pulse.agents_running, { count: snapshot.runningCount });
  }
  if (snapshot.queuedCount > 0) {
    return t(($) => $.dispatch_pulse.agents_queued, { count: snapshot.queuedCount });
  }
  if (daemon.state === "starting" || daemon.state === "installing_cli") {
    return formatDaemonState(t, daemon.state);
  }
  if (snapshot.severity === "healthy") {
    return t(($) => $.dispatch_pulse.summary_ready);
  }
  return t(($) => $.dispatch_pulse.summary_idle);
}

function PulseStatusDot({
  severity,
  className,
}: {
  severity: DispatchPulseSeverity;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        severity === "attention" && "bg-destructive animate-pulse motion-reduce:animate-none",
        severity === "active" && "bg-info animate-pulse motion-reduce:animate-none",
        severity === "healthy" && "bg-success",
        severity === "neutral" && "bg-muted-foreground/50",
        className,
      )}
    />
  );
}

/**
 * Only mounted when a workspace exists. Under `!activeWorkspace` (Account scope),
 * every query stays `enabled: false` so zero workspace HTTP requests or headers
 * are emitted while warm cached counts remain readable.
 */
function WorkspaceDispatchDataBridge({
  workspace,
  activeWorkspace,
  daemon,
  children,
}: {
  workspace: Workspace;
  activeWorkspace: boolean;
  daemon: LocalDaemonStatus;
  children: (snapshot: DispatchPulseSnapshot) => React.ReactNode;
}) {
  const workspaceDenied = useIsWorkspaceAccessDenied(workspace.id);
  const queriesEnabled = activeWorkspace && !workspaceDenied;
  const { data: tasks = EMPTY_TASKS } = useQuery({
    ...agentTaskSnapshotOptions(workspace.id),
    enabled: queriesEnabled,
  });
  const { data: approvals = EMPTY_APPROVALS } = useQuery({
    ...agentApprovalListOptions(workspace.id, "pending"),
    enabled: queriesEnabled,
  });
  const { data: runtimes = EMPTY_RUNTIMES } = useQuery({
    ...runtimeListOptions(workspace.id),
    enabled: queriesEnabled,
  });

  const snapshot = React.useMemo(
    () => deriveDispatchPulseSnapshot({ tasks, approvals, runtimes, daemon }),
    [tasks, approvals, runtimes, daemon],
  );
  return <>{children(snapshot)}</>;
}

function DispatchPulseData({
  workspace,
  activeWorkspace,
  children,
}: {
  workspace: Workspace | null;
  activeWorkspace: boolean;
  children: (data: { snapshot: DispatchPulseSnapshot; daemon: LocalDaemonStatus }) => React.ReactNode;
}) {
  const daemon = useLocalDaemonStatus();
  const daemonOnlySnapshot = React.useMemo(
    () =>
      deriveDispatchPulseSnapshot({
        tasks: EMPTY_TASKS,
        approvals: EMPTY_APPROVALS,
        runtimes: EMPTY_RUNTIMES,
        daemon,
      }),
    [daemon],
  );

  if (!workspace) {
    return <>{children({ snapshot: daemonOnlySnapshot, daemon })}</>;
  }

  return (
    <WorkspaceDispatchDataBridge
      workspace={workspace}
      activeWorkspace={activeWorkspace}
      daemon={daemon}
    >
      {(snapshot) => children({ snapshot, daemon })}
    </WorkspaceDispatchDataBridge>
  );
}

const rowActionClass =
  "inline-flex min-h-7 shrink-0 items-center gap-0.5 rounded-md px-2 text-caption font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11";

function DispatchPulsePopoverBody({
  workspace,
  activeWorkspace,
  snapshot,
  daemon,
  onClose,
}: {
  workspace: Workspace | null;
  activeWorkspace: boolean;
  snapshot: DispatchPulseSnapshot;
  daemon: LocalDaemonStatus;
  onClose: () => void;
}) {
  const { t } = useT("layout");
  const wsPaths = workspace ? paths.workspace(workspace.slug) : null;

  const agentsSummary =
    snapshot.runningCount > 0 && snapshot.queuedCount > 0
      ? `${t(($) => $.dispatch_pulse.agents_running, { count: snapshot.runningCount })} · ${t(($) => $.dispatch_pulse.agents_queued, { count: snapshot.queuedCount })}`
      : snapshot.runningCount > 0
        ? t(($) => $.dispatch_pulse.agents_running, { count: snapshot.runningCount })
        : snapshot.queuedCount > 0
          ? t(($) => $.dispatch_pulse.agents_queued, { count: snapshot.queuedCount })
          : t(($) => $.dispatch_pulse.agents_idle);

  const runtimeSummary = daemon.available
    ? formatDaemonState(t, daemon.state)
    : snapshot.totalRuntimes > 0
      ? snapshot.onlineRuntimes === 0
        ? t(($) => $.dispatch_pulse.runtimes_offline)
        : t(($) => $.dispatch_pulse.runtimes_online, {
            online: snapshot.onlineRuntimes,
            total: snapshot.totalRuntimes,
          })
      : t(($) => $.dispatch_pulse.runtimes_none);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-2">
          <PulseStatusDot severity={snapshot.severity} />
          <span className="truncate text-label font-medium text-foreground">
            {t(($) => $.dispatch_pulse.title)}
          </span>
        </div>
        {workspace && (
          <span className="max-w-28 truncate text-caption text-muted-foreground">
            {workspace.name}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-1">
        {/* 1. Approvals */}
        <div
          className={cn(
            "flex items-center justify-between gap-2 rounded-md px-2 py-1.5",
            snapshot.pendingApprovals > 0 ? "bg-warning/10" : "bg-surface",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert
              aria-hidden
              className={cn(
                "size-4 shrink-0",
                snapshot.pendingApprovals > 0 ? "text-warning-foreground" : "text-muted-foreground",
              )}
            />
            <div className="min-w-0">
              <p className="text-caption font-medium text-foreground">
                {t(($) => $.dispatch_pulse.approvals_label)}
              </p>
              <p
                className={cn(
                  "truncate text-caption tabular-nums",
                  snapshot.pendingApprovals > 0 ? "text-warning-foreground font-medium" : "text-muted-foreground",
                )}
              >
                {snapshot.pendingApprovals > 0
                  ? t(($) => $.dispatch_pulse.approvals_pending, { count: snapshot.pendingApprovals })
                  : t(($) => $.dispatch_pulse.approvals_none)}
              </p>
            </div>
          </div>
          {wsPaths && (
            <AppLink
              href={wsPaths.agentApprovals()}
              onClick={onClose}
              className={rowActionClass}
            >
              <span>{t(($) => $.dispatch_pulse.action_review_approvals)}</span>
              <ChevronRight aria-hidden className="size-3.5" />
            </AppLink>
          )}
        </div>

        {/* 2. Active Agents */}
        <div className="flex items-center justify-between gap-2 rounded-md bg-surface px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Bot
              aria-hidden
              className={cn(
                "size-4 shrink-0",
                snapshot.runningCount > 0 || snapshot.queuedCount > 0
                  ? "text-info-foreground"
                  : "text-muted-foreground",
              )}
            />
            <div className="min-w-0">
              <p className="text-caption font-medium text-foreground">
                {t(($) => $.dispatch_pulse.agents_label)}
              </p>
              <p className="truncate text-caption tabular-nums text-muted-foreground">
                {agentsSummary}
              </p>
            </div>
          </div>
          {wsPaths && (
            <AppLink
              href={wsPaths.agents()}
              onClick={onClose}
              className={rowActionClass}
            >
              <span>{t(($) => $.dispatch_pulse.action_view_agents)}</span>
              <ChevronRight aria-hidden className="size-3.5" />
            </AppLink>
          )}
        </div>

        {/* 3. Local Daemon / Runtimes */}
        <div
          className={cn(
            "flex items-center justify-between gap-2 rounded-md px-2 py-1.5",
            snapshot.daemonAttention || snapshot.runtimesOffline ? "bg-warning/10" : "bg-surface",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Server
              aria-hidden
              className={cn(
                "size-4 shrink-0",
                snapshot.daemonAttention || snapshot.runtimesOffline
                  ? "text-warning-foreground"
                  : daemon.running || snapshot.onlineRuntimes > 0
                    ? "text-success-foreground"
                    : "text-muted-foreground",
              )}
            />
            <div className="min-w-0">
              <p className="text-caption font-medium text-foreground">
                {daemon.available
                  ? t(($) => $.dispatch_pulse.daemon_label)
                  : t(($) => $.dispatch_pulse.runtimes_label)}
              </p>
              <p
                className={cn(
                  "truncate text-caption tabular-nums",
                  snapshot.daemonAttention || snapshot.runtimesOffline
                    ? "text-warning-foreground font-medium"
                    : "text-muted-foreground",
                )}
              >
                {runtimeSummary}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {daemon.available && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  useModalStore.getState().requestOpenPersonalSettings("daemon");
                }}
                className={rowActionClass}
              >
                <span>{t(($) => $.dispatch_pulse.action_daemon_settings)}</span>
                <ChevronRight aria-hidden className="size-3.5" />
              </button>
            )}
            {!daemon.available && wsPaths && (
              <AppLink
                href={wsPaths.runtimes()}
                onClick={onClose}
                className={rowActionClass}
              >
                <span>{t(($) => $.dispatch_pulse.action_check_runtimes)}</span>
                <ChevronRight aria-hidden className="size-3.5" />
              </AppLink>
            )}
          </div>
        </div>
      </div>

      {!activeWorkspace && workspace && (
        <p className="px-1 text-micro text-muted-foreground">
          {t(($) => $.dispatch_pulse.cached_hint, { workspace: workspace.name })}
        </p>
      )}
    </div>
  );
}

export interface DispatchPulseProps {
  workspace: Workspace | null;
  activeWorkspace: boolean;
}

/**
 * Compact single-row Live Dispatch Pulse for the Workspace sub-sidebar footer.
 * Surfaces pending approvals, running/queued agent workloads, and daemon/runtime health.
 */
export function WorkspaceDispatchPulse({ workspace, activeWorkspace }: DispatchPulseProps) {
  const { t } = useT("layout");
  const [open, setOpen] = useState(false);

  return (
    <DispatchPulseData workspace={workspace} activeWorkspace={activeWorkspace}>
      {({ snapshot, daemon }) => {
        const title = t(($) => $.dispatch_pulse.title);
        const summary = formatPulseSummary(t, snapshot, daemon);
        const badgeText = snapshot.badgeCount > 99 ? "99+" : String(snapshot.badgeCount);
        return (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-dispatch-pulse="workspace"
                  data-pulse-severity={snapshot.severity}
                  aria-label={`${title} · ${summary}`}
                  className={cn(
                    "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left outline-hidden transition-colors hover:bg-sidebar-accent/70 focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11",
                    snapshot.severity === "attention" && "bg-warning/10 hover:bg-warning/15",
                  )}
                />
              }
            >
              <PulseStatusDot severity={snapshot.severity} />
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-caption tabular-nums",
                  snapshot.severity === "attention"
                    ? "font-medium text-warning-foreground"
                    : snapshot.severity === "active"
                      ? "font-medium text-foreground"
                      : "text-muted-foreground",
                )}
              >
                {summary}
              </span>
              {snapshot.badgeCount > 0 && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-micro font-semibold leading-none tabular-nums",
                    snapshot.pendingApprovals > 0
                      ? "bg-destructive text-destructive-foreground"
                      : "bg-info/15 text-info-foreground",
                  )}
                >
                  {badgeText}
                </span>
              )}
            </PopoverTrigger>
            <PopoverContent side="right" align="end" sideOffset={8} className="w-76">
              <DispatchPulsePopoverBody
                workspace={workspace}
                activeWorkspace={activeWorkspace}
                snapshot={snapshot}
                daemon={daemon}
                onClose={() => setOpen(false)}
              />
            </PopoverContent>
          </Popover>
        );
      }}
    </DispatchPulseData>
  );
}

/**
 * Compact 36px icon rail trigger for `SidebarGlobalRail` (above `accountMenu`).
 * Always visible across workspace and rail-only routes (Inbox, Knowledge, Collaboration)
 * without emitting workspace HTTP requests in Account scope.
 */
export function GlobalRailDispatchPulse({ workspace, activeWorkspace }: DispatchPulseProps) {
  const { t } = useT("layout");
  const [open, setOpen] = useState(false);

  return (
    <DispatchPulseData workspace={workspace} activeWorkspace={activeWorkspace}>
      {({ snapshot, daemon }) => {
        const title = t(($) => $.dispatch_pulse.title);
        const summary = formatPulseSummary(t, snapshot, daemon);
        const label = `${title} · ${summary}`;
        const approvalBadgeText =
          snapshot.pendingApprovals > 99 ? "99+" : String(snapshot.pendingApprovals);

        return (
          <Popover open={open} onOpenChange={setOpen}>
            <Tooltip>
              <PopoverTrigger
                render={
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-sidebar="rail-dispatch-pulse"
                        data-dispatch-pulse="rail"
                        data-pulse-severity={snapshot.severity}
                        aria-label={label}
                        title={label}
                        className="group/rail-btn relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-10 [@media(any-pointer:coarse)]:size-10"
                      />
                    }
                  />
                }
              >
                <Activity
                  aria-hidden
                  className={cn(
                    "size-4",
                    snapshot.severity === "attention" && "text-warning-foreground",
                    snapshot.severity === "active" && "text-info-foreground",
                  )}
                />
                {snapshot.pendingApprovals > 0 ? (
                  <span
                    aria-hidden="true"
                    data-pulse-badge="approvals"
                    className="pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-micro font-semibold leading-none tabular-nums text-destructive-foreground ring-2 ring-sidebar"
                  >
                    {approvalBadgeText}
                  </span>
                ) : snapshot.severity !== "neutral" ? (
                  <span
                    aria-hidden="true"
                    data-pulse-dot={snapshot.severity}
                    className={cn(
                      "pointer-events-none absolute top-1.5 right-1.5 rounded-full ring-2 ring-sidebar",
                      snapshot.severity === "attention" &&
                        "size-2 bg-destructive animate-pulse motion-reduce:animate-none",
                      snapshot.severity === "active" &&
                        "size-2 bg-info animate-pulse motion-reduce:animate-none",
                      snapshot.severity === "healthy" && "size-1.5 bg-success",
                    )}
                  />
                ) : null}
              </PopoverTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
            <PopoverContent side="right" align="end" sideOffset={8} className="w-76">
              <DispatchPulsePopoverBody
                workspace={workspace}
                activeWorkspace={activeWorkspace}
                snapshot={snapshot}
                daemon={daemon}
                onClose={() => setOpen(false)}
              />
            </PopoverContent>
          </Popover>
        );
      }}
    </DispatchPulseData>
  );
}
