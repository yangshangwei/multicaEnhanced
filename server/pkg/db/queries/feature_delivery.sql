-- name: ListFeatureDeliveryRuns :many
-- Rebuild the current decision from the admitted run identities. Keep old
-- review findings across revisions, but never use completion order as recency.
SELECT t.id, t.agent_id, t.status, t.created_at, t.completed_at,
       (t.context->'feature_delivery')::jsonb AS binding,
       jsonb_build_object('feature_delivery_attested', t.result->'feature_delivery_attested',
                          'local_worktree_candidate', t.result->'local_worktree_candidate',
                          'local_worktree_resource_id', t.result->'local_worktree_resource_id',
                          'local_worktree_verified', t.result->'local_worktree_verified',
                          'feature_delivery_report', t.result->'feature_delivery_report')::jsonb AS facts
FROM agent_task_queue t
JOIN issue i ON i.id=t.issue_id
WHERE t.issue_id=sqlc.arg(issue_id) AND i.workspace_id=sqlc.arg(workspace_id)
  AND t.context ? 'feature_delivery'
ORDER BY t.created_at, t.id;

-- name: ListFeatureDeliveryReports :many
-- An explicit comment is the only source for a review or QA decision.
-- CreateComment refuses the marker on an agent-attributed comment unless the
-- request carries that agent's task token (deliveryReportAuthorized), so these
-- author and source task columns can be trusted.
SELECT id, content FROM comment
WHERE issue_id=sqlc.arg(issue_id) AND workspace_id=sqlc.arg(workspace_id)
  AND author_type='agent' AND author_id=sqlc.arg(agent_id)
  AND source_task_id=sqlc.arg(task_id) AND type='comment' AND deleted_at IS NULL
  AND strpos(content, 'multica-delivery') > 0
LIMIT 2;

-- name: LockFeatureDeliveryPRs :exec
-- Also stabilize closed and reference-only links. Either can become a
-- working PR while the current checks are being evaluated. The caller holds
-- the issue FOR UPDATE, which fences new links via the existing issue FK.
SELECT p.id
FROM issue_pull_request l
JOIN github_pull_request p ON p.id=l.pull_request_id
WHERE l.issue_id=sqlc.arg(issue_id) AND p.workspace_id=sqlc.arg(workspace_id)
ORDER BY p.id
FOR SHARE OF p,l NOWAIT;

-- name: ListFeatureDeliveryChecks :many
-- Lock the parent snapshot against its atomic check-run replacement. Expose
-- missing checks as null rows so they cannot be mistaken for success.
SELECT p.id,p.repo_owner,p.repo_name,p.head_sha,p.snapshot_head_sha,p.snapshot_complete,
       p.snapshot_fetched_at, c.name, c.status, c.conclusion, c.details_url, c.is_status_context
FROM issue_pull_request l
JOIN github_pull_request p ON p.id=l.pull_request_id
LEFT JOIN github_pull_request_check_run c ON c.pr_id=p.id AND c.head_sha=p.snapshot_head_sha
WHERE l.issue_id=sqlc.arg(issue_id) AND p.workspace_id=sqlc.arg(workspace_id)
  AND NOT l.reference_only AND (p.state IN ('open','draft') OR p.merged_at IS NOT NULL)
ORDER BY p.id,c.ordinal
FOR SHARE OF p,l;

-- name: LockFeatureDeliveryActors :many
-- The actors must still belong to the selected squad at admission. Keep the
-- membership and current agent rows stable until the status write commits.
SELECT a.id, a.template_key
FROM squad s
JOIN squad_member m ON m.squad_id=s.id AND m.member_type='agent'
JOIN agent a ON a.id=m.member_id AND a.workspace_id=s.workspace_id
WHERE s.workspace_id=sqlc.arg(workspace_id) AND s.id=sqlc.arg(squad_id)
  AND s.template_key='feature-delivery' AND s.archived_at IS NULL
  AND a.archived_at IS NULL AND a.id=ANY(sqlc.arg(actor_ids)::uuid[])
ORDER BY a.id
FOR SHARE OF s,m,a NOWAIT;
