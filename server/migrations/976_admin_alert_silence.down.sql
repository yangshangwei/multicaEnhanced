DO $$
BEGIN
    LOCK TABLE admin_alert_detector_state, admin_alert_delivery IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_alert_detector_state WHERE silence_version > 1)
        OR EXISTS (SELECT 1 FROM admin_alert_delivery WHERE status = 'suppressed') THEN
        RAISE EXCEPTION 'preserve administrative alert silence history';
    END IF;
    ALTER TABLE admin_alert_delivery
        DROP CONSTRAINT admin_alert_delivery_status_check,
        ADD CONSTRAINT admin_alert_delivery_status_check CHECK (status IN ('queued','delivered','failed'));
    ALTER TABLE admin_alert_detector_state
        DROP CONSTRAINT admin_alert_silence_consistent,
        DROP COLUMN silenced_until,
        DROP COLUMN silence_version;
END;
$$;
