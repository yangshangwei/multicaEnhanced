// @vitest-environment node
import { beforeEach, expect, it } from "vitest";
import { clearWorkspaceStorage } from "../platform/storage-cleanup";
import type { StorageAdapter } from "../types/storage";
import { configureAdminControlStorage, readAdminControlDraft, saveAdminControlDraft, removeAdminControlDraft, AdminControlDraftError } from "./operation-draft";
const id = "11111111-1111-4111-8111-111111111111";
const key = "22222222-2222-4222-8222-222222222222";
const scope = { server: "https://server.test", userId: id, organizationId: id };
const input = { id, key, action: "cancel" as const, body: { expectedExecutionFence: { runtimeId: null, dispatchedAt: null, targetVersion: "5" }, reason: "Operator request" } };
let values: Map<string, string>;
let storage: StorageAdapter;
beforeEach(() => { values = new Map(); storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); }, keys: () => [...values.keys()] }; configureAdminControlStorage(storage); });
it("retains an unresolved administrative request when an unrelated workspace is removed", () => {
  saveAdminControlDraft(scope, input);
  clearWorkspaceStorage(storage, "unrelated");
  expect(readAdminControlDraft(scope, id)?.input).toEqual(input);
});
it("does not lose interleaved tab saves for different or identical targets", () => {
  for (const otherId of [key, id]) {
    values.clear();
    const other = { ...input, id: otherId, key: id };
    let interleaved = false;
    storage.setItem = (storageKey, value) => {
      if (!interleaved) { interleaved = true; saveAdminControlDraft(scope, other); }
      values.set(storageKey, value);
    };
    saveAdminControlDraft(scope, input);
    if (otherId !== id) {
      expect(readAdminControlDraft(scope, otherId)?.input).toEqual(other);
      expect(readAdminControlDraft(scope, id)?.input).toEqual(input);
    } else {
      const first = readAdminControlDraft(scope, id)!;
      removeAdminControlDraft(scope, id, first.input.key);
      const second = readAdminControlDraft(scope, id)!;
      expect(new Set([first.input.key, second.input.key])).toEqual(new Set([input.key, other.key]));
    }
  }
});
it("recovers the original non-secret request across remount and isolates server, actor and organization", () => {
  saveAdminControlDraft(scope, input);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(input);
  for (const other of [{ ...scope, server: "other" }, { ...scope, userId: key }, { ...scope, organizationId: key }]) expect(readAdminControlDraft(other, id)).toBeNull();
  expect([...values.values()].join("")).not.toContain("password");
});
it("prevents replacing an unresolved original intent and removes only the matching key", () => {
  saveAdminControlDraft(scope, input);
  expect(() => saveAdminControlDraft(scope, { ...input, key: id })).toThrow(AdminControlDraftError);
  removeAdminControlDraft(scope, id, id);
  expect(readAdminControlDraft(scope, id)).not.toBeNull();
  removeAdminControlDraft(scope, id, key);
  expect(readAdminControlDraft(scope, id)).toBeNull();
});
it("keeps the exact batch context for restoration and mutually excludes pending single and batch requests", () => {
  const body = { admission: "stopped" as const, expectedAdmissionVersion: "9007199254740993", reason: "Maintenance" };
  const single = { id, key: id, action: "admission" as const, body };
  const batch = { id, key, action: "batch_admission" as const, body: { ...body, batchItem: { actorId: id, group: "  East  " } } };
  saveAdminControlDraft(scope, batch);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(batch);
  expect(() => saveAdminControlDraft(scope, single)).toThrow(AdminControlDraftError);
  expect(() => saveAdminControlDraft(scope, { ...batch, body: { ...body, batchItem: { actorId: id, group: "" } } })).toThrow(AdminControlDraftError);
  removeAdminControlDraft(scope, id, key);
  saveAdminControlDraft(scope, single);
  expect(() => saveAdminControlDraft(scope, batch)).toThrow(AdminControlDraftError);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(single);
});
it("rejects foreign actors, malformed groups and invalid reasons before saving a batch request", () => {
  const batch = { id, key, action: "batch_admission" as const };
  const body = { admission: "accepting" as const, expectedAdmissionVersion: "1", reason: "Resume", batchItem: { actorId: id, group: "" } };
  for (const patch of [{ batchItem: { actorId: key, group: "" } }, { batchItem: { actorId: id, group: "a\0b" } },
    { batchItem: { actorId: id, group: "组".repeat(43) } }, { reason: "一".repeat(334) }]) {
    expect(() => saveAdminControlDraft(scope, { ...batch, body: { ...body, ...patch } })).toThrow(AdminControlDraftError);
  }
  expect(values.size).toBe(0);
  saveAdminControlDraft(scope, { ...batch, body });
  expect(readAdminControlDraft(scope, id)?.input.body).toEqual(body);
});
it("fails closed when original requests cannot be preserved or storage is malformed", () => {
  configureAdminControlStorage({ getItem: () => null, setItem: () => { throw new Error("Full"); }, removeItem: () => {}, keys: () => [] });
  expect(() => saveAdminControlDraft(scope, input)).toThrow(AdminControlDraftError);
  configureAdminControlStorage(storage);
  saveAdminControlDraft(scope, input);
  for (const key of values.keys()) values.set(key, "not-json");
  expect(() => readAdminControlDraft(scope, id)).toThrow(AdminControlDraftError);
});
it("does not write if the adapter cannot enumerate independently persisted requests", () => {
  configureAdminControlStorage({ getItem: storage.getItem, setItem: storage.setItem, removeItem: storage.removeItem });
  expect(() => saveAdminControlDraft(scope, input)).toThrow(AdminControlDraftError);
  expect(values.size).toBe(0);
});
it("preserves exact nonsecret alert disposition and owner across refresh", () => {
  const alert = { id, key, action: "alert" as const, body: { action: "close" as const, expectedVersion: "7", resolutionCode: "retry_succeeded" as const, relatedTaskId: id, reason: "Verified retry" } };
  saveAdminControlDraft(scope, alert);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(alert);
});
it("restores a pending creation gate change and refuses malformed gate intents", () => {
  const gate = { id, key, action: "collaboration_gate" as const, body: { action: "open_creation" as const, reason: "Pilot agents" } };
  saveAdminControlDraft(scope, gate);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(gate);
  removeAdminControlDraft(scope, id, key);
  for (const body of [{ action: "close_execution", reason: "Not offered" }, { action: "open_execution", reason: "No epoch" }, { action: "open_creation", expectedExecutionEpoch: "8", reason: "Unrelated epoch" }]) {
    expect(() => saveAdminControlDraft(scope, { ...gate, body } as unknown as typeof gate)).toThrow(AdminControlDraftError);
  }
  expect(values.size).toBe(0);
});

