-- name: ListKnowledgeFoldersByOwner :many
SELECT * FROM knowledge_folder
WHERE owner_user_id = $1
ORDER BY position ASC, created_at ASC, id ASC;

-- name: ListKnowledgeFoldersByOwnerForUpdate :many
SELECT * FROM knowledge_folder
WHERE owner_user_id = $1
ORDER BY id ASC
FOR UPDATE;

-- name: GetKnowledgeFolderByIDAndOwner :one
SELECT * FROM knowledge_folder
WHERE id = $1 AND owner_user_id = $2;

-- name: GetKnowledgeFolderByIDAndOwnerForUpdate :one
SELECT * FROM knowledge_folder
WHERE id = $1 AND owner_user_id = $2
FOR UPDATE;

-- name: CreateKnowledgeFolder :one
INSERT INTO knowledge_folder (owner_user_id, parent_id, name, description, position)
VALUES ($1, $2, $3, $4, $5)
RETURNING *;

-- name: UpdateKnowledgeFolder :one
UPDATE knowledge_folder
SET parent_id = $3,
    name = $4,
    description = $5,
    position = $6,
    updated_at = now()
WHERE id = $1 AND owner_user_id = $2
RETURNING *;

-- name: CountActiveKnowledgeDocumentsByFolder :many
SELECT folder_id, count(*)::bigint AS doc_count
FROM knowledge_document
WHERE owner_user_id = $1
  AND status = 'active'
  AND folder_id IS NOT NULL
GROUP BY folder_id;

-- name: ReparentKnowledgeFolderChildren :exec
UPDATE knowledge_folder
SET parent_id = $3,
    updated_at = now()
WHERE owner_user_id = $1 AND parent_id = $2;

-- name: ReparentKnowledgeDocumentsFolder :exec
UPDATE knowledge_document
SET folder_id = $3,
    updated_at = now()
WHERE owner_user_id = $1 AND folder_id = $2;

-- name: DeleteKnowledgeFolder :execrows
DELETE FROM knowledge_folder
WHERE id = $1 AND owner_user_id = $2;

-- name: GetKnowledgeDocumentByIDAndOwner :one
SELECT * FROM knowledge_document
WHERE id = $1 AND owner_user_id = $2;

-- name: GetKnowledgeDocumentByIDAndOwnerForUpdate :one
SELECT * FROM knowledge_document
WHERE id = $1 AND owner_user_id = $2
FOR UPDATE;

-- name: ListActiveKnowledgeDocumentsByIDsAndOwner :many
SELECT * FROM knowledge_document
WHERE owner_user_id = $1
  AND status = 'active'
  AND id = ANY(sqlc.arg(ids)::uuid[])
ORDER BY updated_at DESC;

-- name: ListKnowledgeDocumentsByOwner :many
SELECT * FROM knowledge_document
WHERE owner_user_id = sqlc.arg(owner_user_id)
  AND (sqlc.arg(status)::text = '' OR status = sqlc.arg(status)::text)
  AND (sqlc.arg(kind)::text = '' OR kind = sqlc.arg(kind)::text)
  AND (
    (sqlc.arg(unfiled_only)::boolean AND folder_id IS NULL)
    OR (NOT sqlc.arg(unfiled_only)::boolean AND (sqlc.narg(folder_id)::uuid IS NULL OR folder_id = sqlc.narg(folder_id)::uuid))
  )
  AND (NOT sqlc.arg(global_only)::boolean OR source_workspace_id IS NULL)
  AND (sqlc.narg(source_workspace_id)::uuid IS NULL OR source_workspace_id = sqlc.narg(source_workspace_id)::uuid)
  AND (sqlc.arg(tag)::text = '' OR tags @> ARRAY[sqlc.arg(tag)::text])
ORDER BY updated_at DESC, id DESC
LIMIT sqlc.arg(page_limit)
OFFSET sqlc.arg(page_offset);

-- name: ListKnowledgeDocumentCatalogByOwner :many
SELECT
  id,
  owner_user_id,
  folder_id,
  kind,
  title,
  summary,
  tags,
  status,
  origin,
  source_type,
  source_workspace_id,
  source_ref_id,
  source_title,
  suggested_action,
  suggested_target_doc_id,
  distillation_reason,
  created_at,
  updated_at,
  published_at
