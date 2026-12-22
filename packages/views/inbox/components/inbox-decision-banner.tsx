"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Check, FileCode2, GitFork, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@multica/core/api";
import {
  agentApprovalDetailOptions,
  useDecideAgentApproval,
} from "@multica/core/agent-approvals";
import { issueKeys } from "@multica/core/issues/queries";
import {
  isApprovalPending,
  type AgentTask,
  type InboxItem,
} from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";
import { RiskBadge, StatusBadge } from "../../agents/approvals";
import { TaskCodeReviewDialog } from "../../code-review/task-code-review-dialog";
import { ExecutionTopologyDialog } from "../../issues/components/execution-trace/execution-topology-dialog";
import { useT } from "../../i18n";

export interface InboxDecisionBannerProps {
  item: InboxItem;
  workspaceId: string;
}

export function hasActiveInboxDecisionGate(item: InboxItem | null | undefined): boolean {
  if (!item || item.archived === true) return false;
  if (item.pending_approval_id) return true;
  if (item.issue_id && (item.pending_fork_candidate_count ?? 0) > 0) return true;
  if (item.issue_id && item.pending_code_review_task_id) return true;
  return false;
}

function buildFallbackReviewTask(item: InboxItem, taskId: string): AgentTask {
  return {
    id: taskId,
    agent_id: item.actor_id ?? "",
    runtime_id: "",
    issue_id: item.issue_id ?? "",
    status: "completed",
    priority: 0,
    dispatched_at: null,
    started_at: null,
    completed_at: item.created_at,
    result: null,
    error: null,
    created_at: item.created_at,
  };
}

function readErrorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error && typeof (error as { status?: unknown }).status === "number") {
    return (error as { status: number }).status;
  }
  return undefined;
}

function readErrorMessage(error: unknown): string | undefined {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return undefined;
}

function refreshApprovalState(qc: QueryClient, workspaceId: string) {
  void qc.invalidateQueries({ queryKey: ["agent-approvals", workspaceId] });
  void qc.invalidateQueries({ queryKey: ["inbox", workspaceId] });
  void qc.invalidateQueries({ queryKey: ["inbox-entry"] });
  void qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
}

/**
 * Sticky decision bar mounted above `IssueDetail` inside Inbox when the
 * selected item has one or more active live HITL gates:
 *   1. High-risk Agent Approval (inline Approve / Reject)
 *   2. Candidate Fork Branches (opens ExecutionTopologyDialog in compare mode)
 *   3. Pending Code Review (opens TaskCodeReviewDialog directly)
 *
 * Precedence is strictly Approval -> Fork -> Code Review.
 */
