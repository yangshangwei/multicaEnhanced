"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { onlineManager, type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, errorCode, getApi } from "../api";
import { useAuthStore } from "../auth";
import { adminApiScope, adminKeys, AdminUnsupportedError, type AdminScope } from "./queries";
import { operationNeedsPolling, type AdminOperation } from "./operation-schema";
import type { AdminAdmissionChange, AdminBatchAdmissionChange, AdminCollaborationGateChange, AdminExecutionCancellation } from "./control-schema";
import type { InboxReviewChange } from "./operation-inbox-schema";
import type { AdminAlertThresholdChange } from "./alert-threshold-schema";
import type { AdminAlertSilenceChange } from "./alert-silence-schema";
import type { AdminAlertChange } from "./alert-schema";
import { readAdminControlDraft, saveAdminControlDraft, removeAdminControlDraft, type AdminControlDraftScope, type AdminControlDraft } from "./operation-draft";

export type AdminControlInput = { id: string; key: string } & (
  { action: "admission"; body: AdminAdmissionChange } |
  { action: "batch_admission"; body: AdminBatchAdmissionChange } |
  { action: "cancel"; body: AdminExecutionCancellation } |
  { action: "inbox"; body: InboxReviewChange } |
  { action: "alert_thresholds"; body: AdminAlertThresholdChange } |
  { action: "alert_silence"; body: AdminAlertSilenceChange } |
  { action: "alert"; body: AdminAlertChange } |
  { action: "collaboration_gate"; body: AdminCollaborationGateChange }
);
export class AdminControlStoppedError extends Error {
  constructor() {
    super("The batch request was stopped before submission");
    this.name = "AdminControlStoppedError";
  }
}
export class AdminControlUncertainError extends Error {
  constructor(readonly idempotencyKey: string) {
    super("The operation outcome is uncertain; query or retry the original request");
    this.name = "AdminControlUncertainError";
  }
}
function assertScope(scope: AdminScope) {
  if (scope.apiScope !== adminApiScope() || scope.userId !== useAuthStore.getState().user?.id) throw new Error("Admin session changed");
}
function isAlertSetting(action?: AdminControlInput["action"]) {
  return action === "alert_thresholds" || action === "alert_silence";
}
function draftScope(scope: AdminScope, action?: AdminControlInput["action"]): AdminControlDraftScope {
  assertScope(scope);
  if (!scope.organizationId) throw new AdminUnsupportedError();
  return { server: getApi().getBaseUrl(), userId: scope.userId, organizationId: scope.organizationId, namespace: isAlertSetting(action) ? action : undefined };
}
export function hasPendingAdminControl(scope: AdminScope, id: string): boolean {
  try { return readAdminControlDraft(draftScope(scope), id) !== null; }
  catch { return true; }
}
function clearDeterminedDraft(scope: AdminScope, input: AdminControlInput) {
  // A storage cleanup failure cannot make a durable receipt uncertain again.
  // On the next mount the retained original key will resolve to this receipt.
  try { removeAdminControlDraft(draftScope(scope, input.action), input.id, input.key); return true; }
  catch { return false; }
}
function operationKind(input: AdminControlInput): string {
  switch (input.action) {
    case "alert_thresholds": return "alert.thresholds";
    case "alert_silence": return "alert.silence";
    case "cancel": return "task.cancel";
    case "inbox": return `operation.${input.body.action}`;
    case "alert": return `alert.${input.body.action}`;
    case "collaboration_gate": return "collaboration.gate";
    default: return "installation.admission";
  }
}
const batchAdmissionConflicts = ["admission_version_conflict", "admission_group_changed", "installation_not_active"];

