import { create } from "zustand";
import { z } from "zod";
import { defaultSessionStorage } from "../platform/storage";
import type { StorageAdapter } from "../types/storage";
import type { CollaborationScope } from "./access";
import type {
  CollaborationKnowledgeProposal,
  CollaborationKnowledgeTarget,
} from "./knowledge-schema";
import type { KnowledgeSourceSelection } from "./knowledge-sources";

export const KNOWLEDGE_DRAFT_STORAGE_PREFIX = "multica_knowledge_draft:";

// Key drafts by durable (server, userId) rather than ephemeral in-process apiScope
// so drafts survive same-tab reloads even when ApiClient epochs reset.
export type KnowledgeDraftScope = Pick<CollaborationScope, "server" | "userId">;
export type KnowledgeProposalVerification = "unverified" | "observed" | "verified";
export type KnowledgeProposalEvidenceKind = "test" | "commit";
export type KnowledgeProposalSurface =
  CollaborationKnowledgeProposal["applicability"]["surfaces"][number];

/** Human-authored proposal fields safe to persist in tab-scoped sessionStorage. */
export interface PersistedKnowledgeProposalDraft {
  summary: string;
  content: string;
  expiry: string;
  evidence: string;
  verification: KnowledgeProposalVerification;
  evidenceKind: KnowledgeProposalEvidenceKind;
  surfaces: KnowledgeProposalSurface[];
  updatedAt: number;
}

/** Full in-memory proposal draft including ephemeral source/target selections. */
export interface KnowledgeProposalDraft extends PersistedKnowledgeProposalDraft {
  selected?: KnowledgeSourceSelection[];
  destination?: string;
  otherTarget?: CollaborationKnowledgeTarget | null;
  restoredFromSession?: boolean;
}

export interface KnowledgeProposalDraftInput {
  summary: string;
  content: string;
  expiry: string;
  evidence: string;
  verification: KnowledgeProposalVerification;
  evidenceKind: KnowledgeProposalEvidenceKind;
  surfaces: KnowledgeProposalSurface[];
  selected?: KnowledgeSourceSelection[];
  destination?: string;
  otherTarget?: CollaborationKnowledgeTarget | null;
  restoredFromSession?: boolean;
  updatedAt?: number;
}

/** Human-authored review reason safe to persist in tab-scoped sessionStorage. */
export interface PersistedKnowledgeReviewDraft {
  reason: string;
  updatedAt: number;
}

export interface KnowledgeReviewDraft extends PersistedKnowledgeReviewDraft {
  restoredFromSession?: boolean;
}

const PersistedKnowledgeProposalDraftSchema = z.strictObject({
  summary: z.string(),
  content: z.string(),
  expiry: z.string(),
  evidence: z.string(),
  verification: z.enum(["unverified", "observed", "verified"]),
  evidenceKind: z.enum(["test", "commit"]),
  surfaces: z
    .array(z.enum(["issue", "chat", "quick_create", "autopilot", "collaboration"]))
    .max(5)
    .refine((values) => new Set(values).size === values.length),
  updatedAt: z.number().finite(),
});

const PersistedKnowledgeReviewDraftSchema = z.strictObject({
  reason: z.string(),
  updatedAt: z.number().finite(),
});

function scopeKey(scope: KnowledgeDraftScope): string {
  return JSON.stringify([scope.server, scope.userId.toLowerCase()]);
}

function storageKey(draftKey: string): string {
  return `${KNOWLEDGE_DRAFT_STORAGE_PREFIX}${draftKey}`;
}

export function knowledgeProposalModeKey(
  supersedesId?: string | null,
  derivedId?: string | null,
): string {
  return `${(supersedesId ?? "").toLowerCase()}:${(derivedId ?? "").toLowerCase()}`;
}

export function proposalDraftKey(
  scope: KnowledgeDraftScope,
  issueId: string,
  modeKey: string,
): string {
  return `${scopeKey(scope)}:proposal:${issueId.toLowerCase()}:${modeKey}`;
}

export function reviewDraftKey(
  scope: KnowledgeDraftScope,
  candidateId: string,
): string {
  return `${scopeKey(scope)}:review:${candidateId.toLowerCase()}`;
}

export function isProposalDraftNonEmpty(
  draft: PersistedKnowledgeProposalDraft | KnowledgeProposalDraft | undefined,
): boolean {
  if (!draft) return false;
  return (
    draft.summary.trim().length > 0 ||
    draft.content.trim().length > 0 ||
    draft.evidence.trim().length > 0 ||
    draft.expiry.trim().length > 0
  );
}

