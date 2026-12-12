import { useSessionMutation, assertMutationSession } from "../hooks/use-session-mutation";
import { normalizeStatusPatch } from "./status-category";
import { hashKey, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { api, type ConfirmedWriteRequestOptions, type CommentWriteRequestOptions } from "../api";
import { issueKeys } from "./queries";
import { projectKeys } from "../projects/queries";
import { inboxKeys } from "../inbox/queries";
import {
  applyIssueChange,
  invalidateIssueDerivatives,
  invalidateLastActivitySortedIssueLists,
  invalidateStaleListKeys,
  rollbackIssueChange,
  type IssueFlatCache,
  type IssueTableRowCache,
} from "./cache-coordinator";
import { issueChangedDims } from "./surface/membership";
import { addIssueToBuckets } from "./cache-helpers";
import {
  cleanupDeletedIssueCaches,
  collectDeletedIssueCacheMetadata,
  invalidateDeletedIssueDependentCaches,
  invalidateDeletedIssueParentCaches,
  invalidateIssueScopedCaches,
  pruneDeletedIssueFromListCaches,
  pruneDeletedIssueFromParentChildrenCaches,
} from "./delete-cache";
import { useWorkspaceId } from "../hooks";
import { useRecentContextStore } from "../chat/recent-context-store";
import { useRecentIssuesStore } from "./stores";
import type { InboxItem, Issue, IssueReaction } from "../types";
import type {
  BatchUpdateIssuesOptions,
  CreateCommentSubIssueManualRequest,
  CreateIssueRequest,
  OptimizeIssueDescriptionRequest,
  PrepareIssueDraftRequest,
  ListIssuesCache,
  MoveIssueRequest,
  UpdateIssueRequest,
} from "../types";
import type { TimelineEntry, IssueSubscriber, Reaction } from "../types";
import { sortTimelineEntriesAsc } from "./timeline-sort";
import {
  onIssueAuxiliaryRevision,
  invalidateIssueOwnerProjections,
  reconcileIssueFullSnapshotRevision,
} from "./ws-updaters";

// ---------------------------------------------------------------------------
// Shared mutation variable types — used by both mutation hooks and
// useMutationState consumers to keep the type assertion in sync.
// ---------------------------------------------------------------------------

export type ToggleCommentReactionVars = {
  commentId: string;
  emoji: string;
  existing: Reaction | undefined;
};

export type ToggleIssueReactionVars = {
  emoji: string;
  existing: IssueReaction | undefined;
};

export type UpdateIssueMutationInput = {
  id: string;
  /**
   * Present only for drag/drop. `position` remains in the optimistic patch,
   * while the request sent to the server contains relative anchors instead.
   */
  move_intent?: Pick<MoveIssueRequest, "before_id" | "after_id">;
} & UpdateIssueRequest;

/** Pin ordinary field intent to its supplied UI observation, without a cache lookup. */
export function withObservedIssueFieldRevision(
  issue: Pick<Issue, "revision" | "collaboration"> | undefined,
  updates: Partial<UpdateIssueRequest>,
): Partial<UpdateIssueRequest> {
  if (updates.expected_revision !== undefined || !issue || issue.collaboration) return updates;
  if (updates.priority === undefined && updates.assignee_type === undefined && updates.assignee_id === undefined) return updates;
  const revision = issue.revision;
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0
    ? { ...updates, expected_revision: revision }
    : updates;
}

// ---------------------------------------------------------------------------
// Per-status pagination
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Issue CRUD
// ---------------------------------------------------------------------------

function useIssueCreateMutation<TVariables>(
  mutationFn: (variables: TVariables, workspaceId: string) => Promise<Issue>,
  options?: ConfirmedWriteRequestOptions,
) {
  const qc = useQueryClient();
  const currentWsId = useWorkspaceId();
  const wsId = options?.workspaceId ?? currentWsId;
  return useSessionMutation({
    mutationKey: ["useIssueCreateMutation", wsId],
    mutationFn: (variables: TVariables) => mutationFn(variables, wsId),
    retry: false,
    settleOnSessionChange: Boolean(options?.sessionScope),
    ...(options?.requireValidResult ? { networkMode: "always" as const } : {}),
    onSuccess: (newIssue) => {
      if (options?.sessionScope && api.getSessionScope() !== options.sessionScope) return;
      for (const [key, data] of qc.getQueriesData<ListIssuesCache>({ queryKey: issueKeys.list(wsId) })) {
        if (data) qc.setQueryData<ListIssuesCache>(key, addIssueToBuckets(data, newIssue));
      }
      // Surface the just-created issue in cmd+k's Recent list without
      // requiring the user to open it first.
      useRecentIssuesStore.getState().recordVisit(wsId, newIssue.id);
      // Invalidate parent's children query so sub-issues list updates immediately
      if (newIssue.parent_issue_id) {
        qc.invalidateQueries({ queryKey: issueKeys.children(wsId, newIssue.parent_issue_id) });
        qc.invalidateQueries({ queryKey: issueKeys.childProgress(wsId) });
      }
    },
    onSettled: () => {
      if (options?.sessionScope && api.getSessionScope() !== options.sessionScope) return;
      qc.invalidateQueries({ queryKey: issueKeys.list(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.flatAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.assigneeGroupsAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.myAssigneeGroupsAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.projectGanttAll(wsId) });
      qc.invalidateQueries({ queryKey: projectKeys.all(wsId) });
    },
  });
}

export function useCreateIssue(options?: ConfirmedWriteRequestOptions) {
  return useIssueCreateMutation((data: CreateIssueRequest, workspaceId) => api.createIssue(data, { workspaceId, ...options }), options);
}

export function useCreateCommentSubIssue() {
  return useIssueCreateMutation(({
    anchorCommentId,
    data,
  }: {
    anchorCommentId: string;
    data: CreateCommentSubIssueManualRequest;
  }, workspaceId) => api.createCommentSubIssue(anchorCommentId, data, { workspaceId }));
}

export function useUpdateIssue(networkMode: "online" | "always" = "online") {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useUpdateIssue", wsId],
    networkMode,
    mutationFn: ({ id, move_intent: moveIntent, ...data }: UpdateIssueMutationInput) => {
      if (!moveIntent && data.completion) {
        if (typeof data.status !== "string" || Object.keys(data).some(key => key !== "status" && key !== "completion")) {
          return Promise.reject(new Error("Bound completion only accepts a status change"));
        }
        return api.submitDeliveryCompletion(id, { status: data.status, completion: data.completion }, { workspaceId: wsId }).then(result => result.issue);
      }
      // A description queue can finish after its editor has unmounted. Keep
      // its workspace header bound to the mutation's original route.
      if (data.description !== undefined && !moveIntent) return api.updateIssue(id, data, { workspaceId: wsId });
      if (!moveIntent) return api.updateIssue(id, data, { workspaceId: wsId });
      const { position: _optimisticPosition, ...target } = data;
      return api.moveIssue(id, { ...target, ...moveIntent }, { workspaceId: wsId });
    },
    onMutate: ({ id, move_intent: _moveIntent, ...data }) => {
      // A completion receipt, not a predicted done status, establishes success.
      // Keep the actual issue visible while the transaction may be uncertain.
      if (data.completion) {
        return { change: null, prevChildren: undefined, parentId: qc.getQueryData<Issue>(issueKeys.detail(wsId, id))?.parent_issue_id ?? null, id };
      }
      // suppress_run / handoff_note are write-time control fields, not Issue
      // columns. description_base is merge metadata, while description itself
      // is resolved against that base on the server and therefore is not safe
      // to predict optimistically. Keep the authoritative raw description in
      // cache so hidden channel-media markers remain available as the base for
      // a rapid follow-up edit. mutationFn still sends the full payload.
      const {
        suppress_run: _suppressRun,
        handoff_note: _handoffNote,
        completion: _completion,
        project_change_reason: _projectChangeReason,
        description: _description,
        description_base: _descriptionBase,
        title_base: _titleBase,
        expected_revision: _expectedRevision,
        ...patch
      } = data;
      // Fire-and-forget cancelQueries — keeps onMutate synchronous so the
      // cache update happens in the same tick as mutate(). Awaiting would
      // yield to the event loop, letting @dnd-kit reset its visual state
      // before the optimistic update lands.
      const detailKey = issueKeys.detail(wsId, id);
      const prevDetail = qc.getQueryData<Issue>(detailKey);
      qc.cancelQueries({ queryKey: detailKey, exact: true });
      // Identifier initialData may arrive after this read began. Cancellation
      // can restore its empty pre-fetch state; retain the row being edited.
      if (prevDetail && qc.getQueryData(detailKey) === undefined) {
        qc.setQueryData(detailKey, prevDetail);
      }
      qc.cancelQueries({ queryKey: issueKeys.list(wsId) });
      qc.cancelQueries({ queryKey: issueKeys.myAll(wsId) });
      qc.cancelQueries({ queryKey: issueKeys.flatAll(wsId) });
      qc.cancelQueries({ queryKey: issueKeys.tableAll(wsId) });
      if (patch.status !== undefined || patch.priority !== undefined) {
        qc.cancelQueries({ queryKey: inboxKeys.all(wsId) });
      }
      // The coordinator owns the cross-cache rules: surgical patch/rebucket
      // where the card is loaded and still belongs, surgical REMOVE where the
      // change moves it off a filtered surface, stale-key bookkeeping where
      // the server result may have drifted (invalidated on settle, not here —
      // a mid-flight refetch would stomp the optimistic state).
      const change = applyIssueChange(qc, wsId, id, patch as Partial<Issue>, {
        changed: issueChangedDims(patch, prevDetail),
        baseIssue: prevDetail,
      });

      // Resolve parent_issue_id from the freshest source so we can keep the
      // parent's children cache in sync (used by the parent issue's
      // sub-issues list). Falls back to scanning loaded children caches —
      // when the user navigates straight to a parent's detail page, the
      // child may live only there, not in detail/list.
      let parentId: string | null =
        prevDetail?.parent_issue_id ??
        change.prevIssue?.parent_issue_id ??
        null;
      if (!parentId) {
        const childrenCaches = qc.getQueriesData<Issue[]>({
          queryKey: [...issueKeys.all(wsId), "children"],
        });
        for (const [key, data] of childrenCaches) {
          if (!data?.some((c) => c.id === id)) continue;
          const candidate = key[key.length - 1];
          if (typeof candidate === "string") {
            parentId = candidate;
            break;
          }
        }
      }
      const prevChildren = parentId
        ? qc.getQueryData<Issue[]>(issueKeys.children(wsId, parentId))
        : undefined;

      if (parentId) {
        // When the write re-parents this issue away from `parentId` (detach
        // to standalone, or move under a different parent), prune it from the
        // old parent's children cache. The parent's sub-issues list renders
        // that array directly, so a bare patch to parent_issue_id: null would
        // leave an orphaned row in the list until the settle refetch lands.
        // onError restores prevChildren, so the prune rolls back on failure.
        const detachedFromParent =
          Object.prototype.hasOwnProperty.call(patch, "parent_issue_id") &&
          patch.parent_issue_id !== parentId;
        qc.setQueryData<Issue[]>(
          issueKeys.children(wsId, parentId),
          (old) =>
            detachedFromParent
              ? old?.filter((c) => c.id !== id)
              : old?.map((c) => (c.id === id ? { ...c, ...normalizeStatusPatch(patch) } : c)),
        );
      }
      return { change, prevChildren, parentId, id };
    },
    onError: (_err, vars, ctx) => {
      if (ctx?.change) {
        rollbackIssueChange(qc, wsId, ctx.id, ctx.change);
      }
      if (ctx?.parentId && ctx.prevChildren !== undefined) {
        qc.setQueryData(
          issueKeys.children(wsId, ctx.parentId),
          ctx.prevChildren,
        );
      }
      // A remote revision may have landed through WS after onMutate captured
      // its rollback snapshot. Restoring that snapshot on any failed request
      // can therefore transiently put an older entity back into cache; refresh
      // every loaded owner projection after rollback. A revision conflict is
      // the common case, but transport/5xx failures have the same interleave.
      qc.invalidateQueries({ queryKey: issueKeys.detail(wsId, vars.id) });
      qc.invalidateQueries({ queryKey: issueKeys.list(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.myAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.flatAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
    },
    onSuccess: (serverIssue, vars) => {
      // Reconcile with the authoritative server entity by patching the one card
      // in place — NOT by invalidating + refetching the list. The list refetch
      // is what made a successful move flicker: the optimistic card was already
      // in the right place, then the refetch replaced the whole column and the
      // card re-landed. updateIssue returns the full issue and a position update
      // touches only that row, so a surgical patch is the authoritative
      // reconcile and is a visual no-op when the optimistic value matched.
      //
      // baseIssue = serverIssue: membership moves were already handled
      // optimistically; against the post-write entity the changed dims come
      // out false unless the server coerced a different value, so this pass
      // is the plain surgical patch it always was.
      const {
        suppress_run: _suppressRun,
        handoff_note: _handoffNote,
        completion: _completion,
        project_change_reason: _projectChangeReason,
        description_base: _descriptionBase,
        move_intent: _moveIntent,
        id: _id,
        ...intent
      } = vars;
      // Drop `properties` from the reconcile payload: the bag is owned by the
      // property mutation pipeline (single-key atomic writes + its own
      // optimistic state). An UpdateIssue snapshot taken before a concurrent
      // property write resolves would otherwise overwrite the newer bag
      // (clean-room review F3 response-ordering race).
      const { properties: _staleBag, ...reconcilable } = serverIssue;
      const reconcile = applyIssueChange(qc, wsId, serverIssue.id, reconcilable as typeof serverIssue, {
        changed: issueChangedDims(intent, serverIssue),
        baseIssue: serverIssue,
        // The HTTP response can arrive after a newer WS event. Reconcile the
        // committed snapshot only into projections that have not already
        // advanced beyond it; otherwise an older successful response would
        // undo a later remote write in cache.
        acceptCurrent: (current) =>
          current.revision === undefined ||
          (serverIssue.revision !== undefined &&
            serverIssue.revision > current.revision),
      });
      reconcileIssueFullSnapshotRevision(
        qc,
        wsId,
        serverIssue.id,
        serverIssue.revision,
      );
      // The server has committed — safe to flush any drift it reported now.
      invalidateStaleListKeys(qc, reconcile.staleKeys);
    },
    onSettled: (_data, _err, vars, ctx) => {
      // The issue's own list + detail caches are reconciled surgically in
      // onSuccess / onError, so they are deliberately NOT invalidated here — a
      // full-list refetch on settle is what made drags flicker. Only aggregate
      // caches that cannot be patched from a single issue are refreshed, plus
      // the specific list keys the coordinator flagged as drifted (unknown
      // membership, enter/leave beyond the loaded window, bucket-count drift).
      // Those stale keys are the surgical replacement for the old blanket
      // "invalidate myAll on project move" safety net (MUL-3669 / #4548): the
      // old project's loaded list already had the card removed in onMutate,
      // and only genuinely undecidable lists refetch here.
      invalidateIssueDerivatives(qc, wsId, {
        statusOrProjectChanged:
          vars.status !== undefined ||
          Object.prototype.hasOwnProperty.call(vars, "project_id"),
      });
      qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
      if (ctx?.change) {
        invalidateStaleListKeys(qc, ctx.change.staleKeys);
      }
      // Refresh the issue's attachments cache when the description editor
      // bound new uploads — the description editor reads `issueAttachments`
      // to resolve text-preview Eye gates, and unlike other mutations this
      // payload mutates the attachment join table.
      if (vars.attachment_ids?.length) {
        qc.invalidateQueries({ queryKey: issueKeys.attachments(vars.id) });
      }
      // Invalidate old parent's children cache
      if (ctx?.parentId) {
        qc.invalidateQueries({
          queryKey: issueKeys.children(wsId, ctx.parentId),
        });
        qc.invalidateQueries({ queryKey: issueKeys.childProgress(wsId) });
      }
      // Invalidate new parent's children cache when parent_issue_id changed
      const newParentId = vars.parent_issue_id;
      if (newParentId && newParentId !== ctx?.parentId) {
        qc.invalidateQueries({
          queryKey: issueKeys.children(wsId, newParentId),
        });
        qc.invalidateQueries({ queryKey: issueKeys.childProgress(wsId) });
      }
      // Invalidate the batched-children cache only when the parent link
      // actually changed. The WS path (ws-updaters.ts) invalidates
      // unconditionally because it doesn't know what the server change
      // touched; here onMutate already patched issueKeys.children(parent)
      // optimistically, so we only need to flush when the parent relation
      // itself moved.
      if (ctx?.parentId || newParentId) {
        qc.invalidateQueries({ queryKey: issueKeys.childrenByParentsAll(wsId) });
      }
    },
  });
}

export function useDeleteIssue() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useDeleteIssue", wsId],
    mutationFn: (id: string) => api.deleteIssue(id, { workspaceId: wsId }),
    onMutate: async (id, session) => {
      await Promise.all([
        qc.cancelQueries({ queryKey: issueKeys.list(wsId) }),
        qc.cancelQueries({ queryKey: issueKeys.myAll(wsId) }),
        qc.cancelQueries({ queryKey: issueKeys.flatAll(wsId) }),
      ]);
      assertMutationSession(session);
      const metadata = collectDeletedIssueCacheMetadata(qc, wsId, id);
      await Promise.all(
        metadata.parentIssueIds.map((parentId) =>
          qc.cancelQueries({ queryKey: issueKeys.children(wsId, parentId) }),
        ),
      );
      assertMutationSession(session);
      const prevLists = qc.getQueriesData<ListIssuesCache>({ queryKey: issueKeys.list(wsId) });
      const prevMyLists = qc.getQueriesData<ListIssuesCache>({
        queryKey: issueKeys.myAll(wsId),
      });
      const prevFlatLists = qc.getQueriesData<IssueFlatCache>({
        queryKey: issueKeys.flatAll(wsId),
      });
      const prevDetail = qc.getQueryData<Issue>(issueKeys.detail(wsId, id));
      const prevChildren = new Map<string, Issue[] | undefined>();
      for (const parentId of metadata.parentIssueIds) {
        prevChildren.set(
          parentId,
          qc.getQueryData<Issue[]>(issueKeys.children(wsId, parentId)),
        );
      }

      pruneDeletedIssueFromListCaches(qc, wsId, id);
      pruneDeletedIssueFromParentChildrenCaches(qc, wsId, id, metadata);
      qc.removeQueries({ queryKey: issueKeys.detail(wsId, id) });
      return {
        id,
        metadata,
        prevLists,
        prevMyLists,
        prevFlatLists,
        prevDetail,
        prevChildren,
      };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.prevLists) {
        for (const [key, snapshot] of ctx.prevLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevMyLists) {
        for (const [key, snapshot] of ctx.prevMyLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevFlatLists) {
        for (const [key, snapshot] of ctx.prevFlatLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevDetail) {
        qc.setQueryData(issueKeys.detail(wsId, ctx.id), ctx.prevDetail);
      }
      if (ctx?.prevChildren) {
        for (const [parentId, snapshot] of ctx.prevChildren) {
          qc.setQueryData(issueKeys.children(wsId, parentId), snapshot);
        }
      }
    },
    onSuccess: (_data, id, ctx) => {
      useRecentContextStore.getState().forgetContext(wsId, { type: "issue", id });
      cleanupDeletedIssueCaches(qc, wsId, id, ctx?.metadata);
    },
    onSettled: (_data, _err, _id, ctx) => {
      qc.invalidateQueries({ queryKey: issueKeys.list(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.flatAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.assigneeGroupsAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.myAssigneeGroupsAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.projectGanttAll(wsId) });
      qc.invalidateQueries({ queryKey: projectKeys.all(wsId) });
      if (ctx?.metadata) invalidateDeletedIssueParentCaches(qc, wsId, ctx.metadata);
    },
  });
}

export function useBatchUpdateIssues() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useBatchUpdateIssues", wsId],
    mutationFn: ({
      ids,
      updates,
      completion_bindings,
    }: {
      ids: string[];
      updates: UpdateIssueRequest;
    } & BatchUpdateIssuesOptions) => completion_bindings === undefined
      ? api.batchUpdateIssues(ids, updates, undefined, { workspaceId: wsId })
      : api.batchUpdateIssues(ids, updates, { completion_bindings }, { workspaceId: wsId }),
    onMutate: async ({ ids, updates }, session) => {
      // Control and description-merge fields are not safe optimistic cache
      // patches. The server resolves description against description_base, so
      // preserve the authoritative raw description (including media markers)
      // until a refetch returns the committed result.
      const {
        suppress_run: _suppressRun,
        handoff_note: _handoffNote,
        completion: _completion,
        project_change_reason: _projectChangeReason,
        description: _description,
        description_base: _descriptionBase,
        title_base: _titleBase,
        expected_revision: _expectedRevision,
        iteration_reason: _iterationReason,
        allow_completed: _allowCompleted,
        ...patch
      } = updates;
      await qc.cancelQueries({ queryKey: issueKeys.list(wsId) });
      assertMutationSession(session);
      await qc.cancelQueries({ queryKey: issueKeys.myAll(wsId) });
      assertMutationSession(session);
      await qc.cancelQueries({ queryKey: issueKeys.flatAll(wsId) });
      assertMutationSession(session);
      await qc.cancelQueries({ queryKey: issueKeys.tableAll(wsId) });
      assertMutationSession(session);
      if (patch.status !== undefined || patch.priority !== undefined) {
        await qc.cancelQueries({ queryKey: inboxKeys.all(wsId) });
      assertMutationSession(session);
      }

      // Run every issue through the coordinator — the same rules table the
      // single-issue update uses, so a batch edit patches/removes across the
      // workspace board AND every filtered myList surface identically.
      // Snapshots are first-wins per cache key: after the first issue's
      // application a cache already carries partial patches, so only the
      // first snapshot per key is pristine for rollback.
      const prevListByHash = new Map<string, [QueryKey, ListIssuesCache]>();
      const prevFlatListByHash = new Map<string, [QueryKey, IssueFlatCache]>();
      const prevTableRowByHash = new Map<
        string,
        [QueryKey, IssueTableRowCache]
      >();
      const prevDetailById = new Map<string, Issue>();
      let prevInboxList: InboxItem[] | undefined;
      let prevArchivedInboxList: InboxItem[] | undefined;
      const staleKeys: QueryKey[] = [];
      for (const id of ids) {
        const base = qc.getQueryData<Issue>(issueKeys.detail(wsId, id));
        const change = applyIssueChange(qc, wsId, id, patch as Partial<Issue>, {
          changed: issueChangedDims(patch, base),
          baseIssue: base,
        });
        for (const [key, snapshot] of change.prevLists) {
          const hash = hashKey(key);
          if (!prevListByHash.has(hash)) prevListByHash.set(hash, [key, snapshot]);
        }
        for (const [key, snapshot] of change.prevFlatLists) {
          const hash = hashKey(key);
          if (!prevFlatListByHash.has(hash)) {
            prevFlatListByHash.set(hash, [key, snapshot]);
          }
        }
        for (const [key, snapshot] of change.prevTableRows) {
          const hash = hashKey(key);
          if (!prevTableRowByHash.has(hash)) {
            prevTableRowByHash.set(hash, [key, snapshot]);
          }
        }
        if (change.prevDetail) prevDetailById.set(id, change.prevDetail);
        if (prevInboxList === undefined && change.prevInboxList !== undefined) {
          prevInboxList = change.prevInboxList;
        }
        if (
          prevArchivedInboxList === undefined &&
          change.prevArchivedInboxList !== undefined
        ) {
          prevArchivedInboxList = change.prevArchivedInboxList;
        }
        staleKeys.push(...change.staleKeys);
      }

      // Mirror the optimistic patch into any loaded children cache so
      // sub-issue rows on a parent's detail page reflect the change too.
      const idSet = new Set(ids);
      const childrenCaches = qc.getQueriesData<Issue[]>({
        queryKey: [...issueKeys.all(wsId), "children"],
      });
      const prevChildren = new Map<string, Issue[] | undefined>();
      const affectedParentIds = new Set<string>();
      for (const [key, data] of childrenCaches) {
        if (!data?.some((c) => idSet.has(c.id))) continue;
        const parentId = key[key.length - 1];
        if (typeof parentId !== "string") continue;
        affectedParentIds.add(parentId);
        prevChildren.set(parentId, data);
        qc.setQueryData<Issue[]>(issueKeys.children(wsId, parentId), (old) =>
          old?.map((c) => (idSet.has(c.id) ? { ...c, ...normalizeStatusPatch(patch) } : c)),
        );
      }

      // Restore only our own optimistic value. A newer WS/refetch snapshot
      // belongs to the server and must survive this request's later failure.
      const rollback: { key: QueryKey; before: unknown; optimistic: unknown }[] = [];
      const remember = (key: QueryKey, snapshot: unknown) => {
        rollback.push({ key, before: snapshot, optimistic: qc.getQueryData(key) });
      };
      for (const [key, snapshot] of [...prevListByHash.values(), ...prevFlatListByHash.values(), ...prevTableRowByHash.values()]) remember(key, snapshot);
      for (const [id, snapshot] of prevDetailById) remember(issueKeys.detail(wsId, id), snapshot);
      if (prevInboxList !== undefined) remember(inboxKeys.list(wsId), prevInboxList);
      if (prevArchivedInboxList !== undefined) remember(inboxKeys.archived(wsId), prevArchivedInboxList);
      for (const [parentId, snapshot] of prevChildren) remember(issueKeys.children(wsId, parentId), snapshot);
      return { rollback, staleKeys, affectedParentIds };
    },
    onError: (_err, _vars, ctx) => {
      for (const entry of ctx?.rollback ?? []) {
        if (qc.getQueryData(entry.key) === entry.optimistic) {
          qc.setQueryData(entry.key, entry.before);
        }
      }
    },
    onSettled: (_data, _err, _vars, ctx) => {
      // On success, do NOT invalidate issueKeys.list / myAll: the onMutate
      // pass above is a complete surgical reconcile for the loaded bucketed
      // boards, so a full-board refetch on settle would only re-introduce the
      // flicker the single-issue update already removed. Aggregate / grouped
      // caches that cannot be recomputed from a single-issue patch are
      // refreshed below, plus the specific keys the coordinator flagged as
      // drifted — the surgical replacement for the old blanket "invalidate
      // myAll on project move" safety net (MUL-3669 / #4548).
      invalidateIssueDerivatives(qc, wsId, {
        statusOrProjectChanged:
          _vars.updates.status !== undefined ||
          Object.prototype.hasOwnProperty.call(_vars.updates, "project_id"),
      });
      if (_err) {
        // An error can follow a committed prefix or an uncertain commit. Old
        // servers may omit results too, so rollback alone is never authoritative.
        return Promise.all([
          qc.invalidateQueries({ queryKey: issueKeys.all(wsId) }),
          qc.invalidateQueries({ queryKey: inboxKeys.all(wsId) }),
          ..._vars.ids.flatMap((id) => [
            qc.invalidateQueries({ queryKey: issueKeys.timeline(id) }),
            qc.invalidateQueries({ queryKey: issueKeys.attachments(id) }),
            qc.invalidateQueries({ queryKey: issueKeys.tasks(id) }),
          ]),
        ]).then(() => undefined);
      }
      qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
      if (ctx) {
        invalidateStaleListKeys(qc, ctx.staleKeys);
      }
      if (ctx?.affectedParentIds && ctx.affectedParentIds.size > 0) {
        for (const parentId of ctx.affectedParentIds) {
          qc.invalidateQueries({
            queryKey: issueKeys.children(wsId, parentId),
          });
        }
        qc.invalidateQueries({ queryKey: issueKeys.childProgress(wsId) });
      }
      return undefined;
    },
  });
}

