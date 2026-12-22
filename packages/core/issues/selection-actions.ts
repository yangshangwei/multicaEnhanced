import { infiniteQueryOptions, queryOptions, type QueryKey } from "@tanstack/react-query";
import { api, ApiError } from "../api";
import { isSelectionScopeCurrent } from "../selection-actions/runtime";
import type { SelectionExecution, SelectionScope } from "../selection-actions/types";
import type { CommentDelegationReceipt, CommentTriggerPreview, IssueAssigneeType, IssueTriggerPreview } from "../types";

function assertScope(scope: SelectionScope, session: string) {
  if (!isSelectionScopeCurrent(scope) || api.getSessionScope() !== session)
    throw new DOMException("Selection identity changed", "AbortError");
}
const key = (scope: SelectionScope) => ["selection-issues", scope.workspaceId, scope.server, scope.viewerId, scope.generation] as const;

export function selectionIssueCandidatesOptions(scope: SelectionScope, search: string) {
  return infiniteQueryOptions({
    queryKey: [...key(scope), "candidates", search.trim()] as QueryKey,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      const session = api.getSessionScope();
      assertScope(scope, session);
      const result = await api.listIssues({ workspace_id: scope.workspaceId, q: search.trim(), limit: 30, offset: pageParam, sort_by: "updated_at", sort_direction: "desc" }, { workspaceId: scope.workspaceId, signal, requireValidResult: true });
      assertScope(scope, session);
      const nextOffset = result.issues.length && pageParam + result.issues.length < result.total ? pageParam + result.issues.length : undefined;
      return { issues: result.issues.filter(issue => issue.workspace_id === scope.workspaceId && !issue.collaboration), nextOffset };
    },
    getNextPageParam: page => page.nextOffset,
    retry: false,
    staleTime: 0,
  });
}

export function selectionIssueTargetOptions(scope: SelectionScope, issueId: string) {
  return queryOptions({
    queryKey: [...key(scope), "target", issueId],
    queryFn: async ({ signal, client, queryKey }) => {
      const query = client.getQueryCache().find({ queryKey, exact: true });
      const session = api.getSessionScope();
      assertScope(scope, session);
      try {
        const issue = await api.getIssue(issueId, { workspaceId: scope.workspaceId, signal });
        assertScope(scope, session);
        if (issue.id !== issueId || issue.workspace_id !== scope.workspaceId || issue.collaboration)
          throw new ApiError("Selection issue is unavailable", 403, "Forbidden");
        return issue;
      } catch (error) {
        if (!signal.aborted && error instanceof ApiError && !error.isStaleAuthResponse && [401, 403, 404].includes(error.status))
          query?.setData(undefined, { manual: true, updatedAt: 0 });
        throw error;
      }
    },
    enabled: !!issueId,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export function selectionCreatePreviewOptions(scope: SelectionScope, type?: IssueAssigneeType, id?: string, enabled = false) {
  return queryOptions({
    queryKey: [...key(scope), "create-preview", type, id],
    queryFn: async ({ signal }) => {
      const session = api.getSessionScope();
      assertScope(scope, session);
      const result = await api.previewIssueTrigger({ isCreate: true, assigneeType: type, assigneeId: id, status: "todo" }, { workspaceId: scope.workspaceId, signal, requireValidResult: true });
      assertScope(scope, session);
      if (result.triggers.some(target => !/^[0-9a-f-]{36}$/i.test(target.agent_id))) throw new Error("Invalid execution target");
      return result;
    },
    enabled: enabled && (type === "agent" || type === "squad") && !!id,
    retry: false,
    staleTime: 0,
  });
}

export function selectionCommentPreviewOptions(scope: SelectionScope, issueId: string, content: string, enabled: boolean) {
  return queryOptions({
    queryKey: [...key(scope), "comment-preview", issueId, content],
    queryFn: async ({ signal }) => {
      const sessionScope = api.getSessionScope();
      assertScope(scope, sessionScope);
      const result = await api.previewCommentTriggers(issueId, content, undefined, undefined, { workspaceId: scope.workspaceId, signal, sessionScope, requireValidResult: true });
      assertScope(scope, sessionScope);
      return result;
    },
    enabled: enabled && !!issueId,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

export function selectionReceiptOptions(scope: SelectionScope, issueId: string, requestKey?: string, commentId?: string) {
  return queryOptions({
    queryKey: [...key(scope), "receipt", issueId, requestKey, commentId],
    queryFn: async ({ signal }) => {
      const sessionScope = api.getSessionScope();
      assertScope(scope, sessionScope);
      if (!requestKey) throw new Error("No original receipt key");
      const result = await api.getCommentDelegationReceipt(issueId, requestKey, { workspaceId: scope.workspaceId, signal, sessionScope, commentId });
      assertScope(scope, sessionScope);
      return result;
    },
    enabled: false,
    retry: false,
    staleTime: 0,
  });
}

const stableRows = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).sort();

/** A fresh admission preview may change the squad leader or its routing reason. */
export function selectionCreatePreviewMatches(reviewed: IssueTriggerPreview | undefined, fresh: IssueTriggerPreview): boolean {
  const signature = (preview: IssueTriggerPreview) => JSON.stringify([
    preview.total_count,
    stableRows(preview.triggers.map(target => [target.issue_id, target.agent_id, target.source, target.handoff_supported])),
    stableRows((preview.blocked ?? []).map(target => [target.issue_id, target.reason_code])),
  ]);
  return !!reviewed && signature(reviewed) === signature(fresh);
}

export function selectionCommentPreviewMatches(reviewed: CommentTriggerPreview | undefined, fresh: CommentTriggerPreview): boolean {
  const signature = (preview: CommentTriggerPreview) => JSON.stringify([
    stableRows(preview.agents.map(target => [target.id, target.name, target.source, target.reason])),
    stableRows((preview.blocked ?? []).map(target => [target.target_type, target.target_id, target.status, target.reason_code])),
  ]);
  return !!reviewed && signature(reviewed) === signature(fresh);
}

/** A rejection is different from a lost/invalid success or an in-flight timeout. */
export function selectionWriteWasRejected(error: unknown): boolean {
  return error instanceof ApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.status);
}

export function selectionReceiptExecution(receipt?: CommentDelegationReceipt): SelectionExecution {
  if (receipt?.state !== "recorded" || receipt.targets.length === 0) return "unconfirmed";
  if (receipt.targets.every(target => target.status === "blocked")) return "blocked";
  if (!receipt.targets.every(target => ["queued", "coalesced", "deferred"].includes(target.status) && target.task_id && target.executing_agent_id)) return "unconfirmed";
  if (receipt.targets.every(target => target.runtime_observation?.status === "running")) return "running";
  if (receipt.targets.every(target => target.status === "queued")) return "queued";
  return "accepted";
}
