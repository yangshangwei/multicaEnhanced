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
    AND f.task_id = review.task_id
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
    created_at,
    updated_at
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
    $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, now(), now()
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
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
)
RETURNING *;

-- name: ListTaskCodeReviewFileSummaries :many
SELECT
    id,
    review_id,
    workspace_id,
    task_id,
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
WHERE review_id = $1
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