export function useBatchDeleteIssues() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useBatchDeleteIssues", wsId],
    mutationFn: (ids: string[]) => api.batchDeleteIssues(ids, { workspaceId: wsId }),
    onMutate: async (ids, session) => {
      await Promise.all([
        qc.cancelQueries({ queryKey: issueKeys.list(wsId) }),
        qc.cancelQueries({ queryKey: issueKeys.myAll(wsId) }),
        qc.cancelQueries({ queryKey: issueKeys.flatAll(wsId) }),
      ]);
      assertMutationSession(session);
      const metadataById = new Map(
        ids.map((id) => [
          id,
          collectDeletedIssueCacheMetadata(qc, wsId, id),
        ]),
      );
      const parentIssueIds = new Set<string>();
      for (const metadata of metadataById.values()) {
        for (const parentId of metadata.parentIssueIds) {
          parentIssueIds.add(parentId);
        }
      }
      await Promise.all(
        Array.from(parentIssueIds).map((parentId) =>
          qc.cancelQueries({ queryKey: issueKeys.children(wsId, parentId) }),
        ),
      );
      assertMutationSession(session);
      const prevLists = qc.getQueriesData<ListIssuesCache>({ queryKey: issueKeys.list(wsId) });
      const prevMyLists = qc.getQueriesData<ListIssuesCache>({
        queryKey: issueKeys.myAll(wsId),
      });
      const prevFlatLists = qc.getQueriesData<IssueFlatCache>({
        queryKey: issueKeys.flatAll(wsId),
      });
      const prevChildren = new Map<string, Issue[] | undefined>();
      for (const parentId of parentIssueIds) {
        prevChildren.set(
          parentId,
          qc.getQueryData<Issue[]>(issueKeys.children(wsId, parentId)),
        );
      }

      for (const id of ids) {
        const metadata = metadataById.get(id);
        pruneDeletedIssueFromListCaches(qc, wsId, id);
        if (metadata) {
          pruneDeletedIssueFromParentChildrenCaches(qc, wsId, id, metadata);
        }
      }
      return {
        prevLists,
        prevMyLists,
        prevFlatLists,
        prevChildren,
        parentIssueIds,
        metadataById,
      };
    },
    onError: (_err, _ids, ctx) => {
      if (ctx?.prevLists) {
        for (const [key, snapshot] of ctx.prevLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevMyLists) {
        for (const [key, snapshot] of ctx.prevMyLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevFlatLists) {
        for (const [key, snapshot] of ctx.prevFlatLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevChildren) {
        for (const [parentId, snapshot] of ctx.prevChildren) {
          qc.setQueryData(issueKeys.children(wsId, parentId), snapshot);
        }
      }
    },
    onSuccess: (data, ids, ctx) => {
      if (data.deleted === ids.length) {
        const { forgetContext } = useRecentContextStore.getState();
        for (const id of ids) {
          forgetContext(wsId, { type: "issue", id });
          cleanupDeletedIssueCaches(qc, wsId, id, ctx?.metadataById.get(id));
        }
        return;
      }

      if (ctx?.prevLists) {
        for (const [key, snapshot] of ctx.prevLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevMyLists) {
        for (const [key, snapshot] of ctx.prevMyLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevFlatLists) {
        for (const [key, snapshot] of ctx.prevFlatLists) {
          qc.setQueryData(key, snapshot);
        }
      }
      if (ctx?.prevChildren) {
        for (const [parentId, snapshot] of ctx.prevChildren) {
          qc.setQueryData(issueKeys.children(wsId, parentId), snapshot);
        }
      }
      for (const id of ids) {
        invalidateIssueScopedCaches(qc, wsId, id);
      }
      qc.invalidateQueries({ queryKey: issueKeys.all(wsId) });
      invalidateDeletedIssueDependentCaches(qc, wsId);
    },
    onSettled: (_data, _err, _ids, ctx) => {
      qc.invalidateQueries({ queryKey: issueKeys.list(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.flatAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.assigneeGroupsAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.myAssigneeGroupsAll(wsId) });
      qc.invalidateQueries({ queryKey: issueKeys.projectGanttAll(wsId) });
      qc.invalidateQueries({ queryKey: projectKeys.all(wsId) });
      if (ctx?.parentIssueIds && ctx.parentIssueIds.size > 0) {
        invalidateDeletedIssueParentCaches(qc, wsId, {
          parentIssueIds: Array.from(ctx.parentIssueIds),
        });
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Comments / Timeline
// ---------------------------------------------------------------------------

type TimelineCache = TimelineEntry[];

export function useCreateComment(issueId: string, options?: ConfirmedWriteRequestOptions) {
  const qc = useQueryClient();
  const currentWsId = useWorkspaceId();
  const wsId = options?.workspaceId ?? currentWsId;
  return useSessionMutation({
    mutationKey: ["useCreateComment", wsId, issueId],
    retry: false,
    settleOnSessionChange: Boolean(options?.sessionScope),
    ...(options?.requireValidResult ? { networkMode: "always" as const } : {}),
    mutationFn: ({
      content,
      type,
      parentId,
      attachmentIds,
      suppressAgentIds,
      requestOptions,
    }: {
      content: string;
      type?: string;
      parentId?: string;
      attachmentIds?: string[];
      suppressAgentIds?: string[];
      requestOptions?: CommentWriteRequestOptions;
    }) => api.createComment(issueId, content, type, parentId, attachmentIds, suppressAgentIds, { workspaceId: wsId, ...options, ...requestOptions }),
    onSuccess: (comment) => {
      if (options?.sessionScope && api.getSessionScope() !== options.sessionScope) return;
      if (comment.issue_revision) {
        onIssueAuxiliaryRevision(qc, wsId, issueId, comment.issue_revision);
      } else {
        invalidateIssueOwnerProjections(qc, wsId, issueId);
      }
      invalidateLastActivitySortedIssueLists(qc, wsId);
      const entry: TimelineEntry = {
        type: "comment",
        id: comment.id,
        actor_type: comment.author_type,
        actor_id: comment.author_id,
        content: comment.content,
        parent_id: comment.parent_id,
        comment_type: comment.type,
        reactions: comment.reactions ?? [],
        attachments: comment.attachments ?? [],
        created_at: comment.created_at,
        updated_at: comment.updated_at,
      };
      // Dedupe by id: the `comment:created` WS event may have already added
      // this entry from the broadcast path before this onSuccess fires. Skip
      // the append if the entry is already in the cache.
      qc.setQueryData<TimelineCache>(issueKeys.timeline(issueId, wsId), (old) => {
        if (!old) return [entry];
        if (old.some((e) => e.id === entry.id)) return old;
        return sortTimelineEntriesAsc([...old, entry]);
      });
      // Posting a comment changes the trigger answer itself (the enqueued
      // task now dedupes follow-up triggers), so cached previews for this
      // issue are stale the moment the create lands.
      qc.invalidateQueries({ queryKey: issueKeys.commentTriggerPreview(issueId) });
    },
    // No onSettled invalidate. The `comment:created` WS broadcast keeps
    // the timeline cache fresh after a successful create, and reconnect
    // recovery in useIssueTimeline already invalidates if the connection
    // dropped. Re-fetching on every submit replaces every entry's
    // reference, which forces every memoized CommentCard subtree to
    // re-render (visible as a flash across sibling threads during AI
    // streaming).
  });
}

export function useUpdateComment(issueId: string) {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useUpdateComment", wsId, issueId],
    mutationFn: ({
      commentId,
      content,
      attachmentIds,
      suppressAgentIds,
      contentBase,
      expectedRevision,
    }: {
      commentId: string;
      content: string;
      attachmentIds: string[];
      suppressAgentIds?: string[];
      contentBase?: string;
      expectedRevision?: number;
    }) => api.updateComment(commentId, content, attachmentIds, suppressAgentIds, contentBase, expectedRevision, { workspaceId: wsId }),
    onMutate: async ({ commentId, content, attachmentIds }, session) => {
      await qc.cancelQueries({ queryKey: issueKeys.timeline(issueId, wsId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<TimelineCache>(issueKeys.timeline(issueId, wsId));
      const kept = new Set(attachmentIds);
      qc.setQueryData<TimelineCache>(issueKeys.timeline(issueId, wsId), (old) =>
        old?.map((e) =>
          e.id === commentId
            ? { ...e, content, attachments: e.attachments?.filter((a) => kept.has(a.id)) }
            : e,
        ),
      );
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev !== undefined) {
        qc.setQueryData(issueKeys.timeline(issueId, wsId), ctx.prev);
      }
    },
    onSuccess: (comment) => {
      if (comment.issue_revision) {
        onIssueAuxiliaryRevision(qc, wsId, issueId, comment.issue_revision);
      } else {
        // Mixed-version fallback: an older backend may have committed the
        // aggregate revision without returning it.
        invalidateIssueOwnerProjections(qc, wsId, issueId);
      }
      invalidateLastActivitySortedIssueLists(qc, wsId);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.timeline(issueId, wsId) });
    },
  });
}

export function useDeleteComment(issueId: string) {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["useDeleteComment", wsId, issueId],
    mutationFn: (commentId: string) => api.deleteComment(commentId, { workspaceId: wsId }),
    onMutate: async (commentId, session) => {
      await qc.cancelQueries({ queryKey: issueKeys.timeline(issueId, wsId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<TimelineCache>(issueKeys.timeline(issueId, wsId));

      // Cascade: collect all descendants of the deleted comment.
      const toRemove = new Set<string>([commentId]);
      if (prev) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const e of prev) {
            if (
              e.parent_id &&
              toRemove.has(e.parent_id) &&
              !toRemove.has(e.id)
            ) {
              toRemove.add(e.id);
              changed = true;
            }
          }
        }
      }

      qc.setQueryData<TimelineCache>(issueKeys.timeline(issueId, wsId), (old) =>
        old?.filter((e) => !toRemove.has(e.id)),
      );
      return { prev };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.prev !== undefined) {
        qc.setQueryData(issueKeys.timeline(issueId, wsId), ctx.prev);
      }
    },
    onSuccess: () => {
      // The endpoint remains 204 for compatibility, so the local caller has
      // no body carrying issue_revision. The realtime event will narrow this
      // with its revision when connected; this is the no-WS safety net.
      invalidateIssueOwnerProjections(qc, wsId, issueId);
      invalidateLastActivitySortedIssueLists(qc, wsId);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.timeline(issueId, wsId) });
    },
  });
}

// Every comment id in the same thread as `commentId` — the thread root plus
// every descendant. Mirrors the server's thread walk in
// ClearOtherThreadResolutions so the resolve optimistic update can clear sibling
// resolutions exactly as the backend will, instead of briefly showing two
// resolutions until the refetch settles.
function collectThreadCommentIds(
  entries: TimelineCache,
  commentId: string,
): Set<string> {
  const byId = new Map<string, TimelineEntry>();
  for (const e of entries) {
    if (e.type === "comment") byId.set(e.id, e);
  }
  // Walk up to the thread root (cycle-guarded against malformed parent chains).
  let rootId = commentId;
  const guard = new Set<string>();
  let cur = byId.get(commentId);
  while (cur?.parent_id && byId.has(cur.parent_id) && !guard.has(cur.id)) {
    guard.add(cur.id);
    rootId = cur.parent_id;
    cur = byId.get(cur.parent_id);
  }
  // Expand back down over the whole subtree.
  const childrenByParent = new Map<string, string[]>();
  for (const e of byId.values()) {
    if (e.parent_id) {
      const list = childrenByParent.get(e.parent_id) ?? [];
      list.push(e.id);
      childrenByParent.set(e.parent_id, list);
    }
  }
  const ids = new Set<string>([rootId]);
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const child of childrenByParent.get(id) ?? []) {
      if (!ids.has(child)) {
        ids.add(child);
        stack.push(child);
      }
    }
  }
  return ids;
}

