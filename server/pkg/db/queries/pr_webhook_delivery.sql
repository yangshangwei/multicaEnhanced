-- name: AdmitPRWebhookDelivery :one
-- Records one verified PR webhook. A redelivery of a queued or completed
-- event (same provider delivery id, or the same body digest when the
-- provider sent none) returns no row, so the caller acknowledges it without
-- processing it twice. A redelivery of a failed event is an operator's retry
-- after fixing the cause: it requeues the row with the freshly verified body
-- and headers and a new retry window.
INSERT INTO pr_webhook_delivery (
    kind, installation_id, connection_id, workspace_id,
    event_id, event_digest, body, headers
) VALUES (
    @kind, sqlc.narg('installation_id'), sqlc.narg('connection_id'), sqlc.narg('workspace_id'),
    @event_id, @event_digest, @body, @headers
)
ON CONFLICT (kind, (COALESCE(connection_id, '00000000-0000-0000-0000-000000000000'::uuid)), event_id) DO UPDATE
SET event_digest = EXCLUDED.event_digest,
    body = EXCLUDED.body,
    headers = EXCLUDED.headers,
    status = 'queued',
    attempts = 0,
    available_at = now(),
    deadline_at = now() + interval '24 hours',
    lease_token = NULL,
    lease_expires_at = NULL,
    last_error = NULL,
    settled_issue_ids = '{}',
    finished_at = NULL
WHERE pr_webhook_delivery.status = 'failed'
RETURNING id;

-- name: ClaimQueuedPRWebhookDelivery :one
-- Claims one due delivery. SKIP LOCKED spreads work across replicas; the
-- expiring lease makes a crashed claim visible to a later pass. Processing
-- is idempotent (monotonic PR upserts, ON CONFLICT links, done-is-terminal),
-- so a lease that outlives a slow attempt cannot double-complete an issue.
WITH candidate AS (
    SELECT id
    FROM pr_webhook_delivery
    WHERE status = 'queued'
      AND available_at <= now()
      AND (lease_expires_at IS NULL OR lease_expires_at <= now())
    ORDER BY available_at, created_at
    FOR UPDATE SKIP LOCKED
    LIMIT 1
)
UPDATE pr_webhook_delivery AS d
SET lease_token = gen_random_uuid(),
    lease_expires_at = now() + make_interval(secs => @lease_seconds::int)
FROM candidate
WHERE d.id = candidate.id
RETURNING d.*;

-- name: RetryClaimedPRWebhookDelivery :one
-- Keeps the delivery queued for another attempt after a transient refusal.
UPDATE pr_webhook_delivery
SET available_at = @available_at,
    attempts = attempts + 1,
    last_error = @last_error,
    settled_issue_ids = @settled_issue_ids,
    lease_token = NULL,
    lease_expires_at = NULL
WHERE id = @id
  AND lease_token = @lease_token
  AND status = 'queued'
RETURNING *;

-- name: FinishClaimedPRWebhookDelivery :one
-- Ends the delivery. `done` means every affected issue settled; `failed`
-- means the event could not be authenticated or an issue was left with a
-- visible blocked-completion notice.
UPDATE pr_webhook_delivery
SET status = @status,
    attempts = attempts + 1,
    last_error = sqlc.narg('last_error'),
    settled_issue_ids = @settled_issue_ids,
    lease_token = NULL,
    lease_expires_at = NULL,
    finished_at = now()
WHERE id = @id
  AND lease_token = @lease_token
  AND status = 'queued'
RETURNING *;

-- name: DeleteExpiredPRWebhookDeliveries :execrows
-- Raw webhook bodies are kept only as long as a retry or an operator
-- investigation needs them. A queued row past its deadline by the same
-- margin can only be a stranded claim from a removed integration.
DELETE FROM pr_webhook_delivery
WHERE (status <> 'queued' AND finished_at < now() - make_interval(days => @retention_days::int))
   OR (status = 'queued' AND deadline_at < now() - make_interval(days => @retention_days::int));
