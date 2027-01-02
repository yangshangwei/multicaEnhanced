-- History is independent of dispatch, admission and the alert detector leases.
CREATE TABLE installation_telemetry_state (
    organization_id uuid NOT NULL,
    deployment_id uuid NOT NULL,
    monitoring_started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    scan_minute timestamptz,
    cursor_id uuid,
    scan_complete boolean NOT NULL DEFAULT false,
    lease_owner uuid,
    lease_until timestamptz
);

CREATE TABLE installation_telemetry_receiver (
    organization_id uuid NOT NULL,
    deployment_id uuid NOT NULL,
    replica_id text NOT NULL,
    instance_id uuid NOT NULL,
    expected_replicas text[] NOT NULL,
    continuous_since timestamptz NOT NULL,
    received_through timestamptz NOT NULL
);

CREATE TABLE installation_telemetry_heartbeat (
    organization_id uuid NOT NULL,
    deployment_id uuid NOT NULL,
    binding_id uuid NOT NULL,
    binding_epoch bigint NOT NULL CHECK (binding_epoch > 0),
    heartbeat_at timestamptz NOT NULL
);

CREATE TABLE installation_telemetry_retirement (
    organization_id uuid NOT NULL,
    deployment_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    retired_at timestamptz NOT NULL
);

CREATE TABLE installation_telemetry (
    organization_id uuid NOT NULL,
    deployment_id uuid NOT NULL,
    installation_id uuid NOT NULL,
    minute timestamptz NOT NULL CHECK (minute = date_trunc('minute', minute, 'UTC')),
    observed_at timestamptz,
    status text NOT NULL DEFAULT '',
    reason text NOT NULL DEFAULT '',
    resource_received_at timestamptz,
    cpu_busy_ratio double precision CHECK (cpu_busy_ratio BETWEEN 0 AND 1),
    memory_used_ratio double precision CHECK (memory_used_ratio BETWEEN 0 AND 1),
    disk_available_bytes bigint CHECK (disk_available_bytes >= 0),
    network_rx_bytes_per_second bigint CHECK (network_rx_bytes_per_second >= 0),
    network_tx_bytes_per_second bigint CHECK (network_tx_bytes_per_second >= 0),
    CHECK ((observed_at IS NULL AND status='' AND reason='') OR
           (observed_at IS NOT NULL AND status IN ('reachable','unreachable','unknown') AND reason<>''
            AND observed_at >= minute AND observed_at < minute + interval '1 minute')),
    CHECK (resource_received_at IS NULL OR
           (resource_received_at >= minute AND resource_received_at < minute + interval '1 minute')),
    CHECK (observed_at IS NOT NULL OR resource_received_at IS NOT NULL)
);