function matches(scope: AdminScope, input: AdminControlInput, operation: AdminOperation): boolean {
  if (input.action === "batch_admission") {
    // The current policy can change after a commit. Match the original receipt
    // before retiring the draft or admitting an item for a new attempt.
    if (operation.targetKind !== "installation" || operation.confirmation !== "not_required" ||
        operation.reconciliationState !== "complete" || operation.rootOperationId !== null || operation.ackDeadline !== null ||
        input.body.batchItem.actorId !== scope.userId) return false;
    const succeeded = operation.state === "succeeded" && operation.resultCode === `admission_${input.body.admission}` &&
      operation.appliedAt && operation.confirmedAt;
    const failed = operation.state === "failed" && batchAdmissionConflicts.includes(operation.resultCode) &&
      operation.appliedAt === null && operation.confirmedAt === null;
    if (!succeeded && !failed) return false;
  }
  if (input.action === "alert_silence") {
    // Starting and clearing a silence share an operation kind and organization target.
    const expected = input.body.durationMinutes === 0 ? "alert_silence_cleared" : "alert_silenced";
    if (!(operation.state === "succeeded" && operation.resultCode === expected ||
        operation.state === "failed" && operation.resultCode === "alert_silence_conflict")) return false;
  }
  return operation.organizationId === scope.organizationId && operation.actorId === scope.userId && operation.targetId === input.id &&
    operation.kind === operationKind(input) &&
    (!isAlertSetting(input.action) || (input.id === scope.organizationId && operation.targetKind === input.action));
}
function sendAdminControl(input: AdminControlInput) {
  switch (input.action) {
    case "alert_thresholds": return getApi().changeAdminAlertThresholds(input.id, input.body, input.key);
    case "alert_silence": return getApi().changeAdminAlertSilence(input.id, input.body, input.key);
    case "inbox": return getApi().changeAdminInboxReview(input.id, input.body, input.key);
    case "alert": return getApi().changeAdminAlert(input.id, input.body, input.key);
    case "cancel": return getApi().cancelAdminExecution(input.id, input.body, input.key);
    case "collaboration_gate": return getApi().changeAdminCollaborationGate(input.body, input.key);
    default: return getApi().changeAdminAdmission(input.id, input.body, input.key);
  }
}
export async function findAdminControlOperation(scope: AdminScope, input: AdminControlInput): Promise<AdminOperation | null> {
  assertScope(scope);
  const result = await getApi().getAdminOperations(input.key);
  assertScope(scope);
  if (!result || result.scope !== scope.organizationId || result.items.some(operation => !matches(scope, input, operation))) throw new AdminUnsupportedError();
  const operation = result.items[0] ?? null;
  if (operation) clearDeterminedDraft(scope, input);
  return operation;
}
export async function submitAdminControl(scope: AdminScope, input: AdminControlInput, canSend?: () => boolean): Promise<AdminOperation> {
  assertScope(scope);
  if (input.action === "batch_admission" &&
      (input.body.batchItem.actorId !== scope.userId || !onlineManager.isOnline() || canSend?.() === false)) {
    throw new AdminControlStoppedError();
  }
  if (isAlertSetting(input.action) && scope.organizationId !== input.id) throw new AdminUnsupportedError();
  const persistentScope = draftScope(scope, input.action);
  const existing = readAdminControlDraft(persistentScope, input.id);
  saveAdminControlDraft(persistentScope, input);
  try {
    const result = await sendAdminControl(input);
    assertScope(scope);
    if (!result || result.target.id !== input.id || !matches(scope, input, result.operation)) throw new AdminUnsupportedError();
    clearDeterminedDraft(scope, input);
    return result.operation;
  } catch (error) {
    assertScope(scope);
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      // These refusals commit a failed receipt under the original key.
      const hasFailedReceipt = error.status === 409 && (input.action === "cancel" && errorCode(error) === "execution_fence_conflict" || input.action === "alert" && ["alert_version_conflict", "alert_state_conflict", "alert_assignee_unavailable", "alert_resolution_invalid"].includes(errorCode(error) ?? "") ||
        input.action === "batch_admission" && batchAdmissionConflicts.includes(errorCode(error) ?? "") ||
        input.action === "alert_thresholds" && errorCode(error) === "alert_thresholds_conflict" ||
        input.action === "alert_silence" && errorCode(error) === "alert_silence_conflict" ||
        input.action === "inbox" && errorCode(error) === "operation_review_conflict" ||
        input.action === "collaboration_gate" && errorCode(error) === "collaboration_gate_conflict");
      // A proxy timeout or disconnected client cannot prove the write failed.
      const interrupted = input.action === "batch_admission" && (error.status === 408 || error.status === 499);
      if (!existing && !hasFailedReceipt && !interrupted) { clearDeterminedDraft(scope, input); throw error; }
      if ([401, 403].includes(error.status)) throw error;
    }
    let lookupEmpty = false;
    try {
      const operation = await findAdminControlOperation(scope, input);
      if (operation) return operation;
      lookupEmpty = true;
    } catch (lookupError) {
      assertScope(scope);
      if (lookupError instanceof ApiError && [401, 403].includes(lookupError.status)) throw lookupError;
    }
    // The admission handler serializes same-actor key lookup before checking
    // its monotonic version. This exact rejection makes the old policy write
    // impossible, even if its original HTTP request arrives later. Execution
    // fence or generic conflicts do not provide that guarantee.
    if (lookupEmpty && input.action === "admission" && error instanceof ApiError && error.status === 409 &&
        errorCode(error) === "admission_version_conflict" && clearDeterminedDraft(scope, input)) throw error;
    throw new AdminControlUncertainError(input.key);
  }
}
export function useAdminControlDraft(scope: AdminScope, id: string, namespace?: AdminControlDraftScope["namespace"]) {
  const { apiScope, userId, organizationId } = scope;
  const identity = JSON.stringify([apiScope, userId, organizationId, id, namespace]);
  const [state, setState] = useState<{ identity: string; draft: AdminControlDraft | null; error: boolean } | null>(null);
  const reload = useCallback(() => {
    try { setState({ identity, draft: readAdminControlDraft(draftScope({ apiScope, userId, organizationId }, namespace), id), error: false }); }
    catch { setState({ identity, draft: null, error: true }); }
  }, [identity, apiScope, userId, organizationId, id, namespace]);
  useEffect(reload, [reload]);
  return { loading: state?.identity !== identity, draft: state?.identity === identity ? state.draft : null, error: state?.identity === identity && state.error, reload };
}
export function adminOperationOptions(scope: AdminScope, id: string) {
  return queryOptions({
    queryKey: adminKeys.resource(scope, "operation", { id }),
    queryFn: async ({ signal }) => {
      assertScope(scope);
      const result = await getApi().getAdminOperation(id, { signal });
      assertScope(scope);
      if (!result || result.id !== id || result.organizationId !== scope.organizationId) throw new AdminUnsupportedError();
      return result;
    },
    retry: false, staleTime: 0, gcTime: 0,
    refetchIntervalInBackground: false, refetchOnWindowFocus: false,
  });
}
export function useAdminOperation(scope: AdminScope, id: string, initialData?: AdminOperation) {
  const startedAt = useRef(Date.now());
  return useQuery({
    ...adminOperationOptions(scope, id), initialData,
    refetchOnMount: !initialData,
    enabled: !!scope.organizationId && !!scope.userId && !!id,
    refetchInterval: query => query.state.error || !query.state.data || !operationNeedsPolling(query.state.data, Date.now() - startedAt.current) ? false : 2_000,
  });
}
function refreshAlertSettingProjections(client: QueryClient, scope: AdminScope, operation: AdminOperation | null) {
  if (operation?.kind !== "alert.thresholds" && operation?.kind !== "alert.silence") return;
  assertScope(scope);
  // The form refreshes settings. All filtered views share these scoped prefixes.
  const affected = operation.kind === "alert.silence" ? ["alert-deliveries"] : ["overview", "tasks", "alerts", "health"];
  for (const resource of [...affected, "audit", "operation-inbox"]) {
    void client.invalidateQueries({ queryKey: adminKeys.resource(scope, resource) });
  }
}

export function useAdminControlMutation(scope: AdminScope, options?: { batch?: boolean; canSend?: () => boolean }) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: adminKeys.resource(scope, "control-action"),
    // An offline mutation would otherwise wait for reconnect and resume after
    // the operator has left. Check the current batch inside the mutation instead.
    ...(options?.batch && { networkMode: "always" as const }),
    mutationFn: (input: AdminControlInput) => submitAdminControl(scope, input, options?.canSend),
    retry: false, gcTime: 0,
    onSuccess: operation => {
      assertScope(scope);
      client.setQueryData(adminOperationOptions(scope, operation.id).queryKey, operation);
      refreshAlertSettingProjections(client, scope, operation);
      // The owning form refreshes its target exactly once, including lookup recovery.
    },
  });
}
export function useAdminControlLookup(scope: AdminScope) {
  const client = useQueryClient();
  return useMutation({
    onSuccess: operation => refreshAlertSettingProjections(client, scope, operation),
    mutationKey: adminKeys.resource(scope, "control-lookup"),
    mutationFn: (input: AdminControlInput) => findAdminControlOperation(scope, input),
    retry: false, gcTime: 0,
  });
}
