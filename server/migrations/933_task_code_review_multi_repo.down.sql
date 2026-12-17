ALTER TABLE task_code_review_file
    DROP COLUMN IF EXISTS git_branch,
    DROP COLUMN IF EXISTS repo_path;

ALTER TABLE task_code_review
    DROP COLUMN IF EXISTS repos;
