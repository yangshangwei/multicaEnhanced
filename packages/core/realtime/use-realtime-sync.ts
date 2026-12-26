"use client";

import { failureDiagnosticKeys } from "../task-failure/queries";
import { handlePersonalKnowledgeRealtimeEvent } from "../knowledge/cache";
import { iterationManagementEvent, refreshIterationSettingsDependents } from "../iterations/realtime";
import { invalidateSourceIssueViews, isCollaborationInvalidation } from "../collaboration/invalidation";
import { projectManagementEvent } from "../projects/realtime";
import { clearProtectedProjectContent, clearWorkspaceAccessDenial } from "../projects/access";
import {
  applyAgentStatusToCache,
  applyAutopilotDeletedToCache,
  applyAutopilotUpdatedToCache,
  applyChatSessionReadToCache,
  applyIssueReactionAddedToCache,
  applyIssueReactionRemovedToCache,
  applyLabelCreatedToCache,
  applyLabelDeletedToCache,
  applyLabelUpdatedToCache,
  applyMemberUpdatedToCache,
  applyNonTerminalTaskLifecycleToCache,
  applyOtherMemberRemovedToCache,
  applyPinCreatedToCache,
  applyPinDeletedToCache,
  applyPinReorderedToCache,
  applyProjectCreatedToCache,
  applyProjectDeletedToCache,
  applyProjectUpdatedToCache,
  applyPropertyChangedToCache,
  applySkillCreatedOrUpdatedToCache,
  applySkillDeletedToCache,
  applySubscriberRemovedToCache,
  applyTaskProgressToCache,
  invalidateSquadMemberStatusQueries,
  type AgentStatusEventPayload,
  type AutopilotEventPayload,
  type LabelEventPayload,
  type PinCreatedEventPayload,
  type PinDeletedEventPayload,
  type PinReorderedEventPayload,
  type ProjectEventPayload,
  type PropertyEventPayload,
  type SkillEventPayload,
  type TaskProgressEventPayload,
} from "./ws-cache-patchers";

import { useEffect, useRef } from "react";
import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import type { WSClient } from "../api/ws-client";
import type { StoreApi, UseBoundStore } from "zustand";
import type { AuthState } from "../auth/store";
import { createLogger } from "../logger";
import { clearWorkspaceStorage } from "../platform/storage-cleanup";
import { defaultStorage } from "../platform/storage";
import { getCurrentWsId, getCurrentSlug } from "../platform/workspace-storage";
import { codeReviewKeys } from "../code-review/queries";
import { agentApprovalKeys } from "../agent-approvals/queries";
import { issueKeys } from "../issues/queries";
import { issueReminderKeys, upsertIssueReminderInList } from "../issues/reminders";
import type { IssueReminder } from "../types";
import { projectKeys } from "../projects/queries";
import { refreshProjectResources } from "../projects/resource-queries";
import { sourceCodeKeys } from "../source-code/queries";
import { triageKeys } from "../triage/queries";
import { onTriageUpdated, invalidateTriageIssue } from "../triage/cache";
import { pinKeys } from "../pins/queries";
import { autopilotKeys } from "../autopilots/queries";
import { runtimeKeys } from "../runtimes/queries";
import { labelKeys } from "../labels/queries";
import { propertyKeys } from "../properties/queries";
import { issueStatusKeys } from "../issue-statuses/queries";
import { classifyTool, shortenToolPath } from "../agents/tool-classify";
import {
  agentTaskSnapshotKeys,
  issueExecutionSummaryKeys,
  workspaceWorkingAgentsKeys,
  agentActivityKeys,
  agentRunCountsKeys,
  agentTasksKeys,
} from "../agents/queries";
import type { IssueExecutionSummary } from "../types/agent";
import { githubKeys } from "../github/queries";
import { larkKeys } from "../lark/queries";
import { slackKeys } from "../slack/queries";
import { dingtalkKeys } from "../dingtalk/queries";
import { wecomKeys } from "../wecom/queries";
import { telegramKeys } from "../telegram/queries";
import {
  onIssueCreated,
  onIssueUpdated,
  onIssueDeleted,
  onIssueLabelsChanged,
  onIssuePropertiesChanged,
  onIssueMetadataChanged,
  onIssueAuxiliaryRevision,
  invalidateIssueOwnerProjections,
} from "../issues/ws-updaters";
import {
  invalidateLastActivitySortedIssueLists,
  invalidateUpdatedAtSortedIssueLists,
} from "../issues/cache-coordinator";
import { onInboxNew, onInboxUpdated, inboxEventWorkspaceId, onInboxIssueStatusChanged, onInboxIssueDeleted, onInboxSummaryInvalidate } from "../inbox/ws-updaters";
import { inboxKeys, isInboxItemSnoozed } from "../inbox/queries";
import {
  notificationPreferenceOptions,
  notificationPreferenceKeys,
} from "../notification-preferences/queries";
import { workspaceKeys, workspaceListOptions } from "../workspace/queries";
import {
  isWorkspaceDeletePending,
  isWorkspaceDeparturePending,
  isWorkspaceLeavePending,
  unmarkWorkspaceLeavePending,
} from "../workspace/pending-delete";
import {
  showWebNotification,
  type SystemNotificationPayload,
} from "../platform/system-notification";
import type { Workspace } from "../types/workspace";
import {
  chatKeys,
  isTaskMessageTimelineHeld,
  applyTaskStreamDeltasBySeq,
  mergeTaskMessagesBySeq,
  sortChatSessions,
  QUICK_ACTIONS_PENDING_TIMEOUT_MS,
} from "../chat/queries";
import { useChatStore } from "../chat";
import { upsertChatMessageToCaches } from "../chat/message-cache";
import {
  promotePendingChatTask,
  removePendingChatTask,
} from "../chat/pending";
import { resolvePostAuthDestination, useHasOnboarded } from "../paths";
import type {
  MemberAddedPayload,
  MemberUpdatedPayload,
  WorkspaceDeletedPayload,
  WorkspaceUpdatedPayload,
  MemberRemovedPayload,
  IssueUpdatedPayload,
  IssueCreatedPayload,
  IssueDeletedPayload,
  IssueAttachmentsChangedPayload,
  IssueLabelsChangedPayload,
  IssueMetadataChangedPayload,
  IssuePropertiesChangedPayload,
  InboxNewPayload,
  InboxItem,
  NotificationPreferenceResponse,
  CommentCreatedPayload,
  CommentUpdatedPayload,
  CommentDeletedPayload,
  CommentResolvedPayload,
  CommentUnresolvedPayload,
  ActivityCreatedPayload,
  ReactionAddedPayload,
  ReactionRemovedPayload,
  IssueReactionAddedPayload,
  IssueReactionRemovedPayload,
  SubscriberAddedPayload,
  SubscriberRemovedPayload,
  TaskMessagePayload,
  TaskStreamDeltaPayload,
  TaskQueuedPayload,
  TaskDispatchPayload,
  TaskRunningPayload,
  TaskWaitingLocalDirectoryPayload,
  TaskCompletedPayload,
  TaskFailedPayload,
  TaskCancelledPayload,
  ChatDonePayload,
  ChatQuickActionsPayload,
  ChatQuickActionsPendingState,
  ChatQuickActionsFailureState,
  ChatCancelFinalizedPayload,
  ChatMessage,
  ChatMessageEventPayload,
  ChatPendingTask,
  ChatMessagesPage,
  ChatSession,
  ChatSessionCreatedPayload,
  InvitationCreatedPayload,
} from "../types";

const chatWsLogger = createLogger("chat.ws");

/**
 * Window over which incoming `task:message` frames are batched into a single
 * timeline cache write (MUL-6396).
 *
 * A fixed window, armed on the first frame and not reset by later ones, so a
 * sustained stream still lands every 100ms rather than being deferred until
 * the stream pauses. Short enough that streamed text still reads as live;
 * long enough that a run emitting several frames per second costs one merge
 * and one render instead of one per frame.
 */
const TASK_MESSAGE_FLUSH_MS = 40;

const logger = createLogger("realtime-sync");

export function invalidateChatMessageQueries(
  qc: QueryClient,
  sessionId: string,
) {
  qc.invalidateQueries({ queryKey: chatKeys.messages(sessionId) });
  qc.invalidateQueries({ queryKey: chatKeys.messagesPage(sessionId) });
}

// refetchPendingChatAggregate marks the current user's cross-session pending
// aggregate stale so it is refetched from the permission-filtering endpoint
// (/api/chat/pending-tasks[/has-any]).
//
// SECURITY (review on PR #5018 / MUL-4159): this is deliberately an
// invalidate, NOT an optimistic setQueryData. Chat `task:*` events are a
// workspace fanout delivered to every member with no creator / agent
// visibility in the payload, so optimistically writing the aggregate from them
// would let one member's task flip another member's FAB to has_pending=true,
// bypassing the server-side permission filter. Invalidation forces the
// authoritative, creator+agent-scoped server response to be the source of
// truth. The has-any key is nested under pendingTasks, so invalidating
// pendingTasks refreshes both the detailed list and the boolean fast-path.
export function refetchPendingChatAggregate(
  qc: QueryClient,
  wsId: string | null | undefined,
) {
  if (!wsId) return;
  qc.invalidateQueries({ queryKey: chatKeys.pendingTasks(wsId) });
}

/**
 * Apply a chat:message event: write the turn's USER message into the message
 * caches, then reconcile authoritatively (MUL-5711).
 *
 * The payload has always carried the whole message; this handler used to read
 * `chat_session_id` off it and drop the rest, which made a human's own prompt
 * the one row that reached the transcript ONLY through the refetch below. Any
 * client that did not write it locally — a second window or device, a send
 * whose HTTP response failed after the server committed, a surface mounting
 * mid-flight — lost it whenever that refetch was dropped, most reliably to the
 * chat:quick_actions cancel. Both caches are staleTime: Infinity, so nothing
 * re-fetched afterwards and the prompt stayed missing until a remount.
 *
 * Only `role: "user"` is written. SendChatMessage is the event's one producer,
 * and an assistant row fabricated from this payload would carry no elapsed_ms /
 * message_kind / quick_actions while still claiming the id that
 * applyChatDoneToCache is about to write properly.
 *
 * The invalidate stays: this payload has no `attachments`, so the reconciling
 * refetch is what fills them in for clients that did not send the message.
 */
export function applyChatMessageToCache(
  qc: QueryClient,
  payload: ChatMessageEventPayload,
) {
  const sessionId = payload.chat_session_id;
  if (payload.role === "user" && payload.message_id) {
    upsertChatMessageToCaches(qc, sessionId, {
      id: payload.message_id,
      chat_session_id: sessionId,
      role: "user",
      content: payload.content ?? "",
      task_id: payload.task_id ?? null,
      created_at: payload.created_at ?? new Date().toISOString(),
    });
  }
  invalidateChatMessageQueries(qc, sessionId);
  qc.invalidateQueries({ queryKey: chatKeys.pendingTask(sessionId) });
}

export function applyChatDoneToCache(
  qc: QueryClient,
  payload: ChatDonePayload,
) {
  const sessionId = payload.chat_session_id;
  const taskId = payload.task_id;
  const messageId = payload.message_id;
  const content = payload.content;
  if (messageId && (content !== undefined || (payload.quick_actions?.length ?? 0) > 0)) {
    const assistant: ChatMessage = {
      id: messageId,
      chat_session_id: sessionId,
      role: "assistant",
      content: content ?? "",
      task_id: taskId,
      created_at: payload.created_at ?? new Date().toISOString(),
      elapsed_ms: payload.elapsed_ms ?? null,
      // Carry the kind so a no_response turn renders its placeholder inline
      // without waiting for the reconciling refetch (MUL-4351). Missing →
      // "message" for older servers.
      message_kind: payload.message_kind ?? "message",
      ...(payload.quick_actions !== undefined
        ? { quick_actions: payload.quick_actions }
        : {}),
    };
    // Idempotent against reconnect replay and against a refetch that already
    // landed this row.
    upsertChatMessageToCaches(qc, sessionId, assistant);
  }
  // Replacement is in the messages list now; remove only this task. If a
  // follow-up is queued, it becomes the next head in the same render tick.
  qc.setQueryData<ChatPendingTask>(
    chatKeys.pendingTask(sessionId),
    (old) => removePendingChatTask(old, taskId),
  );
  // Raise/clear the quick-actions placeholder marker. Kept OUTSIDE the
  // message caches deliberately: the authoritative refetch below replaces
  // those, and a flag stored on the message would vanish with it. Explicit
  // `=== true` — older servers omit the field entirely.
  qc.setQueryData<ChatQuickActionsPendingState | null>(
    chatKeys.quickActionsPending(sessionId),
    payload.quick_actions_pending === true && messageId
      ? {
          message_id: messageId,
          task_id: taskId,
          expires_at: Date.now() + QUICK_ACTIONS_PENDING_TIMEOUT_MS,
        }
      : null,
  );
  // Authoritative refetch reconciles redaction / migrations / clients
  // that took the fallback branch above.
  invalidateChatMessageQueries(qc, sessionId);
  qc.invalidateQueries({ queryKey: chatKeys.pendingTask(sessionId) });
}

