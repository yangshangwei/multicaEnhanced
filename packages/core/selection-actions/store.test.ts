// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createSelectionActionStore } from "./store";
import type { SelectionExcerpt } from "./types";
import type { StorageAdapter } from "../types/storage";
const excerpt: SelectionExcerpt = { version: 1, text: "hello", label: "Source", capturedAt: "2026-12-09T00:00:00Z", source: { kind: "issue_description", issueId: "issue" }, visibility: "workspace" };
function setup() {
  let identity = { server: "https://one.invalid", viewerId: "user", workspaceId: "ws" };
  const data = new Map<string,string>();
  const storage: StorageAdapter = { getItem: (key) => data.get(key) ?? null, setItem: (key,value) => { data.set(key,value); }, removeItem: (key) => { data.delete(key); } };
  let seq = 0;
  const store=createSelectionActionStore({ storage, getIdentity:()=>identity, makeId:()=> seq++ === 0 ? "operation" : `operation-${seq}` });
  return { store, data, storage, switchIdentity: (value: Partial<typeof identity>)=>{identity={...identity,...value};} };
}
describe("selection operation ownership",()=>{
  it("isolates drafts and retains existing operations when beginning a new selection action",async()=>{
    const {store}=setup(); const scope=store.getState().captureScope()!;
    await store.getState().hydrate(scope);
    const op=store.getState().begin("ask",excerpt,scope)!;
    expect(op.draftKey).toBe("selection:operation");
    expect(store.getState().presentationRevision).toBe(1);
    const second=store.getState().begin("quote",{...excerpt,text:"different"},scope)!;
    expect(second.id).not.toBe(op.id);
    expect(store.getState().operation?.id).toBe(second.id);
    expect(store.getState().operations.map((item)=>item.id)).toEqual([op.id, second.id]);
    expect(store.getState().presentationRevision).toBe(2);
    expect(store.getState().activate(op.id, scope)).toBe(true);
    expect(store.getState().operation?.id).toBe(op.id);
    expect(store.getState().presentationRevision).toBe(3);
  });
  it("drops completed saved operations when starting a new selection action", async () => {
    const { store } = setup(); const scope = store.getState().captureScope()!;
    await store.getState().hydrate(scope);
    const first = store.getState().begin("create_issue", excerpt, scope)!;
    store.getState().beginSubmission(first.id, scope);
    store.getState().finishSubmission(first.id, scope, { status: "saved", issueId: "created" });
    const next = store.getState().begin("quote", { ...excerpt, text: "next" }, scope)!;
    expect(store.getState().operation?.id).toBe(next.id);
    expect(store.getState().operations.map((item) => item.id)).toEqual([next.id]);
  });
  it("fences late hydration and old account callbacks",async()=>{
    const {store,switchIdentity}=setup(); const old=store.getState().captureScope()!;
    const pending=store.getState().hydrate(old);
    switchIdentity({viewerId:"other"}); const next=store.getState().captureScope()!;
    await store.getState().hydrate(next);
    expect(await pending).toBe(false);
    expect(store.getState().begin("ask",excerpt,old)).toBeNull();
    expect(store.getState().scope?.viewerId).toBe("other");
  });
  it("consumes a handoff once only in the loaded draft and retains deferred work",async()=>{
    const {store}=setup(); const scope=store.getState().captureScope()!;await store.getState().hydrate(scope);
    const op=store.getState().begin("quote",excerpt,scope)!;
    store.getState().update(op.id,scope,{targetId:"chat"});
    let count=0;
    expect(store.getState().consumeHandoff(op.id,scope,"wrong",()=>{count++;return true;})).toBe(false);
    expect(store.getState().consumeHandoff(op.id,scope,"chat",()=>false)).toBe(false);
    expect(store.getState().consumeHandoff(op.id,scope,"chat",()=>{count++;return true;})).toBe(true);
    expect(store.getState().operation).toBeNull();
    expect(store.getState().operations).toEqual([]);
    expect(store.getState().consumeHandoff(op.id,scope,"chat",()=>{count++;return true;})).toBe(false);
    expect(count).toBe(1);
  });
  it("blocks duplicate submits and never retries an unknown write",async()=>{
    const {store}=setup(); const scope=store.getState().captureScope()!;await store.getState().hydrate(scope);
    const op=store.getState().begin("create_issue",excerpt,scope)!;
    expect(store.getState().beginSubmission(op.id,scope)).not.toBeNull();
    expect(store.getState().beginSubmission(op.id,scope)).toBeNull();
    store.getState().finishSubmission(op.id,scope,{status:"unknown",issueId:"known-id",execution:"unconfirmed"});
    expect(store.getState().beginSubmission(op.id,scope)).toBeNull();
    expect(store.getState().discard(op.id,scope)).toBe(false);
    expect(store.getState().operation?.issueId).toBe("known-id");
  });
  it("preserves known session identity when returning to a retryable draft",async()=>{
    const {store}=setup(); const scope=store.getState().captureScope()!;await store.getState().hydrate(scope);
    const op=store.getState().begin("ask",excerpt,scope)!;
    store.getState().beginSubmission(op.id,scope);
    store.getState().update(op.id,scope,{sessionId:"session"});
    store.getState().finishSubmission(op.id,scope,{status:"draft"});
    expect(store.getState().operation?.sessionId).toBe("session");
  });
  it("requires revision ownership when changing a destination",async()=>{
    const {store}=setup();const scope=store.getState().captureScope()!;await store.getState().hydrate(scope);
    const op=store.getState().begin("append_issue",excerpt,scope)!;
    expect(store.getState().update(op.id,scope,{targetId:"first"},op.revision)).toBe(true);
    expect(store.getState().update(op.id,scope,{targetId:"late"},op.revision)).toBe(false);
    expect(store.getState().operation?.targetId).toBe("first");
  });
  it("recovers an interrupted submit as unknown and never erases its excerpt",async()=>{
    const {store,storage}=setup();const scope=store.getState().captureScope()!;await store.getState().hydrate(scope);
    const op=store.getState().begin("append_issue",excerpt,scope)!;store.getState().beginSubmission(op.id,scope);
    const reopened=createSelectionActionStore({storage,getIdentity:()=>scope});await reopened.getState().hydrate(reopened.getState().captureScope()!);
    expect(reopened.getState().operation?.status).toBe("unknown");
    expect(reopened.getState().operation?.excerpt).toEqual(excerpt);
  });
  it("refuses submission when its durable marker cannot be saved, including after reload", async () => {
    const { store, storage } = setup(); const scope = store.getState().captureScope()!;
    await store.getState().hydrate(scope);
    const op = store.getState().begin("create_issue", excerpt, scope)!;
    const write = storage.setItem;
    storage.setItem = () => { throw new Error("quota"); };
    expect(store.getState().beginSubmission(op.id, scope)).toBeNull();
    expect(store.getState().operation).toEqual(op);
    expect(store.getState().persistenceError).toBe(true);

    const reopened = createSelectionActionStore({ storage, getIdentity: () => scope });
    const current = reopened.getState().captureScope()!;
    await reopened.getState().hydrate(current);
    expect(reopened.getState().operation?.status).toBe("draft");
    expect(reopened.getState().beginSubmission(op.id, current)).toBeNull();
    expect(reopened.getState().operation?.excerpt).toEqual(excerpt);

    storage.setItem = write;
    expect(reopened.getState().beginSubmission(op.id, current)?.status).toBe("submitting");
    storage.setItem = () => { throw new Error("quota"); };
    reopened.getState().finishSubmission(op.id, current, { status: "unknown" });
    const afterLostResponse = createSelectionActionStore({ storage, getIdentity: () => scope });
    const next = afterLostResponse.getState().captureScope()!;
    await afterLostResponse.getState().hydrate(next);
    expect(afterLostResponse.getState().operation?.status).toBe("unknown");
    expect(afterLostResponse.getState().beginSubmission(op.id, next)).toBeNull();
  });
});
describe("explicit local create default",()=>{
  it("starts create-only, changes only on explicit save and isolates all identity dimensions",async()=>{
    const {store,switchIdentity}=setup();const first=store.getState().captureScope()!;await store.getState().hydrate(first);
    expect(store.getState().defaultCreateIntent).toBe("create_only");
    store.getState().begin("create_issue",excerpt,first);
    expect(store.getState().defaultCreateIntent).toBe("create_only");
    expect(await store.getState().saveDefault("create_and_start",first)).toBe(true);
    for (const next of [{workspaceId:"other"},{viewerId:"other"},{server:"https://other.invalid"}]) {
      switchIdentity(next);await store.getState().hydrate(store.getState().captureScope()!);
      expect(store.getState().defaultCreateIntent).toBe("create_only");
    }
    switchIdentity({workspaceId:"ws",viewerId:"user",server:"https://one.invalid"});await store.getState().hydrate(store.getState().captureScope()!);
    expect(store.getState().defaultCreateIntent).toBe("create_and_start");
  });
  it("does not publish a delayed preference save after identity changes",async()=>{
    const {store,switchIdentity}=setup();const scope=store.getState().captureScope()!;await store.getState().hydrate(scope);
    const pending=store.getState().saveDefault("create_and_start",scope);switchIdentity({viewerId:"other"});
    expect(await pending).toBe(false);
  });
  it("reports storage failure and preserves the current operation",async()=>{
    const {store,storage}=setup();const scope=store.getState().captureScope()!;await store.getState().hydrate(scope);
    const op=store.getState().begin("ask",excerpt,scope)!;
    storage.setItem=()=>{throw new Error("quota");};
    expect(await store.getState().saveDefault("create_and_start",scope)).toBe(false);
    expect(store.getState().defaultCreateIntent).toBe("create_only");
    expect(store.getState().preferenceStatus).toBe("error");
    expect(store.getState().operation?.id).toBe(op.id);
  });
});


