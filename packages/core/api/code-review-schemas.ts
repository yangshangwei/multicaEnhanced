import { z } from "zod";
import type {
  TaskCodeReviewFileDiff,
  TaskCodeReviewSummary,
} from "../types/code-review";
import { parseWithFallback } from "./schema";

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
  repos: z.array(TaskCodeReviewRepoSummarySchema).catch([]),
  files: z.array(TaskCodeReviewFileSummarySchema).catch([]),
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
    repos: [],
    files: [],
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
