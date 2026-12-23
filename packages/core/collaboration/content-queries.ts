import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient, replaceEqualDeep, type InfiniteData, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError, getApi } from "../api";
import {
  collaborationAccessEpoch,
  collaborationIssueAccessDenied,
  collaborationKeys,
  CollaborationUnavailableError,
  isCollaborationScopeCurrent,
  protectCollaborationRead,
  type CollaborationScope,
} from "./access";
import type { InboxPinReceipt, InboxSnoozeReceipt } from "../types";
import { inboxKeys } from "../inbox/queries";
import type { CollaborationNotifications } from "./content-schema";
import type { CollaborationNotificationView } from "./notification-view";
import { parseCollaborationNotificationWindow, compareNotificationPosition, notificationWindowCoordinate, type CollaborationNotificationWindow } from "./notification-window";
import { withQueryAccessBoundary } from "../query-access";
import { collaborationPollingInterval } from "./polling";

const freshness = { staleTime: 0, retry: false, refetchOnMount: "always" as const, refetchOnWindowFocus: "always" as const, refetchOnReconnect: "always" as const, refetchInterval: collaborationPollingInterval, refetchIntervalInBackground: false };
export function collaborationActivityOptions(client: QueryClient, scope: CollaborationScope, issueId: string) {
  return infiniteQueryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "activity"], ...freshness,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationActivity(issueId, { cursor: pageParam }, { signal })),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}
export function collaborationCommentsOptions(client: QueryClient, scope: CollaborationScope, issueId: string, budget: { limit?: number; maxBytes?: number } = {}) {
  const limit = budget.limit ?? 50;
  const maxBytes = budget.maxBytes ?? 65536;
  return infiniteQueryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "comments", { limit, maxBytes }], ...freshness,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationComments(issueId, { cursor: pageParam, limit, maxBytes }, { signal })),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}
export function collaborationCommentOptions(client: QueryClient, scope: CollaborationScope, issueId: string, commentId: string) {
  return queryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "comment", commentId], ...freshness,
    queryFn: ({ signal }) => protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationComment(issueId, commentId, { signal })),
  });
}
export function collaborationCommentHistoryOptions(client: QueryClient, scope: CollaborationScope, issueId: string, commentId: string) {
  return queryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "comment", commentId, "history"], ...freshness,
    queryFn: ({ signal }) => protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationCommentHistory(issueId, commentId, { signal })),
  });
}
export function collaborationIssueReactionsOptions(client: QueryClient, scope: CollaborationScope, issueId: string) {
  return queryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "reactions"], ...freshness,
    queryFn: ({ signal }) => protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationIssueReactions(issueId, { signal })),
  });
}
export function collaborationMentionTargetsOptions(client: QueryClient, scope: CollaborationScope, issueId: string) {
  return queryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "mention-targets"], ...freshness,
    queryFn: ({ signal }) => protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationMentionTargets(issueId, { signal })),
  });
}
export function collaborationNotificationsOptions(client: QueryClient, scope: CollaborationScope, view: CollaborationNotificationView = "all", position?: string | null) {
  type PageParam = string | { direction: "newer" | "older"; cursor: string } | undefined;
  const queryKey = position ? [...collaborationKeys.notifications(scope), { view, position }] : [...collaborationKeys.notifications(scope), { view }];
  return infiniteQueryOptions({
    queryKey, ...freshness,
    initialPageParam: undefined as PageParam,
    structuralSharing: position ? shareNotificationWindowPages : undefined,
    queryFn: (context) => withQueryAccessBoundary(async () => protectCollaborationRead(client, scope, null, async () => {
      const { pageParam, direction, signal } = context;
      // Refetching a prepended chain first re-reads the stable center, then uses
      // fresh newer cursors to retain its loaded top before rebuilding downward.
      const rebuilding = position && typeof pageParam === "object" && pageParam.direction === "newer" && direction === "forward";
      const request = !position ? { cursor: typeof pageParam === "string" ? pageParam : undefined }
        : pageParam === undefined || rebuilding
          ? { position }
          : typeof pageParam === "object" && pageParam.direction === "newer" ? { newerCursor: pageParam.cursor }
          : { cursor: typeof pageParam === "object" ? pageParam.cursor : pageParam };
      const page = await getApi().getCollaborationNotifications({ ...request, view }, { signal });
      if (!position || page === null) return page;
      let window = parseCollaborationNotificationWindow(page, view, request);
      if (window?.position_cursor !== position || notificationWindowCoordinate(position)?.viewer_id !== scope.userId) return null;
      if (rebuilding) {
        const prior = client.getQueryData<InfiniteData<CollaborationNotificationWindow>>(queryKey)?.pages[0]?.items[0];
        while (prior && window.newer_cursor && (!window.items[0] || compareNotificationPosition(window.items[0], prior) < 0)) {
          const nextRequest = { newerCursor: window.newer_cursor };
          const raw = await getApi().getCollaborationNotifications({ ...nextRequest, view }, { signal });
          window = parseCollaborationNotificationWindow(raw, view, nextRequest);
          if (window?.position_cursor !== position) return null;
        }
      }
      return window;
    }))(context),
    getNextPageParam: (page, _pages, _lastParam, params): PageParam => {
      if (!page.next_cursor) return undefined;
      if (!position && params.some((param) => typeof param === "string" && param === page.next_cursor)) throw new CollaborationUnavailableError();
      return position ? { direction: "older", cursor: page.next_cursor } : page.next_cursor;
    },
    getPreviousPageParam: position ? (page): PageParam => {
      if (!page.newer_cursor) return undefined;
      return { direction: "newer", cursor: page.newer_cursor };
    } : undefined,
  });
}

