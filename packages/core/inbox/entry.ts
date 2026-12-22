import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { getApi } from "../api";
import { protectCollaborationRead, type CollaborationScope } from "../collaboration/access";
import { withQueryAccessBoundary } from "../query-access";
import { accountPath, parseAccountPath, type AccountInboxDestination, type InboxSource } from "../paths/account";
import type {
  InboxEntry,
  WorkspaceInboxCandidate,
  CollaborationInboxCandidate,
} from "../api/inbox-entry-schema";
import type { CollaborationNotificationView } from "../collaboration/notification-view";
export type {
  InboxEntry,
  WorkspaceInboxCandidate,
  CollaborationInboxCandidate,
  UnifiedActionableInbox,
  UnifiedActionableItem,
  UnifiedActionableWorkspaceItem,
  UnifiedActionableCollaborationItem,
} from "../api/inbox-entry-schema";
export {
  parseInboxEntryResponse as parseInboxEntry,
  parseUnifiedActionableInboxResponse as parseUnifiedActionableInbox,
} from "../api/inbox-entry-schema";

export const inboxEntryKey = (scope: CollaborationScope, workspaceId: string | null) =>
  ["inbox-entry", scope.apiScope, scope.userId, workspaceId?.toLowerCase() ?? null] as const;

export const accountActionableInboxKey = (scope: CollaborationScope) =>
  ["inbox-actionable", scope.apiScope, scope.userId] as const;

export const INBOX_ENTRY_STALE_TIME_MS = 15_000;
export const INBOX_ENTRY_REFETCH_INTERVAL_MS = 120_000;

export function inboxEntryOptions(client: QueryClient, scope: CollaborationScope, workspaceId: string | null) {
  return queryOptions({
    queryKey: inboxEntryKey(scope, workspaceId), staleTime: INBOX_ENTRY_STALE_TIME_MS, retry: false,
    refetchOnWindowFocus: "always", refetchOnReconnect: "always", refetchInterval: INBOX_ENTRY_REFETCH_INTERVAL_MS,
    queryFn: withQueryAccessBoundary(({ signal }) => protectCollaborationRead(client, scope, null,
      () => getApi().getInboxEntry({ workspaceId: workspaceId ?? undefined }, { signal }))),
  });
}

export function accountActionableInboxOptions(client: QueryClient, scope: CollaborationScope) {
  return queryOptions({
    queryKey: accountActionableInboxKey(scope),
    staleTime: INBOX_ENTRY_STALE_TIME_MS,
    retry: false,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    queryFn: withQueryAccessBoundary(({ signal }) =>
      protectCollaborationRead(client, scope, null, () =>
        getApi().getAccountActionableInbox({ signal }),
      ),
    ),
  });
}

export type InboxEntryResolutionReason = "action-required" | "oldest-unread" | "workspace-unread" | "collaboration-unread" | "resume" | "workspace-active" | "collaboration-active" | "empty";
export interface InboxEntryResolution { destination: AccountInboxDestination; reason: InboxEntryResolutionReason; bypassFilters: boolean }
export interface InboxEntryContext {
  workspaceId: string | null;
  recent?: AccountInboxDestination | null;
  /** The caller verifies retained selection against current authorized list/detail data. */
  isRecentSelectionValid?: (destination: AccountInboxDestination) => boolean;
}
export class InboxEntryUnavailableError extends Error {
  constructor() { super("Unified inbox entry data is unavailable"); this.name = "InboxEntryUnavailableError"; }
}

function emptyDestination(source: InboxSource, workspaceId: string | null): AccountInboxDestination {
  return { view: "inbox", source, workspaceId: source === "workspace" ? workspaceId : null, inboxFilter: source === "actionable" ? null : "all",
    itemId: null, notificationId: null, windowPosition: null, issueId: null, commentId: null };
}
function workspaceDestination(candidate: WorkspaceInboxCandidate): AccountInboxDestination {
  const commentId = candidate.item.details?.comment_id;
  return { ...emptyDestination("workspace", candidate.workspace_id), itemId: candidate.id, issueId: candidate.item.issue_id,
    commentId: candidate.item.issue_id && commentId && /^[0-9a-f-]{36}$/i.test(commentId) ? commentId : null };
}
export function collaborationInboxDestination(candidate: CollaborationInboxCandidate["notification"], filter: CollaborationNotificationView = "unread"): AccountInboxDestination {
  const base = { ...emptyDestination("collaboration", null), inboxFilter: filter, notificationId: candidate.id };
  if (!candidate.can_open || !candidate.issue_id) return base;
  return { ...base, issueId: candidate.issue_id,
    ...(candidate.information_handoff_id ? { informationHandoffId: candidate.information_handoff_id }
      : candidate.run_id ? { runId: candidate.run_id }
      : candidate.source_kind === "comment" ? { commentId: candidate.source_id }
      : candidate.source_kind === "body" ? { anchor: "description" as const } : {}),
  };
}

