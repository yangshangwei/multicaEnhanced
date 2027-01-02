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
