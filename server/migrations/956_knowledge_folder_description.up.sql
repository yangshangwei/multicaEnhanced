ALTER TABLE knowledge_folder
    ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT ''
    CHECK (char_length(description) <= 500);
