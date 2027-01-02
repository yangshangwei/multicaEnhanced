CREATE INDEX CONCURRENTLY admin_operation_inbox_idx ON admin_operation (organization_id, accepted_at DESC, id DESC)
WHERE root_operation_id IS NULL AND target_kind <> 'operation'
AND (state = 'failed' OR confirmation IN ('pending', 'unconfirmed', 'unavailable'));
