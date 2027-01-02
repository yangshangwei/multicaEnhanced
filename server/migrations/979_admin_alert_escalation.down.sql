DO $$
BEGIN
    LOCK TABLE admin_alert_delivery, admin_alert_channel IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_alert_delivery WHERE channel='escalation')
        OR EXISTS (SELECT 1 FROM admin_alert_channel WHERE channel='escalation') THEN
        RAISE EXCEPTION 'preserve administrative escalation activation and delivery history';
    END IF;
    ALTER TABLE admin_alert_delivery
        DROP COLUMN pending_recovery_at, DROP COLUMN escalation_stopped,
        DROP CONSTRAINT admin_alert_delivery_channel_check,
        DROP CONSTRAINT admin_alert_delivery_event_check,
        ADD CONSTRAINT admin_alert_delivery_channel_check
            CHECK (channel IN ('webhook','wecom','dingtalk','feishu','email')),
        ADD CONSTRAINT admin_alert_delivery_event_check CHECK (event IN ('opened','recovered'));
    ALTER TABLE admin_alert_channel
        DROP CONSTRAINT admin_alert_channel_channel_check,
        ADD CONSTRAINT admin_alert_channel_channel_check
            CHECK (channel IN ('webhook','wecom','dingtalk','feishu','email'));
END;
$$;
