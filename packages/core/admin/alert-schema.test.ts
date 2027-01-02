// @vitest-environment node
import { expect, it } from "vitest";
import { parseAdminAlert, parseAdminAlertResult, canControlAlert, adminAlertChangeSchema } from "./alert-schema";
const id = "11111111-1111-4111-8111-111111111111";
const raw = { id, organization_id: id, rule: "execution_failed", severity: "warning", status: "open", subject_kind: "task", subject_id: id,
  first_seen_at: "2026-10-01T00:00:00Z", last_seen_at: "2026-10-01T00:00:00Z", occurrence_count: 1, version: "9223372036854775807", allowed_actions: ["acknowledge", "assign", "close"] };
it("keeps versions lossless and strips private diagnostic content", () => {
  const alert = parseAdminAlert({ ...raw, error: "PRIVATE EXCEPTION", prompt: "PRIVATE PROMPT" });
  expect(alert).toMatchObject({ version: raw.version, assigneeId: null, resolutionCode: null });
  expect(JSON.stringify(alert)).not.toContain("PRIVATE");
});
it("unknown rules and states never enable controls, and observers never write", () => {
  const alert = parseAdminAlert(raw)!;
  expect(canControlAlert("super_admin", alert, "close")).toBe(true);
  expect(canControlAlert("platform_observer", alert, "close")).toBe(false);
  expect(canControlAlert("super_admin", parseAdminAlert({ ...raw, rule: "future", status: "future" })!, "close")).toBe(false);
  expect(canControlAlert("super_admin", { ...alert, status: "closed" }, "assign")).toBe(false);
  expect(canControlAlert("super_admin", { ...alert, rule: "queue_timeout", status: "resolved", conditionActive: null }, "close")).toBe(false);
  expect(canControlAlert("super_admin", { ...alert, rule: "queue_timeout", status: "resolved", conditionActive: false }, "close")).toBe(true);
});
it("never treats a missing operation receipt as mutation success", () => {
  expect(parseAdminAlertResult({ target: raw })).toBeNull();
  expect(parseAdminAlert({ ...raw, id: "wrong" })).toBeNull();
});
it("allows recovered non-failure alerts to close without an execution-failure disposition", () => {
  expect(adminAlertChangeSchema.safeParse({ action: "close", expectedVersion: "2", reason: "Recovery verified" }).success).toBe(true);
  expect(adminAlertChangeSchema.safeParse({ action: "close", expectedVersion: "2", reason: "Recovery verified", relatedTaskId: id }).success).toBe(false);
});
it("keeps automatic recovery evidence distinct from manually selectable dispositions", () => {
  expect(parseAdminAlert({ ...raw, rule: "queue_timeout", status: "resolved", resolution_code: "queue_left", condition_active: false })).toMatchObject({ resolutionCode: "queue_left" });
  expect(parseAdminAlert({ ...raw, rule: "queue_timeout", status: "resolved", resolution_code: "task_removed", condition_active: false })).toMatchObject({ resolutionCode: "task_removed" });
  expect(adminAlertChangeSchema.safeParse({ action: "close", expectedVersion: "2", reason: "Close recovered alert", resolutionCode: "queue_left" }).success).toBe(false);
});
it("validates the trimmed 1000-byte boundary without counting UTF-16 characters", () => {
  const parse = (reason: string) => adminAlertChangeSchema.safeParse({ action: "acknowledge", expectedVersion: "1", reason }).success;
  expect(parse("  " + "界".repeat(333) + "a ")).toBe(true);
  expect(parse("界".repeat(334))).toBe(false);
  expect(parse("⚠️".repeat(167))).toBe(false);
  expect(parse("foo\0bar")).toBe(false);
});
it("accepts scoped object names without inventing absent names on older deployments", () => {
  expect(parseAdminAlert({ ...raw, subject_name: "OPS-3", subject_workspace_name: "Field", assignee_id: id, assignee_name: "Alex" }))
    .toMatchObject({ subjectName: "OPS-3", subjectWorkspaceName: "Field", assigneeName: "Alex" });
  expect(parseAdminAlert(raw)?.assigneeName).toBeNull();
});

