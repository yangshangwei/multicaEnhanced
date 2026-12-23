import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { KnowledgeDocument, UpdateKnowledgeDocumentRequest } from "../types/knowledge";
import { knowledgeKeys } from "./queries";

export interface PersonalKnowledgeChangedPayload {
  action?: string;
  document_id?: string;
  folder_id?: string;
  status?: string;
}

const LOCAL_ECHO_TTL_MS = 1500;
const IN_FLIGHT_ECHO_TTL_MS = 10_000;

interface PendingLocalEcho {
  expiresAt: number;
  consumed: boolean;
}

const recentLocalMutations = new Map<string, PendingLocalEcho[]>();

function echoKey(action: string, id: string): string {
  return `${action}:${id}`;
}

function pruneExpiredEchoes(now: number): void {
  for (const [key, entries] of recentLocalMutations.entries()) {
    const alive = entries.filter((entry) => !entry.consumed && entry.expiresAt > now);
    if (alive.length === 0) {
      recentLocalMutations.delete(key);
    } else if (alive.length !== entries.length) {
      recentLocalMutations.set(key, alive);
    }
  }
}

export interface LocalKnowledgeMutationHandle {
  /**
   * Tightens the echo window after HTTP completion if the WS echo has not
   * arrived yet, or no-ops if the echo was already consumed in flight.
   */
  finalize: (now?: number) => void;
  /**
   * Removes an unconsumed echo marker when a mutation fails before succeeding.
   */
  cancel: () => void;
}

/**
 * Registers an in-flight mutation before sending the HTTP request so a
 * `knowledge:changed` WebSocket echo arriving ahead of the HTTP response is
 * suppressed without leaving a dangling marker after `finalize()`.
 */
export function beginLocalKnowledgeMutation(
  action: string,
  entityId: string,
  now: number = Date.now(),
): LocalKnowledgeMutationHandle {
  pruneExpiredEchoes(now);
  const key = echoKey(action, entityId);
  const entry: PendingLocalEcho = {
    expiresAt: now + IN_FLIGHT_ECHO_TTL_MS,
    consumed: false,
  };
  const list = recentLocalMutations.get(key) ?? [];
  list.push(entry);
  recentLocalMutations.set(key, list);

  return {
    finalize: (doneAt: number = Date.now()) => {
      if (!entry.consumed) {
        entry.expiresAt = doneAt + LOCAL_ECHO_TTL_MS;
      }
    },
    cancel: () => {
      entry.consumed = true;
      const current = recentLocalMutations.get(key);
      if (!current) return;
      const remaining = current.filter((item) => item !== entry && !item.consumed);
      if (remaining.length === 0) {
        recentLocalMutations.delete(key);
      } else {
        recentLocalMutations.set(key, remaining);
      }
    },
  };
}

/**
 * Records a mutation just completed by this client so the immediate WebSocket
 * `knowledge:changed` echo for the same write does not trigger a redundant
 * refetch storm. Remote edits from other tabs, devices, or background workers
 * will never match and continue to sync live.
 */
export function markLocalKnowledgeMutation(
  action: string,
  entityId: string,
  now: number = Date.now(),
): void {
  pruneExpiredEchoes(now);
  const key = echoKey(action, entityId);
  const list = recentLocalMutations.get(key) ?? [];
  list.push({ expiresAt: now + LOCAL_ECHO_TTL_MS, consumed: false });
  recentLocalMutations.set(key, list);
}

export function isRecentLocalKnowledgeEcho(
  payload: PersonalKnowledgeChangedPayload | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!payload?.action) return false;
  pruneExpiredEchoes(now);
  const entityId = payload.document_id || payload.folder_id || "";
  const key = echoKey(payload.action, entityId);
  const list = recentLocalMutations.get(key);
  if (!list || list.length === 0) return false;
  const idx = list.findIndex((entry) => !entry.consumed && entry.expiresAt > now);
  if (idx === -1) return false;
  // Consume the echo marker once so a rapid follow-up remote update still syncs.
  list[idx]!.consumed = true;
  list.splice(idx, 1);
  if (list.length === 0) {
    recentLocalMutations.delete(key);
  }
  return true;
}

