CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_code_review_submission_task
    ON task_code_review_submission (workspace_id, task_id, created_at DESC, id DESC);
