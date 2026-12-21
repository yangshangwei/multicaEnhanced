import { z } from "zod";
import type {
  CreateOrUpdateTaskCodeReviewPRResponse,
  TaskCodeReviewComment,
  TaskCodeReviewFileDiff,
  TaskCodeReviewPRContext,
  TaskCodeReviewRoundsResponse,
  TaskCodeReviewSubmitResult,
  TaskCodeReviewSummary,
} from "../types/code-review";
import { parseWithFallback } from "./schema";
import { CommentTriggerOutcomeSchema } from "./schemas";

const TaskCodeReviewRepoSummarySchema = z.object({
  repo_path: z.string().catch(""),
  git_branch: z.string().catch(""),
  remote_url: z.string().optional(),
  base_branch: z.string().optional(),
  base_tree_oid: z.string().optional(),
  current_tree_oid: z.string().optional(),
  total_files: z.number().int().nonnegative().catch(0),
  total_additions: z.number().int().nonnegative().catch(0),
  total_deletions: z.number().int().nonnegative().catch(0),
  concurrent_edit_detected: z.boolean().optional(),
});

const TaskCodeReviewFileSummarySchema = z.object({
  id: z.string(),
  repo_path: z.string().optional(),
  git_branch: z.string().optional(),
  path: z.string(),
  old_path: z.string().optional(),
  status: z.string().catch("modified"),
  additions: z.number().int().nonnegative().catch(0),
  deletions: z.number().int().nonnegative().catch(0),
  is_binary: z.boolean().catch(false),
  truncated: z.boolean().catch(false),
});

const TaskCodeReviewCommentSchema = z.object({
  id: z.string().catch(""),
  review_id: z.string().catch(""),
  task_id: z.string().catch(""),
  issue_id: z.string().optional(),
  repo_path: z.string().optional(),
  file_path: z.string().catch(""),
  side: z.enum(["old", "new"]).catch("new"),
  line_number: z.number().int().positive().catch(1),
  hunk_header: z.string().optional(),
  code_excerpt: z.string().optional(),
  author_id: z.string().catch(""),
  author_name: z.string().optional(),
  author_avatar_url: z.string().optional(),
  content: z.string().catch(""),
  status: z.string().catch("open"),
  resolved_by: z.string().optional(),
  resolved_at: z.string().optional(),
  dispatched_at: z.string().optional(),
  dispatched_issue_comment_id: z.string().optional(),
  created_at: z.string().catch(""),
  updated_at: z.string().catch(""),
});

const TaskCodeReviewSubmissionSchema = z.object({
  id: z.string().catch(""),
  review_id: z.string().catch(""),
  task_id: z.string().catch(""),
  issue_id: z.string().optional(),
  reviewer_id: z.string().catch(""),
  reviewer_name: z.string().optional(),
  reviewer_avatar_url: z.string().optional(),
  verdict: z.string().catch("changes_requested"),
  summary: z.string().optional(),
  comment_count: z.number().int().nonnegative().catch(0),
  issue_comment_id: z.string().optional(),
  dispatch_requested: z.boolean().catch(false),
  created_at: z.string().catch(""),
});

const TaskCodeReviewSummarySchema = z.object({
  available: z.boolean().catch(false),
  task_id: z.string().catch(""),
  issue_id: z.string().optional(),
  execution_mode: z.string().optional(),
  git_branch: z.string().optional(),
  remote_url: z.string().optional(),
  base_branch: z.string().optional(),
  relative_work_dir: z.string().optional(),
  base_tree_oid: z.string().optional(),
  current_tree_oid: z.string().optional(),
  attribution_mode: z.string().optional(),
  concurrent_edit_detected: z.boolean().catch(false),
  is_final: z.boolean().catch(false),
  unavailable_reason: z.string().optional(),
  total_files: z.number().int().nonnegative().catch(0),
  total_additions: z.number().int().nonnegative().catch(0),
  total_deletions: z.number().int().nonnegative().catch(0),
  truncated: z.boolean().catch(false),
  diff_scope: z.enum(["round", "interdiff", "cumulative"]).optional().catch(undefined),
  round_total_files: z.number().int().nonnegative().optional().catch(undefined),
  round_total_additions: z.number().int().nonnegative().optional().catch(undefined),
  round_total_deletions: z.number().int().nonnegative().optional().catch(undefined),
  previous_reviewed_task_id: z.string().optional(),
  previous_reviewed_tree_oid: z.string().optional(),
  branch_base_tree_oid: z.string().optional(),
  interdiff_continuity: z.string().optional(),
  interdiff_available: z.boolean().optional().catch(false),
  interdiff_total_files: z.number().int().nonnegative().optional().catch(0),
  interdiff_total_additions: z.number().int().nonnegative().optional().catch(0),
  interdiff_total_deletions: z.number().int().nonnegative().optional().catch(0),
  interdiff_truncated: z.boolean().optional().catch(false),
  cumulative_available: z.boolean().optional().catch(false),
  cumulative_total_files: z.number().int().nonnegative().optional().catch(0),
  cumulative_total_additions: z.number().int().nonnegative().optional().catch(0),
  cumulative_total_deletions: z.number().int().nonnegative().optional().catch(0),
  cumulative_truncated: z.boolean().optional().catch(false),
  snapshot_seq: z.number().int().nonnegative().catch(0),
  captured_at: z.string().optional(),
  review_status: z.string().optional(),
  reviewed_by: z.string().optional(),
  reviewed_by_name: z.string().optional(),
  reviewed_at: z.string().optional(),
  review_summary: z.string().optional(),
  review_issue_comment_id: z.string().optional(),
  open_comment_count: z.number().int().nonnegative().optional(),
  total_comment_count: z.number().int().nonnegative().optional(),
  repos: z.array(TaskCodeReviewRepoSummarySchema).catch([]),
  files: z.array(TaskCodeReviewFileSummarySchema).catch([]),
  comments: z.array(TaskCodeReviewCommentSchema).catch([]),
  submissions: z.array(TaskCodeReviewSubmissionSchema).catch([]),
});

