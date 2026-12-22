import { isCollaborationRealtimeActive } from "../realtime/connection-state";
import { CollaborationUnavailableError, isCollaborationDenied } from "./access";

export const COLLABORATION_FALLBACK_POLL_MS = 15_000;

/**
 * Dynamic `refetchInterval` for collaboration queries:
 * - Stops polling on definitive access denial or unavailable/unsupported errors.
 * - Stops 15s polling while the collaboration WebSocket is authenticated and active
 *   (push invalidation in `packages/core/realtime/collaboration.ts` owns freshness).
 * - Falls back to `baseMs` (15s) when WS is disconnected, reconnecting, or degraded.
 */
// Keep `error: Error | null` (not `unknown`): TanStack Query infers `TError`
// from `refetchInterval`'s query parameter, so widening to `unknown` would
// poison every collaboration `queryOptions` caller's `error` type.
export function collaborationPollingInterval(
  query: { state: { error: Error | null } },
  baseMs = COLLABORATION_FALLBACK_POLL_MS,
): number | false {
  const error = query.state.error;
  if (error instanceof CollaborationUnavailableError || isCollaborationDenied(error)) {
    return false;
  }
  if (isCollaborationRealtimeActive()) {
    return false;
  }
  return baseMs;
}
