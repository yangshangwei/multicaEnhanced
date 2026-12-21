"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Send } from "lucide-react";
import type {
  TaskCodeReviewSubmission,
  TaskCodeReviewVerdict,
} from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

export interface CodeReviewSubmitInput {
  verdict: TaskCodeReviewVerdict;
  summary: string;
  dispatchToAgent: boolean;
}

interface CodeReviewSubmitPopoverProps {
  hasIssue: boolean;
  unsentOpenCommentsCount: number;
  submissions: TaskCodeReviewSubmission[];
  isPending: boolean;
  onSubmit: (input: CodeReviewSubmitInput) => Promise<boolean>;
}

export function CodeReviewSubmitPopover({
  hasIssue,
  unsentOpenCommentsCount,
  submissions,
  isPending,
  onSubmit,
}: CodeReviewSubmitPopoverProps) {
  const { t } = useT("issues");
  const [submitOpen, setSubmitOpen] = useState(false);
  const [verdict, setVerdict] =
    useState<TaskCodeReviewVerdict>("changes_requested");
  const [reviewSummary, setReviewSummary] = useState("");
  const [dispatchToAgent, setDispatchToAgent] = useState(true);

  const handleOpenChange = (nextOpen: boolean) => {
    setSubmitOpen(nextOpen);
    if (nextOpen) {
      const defaultVerdict: TaskCodeReviewVerdict =
        unsentOpenCommentsCount > 0 ? "changes_requested" : "approved";
      setVerdict(defaultVerdict);
      setDispatchToAgent(defaultVerdict === "changes_requested");
    }
  };

  const handleSelectVerdict = (next: TaskCodeReviewVerdict) => {
    setVerdict(next);
    setDispatchToAgent(next === "changes_requested");
  };

  const canConfirmSubmit =
    verdict === "approved" ||
    reviewSummary.trim().length > 0 ||
    unsentOpenCommentsCount > 0;

  const handleConfirm = async () => {
    if (!canConfirmSubmit || isPending) return;
    const ok = await onSubmit({
      verdict,
      summary: reviewSummary.trim(),
      dispatchToAgent,
    });
    if (ok) {
      setReviewSummary("");
      setSubmitOpen(false);
    }
  };

  return (
    <Popover open={submitOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="sm"
            data-testid="code-review-submit-trigger"
            className="h-7 gap-1.5 px-2.5 text-caption"
          />
        }
      >
        <Send className="size-3" />
        <span>{t(($) => $.code_review.submit_review_button)}</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-96 space-y-3 p-3.5"
        data-testid="code-review-submit-popover"
      >
        <div className="text-body font-semibold text-foreground">
          {t(($) => $.code_review.submit_review_title)}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-testid="code-review-verdict-approve"
            data-active={verdict === "approved" || undefined}
            onClick={() => handleSelectVerdict("approved")}
            className={cn(
              "rounded-md border p-2 text-left transition-colors",
              verdict === "approved"
                ? "border-success bg-success/10 text-foreground"
                : "border-border bg-background text-muted-foreground hover:bg-accent/50",
            )}
          >
            <div className="flex items-center gap-1.5 text-caption font-medium text-foreground">
              <CheckCircle2 className="size-3.5 text-success-foreground" />
              <span>{t(($) => $.code_review.verdict_approve_label)}</span>
            </div>
            <p className="mt-0.5 text-micro text-muted-foreground">
              {t(($) => $.code_review.verdict_approve_desc)}
            </p>
          </button>

          <button
            type="button"
            data-testid="code-review-verdict-changes"
            data-active={verdict === "changes_requested" || undefined}
            onClick={() => handleSelectVerdict("changes_requested")}
            className={cn(
              "rounded-md border p-2 text-left transition-colors",
              verdict === "changes_requested"
                ? "border-warning bg-warning/10 text-foreground"
                : "border-border bg-background text-muted-foreground hover:bg-accent/50",
            )}
          >
            <div className="flex items-center gap-1.5 text-caption font-medium text-foreground">
              <AlertTriangle className="size-3.5 text-warning-foreground" />
              <span>{t(($) => $.code_review.verdict_changes_label)}</span>
            </div>
            <p className="mt-0.5 text-micro text-muted-foreground">
              {t(($) => $.code_review.verdict_changes_desc)}
            </p>
          </button>
        </div>

        {verdict === "changes_requested" && unsentOpenCommentsCount > 0 && (
          <div className="rounded-md border border-info/30 bg-info/10 px-2.5 py-1.5 text-micro text-info-foreground">
            {t(($) => $.code_review.pending_comments_bundle, {
              count: unsentOpenCommentsCount,
            })}
          </div>
        )}

        <div className="space-y-1">
          <label
            htmlFor="code-review-summary-input"
            className="text-micro font-medium text-muted-foreground"
          >
            {t(($) => $.code_review.summary_label)}
          </label>
          <textarea
            id="code-review-summary-input"
            rows={3}
            value={reviewSummary}
            onChange={(e) => setReviewSummary(e.target.value)}
            placeholder={
              verdict === "approved"
                ? t(($) => $.code_review.summary_placeholder_approve)
                : t(($) => $.code_review.summary_placeholder_changes)
            }
            className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-1.5 text-caption text-foreground placeholder:text-faint-foreground focus:border-brand focus:outline-none"
          />
        </div>

        {hasIssue && (
          <label className="flex cursor-pointer items-start gap-2 text-caption text-foreground">
            <Checkbox
              checked={dispatchToAgent}
              onCheckedChange={(checked) =>
                setDispatchToAgent(checked === true)
              }
              className="mt-0.5"
            />
            <span>
              {verdict === "changes_requested"
                ? t(($) => $.code_review.dispatch_to_agent_label)
                : t(($) => $.code_review.sync_approval_to_issue_label)}
            </span>
          </label>
        )}

        {!canConfirmSubmit && (
          <p className="text-micro text-warning-foreground">
            {t(($) => $.code_review.submit_changes_validation)}
          </p>
        )}

        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setSubmitOpen(false)}
            className="h-7 px-2.5 text-caption"
          >
            {t(($) => $.code_review.comment_cancel)}
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="code-review-submit-confirm"
            disabled={!canConfirmSubmit || isPending}
            onClick={() => void handleConfirm()}
            className="h-7 px-3 text-caption"
          >
            {isPending
              ? t(($) => $.code_review.submitting)
              : t(($) => $.code_review.submit_action)}
          </Button>
        </div>

        {submissions.length > 0 && (
          <div className="space-y-1.5 border-t border-border/70 pt-2.5">
            <div className="text-micro font-medium text-muted-foreground">
              {t(($) => $.code_review.recent_submissions_title)}
            </div>
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {submissions.slice(0, 5).map((sub) => (
                <div
                  key={sub.id}
                  className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1 text-micro"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        "font-medium",
                        sub.verdict === "approved"
                          ? "text-success-foreground"
                          : "text-warning-foreground",
                      )}
                    >
                      {sub.verdict === "approved"
                        ? t(($) => $.code_review.verdict_approved)
                        : t(($) => $.code_review.verdict_changes_requested)}
                    </span>
                    <span className="truncate text-muted-foreground">
                      {sub.reviewer_name || sub.reviewer_id}
                    </span>
                  </div>
                  {sub.comment_count > 0 && (
                    <span className="shrink-0 text-muted-foreground">
                      {t(($) => $.code_review.submission_comments_count, {
                        count: sub.comment_count,
                      })}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
