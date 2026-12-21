"use client";

import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Lock,
  MessageSquare,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  AgentTask,
  TaskCodeReviewSubmission,
  TaskCodeReviewSummary,
} from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useState } from "react";
import { useCurrentWorkspace } from "@multica/core/paths";
import { useT } from "../i18n";
import { DistillToKnowledgeDialog } from "../knowledge";
import {
  CodeReviewSubmitPopover,
  type CodeReviewSubmitInput,
} from "./code-review-submit-popover";

export interface LinkedPullRequestSummary {
  number: number;
  title: string;
  html_url: string;
}

interface CodeReviewHeaderProps {
  task: AgentTask;
  review: TaskCodeReviewSummary | undefined;
  isLive: boolean;
  isWorktree: boolean;
  isInPlace: boolean;
  isMultiRepo: boolean;
  changedRepoCount: number;
  totalRepoCount: number;
  openCommentsCount: number;
  unsentOpenCommentsCount: number;
  submissions: TaskCodeReviewSubmission[];
  canSubmitReview: boolean;
  submittingReview: boolean;
  refreshingReview: boolean;
  primaryPR: LinkedPullRequestSummary | null;
  onSubmitReview: (input: CodeReviewSubmitInput) => Promise<boolean>;
  onRefresh: () => void;
  onClose: () => void;
}

