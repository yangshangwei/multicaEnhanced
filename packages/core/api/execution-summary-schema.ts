import { z } from "zod";
import type { IssueExecutionSummary } from "../types/agent";
import { parseWithFallback } from "./schema";

const IssueExecutionSummaryRoleSchema = z.object({
  agent_id: z.string(),
  role_label: z.string().catch(""),
  status: z.string().catch("upcoming"),
  duration_ms: z.number().nonnegative().catch(0),
});

const IssueExecutionSummarySchema = z.object({
  issue_id: z.string(),
  mode: z.string().catch("single"),
  status: z.string().catch("running"),
  attention: z.string().catch("none"),
  started_at: z.string().optional(),
  last_activity_at: z.string().optional(),
  total_duration_ms: z.number().nonnegative().catch(0),
  active_agent_id: z.string().optional(),
  active_agent_name: z.string().optional(),
  active_role_label: z.string().optional(),
  stage_index: z.number().int().min(0).catch(0),
  stage_total: z.number().int().min(1).catch(4),
  stage_kind: z.string().optional(),
  current_action: z.string().optional(),
  squad_id: z.string().optional(),
  squad_name: z.string().optional(),
  squad_template_key: z.string().optional(),
  is_custom_order: z.boolean().optional(),
  rework_count: z.number().int().nonnegative().optional(),
  active_round: z.number().int().nonnegative().optional(),
  roles: z.array(IssueExecutionSummaryRoleSchema).optional(),
});

const IssueExecutionSummaryListSchema = z.array(IssueExecutionSummarySchema);

const EMPTY_SUMMARIES: IssueExecutionSummary[] = [];

export function parseIssueExecutionSummaries(
  raw: unknown,
  endpoint = "GET /api/issue-execution-summaries",
): IssueExecutionSummary[] {
  return parseWithFallback(
    raw,
    IssueExecutionSummaryListSchema,
    EMPTY_SUMMARIES,
    { endpoint },
  );
}
