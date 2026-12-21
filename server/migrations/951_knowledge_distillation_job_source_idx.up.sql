CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_distillation_job_source
    ON knowledge_distillation_job (owner_user_id, source_type, source_ref_id, created_at DESC);
