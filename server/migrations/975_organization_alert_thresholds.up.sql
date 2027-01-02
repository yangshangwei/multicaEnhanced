-- The pair is either inherited from the deployment or overridden together.
ALTER TABLE organization
    ADD COLUMN alert_queue_minutes integer CHECK (alert_queue_minutes BETWEEN 1 AND 43200),
    ADD COLUMN alert_run_minutes integer CHECK (alert_run_minutes BETWEEN 1 AND 43200),
    ADD COLUMN alert_thresholds_version bigint NOT NULL DEFAULT 1,
    ADD CONSTRAINT organization_alert_thresholds_consistent CHECK (
        (alert_thresholds_version = 1 AND alert_queue_minutes IS NULL AND alert_run_minutes IS NULL)
        OR (alert_thresholds_version > 1 AND alert_queue_minutes IS NOT NULL AND alert_run_minutes IS NOT NULL)
    );
