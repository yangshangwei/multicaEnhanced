CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_suggested_target
    ON knowledge_document (owner_user_id, suggested_target_doc_id)
    WHERE suggested_target_doc_id IS NOT NULL;
