"use client";

import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCompareArrows,
  GitPullRequest,
  Lock,
  MessageSquare,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  AgentTask,
  CodeReviewDiffScope,
  GitHubPullRequestState,
  TaskCodeReviewComment,
  TaskCodeReviewRoundSummary,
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
import { fileCommentKey } from "./code-review-utils";

export interface LinkedPullRequestSummary {
  number: number;
  title: string;
  html_url: string;
  state?: GitHubPullRequestState;
  provider?: "github" | "forgejo" | "gitea" | "gitlab";
  merged_at?: string | null;
}

interface CodeReviewHeaderProps {
  task: AgentTask;
  activeTaskId: string;
  review: TaskCodeReviewSummary | undefined;
  rounds: TaskCodeReviewRoundSummary[];
  diffScope: CodeReviewDiffScope;
  onSelectRound: (taskId: string) => void;
  onSelectDiffScope: (scope: CodeReviewDiffScope) => void;
  priorOpenComments: TaskCodeReviewComment[];
  roundNumberByTaskId: Map<string, number>;
  onJumpToFileKey: (fileKey: string) => void;
  onResolvePriorComment: (comment: TaskCodeReviewComment) => Promise<void>;
  resolvingCommentId: string | null;
  isLive: boolean;
  isWorktree: boolean;
  isInPlace: boolean;
  isMultiRepo: boolean;
  changedRepoCount: number;
  totalRepoCount: number;
  viewedFilesCount: number;
  totalReviewableFiles: number;
  openCommentsCount: number;
  unsentOpenCommentsCount: number;
  submissions: TaskCodeReviewSubmission[];
  canSubmitReview: boolean;
  submittingReview: boolean;
  refreshingReview: boolean;
  primaryPR: LinkedPullRequestSummary | null;
  onOpenPRDialog: () => void;
  onSubmitReview: (input: CodeReviewSubmitInput) => Promise<boolean>;
  onRefresh: () => void;
  onClose: () => void;
}

