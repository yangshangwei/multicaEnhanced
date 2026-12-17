-- Execution-scoped code review snapshots for local_directory tasks (in_place
-- and worktree modes). Live snapshots update while a task is running and lock
-- permanently once is_final becomes true.
--
-- No foreign keys: workspace, issue, and task ownership are enforced in
-- application code and cleaned up explicitly during workspace deletion.
CREATE TABLE IF NOT EXISTS task_code_review (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    task_id uuid NOT NULL,
    issue_id uuid,
    execution_mode text NOT NULL CHECK (execution_mode IN ('in_place', 'worktree')),
    git_branch text NOT NULL DEFAULT '',
    relative_work_dir text NOT NULL DEFAULT '',
    base_tree_oid text NOT NULL DEFAULT '',
    current_tree_oid text NOT NULL DEFAULT '',
    attribution_mode text NOT NULL CHECK (attribution_mode IN ('isolated_worktree', 'in_place_window_net_diff')),
    concurrent_edit_detected boolean NOT NULL DEFAULT false,
    is_final boolean NOT NULL DEFAULT false,
    unavailable_reason text NOT NULL DEFAULT '',
    total_files integer NOT NULL DEFAULT 0,
    total_additions integer NOT NULL DEFAULT 0,
    total_deletions integer NOT NULL DEFAULT 0,
    truncated boolean NOT NULL DEFAULT false,
    snapshot_seq integer NOT NULL DEFAULT 0,
    captured_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS task_code_review_file (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    task_id uuid NOT NULL,
    path text NOT NULL,
    old_path text NOT NULL DEFAULT '',
    status text NOT NULL CHECK (status IN ('added', 'modified', 'deleted', 'renamed', 'copied')),
    additions integer NOT NULL DEFAULT 0,
    deletions integer NOT NULL DEFAULT 0,
    is_binary boolean NOT NULL DEFAULT false,
    truncated boolean NOT NULL DEFAULT false,
    patch text NOT NULL DEFAULT '',
    sort_order integer NOT NULL DEFAULT 0
);