export function useResolveComment(issueId: string) {
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  return useSessionMutation({
    mutationKey: ["useResolveComment", wsId, issueId],
    mutationFn: ({ commentId, resolved }: { commentId: string; resolved: boolean }) =>
      resolved ? api.resolveComment(commentId, { workspaceId: wsId }) : api.unresolveComment(commentId, { workspaceId: wsId }),
    onMutate: async ({ commentId, resolved }, session) => {
      await qc.cancelQueries({ queryKey: issueKeys.timeline(issueId, wsId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<TimelineCache>(issueKeys.timeline(issueId, wsId));
      qc.setQueryData<TimelineCache>(issueKeys.timeline(issueId, wsId), (old) => {
        if (!old) return old;
        // Resolving makes this comment the sole resolution in its thread, so
        // mirror the server (ClearOtherThreadResolutions) and clear every other
        // resolution in the same thread. Without this the cache shows two
        // resolutions until the settle refetch, which is exactly the flash the
        // single-resolution fix removes. Unresolve only clears its own row.
        const threadIds = resolved ? collectThreadCommentIds(old, commentId) : null;
        return old.map((e) => {
          if (e.id === commentId) {
            return {
              ...e,
              resolved_at: resolved ? new Date().toISOString() : null,
              resolved_by_type: resolved ? e.resolved_by_type ?? null : null,
              resolved_by_id: resolved ? e.resolved_by_id ?? null : null,
            };
          }
          if (resolved && e.resolved_at && threadIds?.has(e.id)) {
            return { ...e, resolved_at: null, resolved_by_type: null, resolved_by_id: null };
          }
          return e;
        });
      });
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev !== undefined) {
        qc.setQueryData(issueKeys.timeline(issueId, wsId), ctx.prev);
      }
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.timeline(issueId, wsId) });
    },
  });
}

