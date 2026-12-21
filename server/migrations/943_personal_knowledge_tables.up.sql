-- Personal cross-workspace knowledge base tables (account-scoped by owner_user_id).
--
-- No foreign keys: ownership, folder lineage, and merge targets are validated
-- and cleaned up explicitly in application transactions.

CREATE TABLE IF NOT EXISTS knowledge_folder (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL,
    parent_id uuid,
    name text NOT NULL CHECK (char_length(btrim(name)) > 0 AND char_length(name) <= 120),
    position integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS knowledge_document (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL,
    folder_id uuid,
    title text NOT NULL CHECK (char_length(btrim(title)) > 0 AND char_length(title) <= 240),
    summary text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 1000),
    content text NOT NULL DEFAULT '' CHECK (octet_length(content) <= 131072),
    tags text[] NOT NULL DEFAULT '{}'::text[],
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'archived')),
    origin text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'distill_manual', 'distill_auto')),
    source_type text NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'chat', 'issue', 'code_review')),
    source_workspace_id uuid,
    source_ref_id uuid,
    source_title text NOT NULL DEFAULT '' CHECK (char_length(source_title) <= 240),
    suggested_action text NOT NULL DEFAULT 'create' CHECK (suggested_action IN ('create', 'merge')),
    suggested_target_doc_id uuid,
    distillation_reason text NOT NULL DEFAULT '' CHECK (char_length(distillation_reason) <= 1000),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz
);

CREATE TABLE IF NOT EXISTS knowledge_distillation_job (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL,
    source_type text NOT NULL CHECK (source_type IN ('chat', 'issue', 'code_review')),
    source_workspace_id uuid NOT NULL,
    source_ref_id uuid NOT NULL,
    source_fingerprint text NOT NULL DEFAULT '' CHECK (char_length(source_fingerprint) <= 128),
    source_message_count integer NOT NULL DEFAULT 0,
    trigger_mode text NOT NULL DEFAULT 'auto' CHECK (trigger_mode IN ('auto', 'manual')),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'skipped', 'failed')),
    result_document_id uuid,
    error_code text NOT NULL DEFAULT '' CHECK (char_length(error_code) <= 120),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
);
