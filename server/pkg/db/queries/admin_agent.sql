-- name: ListAdminAgents :many
-- List and detail share one organization scope. Resolve permission before
-- searching so a hidden name cannot be inferred from page membership.
WITH scoped AS (
 SELECT a.id, a.created_at, a.workspace_id, a.name, a.runtime_id, a.model,
        (a.archived_at IS NOT NULL)::boolean AS archived,
        CASE WHEN m.user_id IS NOT NULL THEN w.name ELSE '' END::text AS workspace_name,
        CASE WHEN m.user_id IS NOT NULL THEN w.slug ELSE '' END::text AS workspace_slug,
        (m.user_id IS NOT NULL AND
          (a.owner_id=m.user_id OR m.role IN ('owner','admin')
           OR (a.permission_mode='public_to' AND EXISTS (
             SELECT 1 FROM agent_invocation_target target WHERE target.agent_id=a.id
             AND (target.target_type='workspace' OR (target.target_type='member' AND target.target_id=m.user_id))))))
          ::boolean AS can_view
 FROM agent a
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id AND ow.organization_id=sqlc.arg('organization_id')::uuid
 JOIN workspace w ON w.id=a.workspace_id
 LEFT JOIN member m ON m.workspace_id=w.id AND m.user_id=sqlc.arg('actor_id')::uuid
 WHERE a.kind='user' AND a.created_at<=sqlc.arg('as_of')::timestamptz
 AND (sqlc.narg('agent_id')::uuid IS NULL OR a.id=sqlc.narg('agent_id'))
 AND (sqlc.narg('workspace_id')::uuid IS NULL OR a.workspace_id=sqlc.narg('workspace_id'))
 AND (sqlc.arg('include_archived')::boolean OR a.archived_at IS NULL)
 AND (sqlc.narg('after_time')::timestamptz IS NULL OR (a.created_at,a.id)<(sqlc.narg('after_time'),sqlc.narg('after_id')::uuid))
), page AS MATERIALIZED (
 SELECT s.* FROM scoped s
 WHERE sqlc.arg('search')::text='' OR s.id::text=lower(sqlc.arg('search'))
       OR (s.can_view AND strpos(lower(s.name),lower(sqlc.arg('search')))>0)
 ORDER BY s.created_at DESC,s.id DESC LIMIT sqlc.arg('page_limit')::int
), finished AS MATERIALIZED (
 SELECT t.agent_id,t.id,t.status,t.started_at,t.completed_at,t.failure_reason
 FROM page p JOIN agent_task_queue t ON t.agent_id=p.id
 WHERE t.completed_at>=sqlc.arg('time_from')::timestamptz AND t.completed_at<sqlc.arg('time_to')::timestamptz
 AND t.completed_at<=sqlc.arg('as_of')::timestamptz
), outcomes AS (
 SELECT f.agent_id,
   count(*) FILTER (WHERE f.status='completed') AS completed,
   count(*) FILTER (WHERE f.status='failed') AS failed,
   count(*) FILTER (WHERE f.status='cancelled') AS cancelled,
   count(*) FILTER (WHERE f.completed_at>=f.started_at) AS run_samples,
   percentile_cont(0.50) WITHIN GROUP (ORDER BY extract(epoch FROM f.completed_at-f.started_at))
     FILTER (WHERE f.completed_at>=f.started_at) AS run_p50,
   percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM f.completed_at-f.started_at))
     FILTER (WHERE f.completed_at>=f.started_at) AS run_p95
 FROM finished f GROUP BY f.agent_id
), latest_failure AS (
 SELECT DISTINCT ON (f.agent_id) f.agent_id,f.id,f.completed_at,f.failure_reason
 FROM finished f WHERE f.status='failed'
 ORDER BY f.agent_id,f.completed_at DESC,f.id DESC
), usage AS (
 -- A finished execution can report multiple models. Do not multiply the
 -- outcome or duration samples by joining them to individual reports.
 SELECT f.agent_id,
   count(DISTINCT u.task_id) AS reported_tasks,
   count(*) FILTER (WHERE u.task_id IS NULL) AS missing_tasks,
   count(DISTINCT u.task_id) FILTER (WHERE u.cost_usd_ticks IS NULL) AS unpriced_tasks,
   sum(u.cost_usd_ticks)::text AS reported_cost_ticks,
   sum(u.input_tokens) AS input_tokens, sum(u.output_tokens) AS output_tokens,
   sum(u.cache_read_tokens) AS cache_read_tokens, sum(u.cache_write_tokens) AS cache_write_tokens
 FROM finished f LEFT JOIN task_usage u ON u.task_id=f.id GROUP BY f.agent_id
)
SELECT p.id,p.created_at,p.workspace_id,p.workspace_name,p.workspace_slug,p.archived,
 CASE WHEN p.can_view THEN p.name ELSE '' END::text AS agent_name,
 CASE WHEN p.can_view THEN coalesce(p.model,'') ELSE '' END::text AS model,
 r.id AS runtime_id,r.custom_name AS runtime_label,r.provider,i.id AS installation_id,
 coalesce(o.completed,0)::bigint AS completed,coalesce(o.failed,0)::bigint AS failed,
 coalesce(o.cancelled,0)::bigint AS cancelled,coalesce(o.run_samples,0)::bigint AS run_samples,
 coalesce(o.run_p50,-1)::double precision AS run_p50,coalesce(o.run_p95,-1)::double precision AS run_p95,
 l.id AS failure_id,l.completed_at AS failed_at,l.failure_reason,
 coalesce(u.reported_tasks,0)::bigint AS reported_tasks,coalesce(u.missing_tasks,0)::bigint AS missing_tasks,
 coalesce(u.unpriced_tasks,0)::bigint AS unpriced_tasks,coalesce(u.reported_cost_ticks,'')::text AS reported_cost_ticks,
 coalesce(u.input_tokens,0)::bigint AS input_tokens,coalesce(u.output_tokens,0)::bigint AS output_tokens,
 coalesce(u.cache_read_tokens,0)::bigint AS cache_read_tokens,coalesce(u.cache_write_tokens,0)::bigint AS cache_write_tokens
FROM page p LEFT JOIN outcomes o ON o.agent_id=p.id
LEFT JOIN latest_failure l ON l.agent_id=p.id
LEFT JOIN usage u ON u.agent_id=p.id
LEFT JOIN agent_runtime r ON p.can_view AND NOT p.archived AND r.id=p.runtime_id AND r.workspace_id=p.workspace_id
 AND (r.owner_id=sqlc.arg('actor_id')::uuid OR r.visibility='public')
LEFT JOIN installation_daemon_binding b ON b.workspace_id=r.workspace_id AND b.daemon_id=r.daemon_id
 AND b.principal_user_id=r.owner_id AND b.state='active'
LEFT JOIN managed_installation i ON i.id=b.installation_id AND i.lifecycle='active'
 AND i.organization_id=sqlc.arg('organization_id')::uuid AND i.deployment_id=sqlc.narg('deployment_id')::uuid
ORDER BY p.created_at DESC,p.id DESC;
