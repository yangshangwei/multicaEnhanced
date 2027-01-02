ALTER TABLE admin_alert
    DROP CONSTRAINT admin_alert_rule_check,
    DROP CONSTRAINT admin_alert_subject_kind_check,
    DROP CONSTRAINT admin_alert_streak_check,
    ADD CONSTRAINT admin_alert_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures','installation_offline','failure_rate','capacity_shortage')),
    ADD CONSTRAINT admin_alert_subject_kind_check CHECK (subject_kind IN ('installation','task','agent','organization')),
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
        ELSE (subject_kind='agent')=(rule='capacity_shortage') AND failure_task_ids IS NULL AND streak_failed_at IS NULL AND streak_succeeded_at IS NULL
        END),
    ADD COLUMN trigger_evidence jsonb,
    ADD CONSTRAINT admin_alert_trigger_check CHECK (
      CASE WHEN rule IN ('installation_offline','failure_rate','capacity_shortage') THEN
        trigger_evidence IS NOT NULL AND jsonb_typeof(trigger_evidence)='object'
        AND CASE rule
            WHEN 'installation_offline' THEN subject_kind='installation' AND severity='warning'
                AND trigger_evidence ?& ARRAY['last_seen_at','offline_minutes']
            WHEN 'failure_rate' THEN subject_kind='organization' AND subject_id=organization_id
                AND trigger_evidence ?& ARRAY['window_from','window_to','total','failed','previous_total','previous_failed','affected_workspaces','top_failure_code']
            WHEN 'capacity_shortage' THEN subject_kind='agent' AND severity='warning'
                AND trigger_evidence ?& ARRAY['queued','oldest_queued_at','reason']
        END
      ELSE trigger_evidence IS NULL AND subject_kind<>'organization' END);

ALTER TABLE admin_alert_detector_state DROP CONSTRAINT admin_alert_detector_state_rule_check,
    ADD CONSTRAINT admin_alert_detector_state_rule_check CHECK (rule IN ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures','installation_offline','failure_rate','capacity_shortage'));

ALTER TABLE organization ADD COLUMN alert_offline_minutes integer NOT NULL DEFAULT 30
    CHECK (alert_offline_minutes BETWEEN 3 AND 1439);
