-- Durable PR webhook intake. The HTTP handler verifies the signature, stores
-- the raw event here and acknowledges; a database-leased worker mirrors the
-- PR and runs merge auto-completion, retrying transient refusals for up to
-- 24 hours. Every attempt re-verifies the stored body and headers against the
-- current secret, so a rotated secret ends the retries.
--
-- No foreign keys: GitHub rows belong to an installation that can bind
-- several workspaces, and VCS rows are removed explicitly with their
-- connection during workspace deletion.
CREATE TABLE IF NOT EXISTS pr_webhook_delivery (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('github', 'vcs')),
    installation_id bigint,
    connection_id uuid,
    workspace_id uuid,
    event_id text NOT NULL CHECK (event_id <> ''),
    event_digest text NOT NULL,
    body bytea NOT NULL,
    -- Only the headers the provider verifier and parser read.
    headers jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    available_at timestamptz NOT NULL DEFAULT now(),
    deadline_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
    lease_token uuid,
    lease_expires_at timestamptz,
    last_error text,
    settled_issue_ids uuid[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    CHECK ((kind = 'github') = (installation_id IS NOT NULL)),
    CHECK ((kind = 'vcs') = (connection_id IS NOT NULL AND workspace_id IS NOT NULL)),
    CHECK ((status = 'queued') = (finished_at IS NULL))
);