export function useToggleCommentReaction(issueId: string) {
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  return useSessionMutation({
    mutationKey: ["toggleCommentReaction", issueId, wsId] as const,
    mutationFn: async ({
      commentId,
      emoji,
      existing,
    }: ToggleCommentReactionVars) => {
      if (existing) {
        await api.removeReaction(commentId, emoji, { workspaceId: wsId });
        return null;
      }
      return api.addReaction(commentId, emoji, { workspaceId: wsId });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.timeline(issueId, wsId) });
    },
  });
}

// ---------------------------------------------------------------------------
// Issue-level Reactions
// ---------------------------------------------------------------------------

export function useToggleIssueReaction(issueId: string) {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useSessionMutation({
    mutationKey: ["toggleIssueReaction", issueId, wsId] as const,
    mutationFn: async ({
      emoji,
      existing,
    }: ToggleIssueReactionVars) => {
      if (existing) {
        await api.removeIssueReaction(issueId, emoji, { workspaceId: wsId });
        return null;
      }
      return api.addIssueReaction(issueId, emoji, { workspaceId: wsId });
    },
    onSuccess: (reaction) => {
      onIssueAuxiliaryRevision(qc, wsId, issueId, reaction?.issue_revision);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.reactions(issueId, wsId) });
    },
  });
}