FROM knowledge_document
WHERE owner_user_id = sqlc.arg(owner_user_id)
  AND (sqlc.arg(status)::text = '' OR status = sqlc.arg(status)::text)
  AND (sqlc.arg(kind)::text = '' OR kind = sqlc.arg(kind)::text)
  AND (
    (sqlc.arg(unfiled_only)::boolean AND folder_id IS NULL)
    OR (NOT sqlc.arg(unfiled_only)::boolean AND (sqlc.narg(folder_id)::uuid IS NULL OR folder_id = sqlc.narg(folder_id)::uuid))
  )
  AND (NOT sqlc.arg(global_only)::boolean OR source_workspace_id IS NULL)
  AND (sqlc.narg(source_workspace_id)::uuid IS NULL OR source_workspace_id = sqlc.narg(source_workspace_id)::uuid)
  AND (sqlc.arg(tag)::text = '' OR tags @> ARRAY[sqlc.arg(tag)::text])
ORDER BY updated_at DESC, id DESC
LIMIT sqlc.arg(page_limit)
OFFSET sqlc.arg(page_offset);

-- name: SearchKnowledgeDocumentsByOwner :many
-- Kept separate from ListKnowledgeDocumentsByOwner without a `query = '' OR`
-- branch or correlated SubPlan so PostgreSQL plans a BitmapOr across
-- idx_knowledge_document_search_trgm (pg_trgm) and idx_knowledge_document_tags_gin.
SELECT * FROM knowledge_document
WHERE owner_user_id = sqlc.arg(owner_user_id)
  AND (sqlc.arg(status)::text = '' OR status = sqlc.arg(status)::text)
  AND (sqlc.arg(kind)::text = '' OR kind = sqlc.arg(kind)::text)
  AND (
    (sqlc.arg(unfiled_only)::boolean AND folder_id IS NULL)
    OR (NOT sqlc.arg(unfiled_only)::boolean AND (sqlc.narg(folder_id)::uuid IS NULL OR folder_id = sqlc.narg(folder_id)::uuid))
  )
  AND (NOT sqlc.arg(global_only)::boolean OR source_workspace_id IS NULL)
  AND (sqlc.narg(source_workspace_id)::uuid IS NULL OR source_workspace_id = sqlc.narg(source_workspace_id)::uuid)
  AND (sqlc.arg(tag)::text = '' OR tags @> ARRAY[sqlc.arg(tag)::text])
  AND (
    LOWER(coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(content, ''))
      LIKE sqlc.arg(like_pattern)::text ESCAPE '\'
    OR tags @> ARRAY[sqlc.arg(lower_query)::text]
  )
ORDER BY
  CASE
    WHEN LOWER(title) LIKE sqlc.arg(like_pattern)::text ESCAPE '\' THEN 0
    WHEN tags @> ARRAY[sqlc.arg(lower_query)::text] THEN 1
    WHEN LOWER(summary) LIKE sqlc.arg(like_pattern)::text ESCAPE '\' THEN 2
    ELSE 3
  END ASC,
  updated_at DESC,
  id DESC
LIMIT sqlc.arg(page_limit)
OFFSET sqlc.arg(page_offset);

-- name: SearchKnowledgeDocumentCatalogByOwner :many
SELECT
  id,
  owner_user_id,
  folder_id,
  kind,
  title,
  summary,
  tags,
  status,
  origin,
  source_type,
  source_workspace_id,
  source_ref_id,
  source_title,
  suggested_action,
  suggested_target_doc_id,
  distillation_reason,
  created_at,
  updated_at,
  published_at