export function resolveInboxEntry(snapshot: InboxEntry, context: InboxEntryContext): InboxEntryResolution {
  const workspaceId = context.workspaceId?.toLowerCase() ?? null;
  if (!snapshot || snapshot.entry_version !== 1 || snapshot.collaboration.status !== "ready" ||
    snapshot.workspace.status !== (workspaceId ? "ready" : "not_applicable") || snapshot.workspace.workspace_id !== workspaceId) throw new InboxEntryUnavailableError();
  if ((snapshot.account?.action_required_count ?? 0) > 0) {
    return { destination: emptyDestination("actionable", workspaceId), reason: "action-required", bypassFilters: false };
  }
  const ws = snapshot.workspace.oldest_unread, co = snapshot.collaboration.oldest_unread;
  if (ws || co) {
    // The workspace wins an exact microsecond tie; IDs already decide within each source.
    const selectWorkspace = ws !== null && (co === null || BigInt(ws.attention_order) <= BigInt(co.attention_order));
    return { destination: selectWorkspace ? workspaceDestination(ws!) : collaborationInboxDestination(co!.notification),
      reason: ws && co ? "oldest-unread" : selectWorkspace ? "workspace-unread" : "collaboration-unread", bypassFilters: selectWorkspace };
  }
  const workspaceActive = snapshot.workspace.active_count > 0, collaborationActive = snapshot.collaboration.active_count > 0;
  // A sole active source always opens All at its latest item, irrespective of history.
  if (workspaceActive && !collaborationActive && snapshot.workspace.newest_active) return {
    destination: workspaceDestination(snapshot.workspace.newest_active), reason: "workspace-active", bypassFilters: false,
  };
  if (collaborationActive && !workspaceActive && snapshot.collaboration.newest_active) return {
    destination: collaborationInboxDestination(snapshot.collaboration.newest_active.notification, "all"), reason: "collaboration-active", bypassFilters: false,
  };
  const recent = context.recent;
  const sourceAllowed = recent?.source === "workspace" ? workspaceId !== null && recent.workspaceId === workspaceId && (!collaborationActive || workspaceActive)
    : recent?.source === "collaboration" && (!workspaceActive || collaborationActive);
  if (recent && sourceAllowed && (workspaceActive || collaborationActive)) {
    let validPath = false;
    try { validPath = parseAccountPath(accountPath(recent)) !== null; } catch { /* Invalid memory is not a navigation target. */ }
    const hasSelection = !!(recent.itemId || recent.notificationId || recent.issueId);
    if (validPath && (!hasSelection || context.isRecentSelectionValid?.(recent) === true)) {
      return { destination: recent, reason: "resume", bypassFilters: false };
    }
    // Keep the remembered source while replacing an invalid selection with that source's latest item.
    if (recent.source === "collaboration" && snapshot.collaboration.newest_active) {
      return { destination: collaborationInboxDestination(snapshot.collaboration.newest_active.notification, "all"), reason: "collaboration-active", bypassFilters: false };
    }
  }
  if (workspaceActive && snapshot.workspace.newest_active) return {
    destination: workspaceDestination(snapshot.workspace.newest_active), reason: "workspace-active", bypassFilters: false,
  };
  if (collaborationActive && snapshot.collaboration.newest_active) return {
    destination: collaborationInboxDestination(snapshot.collaboration.newest_active.notification, "all"), reason: "collaboration-active", bypassFilters: false,
  };
  const source = sourceAllowed && recent?.source ? recent.source : workspaceId ? "workspace" : "collaboration";
  return { destination: emptyDestination(source, workspaceId), reason: "empty", bypassFilters: false };
}

export interface InboxEntryIntentContext { apiScope: string; userId: string; workspaceId: string | null; navigationKey: string }
export interface InboxEntryIntent extends InboxEntryIntentContext {
  readonly id: number; readonly state: "active" | "cancelled" | "committed"; readonly recomputations: number;
}
let nextIntentId = 0;
const intents = new WeakMap<InboxEntryIntent, { state: "active" | "cancelled" | "committed"; recomputations: number }>();
export function createInboxEntryIntent(context: InboxEntryIntentContext): InboxEntryIntent {
  const state = { state: "active" as "active" | "cancelled" | "committed", recomputations: 0 };
  const intent = Object.freeze({ ...context, workspaceId: context.workspaceId?.toLowerCase() ?? null, id: ++nextIntentId,
    get state() { return state.state; }, get recomputations() { return state.recomputations; } });
  intents.set(intent, state); return intent;
}
export function cancelInboxEntryIntent(intent: InboxEntryIntent): void {
  const state = intents.get(intent); if (state?.state === "active") state.state = "cancelled";
}
export function isInboxEntryIntentCurrent(intent: InboxEntryIntent, current: InboxEntryIntentContext): boolean {
  return intents.get(intent)?.state === "active" && intent.apiScope === current.apiScope && intent.userId === current.userId &&
    intent.workspaceId === (current.workspaceId?.toLowerCase() ?? null) && intent.navigationKey === current.navigationKey;
}
export function commitInboxEntryIntent(intent: InboxEntryIntent, current: InboxEntryIntentContext): boolean {
  if (!isInboxEntryIntentCurrent(intent, current)) return false;
  intents.get(intent)!.state = "committed"; return true;
}
/** At most one retry of a stale candidate, only before navigation commits. */
export function recomputeInboxEntryIntent(intent: InboxEntryIntent, current: InboxEntryIntentContext): boolean {
  if (!isInboxEntryIntentCurrent(intent, current) || intent.recomputations !== 0) return false;
  intents.get(intent)!.recomputations++; return true;
}
export function invalidateInboxEntry(client: QueryClient, scope: CollaborationScope): void {
  void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] });
  void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] });
}
