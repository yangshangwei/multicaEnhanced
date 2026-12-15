ALTER TABLE issue_participant
    ADD COLUMN IF NOT EXISTS workbench_pinned_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS workbench_snoozed_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS workbench_snooze_note TEXT NOT NULL DEFAULT '' CHECK (char_length(workbench_snooze_note) <= 200),
    ADD COLUMN IF NOT EXISTS workbench_reminded_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS workbench_archived_at TIMESTAMPTZ;
