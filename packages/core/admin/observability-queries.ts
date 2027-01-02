"use client";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { ApiError, getApi } from "../api";
import { useAuthStore } from "../auth";
import { adminApiScope, adminKeys, AdminUnsupportedError, type AdminScope } from "./queries";
import { useAdminAccess } from "./use-admin-access";

function assertScope(scope: AdminScope) {
  if (scope.apiScope !== adminApiScope() || scope.userId !== useAuthStore.getState().user?.id) throw new Error("Admin session changed");
}
function scopedRead<T extends { scope: string }>(scope: AdminScope, resource: string, params: URLSearchParams,
  read: (params: URLSearchParams, signal: AbortSignal) => Promise<T | null>, id?: string) {
  const filters = new URLSearchParams(params);
  filters.delete("return_to");
  filters.sort();
  return queryOptions({
    queryKey: adminKeys.resource(scope, resource, { ...(id && { id }), query: filters.toString() }),
    queryFn: async ({ signal }) => {
      assertScope(scope);
      const result = await read(filters, signal);
      assertScope(scope);
      if (!result || result.scope !== scope.organizationId) throw new AdminUnsupportedError();
      return result;
    },
    retry: false, staleTime: 0, gcTime: 0, refetchInterval: id ? 5_000 : 15_000, refetchIntervalInBackground: false,
  });
}
export function adminAgentsOptions(scope: AdminScope, params: URLSearchParams) {
  return scopedRead(scope, "agents", params, (filters, signal) => getApi().getAdminAgents(filters, { signal }));
}
export function adminAgentOptions(scope: AdminScope, id: string, params: URLSearchParams) {
  return scopedRead(scope, "agent", params, async (filters, signal) => {
    const result = await getApi().getAdminAgent(id, filters, { signal });
    return result?.agent.id === id ? result : null;
  }, id);
}
export function adminOverviewOptions(scope: AdminScope, params: URLSearchParams) {
  return scopedRead(scope, "overview", params, (filters, signal) => getApi().getAdminOverview(filters, { signal }));
}
export function adminAlertsOptions(scope: AdminScope, params: URLSearchParams) {
  return scopedRead(scope, "alerts", params, (filters, signal) => getApi().getAdminAlerts(filters, { signal }));
}
export function adminWorkspacesOptions(scope: AdminScope, params: URLSearchParams) {
  return scopedRead(scope, "workspaces", params, (filters, signal) => getApi().getAdminWorkspaces(filters, { signal }));
}
export function adminInboxOptions(scope: AdminScope, params: URLSearchParams) {
  return scopedRead(scope, "operation-inbox", params, (filters, signal) => getApi().getAdminInbox(filters, { signal }));
}
export function adminAuditOptions(scope: AdminScope, params: URLSearchParams) {
  return scopedRead(scope, "audit", params, (filters, signal) => getApi().getAdminAudit(filters, { signal }));
}
export function adminHealthOptions(scope: AdminScope) {
  return scopedRead(scope, "health", new URLSearchParams(), (_filters, signal) => getApi().getAdminHealth({ signal }));
}
export function adminSettingsOptions(scope: AdminScope) {
  return scopedRead(scope, "settings", new URLSearchParams(), (_filters, signal) => getApi().getAdminSettings({ signal }));
}
export function adminCollaborationGateOptions(scope: AdminScope) {
  return queryOptions({
    queryKey: adminKeys.resource(scope, "collaboration-gate"),
    queryFn: async ({ signal }) => {
      assertScope(scope);
      let result;
      try { result = await getApi().getAdminCollaborationGate({ signal }); }
      catch (error) {
        assertScope(scope);
        // A server without gate controls has no route; the page omits the section.
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
      assertScope(scope);
      if (!result || result.scope !== scope.organizationId) throw new AdminUnsupportedError();
      return result;
    },
    retry: false, staleTime: 0, gcTime: 0, refetchInterval: 15_000, refetchIntervalInBackground: false,
  });
}
export function adminAlertOptions(scope: AdminScope, id: string) {
  return queryOptions({
    queryKey: adminKeys.resource(scope, "alert", { id }),
    queryFn: async ({ signal }) => {
      assertScope(scope);
      const result = await getApi().getAdminAlert(id, { signal });
      assertScope(scope);
      if (!result || result.id !== id || result.organizationId !== scope.organizationId) throw new AdminUnsupportedError();
      return result;
    }, retry: false, staleTime: 0, gcTime: 0, refetchInterval: 5_000, refetchIntervalInBackground: false,
  });
}
export function useAdminObservationScope() {
  const access = useAdminAccess();
  return { scope: { apiScope: adminApiScope(), userId: access.identity?.userId ?? "", organizationId: access.identity?.organizationId ?? null }, enabled: access.status === "ready", identity: access.identity };
}
export function useAdminAgents(params: URLSearchParams) {
  const { scope, enabled } = useAdminObservationScope();
  return useQuery({ ...adminAgentsOptions(scope, params), enabled });
}
export function useAdminAgent(id: string, params: URLSearchParams) {
  const { scope, enabled } = useAdminObservationScope();
  return useQuery({ ...adminAgentOptions(scope, id, params), enabled: enabled && !!id });
}
export function useAdminOverview(params: URLSearchParams) { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminOverviewOptions(scope, params), enabled }); }
export function useAdminAlertDeliveries(params: URLSearchParams) {
  const { scope, enabled } = useAdminObservationScope();
  const options = scopedRead(scope, "alert-deliveries", params, (filters, signal) => getApi().getAdminAlertDeliveries(filters, { signal }));
  return useQuery({ ...options, enabled });
}
export function useAdminAlerts(params: URLSearchParams) { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminAlertsOptions(scope, params), enabled }); }
export function useAdminWorkspaces(params: URLSearchParams) { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminWorkspacesOptions(scope, params), enabled }); }
export function useAdminInbox(params: URLSearchParams) { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminInboxOptions(scope, params), enabled }); }
export function useAdminAudit(params: URLSearchParams) { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminAuditOptions(scope, params), enabled }); }
export function useAdminHealth() { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminHealthOptions(scope), enabled }); }
export function useAdminSettings() { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminSettingsOptions(scope), enabled }); }
export function useAdminCollaborationGate() { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminCollaborationGateOptions(scope), enabled }); }
export function useAdminAlert(id: string) { const { scope, enabled } = useAdminObservationScope(); return useQuery({ ...adminAlertOptions(scope, id), enabled: enabled && !!id }); }
