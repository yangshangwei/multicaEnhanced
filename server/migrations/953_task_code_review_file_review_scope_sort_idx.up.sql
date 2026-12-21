CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_code_review_file_review_scope_sort
    ON task_code_review_file (review_id, diff_scope, sort_order);
