import { z } from "zod";
import { canManageAdminAlerts } from "./roles";
import { parseWithFallback } from "../api/schema";
import { adminReasonSchema, adminVersionSchema, knownAdminAlertRules } from "./control-schema";
import { offlineAlertMinutes } from "./alert-threshold-schema";
import { adminOperationSchema } from "./operation-schema";
import { observationCount, observationInstant, observationPage } from "./observability-schema";

export const adminAlertRules = [...knownAdminAlertRules, "unknown"] as const;
export const adminAlertStatuses = ["open", "acknowledged", "resolved", "closed", "unknown"] as const;
export const adminAlertActions = ["acknowledge", "assign", "close"] as const;
export const adminAlertResolutions = ["handled", "no_action_needed", "retry_succeeded"] as const;
const resolutionCodes = [...adminAlertResolutions, "queue_left", "queue_below_threshold", "run_left", "run_below_threshold", "execution_finished",
  "daemon_reachable", "task_removed", "agent_succeeded", "failure_rate_normal", "capacity_available", "queue_drained"] as const;
export type AdminAlertAction = typeof adminAlertActions[number];
export interface AdminAlertChange {
  action: AdminAlertAction;
  expectedVersion: string;
  reason: string;
  assigneeId?: string | null;
  resolutionCode?: typeof adminAlertResolutions[number];
  relatedTaskId?: string | null;
}
const changeBase = { expectedVersion: adminVersionSchema, reason: z.string().trim().min(1).max(1000) };
// Old unresolved drafts still need to be readable for original-key lookups.
export const storedAlertChangeSchema = z.discriminatedUnion("action", [
  z.object({ ...changeBase, action: z.literal("acknowledge") }),
  z.object({ ...changeBase, action: z.literal("assign"), assigneeId: z.uuid().nullable() }),
  z.object({ ...changeBase, action: z.literal("close"), resolutionCode: z.enum(adminAlertResolutions).optional(), relatedTaskId: z.uuid().nullable().optional() })
    .refine(value => value.resolutionCode === "retry_succeeded" ? !!value.relatedTaskId : !value.relatedTaskId),
]);
export const adminAlertChangeSchema = storedAlertChangeSchema.refine(input => adminReasonSchema.safeParse(input.reason).success);
const optionalTime = observationInstant.nullish().transform(value => value ?? null);
const optionalId = z.uuid().nullish().transform(value => value ?? null);

const criticalWindow = z.object({
  window_from: observationInstant, window_to: observationInstant, total: observationCount.min(20), failed: observationCount,
}).refine(row => Date.parse(row.window_from) < Date.parse(row.window_to) && row.failed <= row.total && row.failed / row.total >= 0.4)
  .transform(row => ({ windowFrom: row.window_from, windowTo: row.window_to, total: row.total, failed: row.failed }));

const triggerEvidence = {
  installation_offline: z.object({ last_seen_at: observationInstant, offline_minutes: offlineAlertMinutes })
    .transform(row => ({ rule: "installation_offline" as const, lastSeenAt: row.last_seen_at, offlineMinutes: row.offline_minutes })),
  failure_rate: z.object({
    window_from: observationInstant, window_to: observationInstant, total: observationCount.positive(), failed: observationCount,
    previous_total: observationCount, previous_failed: observationCount, affected_workspaces: observationCount,
    top_failure_code: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/).catch("unknown"),
    critical_window: criticalWindow.nullish(),
  }).refine(row => Date.parse(row.window_from) < Date.parse(row.window_to) && row.failed <= row.total &&
    row.previous_failed <= row.previous_total && row.affected_workspaces <= row.failed &&
    (!row.critical_window || Date.parse(row.critical_window.windowTo) > Date.parse(row.window_to)))
    .transform(row => ({
      rule: "failure_rate" as const, windowFrom: row.window_from, windowTo: row.window_to, total: row.total, failed: row.failed,
      previousTotal: row.previous_total, previousFailed: row.previous_failed, affectedWorkspaces: row.affected_workspaces, topFailureCode: row.top_failure_code,
      criticalWindow: row.critical_window ?? null,
    })),
  capacity_shortage: z.object({
    queued: observationCount.positive(), oldest_queued_at: observationInstant,
    reason: z.enum(["concurrency_full", "runtime_unavailable", "admission_stopped", "no_runtime", "serialization",
      "permission_unavailable", "reserved", "unknown"]).catch("unknown"),
  }).transform(row => ({
    rule: "capacity_shortage" as const, queued: row.queued, oldestQueuedAt: row.oldest_queued_at, reason: row.reason,
  })),
};

