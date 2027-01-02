DO $$
BEGIN
    LOCK TABLE admin_alert_delivery IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_alert_delivery WHERE issue_id IS NOT NULL) THEN
        RAISE EXCEPTION 'preserve administrative alert grouping and delivery history';
    END IF;
    ALTER TABLE admin_alert_delivery
        DROP CONSTRAINT admin_alert_delivery_group_check,
        DROP COLUMN group_size, DROP COLUMN group_id, DROP COLUMN issue_id;
END;
$$;
