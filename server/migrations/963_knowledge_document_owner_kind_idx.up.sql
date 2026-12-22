CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_owner_kind
    ON knowledge_document (owner_user_id, kind, status, updated_at DESC);
