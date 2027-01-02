-- name: LockAdminAlertFingerprint :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg('fingerprint_lock')::text,728401));

-- name: GetLatestAdminAlert :one
SELECT * FROM admin_alert WHERE organization_id=$1 AND fingerprint=$2
ORDER BY first_seen_at DESC,id DESC LIMIT 1 FOR UPDATE;

-- name: CreateAdminAlert :one
INSERT INTO admin_alert (organization_id,rule,subject_kind,subject_id,fingerprint,severity,
 first_seen_at,last_seen_at,last_observed_at,failure_task_ids,streak_failed_at,trigger_evidence)
VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$7,$8,$9,$10) RETURNING *;

-- name: ObserveAdminAlertCondition :one
UPDATE admin_alert SET last_seen_at=GREATEST(last_seen_at,sqlc.arg('observed_at')::timestamptz),
 last_observed_at=GREATEST(last_observed_at,sqlc.arg('observed_at')::timestamptz),updated_at=now()
WHERE id=sqlc.arg('id')::uuid AND condition_active RETURNING *;

-- name: PromoteAdminFailureRate :one
-- Preserve the opening and its receipt. Show the first critical sample on
-- the same episode, without rearming notification or acknowledgement.
UPDATE admin_alert SET severity='critical',
 trigger_evidence=trigger_evidence || jsonb_build_object('critical_window',sqlc.arg(critical_window)::jsonb),
 last_seen_at=sqlc.arg(observed_at)::timestamptz,last_observed_at=sqlc.arg(observed_at)::timestamptz,
 version=version+1,updated_at=now()
WHERE id=sqlc.arg(id)::uuid AND condition_active AND rule='failure_rate' AND severity='warning'
RETURNING *;

-- name: ObserveAdminAlertRecovery :one
UPDATE admin_alert SET condition_active=false,
 status=CASE WHEN status IN ('open','acknowledged') THEN 'resolved' ELSE status END,
 resolved_at=CASE WHEN condition_active THEN sqlc.arg('observed_at')::timestamptz ELSE resolved_at END,
 resolution_code=CASE WHEN condition_active THEN sqlc.arg('resolution_code')::text ELSE resolution_code END,
 related_task_id=COALESCE(sqlc.narg('success_task_id')::uuid,related_task_id),
 streak_succeeded_at=COALESCE(sqlc.narg('streak_succeeded_at')::timestamptz,streak_succeeded_at),
 version=version+CASE WHEN condition_active THEN 1 ELSE 0 END,
 last_observed_at=sqlc.arg('observed_at')::timestamptz,updated_at=now()
WHERE id=sqlc.arg('id')::uuid AND rule<>'execution_failed'
 AND last_observed_at<=sqlc.arg('observed_at')::timestamptz RETURNING *;

-- name: GetAdminAlert :one
SELECT * FROM admin_alert WHERE id=$1 AND organization_id=$2;

-- name: GetAdminAlertForUpdate :one
SELECT * FROM admin_alert WHERE id=$1 AND organization_id=$2 FOR UPDATE;

-- name: UpdateAdminAlertAction :one
UPDATE admin_alert SET status=sqlc.arg('status')::text,assignee_id=sqlc.narg('assignee_id')::uuid,
 acknowledged_at=sqlc.narg('acknowledged_at')::timestamptz,
 resolved_at=sqlc.narg('resolved_at')::timestamptz,closed_at=sqlc.narg('closed_at')::timestamptz,
 resolution_code=sqlc.narg('resolution_code')::text,related_task_id=sqlc.narg('related_task_id')::uuid,
 operation_id=sqlc.arg('operation_id')::uuid,version=version+1,updated_at=now()
WHERE id=sqlc.arg('id')::uuid AND organization_id=sqlc.arg('organization_id')::uuid
 AND version=sqlc.arg('expected_version')::bigint AND version<9223372036854775807 RETURNING *;

