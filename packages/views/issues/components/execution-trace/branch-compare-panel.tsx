"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ExternalLink,
  GitBranch,
  GitFork,
  Loader2,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { useAdoptBranchMutation } from "@multica/core/agents";
import { taskCodeReviewOptions } from "@multica/core/code-review";
import type { Agent, AgentTask } from "@multica/core/types";
import { ActorAvatar } from "../../../common/actor-avatar";
import { CodeReviewButton } from "../../../code-review";
import { useT } from "../../../i18n";
import {
  formatTokens,
  formatUsd,
  summarizeTaskUsage,
} from "../../../runtimes/utils";
import { taskDurationMs } from "./build-execution-trace";
import { isTaskAdoptable } from "./fork-retry-drawer";

interface BranchComparePanelProps {
  workspaceId: string;
  issueId: string;
  tasks: readonly AgentTask[];
  agents: readonly Agent[];
  nowMs: number;
  onForkTask: (task: AgentTask) => void;
  onOpenTranscript: (task: AgentTask) => void;
}

function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function BranchCard({
  workspaceId,
  issueId,
  task,
  runIndex,
  agent,
  nowMs,
  onForkTask,
  onOpenTranscript,
}: {
  workspaceId: string;
  issueId: string;
  task: AgentTask;
  runIndex: number;
  agent: Agent | undefined;
  nowMs: number;
  onForkTask: (task: AgentTask) => void;
  onOpenTranscript: (task: AgentTask) => void;
}) {
  const { t } = useT("issues");
  const adoptMutation = useAdoptBranchMutation(workspaceId);
  const { data: codeReview } = useQuery({
    ...taskCodeReviewOptions(workspaceId, task.id),
    retry: false,
  });

  const usage = summarizeTaskUsage(task.usage);
  const duration = formatElapsed(taskDurationMs(task, nowMs));
  const adoptionState = task.branch_adoption_state ?? "";
  const isAdopted = adoptionState === "adopted";
  const isArchived = adoptionState === "archived";

  const handleAdopt = async () => {
    if (adoptMutation.isPending) return;
    try {
      await adoptMutation.mutateAsync({ issueId, taskId: task.id });
      toast.success(t(($) => $.execution_trace.adopt_success_toast));
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t(($) => $.execution_trace.adopt_failed_toast),
      );
    }
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-2xs",
        isAdopted
          ? "border-success/50 ring-1 ring-success/30"
          : isArchived
            ? "border-border opacity-75"
            : "border-border",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ActorAvatar actorType="agent" actorId={task.agent_id} size="xs" />
          <span className="rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-micro font-semibold text-foreground">
            {task.fork_branch_label || `#${runIndex}`}
          </span>
          <span className="truncate text-caption font-semibold text-foreground">
            {agent?.name ?? "Agent"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isAdopted && (
            <span className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-micro font-semibold text-success">
              <Check className="size-3" aria-hidden="true" />
              {t(($) => $.execution_trace.adopt_badge_adopted)}
            </span>
          )}
          {adoptionState === "candidate" && (
            <span className="rounded-full border border-info/35 bg-info/10 px-2 py-0.5 text-micro font-medium text-info">
              {t(($) => $.execution_trace.adopt_badge_candidate)}
            </span>
          )}
          {isArchived && (
            <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground">
              {t(($) => $.execution_trace.adopt_badge_archived)}
            </span>
          )}
        </div>
      </div>

      {task.steering_prompt ? (
        <div className="flex items-start gap-1.5 rounded-lg border border-dashed border-info/40 bg-info/5 px-2.5 py-2 text-caption text-foreground">
          <Sparkles
            className="mt-0.5 size-3.5 shrink-0 text-info"
            aria-hidden="true"
          />
          <span className="min-w-0 break-words">{task.steering_prompt}</span>
        </div>
      ) : (
        <div className="text-micro text-muted-foreground">
          {t(($) => $.execution_trace.compare_steering_none)}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-border bg-muted/35 px-2.5 py-1.5">
          <div className="text-micro text-muted-foreground">
            {t(($) => $.execution_trace.compare_metric_duration)}
          </div>
          <div className="mt-0.5 font-mono text-caption font-semibold tabular-nums text-foreground">
            {duration}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-muted/35 px-2.5 py-1.5">
          <div className="text-micro text-muted-foreground">
            {t(($) => $.execution_trace.compare_metric_tokens)}
          </div>
          <div className="mt-0.5 font-mono text-caption font-semibold tabular-nums text-foreground">
            {usage ? formatTokens(usage.tokens) : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-muted/35 px-2.5 py-1.5">
          <div className="text-micro text-muted-foreground">
            {t(($) => $.execution_trace.compare_metric_cost)}
          </div>
          <div className="mt-0.5 font-mono text-caption font-semibold tabular-nums text-foreground">
            {usage ? formatUsd(usage.cost) : "—"}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-1.5 text-micro">
        <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-muted-foreground">
          <GitBranch className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {task.branch_name || task.fork_base_branch || "—"}
          </span>
        </span>
        <span className="shrink-0 font-mono tabular-nums text-foreground">
          {codeReview && codeReview.total_files > 0
            ? t(($) => $.execution_trace.compare_files_changed, {
                files: codeReview.total_files,
                additions: codeReview.total_additions,
                deletions: codeReview.total_deletions,
              })
            : t(($) => $.execution_trace.compare_no_diff)}
        </span>
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-end gap-2 pt-1">
        {codeReview && codeReview.total_files > 0 && (
          <CodeReviewButton task={task} workspaceId={workspaceId} compact />
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onOpenTranscript(task)}
          className="h-7 gap-1 px-2.5 text-micro"
        >
          {t(($) => $.execution_trace.open_full_log)}
          <ExternalLink className="size-3" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onForkTask(task)}
          className="h-7 gap-1 px-2.5 text-micro"
        >
          <GitFork className="size-3" />
          {t(($) => $.execution_trace.fork_action)}
        </Button>
        {isTaskAdoptable(task) && (
          <Button
            type="button"
            size="sm"
            disabled={adoptMutation.isPending}
            onClick={handleAdopt}
            className="h-7 gap-1 px-2.5 text-micro"
          >
            {adoptMutation.isPending ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Check className="size-3" />
            )}
            {adoptMutation.isPending
              ? t(($) => $.execution_trace.adopt_adopting)
              : t(($) => $.execution_trace.adopt_action)}
          </Button>
        )}
      </div>
    </div>
  );
}

export function BranchComparePanel({
  workspaceId,
  issueId,
  tasks,
  agents,
  nowMs,
  onForkTask,
  onOpenTranscript,
}: BranchComparePanelProps) {
  const { t } = useT("issues");
  const agentMap = new Map(agents.map((a) => [a.id, a]));
  const issueTasks = tasks
    .filter((task) => task.issue_id === issueId)
    .slice()
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

  if (issueTasks.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
        {t(($) => $.execution_trace.compare_empty)}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-body font-semibold text-foreground">
            {t(($) => $.execution_trace.compare_title)}
          </h3>
          <p className="text-micro text-muted-foreground">
            {t(($) => $.execution_trace.adopt_control_plane_note)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {issueTasks.map((task, idx) => (
          <BranchCard
            key={task.id}
            workspaceId={workspaceId}
            issueId={issueId}
            task={task}
            runIndex={idx + 1}
            agent={agentMap.get(task.agent_id)}
            nowMs={nowMs}
            onForkTask={onForkTask}
            onOpenTranscript={onOpenTranscript}
          />
        ))}
      </div>
    </div>
  );
}
