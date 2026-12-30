import { useEffect } from "react";
import { isCancelledError, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { collaborationAccessEpoch, collaborationIssueAccessDenied, collaborationKeys, clearCollaborationAccess, clearCollaborationProjection, isCollaborationScopeCurrent, type CollaborationScope } from "../collaboration/access";
import { collaborationIssueRecoveryOptions } from "../collaboration/queries";
import { invalidateCollaborationSourceViews, isCollaborationInvalidation } from "../collaboration/invalidation";
import { nonnegativeVersion } from "../collaboration/version";
import { invalidatePersonalWorkQueries } from "../collaboration/personal-work";
import { CollaborationChangeSchema as changeSchema, CollaborationIssueHintSchema as issueHintSchema,
  CollaborationAccessHintSchema as accessSchema, CollaborationSourceAccessHintSchema } from "../collaboration/realtime-schema";
import type { WSEventType } from "../types/events";
import {
  setCollaborationSubscriptionDegraded,
  subscribeRealtimeConnectionState,
} from "./connection-state";
import { useOptionalWS } from "./provider";

const issueIdSchema = z.uuid().transform((id) => id.toLowerCase());
const snapshotSchema = z.object({ realtime: z.object({ event_seq: nonnegativeVersion }).optional() });
const sourceSchema = z.object({ source_workspace: z.object({ id: issueIdSchema }) });
const subscriptionSchema = z.object({ scope: z.literal("issue"), id: issueIdSchema, error: z.string().optional() });

interface CollaborationRealtimeTransport {
  subscribe: (event: WSEventType, callback: (payload: unknown) => void) => () => void;
  onAuthenticated: (callback: () => void) => () => void;
  subscribeScope: (scope: "account" | "issue", id: string) => () => void;
  revalidateScope: (scope: "account" | "issue", id: string) => void;
}

/** One account workbench owns subscriptions; Query remains the state authority.
 * Every event is an invalidation. Neither reconnect nor delivery calls a write.
 */
export function bindCollaborationRealtime(client: QueryClient, scope: CollaborationScope, selectedIssueId: string | null, transport: CollaborationRealtimeTransport): () => void {
  let active = true;
  const bindingOwner = {};
  const current = () => active && isCollaborationScopeCurrent(scope);
  const selected = selectedIssueId?.toLowerCase() ?? null;
  let subscriptionDenied = false;
  const refreshPollingTimers = () => {
    for (const query of client.getQueryCache().findAll({ queryKey: collaborationKeys.scope(scope) })) {
      for (const observer of query.observers) {
        observer.onQueryUpdate();
      }
    }
  };
  const seen = new Map<string, bigint>();
  const fresh = (issueId: string, sequence?: string) => {
    if (sequence === undefined) return true;
    const snapshot = snapshotSchema.safeParse(client.getQueryData(collaborationKeys.issue(scope, issueId)));
    const baseline = BigInt(snapshot.success ? snapshot.data.realtime?.event_seq ?? "0" : "0");
    const previous = seen.get(issueId) ?? 0n;
    const next = BigInt(sequence);
    if (next <= baseline || next <= previous) return false;
    seen.set(issueId, next);
    return true;
  };
  const deferredPages = new WeakSet<Promise<unknown>>();
  const refreshAccount = () => {
    if (!current()) return;
    void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] });
    void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] });
    invalidatePersonalWorkQueries(client, scope);
    invalidateCollaborationSourceViews(client, scope);
    // A refetch would cancel the user's next/previous page. Refresh the
    // complete notification list once that page has joined the chain.
    const cache = client.getQueryCache();
    const paging = cache.findAll({
      queryKey: collaborationKeys.notifications(scope),
      fetchStatus: "fetching",
      predicate: (query) => !!query.state.fetchMeta?.fetchMore,
    });
    void client.invalidateQueries({
      queryKey: collaborationKeys.scope(scope),
      predicate: (query) => query.queryKey[3] !== "issue" && !paging.includes(query),
    });
    for (const query of paging) {
      const page = query.promise;
      if (!page || deferredPages.has(page)) continue;
      deferredPages.add(page);
      const refresh = () => {
        if (!current() || cache.get(query.queryHash) !== query || query.promise !== page) return;
        void client.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
      };
      void page.then(refresh, (error) => {
        if (!isCancelledError(error)) refresh();
      });
    }
  };
  const refreshSourceViews = (id: string) => {
    invalidatePersonalWorkQueries(client, scope);
    invalidateCollaborationSourceViews(client, scope, id);
  };
  const refreshIssue = (id: string) => {
    if (current()) {
      refreshSourceViews(id);
      void client.invalidateQueries({ queryKey: collaborationKeys.issue(scope, id) });
    }
  };
  const recoverAccess = (id: string, sourceOnly = false, alreadyCleared = false) => {
    if (!current()) return;
    if (sourceOnly) clearCollaborationProjection(client, scope, id);
    else if (!alreadyCleared) clearCollaborationAccess(client, scope, id);
    const epoch = collaborationAccessEpoch(client, scope, id);
    const recoveryOptions = collaborationIssueRecoveryOptions(client, scope, id);
    void client.fetchQuery(recoveryOptions).then(() => {
      if (!current() || collaborationAccessEpoch(client, scope, id) !== epoch) return;
      refreshSourceViews(id);
      refreshAccount();
    }).catch(() => { /* The protected read owns denial; ordinary failures stay unavailable. */ });
    refreshAccount();
  };
  let binding = true;
  const unsubscribe = [
    transport.subscribe("collaboration:changed", (payload) => {
      if (!current()) return;
      const parsed = changeSchema.safeParse(payload);
      if (parsed.success && fresh(parsed.data.issue_id, parsed.data.event_seq)) refreshIssue(parsed.data.issue_id);
    }),
    transport.subscribe("collaboration:children_changed", (payload) => {
      if (!current()) return;
      const parsed = issueHintSchema.safeParse(payload);
      if (parsed.success) refreshIssue(parsed.data.issue_id);
    }),
    transport.subscribe("collaboration:access_changed", (payload) => {
      if (!current()) return;
      const parsed = accessSchema.safeParse(payload);
      if (parsed.success && fresh(parsed.data.issue_id, "event_seq" in parsed.data ? parsed.data.event_seq : undefined)) {
        if (!collaborationIssueAccessDenied(client, scope, parsed.data.issue_id)) recoverAccess(parsed.data.issue_id);
        else refreshAccount();
      }
    }),
    transport.subscribe("collaboration:source_access_changed", (payload) => {
      if (!current()) return;
      const parsed = CollaborationSourceAccessHintSchema.safeParse(payload);
      if (!parsed.success) return;
      const ids = new Set<string>();
      for (const query of client.getQueryCache().findAll({ queryKey: collaborationKeys.scope(scope) })) {
        const key = query.queryKey;
        if (key[3] !== "issue" || key.length !== 5 || typeof key[4] !== "string") continue;
        const source = sourceSchema.safeParse(query.state.data);
        if (source.success && source.data.source_workspace.id === parsed.data.workspace_id) ids.add(key[4]);
      }
      // A first detail request may still be in flight without a source snapshot.
      if (selected && !sourceSchema.safeParse(client.getQueryData(collaborationKeys.issue(scope, selected))).success) ids.add(selected);
      for (const id of ids) recoverAccess(id, true);
      refreshAccount();
    }),
    transport.subscribe("collaboration:workbench_changed", (payload) => {
      if (!current() || !isCollaborationInvalidation(payload)) return;
      refreshAccount();
      if (selected && subscriptionDenied) transport.revalidateScope("issue", selected);
    }),
    transport.subscribe("subscribe_error", (payload) => {
      if (!current()) return;
      const parsed = subscriptionSchema.safeParse(payload);
      if (parsed.success && parsed.data.id === selected && parsed.data.error === "forbidden") {
        subscriptionDenied = true;
        // A remounted denied subscription must not clear its refreshed parent
        // list again and trigger another mount/subscribe/refetch cycle.
        if (!collaborationIssueAccessDenied(client, scope, parsed.data.id)) recoverAccess(parsed.data.id);
      } else if (parsed.success && parsed.data.id === selected) {
        // Old servers and transient lookup failures retain HTTP polling recovery.
        setCollaborationSubscriptionDegraded(bindingOwner, true);
      }
    }),
    transport.subscribe("subscribe_ack", (payload) => {
      if (!current()) return;
      const parsed = subscriptionSchema.safeParse(payload);
      if (parsed.success && parsed.data.id === selected) {
        subscriptionDenied = false;
        setCollaborationSubscriptionDegraded(bindingOwner, false);
        if (collaborationIssueAccessDenied(client, scope, parsed.data.id)) recoverAccess(parsed.data.id, false, true);
        else refreshIssue(parsed.data.id);
      }
    }),
    transport.onAuthenticated(() => {
      setCollaborationSubscriptionDegraded(bindingOwner, false);
      if (binding || !current()) return;
      invalidateCollaborationSourceViews(client, scope);
      // Explicit cancellation covers a first GET with no cached data as well as
      // background refetches. It does not fence or cancel a pending POST.
      void client.cancelQueries({ queryKey: collaborationKeys.scope(scope) }, { revert: false }).then(() => {
        if (!current()) return;
        if (selected && collaborationIssueAccessDenied(client, scope, selected)) recoverAccess(selected, false, true);
        else void client.invalidateQueries({ queryKey: collaborationKeys.scope(scope) });
      });
    }),
    subscribeRealtimeConnectionState(refreshPollingTimers),
  ];
  binding = false;
  if (selected && !collaborationIssueAccessDenied(client, scope, selected)) {
    unsubscribe.push(transport.subscribeScope("issue", selected));
  }
  return () => {
    active = false;
    setCollaborationSubscriptionDegraded(bindingOwner, false);
    for (const dispose of unsubscribe) dispose();
  };
}

export function useCollaborationRealtime(scope: CollaborationScope, issueId: string | null): void {
  const client = useQueryClient();
  const transport = useOptionalWS();
  const subscribe = transport?.subscribe;
  const onAuthenticated = transport?.onAuthenticated;
  const subscribeScope = transport?.subscribeScope;
  const revalidateScope = transport?.revalidateScope;
  useEffect(() => {
    if (!scope.userId || !subscribe || !onAuthenticated || !subscribeScope || !revalidateScope) return;
    return bindCollaborationRealtime(client, scope, issueId, { subscribe, onAuthenticated, subscribeScope, revalidateScope });
  }, [client, scope, issueId, subscribe, onAuthenticated, subscribeScope, revalidateScope]);
}
