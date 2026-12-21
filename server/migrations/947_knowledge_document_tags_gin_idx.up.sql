CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_tags_gin
    ON knowledge_document USING GIN (tags);
