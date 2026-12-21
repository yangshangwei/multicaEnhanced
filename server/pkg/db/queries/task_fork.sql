-- name: CreateForkAgentTask :one
-- Creates a forked execution branch fenced against workspace teardown and
-- issue execution deletion, preserving exact lineage and baseline git metadata.
INSERT INTO agent_task_queue (
    agent_id, runtime_id, issue_id, status, priority, trigger_comment_id,
    coalesced_comment_ids, trigger_summary, force_fresh_session, is_leader_task, handoff_note,
    squad_id, originator_user_id, accountable_user_id, originator_source,
    forked_from_task_id, forked_from_checkpoint_id, fork_root_task_id,
    fork_branch_label, steering_prompt, fork_base_commit, fork_base_branch,
    branch_adoption_state, id
)
SELECT
    $1, $2, $3, 'queued', $4, sqlc.narg(trigger_comment_id),
    COALESCE(sqlc.narg(coalesced_comment_ids)::uuid[], '{}'),
    sqlc.narg(trigger_summary),
    TRUE,
    COALESCE(sqlc.narg('is_leader_task')::boolean, FALSE),
    sqlc.narg(handoff_note),
    sqlc.narg(squad_id),
    sqlc.narg(originator_user_id),
    sqlc.narg(accountable_user_id),
    sqlc.narg(originator_source),
    sqlc.arg(forked_from_task_id),
    sqlc.narg(forked_from_checkpoint_id),
    sqlc.arg(fork_root_task_id),
    sqlc.arg(fork_branch_label),
    sqlc.arg(steering_prompt),
    sqlc.arg(fork_base_commit),
    sqlc.arg(fork_base_branch),
    'candidate',
    COALESCE(sqlc.narg('id')::uuid, gen_random_uuid())
WHERE lock_task_owner_rows($1, $3, $2)
  AND lock_issue_execution($3, sqlc.narg(trigger_comment_id), sqlc.narg(coalesced_comment_ids)::uuid[])
RETURNING *;

-- name: MarkSourceTaskForkCandidate :one
-- Stamps fork_root_task_id and promotes an unlabelled source task into
-- 'candidate' adoption state without altering an already adopted/candidate row.
UPDATE agent_task_queue
SET fork_root_task_id = COALESCE(fork_root_task_id, $2),
    branch_adoption_state = CASE
        WHEN branch_adoption_state = '' THEN 'candidate'
        ELSE branch_adoption_state
    END
WHERE id = $1
RETURNING *;

-- name: CountForkTasksByIssue :one
SELECT COUNT(*)::bigint
FROM agent_task_queue
WHERE issue_id = $1
  AND forked_from_task_id IS NOT NULL;

-- name: ListActiveTasksByIssueAndAgent :many
SELECT *
FROM agent_task_queue
WHERE issue_id = $1
  AND agent_id = $2
  AND status IN ('running', 'waiting_local_directory')
ORDER BY created_at DESC;

-- name: LockIssueRowForFork :one
-- Uses FOR NO KEY UPDATE so concurrent fork/adopt mutations on the same issue
-- serialize cleanly without blocking FOR KEY SHARE NOWAIT in lock_issue_execution.
SELECT id, workspace_id
FROM issue
WHERE id = $1
FOR NO KEY UPDATE;

-- name: AdoptIssueTaskBranch :one
UPDATE agent_task_queue
SET branch_adoption_state = 'adopted',
    adopted_at = now(),
    adopted_by_user_id = $2,
    fork_root_task_id = COALESCE(fork_root_task_id, id)
WHERE id = $1
  AND issue_id = $3
RETURNING *;

-- name: ArchiveSiblingBranchTasks :many
UPDATE agent_task_queue
SET branch_adoption_state = 'archived'
WHERE issue_id = $1
  AND id <> $2
  AND (
    branch_adoption_state IN ('candidate', 'adopted')
    OR fork_root_task_id IS NOT NULL
  )
RETURNING *;

-- name: GetAdoptedTaskBranchForIssue :one
SELECT id, agent_id, runtime_id, branch_name, session_id, work_dir, result
FROM agent_task_queue
WHERE issue_id = $1
  AND branch_adoption_state = 'adopted'
ORDER BY adopted_at DESC NULLS LAST, created_at DESC
LIMIT 1;

-- name: ListTaskMessagesForForkContext :many
-- Returns ordered timeline messages for a source task, optionally truncated at
-- max_seq (used by Phase 2 step checkpoints; NULL returns the full run).
SELECT seq, type, tool, content, output, created_at
FROM task_message
WHERE task_id = $1
  AND (sqlc.narg('max_seq')::integer IS NULL OR seq <= sqlc.narg('max_seq')::integer)
ORDER BY seq ASC
LIMIT $2;
