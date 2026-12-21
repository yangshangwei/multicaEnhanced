CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_folder_owner_parent
    ON knowledge_folder (owner_user_id, parent_id, position, created_at);
