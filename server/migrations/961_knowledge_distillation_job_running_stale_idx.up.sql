CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_distillation_job_running_stale
    ON knowledge_distillation_job (updated_at)
    WHERE status = 'running';