-- name: FinishAdminAlertOperation :one
UPDATE admin_operation SET state=sqlc.arg('state')::text,result_code=sqlc.arg('result_code')::text,
 confirmation='not_required',reconciliation_state='complete',
 applied_at=sqlc.narg('applied_at')::timestamptz,version=version+1,updated_at=now()
WHERE id=sqlc.arg('id')::uuid AND target_kind='alert'
 AND kind IN ('alert.acknowledge','alert.assign','alert.close') RETURNING *;

-- name: IsCompletedAdminAlertRetry :one
WITH RECURSIVE lineage AS (
 SELECT t.id,t.retry_of_task_id,t.rerun_of_task_id,ARRAY[t.id] AS visited,0 AS depth
 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE t.id=sqlc.arg('related_task_id')::uuid AND t.status='completed'
  AND ow.organization_id=sqlc.arg('organization_id')::uuid
 UNION ALL
 SELECT parent.id,parent.retry_of_task_id,parent.rerun_of_task_id,lineage.visited||parent.id,lineage.depth+1
 FROM lineage JOIN agent_task_queue parent ON parent.id IN (lineage.retry_of_task_id,lineage.rerun_of_task_id)
 JOIN agent a ON a.id=parent.agent_id JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE lineage.depth<64 AND NOT parent.id=ANY(lineage.visited)
  AND ow.organization_id=sqlc.arg('organization_id')::uuid
)
SELECT EXISTS(SELECT 1 FROM lineage WHERE id=sqlc.arg('original_task_id')::uuid AND depth>0);

-- name: ListAdminAlerts :many
-- Lists and detail share the same scoped projection of current names. Historical
-- alerts remain visible even when a subject has left this scope.
WITH page AS (
 SELECT id FROM admin_alert WHERE organization_id=sqlc.arg('organization_id')::uuid
 AND (id=sqlc.narg('alert_id')::uuid OR (sqlc.narg('alert_id')::uuid IS NULL
 AND first_seen_at<=sqlc.arg('as_of')::timestamptz
 AND (sqlc.narg('time_from')::timestamptz IS NULL OR first_seen_at>=sqlc.narg('time_from'))
 AND first_seen_at<sqlc.arg('time_to')::timestamptz
 AND (sqlc.arg('status')::text='all' OR status=sqlc.arg('status')
  OR (sqlc.arg('status')='active' AND status IN ('open','acknowledged')))
 AND (sqlc.arg('rule')::text='' OR rule=sqlc.arg('rule'))
 AND (sqlc.arg('severity')::text='' OR severity=sqlc.arg('severity'))
 AND (sqlc.arg('subject_kind')::text='' OR subject_kind=sqlc.arg('subject_kind'))
 AND (sqlc.narg('subject_id')::uuid IS NULL OR subject_id=sqlc.narg('subject_id'))
 AND (sqlc.narg('assignee_id')::uuid IS NULL OR assignee_id=sqlc.narg('assignee_id'))
 AND (sqlc.arg('search')::text='' OR id::text ILIKE '%'||sqlc.arg('search')||'%'
  OR subject_id::text ILIKE '%'||sqlc.arg('search')||'%')
 AND (sqlc.narg('after_time')::timestamptz IS NULL OR (first_seen_at,id)<(sqlc.narg('after_time'),sqlc.narg('after_id')::uuid))
 ))
 ORDER BY first_seen_at DESC,id DESC LIMIT sqlc.arg('page_limit')::int
)
SELECT sqlc.embed(alert), assignee.name AS assignee_name, w.name AS subject_workspace_name,
 (alert.subject_kind='agent' AND w.id IS NOT NULL AND a.kind='user')::boolean AS agent_detail_available,
 coalesce(device.display_name, w.issue_prefix || '-' || i.number::text,
   -- Match ListAdminTasks: platform access alone does not grant private agent names.
   CASE WHEN alert.subject_kind='agent' AND m.user_id IS NOT NULL AND a.kind='user' AND
       (a.owner_id=m.user_id OR m.role IN ('owner','admin')
        OR (a.permission_mode='public_to' AND EXISTS (
          SELECT 1 FROM agent_invocation_target target WHERE target.agent_id=a.id
          AND (target.target_type='workspace' OR (target.target_type='member' AND target.target_id=m.user_id)))))
     THEN a.name END, '')::text AS subject_name
