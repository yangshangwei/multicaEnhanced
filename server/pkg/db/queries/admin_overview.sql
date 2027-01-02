-- name: GetAdminOverviewExecutions :one
-- Finished-window metrics never use created_at. Missing/negative clocks are
-- excluded from percentile samples; observations are lower bounds, not exact.
-- Let each consumer project only its needed columns and plan its joins directly.
WITH finished AS NOT MATERIALIZED (
 SELECT t.id,t.agent_id,a.workspace_id,t.accountable_user_id,t.status,t.queued_at,t.queued_at_source,t.dispatched_at,t.started_at,t.completed_at
 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE ow.organization_id=sqlc.arg('organization_id')::uuid
 AND t.completed_at>=sqlc.arg('time_from')::timestamptz AND t.completed_at<sqlc.arg('time_to')::timestamptz
 AND t.completed_at<=sqlc.arg('as_of')::timestamptz
 AND (sqlc.narg('workspace_id')::uuid IS NULL OR a.workspace_id=sqlc.narg('workspace_id'))
), outcome AS (
 SELECT count(*) FILTER(WHERE status='completed')::bigint AS completed,
 count(*) FILTER(WHERE status='failed')::bigint AS failed,
 count(*) FILTER(WHERE status='cancelled')::bigint AS cancelled,
 count(DISTINCT agent_id) FILTER(WHERE status='failed')::bigint AS affected_agents,
 count(DISTINCT workspace_id) FILTER(WHERE status='failed')::bigint AS affected_workspaces,
 count(DISTINCT accountable_user_id) FILTER(WHERE status='failed')::bigint AS affected_users,
 count(*) FILTER(WHERE status='failed' AND accountable_user_id IS NULL)::bigint AS failed_without_user,
 count(*) FILTER(WHERE status NOT IN ('completed','failed','cancelled'))::bigint AS unknown_status,
 count(*) FILTER(WHERE queued_at_source='transition' AND dispatched_at>=queued_at)::bigint AS queue_samples,
 count(*) FILTER(WHERE queued_at_source='observation' AND dispatched_at>=queued_at)::bigint AS queue_lower_bound_samples,
 count(*) FILTER(WHERE started_at IS NOT NULL AND completed_at>=started_at)::bigint AS run_samples,
 coalesce(percentile_cont(0.5) WITHIN GROUP(ORDER BY extract(epoch FROM dispatched_at-queued_at)) FILTER(WHERE queued_at_source='transition' AND dispatched_at>=queued_at),-1)::double precision AS queue_p50,
 coalesce(percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch FROM dispatched_at-queued_at)) FILTER(WHERE queued_at_source='transition' AND dispatched_at>=queued_at),-1)::double precision AS queue_p95,
 coalesce(percentile_cont(0.5) WITHIN GROUP(ORDER BY extract(epoch FROM completed_at-started_at)) FILTER(WHERE started_at IS NOT NULL AND completed_at>=started_at),-1)::double precision AS run_p50,
 coalesce(percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch FROM completed_at-started_at)) FILTER(WHERE started_at IS NOT NULL AND completed_at>=started_at),-1)::double precision AS run_p95,
 count(*)::bigint AS finished_count FROM finished
), usage AS (
 -- Count tasks independently from reports: a task may report several models,
 -- and any unpriced report makes that task's cost unknown.
 SELECT count(DISTINCT u.task_id)::bigint AS reported_tasks,
 count(*) FILTER(WHERE u.task_id IS NULL)::bigint AS missing_tasks,
 count(DISTINCT u.task_id) FILTER(WHERE u.cost_usd_ticks IS NULL)::bigint AS unpriced_tasks,
 coalesce(sum(u.cost_usd_ticks)::text,'')::text AS reported_cost_ticks,
 coalesce(sum(u.input_tokens),0)::bigint AS input_tokens,coalesce(sum(u.output_tokens),0)::bigint AS output_tokens,
 coalesce(sum(u.cache_read_tokens),0)::bigint AS cache_read_tokens,coalesce(sum(u.cache_write_tokens),0)::bigint AS cache_write_tokens
 FROM finished f LEFT JOIN task_usage u ON u.task_id=f.id
), current_states AS (
 SELECT count(*) FILTER(WHERE t.status NOT IN ('completed','failed','cancelled'))::bigint AS unfinished,
 count(*) FILTER(WHERE t.status='queued' AND t.queued_at_source='transition' AND t.queued_at<=sqlc.arg('as_of')::timestamptz-sqlc.arg('queue_minutes')::int*interval '1 minute')::bigint AS long_queue,
 count(*) FILTER(WHERE t.status='running' AND t.started_at<=sqlc.arg('as_of')::timestamptz-sqlc.arg('run_minutes')::int*interval '1 minute')::bigint AS long_run,
 count(*) FILTER(WHERE t.status='queued' AND (t.queued_at_source IS DISTINCT FROM 'transition' OR t.queued_at IS NULL OR t.queued_at>sqlc.arg('as_of')::timestamptz))::bigint AS uncertain_queue,
 coalesce(max(extract(epoch FROM sqlc.arg('as_of')::timestamptz-t.queued_at)) FILTER(WHERE t.status='queued' AND t.queued_at_source='transition' AND t.queued_at<=sqlc.arg('as_of')::timestamptz),-1)::double precision AS longest_wait,
 count(*) FILTER(WHERE t.status='queued')::bigint AS queued,count(*) FILTER(WHERE t.status='dispatched')::bigint AS dispatched,
 count(*) FILTER(WHERE t.status='running')::bigint AS running,count(*) FILTER(WHERE t.status='waiting_local_directory')::bigint AS waiting_local_directory,
 count(*) FILTER(WHERE t.status='deferred')::bigint AS deferred
 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE t.status NOT IN ('completed','failed','cancelled')
 AND ow.organization_id=sqlc.arg('organization_id')::uuid AND t.created_at<=sqlc.arg('as_of')::timestamptz
 AND (sqlc.narg('workspace_id')::uuid IS NULL OR a.workspace_id=sqlc.narg('workspace_id'))
)
SELECT outcome.*,usage.*,current_states.* FROM outcome CROSS JOIN usage CROSS JOIN current_states;

