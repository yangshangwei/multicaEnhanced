export const adminRoles = ["platform_observer", "auditor", "on_call", "ops_admin", "user_admin", "resource_admin", "super_admin"] as const;
export type AdminRole = typeof adminRoles[number];

export function canManageAdminExecutions(role: string | undefined) {
  return role === "super_admin" || role === "ops_admin";
}

export function canManageAdminAlerts(role: string | undefined) {
  return role === "on_call" || canManageAdminExecutions(role);
}
