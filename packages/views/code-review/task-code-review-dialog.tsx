"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronRight,
  Copy,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Lock,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  useTaskCodeReview,
  useTaskCodeReviewFileDiff,
} from "@multica/core/code-review";
import { issuePullRequestsOptions } from "@multica/core/github";
import { useOptionalWorkspaceId } from "@multica/core/hooks";
import type {
  AgentTask,
  TaskCodeReviewFileSummary,
} from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { UnifiedDiffViewer, type DiffViewMode } from "./unified-diff-viewer";

interface TaskCodeReviewDialogProps {
  task: AgentTask;
  workspaceId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface RepoFileGroup {
  repoPath: string;
  gitBranch: string;
  files: TaskCodeReviewFileSummary[];
  additions: number;
  deletions: number;
}

function isActiveTaskStatus(status: AgentTask["status"]): boolean {
  return (
    status === "queued" ||
    status === "dispatched" ||
    status === "waiting_local_directory" ||
    status === "running"
  );
}

function statusLetter(status: string): { letter: string; className: string } {
  switch (status) {
    case "added":
      return { letter: "A", className: "bg-success/15 text-success-foreground" };
    case "deleted":
      return {
        letter: "D",
        className: "bg-destructive/15 text-destructive-foreground",
      };
    case "renamed":
      return { letter: "R", className: "bg-info/15 text-info-foreground" };
    case "copied":
      return { letter: "C", className: "bg-info/15 text-info-foreground" };
    default:
      return { letter: "M", className: "bg-warning/15 text-warning-foreground" };
  }
}

function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { name: path, dir: "" };
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) };
}