FROM knowledge_document
WHERE owner_user_id = sqlc.arg(owner_user_id)
  AND (sqlc.arg(status)::text = '' OR status = sqlc.arg(status)::text)
  AND (sqlc.arg(kind)::text = '' OR kind = sqlc.arg(kind)::text)
  AND (
    (sqlc.arg(unfiled_only)::boolean AND folder_id IS NULL)
    OR (NOT sqlc.arg(unfiled_only)::boolean AND (sqlc.narg(folder_id)::uuid IS NULL OR folder_id = sqlc.narg(folder_id)::uuid))
  )
  AND (NOT sqlc.arg(global_only)::boolean OR source_workspace_id IS NULL)
  AND (sqlc.narg(source_workspace_id)::uuid IS NULL OR source_workspace_id = sqlc.narg(source_workspace_id)::uuid)
  AND (sqlc.arg(tag)::text = '' OR tags @> ARRAY[sqlc.arg(tag)::text])
  AND (
    LOWER(coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(content, ''))
      LIKE sqlc.arg(like_pattern)::text ESCAPE '\'
    OR tags @> ARRAY[sqlc.arg(lower_query)::text]
  )
ORDER BY
  CASE
    WHEN LOWER(title) LIKE sqlc.arg(like_pattern)::text ESCAPE '\' THEN 0
    WHEN tags @> ARRAY[sqlc.arg(lower_query)::text] THEN 1
    WHEN LOWER(summary) LIKE sqlc.arg(like_pattern)::text ESCAPE '\' THEN 2
    ELSE 3
  END ASC,
  updated_at DESC,
  id DESC
LIMIT sqlc.arg(page_limit)
OFFSET sqlc.arg(page_offset);

-- name: ListActiveKnowledgeCatalogByOwner :many
SELECT id, folder_id, kind, title, summary, tags, updated_at
FROM knowledge_document
WHERE owner_user_id = $1 AND status = 'active'
ORDER BY updated_at DESC
LIMIT $2;

-- name: MatchSuggestedKnowledgeCatalogByOwner :many
-- PostgreSQL's LIKE uses backslash as the default escape character, so
-- pre-escaped patterns in like_patterns match literals safely via pg_trgm.
SELECT id, kind, title, summary, tags, updated_at
FROM knowledge_document
WHERE owner_user_id = sqlc.arg(owner_user_id)
  AND status = 'active'
  AND NOT (id = ANY(sqlc.arg(exclude_ids)::uuid[]))
  AND (
    tags && sqlc.arg(query_tokens)::text[]
    OR LOWER(coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(content, ''))
       LIKE ANY(sqlc.arg(like_patterns)::text[])
  )
ORDER BY updated_at DESC, id DESC
LIMIT sqlc.arg(page_limit);

-- name: CountKnowledgeDocumentsByOwnerStatus :many
SELECT status, count(*)::bigint AS doc_count
FROM knowledge_document
WHERE owner_user_id = $1
GROUP BY status;

-- name: CountKnowledgeDistillationJobsByOwnerStatus :many
SELECT status, count(*)::bigint AS job_count
FROM knowledge_distillation_job
WHERE owner_user_id = $1
  AND status IN ('queued', 'running', 'failed')
GROUP BY status;

-- name: ListKnowledgeTagsByOwner :many
SELECT tag_val::text AS tag, count(*)::bigint AS doc_count
FROM knowledge_document,
     LATERAL unnest(tags) AS tag_val
WHERE owner_user_id = $1
  AND ($2::text = '' OR status = $2::text)
GROUP BY tag_val
ORDER BY doc_count DESC, tag_val ASC;

-- name: CreateKnowledgeDocument :one
INSERT INTO knowledge_document (
    owner_user_id,
    folder_id,
    kind,
    title,
    summary,
    content,
    tags,
    status,
    origin,
    source_type,
    source_workspace_id,
    source_ref_id,
    source_title,
    suggested_action,
    suggested_target_doc_id,
    distillation_reason,
    published_at
)
VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
)
RETURNING *;

-- name: UpdateKnowledgeDocument :one
UPDATE knowledge_document
SET folder_id = $3,
    kind = $4,
    title = $5,
    summary = $6,
    content = $7,
    tags = $8,
    updated_at = now()
WHERE id = $1 AND owner_user_id = $2
RETURNING *;

