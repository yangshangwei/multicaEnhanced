import { useSessionMutation, assertMutationSession } from "../hooks/use-session-mutation";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { ApiError } from "../api/client";
import { inboxKeys, isInboxItemSnoozed } from "./queries";
import { useOptionalWorkspaceId, useWorkspaceId } from "../hooks";
import type { InboxItem, InboxSnoozeReceipt } from "../types";

export type InboxItemActionInput = string | { id: string; workspaceId?: string };

function resolveInboxItemAction(
  input: InboxItemActionInput,
  fallbackWorkspaceId?: string,
): { id: string; workspaceId: string } {
  const id = typeof input === "string" ? input : input.id;
  const workspaceId = (typeof input === "string" ? undefined : input.workspaceId) ?? fallbackWorkspaceId ?? "";
  if (!workspaceId) {
    throw new Error("inbox mutation: workspaceId is required outside a workspace route");
  }
  return { id, workspaceId };
}

export interface SetInboxPinInput {
  id: string;
  issueId: string | null;
  pinned: boolean;
  expectedRevision: number;
}

/** Pin placement changes only after the server confirms this personal group. */
export function useSetInboxPin(wsId: string) {
  const qc = useQueryClient();
  return useSessionMutation({
    mutationFn: (input: SetInboxPinInput) => api.setInboxPin(input.id, {
      pinned: input.pinned,
      expected_revision: input.expectedRevision,
    }, { workspaceId: wsId, issueId: input.issueId }),
    retry: false,
    // Completion callbacks can run after navigation updates this hook's options.
    onMutate: () => ({ workspaceId: wsId }),
    onSuccess: async (receipt, _input, context, session) => {
      const workspaceId = context.workspaceId;
      await qc.cancelQueries({ queryKey: inboxKeys.all(workspaceId) });
      assertMutationSession(session);
      const keys = [
        inboxKeys.list(workspaceId),
        inboxKeys.archived(workspaceId),
        inboxKeys.snoozed(workspaceId),
      ];
      const matches = (item: InboxItem) =>
        item.workspace_id === workspaceId &&
        (receipt.group_kind === "issue"
          ? item.issue_id === receipt.group_id
          : !item.issue_id && item.id === receipt.group_id);
      // Another device may already have committed a later pin/unpin. A delayed
      // receipt must not restore an older state in any cached view of its group.
      if (keys.some((key) =>
        qc.getQueryData<InboxItem[]>(key)?.some((item) =>
          matches(item) && (item.pin_revision ?? 0) > receipt.pin_revision,
        ),
      )) return;
      for (const key of keys) {
        qc.setQueriesData<InboxItem[]>({ queryKey: key, exact: true }, (old) =>
          old?.map((item) => matches(item)
            ? { ...item, pinned_at: receipt.pinned_at, pin_revision: receipt.pin_revision }
            : item),
        );
      }
    },
    onSettled: (_data, _error, _input, context) => {
      qc.invalidateQueries({ queryKey: inboxKeys.all(context?.workspaceId ?? wsId) });
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}

export function useMarkInboxRead() {
  const qc = useQueryClient();
  const contextWsId = useOptionalWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useMarkInboxRead", contextWsId ?? "account"],
    mutationFn: (input: InboxItemActionInput) => {
      const { id, workspaceId } = resolveInboxItemAction(input, contextWsId);
      return api.markInboxRead(id, { workspaceId });
    },
    onMutate: async (input, session) => {
      const { id, workspaceId } = resolveInboxItemAction(input, contextWsId);
      await qc.cancelQueries({ queryKey: inboxKeys.all(workspaceId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<InboxItem[]>(inboxKeys.list(workspaceId));
      const prevArchived = qc.getQueryData<InboxItem[]>(inboxKeys.archived(workspaceId));
      const prevSnoozed = qc.getQueryData<InboxItem[]>(inboxKeys.snoozed(workspaceId));
      const markRead = (old: InboxItem[] | undefined) =>
        old?.map((item) => (item.id === id ? { ...item, read: true } : item));
      qc.setQueryData<InboxItem[]>(inboxKeys.list(workspaceId), markRead);
      // Opening a notification from the archived sub-view marks it read too —
      // patch that cache as well, or its unread dot would sit there until the
      // next refetch.
      qc.setQueryData<InboxItem[]>(inboxKeys.archived(workspaceId), markRead);
      qc.setQueryData<InboxItem[]>(inboxKeys.snoozed(workspaceId), markRead);
      return { prev, prevArchived, prevSnoozed, workspaceId };
    },
    onError: (_err, _input, ctx) => {
      const workspaceId = ctx?.workspaceId ?? contextWsId;
      if (!workspaceId) return;
      if (ctx?.prev) qc.setQueryData(inboxKeys.list(workspaceId), ctx.prev);
      if (ctx?.prevArchived) qc.setQueryData(inboxKeys.archived(workspaceId), ctx.prevArchived);
      if (ctx?.prevSnoozed) qc.setQueryData(inboxKeys.snoozed(workspaceId), ctx.prevSnoozed);
    },
    onSettled: (_data, _error, _input, context) => {
      const workspaceId = context?.workspaceId ?? contextWsId;
      if (workspaceId) {
        qc.invalidateQueries({ queryKey: inboxKeys.all(workspaceId) });
      }
      qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });
      qc.invalidateQueries({ queryKey: ["inbox-entry"] });
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}

export function useRetrySourceContextQuickCreate() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useRetrySourceContextQuickCreate", wsId],
    mutationFn: (taskId: string) => api.retrySourceContextQuickCreate(taskId, { workspaceId: wsId }),
    onMutate: () => ({ workspaceId: wsId }),
    onSettled: (_data, _error, _input, context) => {
      qc.invalidateQueries({ queryKey: inboxKeys.all(context?.workspaceId ?? wsId) });
      qc.invalidateQueries({ queryKey: ["inbox-entry"] });
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}

/**
 * Flip a notification back to unread — the inverse of {@link useMarkInboxRead}.
 *
 * Same optimistic shape as marking read (predictable outcome, no navigation,
 * trivial rollback), and patches every list cache: an item can be actioned
 * from any view, and stale caches would disagree after a view switch.
 *
 * The unread badge is derived from the main list's cache (`useInboxUnreadCount`
 * dedupes it client-side), so the optimistic patch raises the badge without
 * waiting for the round-trip; `onSettled` re-pulls the cross-workspace summary,
 * which is server-computed and cannot be patched here.
 */
export function useMarkInboxUnread() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useMarkInboxUnread", wsId],
    mutationFn: (id: string) => api.markInboxUnread(id, { workspaceId: wsId }),
    onMutate: async (id, session) => {
      await qc.cancelQueries({ queryKey: inboxKeys.all(wsId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<InboxItem[]>(inboxKeys.list(wsId));
      const prevArchived = qc.getQueryData<InboxItem[]>(inboxKeys.archived(wsId));
      const prevSnoozed = qc.getQueryData<InboxItem[]>(inboxKeys.snoozed(wsId));
      const markUnread = (old: InboxItem[] | undefined) =>
        old?.map((item) => (item.id === id ? { ...item, read: false } : item));
      qc.setQueryData<InboxItem[]>(inboxKeys.list(wsId), markUnread);
      qc.setQueryData<InboxItem[]>(inboxKeys.archived(wsId), markUnread);
      qc.setQueryData<InboxItem[]>(inboxKeys.snoozed(wsId), markUnread);
      return { prev, prevArchived, prevSnoozed, workspaceId: wsId };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.prev) qc.setQueryData(inboxKeys.list(ctx?.workspaceId ?? wsId), ctx.prev);
      if (ctx?.prevArchived) qc.setQueryData(inboxKeys.archived(ctx?.workspaceId ?? wsId), ctx.prevArchived);
      if (ctx?.prevSnoozed) qc.setQueryData(inboxKeys.snoozed(ctx?.workspaceId ?? wsId), ctx.prevSnoozed);
    },
    onSettled: (_data, _error, _input, context) => {
      qc.invalidateQueries({ queryKey: inboxKeys.all(context?.workspaceId ?? wsId) });
      // The switcher dot must light again when the workspace goes back to
      // having unread items — that count lives on the server.
      qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });
      qc.invalidateQueries({ queryKey: ["inbox-entry"] });
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}

export function useArchiveInbox() {
  const qc = useQueryClient();
  const contextWsId = useOptionalWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useArchiveInbox", contextWsId ?? "account"],
    mutationFn: (input: InboxItemActionInput) => {
      const { id, workspaceId } = resolveInboxItemAction(input, contextWsId);
      return api.archiveInbox(id, { workspaceId });
    },
    onMutate: async (input, session) => {
      const { id, workspaceId } = resolveInboxItemAction(input, contextWsId);
      await qc.cancelQueries({ queryKey: inboxKeys.list(workspaceId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<InboxItem[]>(inboxKeys.list(workspaceId));
      // Archive all items for the same issue (same behavior as store)
      const target = prev?.find((i) => i.id === id);
      const issueId = target?.issue_id;
      qc.setQueryData<InboxItem[]>(inboxKeys.list(workspaceId), (old) =>
        old?.map((item) =>
          item.id === id || (issueId && item.issue_id === issueId)
            ? { ...item, archived: true }
            : item,
        ),
      );
      return { prev, workspaceId };
    },
    onError: (_err, _input, ctx) => {
      const workspaceId = ctx?.workspaceId ?? contextWsId;
      if (workspaceId && ctx?.prev) qc.setQueryData(inboxKeys.list(workspaceId), ctx.prev);
    },
    onSettled: (_data, _error, _input, ctx) => {
      const workspaceId = ctx?.workspaceId ?? contextWsId;
      // Both lists: the item just moved from the main inbox into the archive.
      if (workspaceId) {
        qc.invalidateQueries({ queryKey: inboxKeys.all(workspaceId) });
      }
      qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });
      qc.invalidateQueries({ queryKey: ["inbox-entry"] });
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}

/**
 * Restore an archived notification to the main inbox.
 *
 * Optimistic on the ARCHIVED cache only: flipping `archived` there makes the
 * row leave the archived list at once (the dedup helper filters on it), the
 * user stays put, and rollback is a single snapshot restore. The main list is
 * left to `onSettled` — its contents after a restore are the server's call
 * (which sibling rows come back, their read state, their order), so it is
 * invalidated rather than reconstructed client-side.
 */
export function useUnarchiveInbox() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useUnarchiveInbox", wsId],
    mutationFn: (id: string) => api.unarchiveInbox(id, { workspaceId: wsId }),
    onMutate: async (id, session) => {
      await qc.cancelQueries({ queryKey: inboxKeys.archived(wsId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<InboxItem[]>(inboxKeys.archived(wsId));
      // Restore every sibling for the same issue — the server unarchives the
      // whole issue group, so the optimistic patch must too or the rest of the
      // group would linger in the archived list until the refetch lands.
      const target = prev?.find((i) => i.id === id);
      const issueId = target?.issue_id;
      qc.setQueryData<InboxItem[]>(inboxKeys.archived(wsId), (old) =>
        old?.map((item) =>
          item.id === id || (issueId && item.issue_id === issueId)
            ? { ...item, archived: false }
            : item,
        ),
      );
      return { prev, workspaceId: wsId };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.prev) qc.setQueryData(inboxKeys.archived(ctx?.workspaceId ?? wsId), ctx.prev);
    },
    onSettled: () => {
      // Both lists: the item moves from one to the other, and the unread badge
      // rises again when it was archived unread.
      qc.invalidateQueries({ queryKey: inboxKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });
      qc.invalidateQueries({ queryKey: ["inbox-entry"] });
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}

export function useMarkAllInboxRead() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useMarkAllInboxRead", wsId],
    mutationFn: () => api.markAllInboxRead({ workspaceId: wsId }),
    onMutate: async (_variables, session) => {
      await qc.cancelQueries({ queryKey: inboxKeys.list(wsId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<InboxItem[]>(inboxKeys.list(wsId));
      qc.setQueryData<InboxItem[]>(inboxKeys.list(wsId), (old) =>
        old?.map((item) =>
          !item.archived && !isInboxItemSnoozed(item) ? { ...item, read: true } : item,
        ),
      );
      return { prev, workspaceId: wsId };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(inboxKeys.list(ctx?.workspaceId ?? wsId), ctx.prev);
    },
    onSettled: (_data, _error, _input, context) => {
      qc.invalidateQueries({ queryKey: inboxKeys.all(context?.workspaceId ?? wsId) });
      qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });
      qc.invalidateQueries({ queryKey: ["inbox-entry"] });
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}

export function useInboxBatchArchive(wsId: string) {
  const qc = useQueryClient();
  return useSessionMutation({
    mutationKey: ["useInboxBatchArchive", wsId],
    mutationFn: (action: "archive-all" | "archive-all-read" | "archive-completed" | { undoToken: string; workspaceId: string }) =>
      typeof action === "string"
        ? api.archiveInboxBatch(action, wsId)
        : api.undoInboxBatchArchive(action.undoToken, action.workspaceId),
    onSettled: (_data, _err, action) => Promise.all([
      qc.invalidateQueries({ queryKey: inboxKeys.all(typeof action === "string" ? wsId : action.workspaceId) }),
      qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() }),
      qc.invalidateQueries({ queryKey: ["inbox-entry"] }),
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] }),
    ]),
  });
}

function useInboxSnoozeMutation<Variables extends { workspaceId?: string }>(
  wsId: string,
  mutationFn: (variables: Variables, targetWorkspaceId: string) => Promise<InboxSnoozeReceipt>,
) {
  const qc = useQueryClient();
  const refresh = async (targetWorkspaceId: string) => {
    await Promise.all([
      ...(targetWorkspaceId ? [qc.invalidateQueries({ queryKey: inboxKeys.all(targetWorkspaceId) })] : []),
      qc.invalidateQueries({ queryKey: inboxKeys.unreadSummary() }),
      qc.invalidateQueries({ queryKey: ["inbox-entry"] }),
      qc.invalidateQueries({ queryKey: ["inbox-actionable"] }),
    ]);
  };
  return useSessionMutation({
    mutationKey: ["useInboxSnoozeMutation", wsId || "account"],
    mutationFn: (variables: Variables) => {
      const targetWorkspaceId = variables.workspaceId ?? wsId;
      if (!targetWorkspaceId) {
        throw new Error("inbox snooze mutation: workspaceId is required");
      }
      return mutationFn(variables, targetWorkspaceId);
    },
    retry: false,
    onSuccess: (_data, variables) => refresh(variables.workspaceId ?? wsId),
    onError: async (error, variables) => {
      // Never restore a stale snapshot over another device's committed state.
      if (error instanceof ApiError && error.status === 409) await refresh(variables.workspaceId ?? wsId);
    },
  });
}

export function useSnoozeInboxItem(wsId = "") {
  return useInboxSnoozeMutation(
    wsId,
    (
      input: { id: string; snoozedUntil: string; expectedRevision: number; note?: string; workspaceId?: string },
      targetWorkspaceId: string,
    ) =>
      api.snoozeInboxItem(
        input.id,
        {
          snoozed_until: input.snoozedUntil,
          expected_revision: input.expectedRevision,
          ...(input.note !== undefined ? { note: input.note } : {}),
        },
        { workspaceId: targetWorkspaceId },
      ),
  );
}

export function useUnsnoozeInboxItem(wsId = "") {
  return useInboxSnoozeMutation(
    wsId,
    (input: { id: string; expectedRevision: number; workspaceId?: string }, targetWorkspaceId: string) =>
      api.unsnoozeInboxItem(input.id, { expected_revision: input.expectedRevision }, { workspaceId: targetWorkspaceId }),
  );
}

export function useUndoInboxSnooze(wsId = "") {
  return useInboxSnoozeMutation(
    wsId,
    (input: { id: string; undoToken: string; workspaceId?: string }, targetWorkspaceId: string) =>
      api.undoInboxSnooze(input.id, { undo_token: input.undoToken }, { workspaceId: targetWorkspaceId }),
  );
}
