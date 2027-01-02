// @vitest-environment jsdom
import { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adminApiScope, adminKeys } from "./queries";
import { adminAlertOptions } from "./observability-queries";
import { AdminControlStoppedError, useAdminControlMutation, useAdminOperation } from "./operation-queries";
import { useAdminUserMutation, useAdminUser } from "./user-queries";

const api = vi.hoisted(() => ({
  getBaseUrl: () => "https://example.invalid", getSessionScope: () => "session",
  changeAdminAlertSilence: vi.fn(), changeAdminAdmission: vi.fn(),
  changeAdminAlertThresholds: vi.fn(), getAdminAlert: vi.fn(), changeAdminAlert: vi.fn(), getAdminOperation: vi.fn(),
  getAdminUser: vi.fn(), changeAdminAccount: vi.fn(),
}));
vi.mock("../api", async original => ({ ...await original<typeof import("../api")>(), getApi: () => api }));
vi.mock("../auth", () => ({ useAuthStore: { getState: () => ({ user: { id: "actor" } }) } }));
vi.mock("./operation-draft", () => ({ readAdminControlDraft: vi.fn(() => null), saveAdminControlDraft: vi.fn(), removeAdminControlDraft: vi.fn() }));

const scope = { apiScope: adminApiScope(), userId: "actor", organizationId: "org" };
const receipt = { id: "op", actorId: scope.userId, organizationId: scope.organizationId, targetId: "target", state: "succeeded", kind: "alert.acknowledge" };
let client: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
beforeEach(() => { vi.clearAllMocks(); client = new QueryClient(); });
afterEach(() => { cleanup(); client.clear(); });

it("does not run paused or stopped batch commands after reconnect", async () => {
  const canSend = vi.fn(() => true);
  const { result } = renderHook(() => useAdminControlMutation(scope, { batch: true, canSend }), { wrapper });
  const input = { id: receipt.targetId, key: "request", action: "batch_admission" as const, body: {
    admission: "stopped" as const, expectedAdmissionVersion: "1", reason: "Maintenance", batchItem: { actorId: scope.userId, group: "A" },
  } };
  try {
    onlineManager.setOnline(false);
    await act(async () => {
      const offline = result.current.mutateAsync(input).catch(error => error);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(client.getMutationCache().getAll()[0]?.state.isPaused).toBe(false);
      onlineManager.setOnline(true);
      expect(await offline).toBeInstanceOf(AdminControlStoppedError);
      const stopped = result.current.mutateAsync(input);
      canSend.mockReturnValue(false);
      await expect(stopped).rejects.toBeInstanceOf(AdminControlStoppedError);
    });
    expect(api.changeAdminAdmission).not.toHaveBeenCalled();
  } finally {
    onlineManager.setOnline(true);
  }
});

it("uses the successful alert receipt and sends only the form's single target refresh", async () => {
  const target = { id: receipt.targetId, organizationId: scope.organizationId };
  api.getAdminAlert.mockResolvedValue(target);
  api.changeAdminAlert.mockResolvedValue({ target, operation: receipt });
  const { result } = renderHook(() => ({
    alert: useQuery(adminAlertOptions(scope, target.id)), mutation: useAdminControlMutation(scope),
  }), { wrapper });
  await waitFor(() => expect(result.current.alert.isSuccess).toBe(true));
  const operation = await act(async () => {
    const saved = await result.current.mutation.mutateAsync({
      id: target.id, key: "request", action: "alert", body: { action: "acknowledge", expectedVersion: "1", reason: "Review" },
    });
    await result.current.alert.refetch();
    return saved;
  });
  const status = renderHook(() => useAdminOperation(scope, operation.id, operation), { wrapper });
  expect(status.result.current.data).toEqual(receipt);
  expect(api.getAdminAlert).toHaveBeenCalledTimes(2);
  expect(api.getAdminOperation).not.toHaveBeenCalled();
});

it("refreshes the changed account without touching a different account, organization or actor identity", async () => {
  api.getAdminUser.mockImplementation((id: string) => Promise.resolve({ user: { id }, scope: "org" }));
  api.changeAdminAccount.mockResolvedValue({ ...receipt, kind: "user.disable", state: "applied" });
  const identity = adminKeys.me({ ...scope, organizationId: null });
  const other = adminKeys.resource({ ...scope, organizationId: "other" }, "users");
  client.setQueryData(identity, {});
  client.setQueryData(other, {});
  const { result } = renderHook(() => ({
    target: useAdminUser(scope, "target"), other: useAdminUser(scope, "another"), mutation: useAdminUserMutation(scope),
  }), { wrapper });
  await waitFor(() => expect(result.current.target.isSuccess && result.current.other.isSuccess).toBe(true));
  await act(async () => {
    await result.current.mutation.mutateAsync({
      id: "target", key: "request", action: "disable", body: { expectedAuthVersion: 1, password: "test-only", reason: "Review" },
    });
  });
  expect(api.getAdminUser.mock.calls.map(([id]) => id)).toEqual(["target", "another", "target"]);
  expect(client.getQueryState(identity)?.isInvalidated).toBe(false);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});

it("invalidates delivery history and audit without changing alert evidence after a silence", async () => {
  const target = { id: scope.organizationId };
  api.changeAdminAlertSilence.mockResolvedValue({ target, operation: {
    ...receipt, targetId: target.id, targetKind: "alert_silence", kind: "alert.silence", resultCode: "alert_silenced",
  } });
  const affected = ["alert-deliveries", "audit", "operation-inbox"].map(key =>
    adminKeys.resource(scope, key, { query: "filter=active" }));
  const untouched = [adminKeys.resource({ ...scope, organizationId: "other" }, "alert-deliveries"), adminKeys.resource(scope, "alerts")];
  for (const key of [...affected, ...untouched]) client.setQueryData(key, {});
  const { result } = renderHook(() => useAdminControlMutation(scope), { wrapper });
  await act(async () => {
    await result.current.mutateAsync({ id: target.id, action: "alert_silence", key: "request",
      body: { rule: "queue_timeout", durationMinutes: 30, reason: "Maintenance", expectedVersion: "2" } });
  });
  for (const key of affected) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of untouched) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});

it("invalidates the affected filtered views only for this organization after threshold updates", async () => {
  const target = { id: scope.organizationId };
  api.changeAdminAlertThresholds.mockResolvedValue({ target, operation: {
    ...receipt, targetId: target.id, targetKind: "alert_thresholds", kind: "alert.thresholds",
  } });
  const affected = ["tasks", "overview", "audit", "health", "alerts", "operation-inbox"].map(key =>
    adminKeys.resource(scope, key, { query: "filter=active" }));
  const untouched = [adminKeys.resource({ ...scope, organizationId: "other" }, "tasks"), adminKeys.me(scope)];
  for (const key of [...affected, ...untouched]) client.setQueryData(key, {});
  const { result } = renderHook(() => useAdminControlMutation(scope), { wrapper });
  await act(async () => {
    await result.current.mutateAsync({ id: target.id, action: "alert_thresholds", key: "request",
      body: { queueMinutes: 7, runMinutes: 49, reason: "Peak hours", expectedVersion: "2" } });
  });
  for (const key of affected) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of untouched) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
});
