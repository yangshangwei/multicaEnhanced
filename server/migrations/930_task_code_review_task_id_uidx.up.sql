CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_task_code_review_task_id
    ON task_code_review (task_id);
