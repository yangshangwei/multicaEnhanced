CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_pr_webhook_delivery_event
    ON pr_webhook_delivery (kind, (COALESCE(connection_id, '00000000-0000-0000-0000-000000000000'::uuid)), event_id);
