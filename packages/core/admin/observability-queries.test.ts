// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { adminAgentOptions, adminAgentsOptions, adminOverviewOptions, adminAlertOptions, adminAlertsOptions, adminCollaborationGateOptions } from "./observability-queries";
const state = vi.hoisted(() => ({ user: "actor", session: "scope", api: { getAdminAgents: vi.fn(), getAdminAgent: vi.fn(), getAdminOverview: vi.fn(), getAdminAlerts: vi.fn(), getAdminAlert: vi.fn(), getAdminCollaborationGate: vi.fn() } }));
vi.mock("../api", async original => ({ ...await original<typeof import("../api")>(), getApi: () => state.api }));
vi.mock("../auth", () => ({ useAuthStore: { getState: () => ({ user: { id: state.user } }) } }));
vi.mock("./queries", async original => ({ ...await original<typeof import("./queries")>(), adminApiScope: () => state.session }));
vi.mock("./use-admin-access", () => ({ useAdminAccess: vi.fn() }));
const scope = { apiScope: "scope", userId: "actor", organizationId: "org" };
beforeEach(() => { vi.resetAllMocks(); state.session = "scope"; });
it("includes the complete normalized window in its scoped query key and avoids background polling", () => {
  const params = new URLSearchParams("timezone=Asia%2FShanghai&time_to=end&time_from=start");
  const options = adminOverviewOptions(scope, params);
  expect(options.queryKey).toEqual(["admin", "scope", "actor", "org", "overview", { query: "time_from=start&time_to=end&timezone=Asia%2FShanghai" }]);
  expect(options.refetchInterval).toBe(15000);
  expect(options.refetchIntervalInBackground).toBe(false);
});
it("rejects late data after a session change and another organization's detail", async () => {
  state.api.getAdminOverview.mockImplementationOnce(async () => { state.session = "other"; return { scope: "org" }; });
  const overview = adminOverviewOptions(scope, new URLSearchParams());
  await expect(overview.queryFn!({ signal: new AbortController().signal } as never)).rejects.toThrow("session");
  state.session = "scope";
  state.api.getAdminAlert.mockResolvedValueOnce({ id: "alert", organizationId: "other" });
  const alert = adminAlertOptions(scope, "alert");
  await expect(alert.queryFn!({ signal: new AbortController().signal } as never)).rejects.toThrow();
});
it("does not silently bound active alerts to a new time window", () => {
  const options = adminAlertsOptions(scope, new URLSearchParams());
  expect(options.queryKey.at(-1)).toEqual({ query: "" });
});
it("omits collaboration switches on a server without the route but still rejects another organization's gate", async () => {
  const gate = adminCollaborationGateOptions(scope);
  const context = { signal: new AbortController().signal } as never;
  state.api.getAdminCollaborationGate.mockRejectedValueOnce(new ApiError("Not found", 404, "Not Found"));
  await expect(gate.queryFn!(context)).resolves.toBeNull();
  state.api.getAdminCollaborationGate.mockRejectedValueOnce(new ApiError("Unavailable", 503, "Service Unavailable"));
  await expect(gate.queryFn!(context)).rejects.toThrow("Unavailable");
  state.api.getAdminCollaborationGate.mockResolvedValueOnce({ scope: "other" });
  await expect(gate.queryFn!(context)).rejects.toThrow();
});

it("does not send or cache navigation history on agent and alert reads", async () => {
  const params = new URLSearchParams({ timezone: "UTC", return_to: "/admin/alerts", time_to: "end" });
  const context = { signal: new AbortController().signal } as never;
  const data = { scope: "org", agent: { id: "first" } };
  const sorted = new URLSearchParams("time_to=end&timezone=UTC");
  state.api.getAdminAgents.mockResolvedValue(data);
  state.api.getAdminAgent.mockResolvedValue(data);
  state.api.getAdminAlerts.mockResolvedValue(data);
  const list = adminAgentsOptions(scope, params);
  const detail = adminAgentOptions(scope, "first", params);
  const alerts = adminAlertsOptions(scope, params);
  for (const query of [list, detail, alerts]) {
    expect(query.queryKey).toEqual(["admin", "scope", "actor", "org", expect.any(String), expect.objectContaining({ query: sorted.toString() })]);
    await expect(query.queryFn!(context)).resolves.toBe(data);
  }
  expect(detail.queryKey).not.toEqual(adminAgentOptions(scope, "second", params).queryKey);
  expect(state.api.getAdminAgents).toHaveBeenCalledWith(sorted, context);
  expect(state.api.getAdminAgent).toHaveBeenCalledWith("first", sorted, context);
  expect(state.api.getAdminAlerts).toHaveBeenCalledWith(sorted, context);
  expect(params.get("return_to")).toBe("/admin/alerts");
});

it("rejects mismatched agent and organization results and a late session response", async () => {
  const params = new URLSearchParams();
  const context = { signal: new AbortController().signal } as never;
  const detail = adminAgentOptions(scope, "first", params);
  state.api.getAdminAgent.mockResolvedValueOnce({ scope: "org", agent: { id: "second" } })
    .mockResolvedValueOnce({ scope: "other", agent: { id: "first" } });
  await expect(detail.queryFn!(context)).rejects.toThrow();
  await expect(detail.queryFn!(context)).rejects.toThrow();
  const list = adminAgentsOptions(scope, params);
  state.api.getAdminAgents.mockResolvedValueOnce({ scope: "other" })
    .mockImplementationOnce(async () => { state.session = "switched"; return { scope: "org" }; });
  await expect(list.queryFn!(context)).rejects.toThrow();
  await expect(list.queryFn!(context)).rejects.toThrow("session");
});