it("retains both the root version and review ID when handing off across reloads", () => {
  const handoff = { id, key, action: "inbox" as const, body: { action: "handoff" as const, expectedVersion: "7", expectedReviewId: key, reason: "Awaiting acknowledgement" } };
  saveAdminControlDraft(scope, handoff);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(handoff);
});

it("isolates silence, threshold and collaboration intents addressed to the same organization", () => {
  const gate = { id, key, action: "collaboration_gate" as const, body: { action: "open_creation" as const, reason: "Pilot" } };
  const change = { id, key: id, action: "alert_thresholds" as const, body: { expectedVersion: "3", queueMinutes: 4, runMinutes: 30, reason: "Adjust" } };
  const thresholds = { ...scope, namespace: "alert_thresholds" as const };
  const silences = { ...scope, namespace: "alert_silence" as const };
  const silence = { id, key, action: "alert_silence" as const,
    body: { rule: "run_timeout" as const, expectedVersion: "3", durationMinutes: 60, reason: "Maintenance" } };
  saveAdminControlDraft(scope, gate);
  saveAdminControlDraft(thresholds, change);
  saveAdminControlDraft(silences, silence);
  expect(() => saveAdminControlDraft(silences, { ...silence, body: { ...silence.body, rule: "execution_failed" } })).toThrow(AdminControlDraftError);
  expect(() => saveAdminControlDraft(silences, { ...silence, id: key })).toThrow(AdminControlDraftError);
  expect(readAdminControlDraft(thresholds, id)?.input).toEqual(change);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(gate);
  removeAdminControlDraft(thresholds, id, change.key);
  expect(() => saveAdminControlDraft(thresholds, silence)).toThrow(AdminControlDraftError);
  expect(readAdminControlDraft(thresholds, id)).toBeNull();
  expect(readAdminControlDraft(silences, id)?.input).toEqual(silence);
  expect(readAdminControlDraft(scope, id)?.input).toEqual(gate);
});
