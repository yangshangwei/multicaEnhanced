DO $$
BEGIN
    LOCK TABLE organization IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM organization WHERE alert_thresholds_version > 1) THEN
        RAISE EXCEPTION 'preserve configured organization alert thresholds';
    END IF;
    ALTER TABLE organization
        DROP CONSTRAINT organization_alert_thresholds_consistent,
        DROP COLUMN alert_queue_minutes,
        DROP COLUMN alert_run_minutes,
        DROP COLUMN alert_thresholds_version;
END;
$$;
