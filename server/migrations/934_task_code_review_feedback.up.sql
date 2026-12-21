-- Interactive code review loop: review verdict fields on task_code_review,
-- durable line-anchored inline comments, and immutable review submission audit rows.
--
-- No foreign keys: workspace, issue, task, and user ownership are enforced in
-- application code and cleaned up explicitly during workspace deletion.
ALTER TABLE task_code_review
    ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'changes_requested')),
    ADD COLUMN IF NOT EXISTS reviewed_by uuid,
    ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
    ADD COLUMN IF NOT EXISTS review_summary text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS review_issue_comment_id uuid;

CREATE TABLE IF NOT EXISTS task_code_review_comment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    task_id uuid NOT NULL,
    issue_id uuid,
    repo_path text NOT NULL DEFAULT '',
    file_path text NOT NULL,
    side text NOT NULL CHECK (side IN ('old', 'new')),
    line_number integer NOT NULL CHECK (line_number > 0),
    hunk_header text NOT NULL DEFAULT '',
    code_excerpt text NOT NULL DEFAULT '',
    author_id uuid NOT NULL,
    content text NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    resolved_by uuid,
    resolved_at timestamptz,
    dispatched_at timestamptz,
    dispatched_issue_comment_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS task_code_review_submission (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    task_id uuid NOT NULL,
    issue_id uuid,
    reviewer_id uuid NOT NULL,
    verdict text NOT NULL CHECK (verdict IN ('approved', 'changes_requested')),
    summary text NOT NULL DEFAULT '',
    comment_count integer NOT NULL DEFAULT 0,
    issue_comment_id uuid,
    dispatch_requested boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
