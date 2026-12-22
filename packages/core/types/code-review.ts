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

export type CodeReviewDiffScope = "round" | "interdiff" | "cumulative";

export type CodeReviewInterdiffContinuity =
  | "exact_adjacent"
  | "exact_multi_round"
  | "non_contiguous"
  | "unavailable"
  | (string & {});

export interface TaskCodeReviewRepoSummary {
  repo_path: string;
  git_branch: string;
  remote_url?: string;
  base_branch?: string;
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
  remote_url?: string;
  base_branch?: string;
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
  diff_scope?: CodeReviewDiffScope;
  round_total_files?: number;
  round_total_additions?: number;
  round_total_deletions?: number;
  previous_reviewed_task_id?: string;
  previous_reviewed_tree_oid?: string;
  branch_base_tree_oid?: string;
  interdiff_continuity?: CodeReviewInterdiffContinuity;
  interdiff_available?: boolean;
  interdiff_total_files?: number;
  interdiff_total_additions?: number;
  interdiff_total_deletions?: number;
  interdiff_truncated?: boolean;
  cumulative_available?: boolean;
  cumulative_total_files?: number;
  cumulative_total_additions?: number;
  cumulative_total_deletions?: number;
  cumulative_truncated?: boolean;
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

export interface TaskCodeReviewRoundSummary {
  round_number: number;
  task_id: string;
  task_status?: string;
  available: boolean;
  execution_mode?: CodeReviewExecutionMode;
  git_branch?: string;
  is_final: boolean;
  review_status: TaskCodeReviewStatus;
  reviewed_at?: string;
  captured_at?: string;
  base_tree_oid?: string;
  current_tree_oid?: string;
  total_files: number;
  total_additions: number;
  total_deletions: number;
  interdiff_available: boolean;
  interdiff_continuity?: CodeReviewInterdiffContinuity;
  interdiff_total_files: number;
  interdiff_total_additions: number;
  interdiff_total_deletions: number;
  cumulative_available: boolean;
  cumulative_total_files: number;
  cumulative_total_additions: number;
  cumulative_total_deletions: number;
  previous_reviewed_task_id?: string;
  triggered_by_review_task_id?: string;
  open_comment_count: number;
  total_comment_count: number;
  submissions: TaskCodeReviewSubmission[];
}

export interface TaskCodeReviewRoundsResponse {
  issue_id: string;
  rounds: TaskCodeReviewRoundSummary[];
  open_comments: TaskCodeReviewComment[];
}

export interface TaskCodeReviewUpdatedPayload {
  workspace_id?: string;
  task_id: string;
  issue_id?: string;
  is_final: boolean;
  snapshot_seq: number;
  total_files: number;
  total_additions: number;
  total_deletions: number;
  review_status?: TaskCodeReviewStatus;
}

export type CodeReviewPRProvider =
  | "github"
  | "gitlab"
  | "unsupported"
  | (string & {});

export interface TaskCodeReviewExistingPR {
  provider: CodeReviewPRProvider;
  number: number;
  title: string;
  body?: string;
  state: string;
  draft: boolean;
  html_url: string;
  base_branch?: string;
  head_branch?: string;
}

export interface TaskCodeReviewPRContext {
  provider: CodeReviewPRProvider;
  remote_url?: string;
  repo_label?: string;
  repo_path?: string;
  branch_name?: string;
  base_branch?: string;
  default_branch?: string;
  branches: string[];
  branch_pushed: boolean;
  can_push_from_daemon: boolean;
  push_unavailable_reason?: string;
  credentials_configured: boolean;
  unavailable_reason?: string;
  existing_pr?: TaskCodeReviewExistingPR;
  suggested_title?: string;
  suggested_body?: string;
  review_summary_snippet?: string;
}

export interface CreateOrUpdateTaskCodeReviewPRRequest {
  repo_path?: string;
  repo_url?: string;
  base_branch: string;
  title: string;
  body: string;
  draft?: boolean;
  push_branch?: boolean;
  update_existing?: boolean;
}

export interface CreateOrUpdateTaskCodeReviewPRResponse {
  action: "created" | "updated" | (string & {});
  pushed: boolean;
  head_sha?: string;
  pull_request: TaskCodeReviewExistingPR;
}
