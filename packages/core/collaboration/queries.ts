import { useEffect, useMemo } from "react";
import { infiniteQueryOptions, queryOptions, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { ApiError, getApi } from "../api";
import { z } from "zod";
import { withQueryAccessBoundary } from "../query-access";
import { useAuthStore } from "../auth";
import type { AccountView } from "../paths/account";
import {
  CollaborationUnavailableError,
  collaborationAccessEpoch,
  collaborationIssueAccessDenied,
  collaborationKeys,
  collaborationScope,
  isCollaborationScopeCurrent,
  protectCollaborationRead,
  retainCollaborationScope,
  type CollaborationScope,
} from "./access";
import { collaborationPollingInterval } from "./polling";
import type { CollaborationStatusAction, CollaborationWorkbench } from "./schema";

const freshness = { staleTime: 0, retry: false, refetchOnMount: "always" as const, refetchOnWindowFocus: "always" as const, refetchOnReconnect: "always" as const, refetchInterval: collaborationPollingInterval, refetchIntervalInBackground: false };

export function useCollaborationScope(): CollaborationScope {
  const client = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id ?? "");
  const authenticated = useAuthStore((state) => state.status === "authenticated");
  const { apiScope, server } = collaborationScope(userId);
  const scope = useMemo(() => ({ apiScope, server, userId }), [apiScope, userId, server]);
  useEffect(() => {
    if (authenticated && userId) retainCollaborationScope(client, scope);
  }, [client, scope, authenticated, userId]);
  return scope;
}

function issueOptions(client: ReturnType<typeof useQueryClient>, scope: CollaborationScope, issueId: string, allowRecovery: boolean) {
  let recoveryAvailable = allowRecovery;
  return queryOptions({
    queryKey: collaborationKeys.issue(scope, issueId), ...freshness,
    queryFn: allowRecovery
      ? () => {
        const allowCurrentRead = recoveryAvailable;
        recoveryAvailable = false;
        return protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationIssue(issueId), allowCurrentRead);
      }
      : ({ signal }) => protectCollaborationRead(client, scope, issueId, () => getApi().getCollaborationIssue(issueId, { signal }), false),
  });
}

export function collaborationIssueOptions(client: ReturnType<typeof useQueryClient>, scope: CollaborationScope, issueId: string) {
  return issueOptions(client, scope, issueId, false);
}

/** Used only after an explicit realtime/auth signal starts permission recovery. */
export function collaborationIssueRecoveryOptions(client: ReturnType<typeof useQueryClient>, scope: CollaborationScope, issueId: string) {
  return issueOptions(client, scope, issueId, true);
}

export type CollaborationWorkbenchFilter = "active" | "snoozed" | "archived";

