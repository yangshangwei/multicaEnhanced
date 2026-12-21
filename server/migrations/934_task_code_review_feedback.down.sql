DROP TABLE IF EXISTS task_code_review_submission;
DROP TABLE IF EXISTS task_code_review_comment;

ALTER TABLE task_code_review
    DROP COLUMN IF EXISTS review_issue_comment_id,
    DROP COLUMN IF EXISTS review_summary,
    DROP COLUMN IF EXISTS reviewed_at,
    DROP COLUMN IF EXISTS reviewed_by,
    DROP COLUMN IF EXISTS review_status;