it("requires actual recovery before closing a run timeout", () => {
  const current = parseAdminAlert({ ...raw, rule: "run_timeout", condition_active: true })!;
  expect(canControlAlert("on_call", current, "acknowledge")).toBe(true);
  expect(canControlAlert("on_call", current, "close")).toBe(false);
  const recovered = parseAdminAlert({ ...raw, rule: "run_timeout", condition_active: false, status: "resolved", resolution_code: "run_left" })!;
  expect(recovered.resolutionCode).toBe("run_left");
  expect(canControlAlert("on_call", recovered, "close")).toBe(true);
});

it("keeps the original three failures in order and requires recovery before closing a streak", () => {
  const failures = ["aaaaaaaa-1111-4111-8111-111111111111", "bbbbbbbb-1111-4111-8111-111111111111", "cccccccc-1111-4111-8111-111111111111"];
  const streak = { ...raw, rule: "consecutive_failures", subject_kind: "agent", condition_active: true, failure_task_ids: failures };
  const active = parseAdminAlert(streak)!;
  expect(active).toMatchObject({ rule: "consecutive_failures", subjectKind: "agent", failureTaskIds: failures });
  expect(canControlAlert("on_call", active, "acknowledge")).toBe(true);
  expect(canControlAlert("on_call", active, "close")).toBe(false);
  const recovered = parseAdminAlert({ ...streak, status: "resolved", condition_active: false,
    related_task_id: id, resolution_code: "agent_succeeded" })!;
  expect(recovered).toMatchObject({ relatedTaskId: id, resolutionCode: "agent_succeeded", failureTaskIds: failures });
  expect(canControlAlert("on_call", recovered, "close")).toBe(true);
  expect(adminAlertChangeSchema.safeParse({ action: "close", expectedVersion: "2", reason: "Reviewed", resolutionCode: "agent_succeeded" }).success).toBe(false);
  for (const failure_task_ids of [failures.slice(1), [...failures, id], [...failures.slice(1), "invalid"],
    [failures[0], failures[0]!.toUpperCase(), failures[2]]]) {
    expect(parseAdminAlert({ ...streak, failure_task_ids })).toBeNull();
  }
  expect(parseAdminAlert({ ...streak, subject_kind: "task" })).toBeNull();
  expect(parseAdminAlert(raw)?.failureTaskIds).toBeNull();
});

