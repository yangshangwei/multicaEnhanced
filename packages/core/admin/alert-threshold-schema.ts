import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import { adminReasonSchema, adminVersionSchema } from "./control-schema";
import { adminOperationSchema } from "./operation-schema";

export const alertMinutes = z.number().int().min(1).max(43200);
export const offlineAlertMinutes = z.number().int().min(3).max(1439);
export const alertThresholdsSchema = z.object({
  version: adminVersionSchema,
  source: z.enum(["deployment", "organization"]),
  queue_minutes: alertMinutes,
  run_minutes: alertMinutes,
  offline_minutes: offlineAlertMinutes.optional(),
  allowed_actions: z.array(z.literal("alerts.configure")),
}).transform(value => ({
  version: value.version, source: value.source, queueMinutes: value.queue_minutes,
  runMinutes: value.run_minutes, allowedActions: value.allowed_actions,
  ...(value.offline_minutes === undefined ? {} : { offlineMinutes: value.offline_minutes }),
}));

export const alertThresholdChangeSchema = z.strictObject({
  expectedVersion: adminVersionSchema,
  queueMinutes: alertMinutes,
  runMinutes: alertMinutes,
  offlineMinutes: offlineAlertMinutes.optional(),
  reason: adminReasonSchema,
});
export type AdminAlertThresholdChange = z.output<typeof alertThresholdChangeSchema>;

const resultSchema = z.object({
  operation: adminOperationSchema,
  target: z.object({ id: z.uuid() }),
}).refine(({ operation, target }) => operation.kind === "alert.thresholds" && operation.targetKind === "alert_thresholds" &&
  operation.targetId === target.id && operation.organizationId === target.id);
export const parseAdminAlertThresholdResult = (raw: unknown) =>
  parseWithFallback<z.output<typeof resultSchema> | null>(raw, resultSchema, null, { endpoint: "POST /api/admin/alert-thresholds", redact: true });
