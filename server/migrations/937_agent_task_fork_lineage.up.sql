-- Execution fork lineage and control-plane branch adoption metadata on
-- agent_task_queue (Phase 1 of Checkpoint Fork & Retry).
--
-- No foreign keys: issue, task, checkpoint, and user references are validated
-- and cleaned up explicitly in application code.
ALTER TABLE agent_task_queue
    ADD COLUMN IF NOT EXISTS forked_from_task_id uuid,
    ADD COLUMN IF NOT EXISTS forked_from_checkpoint_id uuid,
    ADD COLUMN IF NOT EXISTS fork_root_task_id uuid,
    ADD COLUMN IF NOT EXISTS fork_branch_label text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS steering_prompt text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS fork_base_commit text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS fork_base_branch text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS branch_adoption_state text NOT NULL DEFAULT ''
        CHECK (branch_adoption_state IN ('', 'candidate', 'adopted', 'archived')),
    ADD COLUMN IF NOT EXISTS adopted_at timestamptz,
    ADD COLUMN IF NOT EXISTS adopted_by_user_id uuid;
