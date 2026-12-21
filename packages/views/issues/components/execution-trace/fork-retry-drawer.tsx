"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronDown,
  GitBranch,
  GitFork,
  Loader2,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import {
  isAgentRuntimeBound,
  useForkTaskMutation,
} from "@multica/core/agents";
import { useAuthStore } from "@multica/core/auth";
import {
  captureQuickCreateScope,
  isQuickCreateStoreReady,
  useQuickCreateStore,
  type QuickCreateActorRef,
} from "@multica/core/issues/stores/quick-create-store";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import {
  agentListOptions,
  memberListOptions,
  squadListOptions,
} from "@multica/core/workspace/queries";
import type {
  Agent,
  AgentTask,
  ForkActiveRunPolicy,
} from "@multica/core/types";
import { ActorAvatar } from "../../../common/actor-avatar";
import { useT } from "../../../i18n";
import { QuickCreateActorPicker } from "../../../modals/quick-create-actor-picker";
import { isActiveTaskStatus } from "./build-execution-trace";

const EMPTY_ACTORS: QuickCreateActorRef[] = [];

export interface ForkCheckpointMeta {
  id: string;
  seq: number;
  label: string;
  gitSnapshotSha?: string;
  status?: string;
}

export interface ForkRetryDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  issueId: string;
  sourceTask: AgentTask | null;
  sourceLabel?: string;
  agents: readonly Agent[];
  issueTasks: readonly AgentTask[];
  /** Optional Phase 2 step checkpoint metadata; absent for Phase 1 task-level forks. */
  checkpoint?: ForkCheckpointMeta | null;
  onForked?: (task: AgentTask) => void;
}

