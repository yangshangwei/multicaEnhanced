import { useEffect, useMemo } from "react";
import { infiniteQueryOptions, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, getApi } from "../api";
import { z } from "zod";
import { withQueryAccessBoundary } from "../query-access";
import { useAuthStore } from "../auth";
import type { AccountView } from "../paths/account";
import { CollaborationUnavailableError, collaborationKeys, collaborationScope, protectCollaborationRead, retainCollaborationScope, type CollaborationScope } from "./access";
import { collaborationPollingInterval } from "./polling";
import type { CollaborationStatusAction } from "./schema";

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
