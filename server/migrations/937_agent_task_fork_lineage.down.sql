ALTER TABLE agent_task_queue
    DROP COLUMN IF EXISTS adopted_by_user_id,
    DROP COLUMN IF EXISTS adopted_at,
    DROP COLUMN IF EXISTS branch_adoption_state,
    DROP COLUMN IF EXISTS fork_base_branch,
    DROP COLUMN IF EXISTS fork_base_commit,
    DROP COLUMN IF EXISTS steering_prompt,
    DROP COLUMN IF EXISTS fork_branch_label,
    DROP COLUMN IF EXISTS fork_root_task_id,
    DROP COLUMN IF EXISTS forked_from_checkpoint_id,
    DROP COLUMN IF EXISTS forked_from_task_id;