/**
 * Apply a chat:quick_actions supplement: patch the identified assistant
 * message's quick_actions in both message caches and resolve the pending
 * placeholder. An empty/missing list is terminal ("no suggestions this
 * turn") — the placeholder still resolves.
 *
 * `payload.failed` marks a resolution whose regeneration failed: the carried
 * actions are the turn's UNCHANGED prior pills, so the patch is a no-op, but a
 * failure signal is raised for a view to toast — otherwise an explicit refresh
 * that failed would look identical to one that succeeded with the same
 * suggestions (MUL-5149 review).
 */
export async function applyChatQuickActionsToCache(
  qc: QueryClient,
  payload: ChatQuickActionsPayload,
) {
  const sessionId = payload.chat_session_id;
  const actions = payload.quick_actions ?? [];
  const patch = (m: ChatMessage): ChatMessage =>
    m.id === payload.message_id ? { ...m, quick_actions: actions } : m;
  if (actions.length > 0) {
    // chat:done's invalidate may still have a messages refetch in flight that
    // read the assistant row BEFORE the daemon persisted these actions. Cancel
    // it first so its actions-less response can't land after — and overwrite —
    // the patch below. Both message caches are staleTime: Infinity, so such an
    // overwrite would never self-heal (MUL-5149 stale-refetch race). Cancelling
    // before setQueryData is required: cancelQueries reverts to the pre-fetch
    // state, so patching first would be undone by the revert.
    await Promise.all([
      qc.cancelQueries({ queryKey: chatKeys.messages(sessionId) }),
      qc.cancelQueries({ queryKey: chatKeys.messagesPage(sessionId) }),
    ]);
    qc.setQueryData<ChatMessage[] | undefined>(
      chatKeys.messages(sessionId),
      (old) => old?.map(patch),
    );
    qc.setQueryData<InfiniteData<ChatMessagesPage> | undefined>(
      chatKeys.messagesPage(sessionId),
      (old) =>
        old
          ? {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                messages: page.messages.map(patch),
              })),
            }
          : old,
    );
    // Settle the cancel (MUL-5711). cancelQueries defaults to `revert: true`,
    // so the line above does more than ignore the in-flight response — it rolls
    // the cache back to the snapshot taken when that fetch STARTED, dropping
    // rows only that response carried (a peer's user message, anything that
    // landed while this surface was unmounted). With staleTime: Infinity and no
    // further trigger, the hole survived until a remount. Re-invalidating costs
    // one request per supplement and cannot lose the pills: the server persists
    // the actions BEFORE broadcasting this event (SupplementChatQuickActions),
    // so the refetch this schedules reads them back.
    invalidateChatMessageQueries(qc, sessionId);
  }
  // Resolve the marker only when it belongs to THIS message: a late
  // supplement for turn N must not clear the marker turn N+1's chat:done
  // just raised (near-unreachable — the daemon cancels stale passes — but
  // the guard costs one comparison).
  qc.setQueryData<ChatQuickActionsPendingState | null>(
    chatKeys.quickActionsPending(sessionId),
    (current) =>
      current && current.message_id !== payload.message_id ? current : null,
  );
  // Raise a one-shot failure signal on an explicit refresh whose regeneration
  // failed. A view consumes it to toast and clears it; the `at` nonce keeps a
  // repeat failure on the same turn from being deduped away.
  if (payload.failed === true) {
    qc.setQueryData<ChatQuickActionsFailureState | null>(
      chatKeys.quickActionsFailure(sessionId),
      { message_id: payload.message_id, at: Date.now() },
    );
  }
}

type ChatSessionUpdatedPayload = {
  chat_session_id: string;
  title?: string;
  project_id?: string | null;
  pinned?: boolean;
  status?: "active" | "archived";
  snoozed_until?: string | null;
  snooze_note?: string | null;
  reminded_at?: string | null;
  has_unread?: boolean;
  unread_count?: number;
  updated_at?: string;
};

/**
 * Patch the cached sessions row for a `chat:session_updated` event (rename,
 * pin/unpin, archive/unarchive from any tab/device) instead of refetching the
 * whole list. `pinned` is present only on pin/unpin events and `status` only on
 * archive/unarchive; a plain rename omits both, so absent fields leave existing
 * state untouched. When either changes we re-sort so the row lands in the right
 * place (pin → top; archive → the other list) like the server order.
 *
 * Archiving MUST also zero the row's unread here: the server payload carries
 * only status/updated_at, and chatSessionsOptions is `staleTime: Infinity`, so a
 * stale cache in another tab/device would otherwise keep an archived session's
 * unread badge lit forever — the same MUL-4360 stuck-badge bug, one surface over.
 * This mirrors the archive mutation's optimistic patch and the backend deriving
 * unread_count=0 for archived rows. Unarchive does NOT fabricate a count — the
 * true unread state comes back from the server refetch (last_read_at is
 * untouched), so we leave the row's unread fields as-is for `active`.
 */
export function applyChatSessionUpdatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: ChatSessionUpdatedPayload,
): void {
  qc.setQueryData<ChatSession[]>(chatKeys.sessions(wsId), (old) => {
    if (!old) return old;
    const next = old.map((s) =>
      s.id === payload.chat_session_id
        ? {
            ...s,
            title: payload.title ?? s.title,
            ...("project_id" in payload ? { project_id: payload.project_id } : {}),
            pinned: payload.pinned ?? s.pinned,
            status: payload.status ?? s.status,
            ...("snoozed_until" in payload ? { snoozed_until: payload.snoozed_until } : {}),
            ...("snooze_note" in payload ? { snooze_note: payload.snooze_note } : {}),
            ...("reminded_at" in payload ? { reminded_at: payload.reminded_at } : {}),
            ...(payload.has_unread !== undefined ? { has_unread: payload.has_unread } : {}),
            ...(payload.unread_count !== undefined ? { unread_count: payload.unread_count } : {}),
            updated_at: payload.updated_at ?? s.updated_at,
            ...(payload.status === "archived"
              ? { unread_count: 0, has_unread: false, snoozed_until: null, snooze_note: null, reminded_at: null }
              : {}),
          }
        : s,
    );
    return payload.pinned === undefined && payload.status === undefined && !("reminded_at" in payload)
      ? next
      : sortChatSessions(next);
  });
}

function removeChatMessageFromPageCache(
  qc: QueryClient,
  sessionId: string,
  messageId: string,
) {
  qc.setQueryData<InfiniteData<ChatMessagesPage> | undefined>(
    chatKeys.messagesPage(sessionId),
    (old) => {
      if (!old) return old;
      return {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          messages: page.messages.filter((m) => m.id !== messageId),
        })),
      };
    },
  );
}

export function removeChatMessageFromCaches(
  qc: QueryClient,
  sessionId: string,
  messageId: string,
) {
  qc.setQueryData<ChatMessage[]>(
    chatKeys.messages(sessionId),
    (old) => old?.filter((m) => m.id !== messageId) ?? old,
  );
  removeChatMessageFromPageCache(qc, sessionId, messageId);
}

/**
 * Apply a chat:cancel_finalized event (#5219): the deferred outcome of a
 * cancelled chat task, settled after the daemon's transcript flush.
 *
 * - outcome "stopped": a late "Stopped." assistant row was persisted —
 *   insert it exactly like a chat:done message.
 * - outcome "restored": the triggering user message was deleted — drop it
 *   from the caches. The deleted prompt itself never rides this
 *   workspace-wide broadcast: it is durable server-side and only the
 *   initiator's client refetches it through the creator-authorized
 *   draft-restores query, which the session's composer applies and consumes.
 *
 * The draft-restores invalidation is gated to the task's initiator and fails
 * closed when initiator_user_id is missing — nothing is lost either way,
 * because the durable restore is fetched again on the next composer mount or
 * network reconnect. Cache patches stay unconditional — they are no-ops for
 * anyone not viewing the session.
 */
export function applyChatCancelFinalizedToCache(
  qc: QueryClient,
  payload: ChatCancelFinalizedPayload,
  currentUserId?: string,
) {
  const sessionId = payload.chat_session_id;
  if (!sessionId) return;
  if (payload.outcome === "stopped") {
    applyChatDoneToCache(qc, {
      chat_session_id: sessionId,
      task_id: payload.task_id,
      message_id: payload.message_id,
      content: payload.content,
      elapsed_ms: payload.elapsed_ms,
      created_at: payload.created_at,
      message_kind: payload.message_kind,
    });
    return;
  }
  if (payload.outcome === "restored") {
    if (payload.message_id) {
      removeChatMessageFromCaches(qc, sessionId, payload.message_id);
    }
    // Deferred finalization can arrive after a queued successor was promoted.
    // Remove only the cancelled task so a late restore cannot hide newer work.
    qc.setQueryData<ChatPendingTask>(
      chatKeys.pendingTask(sessionId),
      (old) => removePendingChatTask(old, payload.task_id),
    );
    invalidateChatMessageQueries(qc, sessionId);
    qc.invalidateQueries({ queryKey: chatKeys.pendingTask(sessionId) });
    const isInitiator =
      !!payload.initiator_user_id &&
      !!currentUserId &&
      payload.initiator_user_id === currentUserId;
    if (isInitiator) {
      void qc.invalidateQueries({ queryKey: chatKeys.draftRestores(sessionId) });
    }
  }
}

/**
 * Apply a workspace:updated event directly to the cached workspace list.
 * If the incoming `issue_prefix` differs from what's currently cached, also
 * invalidates issueKeys.all for that workspace, since every issue's rendered
 * identifier (`MUL-123`) is recomputed from the workspace prefix at read time.
 *
 * If the workspace isn't in the cached list (first observation), we
 * conservatively invalidate — the prefix is effectively "new" relative to
 * what's cached, so any issues already loaded under the old prefix would
 * be stale anyway.
 */
export function applyWorkspaceUpdatedToCache(
  qc: QueryClient,
  payload: WorkspaceUpdatedPayload,
): void {
  const next = payload.workspace;
  if (next?.id) {
    const list = qc.getQueryData<Workspace[]>(workspaceKeys.list());
    const cached = list?.find((w) => w.id === next.id) ?? null;
    if (cached && cached.issue_prefix !== next.issue_prefix) {
      qc.invalidateQueries({ queryKey: issueKeys.all(next.id) });
    }
    if (cached && list) {
      qc.setQueryData<Workspace[]>(
        workspaceKeys.list(),
        list.map((workspace) => (workspace.id === next.id ? next : workspace)),
      );
      return;
    }
    // Do not seed an absent list with one workspace: staleTime is Infinity,
    // so doing so would hide every other membership until a hard refresh.
    qc.invalidateQueries({ queryKey: issueKeys.all(next.id) });
  }
  qc.invalidateQueries({ queryKey: workspaceKeys.list() });
}

/**
 * member:added reaches the joiner and every existing member. The joiner needs
 * its workspace list; everyone else needs that workspace's members and share
 * links, whose use counts only change server-side (staleTime is Infinity).
 * Returns whether the event is about this user, so the caller can toast.
 */
export function applyMemberAddedToCache(
  qc: QueryClient,
  payload: MemberAddedPayload,
  myUserId: string | undefined,
): boolean {
  if (myUserId && payload.member?.user_id === myUserId) {
    qc.invalidateQueries({ queryKey: workspaceKeys.list() });
    qc.invalidateQueries({ queryKey: workspaceKeys.myInvitations() });
    return true;
  }
  // The server puts the workspace on the member, not at the payload's top level.
  const wsId = payload.member?.workspace_id || payload.workspace_id;
  if (wsId) {
    qc.invalidateQueries({ queryKey: workspaceKeys.members(wsId) });
    qc.invalidateQueries({ queryKey: workspaceKeys.shareLinks(wsId) });
  }
  return false;
}

