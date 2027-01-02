-- name: GetInstallationTelemetryWindow :one
SELECT i.created_at, i.lifecycle, s.monitoring_started_at, r.retired_at
FROM managed_installation i
LEFT JOIN installation_telemetry_state s
    ON s.organization_id=i.organization_id AND s.deployment_id=i.deployment_id
LEFT JOIN installation_telemetry_retirement r
    ON r.organization_id=i.organization_id AND r.deployment_id=i.deployment_id AND r.installation_id=i.id
WHERE i.organization_id=sqlc.arg(organization_id)::uuid
  AND i.deployment_id=sqlc.arg(deployment_id)::uuid AND i.id=sqlc.arg(installation_id)::uuid;

-- name: ListInstallationTelemetry :many
SELECT * FROM installation_telemetry
WHERE organization_id=sqlc.arg(organization_id)::uuid AND deployment_id=sqlc.arg(deployment_id)::uuid
  AND installation_id=sqlc.arg(installation_id)::uuid
  AND minute>=sqlc.arg(time_from)::timestamptz AND minute<sqlc.arg(time_to)::timestamptz
ORDER BY minute;

-- name: InsertInstallationResourceSample :execrows
-- The caller holds a verified managed binding. The server owns the minute.
INSERT INTO installation_telemetry (
    organization_id, deployment_id, installation_id, minute, resource_received_at,
    cpu_busy_ratio, memory_used_ratio, disk_available_bytes, network_rx_bytes_per_second, network_tx_bytes_per_second
)
SELECT i.organization_id, i.deployment_id, i.id, sqlc.arg(minute)::timestamptz, statement_timestamp(),
    sqlc.narg(cpu_busy_ratio)::float8, sqlc.narg(memory_used_ratio)::float8,
    sqlc.narg(disk_available_bytes)::bigint, sqlc.narg(network_rx_bytes_per_second)::bigint, sqlc.narg(network_tx_bytes_per_second)::bigint
FROM managed_installation i
WHERE i.organization_id=sqlc.arg(organization_id)::uuid AND i.deployment_id=sqlc.arg(deployment_id)::uuid
  AND i.id=sqlc.arg(installation_id)::uuid AND i.lifecycle='active'
  AND EXISTS (
      SELECT 1 FROM installation_daemon_binding b
      JOIN daemon_token t ON t.installation_binding_id=b.id AND t.installation_binding_epoch=b.binding_epoch
          AND t.user_id=b.principal_user_id AND t.auth_version=b.auth_version
          AND t.workspace_id=b.workspace_id AND t.daemon_id=b.daemon_id
      WHERE b.id=sqlc.arg(binding_id)::uuid AND b.binding_epoch=sqlc.arg(binding_epoch)::bigint
        AND b.state='active' AND b.installation_id=i.id
        AND t.token_hash=sqlc.arg(token_hash)::text AND t.expires_at>statement_timestamp()
  )
  AND sqlc.arg(minute)::timestamptz=date_trunc('minute',statement_timestamp(),'UTC')
ON CONFLICT (organization_id, deployment_id, installation_id, minute)
DO UPDATE SET resource_received_at=EXCLUDED.resource_received_at, cpu_busy_ratio=EXCLUDED.cpu_busy_ratio,
    memory_used_ratio=EXCLUDED.memory_used_ratio, disk_available_bytes=EXCLUDED.disk_available_bytes,
    network_rx_bytes_per_second=EXCLUDED.network_rx_bytes_per_second, network_tx_bytes_per_second=EXCLUDED.network_tx_bytes_per_second
WHERE installation_telemetry.resource_received_at IS NULL;

-- name: GetInstallationTelemetryClock :one
SELECT id AS organization_id, clock_timestamp()::timestamptz AS received_through
FROM organization WHERE internal AND state='active';

-- name: EnsureInstallationTelemetryState :exec
INSERT INTO installation_telemetry_state (organization_id, deployment_id)
VALUES ($1, $2) ON CONFLICT (organization_id, deployment_id) DO NOTHING;

-- name: FlushInstallationTelemetryHeartbeats :execrows
-- The authenticated source and receipt time are captured before coalescing.
-- Re-check the same binding, epoch and runtime identity after the batch delay.
WITH beats AS (
    SELECT unnest(sqlc.arg(binding_ids)::uuid[]) AS binding_id,
           unnest(sqlc.arg(binding_epochs)::bigint[]) AS binding_epoch,
           unnest(sqlc.arg(runtime_ids)::uuid[]) AS runtime_id,
           unnest(sqlc.arg(user_ids)::uuid[]) AS user_id,
           unnest(sqlc.arg(workspace_ids)::uuid[]) AS workspace_id,
           unnest(sqlc.arg(daemon_ids)::text[]) AS daemon_id,
           unnest(sqlc.arg(auth_versions)::bigint[]) AS auth_version,
           unnest(sqlc.arg(heartbeats)::timestamptz[]) AS heartbeat_at
)
INSERT INTO installation_telemetry_heartbeat AS h (organization_id, deployment_id, binding_id, binding_epoch, heartbeat_at)
SELECT i.organization_id, i.deployment_id, b.id, b.binding_epoch, e.heartbeat_at
FROM beats e
JOIN installation_daemon_binding b ON b.id=e.binding_id AND b.binding_epoch=e.binding_epoch AND b.state='active'
  AND b.principal_user_id=e.user_id AND b.auth_version=e.auth_version AND b.workspace_id=e.workspace_id AND b.daemon_id=e.daemon_id
