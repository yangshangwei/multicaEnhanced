CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS installation_telemetry_state_idx
    ON installation_telemetry_state (organization_id, deployment_id);