export function CodeReviewHeader({
  task,
  review,
  isLive,
  isWorktree,
  isInPlace,
  isMultiRepo,
  changedRepoCount,
  totalRepoCount,
  openCommentsCount,
  unsentOpenCommentsCount,
  submissions,
  canSubmitReview,
  submittingReview,
  refreshingReview,
  primaryPR,
  onSubmitReview,
  onRefresh,
  onClose,
}: CodeReviewHeaderProps) {
  const { t } = useT("issues");
  const { t: kbT } = useT("knowledge");
  const currentWorkspace = useCurrentWorkspace();
  const [distillOpen, setDistillOpen] = useState(false);
  const reviewStatus = review?.review_status ?? "pending";

  return (
    <>
      {/* Header */}
      <div className="shrink-0 space-y-2 border-b border-border bg-card px-4 py-3">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <FileDiff className="size-4 shrink-0 text-muted-foreground" />
            <span className="text-body font-semibold text-foreground">
              {t(($) => $.code_review.dialog_title)}
            </span>

            {isLive ? (
              <span
                data-testid="code-review-live-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-info/30 bg-info/10 px-2 py-0.5 text-micro font-medium text-info-foreground"
              >
                <span className="size-1.5 animate-pulse rounded-full bg-info" />
                {t(($) => $.code_review.status_live)}
              </span>
            ) : review?.is_final === true ? (
              <span
                data-testid="code-review-frozen-badge"
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground"
              >
                <Lock className="size-3" />
                {t(($) => $.code_review.status_frozen)}
              </span>
            ) : null}

            {isWorktree ? (
              <span className="inline-flex items-center rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-micro font-medium text-success-foreground">
                {t(($) => $.code_review.mode_worktree)}
              </span>
            ) : isInPlace ? (
              <span className="inline-flex items-center rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-micro font-medium text-warning-foreground">
                {t(($) => $.code_review.mode_in_place)}
              </span>
            ) : null}

            {review?.available === true && reviewStatus !== "pending" && (
              <span
                data-testid="code-review-verdict-badge"
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-micro font-medium",
                  reviewStatus === "approved"
                    ? "border-success/35 bg-success/15 text-success-foreground"
                    : "border-warning/40 bg-warning/15 text-warning-foreground",
                )}
              >
                {reviewStatus === "approved" ? (
                  <CheckCircle2 className="size-3" />
                ) : (
                  <AlertTriangle className="size-3" />
                )}
                <span>
                  {reviewStatus === "approved"
                    ? t(($) => $.code_review.verdict_approved)
                    : t(($) => $.code_review.verdict_changes_requested)}
                </span>
              </span>
            )}

            {openCommentsCount > 0 && (
              <span
                data-testid="code-review-open-comments-badge"
                className="inline-flex items-center gap-1 rounded-full border border-info/30 bg-info/10 px-2 py-0.5 text-micro font-medium text-info-foreground"
              >
                <MessageSquare className="size-3" />
                <span>
                  {t(($) => $.code_review.open_comments_badge, {
                    count: openCommentsCount,
                  })}
                </span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {currentWorkspace?.id && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDistillOpen(true)}
                className="h-7 gap-1 px-2 text-caption"
                title={kbT(($) => $.distill.trigger_tooltip)}
              >
                <BookOpen className="size-3" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {kbT(($) => $.distill.trigger_label)}
                </span>
              </Button>
            )}

            {canSubmitReview && (
              <CodeReviewSubmitPopover
                hasIssue={Boolean(task.issue_id)}
                unsentOpenCommentsCount={unsentOpenCommentsCount}
                submissions={submissions}
                isPending={submittingReview}
                onSubmit={onSubmitReview}
              />
            )}

            {isLive && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefresh}
                disabled={refreshingReview}
                className="h-7 gap-1 px-2 text-caption"
              >
                <RefreshCw
                  className={cn("size-3", refreshingReview && "animate-spin")}
                />
                {t(($) => $.code_review.refresh)}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t(($) => $.code_review.close)}
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>
        {distillOpen && currentWorkspace?.id && (
          <DistillToKnowledgeDialog
            open={distillOpen}
            onOpenChange={setDistillOpen}
            sourceType="code_review"
            sourceWorkspaceId={currentWorkspace.id}
            sourceRefId={task.id}
          />
        )}

        {/* Context strip: relative dir, branch or multi-repo count, and read-only linked PR */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-muted-foreground">
          <div className="flex min-w-0 flex-wrap items-center gap-2 font-mono">
            {(review?.relative_work_dir || task.relative_work_dir) && (
              <span className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-0.5 text-foreground">
                <FolderGit2 className="size-3 shrink-0 text-muted-foreground" />
                <span>
                  {review?.relative_work_dir || task.relative_work_dir}
                </span>
              </span>
            )}
            {isMultiRepo ? (
              <span
                data-testid="code-review-multi-repo-badge"
                className="inline-flex items-center gap-1 rounded-md border border-info/30 bg-info/10 px-2 py-0.5 font-sans text-info-foreground"
              >
                <GitBranch className="size-3 shrink-0" />
                <span>
                  {t(($) => $.code_review.repos_summary, {
                    changed: changedRepoCount,
                    total: totalRepoCount,
                  })}
                </span>
              </span>
            ) : (
              (review?.git_branch || task.branch_name) && (
                <span className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-0.5 text-foreground">
                  <GitBranch className="size-3 shrink-0 text-muted-foreground" />
                  <span>{review?.git_branch || task.branch_name}</span>
                </span>
              )
            )}
            <span className="font-sans">
              {t(($) => $.code_review.baseline_hint)}
            </span>
          </div>

          {primaryPR && (
            <a
              data-testid="code-review-readonly-pr"
              href={primaryPR.html_url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 text-micro text-foreground transition-colors hover:bg-accent"
            >
              <GitPullRequest className="size-3 shrink-0 text-success-foreground" />
              <span className="font-medium">
                {t(($) => $.code_review.pr_number, {
                  number: primaryPR.number,
                })}
              </span>
              <span className="max-w-44 truncate text-muted-foreground">
                {primaryPR.title}
              </span>
              <span className="border-l border-border pl-1.5 text-muted-foreground">
                {t(($) => $.code_review.pr_readonly_tag)}
              </span>
            </a>
          )}
        </div>
      </div>

      {/* In-place concurrent manual edit disclosure banner */}
      {review?.available === true && isInPlace && (
        <div
          data-testid="code-review-inplace-banner"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/35 bg-warning/10 px-4 py-2 text-caption text-warning-foreground"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="size-3.5 shrink-0" />
            <span>
              {review.concurrent_edit_detected === true
                ? t(($) => $.code_review.in_place_concurrent_detected)
                : t(($) => $.code_review.in_place_disclosure)}
            </span>
          </div>
          <span className="shrink-0 font-mono text-micro opacity-85">
            {t(($) => $.code_review.readonly_guard)}
          </span>
        </div>
      )}
    </>
  );
}
