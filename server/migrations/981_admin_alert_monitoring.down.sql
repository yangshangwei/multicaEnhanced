DO $$
BEGIN
    LOCK TABLE organization, admin_alert_detector_state, admin_alert, admin_alert_delivery IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_alert WHERE rule NOT IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures'))
       OR EXISTS (SELECT 1 FROM admin_alert_detector_state WHERE rule NOT IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures'))
       OR EXISTS (SELECT 1 FROM admin_alert_delivery WHERE rule NOT IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures'))
       OR EXISTS (SELECT 1 FROM organization WHERE alert_offline_minutes <> 30) THEN
        RAISE EXCEPTION 'preserve monitoring rules, thresholds, detector evidence and notification history';
    END IF;
    ALTER TABLE organization DROP COLUMN alert_offline_minutes;
    ALTER TABLE admin_alert_detector_state DROP CONSTRAINT admin_alert_detector_state_rule_check,
        ADD CONSTRAINT admin_alert_detector_state_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures'));
    ALTER TABLE admin_alert
        DROP CONSTRAINT admin_alert_trigger_check, DROP COLUMN trigger_evidence,
        DROP CONSTRAINT admin_alert_rule_check, DROP CONSTRAINT admin_alert_subject_kind_check,
        DROP CONSTRAINT admin_alert_streak_check,
        ADD CONSTRAINT admin_alert_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures')),
        ADD CONSTRAINT admin_alert_subject_kind_check CHECK (subject_kind IN ('installation','task','agent')),
        ADD CONSTRAINT admin_alert_streak_check CHECK (
        CASE WHEN rule='consecutive_failures' THEN
            subject_kind='agent' AND severity='warning'
            AND streak_failed_at IS NOT NULL AND failure_task_ids IS NOT NULL
            AND array_dims(failure_task_ids)='[1:3]' AND cardinality(failure_task_ids)=3
            AND failure_task_ids[1] IS NOT NULL AND failure_task_ids[2] IS NOT NULL AND failure_task_ids[3] IS NOT NULL
            AND failure_task_ids[1]<>failure_task_ids[2] AND failure_task_ids[1]<>failure_task_ids[3]
            AND failure_task_ids[2]<>failure_task_ids[3]
            AND ((condition_active AND streak_succeeded_at IS NULL AND related_task_id IS NULL)
              OR (NOT condition_active AND streak_succeeded_at IS NOT NULL AND related_task_id IS NOT NULL
                  AND (streak_succeeded_at,related_task_id)>(streak_failed_at,failure_task_ids[1])))
        ELSE subject_kind<>'agent' AND failure_task_ids IS NULL AND streak_failed_at IS NULL AND streak_succeeded_at IS NULL
        END);
END;
$$;
