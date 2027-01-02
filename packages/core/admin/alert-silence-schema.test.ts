// @vitest-environment node
import { expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { parseAdminAudit, parseAdminSettings } from "./observability-schema";
import { alertSilenceChangeSchema, parseAdminAlertSilenceResult } from "./alert-silence-schema";

const id = "11111111-1111-4111-8111-111111111111";
const until = "2027-01-02T01:30:00Z";
const envelope = { scope: id, as_of: "2027-01-02T01:00:00Z", data_quality: "complete" };
const settings = {
  ...envelope,
  configuration: { auth_mode: "password", registration_enabled: false, registration_policy: null,
    managed_installations_enabled: true, workspace_creation_enabled: true, read_only: true, source: "deployment" },
  retention: { automatic_deletion_enabled: false, policy_source: "unknown" },
  refresh_intervals_seconds: { list: 15, detail: 5 },
};
const silences = ["queue_timeout", "run_timeout", "execution_failed", "installation_unreachable"].map(rule => ({
  rule, version: "9007199254740993", silenced_until: rule === "queue_timeout" ? until : null, allowed_actions: ["alerts.configure"],
}));

it("keeps server deadlines and per-rule versions, omitting incomplete or malformed controls on older settings", () => {
  const data = parseAdminSettings({ ...settings, alert_silences: silences });
  expect(data?.alertSilences?.[0]).toEqual({ rule: "queue_timeout", version: "9007199254740993",
    silencedUntil: until, allowedActions: ["alerts.configure"] });
  expect(data?.alertSilences?.[1]?.silencedUntil).toBeNull();
  const replace = (patch: object) => [{ ...silences[0], ...patch }, ...silences.slice(1)];
  for (const alert_silences of [undefined, null, [], silences.slice(1), replace({ rule: "run_timeout" }),
    replace({ rule: "unknown" }), replace({ silenced_until: "bad" }), replace({ silenced_until: undefined }),
    replace({ version: "0" }), replace({ allowed_actions: ["alerts.manage"] })]) {
    const legacy = parseAdminSettings({ ...settings, alert_silences });
    expect(legacy?.scope).toBe(id);
    expect(legacy?.alertSilences).toBeUndefined();
  }
});

it("accepts explicit release or bounded whole minutes for a known rule", () => {
  const body = { rule: "queue_timeout", expectedVersion: "2", durationMinutes: 0, reason: "Maintenance" };
  for (const durationMinutes of [0, 1, 1440]) {
    expect(alertSilenceChangeSchema.parse({ ...body, durationMinutes }).durationMinutes).toBe(durationMinutes);
  }
  for (const change of [{ rule: "unknown" }, { rule: "future" }, { durationMinutes: -1 }, { durationMinutes: 1441 },
    { durationMinutes: 1.5 }, { durationMinutes: undefined }, { durationMinutes: null }, { durationMinutes: "0" },
    { reason: " " }, { expectedVersion: "0" }, { unexpected: true }]) {
    expect(alertSilenceChangeSchema.safeParse({ ...body, ...change }).success).toBe(false);
  }
});

it("supports previous complete silence rosters without accepting a missing original rule", () => {
  const streak = { ...silences[0], rule: "consecutive_failures" };
  const alert_silences = [streak, ...silences];
  expect(parseAdminSettings({ ...settings, alert_silences })?.alertSilences?.[0]).toMatchObject({ rule: streak.rule, silencedUntil: until });
  expect(parseAdminSettings({ ...settings, alert_silences: alert_silences.slice(0, -1) })?.alertSilences).toBeUndefined();
  expect(parseAdminSettings({ ...settings, alert_silences: [...alert_silences, streak] })?.alertSilences).toBeUndefined();
  expect(alertSilenceChangeSchema.safeParse({ rule: streak.rule, expectedVersion: "1", durationMinutes: 15, reason: "Maintenance" }).success).toBe(true);
});

it("requires the complete eight-rule roster once any new detector is present", () => {
  const extra = ["consecutive_failures", "installation_offline", "failure_rate", "capacity_shortage"]
    .map(rule => ({ ...silences[0], rule }));
  const rows = [...silences, ...extra];
  expect(parseAdminSettings({ ...settings, alert_silences: rows })?.alertSilences).toHaveLength(8);
  for (const item of extra) {
    expect(parseAdminSettings({ ...settings, alert_silences: rows.filter(row => row !== item) })?.alertSilences).toBeUndefined();
    expect(alertSilenceChangeSchema.safeParse({ rule: item.rule, expectedVersion: "1", durationMinutes: 30, reason: "Upgrade" }).success).toBe(true);
  }
});

it("sends an explicit zero and the original key when releasing a silence", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  try {
    const api = new ApiClient("https://admin.invalid");
    const key = "22222222-2222-4222-8222-222222222222";
    await expect(api.changeAdminAlertSilence(id, {
      expectedVersion: "2", rule: "queue_timeout", durationMinutes: 0, reason: "Finished",
    }, key)).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("https://admin.invalid/api/admin/alert-silences",
      expect.objectContaining({ method: "POST" }));
    const request = fetcher.mock.calls[0]?.[1];
    expect(new Headers(request.headers).get("Idempotency-Key")).toBe(key);
    expect(JSON.parse(request.body)).toEqual({
      organization_id: id, expected_version: "2", rule: "queue_timeout", duration_minutes: 0, reason: "Finished",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("binds silence receipts to the organization and retains only safe audit fields", () => {
  const operation = { id, actor_id: id, organization_id: id, target_id: id, target_kind: "alert_silence", kind: "alert.silence",
    state: "succeeded", result_code: "alert_silenced", confirmation: "not_required", reconciliation_state: "complete", version: 2 };
  expect(parseAdminAlertSilenceResult({ operation, target: { id } })?.operation.resultCode).toBe("alert_silenced");
  for (const patch of [{ kind: "alert.thresholds" }, { target_kind: "alert_thresholds" },
    { organization_id: "22222222-2222-4222-8222-222222222222" }]) {
    expect(parseAdminAlertSilenceResult({ operation: { ...operation, ...patch }, target: { id } })).toBeNull();
  }
  const before = { rule: "queue_timeout", version: "1", silenced_until: null };
  const after = { ...before, version: "2", silenced_until: until };
  const audit = parseAdminAudit({ ...envelope, items: [{ ...operation, actor_kind: "user", actor_user_id: id,
    actor_display_name: null, actor_snapshot_quality: "unknown", operation_id: id, action: operation.kind, phase: "applied",
    request_id: "req", reason: "Maintenance", before_state: { ...before, secret: "private" }, after_state: after, created_at: envelope.as_of }] });
  expect(audit?.items[0]?.beforeState).toEqual(before);
  expect(audit?.items[0]?.afterState).toEqual(after);
});