export function resetLocalKnowledgeEchoes(): void {
  recentLocalMutations.clear();
}

interface DocumentListFilterKey {
  status?: string;
  kind?: string;
  scope?: string;
  source_workspace_id?: string;
  folder_id?: string;
  tag?: string;
  q?: string;
  include_content?: boolean;
}

function matchesListFilter(
  doc: KnowledgeDocument,
  filter: DocumentListFilterKey | undefined,
): boolean {
  if (!filter) return true;
  if (filter.status && filter.status !== "all" && doc.status !== filter.status) {
    return false;
  }
  if (filter.kind && (doc.kind ?? "note") !== filter.kind) {
    return false;
  }
  if (filter.scope === "global" && doc.source_workspace_id !== null) {
    return false;
  }
  if (
    filter.source_workspace_id &&
    doc.source_workspace_id !== filter.source_workspace_id
  ) {
    return false;
  }
  if (filter.folder_id === "unfiled") {
    if (doc.folder_id !== null) return false;
  } else if (filter.folder_id && doc.folder_id !== filter.folder_id) {
    return false;
  }
  if (filter.tag && !doc.tags.includes(filter.tag)) {
    return false;
  }
  return true;
}

function tagsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export interface KnowledgeDocumentOptimisticSnapshot {
  prevDoc: KnowledgeDocument | undefined;
  prevLists: Array<[QueryKey, KnowledgeDocument[]]>;
}

/**
 * Applies an optimistic update to cached document detail and list queries
 * without triggering secondary invalidations, returning a snapshot for rollback
 * on error and pre-optimistic diffing on server confirmation.
 */
export function applyKnowledgeDocumentOptimisticPatch(
  qc: QueryClient,
  id: string,
  input: UpdateKnowledgeDocumentRequest,
): KnowledgeDocumentOptimisticSnapshot {
  const detailKey = knowledgeKeys.documentDetail(id);
  const prevDoc = qc.getQueryData<KnowledgeDocument>(detailKey);
  const cachedLists = qc
    .getQueriesData<KnowledgeDocument[]>({
      queryKey: knowledgeKeys.documents(),
    })
    .filter((entry): entry is [QueryKey, KnowledgeDocument[]] => Array.isArray(entry[1]));
  const prevLists: Array<[QueryKey, KnowledgeDocument[]]> = [];

  const patch: Partial<KnowledgeDocument> = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.summary !== undefined) patch.summary = input.summary;
  if (input.content !== undefined) patch.content = input.content;
  if (input.kind !== undefined) patch.kind = input.kind;
  if (input.tags !== undefined) patch.tags = input.tags;
  if (input.folder_id !== undefined) patch.folder_id = input.folder_id;
  if (input.status !== undefined) patch.status = input.status;

  if (prevDoc !== undefined) {
    qc.setQueryData<KnowledgeDocument>(detailKey, { ...prevDoc, ...patch });
  }

  for (const [queryKey, existingList] of cachedLists) {
    const idx = existingList.findIndex((item) => item.id === id);
    if (idx === -1) continue;
    prevLists.push([queryKey, existingList]);

    const filter = queryKey[2] as DocumentListFilterKey | undefined;
    const includeContent = filter?.include_content !== false;
    const candidate: KnowledgeDocument = {
      ...(prevDoc ?? existingList[idx]!),
      ...patch,
    };
    if (!matchesListFilter(candidate, filter)) {
      qc.setQueryData(
        queryKey,
        existingList.filter((item) => item.id !== id),
      );
      continue;
    }

    const projected: KnowledgeDocument = includeContent
      ? candidate
      : { ...candidate, content: "" };
    const next = existingList.slice();
    next[idx] = projected;
    qc.setQueryData(queryKey, next);
  }

  return { prevDoc, prevLists };
}

/**
 * Patches cached detail and document list queries in place after a document
 * update, and invalidates only the secondary projections whose inputs actually
 * changed (status, folder_id, or tags). Routine title/summary/content autosaves
 * trigger zero follow-up refetches.
 */
