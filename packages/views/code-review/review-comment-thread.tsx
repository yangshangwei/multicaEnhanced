"use client";

import { useState } from "react";
import { Check, Pencil, RotateCcw, Send, Trash2 } from "lucide-react";
import type { TaskCodeReviewComment } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

interface InlineCommentComposerProps {
  lineLabel: string;
  initialValue?: string;
  submitLabel?: string;
  onSubmit: (content: string) => Promise<void>;
  onCancel: () => void;
}

export function InlineCommentComposer({
  lineLabel,
  initialValue = "",
  submitLabel,
  onSubmit,
  onCancel,
}: InlineCommentComposerProps) {
  const { t } = useT("issues");
  const [content, setContent] = useState(initialValue);
  const [submitting, setSubmitting] = useState(false);

  const trimmed = content.trim();

  const handleSubmit = async () => {
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(trimmed);
      setContent("");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="code-review-inline-composer"
      className="space-y-2 rounded-md border border-border bg-card p-2.5 font-sans shadow-xs"
    >
      <div className="flex items-center justify-between text-micro text-muted-foreground">
        <span className="font-mono">{lineLabel}</span>
      </div>
      <textarea
        autoFocus
        rows={3}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void handleSubmit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder={t(($) => $.code_review.line_comment_placeholder)}
        className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-1.5 text-caption text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none"
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onCancel}
          className="h-7 px-2.5 text-caption"
        >
          {t(($) => $.code_review.comment_cancel)}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!trimmed || submitting}
          onClick={() => void handleSubmit()}
          className="h-7 px-2.5 text-caption"
        >
          {submitLabel ?? t(($) => $.code_review.comment_submit)}
        </Button>
      </div>
    </div>
  );
}

interface InlineCommentCardProps {
  comment: TaskCodeReviewComment;
  showLineBadge?: boolean;
  currentUserId?: string;
  canModerate?: boolean;
  onUpdate?: (
    commentId: string,
    data: { content?: string; status?: "open" | "resolved" },
  ) => Promise<void>;
  onDelete?: (commentId: string) => Promise<void>;
}

export function InlineCommentCard({
  comment,
  showLineBadge = false,
  currentUserId,
  canModerate = false,
  onUpdate,
  onDelete,
}: InlineCommentCardProps) {
  const { t } = useT("issues");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const isAuthor = Boolean(currentUserId && comment.author_id === currentUserId);
  const canDelete = isAuthor || canModerate;
  const isResolved = comment.status === "resolved";
  const lineLabel =
    comment.side === "old"
      ? t(($) => $.code_review.comment_old_line_label, {
          line: comment.line_number,
        })
      : t(($) => $.code_review.comment_line_label, {
          line: comment.line_number,
        });

  const handleToggleResolve = async () => {
    if (!onUpdate || busy) return;
    setBusy(true);
    try {
      await onUpdate(comment.id, {
        status: isResolved ? "open" : "resolved",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!onDelete || busy) return;
    setBusy(true);
    try {
      await onDelete(comment.id);
    } finally {
      setBusy(false);
    }
  };

  if (editing && onUpdate) {
    return (
      <InlineCommentComposer
        lineLabel={lineLabel}
        initialValue={comment.content}
        submitLabel={t(($) => $.code_review.comment_save)}
        onSubmit={async (nextContent) => {
          await onUpdate(comment.id, { content: nextContent });
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <div
      data-testid={`code-review-comment-${comment.id}`}
      className={cn(
        "rounded-md border border-border bg-card px-3 py-2 font-sans text-caption",
        isResolved && "opacity-75",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-medium text-foreground">
            {comment.author_name || comment.author_id}
          </span>
          {showLineBadge && (
            <span className="rounded bg-muted px-1.5 py-0.25 font-mono text-micro text-muted-foreground">
              {lineLabel}
            </span>
          )}
          {isResolved && (
            <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-1.5 py-0.25 text-micro font-medium text-success-foreground">
              <Check className="size-2.5" />
              {t(($) => $.code_review.comment_resolved_badge)}
            </span>
          )}
          {comment.dispatched_at && (
            <span className="inline-flex items-center gap-1 rounded-full border border-info/30 bg-info/10 px-1.5 py-0.25 text-micro font-medium text-info-foreground">
              <Send className="size-2.5" />
              {t(($) => $.code_review.comment_dispatched_badge)}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onUpdate && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggleResolve()}
              title={
                isResolved
                  ? t(($) => $.code_review.comment_reopen)
                  : t(($) => $.code_review.comment_resolve)
              }
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-micro text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              {isResolved ? (
                <>
                  <RotateCcw className="size-3" />
                  <span>{t(($) => $.code_review.comment_reopen)}</span>
                </>
              ) : (
                <>
                  <Check className="size-3" />
                  <span>{t(($) => $.code_review.comment_resolve)}</span>
                </>
              )}
            </button>
          )}
          {isAuthor && onUpdate && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditing(true)}
              aria-label={t(($) => $.code_review.comment_edit)}
              title={t(($) => $.code_review.comment_edit)}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <Pencil className="size-3" />
            </button>
          )}
          {canDelete && onDelete && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDelete()}
              aria-label={t(($) => $.code_review.comment_delete)}
              title={t(($) => $.code_review.comment_delete)}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-foreground disabled:opacity-50"
            >
              <Trash2 className="size-3" />
            </button>
          )}
        </div>
      </div>

      {showLineBadge && comment.code_excerpt && (
        <pre className="mt-1.5 overflow-x-auto rounded bg-muted/60 px-2 py-1 font-mono text-micro text-muted-foreground">
          {comment.code_excerpt}
        </pre>
      )}
      <p className="mt-1.5 whitespace-pre-wrap break-words text-caption text-foreground">
        {comment.content}
      </p>
    </div>
  );
}