FROM page JOIN admin_alert alert ON alert.id=page.id AND alert.organization_id=sqlc.arg('organization_id')::uuid
LEFT JOIN "user" assignee ON assignee.id=alert.assignee_id
LEFT JOIN managed_installation device ON alert.subject_kind='installation' AND device.id=alert.subject_id
 AND device.organization_id=alert.organization_id AND device.deployment_id=sqlc.narg('deployment_id')::uuid
LEFT JOIN agent_task_queue task ON alert.subject_kind='task' AND task.id=alert.subject_id
LEFT JOIN agent a ON a.id=CASE WHEN alert.subject_kind='agent' THEN alert.subject_id ELSE task.agent_id END
LEFT JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id AND ow.organization_id=alert.organization_id
LEFT JOIN workspace w ON w.id=ow.workspace_id
LEFT JOIN member m ON m.workspace_id=w.id AND m.user_id=sqlc.arg('actor_id')::uuid AND alert.subject_kind='agent'
LEFT JOIN issue i ON i.id=task.issue_id AND i.workspace_id=w.id
ORDER BY alert.first_seen_at DESC,alert.id DESC;

-- name: EnsureAdminAlertDetector :exec
INSERT INTO admin_alert_detector_state (organization_id,rule) VALUES ($1,$2)
ON CONFLICT (organization_id,rule) DO NOTHING;

-- name: LeaseAdminAlertDetector :one
UPDATE admin_alert_detector_state SET lease_owner=sqlc.arg('lease_owner')::uuid,
 lease_until=sqlc.arg('lease_until')::timestamptz,last_started_at=sqlc.arg('observed_at')::timestamptz,
 cycle_started_at=CASE WHEN cursor_time IS NULL OR cycle_started_at IS NULL THEN sqlc.arg('observed_at')::timestamptz ELSE cycle_started_at END,
 version=version+1,updated_at=now()
WHERE organization_id=sqlc.arg('organization_id')::uuid AND rule=sqlc.arg('rule')::text
 AND (lease_until IS NULL OR lease_until<sqlc.arg('observed_at')::timestamptz)
RETURNING *;

-- name: LockAdminAlertDetectorLease :one
SELECT * FROM admin_alert_detector_state
WHERE organization_id=$1 AND rule=$2 AND lease_owner=$3 AND version=$4 FOR UPDATE;

-- name: CompleteAdminAlertDetectorBatch :execrows
UPDATE admin_alert_detector_state SET cursor_time=sqlc.narg('cursor_time')::timestamptz,
 cursor_id=sqlc.narg('cursor_id')::uuid,source_state=sqlc.arg('source_state')::text,
 last_error_code=sqlc.narg('last_error_code')::text,
 last_successful_at=sqlc.arg('observed_at')::timestamptz,
 scan_complete=sqlc.arg('scan_complete')::boolean,cycle_unknown_count=sqlc.arg('cycle_unknown_count')::bigint,
 lease_owner=NULL,lease_until=NULL,version=version+1,updated_at=now()
WHERE organization_id=sqlc.arg('organization_id')::uuid AND rule=sqlc.arg('rule')::text
 AND lease_owner=sqlc.arg('lease_owner')::uuid AND version=sqlc.arg('expected_version')::bigint;

-- name: FailAdminAlertDetectorBatch :exec
UPDATE admin_alert_detector_state SET source_state='unavailable',last_error_code=sqlc.arg('error_code')::text,
 scan_complete=false,lease_owner=NULL,lease_until=NULL,version=version+1,updated_at=now()
