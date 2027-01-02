import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import { adminAlertRules } from "./alert-schema";
import { alertMinutes } from "./alert-threshold-schema";
import { observationCount, observationInstant, observationPage, observationWindowSchema } from "./observability-schema";

export const adminDeliveryChannels = ["webhook", "wecom", "dingtalk", "feishu", "email", "escalation"] as const;
export const adminDeliveryStatuses = ["queued", "delivered", "failed", "suppressed"] as const;
const channel = z.enum([...adminDeliveryChannels, "unknown"]).catch("unknown");
const errorCode = z.enum(["network", "rate_limited", "server_error", "rejected", "invalid_response", "lease_expired", "unknown"]).catch("unknown");

const delivery = z.object({
  id: z.uuid(), alert_id: z.uuid(), channel, event: z.enum(["opened", "escalated", "recovered", "unknown"]).catch("unknown"),
  rule: z.enum(adminAlertRules).catch("unknown"), severity: z.enum(["warning", "critical", "unknown"]).catch("unknown"),
  observed_at: observationInstant, status: z.enum([...adminDeliveryStatuses, "unknown"]).catch("unknown"),
  attempts: observationCount, error_code: errorCode.nullable(), retry_at: observationInstant.nullable(), finished_at: observationInstant.nullable(),
  silenced_until: observationInstant.nullish(), scheduled_at: observationInstant.nullish(),
  group_id: z.uuid().nullish(), group_size: z.number().int().min(2).max(10).nullish(),
}).refine(row => row.status !== "delivered" || (row.attempts > 0 && row.finished_at !== null && row.error_code === null))
  .refine(row => row.status !== "suppressed" || (row.finished_at !== null && row.retry_at === null))
  .refine(row => row.silenced_until == null || row.status === "queued")
  .refine(row => row.scheduled_at == null || (row.channel === "escalation" && row.event === "escalated" &&
    row.status === "queued" && row.attempts === 0 && row.retry_at === null))
  .refine(row => (row.group_id == null) === (row.group_size == null))
  .transform(row => ({
    id: row.id, alertId: row.alert_id, channel: row.channel, event: row.event, rule: row.rule, severity: row.severity,
    observedAt: row.observed_at, status: row.status, attempts: row.attempts, errorCode: row.error_code,
    retryAt: row.retry_at, finishedAt: row.finished_at, silencedUntil: row.silenced_until ?? null, scheduledAt: row.scheduled_at ?? null,
    groupId: row.group_id ?? null, groupSize: row.group_size ?? null,
  }));

const page = z.object({
  ...observationPage, window: observationWindowSchema, channels: z.array(channel), invalid_channels: z.array(channel), items: z.array(delivery),
  escalation_minutes: alertMinutes.nullish(),
}).transform(value => ({
  items: value.items, scope: value.scope, asOf: value.as_of, dataQuality: value.data_quality,
  nextCursor: value.next_cursor, window: value.window, channels: value.channels, invalidChannels: value.invalid_channels,
  escalationMinutes: value.escalation_minutes ?? null,
}));
export type AdminAlertDeliveries = z.output<typeof page>;
export const parseAdminAlertDeliveries = (raw: unknown): AdminAlertDeliveries | null => parseWithFallback(raw, page, null, { endpoint: "GET /api/admin/alert-deliveries", redact: true });
