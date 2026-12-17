export type CodeReviewExecutionMode = "in_place" | "worktree" | (string & {});

export type CodeReviewAttributionMode =
  | "isolated_worktree"
  | "in_place_window_net_diff"
  | (string & {});

export type CodeReviewFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | (string & {});

export interface TaskCodeReviewRepoSummary {
  repo_path: string;
  git_branch: string;
  base_tree_oid?: string;
  current_tree_oid?: string;
  total_files: number;
  total_additions: number;
  total_deletions: number;
  concurrent_edit_detected?: boolean;
}

export interface TaskCodeReviewFileSummary {
  id: string;
  repo_path?: string;
  git_branch?: string;
  path: string;
  old_path?: string;
  status: CodeReviewFileStatus;
  additions: number;
  deletions: number;
  is_binary: boolean;
  truncated: boolean;
}

export interface TaskCodeReviewSummary {
  available: boolean;
  task_id: string;
  issue_id?: string;
  execution_mode?: CodeReviewExecutionMode;
  git_branch?: string;
  relative_work_dir?: string;
  base_tree_oid?: string;
  current_tree_oid?: string;
  attribution_mode?: CodeReviewAttributionMode;
  concurrent_edit_detected: boolean;
  is_final: boolean;
  unavailable_reason?: string;
  total_files: number;
  total_additions: number;
  total_deletions: number;
  truncated: boolean;
  snapshot_seq: number;
  captured_at?: string;
  repos: TaskCodeReviewRepoSummary[];
  files: TaskCodeReviewFileSummary[];
}

export interface TaskCodeReviewFileDiff {
  id: string;
  repo_path?: string;
  git_branch?: string;
  path: string;
  old_path?: string;
  status: CodeReviewFileStatus;
  additions: number;
  deletions: number;
  is_binary: boolean;
  truncated: boolean;
  patch: string;
}

export interface TaskCodeReviewUpdatedPayload {
  task_id: string;
  issue_id?: string;
  is_final: boolean;
  snapshot_seq: number;
  total_files: number;
  total_additions: number;
  total_deletions: number;
}