JOIN managed_installation i ON i.id=b.installation_id AND i.lifecycle='active'
JOIN organization_workspace ow ON ow.organization_id=i.organization_id AND ow.workspace_id=b.workspace_id
JOIN agent_runtime r ON r.id=e.runtime_id AND r.workspace_id=b.workspace_id AND r.owner_id=b.principal_user_id AND r.daemon_id=b.daemon_id
WHERE i.organization_id=sqlc.arg(organization_id)::uuid AND i.deployment_id=sqlc.arg(deployment_id)::uuid
  AND e.heartbeat_at BETWEEN b.authenticated_at AND statement_timestamp()
  AND EXISTS (SELECT 1 FROM daemon_token dt
    WHERE dt.installation_binding_id=b.id AND dt.installation_binding_epoch=b.binding_epoch
      AND dt.user_id=b.principal_user_id AND dt.auth_version=b.auth_version AND dt.workspace_id=b.workspace_id
      AND dt.daemon_id=b.daemon_id AND dt.expires_at>e.heartbeat_at)
ORDER BY b.id, b.binding_epoch
ON CONFLICT (organization_id, deployment_id, binding_id, binding_epoch)
DO UPDATE SET heartbeat_at=greatest(h.heartbeat_at, EXCLUDED.heartbeat_at);

-- name: RecordInstallationTelemetryReceiver :exec
INSERT INTO installation_telemetry_receiver AS r (
    organization_id, deployment_id, replica_id, instance_id, expected_replicas, continuous_since, received_through
)
VALUES (sqlc.arg(organization_id),sqlc.arg(deployment_id),sqlc.arg(replica_id),sqlc.arg(instance_id),
        sqlc.arg(expected_replicas)::text[],sqlc.arg(received_through),sqlc.arg(received_through))
ON CONFLICT (organization_id, deployment_id, replica_id)
DO UPDATE SET instance_id=EXCLUDED.instance_id, expected_replicas=EXCLUDED.expected_replicas,
    received_through=EXCLUDED.received_through,
    continuous_since=CASE WHEN sqlc.arg(continuous)::boolean AND r.instance_id=EXCLUDED.instance_id
        AND r.expected_replicas=EXCLUDED.expected_replicas
        AND r.received_through BETWEEN EXCLUDED.received_through-interval '12 seconds' AND EXCLUDED.received_through
        THEN r.continuous_since ELSE EXCLUDED.received_through END;

-- name: ListInstallationTelemetryReceivers :many
SELECT * FROM installation_telemetry_receiver
WHERE organization_id=$1 AND deployment_id=$2
  AND received_through >= statement_timestamp()-interval '12 seconds'
ORDER BY replica_id COLLATE "C";

-- name: LeaseInstallationTelemetryScan :one
UPDATE installation_telemetry_state
SET lease_owner=sqlc.arg(lease_owner)::uuid,
    lease_until=statement_timestamp()+interval '10 seconds',
    cursor_id=CASE WHEN scan_minute=date_trunc('minute',statement_timestamp(),'UTC') THEN cursor_id END,
    scan_minute=date_trunc('minute',statement_timestamp(),'UTC'), scan_complete=false
WHERE organization_id=sqlc.arg(organization_id)::uuid AND deployment_id=sqlc.arg(deployment_id)::uuid
  AND (scan_minute IS NULL OR scan_minute < date_trunc('minute',statement_timestamp(),'UTC')
       OR (scan_minute=date_trunc('minute',statement_timestamp(),'UTC') AND NOT scan_complete
           AND (lease_until IS NULL OR lease_until<=statement_timestamp())))
RETURNING scan_minute, cursor_id, statement_timestamp()::timestamptz AS observed_at;

-- name: CompleteInstallationTelemetryBatch :execrows
UPDATE installation_telemetry_state
SET scan_complete=sqlc.arg(scan_complete)::boolean, cursor_id=sqlc.narg(cursor_id)::uuid, lease_owner=NULL, lease_until=NULL
WHERE organization_id=sqlc.arg(organization_id)::uuid AND deployment_id=sqlc.arg(deployment_id)::uuid
  AND lease_owner=sqlc.arg(lease_owner)::uuid AND scan_minute=sqlc.arg(scan_minute)::timestamptz
  AND lease_until>clock_timestamp() AND scan_minute=date_trunc('minute',clock_timestamp(),'UTC');