/**
 * Resolves the slug of the workspace an inbox item originated from, via the
 * cached workspace list (fetched once when the cache is cold).
 *
 * Desktop notification routing must pin to the *source* workspace of the
 * inbox item, not the currently active one: the user can be on workspace B
 * when an `inbox:new` for workspace A arrives, and macOS Notification Center
 * holds banners across workspace switches. Returns null when the workspace
 * cannot be resolved — callers must NOT fall back to the current slug (that
 * recreates the wrong-workspace routing this exists to prevent, #3766) and
 * should show the notification without a deep link instead.
 */
export async function resolveInboxSourceSlug(
  qc: QueryClient,
  workspaceId: string,
): Promise<string | null> {
  if (!workspaceId) return null;
  try {
    const workspaces = await qc.ensureQueryData(workspaceListOptions());
    return workspaces?.find((w) => w.id === workspaceId)?.slug ?? null;
  } catch {
    // Workspace list unavailable (e.g. network hiccup): degrade to a
    // link-less notification rather than guessing a slug.
    return null;
  }
}

/**
 * Handles an `inbox:new` event end-to-end: inbox cache invalidation, the
 * focus / mute checks, and the native OS banner. Exported so the handler
 * behavior (not just slug resolution) is testable.
 *
 * Every workspace-scoped read here keys on the ITEM's workspace
 * (`item.workspace_id`), never the currently active one (#3766): the cache
 * invalidation must refresh the source workspace's inbox list / unread
 * count / dock badge, the mute check must honor the source workspace's
 * preference, and the deep link must carry the source workspace's slug.
 */
export async function handleInboxNew(
  qc: QueryClient,
  item: InboxItem,
): Promise<void> {
  const sourceWsId = item.workspace_id;
  if (sourceWsId) onInboxNew(qc, sourceWsId, item);
  // A new item in ANY workspace can light the workspace-switcher dot, so
  // refresh the cross-workspace summary regardless of the active workspace.
  onInboxSummaryInvalidate(qc);
  if (isInboxItemSnoozed(item)) return;
  // Fire a native OS notification only when the app isn't focused. When
  // the user is already looking at Multica, the inbox sidebar's unread
  // styling is enough — no need to interrupt with a banner. `desktopAPI`
  // is injected by the preload script; its absence (web app) skips silently.
  if (typeof document !== "undefined" && document.hasFocus()) return;
  // Resolve the source workspace's slug once: it pins BOTH the mute check
  // and the deep link to the workspace the inbox item BELONGS to, never the
  // currently active one. Reading `getCurrentSlug()` here was the source of
  // wrong-workspace routing (#3766): an `inbox:new` from workspace A arriving
  // while workspace B is active emitted a notification carrying B's slug and
  // A's issue id, deep-linking to an issue B doesn't have.
  const slug = await resolveInboxSourceSlug(qc, sourceWsId);
  // Respect the SOURCE workspace's system-notification preference. Keying the
  // query on `sourceWsId` is not enough: the request resolves its workspace
  // from the `X-Workspace-Slug` header, which follows the ACTIVE workspace —
  // so a cold-cache lookup while viewing B would read B's mute setting and
  // cache it under A's key. Passing the source slug scopes the fetch to A.
  // When the slug can't be resolved we read only an already-warm cache
  // (populated earlier with the correct workspace context) rather than fetch
  // with the wrong one; on network failure we fall through to the default
  // ("all") rather than swallow the banner.
  if (sourceWsId) {
    try {
      const prefData = slug
        ? await qc.ensureQueryData(
            notificationPreferenceOptions(sourceWsId, slug),
          )
        : qc.getQueryData<NotificationPreferenceResponse>(
            notificationPreferenceKeys.all(sourceWsId),
          );
      if (prefData?.preferences?.system_notifications === "muted") return;
    } catch {
      // Fall through with default behavior.
    }
  }
  // `issueKey` matches the inbox page's URL selector (issue id when the
  // item is attached to an issue, otherwise the inbox item id). `itemId`
  // is the inbox row's own id, needed to fire markInboxRead on click.
  // A null slug (workspace list unavailable / item from a workspace this
  // client can't see) still shows the banner — the user should learn about
  // the inbox item — but with an empty slug so the click is a no-op
  // (the inbox bridge ignores empty slugs) instead of routing wrong.
  const payload: SystemNotificationPayload = {
    slug: slug ?? "",
    itemId: item.id,
    issueKey: item.issue_id ?? item.id,
    title: item.title,
    body: item.body ?? "",
  };
  const desktopAPI = (
    globalThis as unknown as {
      desktopAPI?: {
        showNotification?: (payload: SystemNotificationPayload) => void;
      };
    }
  ).desktopAPI;
  if (desktopAPI?.showNotification) {
    // Desktop: native OS banner rendered by the Electron main process.
    desktopAPI.showNotification(payload);
    return;
  }
  // Web: the browser Notification API. No-op without granted permission or on
  // SSR — the in-app inbox + unread badge still reflect the new item.
  showWebNotification(payload);
}

export {
  applyAgentStatusToCache,
  applyAutopilotDeletedToCache,
  applyAutopilotUpdatedToCache,
  applyChatSessionReadToCache,
  applyIssueReactionAddedToCache,
  applyIssueReactionRemovedToCache,
  applyLabelCreatedToCache,
  applyLabelDeletedToCache,
  applyLabelUpdatedToCache,
  applyMemberUpdatedToCache,
  applyNonTerminalTaskLifecycleToCache,
  applyOtherMemberRemovedToCache,
  applyPinCreatedToCache,
  applyPinDeletedToCache,
  applyPinReorderedToCache,
  applyProjectCreatedToCache,
  applyProjectDeletedToCache,
  applyProjectUpdatedToCache,
  applyPropertyChangedToCache,
  applySkillCreatedOrUpdatedToCache,
  applySkillDeletedToCache,
  applySubscriberRemovedToCache,
  applyTaskProgressToCache,
} from "./ws-cache-patchers";

export interface ReconnectInvalidationScheduleOptions {
  /** Override workspace id; defaults to `getCurrentWsId()` at schedule time. */
  wsId?: string | null;
  /** Base delay before Tier 1 workspace context invalidation (default: 180ms). */
  tier1DelayMs?: number;
  /** Bounded random jitter added to Tier 1 delay (default: 40ms). */
  tier1JitterMs?: number;
  /** Base delay before Tier 2 secondary metadata & detail invalidation (default: 550ms). */
  tier2DelayMs?: number;
  /** Bounded random jitter added to Tier 2 delay (default: 60ms). */
  tier2JitterMs?: number;
  /** Random source in [0, 1); injectable for deterministic tests. */
  random?: () => number;
}

const DEFAULT_TIER1_DELAY_MS = 180;
const DEFAULT_TIER1_JITTER_MS = 40;
const DEFAULT_TIER2_DELAY_MS = 550;
const DEFAULT_TIER2_JITTER_MS = 60;

/**
 * Staggered 3-tier workspace-scoped query invalidation used after WS reconnect
 * or WSClient instance swap (workspace switch) to recover missed events without
 * firing a 38-way synchronous refetch burst at t=0.
 *
 * - **Tier 0 (`0ms`, immediate)**: Foreground essentials (7 prefixes): issues,
 *   chat, agent task snapshot, issue execution summaries, agent approvals,
 *   inbox list, and cross-workspace inbox unread summary.
 * - **Tier 1 (`180ms + 0..40ms` jitter)**: Active workspace context (9 prefixes):
 *   agents, runtimes, working agents, projects, iterations, triage, workspace
 *   list, inbox-entry, and inbox-actionable.
 * - **Tier 2 (`550ms + 0..60ms` jitter)**: Secondary metadata & auxiliary
 *   detail caches (22 prefixes): members, squads, skills, invitations, source
 *   code, autopilots, 30d activity/run counts, labels, properties, issue
 *   statuses, plus per-issue and per-chat-session detail prefixes.
 *
 * Returns a `cancel()` function that clears pending Tier 1/2 timers on unmount,
 * re-reconnect, or workspace switch.
 */
