CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_code_review_workspace_issue
    ON task_code_review (workspace_id, issue_id);
