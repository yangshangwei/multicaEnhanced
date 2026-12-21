"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileDiff, FolderGit2 } from "lucide-react";
import { toast } from "sonner";
import { useAuthStore } from "@multica/core/auth";
import {
  useCreateTaskCodeReviewComment,
  useDeleteTaskCodeReviewComment,
  useSubmitTaskCodeReview,
  useTaskCodeReview,
  useTaskCodeReviewFileDiff,
  useUpdateTaskCodeReviewComment,
} from "@multica/core/code-review";
import { issuePullRequestsOptions } from "@multica/core/github";
import { useOptionalWorkspaceId } from "@multica/core/hooks";
import { memberListOptions } from "@multica/core/workspace/queries";
import type { AgentTask, TaskCodeReviewFileSummary } from "@multica/core/types";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { useT } from "../i18n";
import { CodeReviewDiffPane } from "./code-review-diff-pane";
import { CodeReviewFileSidebar } from "./code-review-file-sidebar";
import { CodeReviewHeader } from "./code-review-header";
import type { CodeReviewSubmitInput } from "./code-review-submit-popover";
import {
  buildChangedRepoSummaries,
  countOpenCommentsByFile,
  fileCommentKey,
  filterReviewFiles,
  groupReviewFiles,
  isActiveTaskStatus,
} from "./code-review-utils";
import type { InlineCommentCreateInput } from "./unified-diff-viewer";

