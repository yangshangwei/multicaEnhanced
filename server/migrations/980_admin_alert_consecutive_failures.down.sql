DO $$
BEGIN
    LOCK TABLE admin_alert_detector_state, admin_alert, admin_alert_delivery IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_alert WHERE rule='consecutive_failures')
       OR EXISTS (SELECT 1 FROM admin_alert_detector_state WHERE rule='consecutive_failures')
       OR EXISTS (SELECT 1 FROM admin_alert_delivery WHERE rule='consecutive_failures') THEN
        RAISE EXCEPTION 'preserve consecutive failure alerts, detector evidence and notification history';
    END IF;
    ALTER TABLE admin_alert
        DROP CONSTRAINT admin_alert_rule_check, DROP CONSTRAINT admin_alert_subject_kind_check,
        DROP CONSTRAINT admin_alert_streak_check,
        DROP COLUMN failure_task_ids, DROP COLUMN streak_failed_at, DROP COLUMN streak_succeeded_at,
        ADD CONSTRAINT admin_alert_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout')),
        ADD CONSTRAINT admin_alert_subject_kind_check CHECK (subject_kind IN ('installation','task'));
    ALTER TABLE admin_alert_detector_state DROP CONSTRAINT admin_alert_detector_state_rule_check,
        ADD CONSTRAINT admin_alert_detector_state_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout'));
END;
$$;
