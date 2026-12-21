CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_agent_task_fork_root
    ON agent_task_queue (issue_id, fork_root_task_id)
    WHERE fork_root_task_id IS NOT NULL;
