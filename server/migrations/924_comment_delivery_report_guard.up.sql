-- DeleteComment cascades over a comment's replies and must refuse when one of
-- them is an agent delivery report (the rows ListFeatureDeliveryReports reads;
-- keep the predicate in step). The check has to see a reply committed while
-- the delete waited for the issue lock, but a statement keeps the snapshot it
-- started with. A VOLATILE function takes a fresh snapshot for each query, so
-- calling it after the lock reads every reply committed before the lock was
-- granted; writers that add or edit a reply hold the same issue lock.
CREATE OR REPLACE FUNCTION comment_subtree_has_delivery_report(p_comment_id uuid, p_workspace_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
    RETURN EXISTS (
        WITH RECURSIVE descendant AS (
            SELECT c.id, c.author_type, c.source_task_id, c.type, c.content
            FROM comment c
            WHERE c.parent_id = p_comment_id AND c.workspace_id = p_workspace_id
            UNION ALL
            SELECT c.id, c.author_type, c.source_task_id, c.type, c.content
            FROM comment c JOIN descendant d ON c.parent_id = d.id
            WHERE c.workspace_id = p_workspace_id
        )
        SELECT 1 FROM descendant
        WHERE author_type = 'agent' AND source_task_id IS NOT NULL AND type = 'comment'
          AND strpos(content, 'multica-delivery') > 0
    );
END;
$$;
