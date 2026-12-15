CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_issue_participant_workbench_snooze_due
    ON issue_participant (workbench_snoozed_until)
    WHERE workbench_snoozed_until IS NOT NULL AND workbench_archived_at IS NULL AND revoked_at IS NULL;
