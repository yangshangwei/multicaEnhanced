ALTER TABLE admin_alert_channel
    DROP CONSTRAINT admin_alert_channel_channel_check,
    ADD CONSTRAINT admin_alert_channel_channel_check
        CHECK (channel IN ('webhook','wecom','dingtalk','feishu','email','escalation'));

-- A live lease cannot be recalled. Remember cancellation and any recovery
-- until the sender records whether the on-call receiver accepted the request.
ALTER TABLE admin_alert_delivery
    DROP CONSTRAINT admin_alert_delivery_channel_check,
    DROP CONSTRAINT admin_alert_delivery_event_check,
    ADD CONSTRAINT admin_alert_delivery_channel_check
        CHECK (channel IN ('webhook','wecom','dingtalk','feishu','email','escalation')),
    ADD CONSTRAINT admin_alert_delivery_event_check CHECK (
        event='recovered' OR (channel='escalation' AND event='escalated')
        OR (channel<>'escalation' AND event='opened')),
    ADD COLUMN escalation_stopped boolean NOT NULL DEFAULT false,
    ADD COLUMN pending_recovery_at timestamptz,
    ADD CONSTRAINT admin_alert_delivery_escalation_check CHECK (
        (NOT escalation_stopped AND pending_recovery_at IS NULL)
        OR (escalation_stopped AND event='escalated' AND status='queued' AND lease_token IS NOT NULL));
