import type {
  AgentTask,
  TaskCodeReviewComment,
  TaskCodeReviewFileSummary,
  TaskCodeReviewRepoSummary,
} from "@multica/core/types";

export interface RepoFileGroup {
  repoPath: string;
  gitBranch: string;
  files: TaskCodeReviewFileSummary[];
  additions: number;
  deletions: number;
}

export interface ChangedRepoSummary {
  repoPath: string;
  gitBranch: string;
  fileCount: number;
}

export function isActiveTaskStatus(status: AgentTask["status"]): boolean {
  return (
    status === "queued" ||
    status === "dispatched" ||
    status === "waiting_local_directory" ||
    status === "running"
  );
}

export function statusLetter(status: string): {
  letter: string;
  className: string;
} {
  switch (status) {
    case "added":
      return {
        letter: "A",
        className: "bg-success/15 text-success-foreground",
      };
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
      return {
        letter: "M",
        className: "bg-warning/15 text-warning-foreground",
      };
  }
}

export function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { name: path, dir: "" };
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) };
}

export function fileCommentKey(
  repoPath: string | undefined,
  filePath: string,
): string {
  return `${repoPath ?? ""}::${filePath}`;
}

export function countOpenCommentsByFile(
  comments: TaskCodeReviewComment[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const comment of comments) {
    if (comment.status !== "open") continue;
    const key = fileCommentKey(comment.repo_path, comment.file_path);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function buildChangedRepoSummaries(
  files: TaskCodeReviewFileSummary[],
): ChangedRepoSummary[] {
  const map = new Map<string, ChangedRepoSummary>();
  for (const file of files) {
    const key = file.repo_path ?? "";
    const existing = map.get(key);
    if (existing) {
      existing.fileCount += 1;
    } else {
      map.set(key, {
        repoPath: key,
        gitBranch: file.git_branch ?? "",
        fileCount: 1,
      });
    }
  }
  return Array.from(map.values());
}

export function filterReviewFiles(
  files: TaskCodeReviewFileSummary[],
  searchQuery: string,
  selectedRepoFilter: string | null,
): TaskCodeReviewFileSummary[] {
  const q = searchQuery.trim().toLowerCase();
  return files.filter((file) => {
    if (
      selectedRepoFilter !== null &&
      (file.repo_path ?? "") !== selectedRepoFilter
    ) {
      return false;
    }
    if (!q) return true;
    return (
      file.path.toLowerCase().includes(q) ||
      (file.old_path?.toLowerCase().includes(q) ?? false) ||
      (file.repo_path?.toLowerCase().includes(q) ?? false)
    );
  });
}

export function groupReviewFiles(
  filteredFiles: TaskCodeReviewFileSummary[],
  repos: TaskCodeReviewRepoSummary[],
  fallbackBranch?: string,
): RepoFileGroup[] {
  const groups = new Map<string, RepoFileGroup>();
  const branchByRepo = new Map<string, string>();
  for (const repo of repos) {
    branchByRepo.set(repo.repo_path, repo.git_branch);
  }
  for (const file of filteredFiles) {
    const key = file.repo_path ?? "";
    let group = groups.get(key);
    if (!group) {
      group = {
        repoPath: key,
        gitBranch:
          file.git_branch || branchByRepo.get(key) || fallbackBranch || "",
        files: [],
        additions: 0,
        deletions: 0,
      };
      groups.set(key, group);
    }
    group.files.push(file);
    group.additions += file.additions;
    group.deletions += file.deletions;
  }
  return Array.from(groups.values());
}
