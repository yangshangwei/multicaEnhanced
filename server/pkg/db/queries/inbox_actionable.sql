-- name: CountAccountWorkspaceInboxSummary :one
WITH eligible_items AS MATERIALIZED (
    SELECT i.id,
           i.workspace_id,
           i.recipient_type,
           i.recipient_id,
           i.type,
           i.issue_id,
           i.details,
           i.created_at,
           CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END::text AS group_kind,
           COALESCE(i.issue_id, i.id)::uuid AS group_id,
           CASE WHEN s.snoozed_until <= now() THEN false ELSE i.read END AS effective_read,
           iss.status AS issue_status,
           iss.creator_type AS issue_creator_type,
           iss.creator_id AS issue_creator_id,
           iss.assignee_type AS issue_assignee_type,
           iss.assignee_id AS issue_assignee_id,
           COALESCE(
               ist.category,
               CASE iss.status
                   WHEN 'waiting' THEN 'blocked'
                   WHEN 'human_review' THEN 'in_review'
                   WHEN 'review' THEN 'in_review'
                   WHEN 'qa' THEN 'in_review'
                   ELSE iss.status
               END,
               ''
           )::text AS status_category
    FROM inbox_item i
    JOIN member m
      ON m.workspace_id = i.workspace_id
     AND m.user_id = i.recipient_id
    LEFT JOIN inbox_snooze s
      ON s.workspace_id = i.workspace_id
     AND s.recipient_type = i.recipient_type
     AND s.recipient_id = i.recipient_id
     AND s.group_kind = CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END
     AND s.group_id = COALESCE(i.issue_id, i.id)
    LEFT JOIN issue iss
      ON iss.id = i.issue_id
     AND iss.workspace_id = i.workspace_id
    LEFT JOIN issue_status ist
      ON ist.workspace_id = iss.workspace_id
     AND ist.key = iss.status
    WHERE i.recipient_type = 'member'
      AND i.recipient_id = sqlc.arg(viewer_id)::uuid
      AND i.archived = false
      AND (s.snoozed_until IS NULL OR s.snoozed_until <= now())
      AND (i.issue_id IS NULL OR iss.id IS NOT NULL)
),
group_responsibility AS (
    SELECT workspace_id,
           group_kind,
           group_id,
           BOOL_OR(type IN ('mentioned', 'review_requested', 'fork_decision_required', 'agent_approval_required', 'issue_assigned'))::boolean AS has_responsible_type
    FROM eligible_items
    GROUP BY workspace_id, group_kind, group_id
),
representatives AS MATERIALIZED (
    SELECT DISTINCT ON (e.workspace_id, e.group_kind, e.group_id)
           e.id,
           e.workspace_id,
           e.recipient_type,
           e.recipient_id,
           e.type,
           e.issue_id,
           e.details,
           e.effective_read,
           e.issue_status,
           e.issue_creator_type,
           e.issue_creator_id,
           e.issue_assignee_type,
           e.issue_assignee_id,
           e.status_category,
           gr.has_responsible_type
    FROM eligible_items e
    JOIN group_responsibility gr
      ON gr.workspace_id = e.workspace_id
     AND gr.group_kind = e.group_kind
     AND gr.group_id = e.group_id
    ORDER BY e.workspace_id,
             e.group_kind,
             e.group_id,
             e.created_at DESC,
             e.id DESC
),
evaluated AS (
    SELECT r.workspace_id,
           r.issue_id,
           r.effective_read,
           CASE
               WHEN r.issue_id IS NULL AND pending_approval.id IS NOT NULL THEN 'approval'
               WHEN r.status_category IN ('done', 'cancelled') THEN ''
               WHEN r.type = 'quick_create_failed' THEN 'quick_create'
               WHEN r.issue_id IS NULL THEN ''
               WHEN pending_approval.id IS NOT NULL THEN 'approval'
               WHEN NOT (COALESCE(latest_task.status, '') IN ('queued', 'dispatched', 'waiting_local_directory', 'running'))
                    AND r.status_category = 'blocked'
                    AND resp.is_responsible THEN 'blocked'
               WHEN NOT (COALESCE(latest_task.status, '') IN ('queued', 'dispatched', 'waiting_local_directory', 'running'))
                    AND (
                        COALESCE(latest_task.status, '') = 'failed'
                        OR (COALESCE(latest_task.status, '') = '' AND r.type = 'task_failed')
                    )
                    AND resp.is_responsible THEN 'failed'
               WHEN COALESCE(pending_fork.candidate_count, 0) > 0
                    AND resp.is_responsible THEN 'fork_decision'
               WHEN pending_review.task_id IS NOT NULL
                    AND resp.is_responsible THEN 'code_review'
               ELSE ''
           END AS attention_reason
    FROM representatives r
    CROSS JOIN LATERAL (
        SELECT (
            r.has_responsible_type
            OR (
                r.issue_creator_id IS NOT NULL
                AND r.issue_creator_id = r.recipient_id
                AND COALESCE(NULLIF(r.issue_creator_type, ''), r.recipient_type) = r.recipient_type
            )
            OR (
                r.issue_assignee_id IS NOT NULL
                AND r.issue_assignee_id = r.recipient_id
                AND COALESCE(NULLIF(r.issue_assignee_type, ''), r.recipient_type) = r.recipient_type
            )
        ) AS is_responsible
    ) resp
    LEFT JOIN LATERAL (
        SELECT atq.status
        FROM agent_task_queue atq
        WHERE r.issue_id IS NOT NULL
          AND atq.issue_id = r.issue_id
          AND atq.status NOT IN ('cancelled', 'deferred')
        ORDER BY atq.created_at DESC, atq.id DESC
        LIMIT 1
    ) latest_task ON TRUE
    LEFT JOIN LATERAL (
        SELECT tcr.task_id
        FROM task_code_review tcr
        WHERE r.issue_id IS NOT NULL
          AND tcr.workspace_id = r.workspace_id
          AND tcr.issue_id = r.issue_id
          AND tcr.is_final = true
          AND tcr.total_files > 0
          AND tcr.unavailable_reason = ''
          AND tcr.review_status = 'pending'
        ORDER BY tcr.captured_at DESC, tcr.id DESC
        LIMIT 1
    ) pending_review ON TRUE
    LEFT JOIN LATERAL (
        SELECT COUNT(*)::int4 AS candidate_count
        FROM agent_task_queue atq
        WHERE r.issue_id IS NOT NULL
          AND atq.issue_id = r.issue_id
          AND atq.branch_adoption_state = 'candidate'
          AND atq.status = 'completed'
          AND atq.fork_root_task_id IS NOT NULL
    ) pending_fork ON TRUE
    LEFT JOIN LATERAL (
        SELECT aar.id
        FROM agent_approval_request aar
        JOIN agent a
          ON a.id = aar.agent_id
         AND a.workspace_id = aar.workspace_id
        JOIN member approver_m
          ON approver_m.workspace_id = aar.workspace_id
         AND approver_m.user_id = r.recipient_id
        WHERE aar.workspace_id = r.workspace_id
          AND aar.status = 'pending'
          AND r.recipient_type = 'member'
          AND (approver_m.role IN ('owner', 'admin') OR a.owner_id = r.recipient_id)
          AND (
              (r.issue_id IS NOT NULL AND aar.issue_id = r.issue_id)
              OR (
                  r.type = 'agent_approval_required'
                  AND aar.id = CASE
                      WHEN COALESCE(r.details->>'approval_id', '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                      THEN (r.details->>'approval_id')::uuid
                      ELSE NULL
                  END
              )
          )
        ORDER BY aar.created_at DESC, aar.id DESC
        LIMIT 1
    ) pending_approval ON TRUE
)
SELECT COUNT(*) FILTER (WHERE NOT effective_read)::bigint AS all_workspaces_unread_count,
       COUNT(*) FILTER (WHERE attention_reason <> '')::bigint AS all_workspaces_action_required_count,
       COUNT(*) FILTER (
           WHERE sqlc.narg(workspace_id)::uuid IS NOT NULL
             AND workspace_id = sqlc.narg(workspace_id)::uuid
             AND attention_reason <> ''
       )::bigint AS current_workspace_action_required_count,
       COALESCE(
           ARRAY_AGG(DISTINCT issue_id) FILTER (WHERE attention_reason <> '' AND issue_id IS NOT NULL),
           '{}'::uuid[]
       )::uuid[] AS action_required_issue_ids
FROM evaluated;

-- name: CountActionRequiredCollaborationNotifications :one
SELECT COUNT(DISTINCT n.issue_id)::bigint AS total_count,
       COUNT(DISTINCT n.issue_id) FILTER (
           WHERE NOT (n.issue_id = ANY(COALESCE(sqlc.arg(exclude_issue_ids)::uuid[], '{}'::uuid[])))
       )::bigint AS exclusive_count
FROM collaboration_notification n
JOIN issue i ON i.id = n.issue_id
LEFT JOIN issue_status ist
  ON ist.workspace_id = i.workspace_id
 AND ist.key = i.status
LEFT JOIN inbox_snooze s
  ON s.workspace_id = i.workspace_id
 AND s.recipient_type = 'member'
 AND s.recipient_id = n.recipient_user_id
 AND s.group_kind = 'issue'
 AND s.group_id = n.issue_id
WHERE n.recipient_user_id = sqlc.arg(recipient_id)::uuid
  AND n.archived_at IS NULL
  AND n.kind IN (
      'ai_failed',
      'ai_stopped',
      'stage_rollback_observed',
      'information_requested',
      'acceptance_submitted',
      'stage_proposal_created',
      'stage_proposal_revised'
  )
  AND (s.snoozed_until IS NULL OR s.snoozed_until <= now())
  AND COALESCE(
      NULLIF(LOWER(BTRIM(ist.category)), ''),
      CASE LOWER(BTRIM(COALESCE(i.status, '')))
          WHEN 'completed' THEN 'done'
          ELSE LOWER(BTRIM(COALESCE(i.status, '')))
      END
  ) NOT IN ('done', 'cancelled')
  AND (
      EXISTS (
          SELECT 1
          FROM issue_participant p
          WHERE p.issue_id = n.issue_id
            AND p.user_id = n.recipient_user_id
            AND p.revoked_at IS NULL
      )
      OR EXISTS (
          SELECT 1
          FROM member m
          WHERE m.workspace_id = i.workspace_id
            AND m.user_id = n.recipient_user_id
      )
  );

-- name: ListAccountActionableWorkspaceInbox :many
WITH eligible_items AS MATERIALIZED (
    SELECT i.id,
           i.workspace_id,
           i.type,
           i.created_at,
           CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END::text AS group_kind,
           COALESCE(i.issue_id, i.id)::uuid AS group_id,
           GREATEST(
               i.created_at,
               CASE WHEN s.snoozed_until <= now() THEN s.snoozed_until ELSE s.reminded_at END
           )::timestamptz AS attention_at
    FROM inbox_item i
    JOIN member m
      ON m.workspace_id = i.workspace_id
     AND m.user_id = i.recipient_id
    LEFT JOIN inbox_snooze s
      ON s.workspace_id = i.workspace_id
     AND s.recipient_type = i.recipient_type
     AND s.recipient_id = i.recipient_id
     AND s.group_kind = CASE WHEN i.issue_id IS NULL THEN 'item' ELSE 'issue' END
     AND s.group_id = COALESCE(i.issue_id, i.id)
    LEFT JOIN issue iss
      ON iss.id = i.issue_id
     AND iss.workspace_id = i.workspace_id
    WHERE i.recipient_type = 'member'
      AND i.recipient_id = sqlc.arg(viewer_id)::uuid
      AND i.archived = false
      AND (s.snoozed_until IS NULL OR s.snoozed_until <= now())
      AND (i.issue_id IS NULL OR iss.id IS NOT NULL)
),
group_responsibility AS (
    SELECT workspace_id,
           group_kind,
           group_id,
           BOOL_OR(type IN ('mentioned', 'review_requested', 'fork_decision_required', 'agent_approval_required', 'issue_assigned'))::boolean AS has_responsible_type
    FROM eligible_items
    GROUP BY workspace_id, group_kind, group_id
),
representatives AS MATERIALIZED (
    SELECT DISTINCT ON (e.workspace_id, e.group_kind, e.group_id)
           e.id,
           e.group_kind,
           e.group_id,
           e.attention_at,
           gr.has_responsible_type
    FROM eligible_items e
    JOIN group_responsibility gr
      ON gr.workspace_id = e.workspace_id
     AND gr.group_kind = e.group_kind
     AND gr.group_id = e.group_id
    ORDER BY e.workspace_id,
             e.group_kind,
             e.group_id,
             e.created_at DESC,
             e.id DESC
),
evaluated AS (
    SELECT i.*,
           iss.status AS issue_status,
           iss.priority AS issue_priority,
           iss.creator_type AS issue_creator_type,
           iss.creator_id AS issue_creator_id,
           iss.assignee_type AS issue_assignee_type,
           iss.assignee_id AS issue_assignee_id,
           COALESCE(latest_task.status, '')::text AS issue_latest_task_status,
           CASE WHEN NOT i.archived AND s.snoozed_until <= now() THEN false ELSE i.read END::boolean AS effective_read,
           CASE WHEN i.archived THEN NULL::timestamptz ELSE s.snoozed_until END::timestamptz AS snoozed_until,
           COALESCE(s.revision, 0)::bigint AS snooze_revision,
           CASE WHEN NOT i.archived AND s.snoozed_until <= now() THEN s.snoozed_until ELSE s.reminded_at END::timestamptz AS reminded_at,
           COALESCE(CASE WHEN NOT i.archived AND s.snoozed_until <= now() THEN 'due'::text ELSE s.reminder_reason END, '')::text AS reminder_reason,
           s.pinned_at,
           COALESCE(s.pin_revision, 0)::bigint AS pin_revision,
           COALESCE(CASE WHEN i.archived THEN ''::text ELSE s.note END, '')::text AS snooze_note,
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
           )::boolean AS triage_pending_for_me,
           w.name::text AS workspace_name,
           w.slug::text AS workspace_slug,
           rep.group_kind::text AS group_kind,
           rep.group_id::uuid AS group_id,
           rep.attention_at::timestamptz AS attention_at,
           tier.attention_reason::text AS attention_reason,
           CASE
               WHEN tier.attention_reason IN ('approval', 'quick_create', 'blocked', 'failed') THEN 'blocking'
               ELSE 'decision'
           END::text AS attention_kind
    FROM representatives rep
    JOIN inbox_item i ON i.id = rep.id
    JOIN workspace w ON w.id = i.workspace_id
    LEFT JOIN issue iss ON iss.id = i.issue_id
    LEFT JOIN issue_status ist
      ON ist.workspace_id = iss.workspace_id
     AND ist.key = iss.status
    LEFT JOIN inbox_snooze s
      ON s.workspace_id = i.workspace_id
     AND s.recipient_type = i.recipient_type
     AND s.recipient_id = i.recipient_id
     AND s.group_kind = rep.group_kind
     AND s.group_id = rep.group_id
    LEFT JOIN LATERAL (
        SELECT atq.status
        FROM agent_task_queue atq
        WHERE i.issue_id IS NOT NULL
          AND atq.issue_id = i.issue_id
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
    CROSS JOIN LATERAL (
        SELECT (
            rep.has_responsible_type
            OR (
                iss.creator_id IS NOT NULL
                AND iss.creator_id = i.recipient_id
                AND COALESCE(NULLIF(iss.creator_type, ''), i.recipient_type) = i.recipient_type
            )
            OR (
                iss.assignee_id IS NOT NULL
                AND iss.assignee_id = i.recipient_id
                AND COALESCE(NULLIF(iss.assignee_type, ''), i.recipient_type) = i.recipient_type
            )
        ) AS is_responsible,
        COALESCE(
            ist.category,
            CASE iss.status
                WHEN 'waiting' THEN 'blocked'
                WHEN 'human_review' THEN 'in_review'
                WHEN 'review' THEN 'in_review'
                WHEN 'qa' THEN 'in_review'
                ELSE iss.status
            END,
            ''
        )::text AS status_category
    ) ctx
    CROSS JOIN LATERAL (
        SELECT CASE
            WHEN i.issue_id IS NULL AND pending_approval.id IS NOT NULL THEN 'approval'
            WHEN ctx.status_category IN ('done', 'cancelled') THEN ''
            WHEN i.type = 'quick_create_failed' THEN 'quick_create'
            WHEN i.issue_id IS NULL THEN ''
            WHEN pending_approval.id IS NOT NULL THEN 'approval'
            WHEN NOT (COALESCE(latest_task.status, '') IN ('queued', 'dispatched', 'waiting_local_directory', 'running'))
                 AND ctx.status_category = 'blocked'
                 AND ctx.is_responsible THEN 'blocked'
            WHEN NOT (COALESCE(latest_task.status, '') IN ('queued', 'dispatched', 'waiting_local_directory', 'running'))
                 AND (
                     COALESCE(latest_task.status, '') = 'failed'
                     OR (COALESCE(latest_task.status, '') = '' AND i.type = 'task_failed')
                 )
                 AND ctx.is_responsible THEN 'failed'
            WHEN COALESCE(pending_fork.candidate_count, 0) > 0
                 AND ctx.is_responsible THEN 'fork_decision'
            WHEN pending_review.task_id IS NOT NULL
                 AND ctx.is_responsible THEN 'code_review'
            ELSE ''
        END AS attention_reason
    ) tier
)
SELECT *
FROM evaluated
WHERE attention_reason <> ''
ORDER BY (pinned_at IS NOT NULL) DESC,
         pinned_at DESC NULLS LAST,
         (attention_kind = 'blocking') DESC,
         attention_at DESC,
         id DESC
LIMIT 200;

-- name: ListAccountActionableCollaborationNotifications :many
WITH eligible AS MATERIALIZED (
    SELECT n.id,
           n.issue_id,
           n.kind,
           n.created_at,
           n.read_at,
           COALESCE(i.title, '')::text AS issue_title,
           COALESCE(i.status, '')::text AS issue_status,
           COALESCE(w.name, '')::text AS workspace_name,
           i.workspace_id AS workspace_id,
           s.pinned_at AS pinned_at,
           COALESCE(s.pin_revision, 0)::bigint AS pin_revision,
           CASE WHEN s.snoozed_until > now() THEN s.snoozed_until END::timestamptz AS snoozed_until,
           COALESCE(s.revision, 0)::bigint AS snooze_revision,
           COALESCE(s.note, '')::text AS snooze_note
    FROM collaboration_notification n
    JOIN issue i ON i.id = n.issue_id
    LEFT JOIN issue_status ist
      ON ist.workspace_id = i.workspace_id
     AND ist.key = i.status
    LEFT JOIN workspace w ON w.id = i.workspace_id
    LEFT JOIN inbox_snooze s
      ON s.workspace_id = i.workspace_id
     AND s.recipient_type = 'member'
     AND s.recipient_id = n.recipient_user_id
     AND s.group_kind = 'issue'
     AND s.group_id = n.issue_id
    WHERE n.recipient_user_id = sqlc.arg(recipient_id)::uuid
      AND n.archived_at IS NULL
      AND n.kind <> 'removed'
      AND (s.snoozed_until IS NULL OR s.snoozed_until <= now())
      AND NOT (n.issue_id = ANY(COALESCE(sqlc.arg(exclude_issue_ids)::uuid[], '{}'::uuid[])))
      AND COALESCE(
          NULLIF(LOWER(BTRIM(ist.category)), ''),
          CASE LOWER(BTRIM(COALESCE(i.status, '')))
              WHEN 'completed' THEN 'done'
              ELSE LOWER(BTRIM(COALESCE(i.status, '')))
          END
      ) NOT IN ('done', 'cancelled')
      AND (
          EXISTS (
              SELECT 1
              FROM issue_participant p
              WHERE p.issue_id = n.issue_id
                AND p.user_id = n.recipient_user_id
                AND p.revoked_at IS NULL
          )
          OR EXISTS (
              SELECT 1
              FROM member m
              WHERE m.workspace_id = i.workspace_id
                AND m.user_id = n.recipient_user_id
          )
      )
),
issue_summary AS (
    SELECT e.issue_id,
           COUNT(*)::bigint AS notification_count,
           COUNT(*) FILTER (WHERE e.read_at IS NULL)::bigint AS unread_count,
           BOOL_OR(e.kind IN ('ai_failed', 'ai_stopped', 'stage_rollback_observed'))::boolean AS has_blocking,
           (ARRAY_AGG(
               CASE e.kind
                   WHEN 'ai_failed' THEN 'ai_failed'
                   WHEN 'ai_stopped' THEN 'ai_stopped'
                   WHEN 'stage_rollback_observed' THEN 'stage_rollback_observed'
                   WHEN 'information_requested' THEN 'information_requested'
                   WHEN 'acceptance_submitted' THEN 'acceptance_submitted'
                   WHEN 'stage_proposal_created' THEN 'stage_proposal'
                   WHEN 'stage_proposal_revised' THEN 'stage_proposal'
                   ELSE NULL
               END
               ORDER BY
                   CASE WHEN e.kind IN ('ai_failed', 'ai_stopped', 'stage_rollback_observed') THEN 0 ELSE 1 END,
                   e.created_at DESC,
                   e.id DESC
           ) FILTER (WHERE e.kind IN (
               'ai_failed',
               'ai_stopped',
               'stage_rollback_observed',
               'information_requested',
               'acceptance_submitted',
               'stage_proposal_created',
               'stage_proposal_revised'
           )))[1]::text AS attention_reason
    FROM eligible e
    GROUP BY e.issue_id
    HAVING BOOL_OR(e.kind IN (
        'ai_failed',
        'ai_stopped',
        'stage_rollback_observed',
        'information_requested',
        'acceptance_submitted',
        'stage_proposal_created',
        'stage_proposal_revised'
    ))
),
latest_per_issue AS (
    SELECT DISTINCT ON (e.issue_id)
           e.id,
           e.issue_id,
           e.issue_title,
           e.issue_status,
           e.workspace_name,
           e.workspace_id,
           e.pinned_at,
           e.pin_revision,
           e.snoozed_until,
           e.snooze_revision,
           e.snooze_note,
           s.notification_count,
           s.unread_count,
           s.has_blocking,
           s.attention_reason
    FROM eligible e
    JOIN issue_summary s ON s.issue_id = e.issue_id
    ORDER BY e.issue_id, e.created_at DESC, e.id DESC
)
SELECT sqlc.embed(n),
       l.issue_title::text AS issue_title,
       l.issue_status::text AS issue_status,
       l.workspace_name::text AS workspace_name,
       l.workspace_id AS workspace_id,
       l.pinned_at AS pinned_at,
       l.pin_revision::bigint AS pin_revision,
       l.snoozed_until AS snoozed_until,
       l.snooze_revision::bigint AS snooze_revision,
       l.snooze_note::text AS snooze_note,
       l.unread_count::bigint AS unread_count,
       l.notification_count::bigint AS notification_count,
       CASE WHEN l.has_blocking THEN 'blocking' ELSE 'decision' END::text AS attention_kind,
       l.attention_reason::text AS attention_reason
FROM latest_per_issue l
JOIN collaboration_notification n ON n.id = l.id
ORDER BY (l.pinned_at IS NOT NULL) DESC,
         l.pinned_at DESC NULLS LAST,
         l.has_blocking DESC,
         n.created_at DESC,
         n.id DESC
LIMIT 200;
