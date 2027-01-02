CREATE INDEX CONCURRENTLY admin_alert_delivery_due_idx ON admin_alert_delivery (channel,available_at,created_at) WHERE status='queued';
