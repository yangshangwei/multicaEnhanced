// @vitest-environment node
import { expect, it } from "vitest";
import { parseAdminInstallationList, parseAdminInstallationDetail, parseAdminUnassociatedRuntimes } from "./installation-schemas";
const id = "11111111-1111-4111-8111-111111111111", date = "2026-10-01T00:00:00Z";
const axis = {
  state: "unknown", observed_at: null, source: "none", freshness: "unknown", reason_code: "missing"
};
const installation = {
  id, deployment_id: id, organization_id: id, lifecycle: "active", display_name: "Laptop", groups: [], desktop_version: null, os: null, admission: "accepting", admission_version: 1, created_at: date, updated_at: date, runtime_count: 2, binding_count: 1, client_activity: { ...axis, state: "inactive" }, daemon_reachability: { ...axis, state: "reachable" }, execution_readiness: axis
};
it("normalizes admission CAS versions and retains only explicit action metadata", () => {
  const base = { items: [installation], as_of: date, scope: id, next_cursor: null, data_quality: "complete" };
  expect(parseAdminInstallationList(base)?.items[0]).toMatchObject({ admissionVersion: "1", allowedActions: [] });
  expect(parseAdminInstallationList({ ...base, items: [{ ...installation, admission_version: "9223372036854775807", allowed_actions: ["stop_admission"] }] })?.items[0]).toMatchObject({ admissionVersion: "9223372036854775807", allowedActions: ["stop_admission"] });
  expect(parseAdminInstallationList({ ...base, items: [{ ...installation, admission_version: Number.MAX_SAFE_INTEGER + 1 }] })).toBeNull();
});
it("enables batch admission only for explicit server support while keeping legacy lists usable", () => {
  const base = { items: [installation], as_of: date, scope: id, data_quality: "complete" };
  expect(parseAdminInstallationList({ ...base, batch_admission_supported: true })?.batchAdmissionSupported).toBe(true);
  for (const flag of [undefined, false, null, "true", 1, {}]) {
    const list = parseAdminInstallationList({ ...base, batch_admission_supported: flag });
    expect(list?.items[0]?.id).toBe(id);
    expect(list?.batchAdmissionSupported).toBe(flag === undefined ? undefined : false);
  }
});
it("retains independent axes and strips secret/proof fields", () => {
  const parsed = parseAdminInstallationList({
    items: [{
      ...installation, public_key: "PRIVATE", metadata: { path: "/PRIVATE" }
    }], as_of: date, scope: id, next_cursor: null, data_quality: "complete"
  });
  expect(parsed?.items[0]).toMatchObject({
    runtimeCount: 2, clientActivity: { state: "inactive" }, daemonReachability: { state: "reachable" }, executionReadiness: { state: "unknown" }
  });
  expect(JSON.stringify(parsed)).not.toContain("PRIVATE");
});
it("keeps dependency failure distinct from offline and fails closed on malformed metadata", () => {
  const parsed = parseAdminInstallationDetail({
    installation: {
      ...installation, daemon_reachability: {
        ...axis, state: "unavailable", freshness: "unavailable"
      }
    }, runtimes: [], bindings: [], users: [], scope: id, as_of: date
  });
  expect(parsed?.installation.daemonReachability.state).toBe("unavailable");
  expect(parseAdminInstallationList({
    items: [{ id }], as_of: date, scope: id
  })).toBeNull();
});
it("shows legacy runtimes only as unassociated metadata", () => {
  const parsed = parseAdminUnassociatedRuntimes({
    items: [{
      id, workspace_id: id, owner_id: null, provider: "codex", status: "offline", last_seen_at: null, created_at: date, association: "unassociated", device_info: "PRIVATE"
    }], as_of: date, scope: id, next_cursor: null, data_quality: "complete"
  });
  expect(parsed?.items[0]).toMatchObject({ association: "unassociated", lastSeenAt: null });
  expect(JSON.stringify(parsed)).not.toContain("PRIVATE");
});
it("does not turn new lifecycle/admission enums into invented retirement or stop policy", () => {
  const parsed = parseAdminInstallationList({
    items: [{
      ...installation, lifecycle: "new_value", admission: "future_value"
    }], as_of: date, scope: id, next_cursor: null, data_quality: "complete"
  });
  expect(parsed?.items[0]).toMatchObject({ lifecycle: "unknown", admission: "unknown" });
});
it("does not mix one status axis into another", () => {
  const parsed = parseAdminInstallationList({
    items: [{ ...installation, client_activity: { ...axis, state: "ready" } }], as_of: date, scope: id, next_cursor: null, data_quality: "complete"
  });
  expect(parsed?.items[0]?.clientActivity.state).toBe("unknown");
});

