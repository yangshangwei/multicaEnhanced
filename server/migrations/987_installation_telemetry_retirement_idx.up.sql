CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS installation_telemetry_retirement_idx
    ON installation_telemetry_retirement (organization_id, deployment_id, installation_id);
