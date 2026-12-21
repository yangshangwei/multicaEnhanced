-- name: GetInboxEntrySummary :one
WITH representatives AS MATERIALIZED (
 SELECT DISTINCT ON (CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END,COALESCE(i.issue_id,i.id))
  i.id, CASE WHEN s.snoozed_until<=now() THEN false ELSE i.read END AS effective_read,
  GREATEST(i.created_at,CASE WHEN s.snoozed_until<=now() THEN s.snoozed_until ELSE s.reminded_at END) AS attention_at
 FROM inbox_item i
 LEFT JOIN inbox_snooze s ON s.workspace_id=i.workspace_id AND s.recipient_type=i.recipient_type AND s.recipient_id=i.recipient_id
  AND s.group_kind=CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END AND s.group_id=COALESCE(i.issue_id,i.id)
 LEFT JOIN issue iss ON iss.id=i.issue_id AND iss.workspace_id=i.workspace_id
 WHERE i.workspace_id=sqlc.arg(workspace_id)::uuid AND i.recipient_type='member' AND i.recipient_id=sqlc.arg(viewer_id)::uuid
  AND i.archived=false AND (s.snoozed_until IS NULL OR s.snoozed_until<=now()) AND (i.issue_id IS NULL OR iss.id IS NOT NULL)
 ORDER BY CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END,COALESCE(i.issue_id,i.id),i.created_at DESC,i.id DESC
)
SELECT count(*)::bigint AS active_count,count(*) FILTER (WHERE NOT effective_read)::bigint AS unread_count,
 (SELECT id FROM representatives WHERE NOT effective_read ORDER BY attention_at,id LIMIT 1)::uuid AS oldest_unread_id,
 (SELECT id FROM representatives ORDER BY attention_at DESC,id DESC LIMIT 1)::uuid AS newest_active_id
FROM representatives;

-- name: InboxEntryClock :one
SELECT now()::timestamptz;

-- name: GetInboxEntryItem :one
SELECT i.*,
       iss.status AS issue_status,
       iss.priority AS issue_priority,
       iss.creator_type AS issue_creator_type,
       iss.creator_id AS issue_creator_id,
       iss.assignee_type AS issue_assignee_type,
       iss.assignee_id AS issue_assignee_id,
       COALESCE(latest_task.status, '')::text AS issue_latest_task_status,
       CASE WHEN NOT i.archived AND s.snoozed_until<=now() THEN false ELSE i.read END::boolean AS effective_read,
       CASE WHEN i.archived THEN NULL::timestamptz ELSE s.snoozed_until END::timestamptz AS snoozed_until,
       COALESCE(s.revision,0)::bigint AS snooze_revision,
       CASE WHEN NOT i.archived AND s.snoozed_until<=now() THEN s.snoozed_until ELSE s.reminded_at END::timestamptz AS reminded_at,
       COALESCE(CASE WHEN NOT i.archived AND s.snoozed_until<=now() THEN 'due'::text ELSE s.reminder_reason END,'')::text AS reminder_reason,
       s.pinned_at,
       COALESCE(s.pin_revision,0)::bigint AS pin_revision,
       COALESCE(CASE WHEN i.archived THEN ''::text ELSE s.note END,'')::text AS snooze_note,
       pending_review.task_id AS pending_code_review_task_id,
       COALESCE(pending_review.total_files, 0)::int4 AS pending_code_review_files,
       COALESCE(pending_review.total_additions, 0)::int4 AS pending_code_review_additions,
       COALESCE(pending_review.total_deletions, 0)::int4 AS pending_code_review_deletions,
       COALESCE(pending_fork.candidate_count, 0)::int4 AS pending_fork_candidate_count,
       pending_fork.fork_root_task_id AS pending_fork_root_task_id,
       pending_approval.id AS pending_approval_id,
       COALESCE(pending_approval.risk_class, '')::text AS pending_approval_risk_class,
       COALESCE(pending_approval.summary, '')::text AS pending_approval_summary,
       COALESCE(
           i.recipient_type = 'member'
           AND i.issue_id IS NOT NULL
           AND iss.admission_status = 'pending'
           AND EXISTS (
               SELECT 1
               FROM issue_triage t
               WHERE t.workspace_id = i.workspace_id
                 AND t.issue_id = i.issue_id
                 AND t.reviewer_id = i.recipient_id
           ),
           false
       )::boolean AS triage_pending_for_me
