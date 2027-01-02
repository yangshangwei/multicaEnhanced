CREATE INDEX CONCURRENTLY admin_alert_delivery_group_idx ON admin_alert_delivery
    (organization_id, channel, issue_id, rule, event, available_at, created_at, id)
    WHERE status = 'queued' AND issue_id IS NOT NULL;
