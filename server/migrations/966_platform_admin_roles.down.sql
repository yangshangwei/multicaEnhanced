-- One atomic ALTER validates all existing rows under the table lock. A new role
-- blocks rollback until it has been explicitly reassigned or revoked with audit.
ALTER TABLE platform_role_binding
  DROP CONSTRAINT platform_role_binding_role_check,
  ADD CONSTRAINT platform_role_binding_role_check CHECK (role IN ('super_admin', 'platform_observer'));
