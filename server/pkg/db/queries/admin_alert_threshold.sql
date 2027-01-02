-- name: GetAdminAlertThresholds :one
SELECT * FROM organization WHERE id=$1 AND state='active';

-- name: LockAdminAlertThresholds :one
SELECT * FROM organization WHERE id=$1 AND state='active' FOR UPDATE;

-- name: UpdateAdminAlertThresholds :one
UPDATE organization
SET alert_queue_minutes=sqlc.arg('queue_minutes')::integer,
    alert_run_minutes=sqlc.arg('run_minutes')::integer,
    alert_offline_minutes=COALESCE(sqlc.narg(offline_minutes)::integer,alert_offline_minutes),
    alert_thresholds_version=alert_thresholds_version+1, updated_at=clock_timestamp()
WHERE id=sqlc.arg('organization_id')::uuid AND state='active'
  AND alert_thresholds_version=sqlc.arg('expected_version')::bigint
  AND alert_thresholds_version<9223372036854775807
RETURNING *;

-- name: RestartAdminAlertTimeoutDetectors :exec
-- An upsert also fences the very first lease if the scanner is starting now.
INSERT INTO admin_alert_detector_state (organization_id,rule)
VALUES ($1,'queue_timeout'), ($1,'run_timeout'), ($1,'installation_offline'), ($1,'capacity_shortage')
ON CONFLICT (organization_id,rule) DO UPDATE
SET lease_owner=NULL, lease_until=NULL, cursor_time=NULL, cursor_id=NULL,
    cycle_started_at=NULL, cycle_unknown_count=0, scan_complete=false,
    source_state='unknown', last_error_code=NULL, last_successful_at=NULL,
    last_started_at=NULL, version=admin_alert_detector_state.version+1,
    updated_at=clock_timestamp();

-- name: FinishAdminAlertThresholdOperation :one
UPDATE admin_operation SET state=sqlc.arg('state')::text, result_code=sqlc.arg('result_code')::text,
    applied_at=CASE WHEN sqlc.arg('state')::text='succeeded' THEN clock_timestamp() END,
    updated_at=clock_timestamp(), version=version+1
WHERE id=sqlc.arg('id')::uuid AND organization_id=sqlc.arg('organization_id')::uuid
  AND kind='alert.thresholds' AND target_kind='alert_thresholds'
RETURNING *;