it("links only scoped display fields to actual installation and runtime identities", () => {
  const result = parseAdminInstallationDetail({
    installation: { ...installation, responsible_user_id: id, responsible_user_name: "Operator" },
    runtimes: [{ id, workspace_id: id, runtime_name: "Pool", status: "online", provider: "codex", name: "PRIVATE" }],
    bindings: [{ id, workspace_id: id, principal_user_id: id, workspace_name: "Release", principal_user_name: "Operator", binding_epoch: 1, state: "active", capability_version: "2", authenticated_at: date }],
    users: [{ user_id: id, user_name: "Operator", first_seen_at: date, last_seen_at: date }],
    scope: id, as_of: date,
  });
  expect(result?.installation.responsibleUserName).toBe("Operator");
  expect(result?.bindings[0]).toMatchObject({ workspaceName: "Release", principalUserName: "Operator" });
  expect(result?.users[0]?.userName).toBe("Operator");
  expect(result?.runtimes[0]?.runtimeName).toBe("Pool");
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

const stopped = {
  ...installation, admission: "stopped", allowed_actions: ["resume_admission"],
  daemon_reachability: { ...axis, state: "reachable", freshness: "fresh" },
  execution_readiness: { ...axis, state: "stopped", freshness: "fresh" },
};
const drained = {
  state: "ready", reason_code: "drained", inflight_count: 0, unconfirmed_count: 0,
  observed_at: "2026-10-01T00:02:29Z", heartbeat_at: date,
};
function readMaintenance(maintenance: unknown, overrides = {}) {
  return parseAdminInstallationList({
    items: [{ ...stopped, maintenance, ...overrides }], as_of: date, scope: id, data_quality: "complete",
  })?.items[0];
}
it("uses the server observation rather than the cursor horizon for maintenance", () => {
  const row = readMaintenance({ ...drained, raw_receipt: "PRIVATE" });
  expect(row?.maintenance).toMatchObject({
    state: "ready", inflightCount: 0, unconfirmedCount: 0, observedAt: drained.observed_at, heartbeatAt: date, validForMs: 1000,
  });
  expect(JSON.stringify(row)).not.toContain("PRIVATE");
  const detail = parseAdminInstallationDetail({
    installation: { ...stopped, maintenance: { ...drained, state: "waiting", reason_code: "inflight", inflight_count: 2 } },
    runtimes: [], bindings: [], users: [], details_truncated: true, scope: id, as_of: date,
  });
  expect(detail?.installation.maintenance).toMatchObject({ state: "waiting", inflightCount: 2 });
});
it("retains independent counts when connection or cancellation evidence is missing", () => {
  const missing = { ...drained, state: "unknown", reason_code: "heartbeat_unverified", heartbeat_at: null, inflight_count: 3 };
  expect(readMaintenance(missing)?.maintenance).toMatchObject({ state: "unknown", heartbeatAt: null, inflightCount: 3, unconfirmedCount: 0 });
  const pending = { ...drained, state: "unknown", reason_code: "cancellation_unconfirmed", unconfirmed_count: 1 };
  expect(readMaintenance(pending)?.maintenance).toMatchObject({ state: "unknown", inflightCount: 0, unconfirmedCount: 1 });
});
it("keeps admission controls independent of absent, malformed or contradictory maintenance", () => {
  for (const value of [
    undefined, null, { heartbeat_at: "bad" }, { state: "future" }, { reason_code: "future" }, { reason_code: "inflight" },
    { inflight_count: 1 }, { inflight_count: null }, { inflight_count: -1 }, { inflight_count: 0.5 },
    { unconfirmed_count: 1 }, { unconfirmed_count: null }, { unconfirmed_count: Number.MAX_SAFE_INTEGER + 1 },
    { heartbeat_at: "2026-10-01T00:02:30Z" }, { heartbeat_at: null }, { observed_at: "malformed" },
    { observed_at: "2026-10-01T00:02:30Z" }, { state: "waiting", reason_code: "inflight" },
  ]) {
    const row = readMaintenance(value && { ...drained, ...value });
    expect(row, JSON.stringify(value)).toMatchObject({
      allowedActions: ["resume_admission"], maintenance: { state: "unknown", inflightCount: null, unconfirmedCount: null },
    });
  }
  for (const conflict of [{ binding_count: 0 }, { daemon_reachability: { ...axis, state: "unreachable" } }, { execution_readiness: { ...axis, state: "ready" } }]) {
    expect(readMaintenance(drained, conflict)?.maintenance?.state).toBe("unknown");
  }
});
it("omits maintenance outside a stopped active installation", () => {
  for (const policy of [{ lifecycle: "retired" }, { lifecycle: "future" }, { admission: "accepting" }, { admission: "future" }]) {
    expect(readMaintenance(drained, policy)?.maintenance).toBeNull();
  }
});
