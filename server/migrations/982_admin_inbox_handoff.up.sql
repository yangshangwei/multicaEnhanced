-- A named handover is recorded on the review receipt only. The peer is
-- the incoming responder on offer and the original owner on accept/return.
ALTER TABLE admin_operation
    ADD COLUMN handoff_peer_id uuid,
    ADD COLUMN handoff_note text,
    ADD CONSTRAINT admin_operation_handoff_check CHECK (
        CASE WHEN target_kind='operation' AND kind IN ('operation.offer','operation.accept','operation.return') AND state='succeeded'
        THEN actor_id IS NOT NULL AND handoff_peer_id IS NOT NULL AND actor_id <> handoff_peer_id
            AND handoff_note IS NOT NULL AND octet_length(btrim(handoff_note)) BETWEEN 1 AND 1000
        ELSE handoff_peer_id IS NULL AND handoff_note IS NULL END
    );
