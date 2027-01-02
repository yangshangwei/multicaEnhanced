-- Preserve the opening evidence even when source executions age out or are
-- removed. The success clock and ID prevent those failures from reopening.
ALTER TABLE admin_alert
    DROP CONSTRAINT admin_alert_rule_check,
    DROP CONSTRAINT admin_alert_subject_kind_check,
    ADD CONSTRAINT admin_alert_rule_check CHECK (rule IN
        ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures')),
    ADD CONSTRAINT admin_alert_subject_kind_check CHECK (subject_kind IN ('installation','task','agent')),
    ADD COLUMN failure_task_ids uuid[],
    ADD COLUMN streak_failed_at timestamptz,
    ADD COLUMN streak_succeeded_at timestamptz,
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

ALTER TABLE admin_alert_detector_state DROP CONSTRAINT admin_alert_detector_state_rule_check,
    ADD CONSTRAINT admin_alert_detector_state_rule_check CHECK (rule IN
        ('installation_unreachable','queue_timeout','execution_failed','run_timeout','consecutive_failures'));