function shareNotificationWindowPages(previous: unknown, next: unknown): unknown {
  if (next === undefined) return undefined;
  const data = next as InfiniteData<CollaborationNotificationWindow>;
  const center = data.pages[0]?.position_cursor;
  const view = data.pages[0]?.view;
  const seen = new Set<string>();
  let last: CollaborationNotificationWindow["items"][number] | undefined;
  for (const page of data.pages) {
    if (page.position_cursor !== center || page.view !== view || page.window_version !== 1) throw new CollaborationUnavailableError();
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      if (last && compareNotificationPosition(last, item) <= 0) throw new CollaborationUnavailableError();
      seen.add(item.id); last = item;
    }
  }
  return replaceEqualDeep(previous, data);
}

/** Initial anchor reads are short lived; permanent lists are keyed by returned position. */
export function collaborationNotificationAnchorOptions(client: QueryClient, scope: CollaborationScope, view: CollaborationNotificationView, anchor: string) {
  return queryOptions({
    queryKey: [...collaborationKeys.notifications(scope), { view, anchor }], staleTime: 0, gcTime: 0, retry: false,
    queryFn: withQueryAccessBoundary(({ signal }) => protectCollaborationRead(client, scope, null, async () => {
      const page = await getApi().getCollaborationNotifications({ view, anchor }, { signal });
      const window = page === null ? null : parseCollaborationNotificationWindow(page, view, { anchor });
      return window && notificationWindowCoordinate(window.position_cursor)?.viewer_id === scope.userId ? window : null;
    })),
  });
}