export function TaskCodeReviewDialog({
  task,
  workspaceId: explicitWorkspaceId,
  open,
  onOpenChange,
}: TaskCodeReviewDialogProps) {
  const contextWorkspaceId = useOptionalWorkspaceId();
  const wsId = explicitWorkspaceId ?? contextWorkspaceId ?? "";
  const { t } = useT("issues");

  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [selectedRepoFilter, setSelectedRepoFilter] = useState<string | null>(
    null,
  );
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>(
    {},
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [diffMode, setDiffMode] = useState<DiffViewMode>("unified");
  const [copiedPath, setCopiedPath] = useState(false);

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

  const { data: prData } = useQuery({
    ...issuePullRequestsOptions(task.issue_id, wsId),
    enabled: open && Boolean(wsId && task.issue_id),
  });
  const linkedPRs = prData?.pull_requests ?? [];
  const primaryPR = linkedPRs[0] ?? null;

  const files = useMemo(() => review?.files ?? [], [review?.files]);
  const repos = useMemo(() => review?.repos ?? [], [review?.repos]);

  const changedRepoSummaries = useMemo(() => {
    const map = new Map<
      string,
      { repoPath: string; gitBranch: string; fileCount: number }
    >();
    for (const f of files) {
      const key = f.repo_path ?? "";
      const existing = map.get(key);
      if (existing) {
        existing.fileCount += 1;
      } else {
        map.set(key, {
          repoPath: key,
          gitBranch: f.git_branch ?? "",
          fileCount: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [files]);

  const isMultiRepo =
    repos.length > 1 ||
    changedRepoSummaries.length > 1 ||
    files.some((f) => Boolean(f.repo_path));

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((f) => {
      if (
        selectedRepoFilter !== null &&
        (f.repo_path ?? "") !== selectedRepoFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        f.path.toLowerCase().includes(q) ||
        (f.old_path?.toLowerCase().includes(q) ?? false) ||
        (f.repo_path?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [files, searchQuery, selectedRepoFilter]);

  const groupedFiles = useMemo<RepoFileGroup[]>(() => {
    const groups = new Map<string, RepoFileGroup>();
    const branchByRepo = new Map<string, string>();
    for (const r of repos) {
      branchByRepo.set(r.repo_path, r.git_branch);
    }
    for (const f of filteredFiles) {
      const key = f.repo_path ?? "";
      let group = groups.get(key);
      if (!group) {
        group = {
          repoPath: key,
          gitBranch: f.git_branch || branchByRepo.get(key) || review?.git_branch || "",
          files: [],
          additions: 0,
          deletions: 0,
        };
        groups.set(key, group);
      }
      group.files.push(f);
      group.additions += f.additions;
      group.deletions += f.deletions;
    }
    return Array.from(groups.values());
  }, [filteredFiles, repos, review?.git_branch]);

  useEffect(() => {
    if (!open) return;
    if (filteredFiles.length === 0) {
      setSelectedFileId(null);
      return;
    }
    if (!filteredFiles.some((f) => f.id === selectedFileId)) {
      setSelectedFileId(filteredFiles[0]?.id ?? null);
    }
  }, [open, filteredFiles, selectedFileId]);

  const activeFile: TaskCodeReviewFileSummary | null = useMemo(
    () => filteredFiles.find((f) => f.id === selectedFileId) ?? null,
    [filteredFiles, selectedFileId],
  );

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

  const toggleRepoCollapse = (repoPath: string) => {
    setCollapsedRepos((prev) => ({
      ...prev,
      [repoPath]: !prev[repoPath],
    }));
  };

  const handleCopyPath = () => {
    if (!activeFile) return;
    const copyTarget = activeFile.repo_path
      ? `${activeFile.repo_path}/${activeFile.path}`
      : activeFile.path;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(copyTarget).then(() => {
        setCopiedPath(true);
        setTimeout(() => setCopiedPath(false), 1200);
      });
    }
  };

  const renderFileRow = (file: TaskCodeReviewFileSummary) => {
    const active = file.id === activeFile?.id;
    const st = statusLetter(file.status);
    const { name, dir } = splitFilePath(file.path);
    return (
      <button
        key={file.id}
        type="button"
        role="option"
        aria-selected={active}
        data-active={active || undefined}
        onClick={() => setSelectedFileId(file.id)}
        className={cn(
          "flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-left transition-colors hover:bg-accent/60",
          "data-active:border-border data-active:bg-accent data-active:hover:border-info/40 data-active:hover:bg-accent",
        )}
      >
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded font-mono text-micro font-semibold",
            st.className,
          )}
        >
          {st.letter}
        </span>
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              "truncate text-caption text-foreground",
              active && "font-semibold",
            )}
          >
            {name}
          </div>
          {dir && (
            <div className="truncate font-mono text-micro text-muted-foreground">
              {dir}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1 font-mono text-micro tabular-nums">
          {file.is_binary ? (
            <span className="text-muted-foreground">BIN</span>
          ) : (
            <>
              {file.additions > 0 && (
                <span className="text-success-foreground">
                  +{file.additions}
                </span>
              )}
              {file.deletions > 0 && (
                <span className="text-destructive-foreground">
                  -{file.deletions}
                </span>
              )}
            </>
          )}
        </div>
      </button>
    );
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
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isLive && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refetch()}
                  disabled={refreshingReview}
                  className="h-7 gap-1 px-2 text-caption"
                >
                  <RefreshCw
                    className={cn(
                      "size-3",
                      refreshingReview && "animate-spin",
                    )}
                  />
                  {t(($) => $.code_review.refresh)}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t(($) => $.code_review.close)}
                onClick={() => onOpenChange(false)}
              >
                <X className="size-4" />
              </Button>
            </div>
          </div>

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
                      changed: changedRepoSummaries.length,
                      total: Math.max(repos.length, changedRepoSummaries.length),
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
            {/* Left pane: changed file list (grouped by repo in multi-repo mode) */}
            <aside className="flex min-h-0 flex-col border-r border-border bg-background">
              <div className="space-y-2 border-b border-border/70 p-2.5">
                <div className="flex items-center justify-between px-0.5 text-caption">
                  <span className="font-medium text-foreground">
                    {t(($) => $.code_review.file_count, {
                      count: review.total_files,
                    })}
                  </span>
                  <span className="flex items-center gap-1.5 font-mono text-micro tabular-nums">
                    <span className="text-success-foreground">
                      +{review.total_additions}
                    </span>
                    <span className="text-destructive-foreground">
                      -{review.total_deletions}
                    </span>
                  </span>
                </div>
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 size-3.5 text-faint-foreground" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t(($) => $.code_review.search_files_placeholder)}
                    className="h-7 w-full rounded-md border border-border bg-card pl-8 pr-2.5 text-caption text-foreground placeholder:text-faint-foreground focus:border-brand focus:outline-none"
                  />
                </div>

                {/* Multi-repo quick filter chips */}
                {changedRepoSummaries.length > 1 && (
                  <div
                    data-testid="code-review-repo-filters"
                    className="flex flex-wrap items-center gap-1 pt-0.5"
                  >
                    <button
                      type="button"
                      data-active={selectedRepoFilter === null || undefined}
                      onClick={() => setSelectedRepoFilter(null)}
                      className={cn(
                        "rounded-md border px-1.5 py-0.5 text-micro font-medium transition-colors",
                        selectedRepoFilter === null
                          ? "border-info/40 bg-info/15 text-info-foreground"
                          : "border-border bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t(($) => $.code_review.all_repos, {
                        count: changedRepoSummaries.length,
                      })}
                    </button>
                    {changedRepoSummaries.map((repo) => {
                      const active = selectedRepoFilter === repo.repoPath;
                      const label =
                        repo.repoPath ||
                        t(($) => $.code_review.repo_root_fallback);
                      return (
                        <button
                          key={repo.repoPath || "__root__"}
                          type="button"
                          data-active={active || undefined}
                          onClick={() => setSelectedRepoFilter(repo.repoPath)}
                          className={cn(
                            "max-w-full truncate rounded-md border px-1.5 py-0.5 font-mono text-micro transition-colors",
                            active
                              ? "border-info/40 bg-info/15 font-medium text-info-foreground"
                              : "border-border bg-card text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {label} ({repo.fileCount})
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div
                className="flex-1 space-y-1 overflow-y-auto p-1.5"
                role="listbox"
                aria-label={t(($) => $.code_review.file_list_aria)}
              >
                {isMultiRepo
                  ? groupedFiles.map((group) => {
                      const collapsed = collapsedRepos[group.repoPath] === true;
                      const label =
                        group.repoPath ||
                        t(($) => $.code_review.repo_root_fallback);
                      return (
                        <div
                          key={group.repoPath || "__root__"}
                          data-testid={`code-review-repo-group-${group.repoPath || "root"}`}
                          className="space-y-0.5"
                        >
                          <button
                            type="button"
                            onClick={() => toggleRepoCollapse(group.repoPath)}
                            className="flex w-full items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1 text-left transition-colors hover:bg-muted"
                          >
                            <ChevronRight
                              className={cn(
                                "size-3 shrink-0 text-muted-foreground transition-transform",
                                !collapsed && "rotate-90",
                              )}
                            />
                            <FolderGit2 className="size-3 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate font-mono text-micro font-semibold text-foreground">
                              {label}
                            </span>
                            {group.gitBranch && (
                              <span className="max-w-24 truncate rounded bg-background px-1 py-0.25 font-mono text-micro text-muted-foreground">
                                {group.gitBranch}
                              </span>
                            )}
                            <span className="shrink-0 font-mono text-micro tabular-nums text-muted-foreground">
                              {group.files.length}
                            </span>
                          </button>
                          {!collapsed && (
                            <div className="space-y-0.5 pl-2">
                              {group.files.map(renderFileRow)}
                            </div>
                          )}
                        </div>
                      );
                    })
                  : filteredFiles.map(renderFileRow)}
              </div>

              {review.truncated && (
                <div className="border-t border-border/70 bg-card px-3 py-1.5 text-micro text-warning-foreground">
                  {t(($) => $.code_review.snapshot_truncated_note)}
                </div>
              )}
            </aside>

            {/* Right pane: per-file diff */}
            <section className="flex min-h-0 min-w-0 flex-col bg-card">
              {activeFile ? (
                <>
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded font-mono text-micro font-semibold",
                          statusLetter(activeFile.status).className,
                        )}
                      >
                        {statusLetter(activeFile.status).letter}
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
                    path={activeFile.path}
                    patch={activeFileDiff?.patch ?? ""}
                    isBinary={activeFile.is_binary}
                    truncated={
                      activeFile.truncated || activeFileDiff?.truncated === true
                    }
                    mode={diffMode}
                    isLoading={loadingFileDiff && activeFile.is_binary !== true}
                  />
                </>
              ) : (
                <div className="flex flex-1 items-center justify-center p-8 text-caption text-muted-foreground">
                  {t(($) => $.code_review.no_matching_files)}
                </div>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
