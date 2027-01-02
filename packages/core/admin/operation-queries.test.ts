// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { adminApiScope, type AdminScope } from "./queries";
import { submitAdminControl, findAdminControlOperation, hasPendingAdminControl, AdminControlUncertainError, adminOperationOptions } from "./operation-queries";
import { readAdminControlDraft, saveAdminControlDraft, removeAdminControlDraft } from "./operation-draft";
const state = vi.hoisted(() => ({ userId: "actor", session: "session", api: {
  getBaseUrl: () => "https://test.invalid", getSessionScope: (): string => state.session,
  changeAdminAlertSilence: vi.fn(),
  changeAdminAlertThresholds: vi.fn(), changeAdminInboxReview: vi.fn(), changeAdminAdmission: vi.fn(), cancelAdminExecution: vi.fn(), changeAdminAlert: vi.fn(), changeAdminCollaborationGate: vi.fn(), getAdminOperations: vi.fn(), getAdminOperation: vi.fn(),
} }));
vi.mock("../api", async original => ({ ...await original<typeof import("../api")>(), getApi: () => state.api }));
vi.mock("../auth", () => ({ useAuthStore: { getState: () => ({ user: { id: state.userId } }) } }));
vi.mock("./operation-draft", () => ({ readAdminControlDraft: vi.fn(() => null), saveAdminControlDraft: vi.fn(), removeAdminControlDraft: vi.fn() }));
const receipt = { id: "operation", organizationId: "organization", actorId: "actor", targetId: "target", kind: "task.cancel", state: "applied", confirmation: "pending", reconciliationState: "pending" };
const input = { id: "target", key: "original-key", action: "cancel" as const, body: { expectedExecutionFence: { runtimeId: null, dispatchedAt: null, targetVersion: "5" }, reason: "Operator request" } };
let scope: AdminScope;
beforeEach(() => { vi.resetAllMocks(); state.session = "session"; scope = { apiScope: adminApiScope(), userId: "actor", organizationId: "organization" }; });
describe("control submission and recovery", () => {
  it("recovers only the original handover receipt after a committed review conflict", async () => {
    const handoff = { id: input.id, key: input.key, action: "inbox" as const, body: { action: "handoff" as const, expectedReviewId: "review", expectedVersion: "7", reason: "Shift change" } };
    const failed = { ...receipt, kind: "operation.handoff", state: "failed", resultCode: "operation_review_conflict" };
    state.api.changeAdminInboxReview.mockRejectedValueOnce(new ApiError("Changed", 409, "Conflict", { code: "operation_review_conflict" }));
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [failed], scope: "organization" });
    await expect(submitAdminControl(scope, handoff)).resolves.toEqual(failed);
    expect(state.api.getAdminOperations).toHaveBeenCalledWith(input.key);
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [{ ...failed, kind: "operation.review" }], scope: "organization" });
    await expect(findAdminControlOperation(scope, handoff)).rejects.toThrow();
  });
  it("recovers the same alert disposition after a lost response using its action kind", async () => {
    const alertInput = { id: input.id, key: input.key, action: "alert" as const, body: { action: "acknowledge" as const, expectedVersion: "1", reason: "Investigating" } };
    state.api.changeAdminAlert.mockRejectedValueOnce(new TypeError("Lost response"));
    const operation = { ...receipt, kind: "alert.acknowledge", state: "succeeded" };
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [operation], scope: "organization" });
    await expect(submitAdminControl(scope, alertInput)).resolves.toEqual(operation);
    expect(state.api.changeAdminAlert).toHaveBeenCalledExactlyOnceWith(alertInput.id, alertInput.body, alertInput.key);
  });
  it("finds the durable failed receipt even for the first conflicting alert request", async () => {
    const alertInput = { id: input.id, key: input.key, action: "alert" as const, body: { action: "acknowledge" as const, expectedVersion: "1", reason: "Investigating" } };
    state.api.changeAdminAlert.mockRejectedValueOnce(new ApiError("Changed", 409, "Conflict", { code: "alert_version_conflict" }));
    const operation = { ...receipt, kind: "alert.acknowledge", state: "failed", confirmation: "not_required", reconciliationState: "complete" };
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [operation], scope: "organization" });
    await expect(submitAdminControl(scope, alertInput)).resolves.toEqual(operation);
    expect(state.api.getAdminOperations).toHaveBeenCalledWith(alertInput.key);
  });
  it("shows the committed refusal of a stale collaboration gate change instead of clearing its intent", async () => {
    const gateInput = { id: "organization", key: input.key, action: "collaboration_gate" as const, body: { action: "open_creation" as const, reason: "Pilot" } };
    state.api.changeAdminCollaborationGate.mockRejectedValueOnce(new ApiError("Changed", 409, "Conflict", { code: "collaboration_gate_conflict" }));
    const failed = { ...receipt, targetId: "organization", kind: "collaboration.gate", state: "failed", resultCode: "collaboration_gate_conflict", confirmation: "not_required", reconciliationState: "complete" };
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [failed], scope: "organization" });
    await expect(submitAdminControl(scope, gateInput)).resolves.toEqual(failed);
    expect(state.api.changeAdminCollaborationGate).toHaveBeenCalledExactlyOnceWith(gateInput.body, gateInput.key);
    expect(state.api.getAdminOperations).toHaveBeenCalledWith(gateInput.key);
  });
  it("recovers a collaboration gate change after a lost response and rejects another kind", async () => {
    const gateInput = { id: "organization", key: input.key, action: "collaboration_gate" as const, body: { action: "open_creation" as const, reason: "Pilot agents" } };
    const applied = { ...receipt, targetId: "organization", kind: "collaboration.gate", state: "succeeded" };
    state.api.changeAdminCollaborationGate.mockRejectedValueOnce(new TypeError("Lost response"));
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [applied], scope: "organization" });
    await expect(submitAdminControl(scope, gateInput)).resolves.toEqual(applied);
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [{ ...applied, kind: "installation.admission" }], scope: "organization" });
    await expect(findAdminControlOperation(scope, gateInput)).rejects.toThrow();
  });
  it("reconciles a malformed gate change response through the original key", async () => {
    const gateInput = { id: "organization", key: input.key, action: "collaboration_gate" as const, body: { action: "close_creation" as const, reason: "Pilot finished" } };
    const applied = { ...receipt, targetId: "organization", kind: "collaboration.gate", state: "succeeded" };
    state.api.changeAdminCollaborationGate.mockResolvedValueOnce(null);
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [applied], scope: "organization" });
    await expect(submitAdminControl(scope, gateInput)).resolves.toEqual(applied);
    expect(state.api.changeAdminCollaborationGate).toHaveBeenCalledTimes(1);
  });
  it("does not send a command when its original intent cannot be saved", async () => {
    vi.mocked(saveAdminControlDraft).mockImplementationOnce(() => { throw new Error("Storage unavailable"); });
    await expect(submitAdminControl(scope, input)).rejects.toThrow("Storage unavailable");
    expect(state.api.cancelAdminExecution).not.toHaveBeenCalled();
  });
  it("keeps an earlier uncertain intent after a generic conflict and empty lookup", async () => {
    vi.mocked(readAdminControlDraft).mockReturnValueOnce({ scope: { server: "", userId: "actor", organizationId: "organization" }, input, createdAt: 1 });
    state.api.cancelAdminExecution.mockRejectedValueOnce(new ApiError("Conflict", 409, "Conflict"));
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [], scope: "organization" });
    await expect(submitAdminControl(scope, input)).rejects.toEqual(new AdminControlUncertainError(input.key));
    expect(removeAdminControlDraft).not.toHaveBeenCalled();
  });
  it("permits rebasing only after a serialized obsolete admission version and an empty original-key lookup", async () => {
    const admission = { id: input.id, key: input.key, action: "admission" as const, body: { admission: "stopped" as const, expectedAdmissionVersion: "5", reason: "Original request" } };
    vi.mocked(readAdminControlDraft).mockReturnValueOnce({ scope: { server: "", userId: "actor", organizationId: "organization" }, input: admission, createdAt: 1 });
    const conflict = new ApiError("Stale admission", 409, "Conflict", { code: "admission_version_conflict" });
    state.api.changeAdminAdmission.mockRejectedValueOnce(conflict);
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [], scope: "organization" });
    await expect(submitAdminControl(scope, admission)).rejects.toBe(conflict);
    expect(state.api.getAdminOperations).toHaveBeenCalledWith(admission.key);
    expect(removeAdminControlDraft).toHaveBeenCalledWith(expect.objectContaining({ userId: "actor", organizationId: "organization" }), admission.id, admission.key);
  });
  it("does not retire obsolete admission intent when reconciliation is unavailable", async () => {
    const admission = { id: input.id, key: input.key, action: "admission" as const, body: { admission: "stopped" as const, expectedAdmissionVersion: "5", reason: "Original request" } };
    vi.mocked(readAdminControlDraft).mockReturnValueOnce({ scope: { server: "", userId: "actor", organizationId: "organization" }, input: admission, createdAt: 1 });
    state.api.changeAdminAdmission.mockRejectedValueOnce(new ApiError("Stale admission", 409, "Conflict", { code: "admission_version_conflict" }));
    state.api.getAdminOperations.mockRejectedValueOnce(new TypeError("Offline"));
    await expect(submitAdminControl(scope, admission)).rejects.toEqual(new AdminControlUncertainError(admission.key));
    expect(removeAdminControlDraft).not.toHaveBeenCalled();
  });
  it("recovers a durable failed cancellation receipt after a conflicting retry", async () => {
    vi.mocked(readAdminControlDraft).mockReturnValueOnce({ scope: { server: "", userId: "actor", organizationId: "organization" }, input, createdAt: 1 });
    state.api.cancelAdminExecution.mockRejectedValueOnce(new ApiError("Stale execution", 409, "Conflict", { code: "execution_fence_conflict" }));
    const failed = { ...receipt, state: "failed", confirmation: "not_required", reconciliationState: "complete", resultCode: "execution_fence_conflict" };
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [failed], scope: "organization" });
    await expect(submitAdminControl(scope, input)).resolves.toEqual(failed);
    expect(removeAdminControlDraft).toHaveBeenCalledWith(expect.objectContaining({ userId: "actor", organizationId: "organization" }), input.id, input.key);
    expect(state.api.cancelAdminExecution).toHaveBeenCalledTimes(1);
  });
  it("shows the durable failed receipt on an initial execution-fence rejection", async () => {
    state.api.cancelAdminExecution.mockRejectedValueOnce(new ApiError("Stale execution", 409, "Conflict", { code: "execution_fence_conflict" }));
    const failed = { ...receipt, state: "failed", confirmation: "not_required", reconciliationState: "complete", resultCode: "execution_fence_conflict" };
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [failed], scope: "organization" });
    await expect(submitAdminControl(scope, input)).resolves.toEqual(failed);
    expect(state.api.getAdminOperations).toHaveBeenCalledWith(input.key);
  });
  it("queries the original key after a lost response and does not repeat the write", async () => {
    state.api.cancelAdminExecution.mockRejectedValueOnce(new TypeError("Disconnected"));
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [receipt], scope: "organization" });
    await expect(submitAdminControl(scope, input)).resolves.toEqual(receipt);
    expect(state.api.cancelAdminExecution).toHaveBeenCalledTimes(1);
    expect(state.api.getAdminOperations).toHaveBeenCalledWith(input.key);
  });
  it("retains uncertainty after an empty lookup and retries exactly the original snapshot", async () => {
    state.api.cancelAdminExecution.mockResolvedValueOnce(null);
    state.api.getAdminOperations.mockResolvedValueOnce({ items: [], scope: "organization" });
    await expect(submitAdminControl(scope, input)).rejects.toEqual(new AdminControlUncertainError(input.key));
    state.api.cancelAdminExecution.mockResolvedValueOnce({ operation: receipt, target: { id: "target" } });
    await expect(submitAdminControl(scope, input)).resolves.toEqual(receipt);
    expect(state.api.cancelAdminExecution.mock.calls).toEqual([[input.id, input.body, input.key], [input.id, input.body, input.key]]);
  });
  it("rejects another actor, target, kind or organization during recovery", async () => {
    for (const patch of [{ actorId: "other" }, { targetId: "other" }, { kind: "user.disable" }, { organizationId: "other" }]) {
      state.api.getAdminOperations.mockResolvedValueOnce({ items: [{ ...receipt, ...patch }], scope: "organization" });
      await expect(findAdminControlOperation(scope, input)).rejects.toThrow();
    }
  });
  it("does not retry definite version conflicts or permission denials", async () => {
    for (const status of [403, 409]) {
      const error = new ApiError("Rejected", status, "Rejected");
      state.api.cancelAdminExecution.mockRejectedValueOnce(error);
      await expect(submitAdminControl(scope, input)).rejects.toBe(error);
    }
    expect(state.api.getAdminOperations).not.toHaveBeenCalled();
  });
  it("preserves a permission denial found during recovery for cache revocation", async () => {
    const denied = new ApiError("Denied", 403, "Forbidden");
    state.api.cancelAdminExecution.mockRejectedValueOnce(new TypeError("Disconnected"));
    state.api.getAdminOperations.mockRejectedValueOnce(denied);
    await expect(submitAdminControl(scope, input)).rejects.toBe(denied);
  });
  it("does not query or commit results into another session", async () => {
    state.api.cancelAdminExecution.mockImplementationOnce(async () => { state.session = "new"; return { operation: receipt, target: { id: "target" } }; });
    await expect(submitAdminControl(scope, input)).rejects.toThrow("session changed");
    expect(state.api.getAdminOperations).not.toHaveBeenCalled();
  });
  it("uses a scoped operation key without background polling", () => {
    const options = adminOperationOptions(scope, "operation");
    expect(options.queryKey).toEqual(["admin", scope.apiScope, "actor", "organization", "operation", { id: "operation" }]);
    expect(options.refetchIntervalInBackground).toBe(false);
    expect(options.retry).toBe(false);
  });
});

