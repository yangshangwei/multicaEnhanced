// @vitest-environment node
import { expect, it } from "vitest";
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

it("validates threshold receipts and bounds audit snapshots to approved fields", () => {
  const op = { id, actor_id: id, organization_id: id, target_id: id, target_kind: "alert_thresholds", kind: "alert.thresholds",
    state: "succeeded", result_code: "alert_thresholds_updated", confirmation: "not_required", reconciliation_state: "complete", version: 2 };
  expect(parseAdminAlertThresholdResult({ operation: op, target: { id } })?.operation.resultCode).toBe(op.result_code);
  expect(parseAdminAlertThresholdResult({ operation: op, target: {} })).toBeNull();
  expect(parseAdminAlertThresholdResult({ operation: { ...op, kind: "collaboration.gate" }, target: { id } })).toBeNull();
  const audit = parseAdminAudit({ ...envelope, items: [{ ...op, actor_kind: "user", actor_user_id: id, actor_display_name: null,
    actor_snapshot_quality: "unknown", operation_id: id, action: op.kind, phase: "applied", request_id: "req", reason: "Review",
    before_state: { version: "1", queue_minutes: 5, run_minutes: 60, secret: "private" },
    after_state: { version: "2", queue_minutes: 1, run_minutes: 43200 }, created_at: envelope.as_of }] });
  expect(audit?.items[0]?.beforeState).toEqual({ version: "1", queue_minutes: 5, run_minutes: 60 });
  expect(audit?.items[0]?.afterState).toEqual({ version: "2", queue_minutes: 1, run_minutes: 43200 });
});
