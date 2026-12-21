CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_owner_folder
    ON knowledge_document (owner_user_id, folder_id);
