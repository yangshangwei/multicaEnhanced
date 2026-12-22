/**
 * @vitest-environment jsdom
 */
// jsdom rather than node: the cleanup writes an expiring `document.cookie`,
// and under node it would take the `typeof document === "undefined"` branch
// and pass without ever exercising that line.
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerDraftCleanup,
  __clearDraftCleanupRegistryForTest,
} from "../drafts/cleanup-registry";
import type { StorageAdapter, Workspace } from "../types";
import { workspaceKeys } from "../workspace/queries";
import { clearClientSessionData } from "./session-cleanup";
import { ApiClient } from "../api/client";
import { useModalStore } from "../modals";
import { useSourceCodeStore } from "../source-code/store";
import { configureAdminControlStorage, saveAdminControlDraft, readAdminControlDraft } from "../admin/operation-draft";
import {
  createIterationParticipationStore,
  registerIterationParticipationStore,
} from "../issues/stores/iteration-participation-store";
import {
  KNOWLEDGE_DRAFT_STORAGE_PREFIX,
  hasProposalDraft,
  hasReviewDraft,
  knowledgeProposalModeKey,
  setProposalDraft,
  setReviewDraft,
} from "../collaboration/knowledge-draft-store";

function makeStorage(
  initial: Record<string, string> = {},
): StorageAdapter & { snapshot: () => Record<string, string> } {
  const values = { ...initial };
  return {
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value;
    },
    removeItem: (key) => {
      delete values[key];
    },
    keys: () => Object.keys(values),
    snapshot: () => ({ ...values }),
  };
}

beforeEach(() => {
  __clearDraftCleanupRegistryForTest();
  document.cookie = "last_workspace_slug=acme; path=/";
});