// ---------------------------------------------------------------------------
// Issue Subscribers
// ---------------------------------------------------------------------------

export function useToggleIssueSubscriber(issueId: string) {
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  return useSessionMutation({
    mutationKey: ["useToggleIssueSubscriber", wsId, issueId],
    mutationFn: async ({
      userId,
      userType,
      subscribed,
    }: {
      userId: string;
      userType: "member" | "agent";
      subscribed: boolean;
    }) => {
      if (subscribed) {
        await api.unsubscribeFromIssue(issueId, userId, userType, { workspaceId: wsId });
      } else {
        await api.subscribeToIssue(issueId, userId, userType, { workspaceId: wsId });
      }
    },
    onMutate: async ({ userId, userType, subscribed }, session) => {
      await qc.cancelQueries({ queryKey: issueKeys.subscribers(issueId, wsId) });
      assertMutationSession(session);
      const prev = qc.getQueryData<IssueSubscriber[]>(
        issueKeys.subscribers(issueId, wsId),
      );

      if (subscribed) {
        qc.setQueryData<IssueSubscriber[]>(
          issueKeys.subscribers(issueId, wsId),
          (old) =>
            old?.filter(
              (s) => !(s.user_id === userId && s.user_type === userType),
            ),
        );
      } else {
        const temp: IssueSubscriber = {
          issue_id: issueId,
          user_type: userType,
          user_id: userId,
          reason: "manual",
          created_at: new Date().toISOString(),
        };
        qc.setQueryData<IssueSubscriber[]>(
          issueKeys.subscribers(issueId, wsId),
          (old) => {
            if (
              old?.some(
                (s) => s.user_id === userId && s.user_type === userType,
              )
            )
              return old;
            return [...(old ?? []), temp];
          },
        );
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev)
        qc.setQueryData(issueKeys.subscribers(issueId, wsId), ctx.prev);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.subscribers(issueId, wsId) });
    },
  });
}

