CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pr_webhook_delivery_queue
    ON pr_webhook_delivery (available_at, created_at)
    WHERE status = 'queued';