WHERE organization_id=sqlc.arg('organization_id')::uuid AND rule=sqlc.arg('rule')::text
 AND lease_owner=sqlc.arg('lease_owner')::uuid AND version=sqlc.arg('expected_version')::bigint;

-- name: ListAdminAlertDetectorHealth :many
SELECT * FROM admin_alert_detector_state WHERE organization_id=$1 ORDER BY rule;

-- name: ListAdminAlertFailureCandidates :many
SELECT t.id AS subject_id,t.completed_at AS cursor_time FROM agent_task_queue t
JOIN agent a ON a.id=t.agent_id JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
WHERE ow.organization_id=sqlc.arg('organization_id')::uuid AND t.status='failed'
 AND t.completed_at>=sqlc.arg('window_from')::timestamptz AND t.completed_at<=sqlc.arg('observed_at')::timestamptz
 AND (sqlc.narg('cursor_time')::timestamptz IS NULL OR (t.completed_at,t.id)>(sqlc.narg('cursor_time'),sqlc.narg('cursor_id')::uuid))
ORDER BY t.completed_at,t.id LIMIT sqlc.arg('batch_limit')::int;

-- name: ListAdminAlertQueueCandidates :many
WITH candidates AS (
 SELECT t.id AS subject_id,COALESCE(t.queued_at,t.created_at) AS cursor_time,t.status,t.queued_at,t.queued_at_source,true AS subject_exists
 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE ow.organization_id=sqlc.arg('organization_id')::uuid AND t.status='queued'
 UNION ALL
 SELECT alert.subject_id,COALESCE(t.queued_at,t.created_at,alert.first_seen_at) AS cursor_time,
  COALESCE(t.status,'') AS status,t.queued_at,t.queued_at_source,
  EXISTS(SELECT 1 FROM agent_task_queue existing WHERE existing.id=alert.subject_id) AS subject_exists
 FROM admin_alert alert LEFT JOIN agent_task_queue t ON t.id=alert.subject_id
  AND EXISTS(SELECT 1 FROM agent a JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
   WHERE a.id=t.agent_id AND ow.organization_id=alert.organization_id)
 WHERE alert.organization_id=sqlc.arg('organization_id')::uuid AND alert.rule='queue_timeout'
  AND alert.condition_active AND t.status IS DISTINCT FROM 'queued'
)
SELECT * FROM candidates WHERE cursor_time<=sqlc.arg('observed_at')::timestamptz
 AND (sqlc.narg('cursor_time')::timestamptz IS NULL OR (cursor_time,subject_id)>(sqlc.narg('cursor_time'),sqlc.narg('cursor_id')::uuid))
ORDER BY cursor_time,subject_id LIMIT sqlc.arg('batch_limit')::int;

-- name: ListAdminAlertInstallationCandidates :many
SELECT i.id AS subject_id,i.created_at AS cursor_time,i.lifecycle,i.admission,
 (SELECT count(*) FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
  JOIN organization_workspace own_scope ON own_scope.workspace_id=a.workspace_id AND own_scope.organization_id=i.organization_id
  WHERE t.execution_installation_id=i.id
  AND t.status IN ('dispatched','running','waiting_local_directory'))::bigint AS inflight_count
FROM managed_installation i WHERE i.organization_id=sqlc.arg('organization_id')::uuid
 AND i.deployment_id=sqlc.arg('deployment_id')::uuid AND i.created_at<=sqlc.arg('observed_at')::timestamptz
 AND (sqlc.narg('cursor_time')::timestamptz IS NULL OR (i.created_at,i.id)>(sqlc.narg('cursor_time'),sqlc.narg('cursor_id')::uuid))
ORDER BY i.created_at,i.id LIMIT sqlc.arg('batch_limit')::int;

