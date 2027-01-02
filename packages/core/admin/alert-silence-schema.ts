import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import { adminReasonSchema, adminVersionSchema, knownAdminAlertRules } from "./control-schema";
import { adminOperationSchema } from "./operation-schema";

const rule = z.enum(knownAdminAlertRules);
export type AdminAlertSilenceRule = z.output<typeof rule>;
const silence = z.object({
  rule,
  version: adminVersionSchema,
  silenced_until: z.iso.datetime({ offset: true }).nullable(),
  allowed_actions: z.array(z.literal("alerts.configure")).max(1),
}).transform(value => ({
  rule: value.rule, version: value.version, silencedUntil: value.silenced_until, allowedActions: value.allowed_actions,
}));
export const alertSilencesSchema = z.array(silence).refine(rows => {
  const rules = new Set(rows.map(row => row.rule));
  // Older deployments advertise the first four or five rules, in any order.
  const complete = rows.length === 4 || rows.length === 5 || rows.length === knownAdminAlertRules.length;
  return complete && rules.size === rows.length && knownAdminAlertRules.slice(0, rows.length).every(name => rules.has(name));
});

export const alertSilenceChangeSchema = z.strictObject({
  rule,
  expectedVersion: adminVersionSchema,
  // An explicit zero releases the silence early. Missing minutes must never do so.
  durationMinutes: z.number().int().min(0).max(1440),
  reason: adminReasonSchema,
});
export type AdminAlertSilenceChange = z.output<typeof alertSilenceChangeSchema>;

const resultSchema = z.object({
  operation: adminOperationSchema,
  target: z.object({ id: z.uuid() }),
}).refine(({ operation, target }) => operation.kind === "alert.silence" && operation.targetKind === "alert_silence" &&
  operation.targetId === target.id && operation.organizationId === target.id);
export const parseAdminAlertSilenceResult = (raw: unknown) =>
  parseWithFallback<z.output<typeof resultSchema> | null>(raw, resultSchema, null, { endpoint: "POST /api/admin/alert-silences", redact: true });
