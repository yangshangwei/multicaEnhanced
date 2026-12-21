// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import type { StorageAdapter } from "../types/storage";
import {
  KNOWLEDGE_DRAFT_STORAGE_PREFIX,
  clearCollaborationKnowledgeDrafts,
  clearIssueKnowledgeProposalDrafts,
  clearProposalDraft,
  clearReviewDraft,
  hasProposalDraft,
  hasReviewDraft,
  hydrateProposalDraft,
  hydrateReviewDraft,
  knowledgeProposalModeKey,
  proposalDraftKey,
  retainCollaborationKnowledgeDraftScope,
  reviewDraftKey,
  setProposalDraft,
  setReviewDraft,
  useCollaborationKnowledgeDraftStore,
  type KnowledgeDraftScope,
} from "./knowledge-draft-store";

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

function makeThrowingStorage(): StorageAdapter {
  return {
    getItem: () => {
      throw new Error("storage blocked");
    },
    setItem: () => {
      throw new Error("storage quota exceeded");
    },
    removeItem: () => {
      throw new Error("storage blocked");
    },
    keys: () => {
      throw new Error("storage blocked");
    },
  };
}

const scopeA: KnowledgeDraftScope = {
  server: "https://alpha.example",
  userId: "11111111-1111-4111-8111-111111111111",
};
const scopeB: KnowledgeDraftScope = {
  server: "https://alpha.example",
  userId: "22222222-2222-4222-8222-222222222222",
};
const scopeOtherServer: KnowledgeDraftScope = {
  server: "https://beta.example",
  userId: scopeA.userId,
};

const issueId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const candidateA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const candidateB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const commentId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const workspaceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const projectId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const defaultMode = knowledgeProposalModeKey();

beforeEach(() => {
  useCollaborationKnowledgeDraftStore.setState({
    proposalDrafts: {},
    reviewDrafts: {},
  });
});

