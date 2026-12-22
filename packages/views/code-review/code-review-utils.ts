import type {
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

export function isActiveTaskStatus(
  status: string | null | undefined,
): boolean {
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

export type ReviewFileFilterMode = "all" | "unviewed" | "unresolved";

export interface FilterReviewFilesOptions {
  mode?: ReviewFileFilterMode;
  viewedKeys?: ReadonlySet<string>;
  openCommentsByFile?: ReadonlyMap<string, number>;
}

export function filterReviewFiles(
  files: TaskCodeReviewFileSummary[],
  searchQuery: string,
  selectedRepoFilter: string | null,
  options?: FilterReviewFilesOptions,
): TaskCodeReviewFileSummary[] {
  const q = searchQuery.trim().toLowerCase();
  const mode = options?.mode ?? "all";
  const viewedKeys = options?.viewedKeys;
  const openCommentsByFile = options?.openCommentsByFile;

  return files.filter((file) => {
    if (
      selectedRepoFilter !== null &&
      (file.repo_path ?? "") !== selectedRepoFilter
    ) {
      return false;
    }
    const key = fileCommentKey(file.repo_path, file.path);
    if (mode === "unviewed" && viewedKeys?.has(key)) {
      return false;
    }
    if (mode === "unresolved" && (openCommentsByFile?.get(key) ?? 0) === 0) {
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

export function isReviewShortcutBlockedTarget(
  target: EventTarget | null,
): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as HTMLElement;
  const tag = el.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable) return true;
  if (
    typeof el.closest === "function" &&
    (el.closest('[contenteditable="true"]') !== null ||
      el.closest('[role="menu"]') !== null ||
      el.closest('[data-slot="popover-content"]') !== null)
  ) {
    return true;
  }
  return false;
}

export function getAdjacentFileKey(
  files: TaskCodeReviewFileSummary[],
  currentKey: string | null,
  delta: 1 | -1,
): string | null {
  if (files.length === 0) return null;
  const keys = files.map((f) => fileCommentKey(f.repo_path, f.path));
  const currentIdx = currentKey ? keys.indexOf(currentKey) : -1;
  if (currentIdx === -1) {
    return delta === 1 ? keys[0]! : keys[keys.length - 1]!;
  }
  const nextIdx = (currentIdx + delta + keys.length) % keys.length;
  return keys[nextIdx] ?? null;
}

export function getAdjacentCommentedFileKey(
  files: TaskCodeReviewFileSummary[],
  currentKey: string | null,
  openCommentsByFile: ReadonlyMap<string, number>,
  delta: 1 | -1,
): string | null {
  if (files.length === 0) return null;
  const keys = files.map((f) => fileCommentKey(f.repo_path, f.path));
  const commentedIndices: number[] = [];
  keys.forEach((key, idx) => {
    if ((openCommentsByFile.get(key) ?? 0) > 0) {
      commentedIndices.push(idx);
    }
  });
  if (commentedIndices.length === 0) return null;

  const currentIdx = currentKey ? keys.indexOf(currentKey) : -1;
  if (currentIdx === -1) {
    return delta === 1
      ? keys[commentedIndices[0]!]!
      : keys[commentedIndices[commentedIndices.length - 1]!]!;
  }

  if (delta === 1) {
    const next = commentedIndices.find((idx) => idx > currentIdx);
    return keys[next ?? commentedIndices[0]!]!;
  }
  for (let i = commentedIndices.length - 1; i >= 0; i -= 1) {
    if (commentedIndices[i]! < currentIdx) {
      return keys[commentedIndices[i]!]!;
    }
  }
  return keys[commentedIndices[commentedIndices.length - 1]!]!;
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