describe("per-installation batch admission", () => {
  const batch = { id: input.id, key: input.key, action: "batch_admission" as const, body: {
    admission: "stopped" as const, expectedAdmissionVersion: "5", reason: "Maintenance", batchItem: { actorId: "actor", group: "East" },
  } };
  const success = { ...receipt, targetKind: "installation", kind: "installation.admission", confirmation: "not_required",
    reconciliationState: "complete", state: "succeeded", resultCode: "admission_stopped", rootOperationId: null, ackDeadline: null,
    appliedAt: "2027-01-01T12:00:00Z", confirmedAt: "2027-01-01T12:00:00Z" };
  const failure = { ...success, state: "failed", resultCode: "admission_version_conflict", appliedAt: null, confirmedAt: null };

  it("admits only the current actor and refuses a pending or unreadable target during preview", async () => {
    expect(hasPendingAdminControl(scope, batch.id)).toBe(false);
    vi.mocked(readAdminControlDraft).mockReturnValueOnce({
      scope: { server: "", userId: "actor", organizationId: "organization" }, input: batch, createdAt: 1,
    });
    expect(hasPendingAdminControl(scope, batch.id)).toBe(true);
    vi.mocked(readAdminControlDraft).mockImplementationOnce(() => { throw new Error("Unavailable"); });
    expect(hasPendingAdminControl(scope, batch.id)).toBe(true);
    const foreign = { ...batch, body: { ...batch.body, batchItem: { actorId: "other", group: "East" } } };
    await expect(submitAdminControl(scope, foreign)).rejects.toThrow();
    expect(saveAdminControlDraft).not.toHaveBeenCalled();
    expect(state.api.changeAdminAdmission).not.toHaveBeenCalled();
  });
  it.each(["admission_version_conflict", "admission_group_changed", "installation_not_active"])(
    "recovers a durable %s receipt even on the first rejection", async code => {
      state.api.changeAdminAdmission.mockRejectedValueOnce(new ApiError("Changed", 409, "Conflict", { code }));
      const failed = { ...failure, resultCode: code };
      state.api.getAdminOperations.mockResolvedValueOnce({ scope: scope.organizationId, items: [failed] });
      await expect(submitAdminControl(scope, batch)).resolves.toEqual(failed);
      expect(state.api.changeAdminAdmission).toHaveBeenCalledExactlyOnceWith(batch.id, batch.body, batch.key);
      expect(state.api.getAdminOperations).toHaveBeenCalledExactlyOnceWith(batch.key);
      expect(removeAdminControlDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: "actor" }), batch.id, batch.key);
    });
  it.each([new ApiError("Changed", 409, "Conflict", { code: failure.resultCode }), new ApiError("Timed out", 408, "Request Timeout")])(
    "does not release an unconfirmed batch request after %s and an empty lookup", async error => {
      state.api.changeAdminAdmission.mockRejectedValueOnce(error);
      state.api.getAdminOperations.mockResolvedValueOnce({ scope: scope.organizationId, items: [] });
      await expect(submitAdminControl(scope, batch)).rejects.toEqual(new AdminControlUncertainError(batch.key));
      expect(removeAdminControlDraft).not.toHaveBeenCalled();
      expect(state.api.changeAdminAdmission).toHaveBeenCalledTimes(1);
    });
  it("uses the original operation even if the current policy has since changed", async () => {
    const target = { id: batch.id, admission: "accepting", admissionVersion: "7" };
    state.api.changeAdminAdmission.mockResolvedValueOnce({ operation: success, target });
    await expect(submitAdminControl(scope, batch)).resolves.toEqual(success);
    const resume = { ...batch, body: { ...batch.body, admission: "accepting" as const } };
    const resumed = { ...success, resultCode: "admission_accepting" };
    state.api.changeAdminAdmission.mockRejectedValueOnce(new TypeError("Disconnected"));
    state.api.getAdminOperations.mockResolvedValueOnce({ scope: scope.organizationId, items: [resumed] });
    await expect(submitAdminControl(scope, resume)).resolves.toEqual(resumed);
    expect(state.api.getAdminOperations).toHaveBeenCalledExactlyOnceWith(batch.key);
  });
  it("keeps the same batch context and key across a lost response, empty lookup and explicit replay", async () => {
    state.api.changeAdminAdmission.mockRejectedValueOnce(new TypeError("Connection lost"));
    state.api.getAdminOperations.mockResolvedValueOnce({ scope: scope.organizationId, items: [] });
    await expect(submitAdminControl(scope, batch)).rejects.toEqual(new AdminControlUncertainError(batch.key));
    expect(removeAdminControlDraft).not.toHaveBeenCalled();
    vi.mocked(readAdminControlDraft).mockReturnValueOnce({
      scope: { server: "", userId: "actor", organizationId: "organization" }, input: batch, createdAt: 1,
    });
    state.api.changeAdminAdmission.mockResolvedValueOnce({ operation: success, target: { id: batch.id } });
    await expect(submitAdminControl(scope, batch)).resolves.toEqual(success);
    expect(state.api.changeAdminAdmission.mock.calls).toEqual([[batch.id, batch.body, batch.key], [batch.id, batch.body, batch.key]]);
    expect(removeAdminControlDraft).toHaveBeenCalledExactlyOnceWith(expect.anything(), batch.id, batch.key);
  });
  it("keeps the original key for contradictory responses and never promotes unverified failures", async () => {
    for (const operation of [
      { ...success, actorId: "other" }, { ...success, organizationId: "other" }, { ...success, targetKind: "task" },
      { ...success, targetId: "other" }, { ...success, kind: "task.cancel" }, { ...success, resultCode: "admission_accepting" },
      { ...success, state: "unknown" }, { ...success, confirmation: "pending" }, { ...success, reconciliationState: "unknown" },
      { ...success, rootOperationId: "root" }, { ...failure, resultCode: "new_conflict" }, { ...failure, state: "succeeded" },
      { ...failure, appliedAt: success.appliedAt }, { ...failure, confirmedAt: success.confirmedAt },
    ]) {
      state.api.changeAdminAdmission.mockResolvedValueOnce({ operation, target: { id: batch.id } });
      state.api.getAdminOperations.mockResolvedValueOnce({ scope: scope.organizationId, items: [operation] });
      await expect(submitAdminControl(scope, batch)).rejects.toEqual(new AdminControlUncertainError(batch.key));
    }
    expect(removeAdminControlDraft).not.toHaveBeenCalled();
  });
  it("never retries a batch item as a single request if an older server rejects the extra field", async () => {
    const error = new ApiError("Bad request", 400, "Bad Request", { code: "invalid_request" });
    state.api.changeAdminAdmission.mockRejectedValueOnce(error);
    await expect(submitAdminControl(scope, batch)).rejects.toBe(error);
    expect(state.api.changeAdminAdmission).toHaveBeenCalledExactlyOnceWith(batch.id, batch.body, batch.key);
    expect(state.api.getAdminOperations).not.toHaveBeenCalled();
  });
});

