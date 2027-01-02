-- name: EnableAdminAlertChannel :exec
INSERT INTO admin_alert_channel (organization_id,channel)
VALUES ($1,$2) ON CONFLICT (organization_id,channel) DO NOTHING;

-- name: EnqueueAdminAlertDeliveries :exec
-- Resolve the issue once per opening, in the same organization and workspace.
-- Keep that attribution on recovery even if the original task was removed.
WITH destinations AS (
    SELECT c.organization_id, c.channel,
        CASE WHEN sqlc.arg('group_by_issue')::boolean AND sqlc.arg('severity')::text='warning' THEN
            CASE WHEN sqlc.arg('event')::text='recovered' THEN opening.issue_id
            WHEN sqlc.arg('rule')::text='consecutive_failures' THEN (
                -- A streak may span issues. All three executions must agree.
                SELECT i.id FROM admin_alert a
                JOIN agent ag ON ag.id=a.subject_id
                JOIN organization_workspace ow ON ow.workspace_id=ag.workspace_id AND ow.organization_id=a.organization_id
                JOIN agent_task_queue t ON t.agent_id=ag.id AND t.id=ANY(a.failure_task_ids) AND t.status='failed'
                JOIN issue i ON i.id=t.issue_id AND i.workspace_id=ow.workspace_id
                WHERE a.id=sqlc.arg('alert_id')::uuid AND a.organization_id=sqlc.arg('organization_id')::uuid
                  AND a.subject_kind='agent'
                GROUP BY i.id HAVING count(*)=3
            ) ELSE (
                SELECT i.id
                FROM admin_alert a
                JOIN agent_task_queue t ON t.id=a.subject_id
                JOIN agent ag ON ag.id=t.agent_id
                JOIN organization_workspace ow ON ow.workspace_id=ag.workspace_id AND ow.organization_id=a.organization_id
                JOIN issue i ON i.id=t.issue_id AND i.workspace_id=ow.workspace_id
                WHERE a.id=sqlc.arg('alert_id')::uuid AND a.organization_id=sqlc.arg('organization_id')::uuid
                  AND a.subject_kind='task'
            ) END
        END AS issue_id
    FROM admin_alert_channel c
    LEFT JOIN admin_alert_delivery opening ON opening.organization_id=c.organization_id
        AND opening.alert_id=sqlc.arg('alert_id')::uuid AND opening.channel=c.channel AND opening.event='opened'
    WHERE c.organization_id=sqlc.arg('organization_id')::uuid AND c.channel=ANY(sqlc.arg('channels')::text[])
      AND (c.channel<>'escalation' OR sqlc.arg('event')::text='opened')
      AND (sqlc.arg('event')::text='recovered' OR sqlc.arg('rule')::text NOT IN ('execution_failed','consecutive_failures')
           OR sqlc.narg('failed_at')::timestamptz >= c.activated_at)
      AND (sqlc.arg('event')::text='opened' OR opening.id IS NOT NULL)
)
INSERT INTO admin_alert_delivery (organization_id,channel,alert_id,event,rule,severity,observed_at,issue_id,available_at)
SELECT organization_id,channel,sqlc.arg('alert_id')::uuid,
       CASE WHEN channel='escalation' THEN 'escalated' ELSE sqlc.arg('event')::text END,
       sqlc.arg('rule')::text,sqlc.arg('severity')::text,sqlc.arg('observed_at')::timestamptz,issue_id,
       CASE WHEN issue_id IS NULL THEN now()
            ELSE date_bin(interval '15 seconds',now(),timestamptz 'epoch') + interval '15 seconds' END
       + CASE WHEN channel='escalation' THEN make_interval(mins => sqlc.arg('escalation_minutes')::int)
              ELSE interval '0' END
FROM destinations
ON CONFLICT (organization_id,alert_id,channel,event) DO NOTHING;

