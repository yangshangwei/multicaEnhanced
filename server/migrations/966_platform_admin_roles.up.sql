-- Retain the single binding per user. Upgrade all API replicas before granting new roles.
ALTER TABLE platform_role_binding
  DROP CONSTRAINT platform_role_binding_role_check,
  ADD CONSTRAINT platform_role_binding_role_check CHECK (role IN (
    'super_admin', 'ops_admin', 'on_call', 'user_admin', 'resource_admin', 'auditor', 'platform_observer'
  ));
