"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, FolderGit2 } from "lucide-react";
import type {
  TaskCodeReviewComment,
  TaskCodeReviewFileSummary,
} from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { statusLetter } from "./code-review-utils";
import {
  UnifiedDiffViewer,
  type DiffViewMode,
  type InlineCommentCreateInput,
} from "./unified-diff-viewer";

interface CodeReviewDiffPaneProps {
  activeFile: TaskCodeReviewFileSummary | null;
  patch: string;
  patchTruncated: boolean;
  isLoadingDiff: boolean;
  interactive: boolean;
  isViewed: boolean;
  onToggleViewed: () => void;
  comments: TaskCodeReviewComment[];
  currentUserId: string | undefined;
  canModerateComments: boolean;
  onCreateComment: (input: InlineCommentCreateInput) => Promise<void>;
  onUpdateComment: (
    commentId: string,
    data: { content?: string; status?: "open" | "resolved" },
  ) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
}

export function CodeReviewDiffPane({
  activeFile,
  patch,
  patchTruncated,
  isLoadingDiff,
  interactive,
  isViewed,
  onToggleViewed,
  comments,
  currentUserId,
  canModerateComments,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
}: CodeReviewDiffPaneProps) {
  const { t } = useT("issues");
  const [diffMode, setDiffMode] = useState<DiffViewMode>("unified");
  const [copiedPath, setCopiedPath] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyPath = () => {
    if (!activeFile) return;
    const copyTarget = activeFile.repo_path
      ? `${activeFile.repo_path}/${activeFile.path}`
      : activeFile.path;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(copyTarget).then(() => {
        setCopiedPath(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedPath(false), 1200);
      });
    }
  };

  if (!activeFile) {
    return (
      <section className="flex min-h-0 min-w-0 flex-col bg-card">
        <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
          {t(($) => $.code_review.no_matching_files)}
        </div>
      </section>
    );
  }

  const badge = statusLetter(activeFile.status);

  return (
    <section className="flex min-h-0 min-w-0 flex-col bg-card">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "flex size-4 shrink-0 items-center justify-center rounded font-mono text-micro font-semibold",
              badge.className,
            )}
          >
            {badge.letter}
          </span>
          {activeFile.repo_path && (
            <span
              data-testid="code-review-active-file-repo"
              className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-micro text-foreground"
            >
              <FolderGit2 className="size-3 text-muted-foreground" />
              <span>{activeFile.repo_path}</span>
              {activeFile.git_branch && (
                <span className="text-muted-foreground">
                  · {activeFile.git_branch}
                </span>
              )}
            </span>
          )}
          <span className="truncate font-mono text-caption font-medium text-foreground">
            {activeFile.old_path
              ? `${activeFile.old_path} → ${activeFile.path}`
              : activeFile.path}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant={isViewed ? "secondary" : "outline"}
            size="sm"
            role="checkbox"
            aria-checked={isViewed}
            data-testid="code-review-viewed-toggle"
            onClick={onToggleViewed}
            className={cn(
              "h-6 gap-1 px-2 text-micro",
              isViewed &&
                "border-success/40 bg-success/15 font-medium text-success-foreground hover:bg-success/20",
            )}
          >
            <Check
              className={cn(
                "size-3",
                isViewed ? "opacity-100" : "opacity-45",
              )}
              aria-hidden="true"
            />
            <span>{t(($) => $.code_review.viewed_label)}</span>
          </Button>
          <div className="inline-flex rounded-md border border-border/70 bg-muted p-0.5">
            <button
              type="button"
              onClick={() => setDiffMode("unified")}
              className={cn(
                "rounded px-2 py-0.5 text-micro font-medium transition-colors",
                diffMode === "unified"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(($) => $.code_review.view_unified)}
            </button>
            <button
              type="button"
              onClick={() => setDiffMode("split")}
              className={cn(
                "rounded px-2 py-0.5 text-micro font-medium transition-colors",
                diffMode === "split"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(($) => $.code_review.view_split)}
            </button>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopyPath}
            className="h-6 gap-1 px-2 text-micro"
          >
            <Copy className="size-3" />
            {copiedPath
              ? t(($) => $.code_review.copied)
              : t(($) => $.code_review.copy_path)}
          </Button>
        </div>
      </div>

      <UnifiedDiffViewer
        repoPath={activeFile.repo_path ?? ""}
        path={activeFile.path}
        patch={patch}
        isBinary={activeFile.is_binary}
        truncated={patchTruncated}
        mode={diffMode}
        isLoading={isLoadingDiff && activeFile.is_binary !== true}
        interactive={interactive}
        comments={comments}
        currentUserId={currentUserId}
        canModerateComments={canModerateComments}
        onCreateComment={onCreateComment}
        onUpdateComment={onUpdateComment}
        onDeleteComment={onDeleteComment}
      />
    </section>
  );
}
