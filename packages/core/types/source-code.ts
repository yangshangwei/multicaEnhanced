export type SourceCodeKind = "github_repo" | "local_directory";

export type SourceCodeAvailability =
  | "accessible"
  | "other_device"
  | "daemon_offline"
  | "unsupported_remote"
  | "permission_denied"
  | "not_found"
  | "error";

export interface SourceSubRepo {
  /** Slash-separated relative path from the resource root, or "" when the root itself is a Git repo. */
  path: string;
  name: string;
  current_branch?: string;
  head_sha?: string;
}

export interface SourceInspection {
  resource_id: string;
  kind: SourceCodeKind;
  availability: SourceCodeAvailability;
  is_git_repo: boolean;
  is_parent_directory: boolean;
  root_name: string;
  default_branch?: string;
  current_branch?: string;
  head_sha?: string;
  sub_repos: SourceSubRepo[];
  device_name?: string | null;
  daemon_id?: string | null;
  error_code?: string;
  error_message?: string;
}

export interface SourceTreeEntry {
  name: string;
  /** Relative to the selected sub-repository, or the resource root. */
  path: string;
  kind: "file" | "dir";
  size?: number;
  is_git_repo?: boolean;
  sub_repo_path?: string;
}

export interface SourceTreeResponse {
  path: string;
  entries: SourceTreeEntry[];
  truncated: boolean;
}

export interface SourceFileContent {
  path: string;
  content: string;
  encoding: "utf-8";
  size: number;
  line_count: number;
  language?: string;
  is_binary: boolean;
  truncated: boolean;
  ref?: string;
}

export type SourceSearchMode = "filename" | "content";

export type SourceSearchRefNote = "default_branch_only";

export interface SourceSearchMatch {
  path: string;
  name: string;
  kind: "file" | "dir";
  line?: number;
  preview?: string;
  match_start?: number;
  match_end?: number;
}

export interface SourceSearchResponse {
  query: string;
  mode?: SourceSearchMode;
  matches: SourceSearchMatch[];
  truncated: boolean;
  ref_note?: SourceSearchRefNote;
}

export interface SourceGitBranch {
  name: string;
  is_current: boolean;
  is_default?: boolean;
  sha?: string;
}

export interface SourceGitBranchesResponse {
  branches: SourceGitBranch[];
}

export interface SourceGitCommit {
  sha: string;
  short_sha: string;
  message: string;
  author: string;
  authored_at: string;
}

export interface SourceGitCommitsResponse {
  commits: SourceGitCommit[];
}

export type SourceDiffFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied";

export interface SourceGitDiffFile {
  path: string;
  old_path?: string;
  status: SourceDiffFileStatus;
  additions: number;
  deletions: number;
  is_binary: boolean;
  truncated: boolean;
  patch: string;
}

export interface SourceGitDiff {
  repo_path: string;
  base_ref?: string;
  head_ref?: string;
  files: SourceGitDiffFile[];
}
