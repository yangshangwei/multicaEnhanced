-- name: ListAdminAlertSilences :many
SELECT rule, silence_version, silenced_until, statement_timestamp()::timestamptz AS as_of
FROM admin_alert_detector_state
WHERE organization_id=$1;

-- name: LockAdminAlertSilence :one
SELECT silence_version, silenced_until
FROM admin_alert_detector_state
WHERE organization_id=$1 AND rule=$2 FOR UPDATE;

-- name: UpdateAdminAlertSilence :one
-- The detector lease, scan version, cursor and health evidence are independent.
UPDATE admin_alert_detector_state
SET silence_version=silence_version+1,
    silenced_until=CASE WHEN sqlc.arg('duration_minutes')::integer > 0
        THEN statement_timestamp() + make_interval(mins => sqlc.arg('duration_minutes')::integer) END,
    updated_at=statement_timestamp()
WHERE organization_id=sqlc.arg('organization_id')::uuid AND rule=sqlc.arg('rule')::text
  AND silence_version=sqlc.arg('expected_version')::bigint AND silence_version<9223372036854775807
  AND (sqlc.arg('duration_minutes')::integer > 0 OR silenced_until>statement_timestamp())
RETURNING silence_version, silenced_until;

-- name: FinishAdminAlertSilenceOperation :one
UPDATE admin_operation SET state=sqlc.arg('state')::text, result_code=sqlc.arg('result_code')::text,
    applied_at=CASE WHEN sqlc.arg('state')::text='succeeded' THEN clock_timestamp() END,
    updated_at=clock_timestamp(), version=version+1
WHERE id=sqlc.arg('id')::uuid AND organization_id=sqlc.arg('organization_id')::uuid
  AND kind='alert.silence' AND target_kind='alert_silence'
RETURNING *;
