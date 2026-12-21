CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_checkpoint_workspace_issue
    ON task_checkpoint (workspace_id, issue_id, created_at DESC);