export function CodeReviewHeader({
  task,
  activeTaskId,
  review,
  rounds,
  diffScope,
  onSelectRound,
  onSelectDiffScope,
  priorOpenComments,
  roundNumberByTaskId,
  onJumpToFileKey,
  onResolvePriorComment,
  resolvingCommentId,
  isLive,
  isWorktree,
  isInPlace,
  isMultiRepo,
  changedRepoCount,
  totalRepoCount,
  viewedFilesCount,
  totalReviewableFiles,
  openCommentsCount,
  unsentOpenCommentsCount,
  submissions,
  canSubmitReview,
  submittingReview,
  refreshingReview,
  primaryPR,
  onOpenPRDialog,
  onSubmitReview,
  onRefresh,
  onClose,
}: CodeReviewHeaderProps) {
  const { t } = useT("issues");
  const { t: kbT } = useT("knowledge");
  const currentWorkspace = useCurrentWorkspace();
  const [priorOpenExpanded, setPriorOpenExpanded] = useState(false);
  const [distillOpen, setDistillOpen] = useState(false);
  const reviewStatus = review?.review_status ?? "pending";

  const showRoundControls =
    rounds.length > 1 ||
    review?.interdiff_available === true ||
    review?.cumulative_available === true;
  const interdiffAvailable = review?.interdiff_available === true;
  const cumulativeAvailable = review?.cumulative_available === true;
  const effectiveScope: CodeReviewDiffScope = review?.diff_scope ?? diffScope;
  const prevReviewedRoundNumber = review?.previous_reviewed_task_id
    ? roundNumberByTaskId.get(review.previous_reviewed_task_id)
    : undefined;
  const showNonContiguousNotice =
    review?.available === true &&
    review.interdiff_continuity === "non_contiguous" &&
    !interdiffAvailable &&
    prevReviewedRoundNumber !== undefined;

  const viewedPercent =
    totalReviewableFiles > 0
      ? Math.round((viewedFilesCount / totalReviewableFiles) * 100)
      : 0;

  const prStateBadge = primaryPR
    ? (() => {
        const effectiveState = primaryPR.merged_at
          ? "merged"
          : (primaryPR.state ?? "open");
        switch (effectiveState) {
          case "merged":
            return {
              label: t(($) => $.code_review.pr_state_merged),
              className:
                "border border-skill-research/25 bg-skill-research/10 text-skill-research",
            };
          case "closed":
            return {
              label: t(($) => $.code_review.pr_state_closed),
              className: "bg-destructive/15 text-destructive-foreground",
            };
          case "draft":
            return {
              label: t(($) => $.code_review.pr_state_draft),
              className: "bg-muted text-muted-foreground",
            };
          case "open":
          default:
            return {
              label: t(($) => $.code_review.pr_state_open),
              className: "bg-success/15 text-success-foreground",
            };
        }
      })()
    : null;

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

            {review?.available === true && totalReviewableFiles > 0 && (
              <span
                data-testid="code-review-viewed-progress"
                className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-2.5 py-0.5 text-micro font-medium text-foreground tabular-nums"
              >
                <span>
                  {t(($) => $.code_review.viewed_progress, {
                    viewed: viewedFilesCount,
                    total: totalReviewableFiles,
                  })}
                </span>
                <span
                  aria-hidden="true"
                  className="h-1.5 w-14 overflow-hidden rounded-full bg-muted"
                >
                  <span
                    className={cn(
                      "block h-full rounded-full transition-all duration-150",
                      viewedFilesCount === totalReviewableFiles
                        ? "bg-success"
                        : "bg-brand",
                    )}
                    style={{ width: `${viewedPercent}%` }}
                  />
                </span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {review?.available === true && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="code-review-pr-trigger"
                onClick={onOpenPRDialog}
                className="h-7 gap-1 px-2 text-caption"
              >
                <GitPullRequest className="size-3" aria-hidden="true" />
                <span>
                  {primaryPR
                    ? t(($) => $.code_review.pr_update_trigger)
                    : t(($) => $.code_review.pr_create_trigger)}
                </span>
              </Button>
            )}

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
            sourceRefId={activeTaskId}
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
              {effectiveScope === "interdiff" && prevReviewedRoundNumber
                ? t(($) => $.code_review.interdiff_banner_summary, {
                    round: prevReviewedRoundNumber,
                    files: review?.total_files ?? 0,
                  })
                : effectiveScope === "cumulative"
                  ? t(($) => $.code_review.cumulative_banner_summary, {
                      files: review?.total_files ?? 0,
                    })
                  : t(($) => $.code_review.baseline_hint)}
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
                {primaryPR.provider === "gitlab"
                  ? t(($) => $.code_review.mr_number, {
                      number: primaryPR.number,
                    })
                  : t(($) => $.code_review.pr_number, {
                      number: primaryPR.number,
                    })}
              </span>
              {prStateBadge && (
                <span
                  data-testid="code-review-pr-state"
                  className={cn(
                    "rounded px-1.5 py-0.25 text-micro font-medium",
                    prStateBadge.className,
                  )}
                >
                  {prStateBadge.label}
                </span>
              )}
              <span className="max-w-44 truncate text-muted-foreground">
                {primaryPR.title}
              </span>
              <span className="border-l border-border pl-1.5 text-muted-foreground">
                {t(($) => $.code_review.pr_readonly_tag)}
              </span>
            </a>
          )}
        </div>

        {/* Multi-round selector & Interdiff / Round / Cumulative scope controls */}
        {showRoundControls && (
          <div
            data-testid="code-review-round-controls"
            className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              {rounds.length > 1 && (
                <label className="inline-flex items-center gap-1.5 text-micro text-muted-foreground">
                  <GitCompareArrows className="size-3 shrink-0" />
                  <select
                    data-testid="code-review-round-select"
                    aria-label={t(($) => $.code_review.round_selector_aria)}
                    value={activeTaskId}
                    onChange={(e) => onSelectRound(e.target.value)}
                    className="h-6 rounded-md border border-border bg-background px-2 text-micro font-medium text-foreground focus:border-brand focus:outline-none"
                  >
                    {rounds.map((r) => {
                      const verdictSuffix =
                        r.review_status === "approved"
                          ? ` · ${t(($) => $.code_review.verdict_approved)}`
                          : r.review_status === "changes_requested"
                            ? ` · ${t(($) => $.code_review.verdict_changes_requested)}`
                            : "";
                      return (
                        <option key={r.task_id} value={r.task_id}>
                          {t(($) => $.code_review.round_label, {
                            round: r.round_number,
                          })}
                          {` (${r.total_files})`}
                          {verdictSuffix}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}

              <div
                role="tablist"
                data-testid="code-review-scope-tabs"
                className="inline-flex rounded-md border border-border/80 bg-muted p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="code-review-scope-interdiff"
                  aria-selected={effectiveScope === "interdiff"}
                  disabled={!interdiffAvailable}
                  title={
                    !interdiffAvailable
                      ? t(($) => $.code_review.scope_unavailable_hint)
                      : undefined
                  }
                  onClick={() => onSelectDiffScope("interdiff")}
                  className={cn(
                    "rounded px-2 py-0.5 text-micro font-medium transition-colors",
                    effectiveScope === "interdiff"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                    "disabled:cursor-not-allowed disabled:opacity-45",
                  )}
                >
                  {t(($) => $.code_review.scope_interdiff)}
                  {interdiffAvailable &&
                    typeof review?.interdiff_total_files === "number" && (
                      <span className="ml-1 font-mono opacity-80">
                        ({review.interdiff_total_files})
                      </span>
                    )}
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="code-review-scope-round"
                  aria-selected={effectiveScope === "round"}
                  onClick={() => onSelectDiffScope("round")}
                  className={cn(
                    "rounded px-2 py-0.5 text-micro font-medium transition-colors",
                    effectiveScope === "round"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(($) => $.code_review.scope_round)}
                  {typeof (review?.round_total_files ?? review?.total_files) ===
                    "number" && (
                    <span className="ml-1 font-mono opacity-80">
                      ({review?.round_total_files ?? review?.total_files})
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="code-review-scope-cumulative"
                  aria-selected={effectiveScope === "cumulative"}
                  disabled={!cumulativeAvailable}
                  title={
                    !cumulativeAvailable
                      ? t(($) => $.code_review.scope_unavailable_hint)
                      : undefined
                  }
                  onClick={() => onSelectDiffScope("cumulative")}
                  className={cn(
                    "rounded px-2 py-0.5 text-micro font-medium transition-colors",
                    effectiveScope === "cumulative"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                    "disabled:cursor-not-allowed disabled:opacity-45",
                  )}
                >
                  {t(($) => $.code_review.scope_cumulative)}
                  {cumulativeAvailable &&
                    typeof review?.cumulative_total_files === "number" && (
                      <span className="ml-1 font-mono opacity-80">
                        ({review.cumulative_total_files})
                      </span>
                    )}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Non-contiguous interdiff warning */}
      {showNonContiguousNotice && (
        <div
          data-testid="code-review-non-contiguous-banner"
          className="flex shrink-0 items-center gap-2 border-b border-warning/35 bg-warning/10 px-4 py-1.5 text-caption text-warning-foreground"
        >
          <AlertTriangle className="size-3.5 shrink-0" />
          <span>
            {t(($) => $.code_review.interdiff_non_contiguous_banner, {
              round: prevReviewedRoundNumber,
            })}
          </span>
        </div>
      )}

      {/* Prior-round open comments checklist */}
      {priorOpenComments.length > 0 && (
        <div
          data-testid="code-review-prior-open-comments"
          className="shrink-0 border-b border-info/30 bg-info/5 px-4 py-1.5 text-caption"
        >
          <button
            type="button"
            data-testid="code-review-prior-open-comments-toggle"
            onClick={() => setPriorOpenExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 text-left text-info-foreground"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <MessageSquare className="size-3.5 shrink-0" />
              {t(($) => $.code_review.prior_open_comments_title, {
                count: priorOpenComments.length,
              })}
            </span>
            <ChevronDown
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                priorOpenExpanded && "rotate-180",
              )}
            />
          </button>
          {priorOpenExpanded && (
            <div className="mt-2 max-h-36 space-y-1.5 overflow-y-auto pb-1">
              {priorOpenComments.map((comment) => {
                const roundNum = roundNumberByTaskId.get(comment.task_id);
                const key = fileCommentKey(comment.repo_path, comment.file_path);
                return (
                  <div
                    key={comment.id}
                    data-testid={`prior-open-comment-${comment.id}`}
                    className="flex items-start justify-between gap-2 rounded-md border border-border/70 bg-card px-2.5 py-1.5 text-micro"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-muted-foreground">
                        {roundNum !== undefined && (
                          <span className="rounded bg-muted px-1 py-0.25 font-sans text-foreground">
                            {t(($) => $.code_review.prior_open_comments_from_round, {
                              round: roundNum,
                            })}
                          </span>
                        )}
                        <span className="truncate text-foreground">
                          {comment.file_path}:{comment.line_number}
                        </span>
                      </div>
                      <p className="line-clamp-2 text-caption text-foreground">
                        {comment.content}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-micro"
                        onClick={() => onJumpToFileKey(key)}
                      >
                        {t(($) => $.code_review.prior_open_comments_jump)}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={resolvingCommentId === comment.id}
                        className="h-6 gap-1 px-2 text-micro"
                        onClick={() => void onResolvePriorComment(comment)}
                      >
                        <Check className="size-3" />
                        {t(($) => $.code_review.prior_open_comments_resolve)}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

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
