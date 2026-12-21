CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_owner_status_updated
    ON knowledge_document (owner_user_id, status, updated_at DESC);