-- name: ListAdminAlertInstallationEvidence :many
SELECT b.installation_id,b.id AS binding_id,b.authenticated_at,b.last_seen_at AS binding_seen_at,
 r.id AS runtime_id,r.last_seen_at AS runtime_seen_at,
 (SELECT count(*) FROM agent_task_queue task JOIN agent owner ON owner.id=task.agent_id AND owner.workspace_id=b.workspace_id
  WHERE task.runtime_id=r.id
  AND task.execution_installation_id=b.installation_id AND task.execution_binding_id=b.id
  AND task.execution_binding_epoch=b.binding_epoch AND task.status IN ('dispatched','running','waiting_local_directory'))::bigint AS inflight_count,
 b.principal_user_id,COALESCE(u.email,'')::text AS principal_email,
 COALESCE(u.id IS NOT NULL AND u.disabled_at IS NULL AND c.session_version=b.auth_version
  AND NOT c.must_change_password AND EXISTS(SELECT 1 FROM member m WHERE m.workspace_id=b.workspace_id AND m.user_id=b.principal_user_id)
  AND EXISTS(SELECT 1 FROM daemon_token dt WHERE dt.installation_binding_id=b.id AND dt.installation_binding_epoch=b.binding_epoch
   AND dt.user_id=b.principal_user_id AND dt.auth_version=b.auth_version
   AND dt.workspace_id=b.workspace_id AND dt.daemon_id=b.daemon_id AND dt.expires_at>sqlc.arg('observed_at')::timestamptz),false)::boolean AS authorized
FROM installation_daemon_binding b JOIN managed_installation i ON i.id=b.installation_id
JOIN organization_workspace ow ON ow.workspace_id=b.workspace_id AND ow.organization_id=i.organization_id
LEFT JOIN agent_runtime r ON r.workspace_id=b.workspace_id AND r.daemon_id=b.daemon_id AND r.owner_id=b.principal_user_id
LEFT JOIN "user" u ON u.id=b.principal_user_id LEFT JOIN user_password_credential c ON c.user_id=b.principal_user_id
WHERE i.organization_id=sqlc.arg('organization_id')::uuid AND i.deployment_id=sqlc.arg('deployment_id')::uuid
 AND b.state='active' AND b.installation_id=ANY(sqlc.arg('installation_ids')::uuid[])
ORDER BY b.installation_id,b.id,r.id LIMIT 2001;

-- name: ListAdminAlertFailureHints :many
SELECT t.id AS subject_id,t.completed_at AS cursor_time FROM agent_task_queue t
JOIN agent a ON a.id=t.agent_id JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
WHERE ow.organization_id=sqlc.arg('organization_id')::uuid AND t.status='failed'
 AND t.id=ANY(sqlc.arg('task_ids')::uuid[])
 AND t.completed_at>=sqlc.arg('window_from')::timestamptz AND t.completed_at<=sqlc.arg('observed_at')::timestamptz
ORDER BY t.completed_at,t.id LIMIT 200;

-- name: ListAdminAlertRunCandidates :many
-- Use created_at for the cursor only. A missing or future started_at is
-- evidence of an unknown clock, not permission to infer a timeout or recovery.
WITH candidates AS (
 SELECT t.id AS subject_id,t.created_at AS cursor_time,t.status,t.started_at,true AS subject_exists
 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE ow.organization_id=sqlc.arg('organization_id')::uuid AND t.status='running'
 UNION ALL
 SELECT alert.subject_id,COALESCE(t.created_at,alert.first_seen_at) AS cursor_time,
  COALESCE(t.status,'') AS status,t.started_at,
  EXISTS(SELECT 1 FROM agent_task_queue existing WHERE existing.id=alert.subject_id) AS subject_exists
 FROM admin_alert alert LEFT JOIN agent_task_queue t ON t.id=alert.subject_id
  AND EXISTS(SELECT 1 FROM agent a JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
   WHERE a.id=t.agent_id AND ow.organization_id=alert.organization_id)
 WHERE alert.organization_id=sqlc.arg('organization_id')::uuid AND alert.rule='run_timeout'
  AND alert.condition_active AND t.status IS DISTINCT FROM 'running'
)
SELECT * FROM candidates WHERE cursor_time<=sqlc.arg('observed_at')::timestamptz
 AND (sqlc.narg('cursor_time')::timestamptz IS NULL OR (cursor_time,subject_id)>(sqlc.narg('cursor_time'),sqlc.narg('cursor_id')::uuid))
