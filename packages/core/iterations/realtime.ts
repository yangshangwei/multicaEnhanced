import type { QueryClient } from "@tanstack/react-query";
import { triageKeys } from "../triage/queries";
import { projectP1Keys } from "../projects/p1-queries";

/** Settings feed triage assignment and the shared project planning timezone. */
export async function refreshIterationSettingsDependents(client: QueryClient, wsId: string) {
  await Promise.all([
    client.invalidateQueries({ queryKey: triageKeys.settings(wsId) }),
    client.invalidateQueries({ queryKey: projectP1Keys.timezone(wsId) }),
  ]);
}

const ITERATION_MANAGEMENT_EXCLUDED_EVENTS = new Set([
  "task:message",
  "task:progress",
  "task:code_review_updated",
  "agent:status",
  "member:updated",
  "label:created",
]);

/** Inputs to live iteration scope/statistics and protected historical summaries. */
export function iterationManagementEvent(type: string): boolean {
  if (ITERATION_MANAGEMENT_EXCLUDED_EVENTS.has(type)) return false;
  const [domain] = type.split(":");
  if (domain === "task") return true;
  return [
    "issue",
    "label",
    "project",
    "member",
    "agent",
    "squad",
    "issue_status",
    "workspace",
    "triage",
  ].includes(domain ?? "");
}
