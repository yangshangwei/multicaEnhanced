-- Extend task code review snapshots to support multiple Git repositories under
-- one parent local_directory workspace (e.g. backend/, frontend/, shared/).
ALTER TABLE task_code_review
    ADD COLUMN IF NOT EXISTS repos jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE task_code_review_file
    ADD COLUMN IF NOT EXISTS repo_path text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS git_branch text NOT NULL DEFAULT '';
