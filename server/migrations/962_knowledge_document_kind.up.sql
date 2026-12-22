ALTER TABLE knowledge_document
    ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'note'
    CHECK (kind IN ('note', 'card', 'memory'));