FROM inbox_item i
LEFT JOIN issue iss ON iss.id = i.issue_id
LEFT JOIN LATERAL (
    SELECT atq.status
    FROM agent_task_queue atq
    WHERE atq.issue_id = i.issue_id
      AND atq.status NOT IN ('cancelled', 'deferred')
    ORDER BY atq.created_at DESC, atq.id DESC
    LIMIT 1
) latest_task ON TRUE
LEFT JOIN LATERAL (
    SELECT tcr.task_id,
           tcr.total_files,
           tcr.total_additions,
           tcr.total_deletions
    FROM task_code_review tcr
    WHERE i.issue_id IS NOT NULL
      AND tcr.workspace_id = i.workspace_id
      AND tcr.issue_id = i.issue_id
      AND tcr.is_final = true
      AND tcr.total_files > 0
      AND tcr.unavailable_reason = ''
      AND tcr.review_status = 'pending'
    ORDER BY tcr.captured_at DESC, tcr.id DESC
    LIMIT 1
) pending_review ON TRUE
LEFT JOIN LATERAL (
    SELECT COUNT(*)::int4 AS candidate_count,
           ((ARRAY_AGG(atq.fork_root_task_id ORDER BY atq.created_at DESC, atq.id DESC)
             FILTER (WHERE atq.fork_root_task_id IS NOT NULL))[1])::uuid AS fork_root_task_id
    FROM agent_task_queue atq
    WHERE i.issue_id IS NOT NULL
      AND atq.issue_id = i.issue_id
      AND atq.branch_adoption_state = 'candidate'
      AND atq.status = 'completed'
      AND atq.fork_root_task_id IS NOT NULL
) pending_fork ON TRUE
LEFT JOIN LATERAL (
    SELECT aar.id,
           aar.risk_class,
           aar.summary
    FROM agent_approval_request aar
    JOIN agent a
      ON a.id = aar.agent_id
     AND a.workspace_id = aar.workspace_id
    JOIN member approver_m
      ON approver_m.workspace_id = aar.workspace_id
     AND approver_m.user_id = i.recipient_id
    WHERE aar.workspace_id = i.workspace_id
      AND aar.status = 'pending'
      AND i.recipient_type = 'member'
      AND (approver_m.role IN ('owner', 'admin') OR a.owner_id = i.recipient_id)
      AND (
          (i.issue_id IS NOT NULL AND aar.issue_id = i.issue_id)
          OR (
              i.type = 'agent_approval_required'
              AND aar.id = CASE
                  WHEN COALESCE(i.details->>'approval_id', '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                  THEN (i.details->>'approval_id')::uuid
                  ELSE NULL
              END
          )
      )
    ORDER BY aar.created_at DESC, aar.id DESC
    LIMIT 1
) pending_approval ON TRUE
LEFT JOIN inbox_snooze s ON s.workspace_id=i.workspace_id
  AND s.recipient_type=i.recipient_type AND s.recipient_id=i.recipient_id
  AND s.group_kind=CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END
  AND s.group_id=COALESCE(i.issue_id,i.id)
WHERE i.id = sqlc.arg(item_id)::uuid AND i.workspace_id = sqlc.arg(workspace_id)::uuid AND i.recipient_type = 'member' AND i.recipient_id = sqlc.arg(viewer_id)::uuid AND i.archived = false
  AND (s.snoozed_until IS NULL OR s.snoozed_until<=now())
  AND (i.issue_id IS NULL OR iss.id IS NOT NULL)
ORDER BY GREATEST(COALESCE(s.reminded_at,s.snoozed_until,i.created_at),i.created_at) DESC, i.created_at DESC, i.id DESC;
