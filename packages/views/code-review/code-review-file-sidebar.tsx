"use client";

import { useState } from "react";
import { ChevronRight, FolderGit2, MessageSquare, Search } from "lucide-react";
import type { TaskCodeReviewFileSummary } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import {
  fileCommentKey,
  splitFilePath,
  statusLetter,
  type ChangedRepoSummary,
  type RepoFileGroup,
} from "./code-review-utils";

interface CodeReviewFileSidebarProps {
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  truncated: boolean;
  isMultiRepo: boolean;
  changedRepoSummaries: ChangedRepoSummary[];
  filteredFiles: TaskCodeReviewFileSummary[];
  groupedFiles: RepoFileGroup[];
  activeFileId: string | null;
  openCommentsByFile: Map<string, number>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  selectedRepoFilter: string | null;
  onSelectRepoFilter: (repoPath: string | null) => void;
  onSelectFile: (fileKey: string) => void;
}

export function CodeReviewFileSidebar({
  totalFiles,
  totalAdditions,
  totalDeletions,
  truncated,
  isMultiRepo,
  changedRepoSummaries,
  filteredFiles,
  groupedFiles,
  activeFileId,
  openCommentsByFile,
  searchQuery,
  onSearchQueryChange,
  selectedRepoFilter,
  onSelectRepoFilter,
  onSelectFile,
}: CodeReviewFileSidebarProps) {
  const { t } = useT("issues");
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>(
    {},
  );

  const toggleRepoCollapse = (repoPath: string) => {
    setCollapsedRepos((prev) => ({
      ...prev,
      [repoPath]: !prev[repoPath],
    }));
  };

  const renderFileRow = (file: TaskCodeReviewFileSummary) => {
    const active = file.id === activeFileId;
    const st = statusLetter(file.status);
    const { name, dir } = splitFilePath(file.path);
    const commentCount =
      openCommentsByFile.get(fileCommentKey(file.repo_path, file.path)) ?? 0;

    return (
      <button
        key={file.id}
        type="button"
        role="option"
        aria-selected={active}
        data-active={active || undefined}
        onClick={() => onSelectFile(fileCommentKey(file.repo_path, file.path))}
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
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-micro tabular-nums">
          {commentCount > 0 && (
            <span
              data-testid="code-review-file-comment-count"
              className="inline-flex items-center gap-0.5 rounded bg-info/15 px-1 py-0.25 text-info-foreground"
            >
              <MessageSquare className="size-2.5" />
              <span>{commentCount}</span>
            </span>
          )}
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
    <aside className="flex min-h-0 flex-col border-r border-border bg-background">
      <div className="space-y-2 border-b border-border/70 p-2.5">
        <div className="flex items-center justify-between px-0.5 text-caption">
          <span className="font-medium text-foreground">
            {t(($) => $.code_review.file_count, { count: totalFiles })}
          </span>
          <span className="flex items-center gap-1.5 font-mono text-micro tabular-nums">
            <span className="text-success-foreground">+{totalAdditions}</span>
            <span className="text-destructive-foreground">
              -{totalDeletions}
            </span>
          </span>
        </div>
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-faint-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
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
              onClick={() => onSelectRepoFilter(null)}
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
                repo.repoPath || t(($) => $.code_review.repo_root_fallback);
              return (
                <button
                  key={repo.repoPath || "__root__"}
                  type="button"
                  data-active={active || undefined}
                  onClick={() => onSelectRepoFilter(repo.repoPath)}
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
                group.repoPath || t(($) => $.code_review.repo_root_fallback);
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

      {truncated && (
        <div className="border-t border-border/70 bg-card px-3 py-1.5 text-micro text-warning-foreground">
          {t(($) => $.code_review.snapshot_truncated_note)}
        </div>
      )}
    </aside>
  );
}
