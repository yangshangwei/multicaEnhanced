import { z } from "zod";
import type {
  TaskCodeReviewComment,
  TaskCodeReviewFileDiff,
  TaskCodeReviewSubmitResult,
  TaskCodeReviewSummary,
} from "../types/code-review";
import { parseWithFallback } from "./schema";
import { CommentTriggerOutcomeSchema } from "./schemas";

const TaskCodeReviewRepoSummarySchema = z.object({
  repo_path: z.string().catch(""),
  git_branch: z.string().catch(""),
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
