-- A persistent activation boundary avoids paging on the detector's first
-- 31-day backfill without losing failures recorded during a subsequent restart.
CREATE TABLE admin_alert_channel (
    organization_id uuid NOT NULL,
    channel text NOT NULL CHECK (channel IN ('webhook','wecom','dingtalk','feishu','email')),
    activated_at timestamptz NOT NULL DEFAULT now()
);

-- Store only the delivery envelope and outcome. No destinations, credentials,
-- response bodies, task contents or workspace names belong in the queue.
CREATE TABLE admin_alert_delivery (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL,
    alert_id uuid NOT NULL,
    channel text NOT NULL CHECK (channel IN ('webhook','wecom','dingtalk','feishu','email')),
    event text NOT NULL CHECK (event IN ('opened','recovered')),
    rule text NOT NULL,
    severity text NOT NULL CHECK (severity IN ('warning','critical')),
    observed_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','delivered','failed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    available_at timestamptz NOT NULL DEFAULT now(),
    lease_token uuid,
    lease_until timestamptz,
    last_error text CHECK (last_error IN ('network','rate_limited','server_error','rejected','invalid_response','lease_expired')),
    finished_at timestamptz,
    CHECK ((status='queued') = (finished_at IS NULL)),
    CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);