-- name: StopAdminAlertEscalations :exec
-- Lock in the same order as settlement, independent of the detector's scan
-- order. Only a verified recovery can generate an on-call recovery event.
WITH current_delivery AS (
    SELECT d.*, COALESCE(d.lease_until>statement_timestamp(),false) AS in_flight,
           CASE WHEN a.status='resolved' AND NOT a.condition_active THEN a.resolved_at END AS recovered_at
    FROM admin_alert_delivery d
    JOIN admin_alert a ON a.organization_id=d.organization_id AND a.id=d.alert_id
    WHERE d.organization_id=sqlc.arg('organization_id')::uuid AND d.alert_id=ANY(sqlc.arg('alert_ids')::uuid[])
      AND d.channel='escalation' AND d.event='escalated' AND a.status<>'open'
    ORDER BY d.id FOR UPDATE OF d
), stopped AS (
    UPDATE admin_alert_delivery d SET
        status=CASE WHEN c.in_flight THEN 'queued' ELSE 'suppressed' END,
        finished_at=CASE WHEN NOT c.in_flight THEN statement_timestamp() END,
        lease_token=CASE WHEN c.in_flight THEN c.lease_token END,
        lease_until=CASE WHEN c.in_flight THEN c.lease_until END,
        escalation_stopped=c.in_flight,
        pending_recovery_at=CASE WHEN c.in_flight THEN c.recovered_at END
    FROM current_delivery c
    WHERE d.organization_id=c.organization_id AND d.alert_id=c.alert_id
      AND d.channel=c.channel AND d.event=c.event AND c.status='queued'
)
INSERT INTO admin_alert_delivery (organization_id,channel,alert_id,event,rule,severity,observed_at,issue_id,available_at)
SELECT organization_id,channel,alert_id,'recovered',rule,severity,recovered_at,issue_id,
       CASE WHEN issue_id IS NULL THEN now()
            ELSE date_bin(interval '15 seconds',now(),timestamptz 'epoch') + interval '15 seconds' END
FROM current_delivery
WHERE status='delivered' AND recovered_at IS NOT NULL
ON CONFLICT (organization_id,alert_id,channel,event) DO NOTHING;

-- name: SuppressResolvedAdminAlertDeliveries :exec
-- A muted episode that ended before its opening was sent has no useful
-- notification left. Preserve both envelopes and all previous attempts.
-- A channel with a delivered or in-flight opening still needs its recovery.
UPDATE admin_alert_delivery d
SET status='suppressed',finished_at=statement_timestamp(),lease_token=NULL,lease_until=NULL
WHERE d.organization_id=$1 AND d.alert_id=$2 AND d.status='queued'
  AND (d.lease_until IS NULL OR d.lease_until<=statement_timestamp())
  AND EXISTS (
    SELECT 1 FROM admin_alert_detector_state s
    WHERE s.organization_id=d.organization_id AND s.rule=d.rule
      AND s.silenced_until>statement_timestamp())
  AND EXISTS (
    SELECT 1 FROM admin_alert_delivery opening
    WHERE opening.organization_id=d.organization_id AND opening.alert_id=d.alert_id
      AND opening.channel=d.channel AND opening.event='opened' AND opening.status='queued'
      AND (opening.lease_until IS NULL OR opening.lease_until<=statement_timestamp()));

