-- name: GetTaskCodeReviewByTaskID :one
SELECT * FROM task_code_review
WHERE task_id = $1;

-- name: GetTaskCodeReviewByTaskAndWorkspace :one
SELECT * FROM task_code_review
WHERE task_id = $1 AND workspace_id = $2;

-- name: GetIssueSourceSelection :one
-- Review snapshots are local-directory executions. Resolve them against the
-- current project binding on the same daemon, never a client-supplied root.
SELECT review.task_id, resource.id AS resource_id, f.repo_path, f.path,
       CASE WHEN review.execution_mode = 'worktree' THEN f.git_branch ELSE '' END::text AS ref
FROM task_code_review review
JOIN agent_task_queue task ON task.id = review.task_id AND task.issue_id = review.issue_id
JOIN agent_runtime runtime ON runtime.id = task.runtime_id AND runtime.workspace_id = review.workspace_id
JOIN project_resource resource ON resource.project_id = sqlc.arg(project_id)
    AND resource.workspace_id = review.workspace_id AND resource.resource_type = 'local_directory'
    AND resource.resource_ref->>'daemon_id' = runtime.daemon_id
JOIN task_code_review_file f ON f.review_id = review.id AND f.workspace_id = review.workspace_id
    AND f.task_id = review.task_id AND f.diff_scope = 'round'
WHERE review.workspace_id = sqlc.arg(workspace_id) AND review.issue_id = sqlc.arg(issue_id)
    AND review.unavailable_reason = '' AND f.status <> 'deleted' AND NOT f.is_binary
    AND resource.resource_ref->>'local_path' = COALESCE(NULLIF(
        CASE WHEN review.execution_mode = 'worktree' THEN task.durable_work_dir ELSE task.work_dir END,
        ''), resource.resource_ref->>'local_path')
ORDER BY review.captured_at DESC, review.id, f.sort_order, f.id
LIMIT 1;

-- name: GetTaskCodeReviewForUpdate :one
SELECT * FROM task_code_review
WHERE task_id = $1
FOR UPDATE;

-- name: UpsertTaskCodeReview :one
INSERT INTO task_code_review (
    id,
    workspace_id,
    task_id,
    issue_id,
    execution_mode,
    git_branch,
    relative_work_dir,
    base_tree_oid,
    current_tree_oid,
    attribution_mode,
    concurrent_edit_detected,
    is_final,
    unavailable_reason,
    total_files,
    total_additions,
    total_deletions,
    truncated,
    snapshot_seq,
    captured_at,
    repos,
    previous_reviewed_task_id,
    previous_reviewed_tree_oid,
    branch_base_tree_oid,
    interdiff_available,
    interdiff_total_files,
    interdiff_total_additions,
    interdiff_total_deletions,
    interdiff_truncated,
    cumulative_available,
    cumulative_total_files,
    cumulative_total_additions,
    cumulative_total_deletions,
    cumulative_truncated,
    remote_url,
    base_branch,
    created_at,
    updated_at
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
    $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
    $21, $22, $23, $24, $25, $26, $27, $28, $29, $30,
    $31, $32, $33, $34, $35, now(), now()
)
ON CONFLICT (task_id) DO UPDATE SET
    issue_id = EXCLUDED.issue_id,
    execution_mode = EXCLUDED.execution_mode,
    git_branch = EXCLUDED.git_branch,
    relative_work_dir = EXCLUDED.relative_work_dir,
    base_tree_oid = EXCLUDED.base_tree_oid,
    current_tree_oid = EXCLUDED.current_tree_oid,
    attribution_mode = EXCLUDED.attribution_mode,
    concurrent_edit_detected = EXCLUDED.concurrent_edit_detected,
    is_final = EXCLUDED.is_final,
    unavailable_reason = EXCLUDED.unavailable_reason,
    total_files = EXCLUDED.total_files,
    total_additions = EXCLUDED.total_additions,
    total_deletions = EXCLUDED.total_deletions,
    truncated = EXCLUDED.truncated,
    snapshot_seq = EXCLUDED.snapshot_seq,
    captured_at = EXCLUDED.captured_at,
    repos = EXCLUDED.repos,
    previous_reviewed_task_id = EXCLUDED.previous_reviewed_task_id,
    previous_reviewed_tree_oid = EXCLUDED.previous_reviewed_tree_oid,
    branch_base_tree_oid = EXCLUDED.branch_base_tree_oid,
    interdiff_available = EXCLUDED.interdiff_available,
    interdiff_total_files = EXCLUDED.interdiff_total_files,
    interdiff_total_additions = EXCLUDED.interdiff_total_additions,
    interdiff_total_deletions = EXCLUDED.interdiff_total_deletions,
    interdiff_truncated = EXCLUDED.interdiff_truncated,
    cumulative_available = EXCLUDED.cumulative_available,
    cumulative_total_files = EXCLUDED.cumulative_total_files,
    cumulative_total_additions = EXCLUDED.cumulative_total_additions,
    cumulative_total_deletions = EXCLUDED.cumulative_total_deletions,
    cumulative_truncated = EXCLUDED.cumulative_truncated,
    remote_url = EXCLUDED.remote_url,
    base_branch = EXCLUDED.base_branch,
    updated_at = now()
