CREATE UNIQUE INDEX CONCURRENTLY admin_alert_delivery_event_uidx ON admin_alert_delivery (organization_id,alert_id,channel,event);