ORDER BY cursor_time,subject_id LIMIT sqlc.arg('batch_limit')::int;

-- name: ListAdminAlertConsecutiveCandidates :many
-- Only agents with enough failures or an outstanding episode need inspection.
-- Page by agent, never by execution: the three outcomes must share a snapshot.
WITH active AS (
 SELECT subject_id,streak_failed_at,failure_task_ids[1] AS trigger_id
 FROM admin_alert
 WHERE organization_id=sqlc.arg('organization_id')::uuid AND rule='consecutive_failures' AND condition_active
), candidates AS (
 SELECT t.agent_id AS subject_id
 FROM agent_task_queue t
 JOIN agent a ON a.id=t.agent_id
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id AND ow.organization_id=sqlc.arg('organization_id')::uuid
 WHERE t.status='failed' AND t.completed_at>=sqlc.arg('window_from')::timestamptz
   AND t.completed_at<sqlc.arg('observed_at')::timestamptz
   AND (sqlc.narg('cursor_id')::uuid IS NULL OR t.agent_id>sqlc.narg('cursor_id'))
 GROUP BY t.agent_id HAVING count(*)>=3
 UNION
 SELECT active.subject_id FROM active
 WHERE sqlc.narg('cursor_id')::uuid IS NULL OR active.subject_id>sqlc.narg('cursor_id')
 ORDER BY subject_id LIMIT sqlc.arg('batch_limit')::int
)
SELECT c.subject_id, (ow.workspace_id IS NOT NULL)::boolean AS in_scope,
       streak.failure_task_ids,streak.first_failed_at,streak.last_failed_at,
       success.id AS success_task_id,success.completed_at AS succeeded_at
FROM candidates c
LEFT JOIN active ON active.subject_id=c.subject_id
LEFT JOIN agent a ON a.id=c.subject_id
LEFT JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id AND ow.organization_id=sqlc.arg('organization_id')::uuid
LEFT JOIN LATERAL (
 SELECT array_agg(recent.id ORDER BY recent.completed_at DESC,recent.id DESC)::uuid[] AS failure_task_ids,
        min(recent.completed_at)::timestamptz AS first_failed_at,max(recent.completed_at)::timestamptz AS last_failed_at
 FROM (
   SELECT t.id,t.status,t.completed_at FROM agent_task_queue t
   WHERE t.agent_id=c.subject_id AND ow.workspace_id IS NOT NULL AND t.status IN ('completed','failed')
     AND t.completed_at>=sqlc.arg('window_from')::timestamptz AND t.completed_at<sqlc.arg('observed_at')::timestamptz
   ORDER BY t.completed_at DESC NULLS LAST,t.id DESC LIMIT 3
 ) recent HAVING count(*)=3 AND bool_and(recent.status='failed')
) streak ON true
-- A success can break a streak even if it has left the rolling window or
-- another three failures have already occurred since the previous scan.
LEFT JOIN LATERAL (
 SELECT t.id,t.completed_at FROM agent_task_queue t
 WHERE t.agent_id=c.subject_id AND ow.workspace_id IS NOT NULL AND t.status='completed'
   AND (t.completed_at,t.id)>(active.streak_failed_at,active.trigger_id)
   AND t.completed_at<sqlc.arg('observed_at')::timestamptz
 ORDER BY t.completed_at DESC NULLS LAST,t.id DESC LIMIT 1
) success ON true
ORDER BY c.subject_id;