it("binds each new detector's trigger evidence to its subject and drops unrelated fields", () => {
  const offline = { ...raw, rule: "installation_offline", subject_kind: "installation",
    evidence: { last_seen_at: "2026-09-30T23:30:00Z", offline_minutes: 30, diagnostic: "private" } };
  expect(parseAdminAlert(offline)?.evidence).toEqual({
    rule: "installation_offline", lastSeenAt: offline.evidence.last_seen_at, offlineMinutes: 30,
  });
  const rate = { ...raw, rule: "failure_rate", subject_kind: "organization",
    evidence: { window_from: "2026-09-30T23:45:00Z", window_to: raw.first_seen_at, total: 25, failed: 10,
      previous_total: 0, previous_failed: 0, affected_workspaces: 2, top_failure_code: "idle_watchdog" } };
  expect(parseAdminAlert(rate)).toMatchObject({ subjectKind: "organization", evidence: {
    rule: "failure_rate", failed: 10, total: 25, previousTotal: 0, previousFailed: 0, affectedWorkspaces: 2,
    windowFrom: rate.evidence.window_from, windowTo: raw.first_seen_at, topFailureCode: "idle_watchdog",
  } });
  const capacity = { ...raw, rule: "capacity_shortage", subject_kind: "agent",
    evidence: { queued: 4, reason: "concurrency_full", oldest_queued_at: offline.evidence.last_seen_at } };
  expect(parseAdminAlert(capacity)?.evidence).toEqual({
    rule: "capacity_shortage", queued: 4, reason: "concurrency_full", oldestQueuedAt: offline.evidence.last_seen_at,
  });
  for (const alert of [offline, rate, capacity]) {
    expect(parseAdminAlert({ ...alert, subject_kind: "task" })).toBeNull();
    expect(parseAdminAlert({ ...alert, evidence: null })?.evidence).toBeNull();
  }
  expect(parseAdminAlert({ ...rate, subject_id: "22222222-2222-4222-8222-222222222222" })).toBeNull();
  for (const patch of [{ failed: 26 }, { previous_failed: 1 }, { window_from: raw.first_seen_at }, { total: -1 }]) {
    expect(parseAdminAlert({ ...rate, evidence: { ...rate.evidence, ...patch } })).toBeNull();
  }
  expect(parseAdminAlert({ ...capacity, evidence: offline.evidence })).toBeNull();
  for (const alert of [offline, rate, capacity]) {
    expect(parseAdminAlert({ ...alert, first_seen_at: "2026-09-01T00:00:00Z" })).toBeNull();
  }
  expect(parseAdminAlert({ ...rate, evidence: { ...rate.evidence, window_to: "2026-10-01T00:00:00.988780Z" } })).not.toBeNull();
  expect(parseAdminAlert({ ...capacity, evidence: { ...capacity.evidence, reason: "future" } })?.evidence)
    .toMatchObject({ reason: "unknown" });
  expect(parseAdminAlert({ ...raw, rule: "future", evidence: { message: "private" } })?.evidence).toBeNull();
});

it("preserves the opening sample when a later failure-rate window reaches critical severity", () => {
  const opening = { window_from: "2026-09-30T23:45:00Z", window_to: raw.first_seen_at, total: 25, failed: 5,
    previous_total: 20, previous_failed: 1, affected_workspaces: 2, top_failure_code: "idle_watchdog" };
  const critical = { window_from: "2026-09-30T23:45:15Z", window_to: "2026-10-01T00:00:15Z", total: 20, failed: 8 };
  const parse = (critical_window: unknown) => parseAdminAlert({
    ...raw, severity: "critical", rule: "failure_rate", subject_kind: "organization",
    evidence: { ...opening, critical_window },
  });
  expect(parse({ ...critical, details: "private" })?.evidence).toMatchObject({
    windowFrom: opening.window_from, windowTo: opening.window_to, failed: 5, total: 25,
    criticalWindow: { windowFrom: critical.window_from, windowTo: critical.window_to, total: 20, failed: 8 },
  });
  expect(JSON.stringify(parse({ ...critical, details: "private" }))).not.toContain("private");
  for (const patch of [{ failed: 7 }, { total: 19 }, { failed: 21 }, { window_to: opening.window_to },
    { window_to: "2026-09-30T23:59:59Z" }, { window_from: critical.window_to }, { window_from: "invalid" }]) {
    expect(parse({ ...critical, ...patch })).toBeNull();
  }
});

it.each(["failure_rate_normal", "capacity_available", "queue_drained"])("keeps %s automatic", resolutionCode => {
  expect(parseAdminAlert({ ...raw, resolution_code: resolutionCode })?.resolutionCode).toBe(resolutionCode);
  expect(adminAlertChangeSchema.safeParse({ action: "close", reason: "Reviewed", expectedVersion: "2", resolutionCode }).success).toBe(false);
});

it("allows a detail link only for an explicitly available agent subject", () => {
  const agent = { ...raw, rule: "consecutive_failures", subject_kind: "agent" };
  expect(parseAdminAlert({ ...agent, agent_detail_available: true })?.agentDetailAvailable).toBe(true);
  expect(parseAdminAlert({ ...raw, agent_detail_available: true })?.agentDetailAvailable).toBe(false);
  for (const agent_detail_available of [undefined, null, false, "true", 1]) {
    expect(parseAdminAlert({ ...agent, agent_detail_available })?.agentDetailAvailable).toBe(false);
  }
});