RETURNING *;

-- name: DeleteTaskCodeReviewFilesByReviewID :exec
DELETE FROM task_code_review_file
WHERE review_id = $1;

-- name: CreateTaskCodeReviewFile :one
INSERT INTO task_code_review_file (
    id,
    review_id,
    workspace_id,
    task_id,
    diff_scope,
    repo_path,
    git_branch,
    path,
    old_path,
    status,
    additions,
    deletions,
    is_binary,
    truncated,
    patch,
    sort_order
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
)
RETURNING *;

-- name: ListTaskCodeReviewFileSummaries :many
SELECT
    id,
    review_id,
    workspace_id,
    task_id,
    diff_scope,
    repo_path,
    git_branch,
    path,
    old_path,
    status,
    additions,
    deletions,
    is_binary,
    truncated,
    sort_order
FROM task_code_review_file
WHERE review_id = $1 AND diff_scope = 'round'
ORDER BY sort_order ASC, repo_path ASC, path ASC;

-- name: ListTaskCodeReviewFileSummariesByScope :many
SELECT
    id,
    review_id,
    workspace_id,
    task_id,
    diff_scope,
    repo_path,
    git_branch,
    path,
    old_path,
    status,
    additions,
    deletions,
    is_binary,
    truncated,
    sort_order
FROM task_code_review_file
WHERE review_id = $1 AND diff_scope = $2
ORDER BY sort_order ASC, repo_path ASC, path ASC;

-- name: GetTaskCodeReviewFileByID :one
SELECT * FROM task_code_review_file
WHERE id = $1 AND task_id = $2 AND workspace_id = $3;

-- name: DeleteTaskCodeReviewsByWorkspace :exec
DELETE FROM task_code_review
WHERE workspace_id = $1;

-- name: DeleteTaskCodeReviewFilesByWorkspace :exec
DELETE FROM task_code_review_file
WHERE workspace_id = $1;

-- name: DeleteTaskCodeReviewCommentsByWorkspace :exec
DELETE FROM task_code_review_comment
WHERE workspace_id = $1;

-- name: DeleteTaskCodeReviewSubmissionsByWorkspace :exec
DELETE FROM task_code_review_submission
WHERE workspace_id = $1;

-- name: CreateTaskCodeReviewComment :one
INSERT INTO task_code_review_comment (
    id,
    review_id,
    workspace_id,
    task_id,
    issue_id,
    repo_path,
    file_path,
    side,
    line_number,
    hunk_header,
    code_excerpt,
    author_id,
    content,
    created_at,
    updated_at
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now(), now()
)
RETURNING *;

-- name: GetTaskCodeReviewCommentByID :one
SELECT * FROM task_code_review_comment
WHERE id = $1 AND task_id = $2 AND workspace_id = $3;

