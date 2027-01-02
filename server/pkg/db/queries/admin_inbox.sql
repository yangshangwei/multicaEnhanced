-- name: GetAdminInboxCounts :one
-- A manual review never changes machine confirmation or its counts.
SELECT count(*) FILTER (WHERE category='pending')::bigint AS pending,
       count(*) FILTER (WHERE category='overdue')::bigint AS overdue,
       count(*) FILTER (WHERE category='unavailable')::bigint AS unavailable,
       count(*) FILTER (WHERE category='failed')::bigint AS failed
FROM (
  SELECT CASE WHEN state='failed' THEN 'failed'
              WHEN confirmation='unconfirmed' OR (confirmation='pending' AND ack_deadline<=sqlc.arg('as_of')::timestamptz) THEN 'overdue'
              ELSE confirmation END AS category
  FROM admin_operation
  WHERE organization_id=sqlc.arg('organization_id')::uuid AND accepted_at<=sqlc.arg('as_of')::timestamptz
    AND root_operation_id IS NULL AND target_kind<>'operation'
    AND (state='failed' OR confirmation IN ('pending','unconfirmed','unavailable'))
) candidates;

-- name: ListAdminInbox :many
-- Keep completed cancellations addressable by ID after a late acknowledgement,
-- without turning the default list into an unbounded feed of all actions.
WITH candidates AS (
 SELECT o.id, o.organization_id, o.target_kind, o.target_id, o.target_installation_id, o.actor_id, o.kind, o.state,
        o.confirmation, o.result_code, o.accepted_at, o.ack_deadline, o.version,
        CASE WHEN o.state='failed' THEN 'failed'
             WHEN o.confirmation='unconfirmed' OR (o.confirmation='pending' AND o.ack_deadline<=sqlc.arg('as_of')::timestamptz) THEN 'overdue'
             ELSE o.confirmation END::text AS category
 FROM admin_operation o
 WHERE o.organization_id=sqlc.arg('organization_id')::uuid AND o.accepted_at<=sqlc.arg('as_of')::timestamptz
   AND o.root_operation_id IS NULL AND o.target_kind<>'operation'
   AND (o.state='failed' OR o.confirmation IN ('pending','unconfirmed','unavailable')
      OR (sqlc.narg('operation_id')::uuid IS NOT NULL AND o.kind='task.cancel' AND o.confirmation='confirmed'))
   AND (sqlc.narg('operation_id')::uuid IS NULL OR o.id=sqlc.narg('operation_id'))
   AND (sqlc.narg('time_from')::timestamptz IS NULL OR o.accepted_at>=sqlc.narg('time_from'))
   AND (sqlc.narg('time_to')::timestamptz IS NULL OR o.accepted_at<sqlc.narg('time_to'))
   AND (sqlc.narg('after_time')::timestamptz IS NULL OR (o.accepted_at,o.id)<(sqlc.narg('after_time'),sqlc.narg('after_id')::uuid))
), page AS (
 SELECT c.*, review.id AS review_id, review.actor_id AS reviewer_id, review.applied_at AS reviewed_at,
        coalesce(review.kind,'')::text AS review_kind, review.handoff_peer_id,
        CASE WHEN sqlc.narg('operation_id')::uuid IS NOT NULL AND sqlc.narg('viewer_id')::uuid IN (review.actor_id,review.handoff_peer_id)
             THEN coalesce(review.handoff_note,'') ELSE '' END::text AS handoff_note
 FROM candidates c LEFT JOIN LATERAL (
    SELECT r.id, r.actor_id, r.kind, r.applied_at, r.handoff_peer_id, r.handoff_note
    FROM admin_operation r
    WHERE r.organization_id=c.organization_id AND r.target_id=c.id
      AND r.target_kind='operation' AND r.state='succeeded' AND r.applied_at IS NOT NULL
    ORDER BY r.applied_at DESC,r.id DESC LIMIT 1
 ) review ON true
 WHERE (sqlc.arg('category_filter')::text='' OR c.category=sqlc.arg('category_filter'))
   AND (sqlc.arg('review_filter')::text='' OR coalesce(review.kind,'unclaimed')=sqlc.arg('review_filter'))
   AND (NOT sqlc.arg('mine')::boolean
      OR (review.kind IN ('operation.claim','operation.offer','operation.accept') AND review.actor_id=sqlc.narg('viewer_id')::uuid)
      OR (review.kind IN ('operation.offer','operation.return') AND review.handoff_peer_id=sqlc.narg('viewer_id')::uuid))
 ORDER BY c.accepted_at DESC,c.id DESC LIMIT sqlc.arg('page_limit')::int
)
SELECT page.*,coalesce(actor.name,'')::text AS actor_name,coalesce(reviewer.name,'')::text AS reviewer_name,
       coalesce(peer.name,'')::text AS handoff_peer_name
FROM page LEFT JOIN "user" actor ON actor.id=page.actor_id LEFT JOIN "user" reviewer ON reviewer.id=page.reviewer_id
LEFT JOIN "user" peer ON peer.id=page.handoff_peer_id
ORDER BY page.accepted_at DESC,page.id DESC;

-- name: LockAdminInboxRoot :one
SELECT id, version, state, confirmation FROM admin_operation
WHERE id=$1 AND organization_id=$2 AND root_operation_id IS NULL AND target_kind<>'operation'
  AND (state='failed' OR confirmation IN ('pending','unconfirmed','unavailable') OR (kind='task.cancel' AND confirmation='confirmed'))
FOR UPDATE;

-- name: LatestAdminInboxReview :one
-- Take a fresh statement snapshot after acquiring the root lock.
SELECT id,actor_id,kind,applied_at,handoff_peer_id,handoff_note FROM admin_operation
WHERE organization_id=$1 AND target_id=$2 AND target_kind='operation' AND state='succeeded' AND applied_at IS NOT NULL
ORDER BY applied_at DESC,id DESC LIMIT 1;

-- name: FinishAdminInboxReview :one
-- Serialize on the root and order by application time, even if transactions
-- began in reverse order or the server clock moved backwards.
UPDATE admin_operation SET state=sqlc.arg('state')::text, result_code=sqlc.arg('result_code')::text,
 applied_at=CASE WHEN sqlc.arg('state')::text='succeeded' THEN
   greatest(clock_timestamp(),sqlc.narg('previous_at')::timestamptz+interval '1 microsecond') END,
 handoff_peer_id=sqlc.narg('handoff_peer_id')::uuid, handoff_note=sqlc.narg('handoff_note')::text,
 updated_at=clock_timestamp(),version=version+1
WHERE id=sqlc.arg('id')::uuid AND organization_id=sqlc.arg('organization_id')::uuid
 AND target_kind='operation' AND kind IN ('operation.claim','operation.handoff','operation.review','operation.offer','operation.accept','operation.return')
RETURNING *;
