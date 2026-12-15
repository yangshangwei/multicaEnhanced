"use client";

import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CircleDashed,
  Cloud,
  Laptop,
  MessageSquarePlus,
  Network,
  RotateCcw,
  SkipForward,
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
} from "./build-execution-trace";

interface SquadRelayTrackProps {
  relay: SquadRelayModel;
  runtime: AgentRuntime | null;
  selectedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onInterveneLead?: () => void;
  onOpenTopology?: () => void;
}

const ROLE_CARD_TONE: Record<SquadRoleNodeStatus, string> = {
  done: "border-success/35 bg-success/5",
  skipped: "border-dashed border-border bg-muted/40 opacity-75",
  active: "border-info bg-info/10 ring-2 ring-info/20",
  needs_retest: "border-dashed border-info/50 bg-info/5",
  returned: "border-warning/60 bg-warning/10",
  failed: "border-destructive/50 bg-destructive/10",
  upcoming: "border-dashed border-border/80 bg-background/60 opacity-75",
};

function RoleStatusGlyph({ status }: { status: SquadRoleNodeStatus }) {
  switch (status) {
    case "done":
      return <Check className="size-3 shrink-0 text-success" />;
    case "skipped":
      return <SkipForward className="size-3 shrink-0 text-muted-foreground" />;
    case "active":
      return <span className="size-2 shrink-0 rounded-full bg-info animate-pulse" />;
    case "needs_retest":
      return <RotateCcw className="size-3 shrink-0 text-info" />;
    case "returned":
      return <Undo2 className="size-3 shrink-0 text-warning-foreground" />;
    case "failed":
      return <XCircle className="size-3 shrink-0 text-destructive" />;
    default:
      return <CircleDashed className="size-3 shrink-0 text-muted-foreground/70" />;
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

function RoleCard({
  role,
  isSelected,
  onSelect,
}: {
  role: SquadRoleNode;
  isSelected: boolean;
  onSelect?: () => void;
}) {
  const statusText = useRoleStatusText(role);
  const clickable = !!onSelect && !!role.latestTaskId;

  const card = (
    <button
      type="button"
      disabled={!clickable}
      onClick={clickable ? onSelect : undefined}
      className={cn(
        "flex min-w-[92px] flex-1 flex-col gap-1 rounded-lg border px-2 py-1.5 text-left transition-colors",
        ROLE_CARD_TONE[role.status],
        clickable && "cursor-pointer hover:border-foreground/30",
        !clickable && "cursor-default",
        isSelected && "ring-2 ring-brand/40",
      )}
    >
      <div className="flex items-center justify-between gap-1">
        <ActorAvatar actorType="agent" actorId={role.agentId} size="xs" />
        <RoleStatusGlyph status={role.status} />
      </div>
      <div className="truncate text-micro font-semibold text-foreground">
        {role.roleLabel}
      </div>
      <div
        className={cn(
          "truncate text-[10px] leading-tight",
          role.status === "active"
            ? "font-medium text-info"
            : role.status === "returned"
              ? "font-medium text-warning-foreground"
              : role.status === "failed"
                ? "font-medium text-destructive"
                : "text-muted-foreground",
        )}
      >
        {statusText}
      </div>
    </button>
  );

  if (!role.roleDescription && role.name === role.roleLabel) {
    return card;
  }

  return (
    <Tooltip>
      <TooltipTrigger render={card} />
      <TooltipContent side="bottom" className="max-w-[220px]">
        <div className="font-medium">{role.name}</div>
        {role.roleDescription ? (
          <div className="mt-0.5 text-micro opacity-85">{role.roleDescription}</div>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

export function SquadRelayTrack({
  relay,
  runtime,
  selectedTaskId,
  onSelectTask,
  onInterveneLead,
  onOpenTopology,
}: SquadRelayTrackProps) {
  const { t } = useT("issues");
  const { squad, roles, reworkLoop, totalReturns, needsHumanAttention, attentionReason } = relay;

  const fromRole = reworkLoop ? roles[reworkLoop.fromIndex] : undefined;
  const toRole = reworkLoop ? roles[reworkLoop.toIndex] : undefined;
  const runtimeLabel = runtime ? runtimeDisplayName(runtime) : null;

  return (
    <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
      {/* Squad header */}
      <div className="flex items-start justify-between gap-2">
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
              <span className="truncate text-caption font-semibold text-foreground">
                {squad.name}
              </span>
              {relay.isCustomOrder && (
                <span className="rounded-full border border-border bg-muted/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {t(($) => $.execution_trace.custom_dynamic_order)}
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate text-micro text-muted-foreground">
              {t(($) => $.execution_trace.lead_orchestrated, {
                lead: relay.leaderName,
                count: relay.turns.length,
              })}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {runtimeLabel && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] font-medium text-success">
              {runtime?.runtime_mode === "cloud" ? (
                <Cloud className="size-3" />
              ) : (
                <Laptop className="size-3" />
              )}
              <span className="max-w-[96px] truncate">{runtimeLabel}</span>
            </span>
          )}
          {onOpenTopology && (
            <button
              type="button"
              onClick={onOpenTopology}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:border-info/40 hover:bg-info/10 hover:text-info"
              title={t(($) => $.execution_trace.topology_open_button)}
            >
              <Network className="size-3" />
              <span>{t(($) => $.execution_trace.topology_open_button)}</span>
              <ArrowUpRight className="size-2.5" />
            </button>
          )}
        </div>
      </div>

      {/* Role relay strip — scrolls horizontally on narrow sidebars without squishing */}
      {roles.length > 0 && (
        <div className="mt-2.5 flex gap-1.5 overflow-x-auto pb-1">
          {roles.map((role) => (
            <RoleCard
              key={role.agentId}
              role={role}
              isSelected={!!selectedTaskId && role.latestTaskId === selectedTaskId}
              onSelect={
                role.latestTaskId
                  ? () => onSelectTask(role.latestTaskId!)
                  : undefined
              }
            />
          ))}
        </div>
      )}

      {/* Rework return arc banner */}
      {reworkLoop && fromRole && toRole && (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-micro text-warning-foreground">
          <Undo2 className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate font-medium">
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
          className="mt-2 flex flex-col gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-micro text-destructive"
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
                className="inline-flex items-center gap-1 rounded-md border border-destructive/35 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-destructive transition-colors hover:bg-background"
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
