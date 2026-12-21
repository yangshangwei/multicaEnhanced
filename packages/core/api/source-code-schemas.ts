import { z } from "zod";
import type {
  SourceCodeKind,
  SourceFileContent,
  SourceGitBranchesResponse,
  SourceGitCommitsResponse,
  SourceGitDiff,
  SourceInspection,
  SourceSearchResponse,
  SourceTreeResponse,
} from "../types/source-code";
import { parseWithFallback } from "./schema";

const IssueSourceSelectionSchema = z.object({
  resource_id: z.string().min(1),
  repo_path: z.string().optional(),
  path: z.string().min(1),
  ref: z.string().optional(),
}).nullable();

export function parseIssueSourceSelection(raw: unknown) {
  return parseWithFallback<z.infer<typeof IssueSourceSelectionSchema>>(
    raw, IssueSourceSelectionSchema, null,
    { endpoint: "GET /api/issues/:id/source-selection", redact: true },
  );
}

const SourceCodeKindSchema = z.enum(["github_repo", "local_directory"]);

const SourceCodeAvailabilitySchema = z
  .enum([
    "accessible",
    "other_device",
    "daemon_offline",
    "unsupported_remote",
    "permission_denied",
    "not_found",
    "error",
  ])
  .catch("error");

const SourceSubRepoSchema = z.object({
  path: z.string().catch(""),
  name: z.string().catch(""),
  current_branch: z.string().optional(),
  head_sha: z.string().optional(),
});

const SourceInspectionSchema = z.object({
  resource_id: z.string().min(1),
  kind: SourceCodeKindSchema,
  availability: SourceCodeAvailabilitySchema,
  is_git_repo: z.boolean().catch(false),
  is_parent_directory: z.boolean().catch(false),
  root_name: z.string().catch(""),
  default_branch: z.string().optional(),
  current_branch: z.string().optional(),
  head_sha: z.string().optional(),
  sub_repos: z.array(SourceSubRepoSchema).catch([]),
  device_name: z.string().nullable().optional(),
  daemon_id: z.string().nullable().optional(),
  error_code: z.string().optional(),
  error_message: z.string().optional(),
});

const SourceTreeEntrySchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(["file", "dir"]),
  size: z.number().int().nonnegative().optional(),
  is_git_repo: z.boolean().optional(),
  sub_repo_path: z.string().optional(),
});

const SourceTreeResponseSchema = z.object({
  path: z.string().catch(""),
  entries: z.array(SourceTreeEntrySchema).catch([]),
  truncated: z.boolean().catch(false),
});

const SourceFileContentSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
  encoding: z.literal("utf-8").catch("utf-8"),
  size: z.number().int().nonnegative().catch(0),
  line_count: z.number().int().nonnegative().catch(0),
  language: z.string().optional(),
  is_binary: z.boolean().catch(false),
  truncated: z.boolean().catch(false),
  ref: z.string().optional(),
});

const SourceSearchModeSchema = z.enum(["filename", "content"]);
const SourceSearchRefNoteSchema = z.enum(["default_branch_only"]);

const SourceSearchMatchSchema = z.object({
  path: z.string().catch(""),
  name: z.string().catch(""),
  kind: z.enum(["file", "dir"]).catch("file"),
  line: z.number().int().positive().optional().catch(undefined),
  preview: z.string().optional().catch(undefined),
  match_start: z.number().int().nonnegative().optional().catch(undefined),
  match_end: z.number().int().nonnegative().optional().catch(undefined),
});

const SourceSearchResponseSchema = z.object({
  query: z.string().catch(""),
  mode: SourceSearchModeSchema.optional().catch(undefined),
  matches: z.array(SourceSearchMatchSchema).catch([]),
  truncated: z.boolean().catch(false),
  ref_note: SourceSearchRefNoteSchema.optional().catch(undefined),
});

const SourceGitBranchSchema = z.object({
  name: z.string().catch(""),
  is_current: z.boolean().catch(false),
  is_default: z.boolean().optional(),
  sha: z.string().optional(),
});

