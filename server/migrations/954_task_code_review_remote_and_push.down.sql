DROP TABLE IF EXISTS daemon_git_push_request;

ALTER TABLE task_code_review
    DROP COLUMN IF EXISTS base_branch,
    DROP COLUMN IF EXISTS remote_url;