export function scheduleWorkspaceReconnectInvalidation(
  qc: QueryClient,
  options: ReconnectInvalidationScheduleOptions = {},
): () => void {
  const wsId = options.wsId !== undefined ? options.wsId : getCurrentWsId();
  const rand = options.random ?? Math.random;
  const tier1Delay =
    (options.tier1DelayMs ?? DEFAULT_TIER1_DELAY_MS) +
    Math.floor(rand() * Math.max(0, options.tier1JitterMs ?? DEFAULT_TIER1_JITTER_MS));
  const tier2Delay =
    (options.tier2DelayMs ?? DEFAULT_TIER2_DELAY_MS) +
    Math.floor(rand() * Math.max(0, options.tier2JitterMs ?? DEFAULT_TIER2_JITTER_MS));

  // Tier 0 (immediate): foreground essentials (<= 7 prefixes).
  if (wsId) {
    qc.invalidateQueries({ queryKey: issueKeys.all(wsId) });
    qc.invalidateQueries({ queryKey: chatKeys.all(wsId) });
    qc.invalidateQueries({ queryKey: agentTaskSnapshotKeys.all(wsId) });
    qc.invalidateQueries({ queryKey: issueExecutionSummaryKeys.all(wsId) });
    qc.invalidateQueries({ queryKey: agentApprovalKeys.all(wsId) });
  }
  // Cross-workspace, so outside the wsId guard: a reconnect may have missed
  // inbox events from any workspace, so re-pull the switcher-dot summary.
  qc.invalidateQueries({ queryKey: ["inbox"] });
  qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });

  const tracksLiveWorkspace = options.wsId === undefined;
  let cancelled = false;
  let tier1Timer: ReturnType<typeof setTimeout> | null = null;
  let tier2Timer: ReturnType<typeof setTimeout> | null = null;

  const isStaleWorkspace = () =>
    tracksLiveWorkspace && Boolean(wsId) && getCurrentWsId() !== wsId;

  // Tier 1: active workspace context.
  tier1Timer = setTimeout(() => {
    tier1Timer = null;
    if (cancelled || isStaleWorkspace()) return;
    if (wsId) {
      qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
      qc.invalidateQueries({ queryKey: runtimeKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: workspaceWorkingAgentsKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: projectKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: ["iterations", wsId] });
      qc.invalidateQueries({ queryKey: triageKeys.all(wsId) });
    }
    qc.invalidateQueries({ queryKey: workspaceKeys.list() });
    qc.invalidateQueries({ queryKey: ["inbox-entry"] });
    qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
  }, tier1Delay);

  // Tier 2: secondary metadata & auxiliary per-issue / per-chat detail caches.
  tier2Timer = setTimeout(() => {
    tier2Timer = null;
    if (cancelled || isStaleWorkspace()) return;
    if (wsId) {
      qc.invalidateQueries({ queryKey: workspaceKeys.members(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.squads(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.invitations(wsId) });
      qc.invalidateQueries({ queryKey: sourceCodeKeys.workspace(wsId) });
      qc.invalidateQueries({ queryKey: autopilotKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: agentActivityKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: agentRunCountsKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: labelKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: propertyKeys.all(wsId) });
      // A catalog edit missed while disconnected would otherwise sit behind the
      // 5-minute staleTime — long enough to offer a status the server already
      // archived, or to keep painting its old name.
      qc.invalidateQueries({ queryKey: issueStatusKeys.all(wsId) });
    }
    // Per-issue caches are keyed without wsId, so issueKeys.all(wsId) does not
    // reach them. Inactive caches only get marked stale and refetch on next
    // mount; mounted observers refetch via TanStack Query's default active mode.
    qc.invalidateQueries({ queryKey: issueKeys.timelineAll() });
    qc.invalidateQueries({ queryKey: issueKeys.reactionsAll() });
    qc.invalidateQueries({ queryKey: issueKeys.subscribersAll() });
    qc.invalidateQueries({ queryKey: issueKeys.usageAll() });
    qc.invalidateQueries({ queryKey: issueKeys.attachmentsAll() });
    qc.invalidateQueries({ queryKey: issueKeys.tasksAll() });
    // Per-chat-session caches are also keyed without wsId.
    qc.invalidateQueries({ queryKey: chatKeys.messagesAll() });
    qc.invalidateQueries({ queryKey: chatKeys.messagesPageAll() });
    qc.invalidateQueries({ queryKey: chatKeys.pendingTaskAll() });
    qc.invalidateQueries({ queryKey: chatKeys.taskMessagesAll() });
    // A chat:cancel_finalized broadcast missed while disconnected is exactly
    // what the durable draft-restore rows exist for (#5219).
    qc.invalidateQueries({ queryKey: chatKeys.draftRestoresAll() });
  }, tier2Delay);

  return () => {
    cancelled = true;
    if (tier1Timer) {
      clearTimeout(tier1Timer);
      tier1Timer = null;
    }
    if (tier2Timer) {
      clearTimeout(tier2Timer);
      tier2Timer = null;
    }
  };
}

export interface RealtimeSyncStores {
  authStore: UseBoundStore<StoreApi<AuthState>>;
}

/**
 * Centralized WS -> store sync. Called once from WSProvider.
 *
 * Uses the "WS as invalidation signal + refetch" pattern:
 * - onAny handler extracts event prefix and calls the matching store refresh
 * - Debounce per-prefix prevents rapid-fire refetches (e.g. bulk issue updates)
 * - Precise handlers only for side effects (toast, navigation, self-check)
 *
 * Per-issue events (comments, activity, reactions, subscribers) are handled
 * both here (invalidation fallback) and by per-page useWSEvent hooks (granular
 * updates). Daemon register events invalidate runtimes globally; heartbeats
 * are skipped to avoid excessive refetches.
 *
 * @param ws - WebSocket client instance (null when not yet connected)
 * @param stores - Platform-created Zustand store instances for auth and workspace
 * @param onToast - Optional callback for showing toast messages (platform-specific)
 */
export function useRealtimeSync(
  ws: WSClient | null,
  stores: RealtimeSyncStores,
  onToast?: (message: string, type?: "info" | "error") => void,
) {
  const { authStore } = stores;
  const qc = useQueryClient();

  // Captured via ref so the (rare) hasOnboarded change doesn't re-subscribe
  // every WS handler in this effect. The resolver reads `.current` at the
  // moment workspace-loss fires, which is what we want.
  const hasOnboarded = useHasOnboarded();
  const hasOnboardedRef = useRef(hasOnboarded);
  hasOnboardedRef.current = hasOnboarded;

  // Main sync: onAny -> refreshMap with debounce
  useEffect(() => {
    if (!ws) return;

    const refreshMap: Record<string, () => void> = {
      agent: () => {
        qc.resetQueries({ queryKey: failureDiagnosticKeys.all });
        const wsId = getCurrentWsId();
        if (wsId) {
          qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
          qc.invalidateQueries({ queryKey: workspaceWorkingAgentsKeys.all(wsId) });
          // Squad members status is derived per agent, so any agent
          // change (status flip, archive, runtime swap) needs to refresh the
          // per-squad members-status cache without refetching the static squad
          // list summary.
          invalidateSquadMemberStatusQueries(qc, wsId);
        }
      },
      member: () => {
        const wsId = getCurrentWsId();
        if (wsId && !isWorkspaceDeparturePending(wsId)) {
          qc.invalidateQueries({ queryKey: workspaceKeys.members(wsId) });
        }
      },
      // workspace:updated is handled by the specific handler below
      // (compares prefixes to decide whether to also invalidate issues).
      // This generic fallback still fires for workspace:deleted (paired
      // with the specific navigation handler) and any future workspace:*
      // events without dedicated handlers.
      workspace: () => {
        qc.invalidateQueries({ queryKey: workspaceKeys.list() });
      },
      skill: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
      },
      project: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: projectKeys.all(wsId) });
      },
      squad: () => {
        const wsId = getCurrentWsId();
        if (wsId) {
          qc.invalidateQueries({ queryKey: workspaceKeys.squads(wsId) });
          // squad:deleted triggers assignee transfer — refresh issues too.
          qc.invalidateQueries({ queryKey: issueKeys.all(wsId) });
        }
      },
      label: () => {
        // Label catalogs are independently scoped to issues, agents, and
        // skills. The generic event prefix does not carry the scope into this
        // dispatcher, so refresh all three resource projections. Issue rows
        // embed label snapshots; agent/skill label pickers use their resource
        // cache plus the shared label query tree.
        const wsId = getCurrentWsId();
        if (wsId) {
          qc.invalidateQueries({ queryKey: ["labels", wsId] });
          qc.invalidateQueries({ queryKey: issueKeys.all(wsId) });
          qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
          qc.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
        }
      },
      // The issue status catalog (MUL-6243). An admin edits it in the settings
      // page; every other tab and device is rendering statuses out of it.
      //
      // Invalidate only — the event carries no entry to merge. Issue caches are
      // deliberately NOT dragged along: a row stores the status KEY, and its
      // name, color and category are resolved from this catalog at render time
      // (`useStatusLabel`, `colorOf`), so refetching the catalog is what makes a
      // rename repaint. Pulling every board and list with it would turn one
      // admin rename into a workspace-wide refetch storm on every connected
      // client. (MUL-6458)
      issue_status: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: issueStatusKeys.all(wsId) });
      },
      pin: () => {
        const wsId = getCurrentWsId();
        const userId = authStore.getState().user?.id;
        if (wsId && userId) qc.invalidateQueries({ queryKey: pinKeys.all(wsId, userId) });
      },
      daemon: () => {
        const wsId = getCurrentWsId();
        if (wsId) {
          qc.invalidateQueries({ queryKey: runtimeKeys.all(wsId) });
          // Shared agents may carry a redacted runtime liveness projection;
          // refetch it when a daemon changes state even if its private runtime
          // is absent from this member's runtime list.
          qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
          // Runtime online/offline transitions move the derived status
          // for every agent that hosts on this runtime, which shifts the
          // working/idle/offline pill on the squad page.
          invalidateSquadMemberStatusQueries(qc, wsId);
        }
      },
      autopilot: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: autopilotKeys.all(wsId) });
      },
      github_installation: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: githubKeys.installations(wsId) });
      },
      lark_installation: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: larkKeys.installations(wsId) });
      },
      slack_installation: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: slackKeys.installations(wsId) });
      },
      dingtalk_installation: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: dingtalkKeys.installations(wsId) });
      },
      vcs_connection: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: ["vcs", wsId] });
      },
      wecom_installation: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: wecomKeys.installations(wsId) });
      },
      telegram_installation: () => {
        const wsId = getCurrentWsId();
        if (wsId) qc.invalidateQueries({ queryKey: telegramKeys.installations(wsId) });
      },
      pull_request: () => {
        // PR list is keyed by issue id, not workspace, so we invalidate all
        // PR queries — the open issue detail page will refetch its own list.
        qc.invalidateQueries({ queryKey: ["github", "pull-requests"] });
      },
      // Powers the agent presence cache: any task lifecycle change
      // (dispatch / completed / failed / cancelled) refreshes the
      // workspace-wide agent-task-snapshot query so per-agent presence
      // reflects the change. task:message is NOT in this prefix path — it
      // stays in specificEvents to avoid an invalidate storm during long runs.
      task: () => {
        const wsId = getCurrentWsId();
        if (!wsId) return;
        qc.invalidateQueries({ queryKey: agentTaskSnapshotKeys.list(wsId) });
        qc.invalidateQueries({ queryKey: issueExecutionSummaryKeys.list(wsId) });
        qc.invalidateQueries({ queryKey: workspaceWorkingAgentsKeys.all(wsId) });
        // The Table working-agent shortcut derives an assignee set from the
        // projection above. Refresh its server-owned graph alongside that set
        // so rows/groups/facets cannot remain on an old task transition while
        // the projection refetches (global staleTime is Infinity).
        qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
        // 30d activity series shares the same lifecycle signal — any task
        // completion / failure shifts the histogram. (Dispatch alone
        // doesn't change a completed_at-anchored series, but invalidating
        // here keeps the WS-handler shape uniform; the resulting refetch
        // is cheap.) Both the list (trailing 7d slice) and the detail
        // panel read off this single cache.
        qc.invalidateQueries({ queryKey: agentActivityKeys.last30d(wsId) });
        // 30-day run count likewise increments per task lifecycle event.
        qc.invalidateQueries({ queryKey: agentRunCountsKeys.last30d(wsId) });
        // Per-agent task list (Activity tab "Recent work"). Prefix match
        // catches every agent's list — the per-agent detail key sits
        // under agentTasks/<wsId>/<agentId>.
        qc.invalidateQueries({ queryKey: agentTasksKeys.all(wsId) });
        // Per-issue task list (issue-detail Execution log). Prefix match
        // across all issues — keeps the contract "any task: event makes
        // every list-of-tasks query stale" so cache stays fresh even
        // when the relevant component isn't currently mounted.
        qc.invalidateQueries({ queryKey: ["issues", "tasks"] });
        // Per-issue token usage card (issue-detail right rail). Same
        // shape as the tasks invalidation above — any task lifecycle
        // event shifts the aggregated usage numbers.
        qc.invalidateQueries({ queryKey: ["issues", "usage"] });
        // Squad members-status reads the same task lifecycle to flip
        // working ↔ idle for each agent member.
        invalidateSquadMemberStatusQueries(qc, wsId);
        // Comment trigger previews answer "who would a send wake right
        // now" — the pending-task dedup guard makes that answer
        // queue-dependent, so any task lifecycle change must refresh an
        // open composer's chips (e.g. an agent finishing its run becomes
        // triggerable again mid-typing).
        qc.invalidateQueries({ queryKey: issueKeys.commentTriggerPreviewAll() });
        // Issue-trigger previews (assign/status/create/batch) are deliberately
        // NOT invalidated here. Unlike comment triggers, the assign source
        // (create / assignee change) cancels existing tasks before enqueuing, so
        // a task event can never change its verdict; only the status source's
        // pending dedup could, and that preview is advisory — the write path
        // re-evaluates authoritatively, so a rare stale label is harmless.
        // Refetching every mounted preview on every workspace task event caused
        // visible flicker, so the preview now refetches only on input change
        // (signature), mirroring its query design (MUL-3375).
      },
    };

    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const debouncedRefresh = (prefix: string, fn: () => void) => {
      const existing = timers.get(prefix);
      if (existing) clearTimeout(existing);
      timers.set(
        prefix,
        setTimeout(() => {
          timers.delete(prefix);
          fn();
        }, 100),
      );
    };

    // Guard workspace-scoped cache patchers against cross-workspace switch races:
    // if the WS socket is still bound to an outgoing workspace slug that no longer
    // matches the active route slug, ignore its workspace-scoped frames.
    const getActiveWsIdForWS = (): string | null => {
      const wsSlug = typeof ws.getWorkspaceSlug === "function" ? ws.getWorkspaceSlug() : null;
      const currentSlug = getCurrentSlug();
      if (wsSlug && currentSlug && wsSlug !== currentSlug) {
        return null;
      }
      return getCurrentWsId();
    };

    // Event types handled by specific handlers below -- skip generic refresh
    const specificEvents = new Set([
      "iteration:updated",
      "triage:updated",
      "workspace:updated",
      "issue:updated", "issue:created", "issue:deleted", "issue_reminder:updated", "issue_attachments:changed", "issue_labels:changed", "issue_metadata:changed", "issue_properties:changed", "property:created", "property:updated", "inbox:new",
      "comment:created", "comment:updated", "comment:deleted",
      "comment:resolved", "comment:unresolved",
      "activity:created",
      "reaction:added", "reaction:removed",
      "issue_reaction:added", "issue_reaction:removed",
      "subscriber:added", "subscriber:removed",
      "daemon:heartbeat",
      // Incrementally patched workspace metadata / entity events: bypass coarse
      // refreshMap invalidation storms.
      "agent:status",
      "member:updated", "member:removed",
      "skill:created", "skill:updated", "skill:deleted",
      "pin:created", "pin:deleted", "pin:reordered",
      "label:created", "label:updated", "label:deleted",
      "project:created", "project:updated", "project:deleted",
      "autopilot:updated", "autopilot:deleted",
      // Chat events are handled explicitly below; do not double-invalidate.
      "chat:message", "chat:done", "chat:quick_actions", "chat:cancel_finalized", "chat:session_read",
      "chat:session_created", "chat:session_deleted", "chat:session_updated",
      // Streaming / non-terminal task events patch snapshot & execution summary
      // caches incrementally instead of triggering the 11-way refreshMap.task
      // invalidation storm (30d histograms, run counts, issue usage, table).
      "task:stream_delta",
      "task:message",
      "task:progress",
      "task:queued", "task:dispatch", "task:running", "task:waiting_local_directory",
      "task:code_review_updated",
      "approval:updated",
      // Terminal task transitions (task:completed / task:failed / task:cancelled /
      // task:branch_adopted) deliberately stay OUT of specificEvents so they
      // still refresh 30d activity histograms, run counts, issue usage, and table
      // projections via refreshMap.task alongside chat-specific ws.on() handlers.
    ]);

    const unsubAny = ws.onAny((msg) => {
      if (msg.type.startsWith("inbox:") && msg.type !== "inbox:new") {
        const sourceWsId = inboxEventWorkspaceId(msg.payload);
        // A shared prefix timer would discard workspace A when B arrives in
        // the same window. Each personal source keeps its own invalidation.
        debouncedRefresh(`inbox:${sourceWsId ?? "all"}`, () => onInboxUpdated(qc, msg.payload));
        return;
      }
      if (msg.type === "collaboration:workbench_changed") {
        const workspaceId = getCurrentWsId();
        if (workspaceId && isCollaborationInvalidation(msg.payload)) {
          debouncedRefresh(`collaboration-source:${workspaceId}`, () => invalidateSourceIssueViews(qc, workspaceId));
        }
        return;
      }
      if (msg.type.startsWith("project_resource:")) {
        const wsId = getCurrentWsId();
        const payload = msg.payload;
        if (wsId && payload && typeof payload === "object" && "project_id" in payload &&
            typeof payload.project_id === "string" && payload.project_id) {
          refreshProjectResources(qc, wsId, payload.project_id);
        }
        return;
      }
      if (msg.type === "pin:created" || msg.type === "pin:deleted" || msg.type === "pin:reordered") {
        const wsId = getCurrentWsId();
        const userId = authStore.getState().user?.id;
        if (wsId && userId) {
          if (msg.type === "pin:created") {
            applyPinCreatedToCache(qc, wsId, userId, msg.payload as PinCreatedEventPayload, msg.actor_id);
          } else if (msg.type === "pin:deleted") {
            applyPinDeletedToCache(qc, wsId, userId, msg.payload as PinDeletedEventPayload, msg.actor_id);
          } else {
            applyPinReorderedToCache(qc, wsId, userId, msg.payload as PinReorderedEventPayload, msg.actor_id);
          }
        }
        return;
      }
      if (projectManagementEvent(msg.type)) {
        const wsId = getCurrentWsId();
        if (wsId) debouncedRefresh("project-management", () => { void qc.invalidateQueries({ queryKey: projectKeys.all(wsId) }); });
      }
      if (iterationManagementEvent(msg.type)) {
        const wsId = getCurrentWsId();
        if (wsId) debouncedRefresh(`iterations:${wsId}`, () => { void qc.invalidateQueries({ queryKey: ["iterations", wsId] }); });
      }
      if (specificEvents.has(msg.type)) return;
      const prefix = msg.type.split(":")[0] ?? "";
      const refresh = refreshMap[prefix];
      if (refresh) debouncedRefresh(prefix, refresh);
    });

    // --- Specific event handlers (granular cache updates) ---
    // No self-event filtering: actor_id identifies the USER, not the TAB.
    // Filtering by actor_id would block other tabs of the same user.
    // Instead, both mutations and WS handlers use dedup checks to be idempotent.

    const unsubIterationUpdated = ws.on("iteration:updated", () => {
      const wsId = getCurrentWsId();
      if (wsId) {
        void qc.invalidateQueries({ queryKey: ["iterations", wsId] });
        void qc.invalidateQueries({ queryKey: ["issues", wsId] });
        void refreshIterationSettingsDependents(qc, wsId);
      }
    });
    const unsubTriageUpdated = ws.on("triage:updated", (payload) => onTriageUpdated(qc, payload));

    const unsubIssueUpdated = ws.on("issue:updated", (p) => {
      const payload = p as IssueUpdatedPayload;
      const { issue } = payload;
      if (!issue?.id) return;
      const wsId = issue.workspace_id ?? getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, issue.id, { admissionStatus: issue.admission_status });
        onIssueUpdated(qc, wsId, issue, {
          assigneeChanged: payload.assignee_changed,
          statusChanged: payload.status_changed,
          projectChanged: payload.project_changed,
        });
        if (issue.status) {
          onInboxIssueStatusChanged(qc, wsId, issue.id, issue.status);
        }
        if (payload.status_changed) {
          debouncedRefresh(`inbox-issue-status:${wsId}`, () => {
            void qc.invalidateQueries({ queryKey: ["inbox-entry"] });
            void qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
          });
        }
      }
    });

    const unsubIssueCreated = ws.on("issue:created", (p) => {
      const { issue } = p as IssueCreatedPayload;
      if (!issue) return;
      const wsId = issue.workspace_id ?? getCurrentWsId();
      if (wsId) onIssueCreated(qc, wsId, issue);
    });

    const unsubIssueReminderUpdated = ws.on("issue_reminder:updated", (p) => {
      const wsId = getCurrentWsId();
      if (!wsId) return;
      const payload = p as { issue_id?: string; reminder?: IssueReminder | null };
      if (!payload?.issue_id) return;
      qc.setQueryData<IssueReminder[]>(issueReminderKeys.all(wsId), (old) =>
        upsertIssueReminderInList(old, payload.issue_id!, payload.reminder ?? null),
      );
    });

    const unsubIssueDeleted = ws.on("issue:deleted", (p) => {
      const { issue_id } = p as IssueDeletedPayload;
      if (!issue_id) return;
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, issue_id, { deleted: true });
        onIssueDeleted(qc, wsId, issue_id);
        onInboxIssueDeleted(qc, wsId, issue_id);
        debouncedRefresh(`inbox-issue-deleted:${wsId}`, () => {
          void qc.invalidateQueries({ queryKey: ["inbox-entry"] });
          void qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
        });
      }
    });

    const unsubIssueLabelsChanged = ws.on("issue_labels:changed", (p) => {
      const { issue_id, labels, issue_revision } = p as IssueLabelsChangedPayload;
      if (!issue_id) return;
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, issue_id);
        onIssueLabelsChanged(qc, wsId, issue_id, labels ?? [], issue_revision);
      }
    });

    const unsubIssueAttachmentsChanged = ws.on("issue_attachments:changed", (p) => {
      const { issue_id, issue_revision } = p as IssueAttachmentsChangedPayload;
      if (!issue_id) return;
      qc.invalidateQueries({ queryKey: issueKeys.attachments(issue_id) });
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, issue_id);
        onIssueAuxiliaryRevision(qc, wsId, issue_id, issue_revision);
      }
    });

    const unsubIssueMetadataChanged = ws.on("issue_metadata:changed", (p) => {
      const { issue_id, metadata, issue_revision } = p as IssueMetadataChangedPayload;
      if (!issue_id) return;
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, issue_id);
        onIssueMetadataChanged(qc, wsId, issue_id, metadata ?? {}, issue_revision);
      }
    });

    const unsubIssuePropertiesChanged = ws.on("issue_properties:changed", (p) => {
      const { issue_id, properties, issue_revision } = p as IssuePropertiesChangedPayload;
      if (!issue_id) return;
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, issue_id);
        onIssuePropertiesChanged(qc, wsId, issue_id, properties ?? {}, issue_revision);
        // The catalog embeds per-definition usage counts; every value
        // set/unset shifts them. The list is tiny, so a refetch beats
        // trying to patch counts client-side.
        qc.invalidateQueries({ queryKey: propertyKeys.all(wsId) });
      }
    });

    // Definition changes (create / rename / options / archive) — patch cached
    // catalog lists directly when payload carries the definition; still refresh
    // Table query graphs because group order & option availability depend on it.
    const unsubPropertyChanged = (["property:created", "property:updated"] as const).map((event) =>
      ws.on(event, (p) => {
        const wsId = getActiveWsIdForWS();
        if (wsId) {
          applyPropertyChangedToCache(qc, wsId, event, p as PropertyEventPayload);
        }
      }),
    );

    const unsubInboxNew = ws.on("inbox:new", async (p) => {
      const { item } = p as InboxNewPayload;
      if (!item) return;
      await handleInboxNew(qc, item);
    });

    // --- Timeline event handlers (global fallback) ---
    // These events are also handled granularly by useIssueTimeline when
    // IssueDetail is mounted. This global handler exists to mark the
    // timeline cache stale for issues whose IssueDetail is *not* mounted,
    // so stale data isn't served on next mount (staleTime: Infinity, set on
    // the QueryClient default, relies on this).
    //
    // `refetchType: "none"` is the load-bearing detail: without it, an
    // active IssueDetail observer would refetch the entire timeline on
    // every comment / activity / reaction event. The refetch replaces
    // every entry's reference and busts React.memo on every CommentCard
    // subtree (visible during AI streaming as a flash across all sibling
    // threads, MUL-1941). Inactive observers don't refetch either way;
    // when IssueDetail mounts later, the stale flag triggers the refetch
    // through `refetchOnMount`. Active observers stay fresh via the
    // granular setQueryData handlers in `useIssueTimeline`.
    const invalidateTimeline = (issueId: string) => {
      qc.invalidateQueries({
        queryKey: issueKeys.timeline(issueId),
        refetchType: "none",
      });
    };

    const unsubCommentCreated = ws.on("comment:created", (p) => {
      const { comment, issue_revision: issueRevision } = p as CommentCreatedPayload;
      if (!comment?.issue_id) return;
      invalidateTimeline(comment.issue_id);
      // A new comment bumps the parent issue's updated_at server-side
      // (MUL-5009), so any open board/list sorted by "Updated date" has
      // drifted. Refetch just those keys to re-sort the commented card into
      // place; every other sort is untouched. Only comment:created bumps
      // updated_at, so the other comment events below deliberately do not.
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, comment.issue_id);
        invalidateUpdatedAtSortedIssueLists(qc, wsId);
        invalidateLastActivitySortedIssueLists(qc, wsId);
        // A comment carries only the aggregate owner revision, not a full
        // Issue snapshot. Mark stale projections for an authoritative fetch
        // without making a later full snapshot look older than the cache.
        if (issueRevision) {
          onIssueAuxiliaryRevision(qc, wsId, comment.issue_id, issueRevision);
        } else {
          invalidateIssueOwnerProjections(qc, wsId, comment.issue_id);
        }
      }
    });

    const unsubCommentUpdated = ws.on("comment:updated", (p) => {
      const { comment, issue_revision } = p as CommentUpdatedPayload;
      if (!comment?.issue_id) return;
      invalidateTimeline(comment.issue_id);
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, comment.issue_id);
        invalidateLastActivitySortedIssueLists(qc, wsId);
        if (issue_revision) {
          onIssueAuxiliaryRevision(qc, wsId, comment.issue_id, issue_revision);
        } else {
          invalidateIssueOwnerProjections(qc, wsId, comment.issue_id);
        }
      }
    });

    const unsubCommentDeleted = ws.on("comment:deleted", (p) => {
      const { issue_id, issue_revision } = p as CommentDeletedPayload;
      if (!issue_id) return;
      invalidateTimeline(issue_id);
      const wsId = getCurrentWsId();
      if (wsId) {
        invalidateTriageIssue(qc, wsId, issue_id);
        invalidateLastActivitySortedIssueLists(qc, wsId);
        if (issue_revision) {
          onIssueAuxiliaryRevision(qc, wsId, issue_id, issue_revision);
        } else {
          invalidateIssueOwnerProjections(qc, wsId, issue_id);
        }
      }
    });

    const unsubCommentResolved = ws.on("comment:resolved", (p) => {
      const { comment } = p as CommentResolvedPayload;
      if (comment?.issue_id) invalidateTimeline(comment.issue_id);
    });

    const unsubCommentUnresolved = ws.on("comment:unresolved", (p) => {
      const { comment } = p as CommentUnresolvedPayload;
      if (comment?.issue_id) invalidateTimeline(comment.issue_id);
    });

    const unsubActivityCreated = ws.on("activity:created", (p) => {
      const { issue_id } = p as ActivityCreatedPayload;
      if (issue_id) invalidateTimeline(issue_id);
    });

    const unsubReactionAdded = ws.on("reaction:added", (p) => {
      const { issue_id } = p as ReactionAddedPayload;
      if (issue_id) invalidateTimeline(issue_id);
    });

    const unsubReactionRemoved = ws.on("reaction:removed", (p) => {
      const { issue_id } = p as ReactionRemovedPayload;
      if (issue_id) invalidateTimeline(issue_id);
    });

    // --- Issue-level reactions & subscribers (incremental cache patches) ---

    const unsubIssueReactionAdded = ws.on("issue_reaction:added", (p) => {
      const payload = p as IssueReactionAddedPayload;
      const { issue_id, issue_revision } = payload;
      if (issue_id) {
        applyIssueReactionAddedToCache(qc, payload);
        const wsId = getCurrentWsId();
        if (wsId) {
          invalidateTriageIssue(qc, wsId, issue_id);
          onIssueAuxiliaryRevision(qc, wsId, issue_id, issue_revision);
        }
      }
    });

    const unsubIssueReactionRemoved = ws.on("issue_reaction:removed", (p) => {
      const payload = p as IssueReactionRemovedPayload;
      const { issue_id, issue_revision } = payload;
      if (issue_id) {
        applyIssueReactionRemovedToCache(qc, payload);
        const wsId = getCurrentWsId();
        if (wsId) {
          invalidateTriageIssue(qc, wsId, issue_id);
          onIssueAuxiliaryRevision(qc, wsId, issue_id, issue_revision);
        }
      }
    });

    const unsubSubscriberAdded = ws.on("subscriber:added", (p) => {
      const { issue_id } = p as SubscriberAddedPayload;
      if (issue_id) qc.invalidateQueries({ queryKey: issueKeys.subscribers(issue_id) });
    });

    const unsubSubscriberRemoved = ws.on("subscriber:removed", (p) => {
      applySubscriberRemovedToCache(qc, p as SubscriberRemovedPayload);
    });

    // --- Incremental workspace entity / metadata patchers ---

    const unsubAgentStatus = ws.on("agent:status", (p) => {
      const wsId = getCurrentWsId();
      if (wsId) {
        applyAgentStatusToCache(qc, wsId, p as AgentStatusEventPayload);
      }
    });

    const unsubMemberUpdated = ws.on("member:updated", (p) => {
      const wsId = getCurrentWsId();
      if (wsId) {
        applyMemberUpdatedToCache(qc, wsId, p as Partial<MemberUpdatedPayload>);
      }
    });

    const unsubSkillCreated = ws.on("skill:created", (p) => {
      const wsId = getActiveWsIdForWS();
      if (wsId) applySkillCreatedOrUpdatedToCache(qc, wsId, p as SkillEventPayload);
    });

    const unsubSkillUpdated = ws.on("skill:updated", (p) => {
      const wsId = getActiveWsIdForWS();
      if (wsId) applySkillCreatedOrUpdatedToCache(qc, wsId, p as SkillEventPayload);
    });

    const unsubSkillDeleted = ws.on("skill:deleted", (p) => {
      const wsId = getActiveWsIdForWS();
      if (wsId) applySkillDeletedToCache(qc, wsId, p as SkillEventPayload);
    });

    const unsubLabelCreated = ws.on("label:created", (p) => {
      const wsId = getActiveWsIdForWS();
      if (wsId) applyLabelCreatedToCache(qc, wsId, p as LabelEventPayload);
    });

    const unsubLabelUpdated = ws.on("label:updated", (p) => {
      const wsId = getActiveWsIdForWS();
      if (wsId) applyLabelUpdatedToCache(qc, wsId, p as LabelEventPayload);
    });

    const unsubLabelDeleted = ws.on("label:deleted", (p) => {
      const wsId = getActiveWsIdForWS();
      if (wsId) applyLabelDeletedToCache(qc, wsId, p as LabelEventPayload);
    });

    const unsubProjectCreated = ws.on("project:created", (p) => {
      const wsId = getCurrentWsId();
      if (wsId) applyProjectCreatedToCache(qc, wsId, p as ProjectEventPayload);
    });

    const unsubProjectUpdated = ws.on("project:updated", (p) => {
      const wsId = getCurrentWsId();
      if (wsId) applyProjectUpdatedToCache(qc, wsId, p as ProjectEventPayload);
    });

    const unsubProjectDeleted = ws.on("project:deleted", (p) => {
      const wsId = getCurrentWsId();
      applyProjectDeletedToCache(qc, wsId ?? "", p as ProjectEventPayload);
    });

    const unsubAutopilotUpdated = ws.on("autopilot:updated", (p) => {
      const wsId = getCurrentWsId();
      if (wsId) applyAutopilotUpdatedToCache(qc, wsId, p as AutopilotEventPayload);
    });

    const unsubAutopilotDeleted = ws.on("autopilot:deleted", (p) => {
      const wsId = getCurrentWsId();
      if (wsId) applyAutopilotDeletedToCache(qc, wsId, p as AutopilotEventPayload);
    });

    // --- Side-effect handlers (toast, navigation) ---

    // After the current workspace disappears (deleted or we were kicked out),
    // navigate to another workspace the user still has access to, or to the
    // create-workspace page. We use a full-page navigation: this reliably
    // tears down any in-flight queries / subscriptions tied to the dead
    // workspace without relying on framework-specific routers from here in
    // core.
    const relocateAfterWorkspaceLoss = async (lostWsId: string) => {
      const wsList = await qc.fetchQuery({
        ...workspaceListOptions(),
        staleTime: 0,
      });
      const remaining = wsList.filter((w) => w.id !== lostWsId);
      const target = resolvePostAuthDestination(
        remaining,
        hasOnboardedRef.current,
      );
      if (typeof window !== "undefined") {
        window.location.assign(target);
      }
    };

    const unsubWsUpdated = ws.on("workspace:updated", (p) => {
      applyWorkspaceUpdatedToCache(qc, p as WorkspaceUpdatedPayload);
    });

    const unsubWsDeleted = ws.on("workspace:deleted", (p) => {
      const { workspace_id } = p as WorkspaceDeletedPayload;
      // Self-initiated delete: useDeleteWorkspace owns storage cleanup and
      // navigation (both run after the DELETE resolves). Reacting here too
      // would race that flow's navigation with a full-page relocate — the
      // CancelledError + reload combo this guard exists to prevent. This
      // handler only serves deletes initiated elsewhere (other user/device).
      if (isWorkspaceDeletePending(workspace_id)) return;
      clearProtectedProjectContent(qc, workspace_id);
      // Event payload has UUID; look up slug from cached workspace list
      // since clearWorkspaceStorage keys are namespaced by slug.
      const wsList = qc.getQueryData<{ id: string; slug: string }[]>(workspaceKeys.list()) ?? [];
      const deletedSlug = wsList.find((w) => w.id === workspace_id)?.slug;
      if (deletedSlug) clearWorkspaceStorage(defaultStorage, deletedSlug);
      if (getCurrentWsId() === workspace_id) {
        logger.warn("current workspace deleted, switching");
        onToast?.("This workspace was deleted", "info");
        relocateAfterWorkspaceLoss(workspace_id);
      }
    });

    const unsubMemberRemoved = ws.on("member:removed", (p) => {
      qc.resetQueries({ queryKey: failureDiagnosticKeys.all });
      const payload = p as MemberRemovedPayload;
      const { user_id, workspace_id } = payload;
      const myUserId = authStore.getState().user?.id;
      if (!myUserId || user_id !== myUserId) {
        const targetWsId = workspace_id || getCurrentWsId();
        if (targetWsId && !isWorkspaceDeparturePending(targetWsId)) {
          applyOtherMemberRemovedToCache(qc, targetWsId, payload);
        }
        return;
      }

      const targetWsId = workspace_id || getCurrentWsId();
      if (!targetWsId) return;
      // Self-initiated leave: useLeaveWorkspace owns storage/project cleanup
      // and navigation (both run after the leave resolves). Reacting here too
      // would race that flow's navigation with a full-page relocate and show a
      // misleading "You were removed" toast.
      if (isWorkspaceLeavePending(targetWsId)) return;

      clearProtectedProjectContent(qc, targetWsId);
      const wsList =
        qc.getQueryData<{ id: string; slug: string }[]>(workspaceKeys.list()) ??
        [];
      const removedSlug =
        wsList.find((w) => w.id === targetWsId)?.slug ??
        (getCurrentWsId() === targetWsId ? getCurrentSlug() : null);
      if (removedSlug) clearWorkspaceStorage(defaultStorage, removedSlug);

      if (getCurrentWsId() === targetWsId) {
        logger.warn("removed from workspace, switching");
        onToast?.("You were removed from this workspace", "info");
        relocateAfterWorkspaceLoss(targetWsId);
      } else {
        qc.invalidateQueries({ queryKey: workspaceKeys.list() });
      }
    });

    const unsubMemberAdded = ws.on("member:added", (p) => {
      const payload = p as MemberAddedPayload;
      const myUserId = authStore.getState().user?.id;
      if (applyMemberAddedToCache(qc, payload, myUserId)) {
        const joinedWsId = payload.member?.workspace_id || payload.workspace_id;
        if (joinedWsId) {
          unmarkWorkspaceLeavePending(joinedWsId);
          clearWorkspaceAccessDenial(joinedWsId);
        }
        onToast?.(
          `You joined ${payload.workspace_name ?? "a workspace"}`,
          "info",
        );
      }
    });

    // invitation:created — notify the invitee of a new pending invitation
    const unsubInvitationCreated = ws.on("invitation:created", (p) => {
      const { workspace_name } = p as InvitationCreatedPayload;
      qc.invalidateQueries({ queryKey: workspaceKeys.myInvitations() });
      onToast?.(
        `You were invited to ${workspace_name ?? "a workspace"}`,
        "info",
      );
    });

    // invitation:accepted / declined / revoked — refresh invitation lists
    const unsubInvitationAccepted = ws.on("invitation:accepted", () => {
      const currentWsId = getCurrentWsId();
      if (currentWsId) {
        qc.invalidateQueries({ queryKey: workspaceKeys.invitations(currentWsId) });
        qc.invalidateQueries({ queryKey: workspaceKeys.members(currentWsId) });
      }
    });
    const unsubInvitationDeclined = ws.on("invitation:declined", () => {
      const currentWsId = getCurrentWsId();
      if (currentWsId) {
        qc.invalidateQueries({ queryKey: workspaceKeys.invitations(currentWsId) });
      }
    });
    const unsubInvitationRevoked = ws.on("invitation:revoked", () => {
      qc.invalidateQueries({ queryKey: workspaceKeys.myInvitations() });
    });

    // --- Chat / task events (global, survives ChatWindow unmount) ---
    //
    // Single source of truth: the Query cache. No Zustand writes here — the
    // earlier mirror caused a race where the cache and store disagreed
    // during the invalidate → refetch window and the UI rendered duplicates.
    //
    // task:message is written directly into the task-messages cache so the
    // live timeline updates in place. chat:message / chat:done /
    // task:completed / task:failed invalidate messages + pending-task so the
    // DB remains authoritative.

    // Two guards stand between the workspace-wide message firehose and the
    // renderer (MUL-6396). `task:message` is broadcast to EVERY client for
    // EVERY run in the workspace, but only the handful of runs a user actually
    // opens is ever rendered:
    //
    // 1. Frames are kept only for a task this client already holds a timeline
    //    entry for — opened at some point, and not yet garbage-collected. The
    //    old `(old = [])` default built that entry on first sight instead, so
    //    every client accumulated the transcript of every run its user would
    //    never open, unbounded tool input included.
    // 2. Frames that survive that gate are coalesced into one cache write per
    //    window, so a burst costs one merge and one render instead of N.
    //
    // The entry can be collected between the two, which is why the flush
    // re-checks rather than trusting the gate — see flushTaskMessages.
    const taskMessageBatches = new Map<string, TaskMessagePayload[]>();
    const taskStreamDeltaBatches = new Map<string, TaskStreamDeltaPayload[]>();
    let taskMessageFlushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushTaskMessages = () => {
      taskMessageFlushTimer = null;

      const taskIds = new Set<string>([
        ...taskStreamDeltaBatches.keys(),
        ...taskMessageBatches.keys(),
      ]);
      for (const taskId of taskIds) {
        // Re-check, because holding was last verified up to a window ago and
        // `setQueryData` does NOT postpone garbage collection — query-core arms
        // that timer when the last observer leaves and never again on write.
        // Closing a transcript while its run keeps streaming therefore has the
        // entry disappear mid-window, and writing then REBUILDS it holding only
        // this batch. With the app-wide `staleTime: Infinity` the next open
        // would read that stub as fresh and never fetch, so everything before
        // it would be missing until the window is reloaded. Dropping the batch
        // instead costs nothing: the rows are persisted, so the next open
        // fetches the whole timeline.
        if (!isTaskMessageTimelineHeld(qc, taskId)) {
          continue;
        }
        const deltas = taskStreamDeltaBatches.get(taskId);
        const batch = taskMessageBatches.get(taskId);
        qc.setQueriesData<TaskMessagePayload[]>(
          { queryKey: chatKeys.taskMessages(taskId) },
          (old = []) => {
            let next = old;
            if (deltas && deltas.length > 0) {
              next = applyTaskStreamDeltasBySeq(next, deltas);
            }
            if (batch && batch.length > 0) {
              next = mergeTaskMessagesBySeq(next, batch);
            }
            return next;
          },
        );
      }
      taskStreamDeltaBatches.clear();
      taskMessageBatches.clear();
    };

    const patchExecutionSummaryFromMessage = (payload: TaskMessagePayload) => {
      const wsId = getCurrentWsId();
      if (!wsId || !payload.issue_id) return;
      const key = issueExecutionSummaryKeys.list(wsId);
      const current = qc.getQueryData<IssueExecutionSummary[]>(key);
      if (!current || current.length === 0) return;
      const idx = current.findIndex((entry) => entry.issue_id === payload.issue_id);
      if (idx === -1) return;
      const target = current[idx]!;
      if (target.status !== "running") return;

      const nowIso = payload.created_at || new Date().toISOString();
      let nextStageIndex = target.stage_index;
      let nextStageKind = target.stage_kind;
      let nextAction = target.current_action;

      if (payload.type === "tool_use") {
        const input = payload.input;
        const category = classifyTool(payload.tool, input);
        if (category === "command") {
          if (nextStageIndex < 2) {
            nextStageIndex = 2;
            nextStageKind = "verify";
          }
          if (typeof input?.command === "string" && input.command.trim()) {
            const cleaned = input.command.replace(/\s+/g, " ").trim();
            nextAction = cleaned.length > 56 ? `${cleaned.slice(0, 55)}…` : cleaned;
          }
        } else if (category === "write") {
          if (nextStageIndex < 1) {
            nextStageIndex = 1;
            nextStageKind = "implement";
          }
          const shortFp = shortenToolPath(input?.file_path ?? input?.path);
          if (shortFp) {
            nextAction = payload.tool ? `${payload.tool} ${shortFp}` : shortFp;
          }
        }
      }

      // Skip redundant cache writes for text/thinking token chunks within 5s.
      const prevMs = target.last_activity_at ? Date.parse(target.last_activity_at) : 0;
      const nextMs = Date.parse(nowIso);
      const changedMeta =
        nextStageIndex !== target.stage_index ||
        nextStageKind !== target.stage_kind ||
        nextAction !== target.current_action;
      if (!changedMeta && Number.isFinite(prevMs) && Number.isFinite(nextMs) && nextMs - prevMs < 5_000) {
        return;
      }

      const nextList = current.slice();
      nextList[idx] = {
        ...target,
        last_activity_at: nowIso,
        stage_index: nextStageIndex,
        stage_kind: nextStageKind,
        current_action: nextAction,
      };
      qc.setQueryData(key, nextList);
    };

    const invalidateInboxGateProjections = (wsId: string | null | undefined) => {
      debouncedRefresh(`inbox-gates:${wsId ?? "account"}`, () => {
        if (wsId) {
          void qc.invalidateQueries({ queryKey: inboxKeys.all(wsId) });
        }
        void qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });
        void qc.invalidateQueries({ queryKey: ["inbox-entry"] });
        void qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
      });
    };

    const unsubTaskCodeReview = ws.on("task:code_review_updated", (p) => {
      const payload = p as {
        task_id?: string;
        issue_id?: string;
        workspace_id?: string;
        is_final?: boolean;
        review_status?: string;
      };
      const wsId = payload?.workspace_id || getCurrentWsId();
      if (wsId && payload?.task_id) {
        qc.invalidateQueries({ queryKey: codeReviewKeys.taskRoot(wsId, payload.task_id) });
      }
      if (wsId && payload?.issue_id) {
        qc.invalidateQueries({ queryKey: codeReviewKeys.issueRounds(wsId, payload.issue_id) });
      }
      if (payload?.is_final || payload?.review_status !== undefined) {
        invalidateInboxGateProjections(wsId);
      }
    });

    const unsubTaskBranchAdopted = ws.on("task:branch_adopted", (p) => {
      const payload = p as { workspace_id?: string };
      const wsId = payload?.workspace_id || getCurrentWsId();
      invalidateInboxGateProjections(wsId);
    });

    const unsubApprovalUpdated = ws.on("approval:updated", (p) => {
      const payload = p as { workspace_id?: string };
      const wsId = payload?.workspace_id || getCurrentWsId();
      if (wsId) {
        qc.invalidateQueries({ queryKey: agentApprovalKeys.all(wsId) });
      }
      invalidateInboxGateProjections(wsId);
    });

    const unsubTaskStreamDelta = ws.on("task:stream_delta", (p) => {
      const payload = p as TaskStreamDeltaPayload;
      if (!payload?.task_id || !payload.content) return;
      if (!isTaskMessageTimelineHeld(qc, payload.task_id)) return;

      const batch = taskStreamDeltaBatches.get(payload.task_id);
      if (batch) batch.push(payload);
      else taskStreamDeltaBatches.set(payload.task_id, [payload]);

      if (!taskMessageFlushTimer) {
        taskMessageFlushTimer = setTimeout(flushTaskMessages, TASK_MESSAGE_FLUSH_MS);
      }
    });

    const unsubTaskMessage = ws.on("task:message", (p) => {
      const payload = p as TaskMessagePayload;
      patchExecutionSummaryFromMessage(payload);
      // Cheap Map lookup, and it runs before anything allocates — this is the
      // hot path for every run in the workspace, not just the visible ones.
      if (!isTaskMessageTimelineHeld(qc, payload.task_id)) return;

      const batch = taskMessageBatches.get(payload.task_id);
      if (batch) batch.push(payload);
      else taskMessageBatches.set(payload.task_id, [payload]);

      // Fixed window, not a resetting debounce: a continuous stream must still
      // flush every TASK_MESSAGE_FLUSH_MS instead of being starved until a gap.
      if (!taskMessageFlushTimer) {
        taskMessageFlushTimer = setTimeout(flushTaskMessages, TASK_MESSAGE_FLUSH_MS);
      }

      chatWsLogger.debug("task:message (global)", {
        task_id: payload.task_id,
        seq: payload.seq,
        type: payload.type,
      });
    });

    // Helpers reused by chat lifecycle handlers.
    //
    // SECURITY (review on PR #5018 / MUL-4159): chat `task:*` events are a
    // *workspace fanout* — every member of the workspace receives them — and
    // the payload carries no creator / agent-visibility. So we must NEVER
    // optimistically write the cross-session pending AGGREGATE
    // (chatKeys.pendingTasks / chatKeys.pendingTasksHasAny) from these events:
    // member B starting a chat task would otherwise flip member A's FAB to
    // has_pending=true, bypassing the server-side permission filter on
    // /api/chat/pending-tasks[/has-any]. Instead we authoritatively (debounced)
    // invalidate the aggregate so it is refetched through the filtering
    // endpoint, which only returns the caller's own creator-owned,
    // accessible-agent tasks.
    //
    // The per-session `pendingTask` cache IS still written directly by the
    // handlers below — it is keyed by chat_session_id and only rendered for a
    // session the user is allowed to open (server-gated), so it is not a
    // cross-user aggregate leak.
    //
    // chat:message is intentionally NOT a trigger (it fires per streamed
    // message and would re-create the request storm MUL-4159 fixed); the
    // aggregate is refreshed only on task lifecycle transitions, which are
    // per-task and low-frequency, then coalesced by the debounce below.
    let aggregateRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    const invalidatePendingAggregate = () => {
      if (aggregateRefreshTimer) clearTimeout(aggregateRefreshTimer);
      aggregateRefreshTimer = setTimeout(() => {
        aggregateRefreshTimer = null;
        refetchPendingChatAggregate(qc, getCurrentWsId());
      }, 750);
    };
    const invalidateSessionLists = () => {
      const id = getCurrentWsId();
      if (id) qc.invalidateQueries({ queryKey: chatKeys.sessions(id) });
    };

    const unsubChatMessage = ws.on("chat:message", (p) => {
      const payload = p as ChatMessageEventPayload;
      chatWsLogger.info("chat:message (global)", {
        chat_session_id: payload.chat_session_id,
        role: payload.role,
      });
      // Write the user turn before invalidating so the prompt does not depend
      // on the refetch surviving (MUL-5711) — same shape as chat:done.
      applyChatMessageToCache(qc, payload);
      // NOTE: intentionally does NOT touch the pending aggregate. chat:message
      // fires per streamed message with no status; the aggregate is maintained
      // by the task lifecycle handlers below (MUL-4159).
    });

    const unsubChatDone = ws.on("chat:done", (p) => {
      const payload = p as ChatDonePayload;
      chatWsLogger.info("chat:done (global)", {
        task_id: payload.task_id,
        chat_session_id: payload.chat_session_id,
        has_message: !!payload.message_id,
      });
      // Inline-insert the assistant message into the messages cache BEFORE
      // clearing pending-task. Both writes land in the same React render
      // tick, so ChatMessageList sees `pendingAlreadyPersisted === true`
      // and the live TimelineView unmounts only after AssistantMessage has
      // mounted — no flicker window. This applies TkDodo's "combine
      // setQueryData (active query) + invalidateQueries (others)" pattern
      // (https://tkdodo.eu/blog/using-web-sockets-with-react-query).
      //
      // Falls back to invalidate-only when the server omits the message
      // payload (older builds). Older clients hitting a newer server also
      // work: they ignore the extra fields and rely on the invalidate
      // below, which keeps the old behavior alive.
      applyChatDoneToCache(qc, payload);
      // NOTE: the pending aggregate is left to the task:completed / task:failed
      // handlers (which carry the task_id needed to remove the right entry).
      // chat:done no longer invalidates it, so a chatty session doesn't refetch
      // the aggregate on every turn (MUL-4159).
      // Assistant message just landed → has_unread may have flipped to true.
      invalidateSessionLists();
    });

    // Late quick-actions supplement from the daemon's background suggestion
    // pass — patches the finished turn's message in place; no invalidate
    // needed (the payload is authoritative and tiny).
    const unsubChatQuickActions = ws.on("chat:quick_actions", (p) => {
      const payload = p as ChatQuickActionsPayload;
      chatWsLogger.info("chat:quick_actions (global)", {
        task_id: payload.task_id,
        chat_session_id: payload.chat_session_id,
        count: payload.quick_actions?.length ?? 0,
      });
      void applyChatQuickActionsToCache(qc, payload);
    });

    // Deferred cancellation outcome (#5219): the server settles the
    // empty/non-empty judgment only after the daemon's transcript flush, so
    // this event arrives seconds after the cancel HTTP response — nothing
    // else re-fetches at that point.
    const unsubChatCancelFinalized = ws.on("chat:cancel_finalized", (p) => {
      const payload = p as ChatCancelFinalizedPayload;
      chatWsLogger.info("chat:cancel_finalized (global)", {
        task_id: payload.task_id,
        chat_session_id: payload.chat_session_id,
        outcome: payload.outcome,
      });
      applyChatCancelFinalizedToCache(qc, payload, authStore.getState().user?.id);
      if (payload.outcome === "stopped") {
        // A Stopped. assistant row just landed → session previews change.
        invalidateSessionLists();
      }
    });

    const unsubTaskProgress = ws.on("task:progress", (p) => {
      const wsId = getCurrentWsId();
      if (wsId) {
        applyTaskProgressToCache(qc, wsId, p as TaskProgressEventPayload);
      }
    });

    // Lifecycle events are invalidation hints for chat pending-task queues.
    // For workspace task presence / execution summary caches, non-terminal
    // transitions patch in place without triggering the 11-way refreshMap.task
    // storm (30d activity histograms, run counts, usage, table).
    const unsubTaskQueued = ws.on("task:queued", (p) => {
      const payload = p as TaskQueuedPayload;
      const wsId = getActiveWsIdForWS();
      if (wsId) {
        applyNonTerminalTaskLifecycleToCache(qc, wsId, "queued", payload);
      }
      if (!payload.chat_session_id) return;
      qc.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    });

    // task:dispatch fires when the daemon claims the queued task. The daemon
    // immediately follows with StartTask, so dispatched→running is sub-second.
    // We collapse that window by writing "running" directly — the pill jumps
    // from "Queued" straight to "Thinking", skipping a meaningless "Starting"
    // frame. Stage decision in TaskStatusPill maps "running" + empty
    // taskMessages → "Thinking · Ns".
    const unsubTaskDispatch = ws.on("task:dispatch", (p) => {
      const payload = p as TaskDispatchPayload;
      const wsId = getActiveWsIdForWS();
      if (wsId) {
        applyNonTerminalTaskLifecycleToCache(qc, wsId, "dispatched", payload);
      }
      if (!payload.chat_session_id) return;
      qc.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => promotePendingChatTask(old, payload.task_id, "running"),
      );
      invalidateChatMessageQueries(qc, payload.chat_session_id);
      qc.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    });

    // task:running fires when the daemon transitions a previously-parked task
    // (waiting_local_directory) back into the run phase. The dispatch→running
    // path is collapsed in the handler above, so this handler exists mainly to
    // clear a stale `waiting_local_directory` pill — without it, the pill
    // would stay parked even after the daemon resumed work.
    const unsubTaskRunning = ws.on("task:running", (p) => {
      const payload = p as TaskRunningPayload;
      const wsId = getActiveWsIdForWS();
      if (wsId) {
        applyNonTerminalTaskLifecycleToCache(qc, wsId, "running", payload);
      }
      if (!payload.chat_session_id) return;
      qc.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => promotePendingChatTask(old, payload.task_id, "running"),
      );
      invalidateChatMessageQueries(qc, payload.chat_session_id);
      qc.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    });

    // task:waiting_local_directory fires when the daemon dequeues a task but
    // can't acquire the local_directory path lock — another task on this
    // daemon is in the same directory. Write the status so TaskStatusPill
    // can render the "Waiting for local directory" stage instead of pinning
    // a stale "Starting / Thinking" frame.
    const unsubTaskWaitingLocalDir = ws.on(
      "task:waiting_local_directory",
      (p) => {
        const payload = p as TaskWaitingLocalDirectoryPayload;
        const wsId = getActiveWsIdForWS();
        if (wsId) {
          applyNonTerminalTaskLifecycleToCache(
            qc,
            wsId,
            "waiting_local_directory",
            payload,
          );
        }
        if (!payload.chat_session_id) return;
        qc.setQueryData<ChatPendingTask>(
          chatKeys.pendingTask(payload.chat_session_id),
          (old) =>
            promotePendingChatTask(
              old,
              payload.task_id,
              "waiting_local_directory",
              undefined,
              payload.wait_reason,
            ),
        );
        invalidateChatMessageQueries(qc, payload.chat_session_id);
        qc.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
        invalidatePendingAggregate();
      },
    );

    // task:cancelled reaches us when:
    //   1. handleStop already cleared the cache locally (this is a no-op confirm)
    //   2. another tab / admin / system cancels — this is the only path that
    //      drops the pending pill in those cases. Without it the pill spins
    //      forever in the second-tab scenario.
    // CancelTask also persists a best-effort assistant snapshot when the
    // stopped chat task had already streamed transcript rows, so refresh the
    // message page along with clearing pending.
    const unsubTaskCancelled = ws.on("task:cancelled", (p) => {
      const payload = p as TaskCancelledPayload;
      if (!payload.chat_session_id) return;
      chatWsLogger.info("task:cancelled (global, chat)", {
        task_id: payload.task_id,
        chat_session_id: payload.chat_session_id,
      });
      qc.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => removePendingChatTask(old, payload.task_id),
      );
      qc.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidateChatMessageQueries(qc, payload.chat_session_id);
      invalidatePendingAggregate();
      invalidateSessionLists();
    });

    const unsubTaskCompleted = ws.on("task:completed", (p) => {
      const payload = p as TaskCompletedPayload;
      if (!payload.chat_session_id) return; // issue tasks handled elsewhere
      chatWsLogger.info("task:completed (global, chat)", {
        task_id: payload.task_id,
        chat_session_id: payload.chat_session_id,
      });
      qc.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => removePendingChatTask(old, payload.task_id),
      );
      qc.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    });

    const unsubTaskFailed = ws.on("task:failed", (p) => {
      qc.invalidateQueries({ queryKey: failureDiagnosticKeys.all });
      const payload = p as TaskFailedPayload;
      if (!payload.chat_session_id) return;
      chatWsLogger.warn("task:failed (global, chat)", {
        task_id: payload.task_id,
        chat_session_id: payload.chat_session_id,
      });
      // FailTask writes a failure chat_message (mirroring CompleteTask's
      // success message), so this path mirrors the task:completed handler:
      // clear the pending signal AND invalidate the messages list so the
      // failure bubble shows up without requiring a page refresh. Pre-#1823
      // this branch only flipped pending — the comment "No new message"
      // was true then, but FailTask now persists a row.
      qc.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => removePendingChatTask(old, payload.task_id),
      );
      invalidateChatMessageQueries(qc, payload.chat_session_id);
      qc.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
      // FailTask persisted a failure chat_message, so the thread list's
      // last_message / unread_count / sort order changed too. Mirror the
      // chat:done (success) path and refresh the sessions list — otherwise the
      // left rail keeps a stale preview until the next full refetch.
      invalidateSessionLists();
    });

    const unsubChatSessionRead = ws.on("chat:session_read", (p) => {
      const payload = p as { chat_session_id?: string };
      chatWsLogger.info("chat:session_read (global)", payload);
      const id = getCurrentWsId();
      if (!id) return;
      if (!applyChatSessionReadToCache(qc, id, payload)) {
        invalidateSessionLists();
      }
    });

    const unsubChatSessionCreated = ws.on("chat:session_created", (p) => {
      const payload = p as ChatSessionCreatedPayload;
      chatWsLogger.info("chat:session_created (global)", payload);
      if (payload.workspace_id !== getCurrentWsId()) return;
      invalidateSessionLists();
    });

    // chat:session_updated fires after the creator renames, pins, or archives
    // a session in any tab/device. Patch the cached row inline so the dropdown
    // and badges reflect the change without a full sessions-list refetch — see
    // applyChatSessionUpdatedToCache for why archive must also zero unread.
    const unsubChatSessionUpdated = ws.on("chat:session_updated", (p) => {
      const payload = p as ChatSessionUpdatedPayload;
      chatWsLogger.info("chat:session_updated (global)", payload);
      const id = getCurrentWsId();
      if (!id) return;
      applyChatSessionUpdatedToCache(qc, id, payload);
    });

    // chat:session_deleted fires after a hard delete. The originating tab has
    // already optimistically dropped the row via useDeleteChatSession; this
    // handler keeps OTHER tabs/devices in sync and also clears the active
    // session pointer so a deleted session doesn't keep the chat window
    // pointed at vanished messages.
    const unsubChatSessionDeleted = ws.on("chat:session_deleted", (p) => {
      const payload = p as { chat_session_id: string };
      chatWsLogger.info("chat:session_deleted (global)", payload);
      const id = getCurrentWsId();
      if (id) {
        const drop = (old?: { id: string }[]) =>
          old?.filter((s) => s.id !== payload.chat_session_id);
        qc.setQueryData(chatKeys.sessions(id), drop);
      }
      qc.removeQueries({ queryKey: chatKeys.messages(payload.chat_session_id) });
      qc.removeQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();

      const chatState = useChatStore.getState?.();
      if (chatState && chatState.activeSessionId === payload.chat_session_id) {
        chatState.setActiveSession(null);
      }
    });

    const unsubPersonalKnowledgeChanged = ws.on("knowledge:changed", (payload) => {
      handlePersonalKnowledgeRealtimeEvent(qc, payload);
    });

    return () => {
      unsubPersonalKnowledgeChanged();
      unsubAny();
      unsubIterationUpdated();
      unsubTriageUpdated();
      unsubIssueUpdated();
      unsubIssueCreated();
      unsubIssueReminderUpdated();
      unsubIssueDeleted();
      unsubIssueAttachmentsChanged();
      unsubIssueLabelsChanged();
      unsubIssueMetadataChanged();
      unsubIssuePropertiesChanged();
      unsubPropertyChanged.forEach((unsub) => unsub());
      unsubInboxNew();
      unsubCommentCreated();
      unsubCommentUpdated();
      unsubCommentDeleted();
      unsubCommentResolved();
      unsubCommentUnresolved();
      unsubActivityCreated();
      unsubReactionAdded();
      unsubReactionRemoved();
      unsubIssueReactionAdded();
      unsubIssueReactionRemoved();
      unsubSubscriberAdded();
      unsubSubscriberRemoved();
      unsubAgentStatus();
      unsubMemberUpdated();
      unsubSkillCreated();
      unsubSkillUpdated();
      unsubSkillDeleted();
      unsubLabelCreated();
      unsubLabelUpdated();
      unsubLabelDeleted();
      unsubProjectCreated();
      unsubProjectUpdated();
      unsubProjectDeleted();
      unsubAutopilotUpdated();
      unsubAutopilotDeleted();
      unsubWsUpdated();
      unsubWsDeleted();
      unsubMemberRemoved();
      unsubMemberAdded();
      unsubInvitationCreated();
      unsubInvitationAccepted();
      unsubInvitationDeclined();
      unsubInvitationRevoked();
      unsubTaskCodeReview();
      unsubTaskBranchAdopted();
      unsubApprovalUpdated();
      unsubTaskStreamDelta();
      unsubTaskMessage();
      unsubTaskProgress();
      unsubChatMessage();
      unsubChatDone();
      unsubChatQuickActions();
      unsubChatCancelFinalized();
      unsubTaskQueued();
      unsubTaskDispatch();
      unsubTaskRunning();
      unsubTaskWaitingLocalDir();
      unsubTaskCancelled();
      unsubTaskCompleted();
      unsubTaskFailed();
      unsubChatSessionRead();
      unsubChatSessionCreated();
      unsubChatSessionDeleted();
      unsubChatSessionUpdated();
      if (taskMessageFlushTimer) clearTimeout(taskMessageFlushTimer);
      if (aggregateRefreshTimer) clearTimeout(aggregateRefreshTimer);
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, [ws, qc, authStore, onToast]);

  // Shared cancellation handle for pending staggered reconnect invalidations.
  // Any new reconnect, WSClient instance swap, or unmount cancels prior Tier 1/2
  // timers so rapid reconnects never stack duplicate refetch bursts.
  const reconnectCancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      reconnectCancelRef.current?.();
      reconnectCancelRef.current = null;
    };
  }, []);

  // Reconnect -> staggered 3-tier refetch to recover missed events
  useEffect(() => {
    if (!ws) return;

    const unsub = ws.onReconnect(async () => {
      logger.info("reconnected, scheduling staggered data refresh");
      try {
        reconnectCancelRef.current?.();
        reconnectCancelRef.current = scheduleWorkspaceReconnectInvalidation(qc);
      } catch (e) {
        logger.error("reconnect refetch failed", e);
      }
    });

    return () => {
      unsub();
      reconnectCancelRef.current?.();
      reconnectCancelRef.current = null;
    };
  }, [ws, qc]);

  // New WSClient instance (workspace switch) -> staggered workspace-scoped
  // invalidation to recover events missed while the previous instance was torn down.
  // Skips the initial assignment to avoid a redundant refetch on first mount.
  const wsInstanceRef = useRef<WSClient | null>(null);
  useEffect(() => {
    if (!ws) return;
    if (wsInstanceRef.current === null) {
      // First non-null instance — store and skip invalidation.
      wsInstanceRef.current = ws;
      return;
    }
    if (wsInstanceRef.current === ws) return;
    wsInstanceRef.current = ws;

    logger.info("new WSClient instance detected, scheduling staggered workspace refresh");
    reconnectCancelRef.current?.();
    reconnectCancelRef.current = scheduleWorkspaceReconnectInvalidation(qc);
  }, [ws, qc]);
}