/**
 * Leave an issue AND its whole sub-tree (MUL-5483). Not optimistic: it writes
 * to an unknown number of other issues' subscriber lists, so there is nothing
 * determinate to patch — invalidate every subscriber query instead and let the
 * server be the source of truth.
 */
export function useUnsubscribeFromIssueSubtree(issueId: string) {
  const wsId = useWorkspaceId();
  const qc = useQueryClient();
  return useSessionMutation({
    mutationKey: ["useUnsubscribeFromIssueSubtree", wsId, issueId],
    mutationFn: async ({
      userId,
      userType,
    }: {
      userId: string;
      userType: "member" | "agent";
    }) => {
      await api.unsubscribeFromIssueSubtree(issueId, userId, userType, { workspaceId: wsId });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: issueKeys.subscribersAll() });
    },
  });
}

/** Only the dialog owns the preview. Preparing it must not change a saved draft. */
export function usePrepareIssueDraft(wsId: string) {
  return useSessionMutation({
    mutationKey: ["issues", wsId, "prepare-draft"],
    mutationFn: ({
      signal, preferAlternate, onStart, onProgress, onTitle, onDescription, onCriterion, ...data
    }: PrepareIssueDraftRequest & {
      signal?: AbortSignal;
      preferAlternate?: boolean;
      onStart?: (event: import("../api/ai-assist-stream").AIAssistStartEvent) => void;
      onProgress?: (event: import("../api/ai-assist-stream").AIAssistProgressEvent) => void;
      onTitle?: (title: string) => void;
      onDescription?: (description: string) => void;
      onCriterion?: (criterion: import("../api/ai-assist-stream").AIAssistCriterionEvent) => void;
    }) => api.prepareIssueDraft(data, { workspaceId: wsId, signal, preferAlternate, onStart, onProgress, onTitle, onDescription, onCriterion }),
    retry: false,
    gcTime: 0,
  });
}

