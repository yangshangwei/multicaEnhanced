CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_installation_daemon_binding_ws_daemon
    ON installation_daemon_binding (workspace_id, daemon_id, binding_epoch DESC, created_at DESC, id DESC);
