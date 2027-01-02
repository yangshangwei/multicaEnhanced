DO $$
BEGIN
    LOCK TABLE admin_operation IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM admin_operation WHERE kind IN ('operation.offer','operation.accept','operation.return')) THEN
        RAISE EXCEPTION 'preserve recorded inbox handovers';
    END IF;
    ALTER TABLE admin_operation DROP CONSTRAINT admin_operation_handoff_check,
        DROP COLUMN handoff_peer_id, DROP COLUMN handoff_note;
END;
$$;