const SourceGitBranchesResponseSchema = z.object({
  branches: z.array(SourceGitBranchSchema).catch([]),
});

const SourceGitCommitSchema = z.object({
  sha: z.string().catch(""),
  short_sha: z.string().catch(""),
  message: z.string().catch(""),
  author: z.string().catch(""),
  authored_at: z.string().catch(""),
});

const SourceGitCommitsResponseSchema = z.object({
  commits: z.array(SourceGitCommitSchema).catch([]),
});

const SourceDiffFileStatusSchema = z
  .enum(["added", "modified", "deleted", "renamed", "copied"])
  .catch("modified");

const SourceGitDiffFileSchema = z.object({
  path: z.string().catch(""),
  old_path: z.string().optional(),
  status: SourceDiffFileStatusSchema,
  additions: z.number().int().nonnegative().catch(0),
  deletions: z.number().int().nonnegative().catch(0),
  is_binary: z.boolean().catch(false),
  truncated: z.boolean().catch(false),
  patch: z.string().catch(""),
});

const SourceGitDiffSchema = z.object({
  repo_path: z.string().catch(""),
  base_ref: z.string().optional(),
  head_ref: z.string().optional(),
  files: z.array(SourceGitDiffFileSchema).catch([]),
});

export function parseSourceInspection(
  raw: unknown,
  resourceId: string,
  kind: SourceCodeKind = "github_repo",
  endpoint = "GET /api/projects/:id/resources/:resourceId/code/inspect",
): SourceInspection {
  const inspection = parseWithFallback<SourceInspection>(
    raw,
    SourceInspectionSchema,
    {
      resource_id: resourceId,
      kind,
      availability: "error",
      is_git_repo: false,
      is_parent_directory: false,
      root_name: "",
      sub_repos: [],
    },
    { endpoint, redact: true },
  );
  if (inspection.resource_id !== resourceId || inspection.kind !== kind) {
    throw new Error("Unexpected project source");
  }
  return inspection;
}

export function parseSourceTreeResponse(
  raw: unknown,
  path = "",
  endpoint = "GET /api/projects/:id/resources/:resourceId/code/tree",
): SourceTreeResponse {
  return parseWithFallback(
    raw,
    SourceTreeResponseSchema,
    { path, entries: [], truncated: false },
    { endpoint, redact: true },
  );
}

export function parseSourceFileContent(
  raw: unknown,
  path = "",
  endpoint = "GET /api/projects/:id/resources/:resourceId/code/file",
): SourceFileContent {
  const file = parseWithFallback<SourceFileContent | null>(
    raw,
    SourceFileContentSchema,
    null,
    { endpoint, redact: true },
  );
  if (!file || (path && file.path !== path)) throw new Error("Invalid source file response");
  return file;
}

export function parseSourceSearchResponse(
  raw: unknown,
  query = "",
  endpoint = "GET /api/projects/:id/resources/:resourceId/code/search",
): SourceSearchResponse {
  return parseWithFallback(
    raw,
    SourceSearchResponseSchema,
    { query, matches: [], truncated: false },
    { endpoint, redact: true },
  );
}

export function parseSourceGitBranchesResponse(
  raw: unknown,
  endpoint = "GET /api/projects/:id/resources/:resourceId/code/branches",
): SourceGitBranchesResponse {
  return parseWithFallback(
    raw,
    SourceGitBranchesResponseSchema,
    { branches: [] },
    { endpoint, redact: true },
  );
}

export function parseSourceGitCommitsResponse(
  raw: unknown,
  endpoint = "GET /api/projects/:id/resources/:resourceId/code/commits",
): SourceGitCommitsResponse {
  return parseWithFallback(
    raw,
    SourceGitCommitsResponseSchema,
    { commits: [] },
    { endpoint, redact: true },
  );
}

export function parseSourceGitDiff(
  raw: unknown,
  repoPath = "",
  endpoint = "GET /api/projects/:id/resources/:resourceId/code/diff",
): SourceGitDiff {
  return parseWithFallback(
    raw,
    SourceGitDiffSchema,
    { repo_path: repoPath, files: [] },
    { endpoint, redact: true },
  );
}
