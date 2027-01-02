import { z } from "zod";
import { canManageAdminExecutions } from "./roles";

// Matches validateAdminReason in platform_admin.go. JavaScript string length counts UTF-16 units.
const utf8 = new TextEncoder();
export const adminReasonSchema = z.string().trim().min(1)
  .refine(reason => !reason.includes("\0") && utf8.encode(reason).length <= 1000);

// PostgreSQL bigint versions cross the wire as decimal strings.
export const adminVersionSchema = z.union([
  z.string().regex(/^[1-9]\d{0,18}$/).refine(value => value.length < 19 || value <= "9223372036854775807"),
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String),
]);
export const knownAdminAlertRules = [
  "installation_unreachable", "queue_timeout", "execution_failed", "run_timeout", "consecutive_failures",
  "installation_offline", "failure_rate", "capacity_shortage",
] as const;
export const executionFenceSchema = z.object({
  runtime_id: z.uuid().nullable(),
  dispatched_at: z.iso.datetime({ offset: true }).nullable(),
  target_version: adminVersionSchema,
}).transform(value => ({ runtimeId: value.runtime_id, dispatchedAt: value.dispatched_at, targetVersion: value.target_version }));
export type AdminExecutionFence = z.output<typeof executionFenceSchema>;
export interface AdminAdmissionChange {
  admission: "accepting" | "stopped";
  expectedAdmissionVersion: string;
  reason: string;
}
export const adminBatchAdmissionChangeSchema = z.strictObject({
  admission: z.enum(["accepting", "stopped"]),
  expectedAdmissionVersion: adminVersionSchema,
  reason: adminReasonSchema,
  batchItem: z.strictObject({
    actorId: z.uuid(),
    group: z.string().refine(value => !value.includes("\0") && utf8.encode(value).length <= 128),
  }),
});
export type AdminBatchAdmissionChange = z.output<typeof adminBatchAdmissionChangeSchema>;
export interface AdminExecutionCancellation {
  expectedExecutionFence: AdminExecutionFence;
  reason: string;
}
// Closing execution is not offered: it needs a durable freeze the server lacks.
export const adminCollaborationGateActions = ["open_creation", "close_creation"] as const;
export type AdminCollaborationGateAction = typeof adminCollaborationGateActions[number];
// Opening execution carries the epoch the administrator saw; every close
// raises it, so a late original request cannot reopen a later close.
export type AdminCollaborationGateChange =
  { action: "open_creation" | "close_creation"; reason: string };
export function canControlAdmission(role: string | undefined, target: {
  lifecycle: string; admission: string; allowedActions?: readonly string[]; admissionVersion?: string;
}): "stopped" | "accepting" | null {
  if (!canManageAdminExecutions(role) || target.lifecycle !== "active" || !adminVersionSchema.safeParse(target.admissionVersion).success) return null;
  if (target.admission === "accepting" && target.allowedActions?.includes("stop_admission")) return "stopped";
  if (target.admission === "stopped" && target.allowedActions?.includes("resume_admission")) return "accepting";
  return null;
}
export function canCancelExecution(role: string | undefined, target: {
  status: string; allowedActions?: readonly string[]; executionFence?: AdminExecutionFence | null;
}): boolean {
  return canManageAdminExecutions(role) && target.allowedActions?.includes("cancel") === true && !!target.executionFence &&
    ["queued", "deferred", "dispatched", "running", "waiting_local_directory"].includes(target.status);
}
