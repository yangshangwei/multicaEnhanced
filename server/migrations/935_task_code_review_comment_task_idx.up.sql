CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_code_review_comment_task
    ON task_code_review_comment (workspace_id, task_id, created_at ASC, id ASC);
