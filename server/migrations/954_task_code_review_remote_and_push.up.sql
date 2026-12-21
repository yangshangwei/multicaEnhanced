-- Remote VCS metadata on task_code_review and controlled daemon git push requests.
-- No foreign keys per repository migration rules.

ALTER TABLE task_code_review
    ADD COLUMN IF NOT EXISTS remote_url TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS base_branch TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS daemon_git_push_request (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    daemon_id TEXT NOT NULL,
    runtime_id UUID NOT NULL,
    task_id UUID NOT NULL,
    local_path TEXT NOT NULL,
    repo_path TEXT NOT NULL DEFAULT '',
    branch_name TEXT NOT NULL,
    remote_name TEXT NOT NULL DEFAULT 'origin',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
    head_sha TEXT NOT NULL DEFAULT '',
    remote_url TEXT NOT NULL DEFAULT '',
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    requested_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);