function pickPersistedProposal(
  draft: PersistedKnowledgeProposalDraft,
): PersistedKnowledgeProposalDraft {
  return {
    summary: draft.summary,
    content: draft.content,
    expiry: draft.expiry,
    evidence: draft.evidence,
    verification: draft.verification,
    evidenceKind: draft.evidenceKind,
    surfaces: [...draft.surfaces],
    updatedAt: draft.updatedAt,
  };
}

function pickPersistedReview(
  draft: PersistedKnowledgeReviewDraft,
): PersistedKnowledgeReviewDraft {
  return {
    reason: draft.reason,
    updatedAt: draft.updatedAt,
  };
}

function safeReadStorage(storage: StorageAdapter, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(storage: StorageAdapter, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Storage may be unavailable or full; keep the draft in memory.
  }
}

function safeRemoveStorage(storage: StorageAdapter, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage removal errors.
  }
}

export interface CollaborationKnowledgeDraftState {
  proposalDrafts: Record<string, KnowledgeProposalDraft>;
  reviewDrafts: Record<string, KnowledgeReviewDraft>;
  setProposalDraft: (
    scope: KnowledgeDraftScope,
    issueId: string,
    modeKey: string,
    input: KnowledgeProposalDraftInput,
    storage?: StorageAdapter,
  ) => void;
  setReviewDraft: (
    scope: KnowledgeDraftScope,
    candidateId: string,
    reason: string,
    storage?: StorageAdapter,
  ) => void;
  hydrateProposalDraft: (
    scope: KnowledgeDraftScope,
    issueId: string,
    modeKey: string,
    storage?: StorageAdapter,
  ) => KnowledgeProposalDraft | undefined;
  hydrateReviewDraft: (
    scope: KnowledgeDraftScope,
    candidateId: string,
    storage?: StorageAdapter,
  ) => KnowledgeReviewDraft | undefined;
  clearProposalDraft: (
    scope: KnowledgeDraftScope,
    issueId: string,
    modeKey: string,
    storage?: StorageAdapter,
  ) => void;
  clearReviewDraft: (
    scope: KnowledgeDraftScope,
    candidateId: string,
    storage?: StorageAdapter,
  ) => void;
  clearIssueProposalDrafts: (
    scope: KnowledgeDraftScope,
    issueId: string,
    storage?: StorageAdapter,
  ) => void;
  retainScope: (
    scope: KnowledgeDraftScope,
    storage?: StorageAdapter,
  ) => void;
  hasProposalDraft: (
    scope: KnowledgeDraftScope,
    issueId: string,
    modeKey: string,
  ) => boolean;
  hasReviewDraft: (scope: KnowledgeDraftScope, candidateId: string) => boolean;
  clearAll: (storage?: StorageAdapter) => void;
}

