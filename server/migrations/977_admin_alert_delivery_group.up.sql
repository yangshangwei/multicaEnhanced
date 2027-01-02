-- The issue is an internal routing key captured at enqueue time. Never send
-- workspace content or the issue identifier to a notification destination.
ALTER TABLE admin_alert_delivery
    ADD COLUMN issue_id uuid,
    ADD COLUMN group_id uuid,
    ADD COLUMN group_size integer,
    ADD CONSTRAINT admin_alert_delivery_group_check CHECK (
        (group_id IS NULL AND group_size IS NULL) OR
        (group_id IS NOT NULL AND group_size IS NOT NULL AND group_size BETWEEN 2 AND 10
         AND issue_id IS NOT NULL AND severity = 'warning' AND attempts > 0)
    );
