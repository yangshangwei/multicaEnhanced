import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, getApi } from "../api";
import type { StorageAdapter } from "../types/storage";
import { collaborationAccessEpoch, collaborationKeys, CollaborationUnavailableError, isCollaborationScopeCurrent, type CollaborationScope } from "./access";
import type { CollaborationIssue } from "./schema";
import { validatePersonalWorkInputsResult, type PersonalWorkCreationInput, type PersonalWorkInputsCreationInput, type PersonalWorkIssue } from "./personal-work-schema";
import { PersonalWorkCreationDraftSchema, readPersonalWorkCreations, removePersonalWorkCreation, savePersonalWorkCreation, type PersonalWorkCreationDraft } from "./personal-work-draft";
import { issueKeys } from "../issues/queries";
import { collaborationPollingInterval } from "./polling";

export const personalWorkKeys = {
  issue: (scope: CollaborationScope, issueId: string) => [...collaborationKeys.issue(scope, issueId), "personal-work"] as const,
  source: (scope: CollaborationScope, workspaceId: string, issueId: string) => [...collaborationKeys.scope(scope), "personal-work-source", workspaceId.toLowerCase(), issueId.toLowerCase()] as const,
};
const fresh = { staleTime: 0, retry: false, refetchOnMount: "always" as const, refetchOnWindowFocus: "always" as const, refetchOnReconnect: "always" as const, refetchInterval: collaborationPollingInterval, refetchIntervalInBackground: false };

async function readPersonalWork<T>(client: QueryClient, scope: CollaborationScope, issueId: string | null, load: () => Promise<T>) {
  const epoch = issueId ? collaborationAccessEpoch(client, scope, issueId) : null;
  const current = () => {
    if (!isCollaborationScopeCurrent(scope) || issueId && collaborationAccessEpoch(client, scope, issueId) !== epoch) throw new DOMException("Personal work access changed", "AbortError");
  };
  current();
  try { const result = await load(); current(); return result; }
  catch (error) {
    current();
    // Missing capability / private association never revokes ordinary human delivery.
    if (error instanceof ApiError && !error.isStaleAuthResponse && [403, 404, 410].includes(error.status)) return null;
    throw error;
  }
}
export function personalWorkIssueOptions(client: QueryClient, scope: CollaborationScope, issueId: string) {
  return queryOptions({ queryKey: personalWorkKeys.issue(scope, issueId), ...fresh, enabled: scope.userId !== "",
    queryFn: ({ signal }) => readPersonalWork(client, scope, issueId, () => getApi().getPersonalWorkIssue(issueId, { signal })),
  });
}
export function personalWorkSourceOptions(client: QueryClient, scope: CollaborationScope, workspaceId: string, issueId: string) {
  return queryOptions({ queryKey: personalWorkKeys.source(scope, workspaceId, issueId), ...fresh, enabled: scope.userId !== "" && workspaceId !== "",
    queryFn: ({ signal }) => readPersonalWork(client, scope, null, () => getApi().getPersonalWorkSource(workspaceId, issueId, { signal })),
  });
}

export function preparePersonalWorkCreation(scope: CollaborationScope, issue: CollaborationIssue,
  selection: Pick<PersonalWorkCreationInput, "target_workspace_id" | "agent_id" | "title" | "description" | "status" | "priority" | "allow_duplicate"> &
    ({ inputsVersion?: never } | { inputsVersion: 1; project_id: PersonalWorkInputsCreationInput["project_id"]; source_refs: PersonalWorkInputsCreationInput["source_refs"] }),
  requestId = crypto.randomUUID()): PersonalWorkCreationDraft {
  if (issue.personal_work_issue_version !== 1 || issue.human_delivery_version !== 1 || issue.handler.user_id !== scope.userId || !issue.write_context) throw new CollaborationUnavailableError();
  const { inputsVersion, ...input } = selection;
  if (inputsVersion === 1 && issue.personal_work_inputs_version !== 1) throw new CollaborationUnavailableError();
  return PersonalWorkCreationDraftSchema.parse({ kind: "request", scope: { server: scope.server, userId: scope.userId, issueId: issue.id }, createdAt: Date.now(), ...(inputsVersion === 1 ? { inputsVersion } : {}), input: {
    ...input, request_id: requestId, expected_collaboration_revision: issue.collaboration_revision,
    expected_lifecycle_epoch: issue.lifecycle_epoch, expected_participant_epoch: issue.write_context.participant_epoch,
    expected_account_epoch: issue.write_context.account_epoch,
  } });
}

