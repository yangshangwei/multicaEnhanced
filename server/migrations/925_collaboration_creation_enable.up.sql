BEGIN;

-- Ensure new and upgraded deployments open collaboration creation by default.
-- Shared AI execution remains permanently retired by migration 890.
ALTER TABLE collaboration_execution_gate ALTER COLUMN creation_enabled SET DEFAULT true;

INSERT INTO collaboration_execution_gate (id, creation_enabled)
VALUES (1, true)
ON CONFLICT (id) DO UPDATE SET creation_enabled = true;

COMMIT;
