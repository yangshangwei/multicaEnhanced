import type { ChatSession } from "@multica/core/types";

export function isChatWorkbench(params: Pick<URLSearchParams, "get">) {
  return params.get("workbench") === "1" && !params.get("session") && !params.get("agent");
}

export type PanelStatus = "waiting" | "running" | "done" | "failed" | "idle";

export function panelStatus(
  last: ChatSession["last_message"],
  running: boolean,
  needsReview: boolean,
): PanelStatus {
  if (needsReview) return "waiting";
  if (running) return "running";
  if (last?.failure_reason) return "failed";
  return last?.role === "assistant" ? "done" : "idle";
}