-- name: GetAdminOverviewCounts :one
SELECT
 (SELECT count(*) FROM managed_installation WHERE organization_id=sqlc.arg('organization_id')::uuid AND deployment_id=sqlc.arg('deployment_id')::uuid)::bigint AS installations,
 (SELECT count(*) FROM managed_installation WHERE organization_id=sqlc.arg('organization_id')::uuid AND deployment_id=sqlc.arg('deployment_id')::uuid AND lifecycle='retired')::bigint AS retired,
 (SELECT count(*) FROM managed_installation WHERE organization_id=sqlc.arg('organization_id')::uuid AND deployment_id=sqlc.arg('deployment_id')::uuid AND lifecycle='active' AND client_seen_at>sqlc.arg('as_of')::timestamptz-interval '180 seconds' AND client_seen_at<=sqlc.arg('as_of')::timestamptz+interval '1 minute')::bigint AS client_active,
 (SELECT count(*) FROM agent_runtime r JOIN organization_workspace ow ON ow.workspace_id=r.workspace_id WHERE ow.organization_id=sqlc.arg('organization_id')::uuid
  AND sqlc.arg('deployment_id')::uuid IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM installation_daemon_binding b JOIN managed_installation i ON i.id=b.installation_id WHERE b.workspace_id=r.workspace_id AND b.daemon_id=r.daemon_id AND b.principal_user_id=r.owner_id AND b.state='active' AND i.lifecycle='active' AND i.organization_id=ow.organization_id AND i.deployment_id=sqlc.arg('deployment_id')::uuid))::bigint AS unassociated,
 (SELECT count(*) FROM admin_alert WHERE organization_id=sqlc.arg('organization_id')::uuid AND status IN ('open','acknowledged') AND severity='critical')::bigint AS alerts_critical,
 (SELECT count(*) FROM admin_alert WHERE organization_id=sqlc.arg('organization_id')::uuid AND status='open')::bigint AS alerts_open,
 (SELECT count(*) FROM admin_alert WHERE organization_id=sqlc.arg('organization_id')::uuid AND status='acknowledged')::bigint AS alerts_acknowledged,
 (SELECT count(*) FROM admin_alert WHERE organization_id=sqlc.arg('organization_id')::uuid AND status='resolved' AND first_seen_at>=sqlc.arg('time_from')::timestamptz AND first_seen_at<sqlc.arg('time_to')::timestamptz AND first_seen_at<=sqlc.arg('as_of')::timestamptz)::bigint AS alerts_resolved,
 (SELECT count(*) FROM admin_alert WHERE organization_id=sqlc.arg('organization_id')::uuid AND status='closed' AND first_seen_at>=sqlc.arg('time_from')::timestamptz AND first_seen_at<sqlc.arg('time_to')::timestamptz AND first_seen_at<=sqlc.arg('as_of')::timestamptz)::bigint AS alerts_closed;