interface TaskCodeReviewDialogProps {
  task: AgentTask;
  workspaceId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function TaskCodeReviewDialog({
  task,
  workspaceId: explicitWorkspaceId,
  open,
  onOpenChange,
}: TaskCodeReviewDialogProps) {
  const contextWorkspaceId = useOptionalWorkspaceId();
  const wsId = explicitWorkspaceId ?? contextWorkspaceId ?? "";
  const currentUserId = useAuthStore((s) => s.user?.id);
  const { t } = useT("issues");

  const [selectedFileKey, setSelectedFileKey] = useState<string | null>(null);
  const [selectedRepoFilter, setSelectedRepoFilter] = useState<string | null>(
    null,
  );
  const [searchQuery, setSearchQuery] = useState("");

  const isRunning = isActiveTaskStatus(task.status);

  const {
    data: review,
    isLoading: loadingReview,
    isFetching: refreshingReview,
    refetch,
  } = useTaskCodeReview(wsId, task.id, {
    enabled: open && Boolean(wsId),
    // Fallback poll while running in case a WS frame is missed.
    refetchInterval: open && isRunning ? 8_000 : false,
  });

  const createComment = useCreateTaskCodeReviewComment(wsId, task.id);
  const updateComment = useUpdateTaskCodeReviewComment(wsId, task.id);
  const deleteComment = useDeleteTaskCodeReviewComment(wsId, task.id);
  const submitReview = useSubmitTaskCodeReview(wsId, task.id, task.issue_id);

  const { data: members = [] } = useQuery({
    ...memberListOptions(wsId),
    enabled: open && Boolean(wsId),
  });
  const currentUserRole =
    members.find((m) => m.user_id === currentUserId)?.role ?? null;
  const canModerateComments =
    currentUserRole === "owner" || currentUserRole === "admin";

  const { data: prData } = useQuery({
    ...issuePullRequestsOptions(task.issue_id, wsId),
    enabled: open && Boolean(wsId && task.issue_id),
  });
  const primaryPR = prData?.pull_requests?.[0] ?? null;

  const files = useMemo(() => review?.files ?? [], [review?.files]);
  const repos = useMemo(() => review?.repos ?? [], [review?.repos]);
  const comments = useMemo(() => review?.comments ?? [], [review?.comments]);
  const submissions = useMemo(
    () => review?.submissions ?? [],
    [review?.submissions],
  );

  const openCommentsCount = useMemo(
    () =>
      review?.open_comment_count ??
      comments.filter((c) => c.status === "open").length,
    [review?.open_comment_count, comments],
  );

  const unsentOpenComments = useMemo(
    () => comments.filter((c) => c.status === "open" && !c.dispatched_at),
    [comments],
  );

  const openCommentsByFile = useMemo(
    () => countOpenCommentsByFile(comments),
    [comments],
  );

  const changedRepoSummaries = useMemo(
    () => buildChangedRepoSummaries(files),
    [files],
  );

  const isMultiRepo =
    repos.length > 1 ||
    changedRepoSummaries.length > 1 ||
    files.some((f) => Boolean(f.repo_path));

  const filteredFiles = useMemo(
    () => filterReviewFiles(files, searchQuery, selectedRepoFilter),
    [files, searchQuery, selectedRepoFilter],
  );

  const groupedFiles = useMemo(
    () => groupReviewFiles(filteredFiles, repos, review?.git_branch),
    [filteredFiles, repos, review?.git_branch],
  );

  useEffect(() => {
    if (!open) return;
    if (filteredFiles.length === 0) {
      setSelectedFileKey(null);
      return;
    }
    if (
      !filteredFiles.some(
        (f) => fileCommentKey(f.repo_path, f.path) === selectedFileKey,
      )
    ) {
      const first = filteredFiles[0];
      setSelectedFileKey(
        first ? fileCommentKey(first.repo_path, first.path) : null,
      );
    }
  }, [open, filteredFiles, selectedFileKey]);

  const activeFile: TaskCodeReviewFileSummary | null = useMemo(
    () =>
      filteredFiles.find(
        (f) => fileCommentKey(f.repo_path, f.path) === selectedFileKey,
      ) ?? null,
    [filteredFiles, selectedFileKey],
  );

  const activeFileComments = useMemo(() => {
    if (!activeFile) return [];
    const repo = activeFile.repo_path ?? "";
    return comments.filter(
      (c) => (c.repo_path ?? "") === repo && c.file_path === activeFile.path,
    );
  }, [activeFile, comments]);

  const { data: activeFileDiff, isLoading: loadingFileDiff } =
    useTaskCodeReviewFileDiff(wsId, task.id, activeFile?.id, {
      enabled:
        open &&
        Boolean(wsId && activeFile?.id) &&
        activeFile?.is_binary !== true,
    });

  const isLive = review?.is_final !== true && isRunning;
  const isInPlace =
    review?.attribution_mode === "in_place_window_net_diff" ||
    review?.execution_mode === "in_place";
  const isWorktree = review?.execution_mode === "worktree";
  const canSubmitReview = review?.available === true && files.length > 0;

  const handleCreateInlineComment = async (input: InlineCommentCreateInput) => {
    if (!activeFile) return;
    try {
      await createComment.mutateAsync({
        repo_path: activeFile.repo_path ?? "",
        file_path: activeFile.path,
        side: input.side,
        line_number: input.line_number,
        hunk_header: input.hunk_header,
        code_excerpt: input.code_excerpt,
        content: input.content,
      });
    } catch {
      toast.error(t(($) => $.code_review.comment_action_failed));
      throw new Error("comment_create_failed");
    }
  };

  const handleUpdateInlineComment = async (
    commentId: string,
    data: { content?: string; status?: "open" | "resolved" },
  ) => {
    try {
      await updateComment.mutateAsync({ commentId, data });
    } catch {
      toast.error(t(($) => $.code_review.comment_action_failed));
      throw new Error("comment_update_failed");
    }
  };

  const handleDeleteInlineComment = async (commentId: string) => {
    try {
      await deleteComment.mutateAsync(commentId);
    } catch {
      toast.error(t(($) => $.code_review.comment_action_failed));
      throw new Error("comment_delete_failed");
    }
  };

  const handleSubmitReview = async ({
    verdict,
    summary,
    dispatchToAgent,
  }: CodeReviewSubmitInput): Promise<boolean> => {
    if (submitReview.isPending) return false;
    const shouldDispatch = Boolean(task.issue_id) && dispatchToAgent;
    try {
      const result = await submitReview.mutateAsync({
        verdict,
        summary,
        dispatch_to_agent: shouldDispatch,
      });
      if (verdict === "approved") {
        toast.success(t(($) => $.code_review.submit_approved_toast));
        return true;
      }
      if (!shouldDispatch) {
        toast.success(t(($) => $.code_review.submit_changes_saved_toast));
        return true;
      }
      const outcomes = result.trigger_outcomes ?? [];
      if (outcomes.some((o) => o.status === "queued")) {
        toast.success(t(($) => $.code_review.submit_changes_queued_toast));
      } else if (outcomes.some((o) => o.status === "coalesced")) {
        toast.success(t(($) => $.code_review.submit_changes_coalesced_toast));
      } else if (outcomes.some((o) => o.status === "blocked")) {
        toast.warning(t(($) => $.code_review.submit_changes_blocked_toast));
      } else {
        toast.success(t(($) => $.code_review.submit_changes_saved_toast));
      }
      return true;
    } catch {
      toast.error(t(($) => $.code_review.submit_failed_toast));
      return false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="!max-w-6xl !w-[calc(100vw-3rem)] !max-h-[calc(100vh-3.5rem)] !h-[calc(100vh-3.5rem)] flex flex-col !p-0 !gap-0 overflow-hidden"
        showCloseButton={false}
        showMaximizeButton={false}
      >
        <DialogTitle className="sr-only">
          {t(($) => $.code_review.dialog_title)}
        </DialogTitle>

        <CodeReviewHeader
          task={task}
          review={review}
          isLive={isLive}
          isWorktree={isWorktree}
          isInPlace={isInPlace}
          isMultiRepo={isMultiRepo}
          changedRepoCount={changedRepoSummaries.length}
          totalRepoCount={Math.max(repos.length, changedRepoSummaries.length)}
          openCommentsCount={openCommentsCount}
          unsentOpenCommentsCount={unsentOpenComments.length}
          submissions={submissions}
          canSubmitReview={canSubmitReview}
          submittingReview={submitReview.isPending}
          refreshingReview={refreshingReview}
          primaryPR={primaryPR}
          onSubmitReview={handleSubmitReview}
          onRefresh={() => void refetch()}
          onClose={() => onOpenChange(false)}
        />

        {/* Main body */}
        {loadingReview ? (
          <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
            {t(($) => $.code_review.loading)}
          </div>
        ) : !review || review.available !== true ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-lg bg-muted text-foreground">
              <FolderGit2 className="size-4" />
            </div>
            <p className="text-body font-medium text-foreground">
              {review?.unavailable_reason === "not_git_repo"
                ? t(($) => $.code_review.unavailable_not_git_title)
                : t(($) => $.code_review.unavailable_title)}
            </p>
            <p className="max-w-md text-caption text-muted-foreground">
              {review?.unavailable_reason === "not_git_repo"
                ? t(($) => $.code_review.unavailable_not_git_desc)
                : t(($) => $.code_review.unavailable_desc)}
            </p>
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-lg bg-muted text-foreground">
              <FileDiff className="size-4" />
            </div>
            <p className="text-body font-medium text-foreground">
              {t(($) => $.code_review.empty_title)}
            </p>
            <p className="max-w-md text-caption text-muted-foreground">
              {isLive
                ? t(($) => $.code_review.empty_live_desc)
                : t(($) => $.code_review.empty_final_desc)}
            </p>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-[312px_minmax(0,1fr)] overflow-hidden">
            <CodeReviewFileSidebar
              totalFiles={review.total_files}
              totalAdditions={review.total_additions}
              totalDeletions={review.total_deletions}
              truncated={review.truncated}
              isMultiRepo={isMultiRepo}
              changedRepoSummaries={changedRepoSummaries}
              filteredFiles={filteredFiles}
              groupedFiles={groupedFiles}
              activeFileId={activeFile?.id ?? null}
              openCommentsByFile={openCommentsByFile}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              selectedRepoFilter={selectedRepoFilter}
              onSelectRepoFilter={setSelectedRepoFilter}
              onSelectFile={setSelectedFileKey}
            />

            <CodeReviewDiffPane
              activeFile={activeFile}
              patch={activeFileDiff?.patch ?? ""}
              patchTruncated={
                Boolean(activeFile?.truncated) ||
                activeFileDiff?.truncated === true
              }
              isLoadingDiff={loadingFileDiff}
              interactive={review.available === true}
              comments={activeFileComments}
              currentUserId={currentUserId}
              canModerateComments={canModerateComments}
              onCreateComment={handleCreateInlineComment}
              onUpdateComment={handleUpdateInlineComment}
              onDeleteComment={handleDeleteInlineComment}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
