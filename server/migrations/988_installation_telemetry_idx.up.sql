CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS installation_telemetry_idx
    ON installation_telemetry (organization_id, deployment_id, installation_id, minute);