export const useCollaborationKnowledgeDraftStore =
  create<CollaborationKnowledgeDraftState>((set, get) => ({
    proposalDrafts: {},
    reviewDrafts: {},

    setProposalDraft(
      scope,
      issueId,
      modeKey,
      input,
      storage = defaultSessionStorage,
    ) {
      const key = proposalDraftKey(scope, issueId, modeKey);
      const entry: KnowledgeProposalDraft = {
        summary: input.summary,
        content: input.content,
        expiry: input.expiry,
        evidence: input.evidence,
        verification: input.verification,
        evidenceKind: input.evidenceKind,
        surfaces: [...input.surfaces],
        updatedAt: input.updatedAt ?? Date.now(),
        ...(input.selected !== undefined ? { selected: input.selected } : {}),
        ...(input.destination !== undefined
          ? { destination: input.destination }
          : {}),
        ...(input.otherTarget !== undefined
          ? { otherTarget: input.otherTarget }
          : {}),
        ...(input.restoredFromSession !== undefined
          ? { restoredFromSession: input.restoredFromSession }
          : {}),
      };
      set((state) => ({
        proposalDrafts: { ...state.proposalDrafts, [key]: entry },
      }));
      // Persist strictly human-authored fields; never write source UUIDs or targets.
      safeWriteStorage(
        storage,
        storageKey(key),
        JSON.stringify(pickPersistedProposal(entry)),
      );
    },

    setReviewDraft(scope, candidateId, reason, storage = defaultSessionStorage) {
      const key = reviewDraftKey(scope, candidateId);
      if (reason === "") {
        set((state) => {
          if (!(key in state.reviewDrafts)) return state;
          const next = { ...state.reviewDrafts };
          delete next[key];
          return { reviewDrafts: next };
        });
        safeRemoveStorage(storage, storageKey(key));
        return;
      }
      const entry: KnowledgeReviewDraft = {
        reason,
        updatedAt: Date.now(),
      };
      set((state) => ({
        reviewDrafts: { ...state.reviewDrafts, [key]: entry },
      }));
      safeWriteStorage(
        storage,
        storageKey(key),
        JSON.stringify(pickPersistedReview(entry)),
      );
    },

    hydrateProposalDraft(
      scope,
      issueId,
      modeKey,
      storage = defaultSessionStorage,
    ) {
      const key = proposalDraftKey(scope, issueId, modeKey);
      const existing = get().proposalDrafts[key];
      if (existing) return existing;
      const sKey = storageKey(key);
      const raw = safeReadStorage(storage, sKey);
      if (raw === null) return undefined;
      try {
        const parsed = PersistedKnowledgeProposalDraftSchema.parse(
          JSON.parse(raw),
        );
        const restored: KnowledgeProposalDraft = {
          ...parsed,
          restoredFromSession: true,
        };
        set((state) => ({
          proposalDrafts: { ...state.proposalDrafts, [key]: restored },
        }));
        return restored;
      } catch {
        safeRemoveStorage(storage, sKey);
        return undefined;
      }
    },

    hydrateReviewDraft(scope, candidateId, storage = defaultSessionStorage) {
      const key = reviewDraftKey(scope, candidateId);
      const existing = get().reviewDrafts[key];
      if (existing) return existing;
      const sKey = storageKey(key);
      const raw = safeReadStorage(storage, sKey);
      if (raw === null) return undefined;
      try {
        const parsed = PersistedKnowledgeReviewDraftSchema.parse(JSON.parse(raw));
        const restored: KnowledgeReviewDraft = {
          ...parsed,
          restoredFromSession: true,
        };
        set((state) => ({
          reviewDrafts: { ...state.reviewDrafts, [key]: restored },
        }));
        return restored;
      } catch {
        safeRemoveStorage(storage, sKey);
        return undefined;
      }
    },

    clearProposalDraft(
      scope,
      issueId,
      modeKey,
      storage = defaultSessionStorage,
    ) {
      const key = proposalDraftKey(scope, issueId, modeKey);
      set((state) => {
        if (!(key in state.proposalDrafts)) return state;
        const next = { ...state.proposalDrafts };
        delete next[key];
        return { proposalDrafts: next };
      });
      safeRemoveStorage(storage, storageKey(key));
    },

    clearReviewDraft(scope, candidateId, storage = defaultSessionStorage) {
      const key = reviewDraftKey(scope, candidateId);
      set((state) => {
        if (!(key in state.reviewDrafts)) return state;
        const next = { ...state.reviewDrafts };
        delete next[key];
        return { reviewDrafts: next };
      });
      safeRemoveStorage(storage, storageKey(key));
    },

    clearIssueProposalDrafts(
      scope,
      issueId,
      storage = defaultSessionStorage,
    ) {
      const prefix = `${scopeKey(scope)}:proposal:${issueId.toLowerCase()}:`;
      const keysToRemove = new Set<string>();
      set((state) => {
        let changed = false;
        const next = { ...state.proposalDrafts };
        for (const key of Object.keys(state.proposalDrafts)) {
          if (key.startsWith(prefix)) {
            delete next[key];
            keysToRemove.add(storageKey(key));
            changed = true;
          }
        }
        return changed ? { proposalDrafts: next } : state;
      });
      const storagePrefix = storageKey(prefix);
      try {
        for (const key of storage.keys?.() ?? []) {
          if (key.startsWith(storagePrefix)) {
            keysToRemove.add(key);
          }
        }
      } catch {
        // Ignore storage enumeration errors.
      }
      for (const key of keysToRemove) {
        safeRemoveStorage(storage, key);
      }
    },

    retainScope(scope, storage = defaultSessionStorage) {
      const keepPrefix = `${scopeKey(scope)}:`;
      const keysToRemove = new Set<string>();
      set((state) => {
        let changed = false;
        const nextProposal = { ...state.proposalDrafts };
        for (const key of Object.keys(state.proposalDrafts)) {
          if (!key.startsWith(keepPrefix)) {
            delete nextProposal[key];
            keysToRemove.add(storageKey(key));
            changed = true;
          }
        }
        const nextReview = { ...state.reviewDrafts };
        for (const key of Object.keys(state.reviewDrafts)) {
          if (!key.startsWith(keepPrefix)) {
            delete nextReview[key];
            keysToRemove.add(storageKey(key));
            changed = true;
          }
        }
        return changed
          ? { proposalDrafts: nextProposal, reviewDrafts: nextReview }
          : state;
      });
      const keepStoragePrefix = storageKey(keepPrefix);
      try {
        for (const key of storage.keys?.() ?? []) {
          if (
            key.startsWith(KNOWLEDGE_DRAFT_STORAGE_PREFIX) &&
            !key.startsWith(keepStoragePrefix)
          ) {
            keysToRemove.add(key);
          }
        }
      } catch {
        // Ignore storage enumeration errors.
      }
      for (const key of keysToRemove) {
        safeRemoveStorage(storage, key);
      }
    },

    hasProposalDraft(scope, issueId, modeKey) {
      const key = proposalDraftKey(scope, issueId, modeKey);
      return isProposalDraftNonEmpty(get().proposalDrafts[key]);
    },

    hasReviewDraft(scope, candidateId) {
      const key = reviewDraftKey(scope, candidateId);
      const draft = get().reviewDrafts[key];
      return Boolean(draft && draft.reason.trim().length > 0);
    },

    clearAll(storage = defaultSessionStorage) {
      const current = get();
      const knownStorageKeys = new Set<string>([
        ...Object.keys(current.proposalDrafts).map(storageKey),
        ...Object.keys(current.reviewDrafts).map(storageKey),
      ]);
      set({ proposalDrafts: {}, reviewDrafts: {} });
      try {
        for (const key of storage.keys?.() ?? []) {
          if (key.startsWith(KNOWLEDGE_DRAFT_STORAGE_PREFIX)) {
            knownStorageKeys.add(key);
          }
        }
      } catch {
        // Ignore storage enumeration errors.
      }
      for (const key of knownStorageKeys) {
        safeRemoveStorage(storage, key);
      }
    },
  }));

