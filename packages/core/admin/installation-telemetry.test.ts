// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { focusManager, QueryClient } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "../api";
import { createAuthStore, registerAuthStore } from "../auth";
import { EMPTY_USER } from "../api/schemas";
import { adminApiScope, AdminUnsupportedError } from "./queries";
import { parseAdminInstallationTelemetry } from "./installation-telemetry";
import { adminInstallationTelemetryOptions } from "./installation-queries";

const userId = "11111111-1111-4111-8111-111111111111";
const scope = "22222222-2222-4222-8222-222222222222";
const deploymentId = "33333333-3333-4333-8333-333333333333";
const id = "44444444-4444-4444-8444-444444444444";
const start = "2027-01-02T00:00:00Z";
const end = "2027-01-02T00:10:00Z";
const fixed = { time_from: start, time_to: end, timezone: "Asia/Shanghai" };
const zero = { value: 0, received_at: "2027-01-02T00:08:00Z", samples: 1, coverage: 0.1 };
const absent = { value: null, received_at: null, samples: 0, coverage: 0 };
const resources = {
  cpu_busy_ratio: zero, memory_used_ratio: absent, disk_available_bytes: zero,
  network_rx_bytes_per_second: zero, network_tx_bytes_per_second: absent,
};
const raw = {
  scope, deployment_id: deploymentId, installation_id: id, data_quality: "partial", as_of: "2027-01-02T00:10:12Z",
  window: fixed, effective_window: fixed, interval_seconds: 60, monitoring_started_at: start, retired_at: null,
  expected: 10, reachable: 6, unreachable: 2, unknown: 1, missing: 1, online_rate: 0.75, coverage: 0.8,
  gaps_truncated: false, gap_count: 2, gaps: [
    { time_from: "2027-01-02T00:09:00Z", time_to: end, reason_code: "not_sampled" },
    { time_from: start, time_to: "2027-01-02T00:01:00Z", reason_code: "heartbeat_missing" },
  ], resources,
};

it("retains the exact two denominators, observed zeros and per-metric absences", () => {
  const data = parseAdminInstallationTelemetry(raw);
  expect(data).toMatchObject({ expected: 10, onlineRate: 0.75, coverage: 0.8, unreachable: 2, missing: 1, unknown: 1 });
  expect(data?.resources?.cpu_busy_ratio).toMatchObject({ value: 0, samples: 1 });
  expect(data?.resources?.memory_used_ratio).toMatchObject({ value: null, samples: 0 });
  expect(parseAdminInstallationTelemetry({ ...raw, resources: undefined, gaps: [
    raw.gaps[0], { ...raw.gaps[1], reason_code: "new_reason" },
  ] })?.gaps[1]?.reasonCode).toBe("unknown");
});

it("separates zero coverage from a window with no expected observations", () => {
  const empty = { ...raw, resources: undefined, reachable: 0, unreachable: 0, unknown: 0, online_rate: null, data_quality: "unknown" };
  expect(parseAdminInstallationTelemetry({ ...empty, missing: 10, coverage: 0, gap_count: 1, gaps: [
    { ...fixed, reason_code: "not_sampled" },
  ] })).toMatchObject({ onlineRate: null, coverage: 0 });
  expect(parseAdminInstallationTelemetry({ ...empty, effective_window: null, monitoring_started_at: null,
    expected: 0, missing: 0, coverage: null, gap_count: 0, gaps: [] })).toMatchObject({ onlineRate: null, coverage: null });
});

it.each([
  { deployment_id: undefined }, { interval_seconds: 15 }, { as_of: start }, { data_quality: "future" },
  { expected: 11 }, { missing: -1 }, { reachable: 7, unreachable: 1 }, { online_rate: 0.6 }, { coverage: null },
  { window: { ...fixed, time_to: start } }, { effective_window: { ...fixed, timezone: "UTC" } },
  { monitoring_started_at: end }, { retired_at: start }, { gaps_truncated: true }, { gaps: [] },
  { gaps: [...raw.gaps].reverse() }, { gaps: [raw.gaps[0], raw.gaps[0]] },
  { resources: { ...resources, cpu_busy_ratio: { ...zero, value: NaN } } },
  { resources: { ...resources, memory_used_ratio: { ...zero, value: 1.1 } } },
  { resources: { ...resources, disk_available_bytes: { ...zero, value: Number.MAX_SAFE_INTEGER + 1 } } },
  { resources: { ...resources, cpu_busy_ratio: { ...absent, value: 0 } } },
  { resources: { ...resources, network_rx_bytes_per_second: { ...zero, received_at: end } } },
  { resources: { ...resources, network_tx_bytes_per_second: { ...zero, samples: 11 } } },
  { resources: { ...resources, cpu_busy_ratio: { ...zero, samples: 10, coverage: 1 } } },
  { resources: { ...resources, cpu_busy_ratio: { ...zero, coverage: 1 } } },
])("withholds inconsistent or malformed evidence %#", patch => {
  expect(parseAdminInstallationTelemetry({ ...raw, ...patch })).toBeNull();
});

let api: ApiClient;
beforeEach(() => {
  api = new ApiClient("https://example.test");
  setApiInstance(api);
  const store = createAuthStore({ api, storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } });
  registerAuthStore(store);
  store.setState({ user: { ...EMPTY_USER, id: userId }, status: "authenticated" });
});

