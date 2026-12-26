"use client";

import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleDashed,
  Cloud,
  GitFork,
  Laptop,
  MessageSquarePlus,
  Network,
  RotateCcw,
  SkipForward,
  Sparkles,
  Undo2,
  XCircle,
} from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { runtimeDisplayName } from "@multica/core/runtimes";
import type { AgentRuntime } from "@multica/core/types";
import { ActorAvatar } from "../../../common/actor-avatar";
import { SquadAvatar } from "../../../common/squad-avatar";
import { useT } from "../../../i18n";
import type {
  SquadRelayModel,
  SquadRoleNode,
  SquadRoleNodeStatus,
  SquadRoleTimeSlice,
} from "./build-execution-trace";
import { LiveDurationText, formatCompactDuration } from "./live-duration-text";

interface SquadRelayTrackProps {
  relay: SquadRelayModel;
  runtime: AgentRuntime | null;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onForkTask?: (taskId: string) => void;
  onInterveneLead?: () => void;
  onOpenTopology?: () => void;
}

const ROLE_CARD_TONE: Record<SquadRoleNodeStatus, string> = {
  done: "border-success/35 bg-gradient-to-br from-success/[0.08] via-card to-card",
  skipped: "border-dashed border-border bg-muted/35 opacity-70",
  active:
    "squad-relay-beam border-transparent bg-gradient-to-br from-info/[0.09] via-card to-card shadow-[0_3px_16px_color-mix(in_oklab,var(--brand)_15%,transparent)]",
  needs_retest: "border-dashed border-info/40 bg-info/[0.06]",
  returned:
    "border-warning/45 bg-gradient-to-br from-warning/[0.11] via-card to-card",
  failed:
    "border-destructive/40 bg-gradient-to-br from-destructive/[0.08] via-card to-card",
  upcoming: "border-dashed border-border/80 bg-background/60 opacity-75",
};

const ROLE_AURA_TONE: Partial<Record<SquadRoleNodeStatus, string>> = {
  done: "bg-success/18",
  active: "bg-brand/22",
  failed: "bg-destructive/20",
  returned: "bg-warning/22",
};

const STEP_BADGE_TONE: Record<SquadRoleNodeStatus, string> = {
  done: "bg-success/12 text-success-foreground",
  active: "bg-info/15 text-info-foreground",
  failed: "bg-destructive/12 text-destructive-foreground",
  returned: "bg-warning/15 text-warning-foreground",
  needs_retest: "bg-info/12 text-info-foreground",
  skipped: "bg-muted text-muted-foreground",
  upcoming: "bg-muted/80 text-faint-foreground",
};