it("keeps an uncertain early release until its original key returns the matching receipt", async () => {
  const release = { id: "organization", key: input.key, action: "alert_silence" as const, body: {
    rule: "run_timeout" as const, expectedVersion: "2", durationMinutes: 0, reason: "Maintenance finished",
  } };
  const cleared = { ...receipt, targetKind: release.action, targetId: release.id, kind: "alert.silence",
    state: "succeeded", resultCode: "alert_silence_cleared", confirmation: "not_required", reconciliationState: "complete" };
  state.api.changeAdminAlertSilence.mockRejectedValueOnce(new TypeError("Lost response"));
  state.api.getAdminOperations.mockResolvedValueOnce({ scope: release.id, items: [{ ...cleared, resultCode: "alert_silenced" }] });
  await expect(submitAdminControl(scope, release)).rejects.toEqual(new AdminControlUncertainError(release.key));
  expect(removeAdminControlDraft).not.toHaveBeenCalled();

  state.api.getAdminOperations.mockResolvedValueOnce({ scope: release.id, items: [cleared] });
  await expect(findAdminControlOperation(scope, release)).resolves.toEqual(cleared);
  expect(state.api.getAdminOperations.mock.calls).toEqual([[release.key], [release.key]]);
  expect(state.api.changeAdminAlertSilence).toHaveBeenCalledExactlyOnceWith(release.id, release.body, release.key);
  expect(removeAdminControlDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ namespace: release.action }), release.id, release.key);
});