-- name: ClaimAdminAlertDelivery :many
-- Serialize just the reservation on a channel, never the network call. This
-- prevents two replicas from splitting the same window or a retried group.
WITH active_channel AS (
    SELECT c.organization_id FROM admin_alert_channel c
    JOIN organization o ON o.id=c.organization_id AND o.internal AND o.state='active'
    WHERE c.channel=sqlc.arg('channel')::text FOR UPDATE OF c SKIP LOCKED
), expired AS (
    -- After a crash a stopped escalation has no successful receipt. Never
    -- reclaim it, even when only part of a previously leased group stopped.
    SELECT d.organization_id,d.alert_id FROM admin_alert_delivery d
    WHERE sqlc.arg('channel')::text='escalation' AND d.channel='escalation'
      AND d.organization_id=(SELECT organization_id FROM active_channel)
      AND d.status='queued' AND d.escalation_stopped AND d.lease_until<=now()
      AND d.available_at<=now()
    FOR UPDATE SKIP LOCKED LIMIT 100
), suppressed AS (
    UPDATE admin_alert_delivery d SET status='suppressed',finished_at=now(),lease_token=NULL,
        lease_until=NULL,escalation_stopped=false,pending_recovery_at=NULL
    FROM expired e WHERE d.organization_id=e.organization_id AND d.alert_id=e.alert_id
      AND d.channel='escalation' AND d.event='escalated' AND d.escalation_stopped
), candidate AS (
    SELECT d.*
    FROM admin_alert_delivery d
    WHERE d.status='queued' AND NOT d.escalation_stopped AND d.channel=sqlc.arg('channel')::text
      AND d.organization_id=(SELECT organization_id FROM active_channel)
      AND d.available_at<=now() AND (d.lease_until IS NULL OR d.lease_until<=now())
      AND NOT EXISTS (
          SELECT 1 FROM admin_alert_detector_state s
          WHERE s.organization_id=d.organization_id AND s.rule=d.rule
            AND s.silenced_until>statement_timestamp())
      AND (d.event<>'recovered' OR NOT EXISTS (
          SELECT 1 FROM admin_alert_delivery first_event
          WHERE first_event.organization_id=d.organization_id AND first_event.alert_id=d.alert_id
            AND first_event.channel=d.channel AND first_event.event='opened' AND first_event.status='queued'))
    ORDER BY d.available_at,d.created_at,d.id
    FOR UPDATE OF d SKIP LOCKED LIMIT 1
), peers AS (
    -- Fresh rows share a window deadline. Retries may only rejoin the same
    -- batch. A single retry must never acquire new members.
    SELECT d.alert_id
    FROM candidate c JOIN admin_alert_delivery d
      ON d.organization_id=c.organization_id AND d.channel=c.channel AND d.issue_id=c.issue_id
      AND d.rule=c.rule AND d.event=c.event AND d.severity=c.severity AND d.available_at=c.available_at
    WHERE c.issue_id IS NOT NULL AND d.status='queued' AND NOT d.escalation_stopped AND d.alert_id<>c.alert_id
      AND d.attempts=c.attempts AND (c.attempts=0 OR d.group_id=c.group_id)
      AND (d.lease_until IS NULL OR d.lease_until<=now())
      AND (d.event<>'recovered' OR NOT EXISTS (
          SELECT 1 FROM admin_alert_delivery first_event
          WHERE first_event.organization_id=d.organization_id AND first_event.alert_id=d.alert_id
            AND first_event.channel=d.channel AND first_event.event='opened' AND first_event.status='queued'))
    ORDER BY d.created_at,d.id
    FOR UPDATE OF d SKIP LOCKED LIMIT 9
), members AS (
    SELECT alert_id FROM candidate UNION ALL SELECT alert_id FROM peers
), reservation AS (
    -- If silence suppressed some members, never reuse a key for a different
    -- envelope. All per-event IDs remain stable, even for a singleton retry.
    SELECT gen_random_uuid() AS token, n.total,
           CASE WHEN n.total=c.group_size THEN c.group_id
                WHEN n.total>1 THEN gen_random_uuid() END AS batch_id
    FROM candidate c CROSS JOIN (SELECT count(*)::int AS total FROM members) n
), claimed AS (
    UPDATE admin_alert_delivery AS item SET
        lease_token=r.token,lease_until=now()+CASE WHEN item.channel='email' THEN interval '2 minutes' ELSE interval '30 seconds' END,
        attempts=item.attempts+1,group_id=r.batch_id,group_size=NULLIF(r.total,1)
    FROM candidate c, members m, reservation r
    WHERE (item.organization_id,item.alert_id,item.channel,item.event)=(c.organization_id,m.alert_id,c.channel,c.event)
    RETURNING item.id,item.organization_id,item.alert_id,item.channel,item.event,item.rule,item.severity,
              item.observed_at,item.attempts,item.lease_token,item.group_id,item.group_size
)
SELECT * FROM claimed ORDER BY id;

