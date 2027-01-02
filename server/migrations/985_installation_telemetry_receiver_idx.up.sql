CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS installation_telemetry_receiver_idx
    ON installation_telemetry_receiver (organization_id, deployment_id, replica_id);
