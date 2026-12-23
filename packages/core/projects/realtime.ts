const PROJECT_MANAGEMENT_EXCLUDED_EVENTS = new Set([
  "daemon:heartbeat",
  "agent:status",
  "member:updated",
  "project:created",
  "project:updated",
  "project:deleted",
]);

/** Inputs of the project snapshot digest. Streaming text, heartbeats, and incrementally patched events are not inputs. */
export function projectManagementEvent(type: string): boolean {
  if (PROJECT_MANAGEMENT_EXCLUDED_EVENTS.has(type)) return false;
  return ["project", "issue", "triage", "issue_status", "member", "agent", "squad", "workspace", "daemon", "runtime"].includes(type.split(":")[0] ?? "");
}