function options(params = new URLSearchParams(fixed), role = "ops_admin") {
  return adminInstallationTelemetryOptions({ apiScope: adminApiScope(), userId, organizationId: scope }, { id, deploymentId }, role, params);
}

it("keeps the route, role, deployment and time window isolated and only polls rolling history", async () => {
  const read = vi.spyOn(api, "getAdminInstallationTelemetry").mockResolvedValue(parseAdminInstallationTelemetry(raw));
  const fixedRead = options(new URLSearchParams({ ...fixed, return_to: "/admin/installations?cursor=c" }));
  expect(fixedRead.queryKey).toEqual(options().queryKey);
  expect(fixedRead.queryKey).not.toEqual(options(undefined, "platform_observer").queryKey);
  expect(fixedRead.refetchInterval).toBe(false);
  const rolling = options(new URLSearchParams());
  expect(rolling.refetchIntervalInBackground).toBe(false);
  expect(rolling.refetchInterval).toBe(60_000);
  expect(rolling.queryKey).toEqual(options(new URLSearchParams("timezone=UTC&range=24h")).queryKey);
  const client = new QueryClient();
  expect((await client.fetchQuery(fixedRead)).resources?.cpu_busy_ratio.value).toBe(0);
  expect(read).toHaveBeenCalledWith(id, expect.any(URLSearchParams), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(read.mock.calls[0]![1].has("return_to")).toBe(false);
  expect((await client.fetchQuery(options(undefined, "platform_observer"))).resources).toBeUndefined();
  await expect(client.fetchQuery(rolling)).rejects.toThrow();
  read.mockResolvedValue(parseAdminInstallationTelemetry({ ...raw,
    window: { ...fixed, timezone: "UTC", time_from: "2027-01-01T00:10:00Z" }, effective_window: { ...fixed, timezone: "UTC" },
  }));
  expect((await client.fetchQuery(rolling)).expected).toBe(10);
});

it("rejects mismatched or interrupted responses without triggering a global unsupported-admin state", async () => {
  const read = vi.spyOn(api, "getAdminInstallationTelemetry");
  for (const patch of [{ scope: userId }, { installation_id: userId }, { deployment_id: userId }, { online_rate: null }]) {
    read.mockResolvedValue(parseAdminInstallationTelemetry({ ...raw, ...patch }));
    await expect(new QueryClient().fetchQuery(options())).rejects.not.toBeInstanceOf(AdminUnsupportedError);
  }
  read.mockImplementation(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    return parseAdminInstallationTelemetry(raw);
  });
  try { await expect(new QueryClient().fetchQuery(options())).rejects.toThrow(); }
  finally { focusManager.setFocused(undefined); }
  read.mockImplementation(async () => {
    api.setToken("replaced");
    return parseAdminInstallationTelemetry(raw);
  });
  await expect(new QueryClient().fetchQuery(options())).rejects.toThrow("Admin session changed");
});

it.each([
  ["super_admin", true], ["ops_admin", true], ["on_call", true], ["user_admin", false],
  ["resource_admin", false], ["auditor", false], ["platform_observer", false], ["future_role", false],
] as const)("restricts resource samples in the query cache for %s", async (role, allowed) => {
  vi.spyOn(api, "getAdminInstallationTelemetry").mockResolvedValue(parseAdminInstallationTelemetry(raw));
  const data = await new QueryClient().fetchQuery(options(undefined, role));
  expect(Boolean(data.resources)).toBe(allowed);
  expect(data.coverage).toBe(0.8);
});

it("requests an isolated history resource and rejects a malformed API response", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ...raw, data_quality: "complete" })));
  vi.stubGlobal("fetch", fetcher);
  try {
    const params = new URLSearchParams(fixed);
    expect(await api.getAdminInstallationTelemetry(id, params)).toBeNull();
    expect(fetcher.mock.calls[0]![0]).toBe(`https://example.test/api/admin/installations/${id}/telemetry?${params}`);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("validates truncated gap intervals against the entire denominator", () => {
  const at = (minutes: number) => new Date(Date.parse(start) + minutes * 60_000).toISOString();
  const window = { ...fixed, time_to: at(202) };
  const gaps = Array.from({ length: 100 }, (_, index) => ({
    time_from: at(201 - index * 2), time_to: at(202 - index * 2), reason_code: "not_sampled",
  }));
  const data = { ...raw, resources: undefined, as_of: window.time_to, window, effective_window: window,
    missing: 101, expected: 202, unknown: 0, reachable: 101, unreachable: 0, coverage: 0.5, online_rate: 1,
    gap_count: 101, gaps_truncated: true, gaps };
  expect(parseAdminInstallationTelemetry(data)).toMatchObject({ gapCount: 101, missing: 101, coverage: 0.5 });
  expect(parseAdminInstallationTelemetry({ ...data, gaps_truncated: false })).toBeNull();
  // Every undisplayed gap must fit before the oldest displayed interval.
  expect(parseAdminInstallationTelemetry({ ...data, gaps: [
    ...gaps.slice(0, -1), { time_from: at(0), time_to: at(1), reason_code: "not_sampled" },
  ] })).toBeNull();
  expect(parseAdminInstallationTelemetry({ ...data, gaps: [
    ...gaps.slice(0, -1), { time_from: at(2), time_to: at(4), reason_code: "not_sampled" },
  ] })).toBeNull();
});
