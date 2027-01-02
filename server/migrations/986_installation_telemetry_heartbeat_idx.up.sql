CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS installation_telemetry_heartbeat_idx
    ON installation_telemetry_heartbeat (organization_id, deployment_id, binding_id, binding_epoch);