export function patchKnowledgeDocumentInCaches(
  qc: QueryClient,
  updatedDoc: KnowledgeDocument,
  prevDoc?: KnowledgeDocument,
): void {
  qc.setQueryData(knowledgeKeys.documentDetail(updatedDoc.id), updatedDoc);

  const cachedLists = qc.getQueriesData<KnowledgeDocument[]>({
    queryKey: knowledgeKeys.documents(),
  });
  for (const [queryKey, existingList] of cachedLists) {
    if (!Array.isArray(existingList)) continue;
    const filter = (queryKey as QueryKey)[2] as DocumentListFilterKey | undefined;
    const includeContent = filter?.include_content !== false;
    const projected: KnowledgeDocument = includeContent
      ? updatedDoc
      : { ...updatedDoc, content: "" };

    const idx = existingList.findIndex((item) => item.id === updatedDoc.id);
    const fits = matchesListFilter(updatedDoc, filter);

    if (idx === -1) continue;
    if (!fits) {
      qc.setQueryData(
        queryKey,
        existingList.filter((item) => item.id !== updatedDoc.id),
      );
      continue;
    }

    const next = existingList.slice();
    next[idx] = projected;
    qc.setQueryData(queryKey, next);
  }

  const statusChanged = prevDoc === undefined || prevDoc.status !== updatedDoc.status;
  const folderChanged = prevDoc === undefined || prevDoc.folder_id !== updatedDoc.folder_id;
  const kindChanged =
    prevDoc === undefined || (prevDoc.kind ?? "note") !== (updatedDoc.kind ?? "note");
  const tagsChanged = prevDoc === undefined || !tagsEqual(prevDoc.tags, updatedDoc.tags);

  if (statusChanged) {
    qc.invalidateQueries({ queryKey: knowledgeKeys.counts() });
    qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
    qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
    qc.invalidateQueries({ queryKey: ["personal-knowledge", "tags"] });
    return;
  }

  let documentsInvalidated = false;
  if (folderChanged) {
    qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
    qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
    documentsInvalidated = true;
  }

  if (kindChanged && !documentsInvalidated) {
    qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
    documentsInvalidated = true;
  }

  if (tagsChanged) {
    qc.invalidateQueries({ queryKey: ["personal-knowledge", "tags"] });
    if (!documentsInvalidated) {
      qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
    }
  }
}

/**
 * Payload-aware WebSocket handler for `knowledge:changed`. Skips self-initiated
 * echoes and invalidates only the queries affected by the reported action.
 */
export function handlePersonalKnowledgeRealtimeEvent(
  qc: QueryClient,
  rawPayload: unknown,
): void {
  const payload =
    rawPayload && typeof rawPayload === "object"
      ? (rawPayload as PersonalKnowledgeChangedPayload)
      : undefined;

  if (isRecentLocalKnowledgeEcho(payload)) {
    return;
  }

  const action = payload?.action ?? "";
  const docId = payload?.document_id ?? "";

  switch (action) {
    case "distillation_job_updated":
      qc.invalidateQueries({ queryKey: knowledgeKeys.distillationJobsAll() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.counts() });
      return;

    case "folder_created":
    case "folder_updated":
      qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
      return;

    case "folder_deleted":
      qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
      return;

    case "document_updated":
      if (docId) {
        qc.invalidateQueries({ queryKey: knowledgeKeys.documentDetail(docId) });
      }
      qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.counts() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
      qc.invalidateQueries({ queryKey: ["personal-knowledge", "tags"] });
      return;

    case "document_created":
    case "document_deleted":
    case "draft_created":
    case "draft_published":
    case "draft_merged":
      if (docId) {
        qc.invalidateQueries({ queryKey: knowledgeKeys.documentDetail(docId) });
      }
      qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.counts() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
      qc.invalidateQueries({ queryKey: ["personal-knowledge", "tags"] });
      if (action === "draft_created") {
        qc.invalidateQueries({ queryKey: knowledgeKeys.distillationJobsAll() });
      }
      return;

    default:
      qc.invalidateQueries({ queryKey: knowledgeKeys.all() });
  }
}