const TaskCodeReviewFileDiffSchema = z.object({
  id: z.string().catch(""),
  repo_path: z.string().optional(),
  git_branch: z.string().optional(),
  path: z.string().catch(""),
  old_path: z.string().optional(),
  status: z.string().catch("modified"),
  additions: z.number().int().nonnegative().catch(0),
  deletions: z.number().int().nonnegative().catch(0),
  is_binary: z.boolean().catch(false),
  truncated: z.boolean().catch(false),
  patch: z.string().catch(""),
});

const TaskCodeReviewSubmitResultSchema = z.object({
  submission: TaskCodeReviewSubmissionSchema,
  review_status: z.string().catch("pending"),
  issue_comment_id: z.string().optional(),
  dispatched_comment_ids: z.array(z.string()).catch([]),
  trigger_outcomes: z
    .array(z.unknown())
    .transform((items) =>
      items.flatMap((item) => {
        const parsed = CommentTriggerOutcomeSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      }),
    )
    .optional(),
});

const TaskCodeReviewRoundSummarySchema = z.object({
  round_number: z.number().int().positive().catch(1),
  task_id: z.string().catch(""),
  task_status: z.string().optional(),
  available: z.boolean().catch(false),
  execution_mode: z.string().optional(),
  git_branch: z.string().optional(),
  is_final: z.boolean().catch(false),
  review_status: z.string().catch("pending"),
  reviewed_at: z.string().optional(),
  captured_at: z.string().optional(),
  base_tree_oid: z.string().optional(),
  current_tree_oid: z.string().optional(),
  total_files: z.number().int().nonnegative().catch(0),
  total_additions: z.number().int().nonnegative().catch(0),
  total_deletions: z.number().int().nonnegative().catch(0),
  interdiff_available: z.boolean().catch(false),
  interdiff_continuity: z.string().optional(),
  interdiff_total_files: z.number().int().nonnegative().catch(0),
  interdiff_total_additions: z.number().int().nonnegative().catch(0),
  interdiff_total_deletions: z.number().int().nonnegative().catch(0),
  cumulative_available: z.boolean().catch(false),
  cumulative_total_files: z.number().int().nonnegative().catch(0),
  cumulative_total_additions: z.number().int().nonnegative().catch(0),
  cumulative_total_deletions: z.number().int().nonnegative().catch(0),
  previous_reviewed_task_id: z.string().optional(),
  triggered_by_review_task_id: z.string().optional(),
  open_comment_count: z.number().int().nonnegative().catch(0),
  total_comment_count: z.number().int().nonnegative().catch(0),
  submissions: z.array(TaskCodeReviewSubmissionSchema).catch([]),
});

const TaskCodeReviewRoundsResponseSchema = z.object({
  issue_id: z.string().catch(""),
  rounds: z.array(TaskCodeReviewRoundSummarySchema).catch([]),
  open_comments: z.array(TaskCodeReviewCommentSchema).catch([]),
});

export function parseTaskCodeReviewRounds(
  raw: unknown,
  issueId: string,
  endpoint = "GET /api/issues/:id/code-review-rounds",
): TaskCodeReviewRoundsResponse {
  return parseWithFallback(
    raw,
    TaskCodeReviewRoundsResponseSchema,
    {
      issue_id: issueId,
      rounds: [],
      open_comments: [],
    },
    { endpoint },
  );
}

