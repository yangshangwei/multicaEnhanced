-- Multi-round code review interdiff and cumulative diff scopes.
-- No foreign keys per repository migration rules.

ALTER TABLE task_code_review
    ADD COLUMN IF NOT EXISTS previous_reviewed_task_id UUID,
    ADD COLUMN IF NOT EXISTS previous_reviewed_tree_oid TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS branch_base_tree_oid TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS interdiff_available BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS interdiff_total_files INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS interdiff_total_additions INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS interdiff_total_deletions INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS interdiff_truncated BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS cumulative_available BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS cumulative_total_files INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cumulative_total_additions INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cumulative_total_deletions INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cumulative_truncated BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE task_code_review_file
    ADD COLUMN IF NOT EXISTS diff_scope TEXT NOT NULL DEFAULT 'round'
    CHECK (diff_scope IN ('round', 'interdiff', 'cumulative'));
