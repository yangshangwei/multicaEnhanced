CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_daemon_git_push_request_runtime_status
    ON daemon_git_push_request (runtime_id, status, created_at ASC);