describe("knowledge-draft-store", () => {
  it("isolates proposal and review drafts across apiScope and userId", () => {
    const storage = makeStorage();
    setProposalDraft(
      scopeA,
      issueId,
      defaultMode,
      {
        summary: "Scope A summary",
        content: "Scope A content",
        expiry: "",
        evidence: "",
        verification: "unverified",
        evidenceKind: "test",
        surfaces: ["issue"],
      },
      storage,
    );
    setReviewDraft(scopeA, candidateA, "Scope A reason", storage);

    expect(hasProposalDraft(scopeA, issueId, defaultMode)).toBe(true);
    expect(hasProposalDraft(scopeB, issueId, defaultMode)).toBe(false);
    expect(hasProposalDraft(scopeOtherServer, issueId, defaultMode)).toBe(false);

    expect(hasReviewDraft(scopeA, candidateA)).toBe(true);
    expect(hasReviewDraft(scopeB, candidateA)).toBe(false);
    expect(hasReviewDraft(scopeOtherServer, candidateA)).toBe(false);
    expect(hasReviewDraft(scopeA, candidateB)).toBe(false);

    // Simulating a reload under another scope must not hydrate scopeA's entries.
    useCollaborationKnowledgeDraftStore.setState({
      proposalDrafts: {},
      reviewDrafts: {},
    });
    expect(hydrateProposalDraft(scopeB, issueId, defaultMode, storage)).toBeUndefined();
    expect(hydrateReviewDraft(scopeOtherServer, candidateA, storage)).toBeUndefined();
    expect(hydrateProposalDraft(scopeA, issueId, defaultMode, storage)?.summary).toBe(
      "Scope A summary",
    );
    expect(hydrateReviewDraft(scopeA, candidateA, storage)?.reason).toBe(
      "Scope A reason",
    );
  });

  it("persists only human-authored proposal fields and strips source/target IDs from sessionStorage", () => {
    const storage = makeStorage();
    setProposalDraft(
      scopeA,
      issueId,
      defaultMode,
      {
        summary: "Retry policy pitfall",
        content: "Always bound exponential backoff.",
        expiry: "2027-01-01T00:00:00Z",
        evidence: "Verified in retry.test.ts",
        verification: "verified",
        evidenceKind: "test",
        surfaces: ["issue", "autopilot"],
        selected: [
          { kind: "comment", issue_id: issueId, comment_id: commentId, version: "3" },
        ],
        destination: projectId,
        otherTarget: { kind: "project", workspace_id: workspaceId, project_id: projectId },
      },
      storage,
    );

    const key = proposalDraftKey(scopeA, issueId, defaultMode);
    const inMemory = useCollaborationKnowledgeDraftStore.getState().proposalDrafts[key];
    expect(inMemory?.selected).toHaveLength(1);
    expect(inMemory?.destination).toBe(projectId);
    expect(inMemory?.otherTarget).toEqual({
      kind: "project",
      workspace_id: workspaceId,
      project_id: projectId,
    });

    const snapshot = storage.snapshot();
    const storedKey = `${KNOWLEDGE_DRAFT_STORAGE_PREFIX}${key}`;
    const raw = snapshot[storedKey];
    expect(raw).toBeDefined();

    // Strict privacy invariant: zero source/target UUIDs or ephemeral selections in storage.
    expect(raw).not.toContain(commentId);
    expect(raw).not.toContain(workspaceId);
    expect(raw).not.toContain(projectId);
    expect(raw).not.toContain("selected");
    expect(raw).not.toContain("destination");
    expect(raw).not.toContain("otherTarget");

    const parsed = JSON.parse(raw!);
    expect(Object.keys(parsed).sort()).toEqual([
      "content",
      "evidence",
      "evidenceKind",
      "expiry",
      "summary",
      "surfaces",
      "updatedAt",
      "verification",
    ]);

    // Reloading memory restores human-authored fields and marks restoredFromSession.
    useCollaborationKnowledgeDraftStore.setState({
      proposalDrafts: {},
      reviewDrafts: {},
    });
    const restored = hydrateProposalDraft(scopeA, issueId, defaultMode, storage);
    expect(restored).toMatchObject({
      summary: "Retry policy pitfall",
      content: "Always bound exponential backoff.",
      expiry: "2027-01-01T00:00:00Z",
      evidence: "Verified in retry.test.ts",
      verification: "verified",
      evidenceKind: "test",
      surfaces: ["issue", "autopilot"],
      restoredFromSession: true,
    });
    expect(restored?.selected).toBeUndefined();
    expect(restored?.destination).toBeUndefined();
    expect(restored?.otherTarget).toBeUndefined();
  });

  it("persists review reason, removes empty drafts, and ignores whitespace-only for hasReviewDraft", () => {
    const storage = makeStorage();
    setReviewDraft(scopeA, candidateA, "Needs stronger rollback guidance", storage);
    expect(hasReviewDraft(scopeA, candidateA)).toBe(true);

    const key = reviewDraftKey(scopeA, candidateA);
    const storedKey = `${KNOWLEDGE_DRAFT_STORAGE_PREFIX}${key}`;
    const parsed = JSON.parse(storage.snapshot()[storedKey]!);
    expect(Object.keys(parsed).sort()).toEqual(["reason", "updatedAt"]);

    // Whitespace-only is retained while typing, but does not flag as a non-empty draft.
    setReviewDraft(scopeA, candidateA, "   ", storage);
    expect(hasReviewDraft(scopeA, candidateA)).toBe(false);

    // Clearing to empty string removes from both memory and storage.
    setReviewDraft(scopeA, candidateA, "", storage);
    expect(useCollaborationKnowledgeDraftStore.getState().reviewDrafts[key]).toBeUndefined();
    expect(storage.snapshot()[storedKey]).toBeUndefined();
  });

  it("does not overwrite an existing in-memory draft on hydrate", () => {
    const storage = makeStorage();
    const key = proposalDraftKey(scopeA, issueId, defaultMode);
    storage.setItem(
      `${KNOWLEDGE_DRAFT_STORAGE_PREFIX}${key}`,
      JSON.stringify({
        summary: "Stale stored summary",
        content: "Stale",
        expiry: "",
        evidence: "",
        verification: "unverified",
        evidenceKind: "test",
        surfaces: ["issue"],
        updatedAt: 1000,
      }),
    );

    setProposalDraft(
      scopeA,
      issueId,
      defaultMode,
      {
        summary: "Live in-memory summary",
        content: "Live",
        expiry: "",
        evidence: "",
        verification: "observed",
        evidenceKind: "commit",
        surfaces: ["issue"],
        destination: "workspace",
      },
      makeStorage(),
    );

    const hydrated = hydrateProposalDraft(scopeA, issueId, defaultMode, storage);
    expect(hydrated?.summary).toBe("Live in-memory summary");
    expect(hydrated?.destination).toBe("workspace");
    expect(hydrated?.restoredFromSession).toBeUndefined();
  });

  it("drops and removes malformed or extra-field entries on hydrate", () => {
    const pKey = `${KNOWLEDGE_DRAFT_STORAGE_PREFIX}${proposalDraftKey(scopeA, issueId, defaultMode)}`;
    const rKey = `${KNOWLEDGE_DRAFT_STORAGE_PREFIX}${reviewDraftKey(scopeA, candidateA)}`;
    const extraKey = `${KNOWLEDGE_DRAFT_STORAGE_PREFIX}${reviewDraftKey(scopeA, candidateB)}`;
    const storage = makeStorage({
      [pKey]: "{not valid json",
      [rKey]: JSON.stringify({ reason: 123, updatedAt: "bad" }),
      // Extra server-like fields must be rejected by z.strictObject.
      [extraKey]: JSON.stringify({
        reason: "ok",
        updatedAt: 1234,
        content_sha256: "0".repeat(64),
      }),
    });

    expect(hydrateProposalDraft(scopeA, issueId, defaultMode, storage)).toBeUndefined();
    expect(hydrateReviewDraft(scopeA, candidateA, storage)).toBeUndefined();
    expect(hydrateReviewDraft(scopeA, candidateB, storage)).toBeUndefined();
    expect(storage.snapshot()).toEqual({});
  });

  it("degrades gracefully to in-memory state when StorageAdapter throws", () => {
    const broken = makeThrowingStorage();
    expect(() =>
      setProposalDraft(
        scopeA,
        issueId,
        defaultMode,
        {
          summary: "Offline summary",
          content: "Offline content",
          expiry: "",
          evidence: "",
          verification: "unverified",
          evidenceKind: "test",
          surfaces: ["issue"],
        },
        broken,
      ),
    ).not.toThrow();
    expect(hasProposalDraft(scopeA, issueId, defaultMode)).toBe(true);

    expect(() =>
      setReviewDraft(scopeA, candidateA, "Offline reason", broken),
    ).not.toThrow();
    expect(hasReviewDraft(scopeA, candidateA)).toBe(true);

    expect(() => clearProposalDraft(scopeA, issueId, defaultMode, broken)).not.toThrow();
    expect(() => clearReviewDraft(scopeA, candidateA, broken)).not.toThrow();
    expect(() => clearCollaborationKnowledgeDrafts(broken)).not.toThrow();
    expect(hasProposalDraft(scopeA, issueId, defaultMode)).toBe(false);
    expect(hasReviewDraft(scopeA, candidateA)).toBe(false);
  });

  it("clearCollaborationKnowledgeDrafts removes only knowledge draft keys and clears memory", () => {
    const storage = makeStorage({
      unrelated_session_key: "preserve-me",
      multica_knowledge_request_other: "preserve-recovery",
    });
    setProposalDraft(
      scopeA,
      issueId,
      defaultMode,
      {
        summary: "Draft",
        content: "Body",
        expiry: "",
        evidence: "",
        verification: "unverified",
        evidenceKind: "test",
        surfaces: ["issue"],
      },
      storage,
    );
    setReviewDraft(scopeA, candidateA, "Reason", storage);

    clearCollaborationKnowledgeDrafts(storage);

    expect(useCollaborationKnowledgeDraftStore.getState().proposalDrafts).toEqual({});
    expect(useCollaborationKnowledgeDraftStore.getState().reviewDrafts).toEqual({});
    expect(storage.snapshot()).toEqual({
      unrelated_session_key: "preserve-me",
      multica_knowledge_request_other: "preserve-recovery",
    });
  });

  it("survives page reload even when in-process apiScope epochs change and normalizes userId case", () => {
    const storage = makeStorage();
    const beforeReload = {
      server: "https://alpha.example",
      apiScope: '["https://alpha.example",1,"0:2"]',
      userId: scopeA.userId.toUpperCase(),
    };
    const afterReload = {
      server: "https://alpha.example",
      apiScope: '["https://alpha.example",9,"0:0"]',
      userId: scopeA.userId.toLowerCase(),
    };

    setProposalDraft(
      beforeReload,
      issueId,
      defaultMode,
      {
        summary: "Reload-safe summary",
        content: "Reload-safe body",
        expiry: "",
        evidence: "",
        verification: "observed",
        evidenceKind: "test",
        surfaces: ["issue"],
      },
      storage,
    );
    setReviewDraft(beforeReload, candidateA, "Reload-safe reason", storage);

    // Simulate full page reload: clear in-memory Zustand state, keep sessionStorage.
    useCollaborationKnowledgeDraftStore.setState({
      proposalDrafts: {},
      reviewDrafts: {},
    });

    const restoredProposal = hydrateProposalDraft(
      afterReload,
      issueId,
      defaultMode,
      storage,
    );
    const restoredReview = hydrateReviewDraft(afterReload, candidateA, storage);
    expect(restoredProposal?.summary).toBe("Reload-safe summary");
    expect(restoredProposal?.restoredFromSession).toBe(true);
    expect(restoredReview?.reason).toBe("Reload-safe reason");
    expect(restoredReview?.restoredFromSession).toBe(true);
  });

  it("clears issue proposal drafts on access revocation and retains only current scope on scope switch", () => {
    const storage = makeStorage();
    const supersedeMode = knowledgeProposalModeKey(candidateA, null);
    setProposalDraft(
      scopeA,
      issueId,
      defaultMode,
      {
        summary: "Default draft",
        content: "Body",
        expiry: "",
        evidence: "",
        verification: "unverified",
        evidenceKind: "test",
        surfaces: ["issue"],
      },
      storage,
    );
    setProposalDraft(
      scopeA,
      issueId,
      supersedeMode,
      {
        summary: "Supersede draft",
        content: "Body 2",
        expiry: "",
        evidence: "",
        verification: "unverified",
        evidenceKind: "test",
        surfaces: ["issue"],
      },
      storage,
    );
    setProposalDraft(
      scopeB,
      issueId,
      defaultMode,
      {
        summary: "Other user draft",
        content: "Body B",
        expiry: "",
        evidence: "",
        verification: "unverified",
        evidenceKind: "test",
        surfaces: ["issue"],
      },
      storage,
    );
    setReviewDraft(scopeA, candidateA, "Keep A review", storage);
    setReviewDraft(scopeOtherServer, candidateB, "Drop other server review", storage);

    clearIssueKnowledgeProposalDrafts(scopeA, issueId, storage);
    expect(hasProposalDraft(scopeA, issueId, defaultMode)).toBe(false);
    expect(hasProposalDraft(scopeA, issueId, supersedeMode)).toBe(false);
    expect(hasProposalDraft(scopeB, issueId, defaultMode)).toBe(true);
    expect(hasReviewDraft(scopeA, candidateA)).toBe(true);

    retainCollaborationKnowledgeDraftScope(scopeA, storage);
    expect(hasReviewDraft(scopeA, candidateA)).toBe(true);
    expect(hasProposalDraft(scopeB, issueId, defaultMode)).toBe(false);
    expect(hasReviewDraft(scopeOtherServer, candidateB)).toBe(false);
    expect(Object.keys(storage.snapshot())).toHaveLength(1);
  });
});