export function InboxDecisionBanner({
  item,
  workspaceId,
}: InboxDecisionBannerProps) {
  const { t } = useT("inbox");
  const qc = useQueryClient();
  const decideApproval = useDecideAgentApproval(workspaceId);
  const [forkDialogOpen, setForkDialogOpen] = useState(false);
  const [reviewDialogOpen, setReviewDialogOpen] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectNote, setRejectNote] = useState("");

  const approvalId = item.pending_approval_id ?? null;

  useEffect(() => {
    setRejecting(false);
    setRejectNote("");
  }, [approvalId]);
  const forkCandidateCount = item.pending_fork_candidate_count ?? 0;
  const hasForkGate = forkCandidateCount > 0 && Boolean(item.issue_id);
  const codeReviewTaskId = item.pending_code_review_task_id ?? null;
  const hasCodeReviewGate = Boolean(codeReviewTaskId) && Boolean(item.issue_id);

  const { data: issueTasks = [] } = useQuery({
    queryKey: issueKeys.tasks(item.issue_id ?? "", workspaceId),
    queryFn: () => api.listTasksByIssue(item.issue_id!, { workspaceId }),
    enabled: reviewDialogOpen && Boolean(workspaceId && item.issue_id && codeReviewTaskId),
    staleTime: 30_000,
  });

  if (item.archived === true) return null;
  if (!approvalId && !hasForkGate && !hasCodeReviewGate) return null;

  const reviewTask: AgentTask | null = codeReviewTaskId
    ? (issueTasks.find((task) => task.id === codeReviewTaskId) ??
      buildFallbackReviewTask(item, codeReviewTaskId))
    : null;

  const handleApprovalDecision = async (decision: "approve" | "reject", note?: string) => {
    if (!approvalId || decideApproval.isPending) return;
    const trimmedNote = note?.trim();
    try {
      await decideApproval.mutateAsync({
        id: approvalId,
        decision,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
      setRejecting(false);
      setRejectNote("");
      toast.success(
        decision === "approve"
          ? t(($) => $.decision_banner.approved_toast)
          : t(($) => $.decision_banner.rejected_toast),
      );
    } catch (error) {
      const status = readErrorStatus(error);
      if (status === 409) {
        setRejecting(false);
        setRejectNote("");
        refreshApprovalState(qc, workspaceId);
        toast.info(t(($) => $.decision_banner.already_decided));
        return;
      }
      if (status === 403) {
        toast.error(t(($) => $.decision_banner.forbidden));
        return;
      }
      toast.error(readErrorMessage(error) || t(($) => $.decision_banner.decide_failed));
    }
  };

  return (
    <>
      <section
        aria-label={t(($) => $.decision_banner.region_label)}
        data-inbox-decision-banner=""
        className="sticky top-0 z-20 shrink-0 divide-y divide-border/60 border-b bg-background/95 backdrop-blur-sm"
      >
        {approvalId && (
          <div
            data-decision-gate="approval"
            className="flex flex-wrap items-center justify-between gap-2 bg-destructive/5 px-4 py-2.5"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <ShieldAlert
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-destructive"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-caption font-semibold text-foreground">
                    {t(($) => $.decision_banner.approval_title)}
                  </span>
                  {item.pending_approval_risk_class && (
                    <RiskBadge riskClass={item.pending_approval_risk_class} />
                  )}
                </div>
                <p className="mt-0.5 truncate text-caption text-muted-foreground">
                  {item.pending_approval_summary ||
                    item.body ||
                    t(($) => $.decision_banner.approval_fallback)}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {rejecting ? (
                <form
                  className="flex flex-wrap items-center gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleApprovalDecision("reject", rejectNote);
                  }}
                >
                  <Input
                    value={rejectNote}
                    onChange={(event) => setRejectNote(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        setRejecting(false);
                        setRejectNote("");
                      }
                    }}
                    placeholder={t(($) => $.decision_banner.reject_note_placeholder)}
                    aria-label={t(($) => $.decision_banner.reject_note_placeholder)}
                    disabled={decideApproval.isPending}
                    className="h-8 w-48 text-caption sm:w-64"
                    autoFocus
                  />
                  <Button
                    type="submit"
                    size="sm"
                    variant="destructive"
                    disabled={decideApproval.isPending}
                  >
                    {t(($) => $.decision_banner.confirm_reject)}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={decideApproval.isPending}
                    onClick={() => {
                      setRejecting(false);
                      setRejectNote("");
                    }}
                  >
                    {t(($) => $.decision_banner.cancel)}
                  </Button>
                </form>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={decideApproval.isPending}
                    onClick={() => setRejecting(true)}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    {t(($) => $.decision_banner.reject)}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={decideApproval.isPending}
                    onClick={() => void handleApprovalDecision("approve")}
                  >
                    <Check className="size-3.5" aria-hidden="true" />
                    {t(($) => $.decision_banner.approve)}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {hasForkGate && (
          <div
            data-decision-gate="fork"
            className="flex flex-wrap items-center justify-between gap-2 bg-brand/5 px-4 py-2.5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <GitFork
                aria-hidden="true"
                className="size-4 shrink-0 text-brand"
              />
              <div className="min-w-0 flex-1">
                <span className="text-caption font-semibold text-foreground">
                  {t(($) => $.decision_banner.fork_title)}
                </span>
                <p className="truncate text-caption text-muted-foreground">
                  {t(($) => $.decision_banner.fork_summary, {
                    count: forkCandidateCount,
                  })}
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => setForkDialogOpen(true)}
            >
              <GitFork className="size-3.5" aria-hidden="true" />
              {t(($) => $.decision_banner.compare_and_adopt)}
            </Button>
          </div>
        )}

        {hasCodeReviewGate && (
          <div
            data-decision-gate="code_review"
            className="flex flex-wrap items-center justify-between gap-2 bg-brand/5 px-4 py-2.5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <FileCode2
                aria-hidden="true"
                className="size-4 shrink-0 text-brand"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-caption font-semibold text-foreground">
                    {t(($) => $.decision_banner.code_review_title)}
                  </span>
                  {(item.pending_code_review_files ?? 0) > 0 && (
                    <span className="text-caption text-muted-foreground">
                      {t(($) => $.decision_banner.code_review_files, {
                        count: item.pending_code_review_files!,
                      })}
                    </span>
                  )}
                  {((item.pending_code_review_additions ?? 0) > 0 ||
                    (item.pending_code_review_deletions ?? 0) > 0) && (
                    <span className="inline-flex items-center gap-1 font-mono text-caption tabular-nums">
                      <span className="text-success">
                        +{item.pending_code_review_additions ?? 0}
                      </span>
                      <span className="text-destructive">
                        -{item.pending_code_review_deletions ?? 0}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => setReviewDialogOpen(true)}
            >
              <FileCode2 className="size-3.5" aria-hidden="true" />
              {t(($) => $.decision_banner.review_code)}
            </Button>
          </div>
        )}
      </section>

      {hasForkGate && item.issue_id && (
        <ExecutionTopologyDialog
          open={forkDialogOpen}
          onOpenChange={setForkDialogOpen}
          workspaceId={workspaceId}
          defaultScope="issue"
          initialViewMode="compare"
          issue={{
            id: item.issue_id,
            identifier: item.details?.identifier ?? "",
            title: item.title,
          }}
        />
      )}

      {hasCodeReviewGate && reviewTask && (
        <TaskCodeReviewDialog
          open={reviewDialogOpen}
          onOpenChange={setReviewDialogOpen}
          workspaceId={workspaceId}
          task={reviewTask}
        />
      )}
    </>
  );
}

/**
 * Dedicated in-place decision card for issue-less `agent_approval_required`
 * inbox rows, rendered in the right detail pane when `item.issue_id` is null.
 */
export function InboxApprovalDetail({
  item,
  workspaceId,
}: {
  item: InboxItem;
  workspaceId: string;
}) {
  const { t } = useT("inbox");
  const qc = useQueryClient();
  const decideApproval = useDecideAgentApproval(workspaceId);
  const [rejecting, setRejecting] = useState(false);
  const [rejectNote, setRejectNote] = useState("");
  const approvalId =
    item.pending_approval_id ?? item.details?.approval_id ?? "";

  useEffect(() => {
    setRejecting(false);
    setRejectNote("");
  }, [approvalId]);

  const { data: approval } = useQuery({
    ...agentApprovalDetailOptions(workspaceId, approvalId),
    enabled: Boolean(workspaceId && approvalId),
  });

  const riskClass =
    approval?.risk_class ??
    item.pending_approval_risk_class ??
    item.details?.risk_class ??
    null;
  const summary =
    approval?.summary ??
    item.pending_approval_summary ??
    item.body ??
    t(($) => $.decision_banner.approval_fallback);
  const canDecide = approval
    ? isApprovalPending(approval.status)
    : Boolean(item.pending_approval_id);

  const handleDecision = async (decision: "approve" | "reject", note?: string) => {
    if (!approvalId || decideApproval.isPending) return;
    const trimmedNote = note?.trim();
    try {
      await decideApproval.mutateAsync({
        id: approvalId,
        decision,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
      setRejecting(false);
      setRejectNote("");
      toast.success(
        decision === "approve"
          ? t(($) => $.decision_banner.approved_toast)
          : t(($) => $.decision_banner.rejected_toast),
      );
    } catch (error) {
      const status = readErrorStatus(error);
      if (status === 409) {
        setRejecting(false);
        setRejectNote("");
        refreshApprovalState(qc, workspaceId);
        toast.info(t(($) => $.decision_banner.already_decided));
        return;
      }
      if (status === 403) {
        toast.error(t(($) => $.decision_banner.forbidden));
        return;
      }
      toast.error(readErrorMessage(error) || t(($) => $.decision_banner.decide_failed));
    }
  };

  return (
    <div
      data-inbox-approval-detail=""
      className={cn(
        "mt-4 rounded-lg border p-4",
        canDecide
          ? "border-destructive/30 bg-destructive/5"
          : "border-border bg-muted/30",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <ShieldAlert
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0",
            canDecide ? "text-destructive" : "text-muted-foreground",
          )}
        />
        <span className="text-body font-semibold text-foreground">
          {t(($) => $.decision_banner.approval_title)}
        </span>
        {riskClass && <RiskBadge riskClass={riskClass} />}
        {approval && <StatusBadge status={approval.status} />}
      </div>

      <p className="mt-2 whitespace-pre-wrap text-body text-foreground">
        {summary}
      </p>

      {approval?.plan?.trim() && (
        <div className="mt-3 rounded-md border bg-background/80 p-3">
          <p className="text-caption font-medium text-muted-foreground">
            {t(($) => $.decision_banner.plan_label)}
          </p>
          <p className="mt-1 whitespace-pre-wrap text-caption text-foreground">
            {approval.plan}
          </p>
        </div>
      )}

      {canDecide ? (
        rejecting ? (
          <form
            className="mt-4 flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void handleDecision("reject", rejectNote);
            }}
          >
            <Input
              value={rejectNote}
              onChange={(event) => setRejectNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setRejecting(false);
                  setRejectNote("");
                }
              }}
              placeholder={t(($) => $.decision_banner.reject_note_placeholder)}
              aria-label={t(($) => $.decision_banner.reject_note_placeholder)}
              disabled={decideApproval.isPending}
              className="h-8 max-w-sm flex-1 text-caption"
              autoFocus
            />
            <Button
              type="submit"
              size="sm"
              variant="destructive"
              disabled={decideApproval.isPending}
            >
              {t(($) => $.decision_banner.confirm_reject)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={decideApproval.isPending}
              onClick={() => {
                setRejecting(false);
                setRejectNote("");
              }}
            >
              {t(($) => $.decision_banner.cancel)}
            </Button>
          </form>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={decideApproval.isPending}
              onClick={() => void handleDecision("approve")}
            >
              <Check className="size-3.5" aria-hidden="true" />
              {t(($) => $.decision_banner.approve)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={decideApproval.isPending}
              onClick={() => setRejecting(true)}
            >
              <X className="size-3.5" aria-hidden="true" />
              {t(($) => $.decision_banner.reject)}
            </Button>
          </div>
        )
      ) : (
        <p className="mt-3 text-caption text-muted-foreground">
          {t(($) => $.decision_banner.approval_resolved)}
        </p>
      )}
    </div>
  );
}