-- name: ListAdminOverviewInstallations :many
SELECT id,lifecycle,admission,client_seen_at FROM managed_installation
WHERE organization_id=$1 AND deployment_id=$2 AND lifecycle='active' ORDER BY id LIMIT 10001;

-- name: ListAdminOverviewEvidence :many
SELECT b.installation_id,b.id AS binding_id,b.workspace_id,b.principal_user_id,b.capability_version,b.last_seen_at AS binding_seen_at,
 r.id AS runtime_id,coalesce(r.status,'')::text AS runtime_status,coalesce(r.provider,'')::text AS provider,r.last_seen_at,
 CASE WHEN r.metadata->'offline_reason'->>'code'='not_executable' THEN 'not_executable' ELSE '' END::text AS offline_code,
 coalesce(u.email,'')::text AS principal_email,
 coalesce((i.lifecycle='active' AND u.id IS NOT NULL AND u.disabled_at IS NULL AND c.session_version=b.auth_version AND NOT c.must_change_password
 AND EXISTS(SELECT 1 FROM member m WHERE m.workspace_id=b.workspace_id AND m.user_id=b.principal_user_id)
 AND EXISTS(SELECT 1 FROM daemon_token dt WHERE dt.installation_binding_id=b.id AND dt.installation_binding_epoch=b.binding_epoch AND dt.user_id=b.principal_user_id AND dt.auth_version=b.auth_version AND dt.workspace_id=b.workspace_id AND dt.daemon_id=b.daemon_id AND dt.expires_at>sqlc.arg('as_of')::timestamptz)),false)::boolean AS authorized
FROM managed_installation i JOIN installation_daemon_binding b ON b.installation_id=i.id AND b.state='active'
JOIN organization_workspace ow ON ow.workspace_id=b.workspace_id AND ow.organization_id=i.organization_id
LEFT JOIN agent_runtime r ON r.workspace_id=b.workspace_id AND r.daemon_id=b.daemon_id AND r.owner_id=b.principal_user_id
LEFT JOIN "user" u ON u.id=b.principal_user_id LEFT JOIN user_password_credential c ON c.user_id=b.principal_user_id
WHERE i.organization_id=sqlc.arg('organization_id')::uuid AND i.deployment_id=sqlc.arg('deployment_id')::uuid AND i.lifecycle='active' ORDER BY i.id,b.id,r.id LIMIT 10001;

-- name: GetAdminExecutionActivity :one
-- These are subjects of newly created attempts, not login or billing identities.
SELECT count(DISTINCT t.accountable_user_id)::bigint AS users,
 count(*) FILTER(WHERE t.accountable_user_id IS NULL)::bigint AS unattributed,
 count(DISTINCT a.workspace_id)::bigint AS workspaces,count(DISTINCT t.agent_id)::bigint AS agents
FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
WHERE ow.organization_id=sqlc.arg('organization_id')::uuid
AND t.created_at>=sqlc.arg('day_start')::timestamptz AND t.created_at<sqlc.arg('as_of')::timestamptz;

-- name: ListAdminOutcomeTrend :many
-- Elapsed-time buckets share the exact half-open drilldown boundary, even across DST.
SELECT floor(extract(epoch FROM t.completed_at-sqlc.arg('time_from')::timestamptz)/sqlc.arg('seconds')::int)::int AS bucket,
 count(*) FILTER(WHERE t.status='completed')::bigint AS completed,
 count(*) FILTER(WHERE t.status='failed')::bigint AS failed
FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
WHERE ow.organization_id=sqlc.arg('organization_id')::uuid AND t.status IN ('completed','failed')
AND t.completed_at>=sqlc.arg('time_from')::timestamptz AND t.completed_at<sqlc.arg('time_to')::timestamptz
AND t.completed_at<=sqlc.arg('as_of')::timestamptz
GROUP BY 1 ORDER BY 1;

