CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_search_trgm
    ON knowledge_document USING gin (
        LOWER(coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(content, '')) gin_trgm_ops
    );
