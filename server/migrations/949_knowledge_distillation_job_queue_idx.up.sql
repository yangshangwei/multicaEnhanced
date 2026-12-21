CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_distillation_job_queue
    ON knowledge_distillation_job (status, created_at)
    WHERE status = 'queued';
