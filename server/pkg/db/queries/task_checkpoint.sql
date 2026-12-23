-- name: UpsertTaskCheckpoint :one
INSERT INTO task_checkpoint (
    id, workspace_id, task_id, issue_id, seq, stage_kind, label,
    git_snapshot_sha, git_ref, tree_oid, base_tree_oid,
    changed_files_count, summary_json, status
)
VALUES (
    COALESCE(sqlc.narg('id')::uuid, gen_random_uuid()),
    $1, $2, $3, $4, $5, $6,
    $7, $8, $9, $10,
    $11, COALESCE(sqlc.narg('summary_json')::jsonb, '{}'::jsonb), $12
)
ON CONFLICT (task_id, seq) DO UPDATE
SET stage_kind = EXCLUDED.stage_kind,
    label = EXCLUDED.label,
    git_snapshot_sha = EXCLUDED.git_snapshot_sha,
    git_ref = EXCLUDED.git_ref,
    tree_oid = EXCLUDED.tree_oid,
    base_tree_oid = EXCLUDED.base_tree_oid,
    changed_files_count = EXCLUDED.changed_files_count,
    summary_json = EXCLUDED.summary_json,
    status = EXCLUDED.status
RETURNING *;

-- name: ListTaskCheckpointsByTask :many
SELECT *
FROM task_checkpoint
WHERE task_id = $1
  AND workspace_id = $2
ORDER BY seq ASC, created_at ASC;

-- name: ListTaskCheckpointsByTaskIDs :many
SELECT *
FROM task_checkpoint
WHERE workspace_id = $1
  AND task_id = ANY($2::uuid[])
ORDER BY task_id ASC, seq ASC, created_at ASC;

-- name: GetTaskCheckpoint :one
SELECT *
FROM task_checkpoint
WHERE id = $1;

-- name: DeleteTaskCheckpointsByWorkspace :exec
DELETE FROM task_checkpoint
WHERE workspace_id = $1;