function RoleStatusGlyph({ status }: { status: SquadRoleNodeStatus }) {
  switch (status) {
    case "done":
      return <Check className="size-3 shrink-0 text-success" aria-hidden="true" />;
    case "skipped":
      return (
        <SkipForward
          className="size-3 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      );
    case "active":
      return <span className="squad-relay-live-dot" aria-hidden="true" />;
    case "needs_retest":
      return (
        <RotateCcw className="size-3 shrink-0 text-info" aria-hidden="true" />
      );
    case "returned":
      return (
        <Undo2
          className="size-3 shrink-0 text-warning-foreground"
          aria-hidden="true"
        />
      );
    case "failed":
      return (
        <XCircle className="size-3 shrink-0 text-destructive" aria-hidden="true" />
      );
    default:
      return (
        <CircleDashed
          className="size-3 shrink-0 text-faint-foreground"
          aria-hidden="true"
        />
      );
  }
}

function useRoleStatusText(role: SquadRoleNode): string {
  const { t } = useT("issues");
  switch (role.status) {
    case "done":
      return t(($) => $.execution_trace.role_done);
    case "skipped":
      return t(($) => $.execution_trace.role_skipped);
    case "active":
      return role.runCount > 1
        ? t(($) => $.execution_trace.role_rework_round, { round: role.runCount })
        : t(($) => $.execution_trace.role_active);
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

function withRoleTooltip(role: SquadRoleNode, node: React.ReactElement) {
  if (!role.roleDescription && role.name === role.roleLabel) {
    return node;
  }
  return (
    <Tooltip>
      <TooltipTrigger render={node} />
      <TooltipContent side="bottom" className="max-w-[220px] wrap-anywhere">
        <div className="font-medium">{role.name}</div>
        {role.roleDescription ? (
          <div className="mt-0.5 text-micro opacity-85">{role.roleDescription}</div>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

type ConnectorTone = "active" | "done" | "failed" | "idle";

function resolveConnectorTone(
  current: SquadRoleNode,
  next: SquadRoleNode,
): ConnectorTone {
  if (current.status === "active" || next.status === "active") return "active";
  if (current.status === "failed") return "failed";
  if (
    current.status === "done" &&
    next.status !== "upcoming" &&
    next.status !== "skipped"
  ) {
    return "done";
  }
  return "idle";
}

function RelayConnector({ tone }: { tone: ConnectorTone }) {
  const lineTone =
    tone === "active"
      ? "bg-info/35 squad-relay-baton"
      : tone === "done"
        ? "bg-success/35"
        : tone === "failed"
          ? "bg-destructive/35"
          : "bg-border";
  const arrowTone =
    tone === "active"
      ? "text-info"
      : tone === "done"
        ? "text-success"
        : tone === "failed"
          ? "text-destructive"
          : "text-faint-foreground";

  return (
    <div
      aria-hidden="true"
      className="relative hidden w-5 shrink-0 items-center justify-center @[384px]/trace:flex"
    >
      <div className={cn("h-[1.5px] w-full rounded-full", lineTone)} />
      <ChevronRight
        className={cn("absolute -right-0.5 size-3 shrink-0", arrowTone)}
      />
    </div>
  );
}

function RoleCard({
  role,
  stepLabel,
  timeSlice,
  isSelected,
  onSelect,
}: {
  role: SquadRoleNode;
  stepLabel: string | null;
  timeSlice?: SquadRoleTimeSlice;
  isSelected: boolean;
  onSelect?: () => void;
}) {
  const statusText = useRoleStatusText(role);
  const clickable = !!onSelect && !!role.latestTaskId;
  const auraTone = ROLE_AURA_TONE[role.status];
  const hasDuration =
    role.totalDurationMs > 0 ||
    (timeSlice?.activeStartedAtMs && timeSlice.activeStartedAtMs.length > 0);

  const card = (
    <button
      type="button"
      disabled={!clickable}
      data-selected={isSelected || undefined}
      data-status={role.status}
      onClick={clickable ? onSelect : undefined}
      className={cn(
        "relative isolate grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 overflow-hidden rounded-lg border px-2.5 py-1.5 text-left transition-[transform,border-color,box-shadow,background-color] duration-150 motion-reduce:transition-none @[384px]/trace:flex @[384px]/trace:flex-col @[384px]/trace:items-stretch @[384px]/trace:justify-between @[384px]/trace:gap-1.5 @[384px]/trace:py-2",
        ROLE_CARD_TONE[role.status],
        clickable &&
          "cursor-pointer hover:-translate-y-px hover:border-foreground/25 hover:shadow-surface motion-reduce:hover:translate-y-0",
        !clickable && "cursor-default",
        isSelected &&
          "ring-1 ring-brand/60 shadow-[0_0_0_1px_color-mix(in_oklab,var(--brand)_40%,transparent),0_4px_14px_color-mix(in_oklab,var(--brand)_14%,transparent)] hover:ring-brand/80",
      )}
    >
      {auraTone ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute -top-5 -right-5 -z-10 size-14 rounded-full blur-lg",
            auraTone,
          )}
        />
      ) : null}

      {isSelected ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-3 top-0 h-0.5 rounded-b bg-brand"
        />
      ) : null}

      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <ActorAvatar actorType="agent" actorId={role.agentId} size="xs" />
          {stepLabel ? (
            <span
              aria-hidden="true"
              className={cn(
                "rounded px-1 py-0.5 font-mono text-micro leading-none font-semibold tabular-nums",
                STEP_BADGE_TONE[role.status],
              )}
            >
              {stepLabel}
            </span>
          ) : null}
        </div>
        <RoleStatusGlyph status={role.status} />
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <span className="text-micro font-semibold text-foreground">
          {role.roleLabel}
        </span>
        {role.runCount > 1 ? (
          <span
            aria-hidden="true"
            className="rounded bg-info/12 px-1 py-px font-mono text-micro leading-none font-semibold tabular-nums text-info-foreground"
          >
            ×{role.runCount}
          </span>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 text-micro leading-tight">
        <span
          className={cn(
            role.status === "active"
              ? "font-semibold text-info-foreground"
              : role.status === "done"
                ? "font-medium text-success-foreground"
                : role.status === "returned"
                  ? "font-semibold text-warning-foreground"
                  : role.status === "failed"
                    ? "font-semibold text-destructive-foreground"
                    : role.status === "needs_retest"
                      ? "font-medium text-info-foreground"
                      : "text-muted-foreground",
          )}
        >
          {statusText}
        </span>
        {hasDuration ? (
          <span
            aria-hidden="true"
            className="shrink-0 font-mono text-micro tabular-nums text-faint-foreground"
          >
            {timeSlice && timeSlice.activeStartedAtMs.length > 0 ? (
              <LiveDurationText
                completedMs={timeSlice.completedDurationMs}
                activeStartedAtMs={timeSlice.activeStartedAtMs}
                fallbackMs={timeSlice.durationMs}
              />
            ) : (
              formatCompactDuration(role.totalDurationMs)
            )}
          </span>
        ) : null}
      </div>
    </button>
  );

  return withRoleTooltip(role, card);
}

function StandbyRoleChip({ role }: { role: SquadRoleNode }) {
  const chip = (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-card py-0.5 pr-2 pl-1 text-micro font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground">
      <ActorAvatar actorType="agent" actorId={role.agentId} size="xs" />
      <span>{role.roleLabel}</span>
    </span>
  );
  return withRoleTooltip(role, chip);
}

export function SquadRelayTrack({
  relay,
  runtime,
  selectedTaskId,
  onSelectTask,
  onForkTask,
  onInterveneLead,
  onOpenTopology,
}: SquadRelayTrackProps) {
  const { t } = useT("issues");
  const {
    squad,
    roles,
    reworkLoop,
    totalReturns,
    needsHumanAttention,
    attentionReason,
  } = relay;

  const fromRole = reworkLoop ? roles[reworkLoop.fromIndex] : undefined;
  const toRole = reworkLoop ? roles[reworkLoop.toIndex] : undefined;
  const runtimeLabel = runtime ? runtimeDisplayName(runtime) : null;

  const timeSliceByAgent = new Map(
    relay.roleTimeSlices.map((slice) => [slice.id, slice]),
  );

  // Dynamic squads split dispatched roles (ordered by actual handoff) from
  // standby roster members whose turn order is not yet determined.
  const mainRoles = relay.isCustomOrder
    ? roles.filter((role) => role.status !== "upcoming")
    : roles;
  const standbyRoles = relay.isCustomOrder
    ? roles.filter((role) => role.status === "upcoming")
    : [];

  let handoffIndex = 0;
  const mainRoleSteps = mainRoles.map((role) => {
    const stepLabel =
      role.status === "skipped" ? "—" : `#${++handoffIndex}`;
    return { role, stepLabel };
  });

  return (
    <div className="rounded-lg border border-border bg-card p-2.5">
      {/* Squad header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SquadAvatar
            name={squad.name}
            initials=""
            avatarUrl={squad.avatar_url}
            templateKey={squad.template_key}
            size="sm"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-caption font-semibold text-foreground">
                {squad.name}
              </span>
              {relay.isCustomOrder && (
                <span className="squad-relay-badge-sheen inline-flex items-center gap-1 rounded border border-info/35 bg-info/10 px-1.5 py-0.5 text-micro font-medium text-info-foreground">
                  <Sparkles className="size-2.5 shrink-0" aria-hidden="true" />
                  <span>{t(($) => $.execution_trace.custom_dynamic_order)}</span>
                </span>
              )}
            </div>
            <div className="mt-0.5 text-micro text-muted-foreground">
              {t(($) => $.execution_trace.lead_orchestrated, {
                lead: relay.leaderName,
                count: relay.turns.length,
              })}
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {runtimeLabel && (
            <span className="inline-flex min-w-0 items-center gap-1 rounded-md bg-success/10 px-1.5 py-0.5 text-micro font-medium text-success">
              {runtime?.runtime_mode === "cloud" ? (
                <Cloud className="size-3 shrink-0" />
              ) : (
                <Laptop className="size-3 shrink-0" />
              )}
              <span>{runtimeLabel}</span>
            </span>
          )}
          {onForkTask && selectedTaskId && (
            <button
              type="button"
              onClick={() => onForkTask(selectedTaskId)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-micro font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              title={t(($) => $.execution_trace.fork_action)}
            >
              <GitFork className="size-3" />
              <span>{t(($) => $.execution_trace.fork_action)}</span>
            </button>
          )}
          {onOpenTopology && (
            <button
              type="button"
              onClick={onOpenTopology}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-micro font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              title={t(($) => $.execution_trace.topology_open_button)}
            >
              <Network className="size-3" />
              <span>{t(($) => $.execution_trace.topology_open_button)}</span>
              <ArrowUpRight className="size-2.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main relay chain + optional dynamic standby pool */}
      {roles.length > 0 && (
        <div className="mt-2.5 flex flex-col gap-2">
          {relay.isCustomOrder && mainRoleSteps.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-muted-foreground">
              <span className="font-medium">
                {t(($) => $.execution_trace.relay_dispatched_chain, {
                  count: mainRoleSteps.length,
                })}
              </span>
              <span className="text-micro text-muted-foreground">
                {t(($) => $.execution_trace.relay_dynamic_order_hint)}
              </span>
            </div>
          )}

          {mainRoleSteps.length > 0 && (
            <div
              data-testid="squad-relay-chain"
              className="flex flex-col gap-1.5 @[384px]/trace:flex-row @[384px]/trace:flex-wrap @[384px]/trace:items-stretch @[384px]/trace:gap-x-0 @[384px]/trace:gap-y-2"
            >
              {mainRoleSteps.map(({ role, stepLabel }, idx) => {
                const next = mainRoleSteps[idx + 1]?.role;
                return (
                  <div
                    key={role.agentId}
                    className="flex min-w-0 items-stretch @[384px]/trace:flex-[1_1_152px] @[384px]/trace:max-w-[240px]"
                  >
                    <RoleCard
                      role={role}
                      stepLabel={stepLabel}
                      timeSlice={timeSliceByAgent.get(role.agentId)}
                      isSelected={
                        !!selectedTaskId && role.latestTaskId === selectedTaskId
                      }
                      onSelect={
                        role.latestTaskId
                          ? () => onSelectTask(role.latestTaskId!)
                          : undefined
                      }
                    />
                    {next ? (
                      <RelayConnector tone={resolveConnectorTone(role, next)} />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          {standbyRoles.length > 0 && (
            <div
              data-testid="squad-relay-standby"
              className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-border bg-background/60 px-2.5 py-1.5"
            >
              <span className="mr-0.5 inline-flex items-center gap-1 text-micro font-medium text-muted-foreground">
                <CircleDashed className="size-3 shrink-0 text-faint-foreground" aria-hidden="true" />
                <span>
                  {t(($) => $.execution_trace.relay_standby_pool, {
                    count: standbyRoles.length,
                  })}
                </span>
              </span>
              {standbyRoles.map((role) => (
                <StandbyRoleChip key={role.agentId} role={role} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Rework return arc banner */}
      {reworkLoop && fromRole && toRole && (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-micro text-warning-foreground">
          <Undo2 className="size-3.5 shrink-0" />
          <span className="min-w-0 font-medium">
            {t(($) => $.execution_trace.rework_return_banner, {
              from: fromRole.roleLabel,
              to: toRole.roleLabel,
              count: totalReturns,
            })}
          </span>
        </div>
      )}

      {/* Human escalation alert with one-click @lead guidance */}
      {needsHumanAttention && (
        <div
          role="status"
          className="mt-2 flex flex-col gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-micro text-destructive-foreground"
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span className="leading-snug">
              {attentionReason === "rework_limit"
                ? t(($) => $.execution_trace.attention_rework_limit, {
                    count: totalReturns,
                  })
                : attentionReason === "waiting_directory"
                  ? t(($) => $.execution_trace.attention_waiting_directory)
                  : t(($) => $.execution_trace.attention_task_failed)}
            </span>
          </div>
          {onInterveneLead && (
            <div className="pl-5">
              <button
                type="button"
                onClick={onInterveneLead}
                className="inline-flex items-center gap-1 rounded-md border border-destructive/35 bg-background/80 px-2 py-0.5 text-micro font-medium text-destructive transition-colors hover:bg-background"
              >
                <MessageSquarePlus className="size-3" />
                {t(($) => $.execution_trace.mention_lead_guide, {
                  lead: relay.leaderName,
                })}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
