ALTER TABLE issue_participant
    DROP COLUMN IF EXISTS workbench_archived_at,
    DROP COLUMN IF EXISTS workbench_reminded_at,
    DROP COLUMN IF EXISTS workbench_snooze_note,
    DROP COLUMN IF EXISTS workbench_snoozed_until,
    DROP COLUMN IF EXISTS workbench_pinned_at;
