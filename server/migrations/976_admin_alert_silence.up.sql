-- The scan lease version changes on every batch. Operators edit a separate
-- revision so a scan can neither invalidate nor extend a silence.
ALTER TABLE admin_alert_detector_state
    ADD COLUMN silence_version bigint NOT NULL DEFAULT 1 CHECK (silence_version >= 1),
    ADD COLUMN silenced_until timestamptz,
    ADD CONSTRAINT admin_alert_silence_consistent CHECK (
        silenced_until IS NULL OR (silence_version > 1 AND isfinite(silenced_until))
    );

ALTER TABLE admin_alert_delivery
    DROP CONSTRAINT admin_alert_delivery_status_check,
    ADD CONSTRAINT admin_alert_delivery_status_check
        CHECK (status IN ('queued','delivered','failed','suppressed'));
