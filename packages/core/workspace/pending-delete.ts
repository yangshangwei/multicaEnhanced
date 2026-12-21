/**
 * Registry of workspace IDs whose DELETE or LEAVE was initiated by THIS client.
 *
 * Marked in useDeleteWorkspace.onMutate / useLeaveWorkspace.onMutate. The
 * realtime `workspace:deleted` / `member:removed` handlers check it and no-op
 * for self-initiated departures: the mutation flow owns storage/project cleanup
 * and navigation (both run after the mutation resolves), and letting the
 * realtime handler react too would race that flow's navigation with a
 * full-page relocate.
 *
 * Lifetime rules:
 * - Delete: lifted only when the DELETE fails — the workspace still exists, so
 *   a later external delete of the same ID must be handled normally. On
 *   success the ID is gone for good, and keeping the mark suppresses the WS
 *   echo no matter when it arrives.
 * - Leave: unlike a deleted workspace, the user can re-join a workspace they
 *   previously left (`member:added`, invite accept, or share-link join). While
 *   the HTTP request is in flight the mark never expires; once it succeeds,
 *   `finishWorkspaceLeavePending` starts a bounded grace window
 *   (`PENDING_LEAVE_GRACE_MS`) so delayed WS echoes and post-leave layout
 *   re-renders stay guarded without leaking forever. A failed leave, a
 *   `member:added` rejoin, or an explicit client invite/share-link join lifts
 *   the mark immediately so layouts can adopt the rejoined workspace even if
 *   WS has not delivered `member:added` yet.
 *
 * Module scope rather than React state because the realtime handler runs
 * outside the component tree. Per-tab by construction: other tabs/devices
 * have an empty registry, so their handlers process the event normally.
 */
const pendingDeletes = new Set<string>();

export const PENDING_LEAVE_GRACE_MS = 30_000;

type PendingLeaveEntry = {
  status: "in_flight" | "succeeded";
  timer: ReturnType<typeof setTimeout> | null;
};

const pendingLeaves = new Map<string, PendingLeaveEntry>();

export function markWorkspaceDeletePending(workspaceId: string) {
  pendingDeletes.add(workspaceId);
}

export function unmarkWorkspaceDeletePending(workspaceId: string) {
  pendingDeletes.delete(workspaceId);
}

/** True if this client initiated a DELETE for the workspace. */
export function isWorkspaceDeletePending(workspaceId: string): boolean {
  return pendingDeletes.has(workspaceId);
}

/** Mark a workspace leave as in-flight; does not expire until settled or unmarked. */
export function markWorkspaceLeavePending(workspaceId: string) {
  const existing = pendingLeaves.get(workspaceId);
  if (existing?.timer) clearTimeout(existing.timer);
  pendingLeaves.set(workspaceId, { status: "in_flight", timer: null });
}

/**
 * Transition a pending leave from in-flight to succeeded and arm a bounded
 * expiry timer so late WS echoes and layout re-renders stay suppressed without
 * blocking future external removals if the user rejoins later.
 */
export function finishWorkspaceLeavePending(workspaceId: string) {
  const existing = pendingLeaves.get(workspaceId);
  if (existing?.timer) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    pendingLeaves.delete(workspaceId);
  }, PENDING_LEAVE_GRACE_MS);
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
  pendingLeaves.set(workspaceId, { status: "succeeded", timer });
}

/** Clear a pending leave immediately (on error, rejoin, or test cleanup). */
export function unmarkWorkspaceLeavePending(workspaceId: string) {
  const existing = pendingLeaves.get(workspaceId);
  if (existing?.timer) clearTimeout(existing.timer);
  pendingLeaves.delete(workspaceId);
}

/** True if this client initiated a LEAVE for the workspace (in-flight or within grace). */
export function isWorkspaceLeavePending(workspaceId: string): boolean {
  return pendingLeaves.has(workspaceId);
}

/** True if this client initiated either a DELETE or a LEAVE for the workspace. */
export function isWorkspaceDeparturePending(workspaceId: string): boolean {
  return isWorkspaceDeletePending(workspaceId) || isWorkspaceLeavePending(workspaceId);
}
