-- name: CreateDaemonGitPushRequest :one
INSERT INTO daemon_git_push_request (
    id,
    workspace_id,
    daemon_id,
    runtime_id,
    task_id,
    local_path,
    repo_path,
    branch_name,
    remote_name,
    status,
    requested_by,
    created_at,
    updated_at
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10, now(), now()
)
RETURNING *;

-- name: ClaimPendingDaemonGitPushRequests :many
WITH claimed AS (
    SELECT r.id
    FROM daemon_git_push_request r
    WHERE r.runtime_id = $1
      AND r.status = 'pending'
    ORDER BY r.created_at ASC
    LIMIT $2
    FOR UPDATE SKIP LOCKED
)
UPDATE daemon_git_push_request req
SET status = 'running',
    updated_at = now()
FROM claimed
WHERE req.id = claimed.id
RETURNING req.*;

-- name: GetDaemonGitPushRequestByID :one
SELECT * FROM daemon_git_push_request
WHERE id = $1;

-- name: CompleteDaemonGitPushRequest :one
UPDATE daemon_git_push_request
SET status = $3,
    head_sha = $4,
    remote_url = $5,
    error_code = $6,
    error_message = $7,
    completed_at = now(),
    updated_at = now()
WHERE id = $1
  AND runtime_id = $2
  AND status IN ('pending', 'running')
RETURNING *;

-- name: FailTimedOutDaemonGitPushRequest :exec
UPDATE daemon_git_push_request
SET status = 'failed',
    error_code = 'timeout',
    error_message = $2,
    completed_at = now(),
    updated_at = now()
WHERE id = $1
  AND status IN ('pending', 'running');

-- name: CancelPendingDaemonGitPushRequest :exec
UPDATE daemon_git_push_request
SET status = 'failed',
    error_code = 'cancelled',
    error_message = $2,
    completed_at = now(),
    updated_at = now()
WHERE id = $1
  AND status = 'pending';

-- name: GetActiveDaemonGitPushRequest :one
SELECT * FROM daemon_git_push_request
WHERE workspace_id = $1
  AND runtime_id = $2
  AND local_path = $3
  AND repo_path = $4
  AND branch_name = $5
  AND remote_name = $6
  AND status IN ('pending', 'running')
  AND created_at > now() - interval '2 minutes'
ORDER BY created_at DESC
LIMIT 1;

-- name: DeleteDaemonGitPushRequestsByWorkspace :exec
DELETE FROM daemon_git_push_request
WHERE workspace_id = $1;
