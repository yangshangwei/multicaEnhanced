import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import { observationCount, observationEnvelope, observationInstant, observationWindowSchema } from "./observability-schema";

const minute = 60_000;
const ratio = z.number().min(0).max(1);
const resourceMetric = (value: z.ZodNumber) => z.object({
  value: value.nullable(), received_at: observationInstant.nullable(), samples: observationCount, coverage: ratio.nullable(),
}).refine(item => item.samples === 0
  ? item.value === null && item.received_at === null
  : item.value !== null && item.received_at !== null);
const gap = z.object({
  time_from: observationInstant, time_to: observationInstant,
  reason_code: z.enum(["not_sampled", "no_authorized_binding", "heartbeat_missing", "clock_invalid",
    "monitoring_incomplete", "evidence_incomplete", "liveness_unavailable", "conflicting_evidence", "unknown"]).catch("unknown"),
}).transform(value => ({ timeFrom: value.time_from, timeTo: value.time_to, reasonCode: value.reason_code }));

function agrees(value: number | null, numerator: number, denominator: number) {
  return denominator === 0 ? value === null : value !== null && Math.abs(value - numerator / denominator) < 1e-9;
}

const history = z.object({
  ...observationEnvelope,
  data_quality: z.enum(["complete", "partial", "unknown"]),
  deployment_id: z.uuid(), installation_id: z.uuid(), interval_seconds: z.literal(60),
  window: observationWindowSchema, effective_window: observationWindowSchema.nullable(),
  monitoring_started_at: observationInstant.nullable(), retired_at: observationInstant.nullable(),
  expected: observationCount, reachable: observationCount, unreachable: observationCount,
  unknown: observationCount, missing: observationCount, online_rate: ratio.nullable(), coverage: ratio.nullable(),
  gap_count: observationCount, gaps_truncated: z.boolean(), gaps: z.array(gap).max(100),
  resources: z.object({
    cpu_busy_ratio: resourceMetric(ratio), memory_used_ratio: resourceMetric(ratio),
    disk_available_bytes: resourceMetric(observationCount), network_rx_bytes_per_second: resourceMetric(observationCount),
    network_tx_bytes_per_second: resourceMetric(observationCount),
  }).optional(),
}).refine(value => {
  const valid = value.reachable + value.unreachable;
  if (value.expected !== valid + value.unknown + value.missing ||
    !agrees(value.online_rate, value.reachable, valid) || !agrees(value.coverage, valid, value.expected)) return false;

  const start = Date.parse(value.window.timeFrom);
  const end = Date.parse(value.window.timeTo);
  const asOf = Date.parse(value.as_of);
  if (end > asOf || end - start > 31 * 86_400_000) return false;
  const effective = value.effective_window;
  const from = effective ? Date.parse(effective.timeFrom) : 0;
  const to = effective ? Date.parse(effective.timeTo) : 0;
  if (effective && (!value.monitoring_started_at || effective.timezone !== value.window.timezone ||
    from < start || from < Date.parse(value.monitoring_started_at) || to > end ||
    (value.retired_at && to > Date.parse(value.retired_at)))) return false;
  if (from % minute || to % minute || (to - from) / minute !== value.expected) return false;

  if (value.data_quality === "complete" && (value.expected !== valid || from !== start || to !== end)) return false;
  if (value.gap_count > value.missing + value.unknown || value.gaps.length !== Math.min(100, value.gap_count) ||
    value.gaps_truncated !== (value.gap_count > value.gaps.length)) return false;
  let boundary = to;
  let missing = 0, unknown = 0;
  for (const item of value.gaps) {
    const left = Date.parse(item.timeFrom), right = Date.parse(item.timeTo);
    if (left % minute || right % minute || left < from || right <= left || right > boundary) return false;
    boundary = left;
    if (item.reasonCode === "not_sampled") missing += (right - left) / minute;
    else unknown += (right - left) / minute;
  }
  if (missing > value.missing || unknown > value.unknown) return false;
  if (!value.gaps_truncated && (missing !== value.missing || unknown !== value.unknown)) return false;
  if (value.gaps_truncated) {
    const omitted = value.missing - missing + value.unknown - unknown;
    if (omitted < value.gap_count - value.gaps.length || omitted > (boundary - from) / minute) return false;
  }

  return Object.values(value.resources ?? {}).every(item => {
    if (item.samples > value.expected || !agrees(item.coverage, item.samples, value.expected)) return false;
    if (!item.received_at) return true;
    // At most one reading can belong to each minute through the last receipt.
    const latest = Date.parse(item.received_at);
    return latest >= from + (item.samples - 1) * minute && latest < to;
  });
}).transform(value => ({
  scope: value.scope, deploymentId: value.deployment_id, installationId: value.installation_id,
  asOf: value.as_of, dataQuality: value.data_quality, window: value.window, effectiveWindow: value.effective_window,
  monitoringStartedAt: value.monitoring_started_at, retiredAt: value.retired_at, intervalSeconds: value.interval_seconds,
  expected: value.expected, reachable: value.reachable, unreachable: value.unreachable, unknown: value.unknown,
  missing: value.missing, onlineRate: value.online_rate, coverage: value.coverage, gapCount: value.gap_count,
  gapsTruncated: value.gaps_truncated, gaps: value.gaps, resources: value.resources,
}));

export type AdminInstallationTelemetry = z.output<typeof history>;
export function parseAdminInstallationTelemetry(raw: unknown): AdminInstallationTelemetry | null {
  return parseWithFallback(raw, history, null, { endpoint: "GET /api/admin/installations/:id/telemetry", redact: true });
}
