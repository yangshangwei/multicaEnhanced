-- In-task execution stage/step checkpoints (Phase 2 of Checkpoint Fork & Retry).
--
-- No foreign keys: workspace, issue, and task ownership are validated and
-- cleaned up explicitly in application code.
CREATE TABLE IF NOT EXISTS task_checkpoint (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    task_id uuid NOT NULL,
    issue_id uuid,
    seq integer NOT NULL,
    stage_kind text NOT NULL CHECK (stage_kind IN ('plan', 'explore', 'implement', 'verify', 'deliver', 'step')),
    label text NOT NULL DEFAULT '',
    git_snapshot_sha text NOT NULL DEFAULT '',
    git_ref text NOT NULL DEFAULT '',
    tree_oid text NOT NULL DEFAULT '',
    base_tree_oid text NOT NULL DEFAULT '',
    changed_files_count integer NOT NULL DEFAULT 0,
    summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'expired', 'context_only')),
    created_at timestamptz NOT NULL DEFAULT now()
);