describe("explicit unknown-result parking", () => {
  it("preserves all recovery details while allowing a different selection, then restores without replay", async () => {
    const { store, storage } = setup(); const scope = store.getState().captureScope()!;
    await store.getState().hydrate(scope);
    const op = store.getState().begin("ask", excerpt, scope)!;
    store.getState().beginSubmission(op.id, scope);
    store.getState().finishSubmission(op.id, scope, { status: "unknown", sessionId: "known", messageId: "message", taskId: "task" });
    expect(store.getState().detachUnknown(op.id, scope)).toBe(true);
    expect(store.getState().operation).toBeNull();
    expect(store.getState().unresolvedOperations).toHaveLength(1);
    const reopened = createSelectionActionStore({ storage, getIdentity: () => scope, makeId: () => "second" });
    const current = reopened.getState().captureScope()!; await reopened.getState().hydrate(current);
    const second = reopened.getState().begin("quote", excerpt, current)!;
    expect(second.id).toBe("second");
    expect(reopened.getState().restoreUnknown(op.id, current)).toBe(true);
    expect(reopened.getState().operation).toMatchObject({ id: op.id, status: "unknown", sessionId: "known", messageId: "message", taskId: "task" });
    expect(reopened.getState().operations.map((item) => item.id)).toEqual(["second", op.id]);
    expect(reopened.getState().beginSubmission(op.id, current)).toBeNull();
  });
  it("does not release the active recovery copy when storage fails", async () => {
    const { store, storage } = setup(); const scope = store.getState().captureScope()!; await store.getState().hydrate(scope);
    const op = store.getState().begin("ask", excerpt, scope)!; store.getState().beginSubmission(op.id, scope);
    store.getState().finishSubmission(op.id, scope, { status: "unknown" });
    storage.setItem = () => { throw new Error("quota"); };
    expect(store.getState().detachUnknown(op.id, scope)).toBe(false);
    expect(store.getState().operation?.id).toBe(op.id);
    expect(store.getState().persistenceError).toBe(true);
  });
  it("rejects stale-scope restore and refuses to park an in-flight write", async () => {
    const { store, switchIdentity } = setup(); const scope = store.getState().captureScope()!; await store.getState().hydrate(scope);
    const op = store.getState().begin("ask", excerpt, scope)!; store.getState().beginSubmission(op.id, scope);
    expect(store.getState().detachUnknown(op.id, scope)).toBe(false);
    store.getState().finishSubmission(op.id, scope, { status: "unknown" }); store.getState().detachUnknown(op.id, scope);
    switchIdentity({ viewerId: "other" });
    expect(store.getState().restoreUnknown(op.id, scope)).toBe(false);
    await store.getState().hydrate(store.getState().captureScope()!);
    expect(store.getState().unresolvedOperations).toEqual([]);
  });
  it("persists and rehydrates source_code excerpts with line ranges cleanly", async () => {
    const { store, storage } = setup();
    const scope = store.getState().captureScope()!;
    await store.getState().hydrate(scope);
    const codeExcerpt: SelectionExcerpt = {
      version: 1,
      text: "const answer = 42;",
      label: "Source code · src/app.ts:L10-L12",
      locatorPath: "/acme/projects/p1/code?resource=r1&path=src%2Fapp.ts&line=10&endLine=12",
      capturedAt: "2026-12-21T00:00:00Z",
      visibility: "workspace",
      source: {
        kind: "source_code",
        projectId: "p1",
        resourceId: "r1",
        sourceKind: "local_directory",
        path: "src/app.ts",
        subRepoPath: "web",
        ref: "main",
        startLine: 10,
        endLine: 12,
      },
    };
    const op = store.getState().begin("create_issue", codeExcerpt, scope)!;
    const reopened = createSelectionActionStore({ storage, getIdentity: () => scope });
    await reopened.getState().hydrate(reopened.getState().captureScope()!);
    expect(reopened.getState().persistenceError).toBe(false);
    expect(reopened.getState().operation?.id).toBe(op.id);
    expect(reopened.getState().operation?.excerpt).toEqual(codeExcerpt);
  });
});
