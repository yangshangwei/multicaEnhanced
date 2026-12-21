CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_task_checkpoint_task_seq
    ON task_checkpoint (task_id, seq);