export function ForkRetryDrawer({
  open,
  onOpenChange,
  workspaceId,
  issueId,
  sourceTask,
  sourceLabel,
  agents,
  issueTasks,
  checkpoint = null,
  onForked,
}: ForkRetryDrawerProps) {
  const { t } = useT("issues");
  const { t: tCommon } = useT("common");
  const forkMutation = useForkTaskMutation(workspaceId);

  const [steeringPrompt, setSteeringPrompt] = useState("");
  const [targetAgentId, setTargetAgentId] = useState("");
  const [activePolicy, setActivePolicy] =
    useState<ForkActiveRunPolicy>("cancel_and_fork");

  const userId = useAuthStore((state) => state.user?.id);
  const authStatus = useAuthStore((state) => state.status);

  const agentsQuery = useQuery({
    ...agentListOptions(workspaceId),
    enabled: open && !!workspaceId && agents.length === 0,
  });
  const squadsQuery = useQuery({
    ...squadListOptions(workspaceId),
    enabled: open && !!workspaceId,
  });
  const membersQuery = useQuery({
    ...memberListOptions(workspaceId),
    enabled: open && !!workspaceId,
  });

  const preferencesReady = useQuickCreateStore((state) =>
    isQuickCreateStoreReady(state, workspaceId, userId),
  );
  const resetGeneration = useQuickCreateStore((state) => state.resetGeneration);
  const favoriteActors = useQuickCreateStore((state) =>
    preferencesReady ? state.favoriteActors : EMPTY_ACTORS,
  );
  const recentActors = useQuickCreateStore((state) =>
    preferencesReady ? state.recentActors : EMPTY_ACTORS,
  );
  const toggleFavorite = useQuickCreateStore(
    (state) => state.toggleFavoriteActor,
  );

  useEffect(() => {
    if (
      open &&
      authStatus === "authenticated" &&
      userId &&
      captureQuickCreateScope(workspaceId, userId) &&
      !isQuickCreateStoreReady(
        useQuickCreateStore.getState(),
        workspaceId,
        userId,
      )
    ) {
      void useQuickCreateStore.persist.rehydrate();
    }
  }, [open, workspaceId, userId, authStatus, resetGeneration]);

  const effectiveAgents = useMemo(
    () => (agents.length > 0 ? agents : (agentsQuery.data ?? [])),
    [agents, agentsQuery.data],
  );
  const visibleAgents = useMemo(
    () => effectiveAgents.filter((a) => !a.archived_at),
    [effectiveAgents],
  );
  const visibleSquads = useMemo(
    () => (squadsQuery.data ?? []).filter((s) => !s.archived_at),
    [squadsQuery.data],
  );
  const role = useMemo(
    () =>
      (membersQuery.data ?? []).find((m) => m.user_id === userId)?.role ?? null,
    [membersQuery.data, userId],
  );

  const disabledReasons = useMemo(() => {
    const reasons = new Map<string, string>();
    for (const agent of visibleAgents) {
      if (userId) {
        const decision = canAssignAgentToIssue(agent, { userId, role });
        if (!decision.allowed) {
          reasons.set(`agent:${agent.id}`, decision.message);
          continue;
        }
      }
      if (!isAgentRuntimeBound(agent)) {
        reasons.set(
          `agent:${agent.id}`,
          t(($) => $.pickers.assignee.agent_runtime_required),
        );
      }
    }
    return reasons;
  }, [visibleAgents, userId, role, t]);

  const availableAgents = useMemo(
    () =>
      visibleAgents.filter((a) => !disabledReasons.has(`agent:${a.id}`)),
    [visibleAgents, disabledReasons],
  );

  useEffect(() => {
    if (open && sourceTask) {
      setSteeringPrompt("");
      setTargetAgentId(sourceTask.agent_id);
      setActivePolicy("cancel_and_fork");
    }
  }, [open, sourceTask, checkpoint?.id]);

  const rawAgentId = targetAgentId || sourceTask?.agent_id || "";
  const effectiveAgentId =
    availableAgents.length > 0 && !availableAgents.some((a) => a.id === rawAgentId)
      ? availableAgents[0]!.id
      : rawAgentId;
  const selectedAgent = useMemo(
    () =>
      visibleAgents.find((a) => a.id === effectiveAgentId) ??
      effectiveAgents.find((a) => a.id === effectiveAgentId) ??
      undefined,
    [visibleAgents, effectiveAgents, effectiveAgentId],
  );
  const switchingAgent =
    Boolean(sourceTask) &&
    Boolean(effectiveAgentId) &&
    effectiveAgentId !== sourceTask?.agent_id;

  const hasSameAgentActiveRun = useMemo(() => {
    if (!sourceTask || switchingAgent) return false;
    return issueTasks.some(
      (task) =>
        task.issue_id === issueId &&
        task.agent_id === effectiveAgentId &&
        (task.status === "running" ||
          task.status === "waiting_local_directory"),
    );
  }, [effectiveAgentId, issueId, issueTasks, sourceTask, switchingAgent]);

  const sourceAgent = useMemo(
    () => effectiveAgents.find((a) => a.id === sourceTask?.agent_id) ?? null,
    [effectiveAgents, sourceTask?.agent_id],
  );

  const supportsNativeFork =
    !checkpoint &&
    !switchingAgent &&
    sourceTask?.status === "completed";

  const quickChips = useMemo(
    () => [
      {
        id: "alt",
        label: t(($) => $.execution_trace.fork_chip_alt_approach),
        text: t(($) => $.execution_trace.fork_chip_alt_approach_text),
      },
      {
        id: "constraints",
        label: t(($) => $.execution_trace.fork_chip_constraints),
        text: t(($) => $.execution_trace.fork_chip_constraints_text),
      },
      {
        id: "minimal",
        label: t(($) => $.execution_trace.fork_chip_minimal_fix),
        text: t(($) => $.execution_trace.fork_chip_minimal_fix_text),
      },
    ],
    [t],
  );

  if (!sourceTask) return null;

  const gitBaseline =
    checkpoint
      ? checkpoint.status === "available" && checkpoint.gitSnapshotSha
        ? checkpoint.gitSnapshotSha.slice(0, 7)
        : ""
      : sourceTask.branch_name || sourceTask.fork_base_branch || "";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (forkMutation.isPending) return;
    try {
      const res = await forkMutation.mutateAsync({
        issueId,
        taskId: sourceTask.id,
        body: {
          steering_prompt: steeringPrompt.trim(),
          target_agent_id: switchingAgent ? effectiveAgentId : undefined,
          active_run_policy: hasSameAgentActiveRun ? activePolicy : undefined,
          checkpoint_id: checkpoint?.id,
        },
      });
      toast.success(
        t(($) => $.execution_trace.fork_created_toast, {
          label: res.task.fork_branch_label || "Fork",
        }),
      );
      onForked?.(res.task);
      onOpenChange(false);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t(($) => $.execution_trace.fork_failed_toast),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg gap-4 p-5 sm:max-w-lg">
        <DialogHeader className="gap-1 text-left">
          <DialogTitle className="flex items-center gap-2 text-title-sm font-semibold text-foreground">
            <GitFork className="size-4 text-info" aria-hidden="true" />
            <span>{t(($) => $.execution_trace.fork_drawer_title)}</span>
          </DialogTitle>
          <DialogDescription className="text-caption text-muted-foreground">
            {t(($) => $.execution_trace.fork_drawer_description)}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {/* Locked source snapshot metadata */}
          <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/40 p-3 text-caption">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {t(($) => $.execution_trace.fork_source_node)}
              </span>
              <span className="truncate font-medium text-foreground">
                {sourceLabel || sourceAgent?.name || sourceTask.id.slice(0, 8)}
                {checkpoint ? ` · seq #${checkpoint.seq}` : ""}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {t(($) => $.execution_trace.fork_source_branch)}
              </span>
              <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-micro text-foreground">
                {gitBaseline ? (
                  <>
                    <GitBranch className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate">{gitBaseline}</span>
                  </>
                ) : (
                  <span className="font-sans text-muted-foreground">
                    {t(($) => $.execution_trace.fork_source_branch_none)}
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {t(($) => $.execution_trace.fork_recovery_mode)}
              </span>
              <span className="text-micro font-medium text-info">
                {supportsNativeFork
                  ? t(($) => $.execution_trace.fork_recovery_native)
                  : t(($) => $.execution_trace.fork_recovery_rebuild)}
              </span>
            </div>
          </div>

          {checkpoint?.status === "expired" && (
            <div
              role="status"
              className="rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-micro text-warning-foreground"
            >
              {t(($) => $.execution_trace.fork_checkpoint_expired_notice, {
                seq: checkpoint.seq,
              })}
            </div>
          )}

          {checkpoint &&
            checkpoint.status !== "expired" &&
            !(checkpoint.status === "available" && checkpoint.gitSnapshotSha) && (
            <div
              role="status"
              className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-micro text-muted-foreground"
            >
              {t(($) => $.execution_trace.fork_checkpoint_context_only_notice, {
                seq: checkpoint.seq,
              })}
            </div>
          )}

          {/* Steering instruction */}
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="fork-steering-input"
              className="text-caption font-semibold text-foreground"
            >
              {t(($) => $.execution_trace.fork_steering_label)}
            </label>
            <textarea
              id="fork-steering-input"
              rows={3}
              value={steeringPrompt}
              onChange={(e) => setSteeringPrompt(e.target.value)}
              placeholder={t(($) => $.execution_trace.fork_steering_placeholder)}
              className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-body text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <div className="flex flex-wrap gap-1.5">
              {quickChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setSteeringPrompt(chip.text)}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-micro font-medium text-muted-foreground transition-colors hover:border-info/40 hover:bg-info/10 hover:text-info"
                >
                  <span>+ {chip.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Target agent selector — reuses QuickCreateActorPicker from create-issue */}
          {visibleAgents.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span
                id="fork-target-agent-label"
                className="text-caption font-semibold text-foreground"
              >
                {t(($) => $.execution_trace.fork_target_agent_label)}
              </span>
              <QuickCreateActorPicker
                agentsOnly
                hint={null}
                actor={
                  effectiveAgentId
                    ? { type: "agent", id: effectiveAgentId }
                    : null
                }
                visibleAgents={visibleAgents}
                visibleSquads={visibleSquads}
                selectedAgent={selectedAgent}
                favoriteActors={favoriteActors}
                recentActors={recentActors}
                preferencesReady={preferencesReady}
                disabledReasons={disabledReasons}
                onToggleFavorite={
                  userId
                    ? (ref) => {
                        const scope = captureQuickCreateScope(
                          workspaceId,
                          userId,
                        );
                        if (scope) toggleFavorite(ref, scope);
                      }
                    : undefined
                }
                onPick={(ref) => {
                  if (
                    ref.type === "agent" &&
                    !disabledReasons.has(`agent:${ref.id}`)
                  ) {
                    setTargetAgentId(ref.id);
                  }
                }}
                agentState={{
                  pending: agents.length === 0 && agentsQuery.isPending,
                  error: agents.length === 0 && agentsQuery.isError,
                  hasData: agents.length > 0 || agentsQuery.data !== undefined,
                  onRetry: () => {
                    void agentsQuery.refetch();
                  },
                }}
                squadState={{
                  pending: squadsQuery.isPending,
                  error: squadsQuery.isError,
                  hasData: true,
                  onRetry: () => {
                    void squadsQuery.refetch();
                  },
                }}
                triggerRender={
                  <button
                    type="button"
                    id="fork-target-agent"
                    aria-labelledby="fork-target-agent-label"
                    className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-left text-body text-foreground transition-colors hover:bg-accent/60 data-popup-open:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                }
                trigger={
                  <>
                    <span className="flex min-w-0 items-center gap-2">
                      {selectedAgent ? (
                        <>
                          <ActorAvatar
                            actorType="agent"
                            actorId={selectedAgent.id}
                            size="sm"
                            showStatusDot
                            profileLink={false}
                          />
                          <span className="truncate font-medium text-foreground">
                            {selectedAgent.name}
                          </span>
                          {selectedAgent.model && (
                            <span className="truncate text-caption text-muted-foreground">
                              {selectedAgent.model}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="truncate text-muted-foreground">
                          {t(($) => $.execution_trace.fork_target_agent_label)}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  </>
                }
              />
              {switchingAgent && (
                <div className="flex items-center gap-1.5 rounded-md border border-info/30 bg-info/10 px-2.5 py-1.5 text-micro font-medium text-info">
                  <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {t(($) => $.execution_trace.fork_parallel_ab_badge)}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Active run policy (same-agent serialization contract D2) */}
          {hasSameAgentActiveRun && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-caption font-semibold text-foreground">
                {t(($) => $.execution_trace.fork_active_policy_label)}
              </legend>
              <label
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-caption transition-colors",
                  activePolicy === "cancel_and_fork"
                    ? "border-info bg-info/10"
                    : "border-border bg-background hover:bg-muted/40",
                )}
              >
                <input
                  type="radio"
                  name="forkActivePolicy"
                  value="cancel_and_fork"
                  checked={activePolicy === "cancel_and_fork"}
                  onChange={() => setActivePolicy("cancel_and_fork")}
                  className="mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium text-foreground">
                    {t(($) => $.execution_trace.fork_policy_cancel)}
                  </span>
                  <span className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.fork_policy_cancel_hint)}
                  </span>
                </span>
              </label>
              <label
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-caption transition-colors",
                  activePolicy === "queue_behind"
                    ? "border-info bg-info/10"
                    : "border-border bg-background hover:bg-muted/40",
                )}
              >
                <input
                  type="radio"
                  name="forkActivePolicy"
                  value="queue_behind"
                  checked={activePolicy === "queue_behind"}
                  onChange={() => setActivePolicy("queue_behind")}
                  className="mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium text-foreground">
                    {t(($) => $.execution_trace.fork_policy_queue)}
                  </span>
                  <span className="text-micro text-muted-foreground">
                    {t(($) => $.execution_trace.fork_policy_queue_hint)}
                  </span>
                </span>
              </label>
            </fieldset>
          )}

          <DialogFooter className="gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={forkMutation.isPending}
            >
              {tCommon(($) => $.cancel)}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={forkMutation.isPending}
              className="gap-1.5"
            >
              {forkMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <GitFork className="size-3.5" aria-hidden="true" />
              )}
              <span>
                {forkMutation.isPending
                  ? t(($) => $.execution_trace.fork_submitting)
                  : t(($) => $.execution_trace.fork_submit)}
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** True when a task node can be adopted in control-plane branch adoption. */
export function isTaskAdoptable(task: AgentTask): boolean {
  if (task.status === "queued" || task.status === "dispatched") return false;
  if (task.branch_adoption_state === "adopted") return false;
  return !isActiveTaskStatus(task.status) || task.status === "running";
}
