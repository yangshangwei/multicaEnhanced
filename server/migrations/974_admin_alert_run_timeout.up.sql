-- Keep alert rows and detector progress intact when extending the rule set.
ALTER TABLE admin_alert DROP CONSTRAINT admin_alert_rule_check,
    ADD CONSTRAINT admin_alert_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout'));
ALTER TABLE admin_alert_detector_state DROP CONSTRAINT admin_alert_detector_state_rule_check,
    ADD CONSTRAINT admin_alert_detector_state_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout'));