-- name: ListTaskCodeReviewCommentsByTask :many
SELECT
    c.id,
    c.review_id,
    c.workspace_id,
    c.task_id,
    c.issue_id,
    c.repo_path,
    c.file_path,
    c.side,
    c.line_number,
    c.hunk_header,
    c.code_excerpt,
    c.author_id,
    COALESCE(u.name, '')::text AS author_name,
    COALESCE(u.avatar_url, '')::text AS author_avatar_url,
    c.content,
    c.status,
    c.resolved_by,
    c.resolved_at,
    c.dispatched_at,
    c.dispatched_issue_comment_id,
    c.created_at,
    c.updated_at
FROM task_code_review_comment c
LEFT JOIN "user" u ON u.id = c.author_id
WHERE c.workspace_id = $1 AND c.task_id = $2
ORDER BY c.created_at ASC, c.id ASC;

-- name: UpdateTaskCodeReviewCommentContent :one
UPDATE task_code_review_comment
SET content = $4, updated_at = now()
WHERE id = $1 AND task_id = $2 AND workspace_id = $3
RETURNING *;

-- name: UpdateTaskCodeReviewCommentStatus :one
UPDATE task_code_review_comment
SET status = $4, resolved_by = $5, resolved_at = $6, updated_at = now()
WHERE id = $1 AND task_id = $2 AND workspace_id = $3
RETURNING *;

-- name: DeleteTaskCodeReviewComment :execrows
DELETE FROM task_code_review_comment
WHERE id = $1 AND task_id = $2 AND workspace_id = $3;

-- name: MarkTaskCodeReviewCommentsDispatched :exec
UPDATE task_code_review_comment
SET dispatched_at = now(), dispatched_issue_comment_id = $1, updated_at = now()
WHERE workspace_id = $2 AND task_id = $3 AND id = ANY($4::uuid[]);

-- name: ClaimTaskCodeReviewCommentsForDispatch :many
UPDATE task_code_review_comment
SET dispatched_at = now(), dispatched_issue_comment_id = $1, updated_at = now()
WHERE workspace_id = $2
  AND task_id = $3
  AND id = ANY($4::uuid[])
  AND status = 'open'
  AND dispatched_at IS NULL
RETURNING id;

-- name: UpdateTaskCodeReviewVerdict :one
UPDATE task_code_review
SET review_status = $3,
    reviewed_by = $4,
    reviewed_at = $5,
    review_summary = $6,
    updated_at = now()
WHERE task_id = $1 AND workspace_id = $2
RETURNING *;

-- name: SetTaskCodeReviewIssueCommentID :exec
UPDATE task_code_review
SET review_issue_comment_id = $3, updated_at = now()
WHERE task_id = $1 AND workspace_id = $2;

-- name: CreateTaskCodeReviewSubmission :one
INSERT INTO task_code_review_submission (
    id,
    review_id,
    workspace_id,
    task_id,
    issue_id,
    reviewer_id,
    verdict,
    summary,
    comment_count,
    issue_comment_id,
    dispatch_requested,
    created_at
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now()
)
RETURNING *;

-- name: SetTaskCodeReviewSubmissionIssueCommentID :exec
UPDATE task_code_review_submission
SET issue_comment_id = $3
WHERE id = $1 AND workspace_id = $2;

-- name: ListTaskCodeReviewSubmissionsByTask :many
SELECT
    s.id,
    s.review_id,
    s.workspace_id,
    s.task_id,
    s.issue_id,
    s.reviewer_id,
    COALESCE(u.name, '')::text AS reviewer_name,
    COALESCE(u.avatar_url, '')::text AS reviewer_avatar_url,
    s.verdict,
    s.summary,
    s.comment_count,
    s.issue_comment_id,
    s.dispatch_requested,
    s.created_at
FROM task_code_review_submission s
LEFT JOIN "user" u ON u.id = s.reviewer_id
WHERE s.workspace_id = $1 AND s.task_id = $2
ORDER BY s.created_at DESC, s.id DESC;

-- name: GetLatestReviewedTaskCodeReviewForIssue :one
SELECT r.*
FROM task_code_review r
WHERE r.workspace_id = $1
  AND r.issue_id = $2
  AND r.task_id <> $3
  AND r.unavailable_reason = ''
  AND r.current_tree_oid <> ''
  AND (r.review_status IN ('approved', 'changes_requested') OR r.reviewed_at IS NOT NULL)
