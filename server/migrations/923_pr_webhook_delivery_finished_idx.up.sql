CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pr_webhook_delivery_finished
    ON pr_webhook_delivery (finished_at)
    WHERE status <> 'queued';
