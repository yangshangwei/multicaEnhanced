DO $$
BEGIN
    LOCK TABLE admin_alert_delivery, admin_alert_channel IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_alert_delivery) OR EXISTS (SELECT 1 FROM admin_alert_channel) THEN
        RAISE EXCEPTION 'preserve administrative delivery history and activation boundaries';
    END IF;
    DROP TABLE admin_alert_delivery, admin_alert_channel;
END;
$$;
