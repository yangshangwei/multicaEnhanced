CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_owner_active_folder
    ON knowledge_document (owner_user_id, folder_id)
    WHERE status = 'active' AND folder_id IS NOT NULL;