it("recovers a failed silence edit under the original key, never from another control or scope", async () => {
  const change = { id: "organization", key: input.key, action: "alert_silence" as const, body: {
    rule: "queue_timeout" as const, expectedVersion: "1", durationMinutes: 60, reason: "Maintenance",
  } };
  const failed = { ...receipt, targetKind: "alert_silence", targetId: change.id, kind: "alert.silence",
    state: "failed", resultCode: "alert_silence_conflict", confirmation: "not_required", reconciliationState: "complete" };
  state.api.changeAdminAlertSilence.mockRejectedValueOnce(new ApiError("Changed", 409, "Conflict", { code: failed.resultCode }));
  state.api.getAdminOperations.mockResolvedValueOnce({ scope: change.id, items: [failed] });
  await expect(submitAdminControl(scope, change)).resolves.toEqual(failed);
  expect(saveAdminControlDraft).toHaveBeenCalledWith(expect.objectContaining({ namespace: change.action }), change);
  expect(state.api.changeAdminAlertSilence).toHaveBeenCalledExactlyOnceWith(change.id, change.body, input.key);
  expect(state.api.getAdminOperations).toHaveBeenCalledWith(input.key);
  expect(removeAdminControlDraft).toHaveBeenCalledWith(expect.objectContaining({ namespace: change.action }), change.id, change.key);
  for (const patch of [{ kind: "alert.thresholds" }, { targetKind: "alert_thresholds" }, { targetId: "other" },
    { state: "succeeded", resultCode: "alert_silence_cleared" }]) {
    state.api.getAdminOperations.mockResolvedValueOnce({ scope: change.id, items: [{ ...failed, ...patch }] });
    await expect(findAdminControlOperation(scope, change)).rejects.toThrow();
  }
  await expect(submitAdminControl(scope, { ...change, id: "foreign" })).rejects.toThrow();
  expect(state.api.changeAdminAlertSilence).toHaveBeenCalledTimes(1);
});