const settledCreations = new Set<string>();
const settlementKey = (draft: PersonalWorkCreationDraft) => JSON.stringify([draft.scope.server, draft.scope.userId, draft.scope.issueId, draft.input.request_id]);
export const isPersonalWorkCreationSettled = (draft: PersonalWorkCreationDraft) => settledCreations.has(settlementKey(draft));
export class PersonalWorkReceiptCleanupError extends Error {
  constructor(readonly result: PersonalWorkIssue) { super("The original result is known, but local recovery cleanup failed"); this.name = "PersonalWorkReceiptCleanupError"; }
}
function settleCreation(draft: PersonalWorkCreationDraft, result: PersonalWorkIssue, storage?: StorageAdapter) {
  settledCreations.add(settlementKey(draft));
  try { removePersonalWorkCreation(draft, storage); settledCreations.delete(settlementKey(draft)); }
  catch { throw new PersonalWorkReceiptCleanupError(result); }
}

/** Persist the exact intent before transport. An absent GET is still unknown. */
export async function executePersonalWorkCreation(client: QueryClient, scope: CollaborationScope, value: PersonalWorkCreationDraft, recovery = false, storage?: StorageAdapter) {
  const draft = PersonalWorkCreationDraftSchema.parse(value);
  const assertCurrent = () => {
    if (draft.scope.server !== scope.server || draft.scope.userId !== scope.userId.toLowerCase() || !isCollaborationScopeCurrent(scope)) throw new DOMException("Personal work session changed", "AbortError");
  };
  assertCurrent();
  if (!recovery && readPersonalWorkCreations(draft.scope, storage).some((other) => other.input.request_id !== draft.input.request_id)) throw new CollaborationUnavailableError();
  savePersonalWorkCreation(draft, storage);
  let result;
  try {
    result = recovery || isPersonalWorkCreationSettled(draft) ? await getApi().getPersonalWorkCreation(draft.scope.issueId, draft.input.request_id)
      : draft.inputsVersion === 1 ? await getApi().createPersonalWorkIssue(draft.scope.issueId, draft.input, 1)
        : await getApi().createPersonalWorkIssue(draft.scope.issueId, draft.input);
  } catch (error) {
    assertCurrent();
    if (draft.inputsVersion === 1) {
      const refused = error instanceof ApiError && !error.isStaleAuthResponse && error.status === 409
        ? validatePersonalWorkInputsResult(error.body, draft.scope.issueId, draft.input.request_id) : null;
      if (refused?.inputs_receipt?.outcome === "refused") settleCreation(draft, refused, storage);
      throw error;
    }
    // These are explicit pre-commit refusals, not network failures or absent receipts.
    const rejection = error instanceof ApiError && !error.isStaleAuthResponse && z.object({ code: z.enum(["active_duplicate_issue", "work_issue_exists", "personal_work_issue_upgrade_required"]) }).safeParse(error.body).success;
    if (!recovery && rejection) removePersonalWorkCreation(draft, storage);
    const stale = error instanceof ApiError && !error.isStaleAuthResponse && z.object({ code: z.enum(["stale_revision", "stale_authority"]) }).safeParse(error.body).success;
    if (!recovery && stale) {
      const original = await getApi().getPersonalWorkCreation(draft.scope.issueId, draft.input.request_id);
      assertCurrent();
      if (original) {
        removePersonalWorkCreation(draft, storage);
        void client.invalidateQueries({ queryKey: personalWorkKeys.issue(scope, draft.scope.issueId) });
        return original;
      }
      // A locked monotonic stale-version refusal prevents all delayed copies
      // from committing. The current authorized create state proves no prior
      // association survived; a malformed/empty recovery alone proves nothing.
      const current = await getApi().getPersonalWorkIssue(draft.scope.issueId);
      assertCurrent();
      if (current?.state === "create") removePersonalWorkCreation(draft, storage);
    }
    throw error;
  }
  assertCurrent();
  if (!result || result.request_id !== draft.input.request_id) throw new CollaborationUnavailableError();
  if (draft.inputsVersion === 1 && !validatePersonalWorkInputsResult(result, draft.scope.issueId, draft.input.request_id)) throw new CollaborationUnavailableError();
  if (draft.inputsVersion !== 1 && result.state === "create") throw new CollaborationUnavailableError();
  settleCreation(draft, result, storage);
  void client.invalidateQueries({ queryKey: personalWorkKeys.issue(scope, draft.scope.issueId) });
  if (result.state === "available") void client.invalidateQueries({ queryKey: issueKeys.all(result.work_issue.workspace_id) });
  return result;
}

/** Mapping projections are private. Hide them immediately while authority refreshes. */
export function invalidatePersonalWorkQueries(client: QueryClient, scope: CollaborationScope) {
  const predicate = (query: { queryKey: readonly unknown[] }) => query.queryKey[0] === "collaboration" && query.queryKey[1] === scope.apiScope && query.queryKey[2] === scope.userId &&
    (query.queryKey[3] === "personal-work-source" || query.queryKey[5] === "personal-work");
  void client.cancelQueries({ predicate }, { revert: false });
  for (const query of client.getQueryCache().findAll({ predicate })) query.setState({ data: undefined, dataUpdatedAt: 0 });
  void client.invalidateQueries({ predicate });
}