ORDER BY COALESCE(r.reviewed_at, r.captured_at) DESC, r.captured_at DESC, r.id DESC
LIMIT 1;

-- name: GetLatestReviewedTaskCodeReviewBeforeForIssue :one
SELECT r.*
FROM task_code_review r
WHERE r.workspace_id = $1
  AND r.issue_id = $2
  AND r.task_id <> $3
  AND r.unavailable_reason = ''
  AND r.current_tree_oid <> ''
  AND r.captured_at < $4
  AND (r.review_status IN ('approved', 'changes_requested') OR r.reviewed_at IS NOT NULL)
ORDER BY COALESCE(r.reviewed_at, r.captured_at) DESC, r.captured_at DESC, r.id DESC
LIMIT 1;

-- name: GetFirstTaskCodeReviewForIssue :one
SELECT r.*
FROM task_code_review r
WHERE r.workspace_id = $1
  AND r.issue_id = $2
  AND r.task_id <> $3
  AND r.unavailable_reason = ''
  AND r.base_tree_oid <> ''
ORDER BY r.captured_at ASC, r.created_at ASC, r.id ASC
LIMIT 1;

-- name: ListTaskCodeReviewsByIssue :many
SELECT
    r.*,
    COALESCE(t.status, '')::text AS task_status,
    t.trigger_comment_id,
    COALESCE(t.coalesced_comment_ids, '{}'::uuid[]) AS coalesced_comment_ids,
    COALESCE(t.delivered_comment_ids, '{}'::uuid[]) AS delivered_comment_ids,
    (
        SELECT COUNT(*)::int
        FROM task_code_review_comment c
        WHERE c.workspace_id = r.workspace_id
          AND c.task_id = r.task_id
          AND c.status = 'open'
    ) AS open_comment_count,
    (
        SELECT COUNT(*)::int
        FROM task_code_review_comment c
        WHERE c.workspace_id = r.workspace_id
          AND c.task_id = r.task_id
    ) AS total_comment_count
FROM task_code_review r
LEFT JOIN agent_task_queue t ON t.id = r.task_id
WHERE r.workspace_id = $1 AND r.issue_id = $2
ORDER BY r.captured_at ASC, r.created_at ASC, r.id ASC;

-- name: ListTaskCodeReviewSubmissionsByIssue :many
SELECT
    s.id,
    s.review_id,
    s.workspace_id,
    s.task_id,
    s.issue_id,
    s.reviewer_id,
    COALESCE(u.name, '')::text AS reviewer_name,
    COALESCE(u.avatar_url, '')::text AS reviewer_avatar_url,
    s.verdict,
    s.summary,
    s.comment_count,
    s.issue_comment_id,
    s.dispatch_requested,
    s.created_at
FROM task_code_review_submission s
LEFT JOIN "user" u ON u.id = s.reviewer_id
WHERE s.workspace_id = $1 AND s.issue_id = $2
ORDER BY s.created_at DESC, s.id DESC;

-- name: ListOpenTaskCodeReviewCommentsByIssue :many
SELECT
    c.id,
    c.review_id,
    c.workspace_id,
    c.task_id,
    c.issue_id,
    c.repo_path,
    c.file_path,
    c.side,
    c.line_number,
    c.hunk_header,
    c.code_excerpt,
    c.author_id,
    COALESCE(u.name, '')::text AS author_name,
    COALESCE(u.avatar_url, '')::text AS author_avatar_url,
    c.content,
    c.status,
    c.resolved_by,
    c.resolved_at,
    c.dispatched_at,
    c.dispatched_issue_comment_id,
    c.created_at,
    c.updated_at
FROM task_code_review_comment c
LEFT JOIN "user" u ON u.id = c.author_id
WHERE c.workspace_id = $1
  AND c.issue_id = $2
  AND c.status = 'open'
ORDER BY c.created_at ASC, c.id ASC;
