-- Refuse to discard any new episode or detector checkpoint. Keep the expanded
-- schema in place when reverting the application after the first scan.
DO $$
BEGIN
    LOCK TABLE admin_alert_detector_state, admin_alert IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_alert WHERE rule='run_timeout')
       OR EXISTS (SELECT 1 FROM admin_alert_detector_state WHERE rule='run_timeout') THEN
        RAISE EXCEPTION 'preserve running timeout alerts and detector evidence';
    END IF;
    ALTER TABLE admin_alert DROP CONSTRAINT admin_alert_rule_check,
        ADD CONSTRAINT admin_alert_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed'));
    ALTER TABLE admin_alert_detector_state DROP CONSTRAINT admin_alert_detector_state_rule_check,
        ADD CONSTRAINT admin_alert_detector_state_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed'));
END;
$$;