export function setProposalDraft(
  scope: KnowledgeDraftScope,
  issueId: string,
  modeKey: string,
  input: KnowledgeProposalDraftInput,
  storage?: StorageAdapter,
): void {
  useCollaborationKnowledgeDraftStore
    .getState()
    .setProposalDraft(scope, issueId, modeKey, input, storage);
}

export function setReviewDraft(
  scope: KnowledgeDraftScope,
  candidateId: string,
  reason: string,
  storage?: StorageAdapter,
): void {
  useCollaborationKnowledgeDraftStore
    .getState()
    .setReviewDraft(scope, candidateId, reason, storage);
}

export function hydrateProposalDraft(
  scope: KnowledgeDraftScope,
  issueId: string,
  modeKey: string,
  storage?: StorageAdapter,
): KnowledgeProposalDraft | undefined {
  return useCollaborationKnowledgeDraftStore
    .getState()
    .hydrateProposalDraft(scope, issueId, modeKey, storage);
}

export function hydrateReviewDraft(
  scope: KnowledgeDraftScope,
  candidateId: string,
  storage?: StorageAdapter,
): KnowledgeReviewDraft | undefined {
  return useCollaborationKnowledgeDraftStore
    .getState()
    .hydrateReviewDraft(scope, candidateId, storage);
}

export function clearProposalDraft(
  scope: KnowledgeDraftScope,
  issueId: string,
  modeKey: string,
  storage?: StorageAdapter,
): void {
  useCollaborationKnowledgeDraftStore
    .getState()
    .clearProposalDraft(scope, issueId, modeKey, storage);
}

export function clearReviewDraft(
  scope: KnowledgeDraftScope,
  candidateId: string,
  storage?: StorageAdapter,
): void {
  useCollaborationKnowledgeDraftStore
    .getState()
    .clearReviewDraft(scope, candidateId, storage);
}

export function hasProposalDraft(
  scope: KnowledgeDraftScope,
  issueId: string,
  modeKey: string,
): boolean {
  return useCollaborationKnowledgeDraftStore
    .getState()
    .hasProposalDraft(scope, issueId, modeKey);
}

export function hasReviewDraft(
  scope: KnowledgeDraftScope,
  candidateId: string,
): boolean {
  return useCollaborationKnowledgeDraftStore
    .getState()
    .hasReviewDraft(scope, candidateId);
}

export function clearIssueKnowledgeProposalDrafts(
  scope: KnowledgeDraftScope,
  issueId: string,
  storage?: StorageAdapter,
): void {
  useCollaborationKnowledgeDraftStore
    .getState()
    .clearIssueProposalDrafts(scope, issueId, storage);
}

export function retainCollaborationKnowledgeDraftScope(
  scope: KnowledgeDraftScope,
  storage?: StorageAdapter,
): void {
  useCollaborationKnowledgeDraftStore.getState().retainScope(scope, storage);
}

export function clearCollaborationKnowledgeDrafts(
  storage: StorageAdapter = defaultSessionStorage,
): void {
  useCollaborationKnowledgeDraftStore.getState().clearAll(storage);
}