-- name: GetAdminFailureRate :one
-- Two adjacent, non-overlapping windows. Classify before grouping: raw
-- diagnostics must never become a reason in a platform alert.
WITH outcomes AS (
 SELECT t.status, a.workspace_id, t.completed_at >= sqlc.arg(window_from)::timestamptz AS recent,
   CASE WHEN t.failure_reason=ANY(sqlc.arg(known_codes)::text[]) THEN t.failure_reason ELSE 'unknown' END AS code
 FROM agent_task_queue t
 JOIN agent a ON a.id=t.agent_id
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE ow.organization_id=sqlc.arg(organization_id)::uuid
   AND t.status IN ('completed','failed') AND t.completed_at>=sqlc.arg(previous_from)::timestamptz
   AND t.completed_at<sqlc.arg(window_to)::timestamptz
)
SELECT count(*) FILTER (WHERE recent)::bigint AS total,
 count(*) FILTER (WHERE recent AND status='failed')::bigint AS failed,
 count(*) FILTER (WHERE NOT recent)::bigint AS previous_total,
 count(*) FILTER (WHERE NOT recent AND status='failed')::bigint AS previous_failed,
 count(DISTINCT workspace_id) FILTER (WHERE recent AND status='failed')::bigint AS affected_workspaces,
 coalesce((SELECT code FROM outcomes WHERE recent AND status='failed'
           GROUP BY code ORDER BY count(*) DESC,code LIMIT 1),'unknown')::text AS top_failure_code
FROM outcomes;