-- name: UpdateKnowledgeDocumentWithStatus :one
UPDATE knowledge_document
SET folder_id = $3,
    kind = $4,
    title = $5,
    summary = $6,
    content = $7,
    tags = $8,
    status = $9,
    suggested_action = CASE WHEN status = 'draft' AND $9 = 'active' THEN 'create' ELSE suggested_action END,
    suggested_target_doc_id = CASE WHEN status = 'draft' AND $9 = 'active' THEN NULL ELSE suggested_target_doc_id END,
    published_at = CASE WHEN status = 'draft' AND $9 = 'active' THEN coalesce(published_at, now()) ELSE published_at END,
    updated_at = now()
WHERE id = $1 AND owner_user_id = $2
RETURNING *;

-- name: PublishKnowledgeDocument :one
UPDATE knowledge_document
SET folder_id = $3,
    kind = $4,
    title = $5,
    summary = $6,
    content = $7,
    tags = $8,
    status = 'active',
    suggested_action = 'create',
    suggested_target_doc_id = NULL,
    published_at = coalesce(published_at, now()),
    updated_at = now()
WHERE id = $1 AND owner_user_id = $2
RETURNING *;

-- name: UpdateKnowledgeDocumentStatus :one
UPDATE knowledge_document
SET status = $3,
    updated_at = now()
WHERE id = $1 AND owner_user_id = $2
RETURNING *;

-- name: ClearKnowledgeDocumentSuggestedTarget :exec
UPDATE knowledge_document
SET suggested_target_doc_id = NULL,
    suggested_action = 'create',
    updated_at = now()
WHERE owner_user_id = $1 AND suggested_target_doc_id = $2;

-- name: DeleteKnowledgeDocument :execrows
DELETE FROM knowledge_document
WHERE id = $1 AND owner_user_id = $2;

-- name: EnqueueKnowledgeDistillationJob :one
INSERT INTO knowledge_distillation_job (
    owner_user_id,
    source_type,
    source_workspace_id,
    source_ref_id,
    source_fingerprint,
    source_message_count,
    trigger_mode,
    status
)
VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued')
ON CONFLICT (owner_user_id, source_type, source_ref_id, source_fingerprint)
WHERE trigger_mode = 'auto' AND source_fingerprint <> ''
DO NOTHING
RETURNING *;

-- name: GetLatestKnowledgeDistillationJobBySource :one
SELECT * FROM knowledge_distillation_job
WHERE owner_user_id = $1
  AND source_type = $2
  AND source_ref_id = $3
ORDER BY created_at DESC
LIMIT 1;

-- name: ClaimNextKnowledgeDistillationJob :one
WITH next_job AS (
    SELECT id
    FROM knowledge_distillation_job
    WHERE status = 'queued'
    ORDER BY created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
)
UPDATE knowledge_distillation_job j
SET status = 'running',
    updated_at = now()
FROM next_job
WHERE j.id = next_job.id
RETURNING j.*;

-- name: CompleteKnowledgeDistillationJob :one
UPDATE knowledge_distillation_job
SET status = $2,
    result_document_id = $3,
    error_code = $4,
    updated_at = now(),
    completed_at = now()
WHERE id = $1
RETURNING *;

-- name: RequeueStaleKnowledgeDistillationJobs :execrows
UPDATE knowledge_distillation_job
SET status = 'queued',
    updated_at = now()
WHERE status = 'running'
  AND updated_at < $1;

-- name: ListKnowledgeDistillationJobsByOwner :many
SELECT * FROM knowledge_distillation_job
WHERE owner_user_id = sqlc.arg(owner_user_id)
  AND (sqlc.arg(status)::text = '' OR status = sqlc.arg(status)::text)
ORDER BY created_at DESC, id DESC
LIMIT sqlc.arg(page_limit)
OFFSET sqlc.arg(page_offset);

-- name: GetKnowledgeDistillationJobByIDAndOwner :one
SELECT * FROM knowledge_distillation_job
WHERE id = $1 AND owner_user_id = $2;

-- name: RetryKnowledgeDistillationJob :one
UPDATE knowledge_distillation_job
SET status = 'queued',
    error_code = '',
    result_document_id = NULL,
    completed_at = NULL,
    updated_at = now()
WHERE id = $1
  AND owner_user_id = $2
  AND status IN ('failed', 'skipped')
RETURNING *;