export function emptyTaskCodeReviewSummary(taskId: string): TaskCodeReviewSummary {
  return {
    available: false,
    task_id: taskId,
    concurrent_edit_detected: false,
    is_final: false,
    total_files: 0,
    total_additions: 0,
    total_deletions: 0,
    truncated: false,
    snapshot_seq: 0,
    review_status: "pending",
    open_comment_count: 0,
    total_comment_count: 0,
    repos: [],
    files: [],
    comments: [],
    submissions: [],
  };
}

export function parseTaskCodeReviewSummary(
  raw: unknown,
  taskId: string,
  endpoint = "GET /api/tasks/:id/code-review",
): TaskCodeReviewSummary {
  return parseWithFallback(
    raw,
    TaskCodeReviewSummarySchema,
    emptyTaskCodeReviewSummary(taskId),
    { endpoint },
  );
}

export function parseTaskCodeReviewFileDiff(
  raw: unknown,
  fileId: string,
  endpoint = "GET /api/tasks/:id/code-review/files/:fileId",
): TaskCodeReviewFileDiff {
  return parseWithFallback(
    raw,
    TaskCodeReviewFileDiffSchema,
    {
      id: fileId,
      path: "",
      status: "modified",
      additions: 0,
      deletions: 0,
      is_binary: false,
      truncated: false,
      patch: "",
    },
    { endpoint },
  );
}

export function parseTaskCodeReviewComment(
  raw: unknown,
  taskId: string,
  endpoint = "POST /api/tasks/:id/code-review/comments",
): TaskCodeReviewComment {
  return parseWithFallback(
    raw,
    TaskCodeReviewCommentSchema,
    {
      id: "",
      review_id: "",
      task_id: taskId,
      file_path: "",
      side: "new",
      line_number: 1,
      author_id: "",
      content: "",
      status: "open",
      created_at: "",
      updated_at: "",
    },
    { endpoint },
  );
}

export function parseTaskCodeReviewSubmitResult(
  raw: unknown,
  taskId: string,
  endpoint = "POST /api/tasks/:id/code-review/submit",
): TaskCodeReviewSubmitResult {
  return parseWithFallback(
    raw,
    TaskCodeReviewSubmitResultSchema,
    {
      submission: {
        id: "",
        review_id: "",
        task_id: taskId,
        reviewer_id: "",
        verdict: "changes_requested",
        comment_count: 0,
        dispatch_requested: false,
        created_at: "",
      },
      review_status: "pending",
      dispatched_comment_ids: [],
    },
    { endpoint },
  );
}

const TaskCodeReviewExistingPRSchema = z.object({
  provider: z.string().catch("github"),
  number: z.number().int().nonnegative().catch(0),
  title: z.string().catch(""),
  body: z.string().optional(),
  state: z.string().catch("open"),
  draft: z.boolean().catch(false),
  html_url: z.string().catch(""),
  base_branch: z.string().optional(),
  head_branch: z.string().optional(),
});

const TaskCodeReviewPRContextSchema = z.object({
  provider: z.string().catch("unsupported"),
  remote_url: z.string().optional(),
  repo_label: z.string().optional(),
  repo_path: z.string().optional(),
  branch_name: z.string().optional(),
  base_branch: z.string().optional(),
  default_branch: z.string().optional(),
  branches: z.array(z.string()).catch([]),
  branch_pushed: z.boolean().catch(false),
  can_push_from_daemon: z.boolean().catch(false),
  push_unavailable_reason: z.string().optional(),
  credentials_configured: z.boolean().catch(false),
  unavailable_reason: z.string().optional(),
  existing_pr: TaskCodeReviewExistingPRSchema.optional(),
  suggested_title: z.string().optional(),
  suggested_body: z.string().optional(),
  review_summary_snippet: z.string().optional(),
});

const CreateOrUpdateTaskCodeReviewPRResponseSchema = z.object({
  action: z.string().catch("created"),
  pushed: z.boolean().catch(false),
  head_sha: z.string().optional(),
  pull_request: TaskCodeReviewExistingPRSchema,
});

export function parseTaskCodeReviewPRContext(
  raw: unknown,
  endpoint = "GET /api/tasks/:id/code-review/pr-context",
): TaskCodeReviewPRContext {
  return parseWithFallback(
    raw,
    TaskCodeReviewPRContextSchema,
    {
      provider: "unsupported",
      branches: [],
      branch_pushed: false,
      can_push_from_daemon: false,
      credentials_configured: false,
    },
    { endpoint },
  );
}

export function parseCreateOrUpdateTaskCodeReviewPRResponse(
  raw: unknown,
  endpoint = "POST /api/tasks/:id/code-review/pull-request",
): CreateOrUpdateTaskCodeReviewPRResponse {
  return parseWithFallback(
    raw,
    CreateOrUpdateTaskCodeReviewPRResponseSchema,
    {
      action: "created",
      pushed: false,
      pull_request: {
        provider: "github",
        number: 0,
        title: "",
        state: "open",
        draft: false,
        html_url: "",
      },
    },
    { endpoint },
  );
}