-- name: ListAdminCapacityCandidates :many
-- Inspect the same assignment, reservation, admission and serialization
-- constraints as ClaimAgentTask, without acquiring execution locks. Report
-- shortage only if every waiting attempt has a proven blocker.
WITH candidates AS (
 SELECT a.id FROM agent a
 JOIN organization_workspace ow ON ow.workspace_id=a.workspace_id
 WHERE ow.organization_id=sqlc.arg(organization_id)::uuid
   AND (sqlc.narg(cursor_id)::uuid IS NULL OR a.id>sqlc.narg(cursor_id))
   AND (EXISTS (SELECT 1 FROM agent_task_queue q WHERE q.agent_id=a.id AND q.status='queued'
         AND q.queued_at<=sqlc.arg(cutoff)::timestamptz)
     OR EXISTS (SELECT 1 FROM admin_alert opened WHERE opened.organization_id=ow.organization_id
        AND opened.rule='capacity_shortage' AND opened.subject_id=a.id AND opened.condition_active))
 ORDER BY a.id LIMIT sqlc.arg(batch_limit)::int
), availability AS (
 SELECT a.id AS subject_id, q.id AS task_id,q.queued_at,
  CASE
   WHEN q.id IS NULL THEN 'empty'
   WHEN q.queued_at IS NULL OR q.queued_at>sqlc.arg(observed_at)::timestamptz THEN 'unknown'
   WHEN a.runtime_id IS NULL OR a.runtime_id IS DISTINCT FROM q.runtime_id OR r.id IS NULL THEN 'no_runtime'
   WHEN r.visibility='private' AND r.owner_id IS DISTINCT FROM a.owner_id THEN 'permission_unavailable'
   WHEN i.lifecycle='active' AND i.admission='stopped' THEN 'admission_stopped'
   WHEN b.id IS NOT NULL AND i.id IS NULL THEN 'unknown'
   WHEN b.id IS NOT NULL AND (i.lifecycle<>'active' OR NOT EXISTS (
     SELECT 1 FROM "user" u JOIN user_password_credential c ON c.user_id=u.id
     JOIN member m ON m.user_id=u.id AND m.workspace_id=b.workspace_id
     WHERE u.id=b.principal_user_id AND u.disabled_at IS NULL AND NOT c.must_change_password AND c.session_version=b.auth_version
       AND NOT (u.id::text=ANY(sqlc.arg(temporarily_disabled_user_ids)::text[]) OR lower(btrim(COALESCE(u.email,''), E' \t\n\r\013\f\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000'))=ANY(sqlc.arg(temporarily_disabled_user_emails)::text[]))
       AND EXISTS (SELECT 1 FROM daemon_token dt WHERE dt.installation_binding_id=b.id
         AND dt.installation_binding_epoch=b.binding_epoch AND dt.user_id=b.principal_user_id
         AND dt.auth_version=b.auth_version AND dt.workspace_id=b.workspace_id AND dt.daemon_id=b.daemon_id
         AND dt.expires_at>sqlc.arg(observed_at)::timestamptz)
   )) THEN 'permission_unavailable'
   WHEN q.execution_binding_id IS NOT NULL AND (q.execution_binding_id IS DISTINCT FROM b.id
     OR q.execution_binding_epoch IS DISTINCT FROM b.binding_epoch) THEN 'permission_unavailable'
   WHEN b.id IS NULL AND EXISTS (SELECT 1 FROM installation_daemon_binding history
     WHERE history.workspace_id=r.workspace_id AND history.daemon_id=r.daemon_id) THEN 'permission_unavailable'
   WHEN r.status='offline' THEN 'runtime_unavailable'
   WHEN r.status<>'online' OR r.last_seen_at IS NULL OR r.last_seen_at>sqlc.arg(observed_at)::timestamptz THEN 'unknown'
   WHEN r.last_seen_at<sqlc.arg(fresh_since)::timestamptz THEN 'runtime_unavailable'
   WHEN EXISTS (SELECT 1 FROM collaboration_runtime_reservation cr WHERE cr.execution_workspace_id=r.workspace_id
     AND cr.daemon_id=r.daemon_id AND cr.released_at IS NULL) THEN 'reserved'
   WHEN (SELECT count(*) FROM agent_task_queue active WHERE active.agent_id=a.id
            AND active.status IN ('dispatched','running','waiting_local_directory'))
      + (SELECT count(*) FROM collaboration_runtime_reservation cr WHERE cr.agent_id=a.id AND cr.released_at IS NULL)
      >=a.max_concurrent_tasks THEN 'concurrency_full'
   WHEN EXISTS (SELECT 1 FROM agent_task_queue active WHERE active.agent_id=a.id
      AND active.status IN ('dispatched','running','waiting_local_directory') AND
      (active.issue_id=q.issue_id OR active.chat_session_id=q.chat_session_id OR
        (q.issue_id IS NULL AND q.chat_session_id IS NULL AND q.autopilot_run_id IS NULL
        AND active.issue_id IS NULL AND active.chat_session_id IS NULL AND active.autopilot_run_id IS NULL))) THEN 'serialization'
   ELSE 'available'
  END::text AS reason
 FROM candidates c JOIN agent a ON a.id=c.id
 LEFT JOIN agent_task_queue q ON q.agent_id=a.id AND q.status='queued'
 LEFT JOIN agent_runtime r ON r.id=q.runtime_id AND r.workspace_id=a.workspace_id
 LEFT JOIN installation_daemon_binding b ON b.workspace_id=r.workspace_id AND b.daemon_id=r.daemon_id
   AND b.principal_user_id=r.owner_id AND b.state='active'
 LEFT JOIN managed_installation i ON i.id=b.installation_id AND i.organization_id=sqlc.arg(organization_id)::uuid
   AND i.deployment_id=sqlc.narg(deployment_id)::uuid
)
SELECT subject_id,count(task_id)::bigint AS queued,
 (array_agg(queued_at ORDER BY queued_at,task_id))[1]::timestamptz AS oldest_queued_at,
 (array_agg(reason ORDER BY queued_at,task_id))[1]::text AS oldest_reason,
 bool_or(reason='available')::boolean AS available,
 bool_or(reason='unknown')::boolean AS uncertain
FROM availability GROUP BY subject_id ORDER BY subject_id;
