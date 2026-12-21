ALTER TABLE task_code_review_file
    DROP COLUMN IF EXISTS diff_scope;

ALTER TABLE task_code_review
    DROP COLUMN IF EXISTS cumulative_truncated,
    DROP COLUMN IF EXISTS cumulative_total_deletions,
    DROP COLUMN IF EXISTS cumulative_total_additions,
    DROP COLUMN IF EXISTS cumulative_total_files,
    DROP COLUMN IF EXISTS cumulative_available,
    DROP COLUMN IF EXISTS interdiff_truncated,
    DROP COLUMN IF EXISTS interdiff_total_deletions,
    DROP COLUMN IF EXISTS interdiff_total_additions,
    DROP COLUMN IF EXISTS interdiff_total_files,
    DROP COLUMN IF EXISTS interdiff_available,
    DROP COLUMN IF EXISTS branch_base_tree_oid,
    DROP COLUMN IF EXISTS previous_reviewed_tree_oid,
    DROP COLUMN IF EXISTS previous_reviewed_task_id;
