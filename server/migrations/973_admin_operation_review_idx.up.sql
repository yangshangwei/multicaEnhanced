CREATE INDEX CONCURRENTLY admin_operation_review_idx ON admin_operation (organization_id, target_id, applied_at DESC, id DESC)
WHERE target_kind = 'operation' AND state = 'succeeded' AND applied_at IS NOT NULL;
