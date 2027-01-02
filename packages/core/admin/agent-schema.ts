import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import { isReservedSlug } from "../paths/reserved-slugs";
import { observationCount, observationEnvelope, observationInstant, observationPage, observationWindowSchema } from "./observability-schema";
import { adminModelIdPattern } from "./view-params";

const label = z.string().nullish().transform(value => value?.trim() || null);
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).refine(value => !isReservedSlug(value));
const percentile = z.number().nonnegative().nullable();
const duration = z.object({ p50: percentile, p95: percentile, samples: observationCount })
  .refine(({ samples, p50, p95 }) => samples === 0
    ? p50 === null && p95 === null
    : p50 !== null && p95 !== null && p50 <= p95);

const tokens = observationCount.nullable();
const usage = z.object({
  total_tokens: tokens, input_tokens: tokens, output_tokens: tokens, cache_read_tokens: tokens, cache_write_tokens: tokens,
  reported_tasks: observationCount, missing_tasks: observationCount, unpriced_tasks: observationCount,
  reported_cost_usd_ticks: z.string().regex(/^\d+$/).nullable(),
}).refine(value => {
  const counts = [value.total_tokens, value.input_tokens, value.output_tokens, value.cache_read_tokens, value.cache_write_tokens];
  if (value.unpriced_tasks > value.reported_tasks) return false;
  if (value.reported_tasks === 0) return counts.every(count => count === null) && value.reported_cost_usd_ticks === null;
  return counts.every(count => count !== null);
}).transform(value => ({
  totalTokens: value.total_tokens, inputTokens: value.input_tokens, outputTokens: value.output_tokens,
  cacheReadTokens: value.cache_read_tokens, cacheWriteTokens: value.cache_write_tokens,
  reportedTasks: value.reported_tasks, missingTasks: value.missing_tasks, unpricedTasks: value.unpriced_tasks,
  reportedCostUsdTicks: value.reported_cost_usd_ticks,
}));

const lastFailure = z.object({
  id: z.uuid(), completed_at: observationInstant, code: z.string().regex(/^[a-z][a-z0-9_.]{0,127}$/).catch("unknown"),
}).transform(value => ({ id: value.id, completedAt: value.completed_at, code: value.code }));

const agent = z.object({
  id: z.uuid(), workspace_id: z.uuid(), archived: z.boolean(),
  name: label, workspace_name: label, workspace_slug: slug.nullish().catch(null),
  model: z.string().regex(adminModelIdPattern).nullish().catch(null),
  runtime_id: z.uuid().nullish(), runtime_label: label, provider: label, installation_id: z.uuid().nullish(),
  completed: observationCount, failed: observationCount, cancelled: observationCount,
  success_rate: z.number().min(0).max(1).nullable(), run_seconds: duration, last_failure: lastFailure.nullable(), usage,
}).refine(value => (value.completed + value.failed === 0) === (value.success_rate === null))
  .transform(value => {
    const runtimeId = value.archived ? null : value.runtime_id ?? null;
    return {
      id: value.id, workspaceId: value.workspace_id, archived: value.archived, name: value.name,
      workspaceName: value.workspace_name, workspaceSlug: value.workspace_slug ?? null, model: value.model ?? null,
      runtimeId, runtimeLabel: runtimeId ? value.runtime_label : null, provider: runtimeId ? value.provider : null,
      installationId: runtimeId ? value.installation_id ?? null : null,
      completed: value.completed, failed: value.failed, cancelled: value.cancelled, successRate: value.success_rate,
      runSeconds: value.run_seconds, lastFailure: value.last_failure, usage: value.usage,
    };
  });

const page = z.object({ ...observationPage, window: observationWindowSchema, items: z.array(agent).max(100) })
  .transform(value => ({
    scope: value.scope, asOf: value.as_of, window: value.window, dataQuality: value.data_quality,
    nextCursor: value.next_cursor, items: value.items,
  }));
const detail = z.object({ ...observationEnvelope, window: observationWindowSchema, agent })
  .transform(value => ({
    scope: value.scope, asOf: value.as_of, window: value.window, dataQuality: value.data_quality, agent: value.agent,
  }));

export type AdminAgent = z.output<typeof agent>;
export type AdminAgents = z.output<typeof page>;
export type AdminAgentDetail = z.output<typeof detail>;
export const parseAdminAgents = (raw: unknown): AdminAgents | null =>
  parseWithFallback(raw, page, null, { endpoint: "GET /api/admin/agents", redact: true });
export const parseAdminAgentDetail = (raw: unknown): AdminAgentDetail | null =>
  parseWithFallback(raw, detail, null, { endpoint: "GET /api/admin/agents/:id", redact: true });