it("reconciles a stale threshold edit under its original key and rejects a gate receipt for the same organization", async () => {
  const change = { id: "organization", key: input.key, action: "alert_thresholds" as const, body: {
    expectedVersion: "1", queueMinutes: 4, runMinutes: 90, reason: "Adjust",
  } };
  const failed = { ...receipt, targetKind: "alert_thresholds", targetId: change.id, kind: "alert.thresholds",
    state: "failed", resultCode: "alert_thresholds_conflict", confirmation: "not_required", reconciliationState: "complete" };
  state.api.changeAdminAlertThresholds.mockRejectedValueOnce(new ApiError("Changed", 409, "Conflict", { code: failed.resultCode }));
  state.api.getAdminOperations.mockResolvedValueOnce({ scope: change.id, items: [failed] });
  await expect(submitAdminControl(scope, change)).resolves.toEqual(failed);
  expect(state.api.changeAdminAlertThresholds).toHaveBeenCalledExactlyOnceWith(change.id, change.body, input.key);
  expect(state.api.getAdminOperations).toHaveBeenCalledWith(input.key);
  state.api.getAdminOperations.mockResolvedValueOnce({ scope: change.id, items: [{ ...failed, kind: "collaboration.gate" }] });
  await expect(findAdminControlOperation(scope, change)).rejects.toThrow();
  await expect(submitAdminControl(scope, { ...change, id: "foreign" })).rejects.toThrow();
  expect(state.api.changeAdminAlertThresholds).toHaveBeenCalledTimes(1);
});
