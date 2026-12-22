"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileDiff, FolderGit2 } from "lucide-react";
import { toast } from "sonner";
import { useAuthStore } from "@multica/core/auth";
import {
  useCreateTaskCodeReviewComment,
  useDeleteTaskCodeReviewComment,
  useIssueCodeReviewRounds,
  useSubmitTaskCodeReview,
  useTaskCodeReview,
  useTaskCodeReviewFileDiff,
  useUpdateTaskCodeReviewComment,
} from "@multica/core/code-review";
import { issuePullRequestsOptions } from "@multica/core/github";
import { useOptionalWorkspaceId } from "@multica/core/hooks";
import { memberListOptions } from "@multica/core/workspace/queries";
import type {
  AgentTask,
  CodeReviewDiffScope,
  TaskCodeReviewComment,
  TaskCodeReviewFileSummary,
} from "@multica/core/types";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { useT } from "../i18n";
import { CodeReviewDiffPane } from "./code-review-diff-pane";
import { CodeReviewFileSidebar } from "./code-review-file-sidebar";
import { CodeReviewHeader } from "./code-review-header";
import { CodeReviewPRDialog } from "./code-review-pr-dialog";
import type { CodeReviewSubmitInput } from "./code-review-submit-popover";
import {
  buildChangedRepoSummaries,
  countOpenCommentsByFile,
  fileCommentKey,
  filterReviewFiles,
  getAdjacentCommentedFileKey,
  getAdjacentFileKey,
  groupReviewFiles,
  isActiveTaskStatus,
  isReviewShortcutBlockedTarget,
  type ReviewFileFilterMode,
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

  const [activeTaskId, setActiveTaskId] = useState<string>(task.id);
  const [diffScope, setDiffScope] = useState<CodeReviewDiffScope>("round");
  const [userSelectedScope, setUserSelectedScope] = useState(false);
  const [resolvingCommentId, setResolvingCommentId] = useState<string | null>(
    null,
  );
  const [selectedFileKey, setSelectedFileKey] = useState<string | null>(null);
  const [selectedRepoFilter, setSelectedRepoFilter] = useState<string | null>(
    null,
  );
  const [fileFilterMode, setFileFilterMode] =
    useState<ReviewFileFilterMode>("all");
  const [viewedByScope, setViewedByScope] = useState<Record<string, string[]>>(
    {},
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [prDialogOpen, setPrDialogOpen] = useState(false);

  // Reset active round and scope preference whenever the dialog opens for a task.
  useEffect(() => {
    if (!open) {
      setPrDialogOpen(false);
      return;
    }
    setActiveTaskId(task.id);
    setDiffScope("round");
    setUserSelectedScope(false);
    setSelectedRepoFilter(null);
    setFileFilterMode("all");
    setViewedByScope({});
    setSearchQuery("");
    setPrDialogOpen(false);
  }, [open, task.id]);

  const { data: roundsData } = useIssueCodeReviewRounds(wsId, task.issue_id, {
    enabled: open && Boolean(wsId && task.issue_id),
  });
  const rounds = useMemo(() => roundsData?.rounds ?? [], [roundsData?.rounds]);

  const roundNumberByTaskId = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rounds) {
      map.set(r.task_id, r.round_number);
    }
    return map;
  }, [rounds]);

  const activeRoundMeta = useMemo(
    () => rounds.find((r) => r.task_id === activeTaskId) ?? null,
    [rounds, activeTaskId],
  );

  // Automatically default to interdiff when opening a follow-up round whose
  // interdiff against the previous reviewed round is available.
  useEffect(() => {
    if (!open || userSelectedScope) return;
    if (activeRoundMeta?.interdiff_available) {
      setDiffScope("interdiff");
    } else if (activeRoundMeta && !activeRoundMeta.interdiff_available) {
      setDiffScope("round");
    }
  }, [open, userSelectedScope, activeRoundMeta]);

  const activeTaskStatus =
    activeTaskId === task.id
      ? task.status
      : (activeRoundMeta?.task_status ?? "completed");
  const isRunning = isActiveTaskStatus(activeTaskStatus);

  const {
    data: review,
    isLoading: loadingReview,
    isFetching: refreshingReview,
    refetch,
  } = useTaskCodeReview(wsId, activeTaskId, {
    enabled: open && Boolean(wsId && activeTaskId),
    scope: diffScope,
    // Fallback poll while running in case a WS frame is missed.
    refetchInterval: open && isRunning ? 8_000 : false,
  });

  const createComment = useCreateTaskCodeReviewComment(
    wsId,
    activeTaskId,
    task.issue_id,
  );
  const updateComment = useUpdateTaskCodeReviewComment(
    wsId,
    activeTaskId,
    task.issue_id,
  );
  const deleteComment = useDeleteTaskCodeReviewComment(
    wsId,
    activeTaskId,
    task.issue_id,
  );
  const submitReview = useSubmitTaskCodeReview(
    wsId,
    activeTaskId,
    task.issue_id,
  );

  const priorOpenComments = useMemo(() => {
    const allOpen = roundsData?.open_comments ?? [];
    if (allOpen.length === 0) return [];
    const activeRoundNum = roundNumberByTaskId.get(activeTaskId);
    return allOpen.filter((c) => {
      if (c.task_id === activeTaskId) return false;
      if (activeRoundNum === undefined) return true;
      const commentRoundNum = roundNumberByTaskId.get(c.task_id);
      return commentRoundNum === undefined || commentRoundNum < activeRoundNum;
    });
  }, [roundsData?.open_comments, activeTaskId, roundNumberByTaskId]);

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

  const viewedScopeKey = `${activeTaskId}:${review?.diff_scope ?? diffScope}`;
  const viewedFileKeys = useMemo(
    () => new Set(viewedByScope[viewedScopeKey] ?? []),
    [viewedByScope, viewedScopeKey],
  );

  const toggleFileViewed = useCallback(
    (fileKey: string) => {
      setViewedByScope((prev) => {
        const current = new Set(prev[viewedScopeKey] ?? []);
        if (current.has(fileKey)) {
          current.delete(fileKey);
        } else {
          current.add(fileKey);
        }
        return { ...prev, [viewedScopeKey]: Array.from(current) };
      });
    },
    [viewedScopeKey],
  );

  const viewedFilesCount = useMemo(
    () =>
      files.reduce(
        (acc, file) =>
          acc + (viewedFileKeys.has(fileCommentKey(file.repo_path, file.path)) ? 1 : 0),
        0,
      ),
    [files, viewedFileKeys],
  );

  const unresolvedFilesCount = useMemo(
    () =>
      files.reduce(
        (acc, file) =>
          acc +
          ((openCommentsByFile.get(fileCommentKey(file.repo_path, file.path)) ?? 0) > 0
            ? 1
            : 0),
        0,
      ),
    [files, openCommentsByFile],
  );

  const filteredFiles = useMemo(
    () =>
      filterReviewFiles(files, searchQuery, selectedRepoFilter, {
        mode: fileFilterMode,
        viewedKeys: viewedFileKeys,
        openCommentsByFile,
      }),
    [
      files,
      searchQuery,
      selectedRepoFilter,
      fileFilterMode,
      viewedFileKeys,
      openCommentsByFile,
    ],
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
    useTaskCodeReviewFileDiff(wsId, activeTaskId, activeFile?.id, {
      enabled:
        open &&
        Boolean(wsId && activeTaskId && activeFile?.id) &&
        activeFile?.is_binary !== true,
    });

  const isLive = review?.is_final !== true && isRunning;
  const isInPlace =
    review?.attribution_mode === "in_place_window_net_diff" ||
    review?.execution_mode === "in_place";
  const isWorktree = review?.execution_mode === "worktree";
  const hasReviewableFiles =
    files.length > 0 ||
    (review?.total_files ?? 0) > 0 ||
    (review?.round_total_files ?? 0) > 0 ||
    (review?.interdiff_total_files ?? 0) > 0 ||
    (review?.cumulative_total_files ?? 0) > 0 ||
    (activeRoundMeta?.total_files ?? 0) > 0 ||
    (activeRoundMeta?.cumulative_total_files ?? 0) > 0;
  const canSubmitReview = review?.available === true && hasReviewableFiles;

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

  const handleSelectRound = (nextTaskId: string) => {
    if (!nextTaskId || nextTaskId === activeTaskId) return;
    setActiveTaskId(nextTaskId);
    setSelectedFileKey(null);
    setSelectedRepoFilter(null);
    const nextRound = rounds.find((r) => r.task_id === nextTaskId);
    if (nextRound?.interdiff_available) {
      setDiffScope("interdiff");
    } else {
      setDiffScope("round");
    }
    setUserSelectedScope(false);
  };

  const handleSelectDiffScope = (nextScope: CodeReviewDiffScope) => {
    setDiffScope(nextScope);
    setUserSelectedScope(true);
    setSelectedFileKey(null);
  };

  const handleJumpToFileKey = useCallback(
    (fileKey: string) => {
      if (
        filteredFiles.some(
          (f) => fileCommentKey(f.repo_path, f.path) === fileKey,
        )
      ) {
        setSelectedFileKey(fileKey);
        return;
      }
      if (files.some((f) => fileCommentKey(f.repo_path, f.path) === fileKey)) {
        setSearchQuery("");
        setSelectedRepoFilter(null);
        setFileFilterMode("all");
        setSelectedFileKey(fileKey);
      }
    },
    [filteredFiles, files],
  );

  // Keyboard review shortcuts: j/k (next/prev file), v (toggle viewed),
  // n/p (next/prev file with unresolved comments). Suppressed in inputs/popovers.
  useEffect(() => {
    if (!open || prDialogOpen || review?.available !== true || files.length === 0) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (isReviewShortcutBlockedTarget(event.target)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") {
        const nextKey = getAdjacentFileKey(
          filteredFiles,
          selectedFileKey,
          key === "j" ? 1 : -1,
        );
        if (nextKey) {
          event.preventDefault();
          setSelectedFileKey(nextKey);
        }
      } else if (key === "v") {
        if (activeFile) {
          event.preventDefault();
          toggleFileViewed(fileCommentKey(activeFile.repo_path, activeFile.path));
        }
      } else if (key === "n" || key === "p") {
        const delta = key === "n" ? 1 : -1;
        const nextCommented =
          getAdjacentCommentedFileKey(
            filteredFiles,
            selectedFileKey,
            openCommentsByFile,
            delta,
          ) ??
          getAdjacentCommentedFileKey(
            files,
            selectedFileKey,
            openCommentsByFile,
            delta,
          );
        if (nextCommented) {
          event.preventDefault();
          handleJumpToFileKey(nextCommented);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    open,
    prDialogOpen,
    review?.available,
    files,
    filteredFiles,
    selectedFileKey,
    activeFile,
    openCommentsByFile,
    toggleFileViewed,
    handleJumpToFileKey,
  ]);

  const handleResolvePriorComment = async (comment: TaskCodeReviewComment) => {
    setResolvingCommentId(comment.id);
    try {
      await updateComment.mutateAsync({
        commentId: comment.id,
        targetTaskId: comment.task_id,
        data: { status: "resolved" },
      });
      toast.success(t(($) => $.code_review.prior_open_comments_resolved_toast));
    } catch {
      toast.error(t(($) => $.code_review.comment_action_failed));
    } finally {
      setResolvingCommentId(null);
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
          activeTaskId={activeTaskId}
          review={review}
          rounds={rounds}
          diffScope={diffScope}
          onSelectRound={handleSelectRound}
          onSelectDiffScope={handleSelectDiffScope}
          priorOpenComments={priorOpenComments}
          roundNumberByTaskId={roundNumberByTaskId}
          onJumpToFileKey={handleJumpToFileKey}
          onResolvePriorComment={handleResolvePriorComment}
          resolvingCommentId={resolvingCommentId}
          isLive={isLive}
          isWorktree={isWorktree}
          isInPlace={isInPlace}
          isMultiRepo={isMultiRepo}
          changedRepoCount={changedRepoSummaries.length}
          totalRepoCount={Math.max(repos.length, changedRepoSummaries.length)}
          viewedFilesCount={viewedFilesCount}
          totalReviewableFiles={files.length}
          openCommentsCount={openCommentsCount}
          unsentOpenCommentsCount={unsentOpenComments.length}
          submissions={submissions}
          canSubmitReview={canSubmitReview}
          submittingReview={submitReview.isPending}
          refreshingReview={refreshingReview}
          primaryPR={primaryPR}
          onOpenPRDialog={() => setPrDialogOpen(true)}
          onSubmitReview={handleSubmitReview}
          onRefresh={() => void refetch()}
          onClose={() => onOpenChange(false)}
        />

        {prDialogOpen && (
          <CodeReviewPRDialog
            open={prDialogOpen}
            onOpenChange={setPrDialogOpen}
            workspaceId={wsId}
            taskId={activeTaskId}
            issueId={task.issue_id}
            repos={repos}
            initialRepoPath={selectedRepoFilter ?? undefined}
          />
        )}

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
              totalFiles={files.length}
              totalAdditions={review.total_additions}
              totalDeletions={review.total_deletions}
              truncated={review.truncated}
              isMultiRepo={isMultiRepo}
              changedRepoSummaries={changedRepoSummaries}
              filteredFiles={filteredFiles}
              groupedFiles={groupedFiles}
              activeFileId={activeFile?.id ?? null}
              openCommentsByFile={openCommentsByFile}
              viewedFileKeys={viewedFileKeys}
              unviewedCount={Math.max(0, files.length - viewedFilesCount)}
              unresolvedFilesCount={unresolvedFilesCount}
              fileFilterMode={fileFilterMode}
              onFileFilterModeChange={setFileFilterMode}
              onToggleFileViewed={toggleFileViewed}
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
              isViewed={
                activeFile
                  ? viewedFileKeys.has(
                      fileCommentKey(activeFile.repo_path, activeFile.path),
                    )
                  : false
              }
              onToggleViewed={() => {
                if (!activeFile) return;
                toggleFileViewed(
                  fileCommentKey(activeFile.repo_path, activeFile.path),
                );
              }}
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
