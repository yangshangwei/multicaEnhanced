CREATE INDEX CONCURRENTLY admin_alert_delivery_history_idx ON admin_alert_delivery (organization_id,created_at DESC,id DESC);
