CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_knowledge_distillation_job_auto_dedupe
    ON knowledge_distillation_job (owner_user_id, source_type, source_ref_id, source_fingerprint)
    WHERE trigger_mode = 'auto' AND source_fingerprint <> '';
