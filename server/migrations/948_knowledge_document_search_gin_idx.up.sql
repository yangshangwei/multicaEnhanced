CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_document_search_gin
    ON knowledge_document USING GIN (
        to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(content, ''))
    );