export function useUpdateCollaborationNotification(scope: CollaborationScope) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: [...collaborationKeys.notifications(scope), "update"], retry: false, networkMode: "always",
    onMutate: async ({ id, action }: { id: string; action: "read" | "archive" | "unarchive" }) => {
      // Only read is optimistically patched in place; archive/unarchive move rows
      // across views and remain strictly server-awaited.
      if (action !== "read") return undefined;
      if (!isCollaborationScopeCurrent(scope)) return undefined;
      const scopeEpoch = collaborationAccessEpoch(client, scope, null);
      const notificationsPrefix = collaborationKeys.notifications(scope);
      await client.cancelQueries({ queryKey: notificationsPrefix }, { revert: false });
      if (!isCollaborationScopeCurrent(scope) || collaborationAccessEpoch(client, scope, null) !== scopeEpoch) {
        return undefined;
      }

      const targetId = id.toLowerCase();
      const queries = client.getQueriesData<InfiniteData<CollaborationNotifications>>({
        queryKey: notificationsPrefix,
      });

      let matchedIssueId: string | null = null;
      let matchedIssueEpoch: number | null = null;
      for (const [, data] of queries) {
        if (!data || !Array.isArray(data.pages)) continue;
        for (const page of data.pages) {
          if (!page || !Array.isArray(page.items)) continue;
          const found =
            page.items.find((item) => item.id.toLowerCase() === targetId) ??
            page.pinned_items?.find((item) => item.id.toLowerCase() === targetId);
          if (found?.issue_id) {
            if (collaborationIssueAccessDenied(client, scope, found.issue_id)) {
              return undefined;
            }
            matchedIssueId = found.issue_id;
            matchedIssueEpoch = collaborationAccessEpoch(client, scope, found.issue_id);
            break;
          }
        }
        if (matchedIssueId !== null) break;
      }

      const optimisticReadAt = new Date().toISOString();
      const prevEntries: Array<[QueryKey, InfiniteData<CollaborationNotifications>]> = [];
      for (const [queryKey, data] of queries) {
        if (!data || !Array.isArray(data.pages)) continue;
        let transitionedFromUnread = false;
        for (const page of data.pages) {
          if (!page || !Array.isArray(page.items)) continue;
          if (
            page.items.some((item) => item.id.toLowerCase() === targetId && item.read_at === null) ||
            page.pinned_items?.some((item) => item.id.toLowerCase() === targetId && item.read_at === null)
          ) {
            transitionedFromUnread = true;
            break;
          }
        }
        if (!transitionedFromUnread) continue;

        const nextPages = data.pages.map((page) => {
          if (!page || !Array.isArray(page.items)) return page;
          const nextItems = page.items.map((item) =>
            item.id.toLowerCase() === targetId && item.read_at === null
              ? { ...item, read_at: optimisticReadAt }
              : item,
          );
          const nextPinned = page.pinned_items?.map((item) =>
            item.id.toLowerCase() === targetId && item.read_at === null
              ? { ...item, read_at: optimisticReadAt }
              : item,
          );
          return {
            ...page,
            items: nextItems,
            ...(nextPinned !== undefined ? { pinned_items: nextPinned } : {}),
            unread_count: Math.max(0, page.unread_count - 1),
          };
        });
        prevEntries.push([queryKey, data]);
        client.setQueryData<InfiniteData<CollaborationNotifications>>(queryKey, {
          ...data,
          pages: nextPages,
        });
      }

      return { scopeEpoch, issueId: matchedIssueId, issueEpoch: matchedIssueEpoch, prevEntries };
    },
    mutationFn: ({ id, action }: { id: string; action: "read" | "archive" | "unarchive" }) => protectCollaborationRead(client, scope, null, () => getApi().updateCollaborationNotification(id, action)),
    onError: (_error, _vars, ctx) => {
      if (!ctx || ctx.prevEntries.length === 0) return;
      // Never resurrect revoked or wiped notifications after access denial or scope change.
      if (
        !isCollaborationScopeCurrent(scope) ||
        collaborationAccessEpoch(client, scope, null) !== ctx.scopeEpoch ||
        (ctx.issueId !== null && (
          collaborationIssueAccessDenied(client, scope, ctx.issueId) ||
          collaborationAccessEpoch(client, scope, ctx.issueId) !== ctx.issueEpoch
        ))
      ) {
        return;
      }
      for (const [queryKey, prevData] of ctx.prevEntries) {
        if (client.getQueryData(queryKey) === undefined) continue;
        client.setQueryData(queryKey, prevData);
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) });
      void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] });
      void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] });
    },
  });
}

export function useUpdateCollaborationIssueNotifications(scope: CollaborationScope) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: [...collaborationKeys.notifications(scope), "update-issue"], retry: false, networkMode: "always",
    mutationFn: ({ issueId, action }: { issueId: string; action: "read" | "archive" | "unarchive" }) =>
      protectCollaborationRead(client, scope, null, () => getApi().updateCollaborationIssueNotifications(issueId, action)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) });
      void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] });
      void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] });
    },
  });
}