-- name: SettleAdminAlertDelivery :execrows
-- Reject partial acknowledgements and stale leases as a unit.
WITH held AS (
    SELECT d.*, CASE WHEN d.escalation_stopped AND sqlc.arg('result')::text='queued'
                     THEN 'suppressed' ELSE sqlc.arg('result')::text END AS outcome
    FROM admin_alert_delivery d
    WHERE d.organization_id=sqlc.arg('organization_id')::uuid AND d.alert_id=ANY(sqlc.arg('alert_ids')::uuid[])
      AND d.channel=sqlc.arg('channel')::text AND d.event=sqlc.arg('event')::text
      AND d.lease_token=sqlc.arg('lease_token')::uuid AND d.lease_until>now() AND d.status='queued'
      AND COALESCE(d.group_size,1)=cardinality(sqlc.arg('alert_ids')::uuid[])
    ORDER BY d.id FOR UPDATE
), accepted AS (
    SELECT * FROM held WHERE (SELECT count(*) FROM held)=cardinality(sqlc.arg('alert_ids')::uuid[])
), recovered AS (
    -- The alert recovered while the escalation was in flight. Publish the
    -- recovery atomically with its successful receipt, never on a timeout.
    INSERT INTO admin_alert_delivery (organization_id,channel,alert_id,event,rule,severity,observed_at,issue_id,available_at)
    SELECT organization_id,channel,alert_id,'recovered',rule,severity,pending_recovery_at,issue_id,
           CASE WHEN issue_id IS NULL THEN now()
                ELSE date_bin(interval '15 seconds',now(),timestamptz 'epoch') + interval '15 seconds' END
    FROM accepted WHERE pending_recovery_at IS NOT NULL AND outcome='delivered'
    ON CONFLICT (organization_id,alert_id,channel,event) DO NOTHING
)
UPDATE admin_alert_delivery AS item SET
    status=accepted.outcome,last_error=sqlc.narg('error_code')::text,
    available_at=now()+make_interval(secs => sqlc.arg('delay_seconds')::int),
    finished_at=CASE WHEN accepted.outcome='queued' THEN NULL ELSE now() END,
    lease_token=NULL,lease_until=NULL,escalation_stopped=false,pending_recovery_at=NULL
FROM accepted
WHERE item.organization_id=accepted.organization_id AND item.alert_id=accepted.alert_id
  AND item.channel=accepted.channel AND item.event=accepted.event;

-- name: ListAdminAlertDeliveries :many
SELECT id,alert_id,channel,event,rule,severity,observed_at,created_at,status,attempts,
       last_error,finished_at,available_at,lease_until,group_id,group_size,
       (SELECT s.silenced_until FROM admin_alert_detector_state s
        WHERE s.organization_id=d.organization_id AND s.rule=d.rule
          AND d.status='queued' AND (d.lease_until IS NULL OR d.lease_until<=statement_timestamp())
          AND s.silenced_until>statement_timestamp()) AS silenced_until
FROM admin_alert_delivery d
WHERE d.organization_id=sqlc.arg('organization_id')::uuid
  AND d.created_at>=sqlc.arg('time_from')::timestamptz AND d.created_at<sqlc.arg('time_to')::timestamptz
  AND d.created_at<=sqlc.arg('as_of')::timestamptz
  AND (sqlc.arg('status')::text='' OR d.status=sqlc.arg('status')::text)
  AND (sqlc.arg('channel')::text='' OR d.channel=sqlc.arg('channel')::text)
  AND (sqlc.narg('alert_id')::uuid IS NULL OR d.alert_id=sqlc.narg('alert_id')::uuid)
  AND (sqlc.narg('after_time')::timestamptz IS NULL OR (d.created_at,d.id)<(sqlc.narg('after_time'),sqlc.narg('after_id')::uuid))
ORDER BY d.created_at DESC,d.id DESC LIMIT sqlc.arg('page_limit')::int;
