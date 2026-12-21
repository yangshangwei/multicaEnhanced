import type { CommentTriggerOutcome } from "./comment";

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

export type TaskCodeReviewStatus =
  | "pending"
  | "approved"
  | "changes_requested"
  | (string & {});

export type TaskCodeReviewVerdict = "approved" | "changes_requested";

export type TaskCodeReviewCommentSide = "old" | "new";

export type TaskCodeReviewCommentStatus = "open" | "resolved" | (string & {});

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

export interface TaskCodeReviewComment {
  id: string;
  review_id: string;
  task_id: string;
  issue_id?: string;
  repo_path?: string;
  file_path: string;
  side: TaskCodeReviewCommentSide;
  line_number: number;
  hunk_header?: string;
  code_excerpt?: string;
  author_id: string;
  author_name?: string;
  author_avatar_url?: string;
  content: string;
  status: TaskCodeReviewCommentStatus;
  resolved_by?: string;
  resolved_at?: string;
  dispatched_at?: string;
  dispatched_issue_comment_id?: string;
  created_at: string;
  updated_at: string;
}

export interface TaskCodeReviewSubmission {
  id: string;
  review_id: string;
  task_id: string;
  issue_id?: string;
  reviewer_id: string;
  reviewer_name?: string;
  reviewer_avatar_url?: string;
  verdict: TaskCodeReviewVerdict | (string & {});
  summary?: string;
  comment_count: number;
  issue_comment_id?: string;
  dispatch_requested: boolean;
  created_at: string;
}

export interface CreateTaskCodeReviewCommentRequest {
  repo_path?: string;
  file_path: string;
  side: TaskCodeReviewCommentSide;
  line_number: number;
  hunk_header?: string;
  code_excerpt?: string;
  content: string;
}

export interface UpdateTaskCodeReviewCommentRequest {
  content?: string;
  status?: "open" | "resolved";
}

export interface SubmitTaskCodeReviewRequest {
  verdict: TaskCodeReviewVerdict;
  summary?: string;
  dispatch_to_agent?: boolean;
  comment_ids?: string[];
}

export interface TaskCodeReviewSubmitResult {
  submission: TaskCodeReviewSubmission;
  review_status: TaskCodeReviewStatus;
  issue_comment_id?: string;
  dispatched_comment_ids: string[];
  trigger_outcomes?: CommentTriggerOutcome[];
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
  review_status?: TaskCodeReviewStatus;
  reviewed_by?: string;
  reviewed_by_name?: string;
  reviewed_at?: string;
  review_summary?: string;
  review_issue_comment_id?: string;
  open_comment_count?: number;
  total_comment_count?: number;
  repos: TaskCodeReviewRepoSummary[];
  files: TaskCodeReviewFileSummary[];
  comments?: TaskCodeReviewComment[];
  submissions?: TaskCodeReviewSubmission[];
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
  review_status?: TaskCodeReviewStatus;
}
