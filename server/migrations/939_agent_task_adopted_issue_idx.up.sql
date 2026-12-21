CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_agent_task_issue_adoption
    ON agent_task_queue (issue_id, branch_adoption_state, adopted_at DESC)
    WHERE branch_adoption_state <> '';
