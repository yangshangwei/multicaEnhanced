"use client";
import { focusManager, onlineManager, queryOptions, useQuery } from "@tanstack/react-query";
import { getApi } from "../api";
import { useAuthStore } from "../auth";
import { adminApiScope, adminKeys, AdminUnsupportedError, type AdminScope } from "./queries";
import { useAdminAccess } from "./use-admin-access";
function assertCurrentInstallationScope(scope: AdminScope) {
  if (scope.apiScope !== adminApiScope() || scope.userId !== useAuthStore.getState().user?.id)
    throw new Error("Admin session changed");
}
const polling = {
  retry: false as const, staleTime: 0, gcTime: 0, refetchInterval: 15000, refetchIntervalInBackground: false
};
function sortedParams(input: URLSearchParams) {
  const params = new URLSearchParams(input);
  params.delete("return_to");
  params.sort();
  return params;
}
// A foreground refetch can reuse a pending GET. Track interruptions even
// before the first response, when no maintenance component is mounted yet.
async function readInstallationObservation<T>(read: () => Promise<T>) {
  let requestedAt = focusManager.isFocused() && onlineManager.isOnline() ? Date.now() : null;
  const onChange = (available: boolean) => {
    if (!available) requestedAt = null;
  };
  const unsubscribeFocus = focusManager.subscribe(onChange);
  const unsubscribeOnline = onlineManager.subscribe(onChange);
  try {
    const data = await read();
    return { data, requestedAt };
  } finally {
    unsubscribeFocus();
    unsubscribeOnline();
  }
}
export function adminInstallationsOptions(scope: AdminScope, input: URLSearchParams) {
  const params = sortedParams(input);
  return queryOptions({
    queryKey: adminKeys.resource(scope, "installations", { query: params.toString() }), queryFn: async ({ signal }) => {
      const { data, requestedAt } = await readInstallationObservation(() => getApi().getAdminInstallations(params, { signal }));
      assertCurrentInstallationScope(scope);
      if (!data || data.scope !== scope.organizationId || data.items.some(item => item.organizationId !== scope.organizationId))
        throw new AdminUnsupportedError();
      return { ...data, requestedAt };
    }, ...polling, refetchOnWindowFocus: true
  });
}
export function adminInstallationOptions(scope: AdminScope, id: string) {
  return queryOptions({
    queryKey: adminKeys.resource(scope, "installation", { id }), queryFn: async ({ signal }) => {
      const { data, requestedAt } = await readInstallationObservation(() => getApi().getAdminInstallation(id, { signal }));
      assertCurrentInstallationScope(scope);
      if (!data || data.scope !== scope.organizationId || data.installation.organizationId !== scope.organizationId || data.installation.id !== id)
        throw new AdminUnsupportedError();
      return { ...data, requestedAt };
    }, ...polling, refetchOnWindowFocus: true, refetchInterval: 5000
  });
}
export function adminUnassociatedRuntimesOptions(scope: AdminScope, input: URLSearchParams) {
  const params = sortedParams(input);
  return queryOptions({
    queryKey: adminKeys.resource(scope, "unassociated-runtimes", { query: params.toString() }), queryFn: async ({ signal }) => {
      const data = await getApi().getAdminUnassociatedRuntimes(params, { signal });
      assertCurrentInstallationScope(scope);
      if (!data || data.scope !== scope.organizationId)
        throw new AdminUnsupportedError();
      return data;
    }, ...polling
  });
}
function useInstallationScope() {
  const access = useAdminAccess();
  return {
    scope: {
      apiScope: adminApiScope(), userId: access.identity?.userId ?? "", organizationId: access.identity?.organizationId ?? null
    }, role: access.identity?.role, enabled: access.status === "ready"
  };
}
export function useAdminInstallations(params: URLSearchParams) {
  const { scope, enabled } = useInstallationScope();
  return useQuery({ ...adminInstallationsOptions(scope, params), enabled });
}
export function useAdminInstallation(id: string) {
  const { scope, enabled } = useInstallationScope();
  return useQuery({ ...adminInstallationOptions(scope, id), enabled: enabled && id !== "" });
}
export function useAdminUnassociatedRuntimes(params: URLSearchParams) {
  const { scope, enabled } = useInstallationScope();
  return useQuery({ ...adminUnassociatedRuntimesOptions(scope, params), enabled });
}

type TelemetryTarget = { id: string; deploymentId: string };
export function adminInstallationTelemetryOptions(scope: AdminScope, target: TelemetryTarget, role: string | undefined, input: URLSearchParams) {
  const params = new URLSearchParams(input);
  params.delete("return_to");
  const rolling = !params.has("time_from") && !params.has("time_to");
  if (rolling && !params.has("range")) params.set("range", "24h");
  if (!params.has("timezone")) params.set("timezone", "UTC");
  params.sort();
  const { id, deploymentId } = target;
  return queryOptions({
    queryKey: adminKeys.resource(scope, "installation-telemetry", { id, deploymentId, role, query: params.toString() }),
    queryFn: async ({ signal }) => {
      assertCurrentInstallationScope(scope);
      const { data, requestedAt } = await readInstallationObservation(() => getApi().getAdminInstallationTelemetry(id, params, { signal }));
      assertCurrentInstallationScope(scope);
      // A missing or incompatible history endpoint must not invalidate the installation controls.
      if (!data || requestedAt === null || data.scope !== scope.organizationId || data.installationId !== id ||
        data.deploymentId !== deploymentId || data.window.timezone !== params.get("timezone")) {
        throw new Error("Installation history unavailable");
      }
      const from = Date.parse(data.window.timeFrom), to = Date.parse(data.window.timeTo);
      const range = params.get("range");
      const days = range === "24h" ? 1 : range === "7d" ? 7 : range === "30d" ? 30 : 0;
      const matches = rolling
        ? to - from === days * 86_400_000 && to === Math.floor(Date.parse(data.asOf) / 60_000) * 60_000
        : !params.has("range") && from === Date.parse(params.get("time_from") ?? "") && to === Date.parse(params.get("time_to") ?? "");
      if (!matches) throw new Error("Installation history window changed");
      const allowed = role === "super_admin" || role === "ops_admin" || role === "on_call";
      return { ...data, resources: allowed ? data.resources : undefined };
    },
    ...polling, refetchOnWindowFocus: true, refetchInterval: rolling ? 60_000 : false,
  });
}

export function useAdminInstallationTelemetry(target: TelemetryTarget, params: URLSearchParams) {
  const { scope, enabled, role } = useInstallationScope();
  return useQuery({ ...adminInstallationTelemetryOptions(scope, target, role, params), enabled: enabled && !!target.id && !!target.deploymentId });
}
