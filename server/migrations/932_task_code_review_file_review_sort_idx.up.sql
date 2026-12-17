CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_code_review_file_review_sort
    ON task_code_review_file (review_id, sort_order);