-- name: ListInstallationTelemetryTargets :many
SELECT i.id, i.lifecycle FROM managed_installation i
WHERE i.organization_id=sqlc.arg(organization_id)::uuid AND i.deployment_id=sqlc.arg(deployment_id)::uuid
  AND (sqlc.narg(cursor_id)::uuid IS NULL OR i.id>sqlc.narg(cursor_id)::uuid)
  AND i.created_at<=sqlc.arg(scan_minute)::timestamptz
  AND NOT EXISTS (
      SELECT 1 FROM installation_telemetry_retirement r WHERE r.organization_id=i.organization_id
      AND r.deployment_id=i.deployment_id AND r.installation_id=i.id
  )
ORDER BY i.id LIMIT sqlc.arg(batch_limit)::int;

-- name: RecordInstallationTelemetryRetirements :exec
INSERT INTO installation_telemetry_retirement (organization_id, deployment_id, installation_id, retired_at)
SELECT i.organization_id, i.deployment_id, i.id, sqlc.arg(observed_at)::timestamptz
FROM managed_installation i
WHERE i.organization_id=sqlc.arg(organization_id)::uuid AND i.deployment_id=sqlc.arg(deployment_id)::uuid
  AND i.id=ANY(sqlc.arg(installation_ids)::uuid[]) AND i.lifecycle='retired'
ON CONFLICT (organization_id, deployment_id, installation_id) DO NOTHING;

-- name: ListInstallationTelemetryEvidence :many
SELECT b.installation_id, b.authenticated_at, h.heartbeat_at,
       b.last_seen_at AS binding_seen_at, r.last_seen_at AS runtime_seen_at, r.id AS runtime_id,
       b.principal_user_id, coalesce(u.email,'')::text AS principal_email,
       coalesce(u.id IS NOT NULL AND u.disabled_at IS NULL AND c.session_version=b.auth_version
          AND NOT c.must_change_password
          AND EXISTS(SELECT 1 FROM member m WHERE m.workspace_id=b.workspace_id AND m.user_id=b.principal_user_id)
          AND EXISTS(SELECT 1 FROM daemon_token dt WHERE dt.installation_binding_id=b.id
            AND dt.installation_binding_epoch=b.binding_epoch AND dt.user_id=b.principal_user_id
            AND dt.auth_version=b.auth_version AND dt.workspace_id=b.workspace_id
            AND dt.daemon_id=b.daemon_id AND dt.expires_at>statement_timestamp()),false)::boolean AS authorized
FROM managed_installation i
JOIN installation_daemon_binding b ON b.installation_id=i.id AND b.state='active'
JOIN organization_workspace ow ON ow.workspace_id=b.workspace_id AND ow.organization_id=i.organization_id
LEFT JOIN installation_telemetry_heartbeat h ON h.organization_id=i.organization_id AND h.deployment_id=i.deployment_id
  AND h.binding_id=b.id AND h.binding_epoch=b.binding_epoch
LEFT JOIN agent_runtime r ON r.workspace_id=b.workspace_id AND r.daemon_id=b.daemon_id AND r.owner_id=b.principal_user_id
LEFT JOIN "user" u ON u.id=b.principal_user_id
LEFT JOIN user_password_credential c ON c.user_id=b.principal_user_id
WHERE i.organization_id=sqlc.arg(organization_id)::uuid AND i.deployment_id=sqlc.arg(deployment_id)::uuid
  AND i.lifecycle='active' AND i.id=ANY(sqlc.arg(installation_ids)::uuid[])
ORDER BY i.id,b.id,r.id LIMIT 2001;

-- name: RecordInstallationTelemetryBatch :exec
WITH samples AS (
    SELECT unnest(sqlc.arg(installation_ids)::uuid[]) AS installation_id,
           unnest(sqlc.arg(statuses)::text[]) AS status,
           unnest(sqlc.arg(reasons)::text[]) AS reason
)
INSERT INTO installation_telemetry (organization_id, deployment_id, installation_id, minute, observed_at, status, reason)
SELECT i.organization_id, i.deployment_id, i.id, sqlc.arg(minute)::timestamptz,
       sqlc.arg(observed_at)::timestamptz, s.status, s.reason
FROM samples s JOIN managed_installation i ON i.id=s.installation_id
WHERE i.organization_id=sqlc.arg(organization_id)::uuid AND i.deployment_id=sqlc.arg(deployment_id)::uuid
  AND i.lifecycle='active'
ON CONFLICT (organization_id, deployment_id, installation_id, minute)
DO UPDATE SET observed_at=EXCLUDED.observed_at, status=EXCLUDED.status, reason=EXCLUDED.reason
WHERE installation_telemetry.observed_at IS NULL;