export const adminAlertSchema = z.object({
  id: z.uuid(), organization_id: z.uuid(), rule: z.enum(adminAlertRules).catch("unknown"), severity: z.enum(["warning", "critical", "unknown"]).catch("unknown"),
  status: z.enum(adminAlertStatuses).catch("unknown"), subject_kind: z.enum(["installation", "task", "agent", "organization", "unknown"]).catch("unknown"), subject_id: z.uuid(),
  evidence: z.unknown().optional(), agent_detail_available: z.boolean().catch(false),
  failure_task_ids: z.array(z.uuid()).length(3).refine(ids => new Set(ids.map(id => id.toLowerCase())).size === 3).nullish(),
  subject_name: z.string().nullish(), subject_workspace_name: z.string().nullish(), assignee_name: z.string().nullish(),
  first_seen_at: observationInstant, last_seen_at: observationInstant, occurrence_count: observationCount, assignee_id: optionalId,
  acknowledged_at: optionalTime, resolved_at: optionalTime, closed_at: optionalTime, version: adminVersionSchema,
  resolution_code: z.enum(resolutionCodes).nullish().catch(null).transform(value => value ?? null), related_task_id: optionalId,
  condition_active: z.boolean().nullish().transform(value => value ?? null), allowed_actions: z.array(z.string()).nullish().transform(value => value ?? []),
}).refine(value => {
  switch (value.rule) {
    case "consecutive_failures":
    case "capacity_shortage": return value.subject_kind === "agent";
    case "installation_offline": return value.subject_kind === "installation";
    case "failure_rate": return value.subject_kind === "organization" && value.subject_id === value.organization_id;
    default: return true;
  }
}).transform(({ rule, evidence, ...rest }, ctx) => {
  const schema = rule === "installation_offline" || rule === "failure_rate" || rule === "capacity_shortage" ? triggerEvidence[rule] : null;
  const parsed = schema && evidence != null ? schema.safeParse(evidence) : null;
  if (parsed && !parsed.success) {
    ctx.addIssue({ code: "custom", path: ["evidence"], message: "Invalid alert trigger evidence" });
    return z.NEVER;
  }
  const trigger = parsed?.data;
  if (trigger) {
    // The original alert timestamps are only precise to the second.
    const opening = Date.parse(rest.first_seen_at);
    const observed = trigger.rule === "installation_offline" ? Date.parse(trigger.lastSeenAt) + trigger.offlineMinutes * 60_000
      : Date.parse(trigger.rule === "failure_rate" ? trigger.windowTo : trigger.oldestQueuedAt);
    if (observed >= opening + 1000) {
      ctx.addIssue({ code: "custom", path: ["evidence"], message: "Evidence is newer than the alert" });
      return z.NEVER;
    }
  }
  return { ...rest, rule, evidence: trigger ?? null };
}).transform(value => ({
  id: value.id, organizationId: value.organization_id, rule: value.rule, severity: value.severity, status: value.status, subjectKind: value.subject_kind, subjectId: value.subject_id,
  agentDetailAvailable: value.subject_kind === "agent" && value.agent_detail_available === true,
  subjectName: value.subject_name?.trim() || null, subjectWorkspaceName: value.subject_workspace_name?.trim() || null,
  assigneeName: value.assignee_id ? value.assignee_name?.trim() || null : null,
  firstSeenAt: value.first_seen_at, lastSeenAt: value.last_seen_at, occurrenceCount: value.occurrence_count, assigneeId: value.assignee_id,
  acknowledgedAt: value.acknowledged_at, resolvedAt: value.resolved_at, closedAt: value.closed_at, version: value.version, resolutionCode: value.resolution_code,
  relatedTaskId: value.related_task_id, failureTaskIds: value.rule === "consecutive_failures" ? value.failure_task_ids ?? null : null,
  conditionActive: value.condition_active, allowedActions: value.allowed_actions, evidence: value.evidence,
}));
const list = z.object({ ...observationPage, items: z.array(adminAlertSchema) }).transform(value => ({ items: value.items, scope: value.scope, asOf: value.as_of, dataQuality: value.data_quality, nextCursor: value.next_cursor }));
const result = z.object({ operation: adminOperationSchema, target: adminAlertSchema });
export type AdminAlert = z.output<typeof adminAlertSchema>;
export type AdminAlerts = z.output<typeof list>;
export type AdminAlertResult = z.output<typeof result>;
export const parseAdminAlert = (raw: unknown): AdminAlert | null => parseWithFallback(raw, adminAlertSchema, null, { endpoint: "GET /api/admin/alerts/:id", redact: true });
export const parseAdminAlerts = (raw: unknown): AdminAlerts | null => parseWithFallback(raw, list, null, { endpoint: "GET /api/admin/alerts", redact: true });
export const parseAdminAlertResult = (raw: unknown): AdminAlertResult | null => parseWithFallback(raw, result, null, { endpoint: "POST /api/admin/alerts/:id/action", redact: true });
export function canControlAlert(role: string | undefined, alert: AdminAlert, action: AdminAlertAction): boolean {
  if (!canManageAdminAlerts(role) || alert.rule === "unknown" || alert.status === "unknown" || alert.status === "closed" || !alert.allowedActions.includes(action)) return false;
  if (action === "acknowledge") return alert.status === "open";
  if (action === "close") return alert.rule === "execution_failed" || alert.status === "resolved" && alert.conditionActive === false;
  return true;
}
