// @vitest-environment node
import { expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { parseAdminSettings, parseAdminAudit } from "./observability-schema";
import { alertThresholdChangeSchema, parseAdminAlertThresholdResult } from "./alert-threshold-schema";

const id = "11111111-1111-4111-8111-111111111111";
const envelope = { scope: id, as_of: "2026-10-02T00:00:00Z", data_quality: "complete" };
const settings = {
  ...envelope,
  configuration: { auth_mode: "password", registration_enabled: false, registration_policy: null,
    managed_installations_enabled: true, workspace_creation_enabled: true, read_only: true, source: "deployment" },
  retention: { automatic_deletion_enabled: false, policy_source: "unknown" },
  refresh_intervals_seconds: { list: 15, detail: 5 },
};
const rules = { version: "9007199254740993", queue_minutes: 1, run_minutes: 43200,
  source: "organization", allowed_actions: ["alerts.configure"] };

it("does not infer aggregate delivery from missing or malformed deployment configuration", () => {
  for (const value of [false, true, undefined, null, "true"]) {
    expect(parseAdminSettings({ ...settings, aggregate_notifications_enabled: value })?.aggregateNotificationsEnabled)
      .toBe(typeof value === "boolean" ? value : undefined);
  }
});

it("keeps settings readable without authorizing incomplete or unrecognized threshold data", () => {
  expect(parseAdminSettings({ ...settings, alert_thresholds: rules })?.alertThresholds).toEqual({
    version: rules.version, queueMinutes: 1, runMinutes: 43200, source: "organization", allowedActions: ["alerts.configure"],
  });
  for (const alert_thresholds of [undefined, null, { ...rules, queue_minutes: 0 }, { ...rules, run_minutes: 43201 },
    { ...rules, version: "0" }, { ...rules, source: "unknown" }, { ...rules, allowed_actions: ["alerts.manage"] }]) {
    const data = parseAdminSettings({ ...settings, alert_thresholds });
    expect(data?.scope).toBe(id);
    expect(data?.alertThresholds).toBeUndefined();
  }
});

it("requires whole minutes, the observed version and a nonempty reason", () => {
  const body = { expectedVersion: "1", queueMinutes: 1, runMinutes: 43200, reason: "Review" };
  expect(alertThresholdChangeSchema.parse(body)).toEqual(body);
  for (const field of [{ expectedVersion: "0" }, { reason: " " }, { queueMinutes: 0 }, { runMinutes: 1.5 }, { queueMinutes: 43201 }]) {
    expect(alertThresholdChangeSchema.safeParse({ ...body, ...field }).success).toBe(false);
  }
});

it("only posts an offline threshold if the deployment advertises one", async () => {
  const body = { expectedVersion: "1", queueMinutes: 5, runMinutes: 60, reason: "Adjust" };
  for (const offlineMinutes of [2, 1440, 3.5, "30", null]) {
    expect(parseAdminSettings({ ...settings, alert_thresholds: { ...rules, offline_minutes: offlineMinutes } })?.alertThresholds).toBeUndefined();
    expect(alertThresholdChangeSchema.safeParse({ ...body, offlineMinutes }).success).toBe(false);
  }
  for (const offlineMinutes of [3, 1439]) {
    expect(parseAdminSettings({ ...settings, alert_thresholds: { ...rules, offline_minutes: offlineMinutes } })?.alertThresholds?.offlineMinutes).toBe(offlineMinutes);
    expect(alertThresholdChangeSchema.parse({ ...body, offlineMinutes })).toMatchObject({ offlineMinutes });
  }
  const fetcher = vi.fn().mockImplementation(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  try {
    const api = new ApiClient("https://admin.invalid");
    await api.changeAdminAlertThresholds(id, { ...body, offlineMinutes: 45 }, id);
    await api.changeAdminAlertThresholds(id, body, id);
    expect(JSON.parse(fetcher.mock.calls[0]?.[1].body)).toMatchObject({ offline_minutes: 45 });
    expect(JSON.parse(fetcher.mock.calls[1]?.[1].body)).not.toHaveProperty("offline_minutes");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("validates threshold receipts and bounds audit snapshots to approved fields", () => {
  const op = { id, actor_id: id, organization_id: id, target_id: id, target_kind: "alert_thresholds", kind: "alert.thresholds",
    state: "succeeded", result_code: "alert_thresholds_updated", confirmation: "not_required", reconciliation_state: "complete", version: 2 };
  expect(parseAdminAlertThresholdResult({ operation: op, target: { id } })?.operation.resultCode).toBe(op.result_code);
  expect(parseAdminAlertThresholdResult({ operation: op, target: {} })).toBeNull();
  expect(parseAdminAlertThresholdResult({ operation: { ...op, kind: "collaboration.gate" }, target: { id } })).toBeNull();
  const audit = parseAdminAudit({ ...envelope, items: [{ ...op, actor_kind: "user", actor_user_id: id, actor_display_name: null,
    actor_snapshot_quality: "unknown", operation_id: id, action: op.kind, phase: "applied", request_id: "req", reason: "Review",
    before_state: { version: "1", queue_minutes: 5, run_minutes: 60, secret: "private" },
    after_state: { version: "2", queue_minutes: 1, run_minutes: 43200, offline_minutes: 30 }, created_at: envelope.as_of }] });
  expect(audit?.items[0]?.beforeState).toEqual({ version: "1", queue_minutes: 5, run_minutes: 60 });
  expect(audit?.items[0]?.afterState).toEqual({ version: "2", queue_minutes: 1, run_minutes: 43200, offline_minutes: 30 });
});