describe("clearClientSessionData", () => {
  it("drops open source paths and drawer state before another viewer signs in", () => {
    const key = "issue:workspace:project:issue";
    const source = useSourceCodeStore.getState();
    source.selectResource(key, "resource");
    source.openFile(key, "src/private.ts");
    source.setIssueDrawerOpen(key, true);

    clearClientSessionData(new QueryClient(), makeStorage());

    expect(useSourceCodeStore.getState().scopes[key]).toBeUndefined();
    expect(useSourceCodeStore.getState().issueDrawerOpen[key]).toBeUndefined();
  });

  it("clears the pending workspace creation handoff and personal settings request on session teardown", () => {
    const api = new ApiClient("https://api.example.test");
    useModalStore.getState().queueWorkspaceIssueCreation({
      api, sessionScope: api.getSessionScope(), userId: "viewer-1",
      workspaceId: "ws-acme", workspaceSlug: "acme",
      originPath: "/account?view=current", targetPath: "/acme/issues",
    });
    useModalStore.getState().requestOpenPersonalSettings("profile");
    clearClientSessionData(new QueryClient(), makeStorage());
    expect(useModalStore.getState().workspaceIssueCreation).toBeNull();
    expect(useModalStore.getState().personalSettingsRequest).toBeNull();
  });

  it("clears live routed iteration disclosure intent and rejects the old session's toggle", () => {
    const pathname = "/acme/issues/ACME-1";
    const store = createIterationParticipationStore(pathname);
    const previousSession = {
      workspaceId: "10000000-0000-4000-8000-000000000001",
      issueId: "20000000-0000-4000-8000-000000000001",
      sourcePath: pathname,
      canonicalPath: pathname,
      generation: store.getState().generation,
    };
    store.getState().setOpen(previousSession, true);
    const unregister = registerIterationParticipationStore(store);
    try {
      const queryClient = new QueryClient();
      clearClientSessionData(queryClient, makeStorage());
      store.getState().setOpen(previousSession, true);
      store.getState().selectIssue(previousSession);
      expect(store.getState().current).toBeNull();
      expect(store.getState().generation).toBeGreaterThan(previousSession.generation);
      expect(document.cookie).not.toContain("last_workspace_slug=acme");
    } finally {
      unregister();
    }
  });

  it("clears pending administrative commands even without any loaded workspace", () => {
    const storage = makeStorage();
    configureAdminControlStorage(storage);
    const id = "11111111-1111-4111-8111-111111111111";
    const scope = { server: "https://server.test", userId: id, organizationId: id };
    saveAdminControlDraft(scope, { id, key: id, action: "admission", body: { admission: "stopped", expectedAdmissionVersion: "1", reason: "Session cleanup regression" } });
    const client = new QueryClient();
    clearClientSessionData(client, storage);
    expect(readAdminControlDraft(scope, id)).toBeNull();
  });
  // The scenario this exists for: user A's session dies, the login form the
  // expiry lands on is used by B, and A and B share a workspace — so the
  // stale-tab validator that runs after login finds nothing to prune and
  // every one of these keys would otherwise still be A's.
  it("leaves nothing of the previous session for the next user to find", () => {
    const shared = "acme";
    const storage = makeStorage({
      // A workspace-scoped draft, through the registry.
      "multica_comment_drafts:acme": '{"issue-1":"A private draft"}',
      "multica_collaboration_draft:account-scope:request": '{"content":"A private collaboration input"}',
      // A non-draft workspace-scoped key.
      "multica:chat:activeSessionId:acme": "session-1",
      // Desktop tab layout, whose paths carry slugs and issue ids.
      multica_tabs: '[{"path":"/acme/issues/secret-issue"}]',
      // Untouched: not owned by the session.
      multica_locale: "zh-Hans",
    });
    const resetInMemory = vi.fn();
    registerDraftCleanup({
      storageKey: "multica_comment_drafts",
      workspaceScoped: true,
      resetInMemory,
    });

    const queryClient = new QueryClient();
    queryClient.setQueryData(workspaceKeys.list(), [
      { id: "ws-1", slug: shared },
    ] as Workspace[]);
    queryClient.setQueryData(["issues", "ws-1"], [{ id: "issue-1" }]);

    clearClientSessionData(queryClient, storage);

    // Persisted layer.
    expect(storage.snapshot()).toEqual({ multica_locale: "zh-Hans" });
    // Memory layer — a client-side login does not reload the page, so the
    // Zustand singleton would otherwise still hold A's draft.
    expect(resetInMemory).toHaveBeenCalledOnce();
    // Server-state layer. Every query has staleTime: Infinity, so anything
    // left here would render for B and never refetch away.
    expect(queryClient.getQueryData(["issues", "ws-1"])).toBeUndefined();
    expect(queryClient.getQueryData(workspaceKeys.list())).toBeUndefined();
    expect(document.cookie).not.toContain("last_workspace_slug=acme");
  });

  it("clears every workspace the session had, not just the active one", () => {
    const storage = makeStorage({
      "multica_navigation:acme": "1",
      "multica_navigation:globex": "2",
    });
    const queryClient = new QueryClient();
    queryClient.setQueryData(workspaceKeys.list(), [
      { id: "ws-1", slug: "acme" },
      { id: "ws-2", slug: "globex" },
    ] as Workspace[]);

    clearClientSessionData(queryClient, storage);

    expect(storage.snapshot()).toEqual({});
  });

  // Each in-memory reset is a Zustand setState, and persist middleware writes
  // the reset state straight back to storage under the still-active workspace
  // slug. Resetting AFTER the per-slug removal therefore resurrects the keys
  // just deleted — for the issue draft store, with the previous user's
  // lastAssignee inside.
  it("resets in-memory drafts before removing their persisted keys", () => {
    const storage = makeStorage({ "multica_issue_draft:acme": "A's draft" });
    registerDraftCleanup({
      storageKey: "multica_issue_draft",
      workspaceScoped: true,
      // Stands in for persist middleware writing the emptied store back out.
      resetInMemory: () =>
        storage.setItem("multica_issue_draft:acme", '{"lastAssignee":"A"}'),
    });
    const queryClient = new QueryClient();
    queryClient.setQueryData(workspaceKeys.list(), [
      { id: "ws-1", slug: "acme" },
    ] as Workspace[]);

    clearClientSessionData(queryClient, storage);

    expect(storage.snapshot()["multica_issue_draft:acme"]).toBeUndefined();
  });

  // A cold start rejected at the identity probe has an empty Query cache, so
  // there is no workspace list to read slugs from. Asserting only the global
  // `multica_tabs` here would pass while every per-workspace key survived —
  // the exact hole that let a stale-token launch leak A's drafts to B.
  it("clears workspace-scoped keys even with no workspace list to enumerate", () => {
    const storage = makeStorage({
      "multica_comment_drafts:acme": '{"issue-1":"A private draft"}',
      "multica:chat:activeSessionId:acme": "session-1",
      multica_tabs: "[]",
    });
    registerDraftCleanup({
      storageKey: "multica_comment_drafts",
      workspaceScoped: true,
      resetInMemory: vi.fn(),
    });
    const queryClient = new QueryClient();
    expect(queryClient.getQueryData(workspaceKeys.list())).toBeUndefined();

    clearClientSessionData(queryClient, storage);

    expect(storage.snapshot()).toEqual({});
  });

  it("clears both in-memory and sessionStorage collaboration knowledge drafts on session teardown", () => {
    window.sessionStorage.clear();
    window.sessionStorage.setItem("unrelated_session_key", "keep");
    const scope = {
      server: "https://server.test",
      userId: "11111111-1111-4111-8111-111111111111",
    };
    const issueId = "22222222-2222-4222-8222-222222222222";
    const candidateId = "33333333-3333-4333-8333-333333333333";
    const modeKey = knowledgeProposalModeKey();

    setProposalDraft(scope, issueId, modeKey, {
      summary: "Private proposal draft",
      content: "Private body",
      expiry: "",
      evidence: "",
      verification: "unverified",
      evidenceKind: "test",
      surfaces: ["issue"],
    });
    setReviewDraft(scope, candidateId, "Private rejection reason");

    expect(hasProposalDraft(scope, issueId, modeKey)).toBe(true);
    expect(hasReviewDraft(scope, candidateId)).toBe(true);
    expect(
      Object.keys(window.sessionStorage).some((k) =>
        k.startsWith(KNOWLEDGE_DRAFT_STORAGE_PREFIX),
      ),
    ).toBe(true);

    clearClientSessionData(new QueryClient(), makeStorage());

    expect(hasProposalDraft(scope, issueId, modeKey)).toBe(false);
    expect(hasReviewDraft(scope, candidateId)).toBe(false);
    expect(
      Object.keys(window.sessionStorage).some((k) =>
        k.startsWith(KNOWLEDGE_DRAFT_STORAGE_PREFIX),
      ),
    ).toBe(false);
    expect(window.sessionStorage.getItem("unrelated_session_key")).toBe("keep");
  });
});
