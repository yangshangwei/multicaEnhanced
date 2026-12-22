CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_distillation_job_owner_status_created
    ON knowledge_distillation_job (owner_user_id, status, created_at DESC, id DESC);