export function useMarkAllCollaborationNotificationsRead(scope: CollaborationScope) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: [...collaborationKeys.notifications(scope), "read-all"], retry: false, networkMode: "always",
    mutationFn: () => protectCollaborationRead(client, scope, null, () => getApi().markAllCollaborationNotificationsRead()),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) });
      void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] });
      void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] });
    },
  });
}

export function useArchiveReadCollaborationNotifications(scope: CollaborationScope) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: [...collaborationKeys.notifications(scope), "archive-read"], retry: false, networkMode: "always",
    mutationFn: () => protectCollaborationRead(client, scope, null, () => getApi().archiveReadCollaborationNotifications()),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) });
      void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] });
      void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] });
    },
  });
}

export type CollaborationNotificationPreferenceInput =
  | { issueId: string; action: "pin"; pinned: boolean; expectedRevision: number }
  | { issueId: string; action: "snooze"; snoozedUntil: string; expectedRevision: number; note?: string }
  | { issueId: string; action: "unsnooze"; expectedRevision: number }
  | { issueId: string; action: "undo"; undoToken: string };

/** Pin answers with its own receipt; every snooze transition shares one. */
export type CollaborationNotificationPreferenceReceipt<A extends CollaborationNotificationPreferenceInput["action"] = CollaborationNotificationPreferenceInput["action"]> =
  A extends "pin" ? InboxPinReceipt : InboxSnoozeReceipt;

function writeCollaborationNotificationPreference(input: CollaborationNotificationPreferenceInput): Promise<InboxPinReceipt | InboxSnoozeReceipt> {
  switch (input.action) {
    case "pin":
      return getApi().setCollaborationIssueInboxPin(input.issueId, { pinned: input.pinned, expected_revision: input.expectedRevision });
    case "snooze":
      return getApi().snoozeCollaborationIssue(input.issueId, {
        snoozed_until: input.snoozedUntil, expected_revision: input.expectedRevision,
        ...(input.note !== undefined ? { note: input.note } : {}),
      });
    case "unsnooze":
      return getApi().unsnoozeCollaborationIssue(input.issueId, { expected_revision: input.expectedRevision });
    case "undo":
      return getApi().undoCollaborationIssueSnooze(input.issueId, { undo_token: input.undoToken });
  }
}

/**
 * Writes the task-level pin/snooze state the workspace inbox also shows, from
 * the cross-workspace collaboration list. Confirmed writes refetch both lists;
 * nothing is applied optimistically because the receipt carries new revisions.
 */
export function useCollaborationNotificationPreference(scope: CollaborationScope) {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationKey: [...collaborationKeys.notifications(scope), "preference"],
    retry: false,
    networkMode: "always",
    gcTime: 0,
    mutationFn: (input: CollaborationNotificationPreferenceInput) =>
      protectCollaborationRead<InboxPinReceipt | InboxSnoozeReceipt>(client, scope, input.issueId, () => writeCollaborationNotificationPreference(input)),
    onSuccess: (receipt) => Promise.all([
      client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) }),
      client.invalidateQueries({ queryKey: inboxKeys.all(receipt.workspace_id) }),
      client.invalidateQueries({ queryKey: inboxKeys.unreadSummary() }),
      client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] }),
      client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] }),
    ]),
    // A stale revision means another tab or device changed the task first. The
    // error carries no workspace, so refresh every workspace inbox projection.
    onError: (error) => {
      if (!(error instanceof ApiError) || error.status !== 409) return;
      void client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) });
      void client.invalidateQueries({ queryKey: ["inbox"] });
      void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] });
      void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] });
    },
  });
  return {
    isPending: mutation.isPending,
    pendingIssueId: mutation.isPending ? mutation.variables?.issueId ?? null : null,
    // writeCollaborationNotificationPreference maps each action to its receipt.
    mutateAsync: <I extends CollaborationNotificationPreferenceInput>(input: I) =>
      mutation.mutateAsync(input) as Promise<CollaborationNotificationPreferenceReceipt<I["action"]>>,
  };
}