export function collaborationWorkbenchOptions(
  client: ReturnType<typeof useQueryClient>,
  scope: CollaborationScope,
  view: AccountView,
  filter: CollaborationWorkbenchFilter = "active",
) {
  const queryKey = filter === "active"
    ? collaborationKeys.workbench(scope, view)
    : ([...collaborationKeys.workbench(scope, view), filter] as const);
  return infiniteQueryOptions({
    queryKey, ...freshness,
    initialPageParam: undefined as string | undefined,
    queryFn: (context) => withQueryAccessBoundary(() => protectCollaborationRead(client, scope, null, () =>
      getApi().getCollaborationWorkbench(
        { view, filter: filter === "active" ? undefined : filter, cursor: context.pageParam, limit: 50 },
        { signal: context.signal },
      ),
    ))(context),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}

export type CollaborationWorkbenchTriageInput =
  | { issueId: string; action: "pin"; pinned: boolean }
  | { issueId: string; action: "snooze"; snoozedUntil: string; note?: string }
  | { issueId: string; action: "unsnooze" }
  | { issueId: string; action: "archive"; archived: boolean };

export function useCollaborationWorkbenchTriage(scope: CollaborationScope) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: [...collaborationKeys.scope(scope), "workbench-triage"],
    retry: false,
    networkMode: "always",
    onMutate: async (input: CollaborationWorkbenchTriageInput) => {
      // Only pin is locally predictable on the same screen; snooze/unsnooze/archive
      // move rows across server-owned filtered pages and remain server-awaited.
      if (input.action !== "pin") return undefined;
      if (!isCollaborationScopeCurrent(scope) || collaborationIssueAccessDenied(client, scope, input.issueId)) {
        return undefined;
      }
      const issueEpoch = collaborationAccessEpoch(client, scope, input.issueId);
      const scopeEpoch = collaborationAccessEpoch(client, scope, null);
      const workbenchPrefix = [...collaborationKeys.scope(scope), "workbench"] as const;
      await client.cancelQueries({ queryKey: workbenchPrefix }, { revert: false });
      if (
        !isCollaborationScopeCurrent(scope) ||
        collaborationIssueAccessDenied(client, scope, input.issueId) ||
        collaborationAccessEpoch(client, scope, input.issueId) !== issueEpoch ||
        collaborationAccessEpoch(client, scope, null) !== scopeEpoch
      ) {
        return undefined;
      }
      const targetId = input.issueId.toLowerCase();
      const nextPinnedAt = input.pinned ? new Date().toISOString() : null;
      const prevEntries: Array<[QueryKey, InfiniteData<CollaborationWorkbench>]> = [];
      for (const [queryKey, data] of client.getQueriesData<InfiniteData<CollaborationWorkbench>>({
        queryKey: workbenchPrefix,
      })) {
        if (!data || !Array.isArray(data.pages)) continue;
        let changed = false;
        const nextPages = data.pages.map((page) => {
          if (!page || !Array.isArray(page.items)) return page;
          let pageChanged = false;
          const nextItems = page.items.map((item) => {
            if (item.id.toLowerCase() !== targetId) return item;
            pageChanged = true;
            changed = true;
            return { ...item, pinned_at: nextPinnedAt };
          });
          return pageChanged ? { ...page, items: nextItems } : page;
        });
        if (!changed) continue;
        prevEntries.push([queryKey, data]);
        client.setQueryData<InfiniteData<CollaborationWorkbench>>(queryKey, {
          ...data,
          pages: nextPages,
        });
      }
      return { issueId: input.issueId, issueEpoch, scopeEpoch, prevEntries };
    },
    mutationFn: (input: CollaborationWorkbenchTriageInput) =>
      protectCollaborationRead(client, scope, input.issueId, () => {
        switch (input.action) {
          case "pin":
            return getApi().setCollaborationWorkbenchPin(input.issueId, input.pinned);
          case "snooze":
            return getApi().snoozeCollaborationWorkbenchIssue(input.issueId, {
              snoozed_until: input.snoozedUntil,
              note: input.note,
            });
          case "unsnooze":
            return getApi().unsnoozeCollaborationWorkbenchIssue(input.issueId);
          case "archive":
            return getApi().setCollaborationWorkbenchArchive(input.issueId, input.archived);
        }
      }),
    onError: (_error, _input, ctx) => {
      if (!ctx || ctx.prevEntries.length === 0) return;
      // Never resurrect revoked or wiped private data after access denial or scope change.
      if (
        !isCollaborationScopeCurrent(scope) ||
        collaborationIssueAccessDenied(client, scope, ctx.issueId) ||
        collaborationAccessEpoch(client, scope, ctx.issueId) !== ctx.issueEpoch ||
        collaborationAccessEpoch(client, scope, null) !== ctx.scopeEpoch
      ) {
        return;
      }
      for (const [queryKey, prevData] of ctx.prevEntries) {
        if (client.getQueryData(queryKey) === undefined) continue;
        client.setQueryData(queryKey, prevData);
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: collaborationKeys.workbench(scope, "current") });
      void client.invalidateQueries({ queryKey: collaborationKeys.workbench(scope, "participating") });
    },
  });
}

export function useCollaborationIssue(scope: CollaborationScope, issueId: string) {
  const client = useQueryClient();
  return useQuery({ ...collaborationIssueOptions(client, scope, issueId), enabled: scope.userId !== "" });
}

export function useCollaborationStatusOptions(scope: CollaborationScope, issueId: string, action: CollaborationStatusAction, enabled: boolean) {
  const client = useQueryClient();
  return useQuery({
    queryKey: [...collaborationKeys.issue(scope, issueId), "status-options", action],
    queryFn: async ({ signal }) => {
      const result = await protectCollaborationRead(client, scope, issueId, async () => {
        try { return await getApi().getCollaborationStatusOptions(issueId, action, { signal }); }
        catch (error) {
          if (!(error instanceof ApiError) || error.isStaleAuthResponse || ![403, 404].includes(error.status)) throw error;
          // Completion can invalidate these options before its form unmounts.
          // An unavailable action does not revoke independent issue access.
          const current = await getApi().getCollaborationIssue(issueId, { signal });
          if (!current) throw new CollaborationUnavailableError();
          return error;
        }
      });
      // Keep the action refused after the scope/access fence accepted the read.
      if (result instanceof ApiError) throw result;
      return result;
    },
    enabled, staleTime: 0, retry: false,
  });
}

/** The confirmed lookup text owns its result; editing it selects a different Query. */
export class CollaborationRecipientNotFoundError extends Error {
  constructor() { super("No matching collaboration recipient"); this.name = "CollaborationRecipientNotFoundError"; }
}

export function collaborationRecipientOptions(client: ReturnType<typeof useQueryClient>, scope: CollaborationScope, issueId: string, value: string) {
  const exact = value.trim();
  const kind = z.uuid().safeParse(exact).success ? "user_id" : exact.includes("@") ? "email" : "username";
  return queryOptions({
    queryKey: [...collaborationKeys.issue(scope, issueId), "recipient", kind, exact],
    enabled: exact !== "", staleTime: 0, retry: false,
    queryFn: ({ signal }) => protectCollaborationRead(client, scope, issueId, async () => {
      try { return await getApi().resolveCollaborationRecipient({ issueId, kind, value: exact }, { signal }); }
      catch (error) {
        if (error instanceof ApiError && error.status === 404 && z.object({ code: z.literal("recipient_not_found") }).safeParse(error.body).success) throw new CollaborationRecipientNotFoundError();
        throw error;
      }
    }),
  });
}