-- name: GetAdminFailureComparison :one
-- Compare local calendar days through the same wall time, independently of
-- the selected historical window. Only finished, non-cancelled outcomes count.
SELECT count(*) FILTER(WHERE t.status='failed' AND t.completed_at>=sqlc.arg('today_start')::timestamptz)::bigint AS today_failed,
 count(*) FILTER(WHERE t.status='completed' AND t.completed_at>=sqlc.arg('today_start')::timestamptz)::bigint AS today_completed,
 count(*) FILTER(WHERE t.status='failed' AND t.completed_at<sqlc.arg('yesterday_end')::timestamptz)::bigint AS yesterday_failed,
 count(*) FILTER(WHERE t.status='completed' AND t.completed_at<sqlc.arg('yesterday_end')::timestamptz)::bigint AS yesterday_completed
FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
WHERE ow.organization_id=sqlc.arg('organization_id')::uuid AND t.status IN ('completed','failed')
AND t.completed_at>=sqlc.arg('yesterday_start')::timestamptz AND t.completed_at<sqlc.arg('as_of')::timestamptz
AND (t.completed_at<sqlc.arg('yesterday_end') OR t.completed_at>=sqlc.arg('today_start'));

-- name: ListAdminFailureRanks :many
-- Aggregate each dimension before resolving subject names. A task reporting
-- multiple models has no unique model to use for this breakdown.
WITH failed AS MATERIALIZED (
 SELECT t.id, t.agent_id, a.workspace_id, t.execution_installation_id,
  CASE WHEN t.failure_reason=ANY(sqlc.arg('known_reasons')::text[]) THEN t.failure_reason ELSE 'unknown' END AS code
 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE ow.organization_id=sqlc.arg('organization_id')::uuid AND t.status='failed'
 AND t.completed_at>=sqlc.arg('time_from')::timestamptz AND t.completed_at<sqlc.arg('time_to')::timestamptz
 AND t.completed_at<=sqlc.arg('as_of')::timestamptz
), reported AS (
 SELECT u.task_id, min(u.model) AS model
 FROM failed f JOIN task_usage u ON u.task_id=f.id
 GROUP BY u.task_id HAVING min(u.model)=max(u.model)
), models AS MATERIALIZED (
 -- Check the identifier format once per distinct model before ranking.
 SELECT model, count(*) AS failures FROM reported GROUP BY model
), counts AS (
 SELECT 'workspace_id'::text AS kind, workspace_id::text AS value, count(*) AS failures FROM failed GROUP BY workspace_id
 UNION ALL SELECT 'agent_id', agent_id::text, count(*) FROM failed GROUP BY agent_id
 UNION ALL SELECT 'failure_code', code, count(*) FROM failed GROUP BY code
 UNION ALL SELECT 'installation_id', i.id::text, count(*) FROM failed f
  JOIN managed_installation i ON i.id=f.execution_installation_id AND i.organization_id=sqlc.arg('organization_id')::uuid
  AND i.deployment_id=sqlc.narg('deployment_id')::uuid GROUP BY i.id
 UNION ALL SELECT 'model', model, failures FROM models WHERE model COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9_./@:+~-]{0,127}$'
), ranked AS (
 SELECT kind, value, failures, row_number() OVER(PARTITION BY kind ORDER BY failures DESC, value) AS position FROM counts
)
SELECT r.kind::text AS kind, r.value::text AS filter_value, r.failures::bigint AS failures,
 CASE WHEN r.kind='workspace_id' THEN coalesce(w.name,'')
      WHEN r.kind='installation_id' THEN coalesce(i.display_name,'')
      WHEN r.kind='agent_id' AND m.user_id IS NOT NULL AND a.kind='user' AND
       (a.owner_id=m.user_id OR m.role IN ('owner','admin')
        OR (a.permission_mode='public_to' AND EXISTS (
         SELECT 1 FROM agent_invocation_target target WHERE target.agent_id=a.id
         AND (target.target_type='workspace' OR (target.target_type='member' AND target.target_id=m.user_id)))))
      THEN a.name ELSE '' END::text AS label
FROM ranked r
LEFT JOIN workspace w ON w.id=CASE WHEN r.kind='workspace_id' THEN r.value::uuid END
LEFT JOIN managed_installation i ON i.id=CASE WHEN r.kind='installation_id' THEN r.value::uuid END
LEFT JOIN agent a ON a.id=CASE WHEN r.kind='agent_id' THEN r.value::uuid END
LEFT JOIN member m ON m.workspace_id=a.workspace_id AND m.user_id=sqlc.arg('actor_id')::uuid
WHERE r.position<=5 ORDER BY r.kind, r.position;