/** Text suggestions are temporary: do not write any issue cache or draft here. */
export function useOptimizeIssueDescription(wsId: string) {
  return useSessionMutation({
    mutationKey: ["issues", wsId, "optimize-description"],
    mutationFn: ({
      signal, preferAlternate, onStart, onProgress, onText, ...data
    }: OptimizeIssueDescriptionRequest & {
      signal?: AbortSignal;
      preferAlternate?: boolean;
      onStart?: (event: import("../api/ai-assist-stream").AIAssistStartEvent) => void;
      onProgress?: (event: import("../api/ai-assist-stream").AIAssistProgressEvent) => void;
      onText?: (text: string) => void;
    }) => api.optimizeIssueDescription(data, { workspaceId: wsId, signal, preferAlternate, onStart, onProgress, onText }),
    retry: false,
    gcTime: 0,
  });
}

/** Suggestions are explicit, uncached actions; no draft or entity cache writes. */
export function useRecommendIssueCreators(wsId: string) {
  return useSessionMutation({
    mutationKey: ["issues", wsId, "recommend-creators"],
    mutationFn: ({
      text, signal, preferAlternate, onStart, onProgress, onRecommendation,
    }: {
      text: string;
      signal?: AbortSignal;
      preferAlternate?: boolean;
      onStart?: (event: import("../api/ai-assist-stream").AIAssistStartEvent) => void;
      onProgress?: (event: import("../api/ai-assist-stream").AIAssistProgressEvent) => void;
      onRecommendation?: (event: import("../api/ai-assist-stream").AIAssistRecommendationEvent) => void;
    }) => api.recommendIssueCreators(text, { workspaceId: wsId, signal, preferAlternate, onStart, onProgress, onRecommendation }),
    retry: false,
    gcTime: 0,
  });
}
