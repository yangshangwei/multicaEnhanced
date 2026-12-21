import { create } from "zustand";
import { z } from "zod";
import type { StorageAdapter } from "../types/storage";
import {
  sameSelectionScope, selectionScopeKey,
  type SelectionAction, type SelectionCreateIntent, type SelectionExcerpt,
  type SelectionOperation, type SelectionOperationPatch, type SelectionScope,
} from "./types";

export const SELECTION_STORAGE_KEY = "multica_selection_actions";
type Identity = Omit<SelectionScope, "generation">;
const text = z.string();
const excerptSchema = z.object({
  version: z.literal(1), text, label: text, capturedAt: text, locatorPath: text.optional(),
  visibility: z.enum(["workspace", "private_chat", "collaboration"]),
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("issue_description"), issueId: text }),
    z.object({ kind: z.literal("issue_comment"), issueId: text, commentId: text }),
    z.object({ kind: z.literal("chat_reply"), sessionId: text, messageId: text }),
    z.object({ kind: z.literal("collaboration_description"), issueId: text }),
    z.object({ kind: z.literal("collaboration_comment"), issueId: text, commentId: text }),
    z.object({ kind: z.literal("collaboration_delivery"), issueId: text, submissionId: text }),
    z.object({
      kind: z.literal("source_code"),
      projectId: text,
      resourceId: text,
      sourceKind: z.enum(["github_repo", "local_directory"]),
      path: text,
      subRepoPath: text.optional(),
      ref: text.optional(),
      startLine: z.number().int().positive().optional(),
      endLine: z.number().int().positive().optional(),
    }),
  ]),
});
const intentSchema = z.enum(["create_only", "create_and_start"]);
const operationSchema = z.object({
  id: text, action: z.enum(["quote", "ask", "create_issue", "append_issue"]),
  scope: z.object({ server: text, viewerId: text, workspaceId: text, generation: z.number().int() }),
  excerpt: excerptSchema, draftKey: text, revision: z.number().int().nonnegative(),
  status: z.enum(["draft", "submitting", "saved", "unknown"]),
  execution: z.enum(["none", "unconfirmed", "accepted", "queued", "running", "blocked"]),
  handoff: z.enum(["pending", "consumed"]),
  targetId: text.optional(), sessionId: text.optional(), issueId: text.optional(), commentId: text.optional(), requestKey: text.optional(), messageId: text.optional(), taskId: text.optional(),
});
const storedSchema = z.object({
  version: z.literal(1),
  scopes: z.record(text, z.object({
    defaultCreateIntent: intentSchema,
    operation: operationSchema.nullable(),
    operations: z.array(operationSchema).optional(),
    unresolvedOperations: z.array(operationSchema).optional(),
  })),
});
type Stored = z.infer<typeof storedSchema>;
type Result = SelectionOperationPatch & { status: "draft" | "saved" | "unknown" };

export interface SelectionActionState {
  scope: SelectionScope | null;
  ready: boolean;
  generation: number;
  presentationRevision: number;
  operation: SelectionOperation | null;
  operations: SelectionOperation[];
  unresolvedOperations: SelectionOperation[];
  defaultCreateIntent: SelectionCreateIntent;
  preferenceStatus: "idle" | "loading" | "saving" | "error";
  persistenceError: boolean;
  captureScope: (expectedWorkspaceId?: string, expectedViewerId?: string) => SelectionScope | null;
  isCurrent: (scope: SelectionScope) => boolean;
  hydrate: (scope: SelectionScope) => Promise<boolean>;
  begin: (action: SelectionAction, excerpt: SelectionExcerpt, scope: SelectionScope) => SelectionOperation | null;
  activate: (id: string, scope: SelectionScope) => boolean;
  update: (id: string, scope: SelectionScope, patch: SelectionOperationPatch, expectedRevision?: number) => boolean;
  beginSubmission: (id: string, scope: SelectionScope) => SelectionOperation | null;
  finishSubmission: (id: string, scope: SelectionScope, result: Result) => boolean;
  consumeHandoff: (id: string, scope: SelectionScope, loadedDraftKey: string, apply: () => boolean) => boolean;
  discard: (id: string, scope: SelectionScope) => boolean;
  detachUnknown: (id: string, scope: SelectionScope) => boolean;
  restoreUnknown: (id: string, scope: SelectionScope) => boolean;
  saveDefault: (intent: SelectionCreateIntent, scope: SelectionScope) => Promise<boolean>;
  reset: () => void;
}

/** Multi-draft recoverable selection operations per identity. Domain stores remain the draft owners. */
export function createSelectionActionStore(options: {
  storage: StorageAdapter;
  getIdentity: () => Identity | null;
  makeId?: () => string;
}) {
  let hydration = 0;
  let preferenceWrite = 0;
  const consuming = new Set<string>();
  const read = (): Stored => {
    const raw = options.storage.getItem(SELECTION_STORAGE_KEY);
    if (raw === null) return { version: 1, scopes: {} };
    return storedSchema.parse(JSON.parse(raw));
  };
  return create<SelectionActionState>()((set, get) => {
    const current = (scope: SelectionScope) => sameSelectionScope(scope, get().captureScope());
    const find = (id: string, scope: SelectionScope): SelectionOperation | null => {
      const state = get();
      if (!current(scope) || !state.ready || !sameSelectionScope(state.scope, scope)) return null;
      return state.operations.find((item) => item.id === id) ?? null;
    };
    const persist = (
      operation: SelectionOperation | null,
      operations = get().operations,
      intent = get().defaultCreateIntent,
      unresolvedOperations = get().unresolvedOperations,
    ): boolean => {
      const scope = get().scope;
      if (!scope || !current(scope)) return false;
      try {
        const data = read();
        data.scopes[selectionScopeKey(scope)] = { operation, operations, defaultCreateIntent: intent, unresolvedOperations };
        options.storage.setItem(SELECTION_STORAGE_KEY, JSON.stringify(data));
        set({ persistenceError: false });
        return true;
      } catch {
        set({ persistenceError: true });
        return false;
      }
    };
    const commit = (operation: SelectionOperation | null, operations: SelectionOperation[]) => {
      // A failed device write never discards the only live copy of the draft.
      persist(operation, operations);
      set({ operation, operations });
    };
    const upsert = (next: SelectionOperation) => {
      const state = get();
      const operations = state.operations.map((item) => (item.id === next.id ? next : item));
      const active = state.operation?.id === next.id ? next : state.operation;
      commit(active, operations);
    };
    const remove = (id: string) => {
      const state = get();
      const operations = state.operations.filter((item) => item.id !== id);
      const active = state.operation?.id === id ? null : state.operation;
      commit(active, operations);
    };
    return {
      scope: null, ready: false, generation: 0, presentationRevision: 0, operation: null, operations: [], unresolvedOperations: [],
      defaultCreateIntent: "create_only", preferenceStatus: "idle", persistenceError: false,
      captureScope: (expectedWorkspaceId, expectedViewerId) => {
        const identity = options.getIdentity();
        if (!identity?.server || !identity.viewerId || !identity.workspaceId ||
          (expectedWorkspaceId !== undefined && identity.workspaceId !== expectedWorkspaceId) ||
          (expectedViewerId !== undefined && identity.viewerId !== expectedViewerId)) return null;
        return { ...identity, generation: get().generation };
      },
      isCurrent: current,
      hydrate: async (scope) => {
        if (!current(scope)) return false;
        if (get().ready && sameSelectionScope(get().scope, scope)) return true;
        const token = ++hydration;
        set({ scope, ready: false, operation: null, operations: [], unresolvedOperations: [], defaultCreateIntent: "create_only", preferenceStatus: "loading" });
        let data: Stored;
        try { data = read(); } catch {
          if (token === hydration && current(scope)) set({ preferenceStatus: "error", persistenceError: true });
          return false;
        }
        await Promise.resolve();
        if (token !== hydration || !current(scope)) return false;
        const saved = data.scopes[selectionScopeKey(scope)];
        const scopeKey = selectionScopeKey(scope);
        const normalize = (record: SelectionOperation): SelectionOperation => ({
          ...record,
          scope,
          status: record.status === "submitting" ? "unknown" as const : record.status,
        });
        const rawList = [
          ...(saved?.operations ?? []),
          ...(saved?.operation ? [saved.operation] : []),
        ];
        const seen = new Set<string>();
        const operations: SelectionOperation[] = [];
        for (const item of rawList) {
          if (seen.has(item.id) || selectionScopeKey(item.scope) !== scopeKey) continue;
          seen.add(item.id);
          operations.push(normalize(item));
        }
        const operation = saved?.operation ? operations.find((item) => item.id === saved.operation!.id) ?? null : null;
        const unresolvedOperations = (saved?.unresolvedOperations ?? []).filter((record) =>
          record.status === "unknown" && !seen.has(record.id) && selectionScopeKey(record.scope) === scopeKey
        ).map((record) => ({ ...record, scope }));
        set({ scope, ready: true, operation, operations, unresolvedOperations, defaultCreateIntent: saved?.defaultCreateIntent ?? "create_only", preferenceStatus: "idle", persistenceError: false });
        return true;
      },
      begin: (action, excerpt, scope) => {
        if (!current(scope) || !get().ready || !sameSelectionScope(get().scope, scope) || !excerpt.text.trim()) return null;
        const id = options.makeId?.() ?? crypto.randomUUID();
        const next: SelectionOperation = {
          id, action, scope: { ...scope }, excerpt: { ...excerpt, source: { ...excerpt.source } },
          draftKey: `selection:${id}`, revision: 0, status: "draft", execution: "none", handoff: "pending",
        };
        const retained = get().operations.filter((item) => item.status !== "saved" && item.id !== id);
        const operations = [...retained, next];
        persist(next, operations);
        set({ operation: next, operations, presentationRevision: get().presentationRevision + 1 });
        return next;
      },
      activate: (id, scope) => {
        const target = find(id, scope);
        if (!target) return false;
        persist(target, get().operations);
        set({ operation: target, presentationRevision: get().presentationRevision + 1 });
        return true;
      },
      update: (id, scope, patch, expectedRevision) => {
        const operation = find(id, scope);
        if (!operation) return false;
        if ((expectedRevision !== undefined && operation.revision !== expectedRevision) ||
          (patch.targetId !== undefined && operation.status !== "draft")) return false;
        upsert({ ...operation, ...patch, revision: operation.revision + 1 });
        return true;
      },
      beginSubmission: (id, scope) => {
        const currentOp = find(id, scope);
        if (!currentOp || currentOp.status !== "draft") return null;
        const next: SelectionOperation = { ...currentOp, status: "submitting", revision: currentOp.revision + 1 };
        const operations = get().operations.map((item) => (item.id === id ? next : item));
        const active = get().operation?.id === id ? next : get().operation;
        // A request may leave this device only after reload can recover its
        // in-flight marker as unknown, even if saving the response later fails.
        if (!persist(active, operations)) return null;
        set({ operation: active, operations });
        return next;
      },
      finishSubmission: (id, scope, result) => {
        const operation = find(id, scope);
        if (!operation) return false;
        if (operation.status !== "submitting" && operation.status !== "unknown") return false;
        if (operation.status === "unknown" && result.status === "draft") return false;
        upsert({ ...operation, ...result, revision: operation.revision + 1 });
        return true;
      },
      consumeHandoff: (id, scope, loadedDraftKey, apply) => {
        if (consuming.has(id)) return false;
        const operation = find(id, scope);
        if (!operation) return false;
        const targetKey = operation.action === "quote" ? operation.targetId : operation.draftKey;
        if (operation.handoff !== "pending" || loadedDraftKey !== targetKey || operation.status !== "draft") return false;
        consuming.add(id);
        let applied: boolean;
        try { applied = apply(); } finally { consuming.delete(id); }
        const latest = find(id, scope);
        if (!applied || !latest || latest.revision !== operation.revision) return false;
        if (operation.action === "quote") {
          remove(id);
        } else {
          upsert({ ...operation, handoff: "consumed", revision: operation.revision + 1 });
        }
        return true;
      },
      discard: (id, scope) => {
        const operation = find(id, scope);
        if (!operation || operation.status === "submitting" || operation.status === "unknown") return false;
        remove(id);
        return true;
      },
      detachUnknown: (id, scope) => {
        const operation = find(id, scope);
        if (!operation || operation.status !== "unknown") return false;
        const operations = get().operations.filter((item) => item.id !== id);
        const active = get().operation?.id === id ? null : get().operation;
        const records = [...get().unresolvedOperations.filter((record) => record.id !== id), operation];
        // Do not release the sole active recovery copy if the device write fails.
        if (!persist(active, operations, get().defaultCreateIntent, records)) return false;
        set({ operation: active, operations, unresolvedOperations: records });
        return true;
      },
      restoreUnknown: (id, scope) => {
        if (!current(scope) || !get().ready || !sameSelectionScope(get().scope, scope)) return false;
        const record = get().unresolvedOperations.find((item) => item.id === id);
        if (!record) return false;
        const remaining = get().unresolvedOperations.filter((item) => item.id !== id);
        const operations = [...get().operations.filter((item) => item.id !== id), record];
        if (!persist(record, operations, get().defaultCreateIntent, remaining)) return false;
        set({ operation: record, operations, unresolvedOperations: remaining, presentationRevision: get().presentationRevision + 1 });
        return true;
      },
      saveDefault: async (intent, scope) => {
        if (!current(scope) || !get().ready || !sameSelectionScope(scope, get().scope) || !intentSchema.safeParse(intent).success) return false;
        const token = ++preferenceWrite;
        set({ preferenceStatus: "saving" });
        await Promise.resolve();
        if (token !== preferenceWrite || !current(scope) || !sameSelectionScope(scope, get().scope)) return false;
        if (!persist(get().operation, get().operations, intent)) { set({ preferenceStatus: "error" }); return false; }
        set({ defaultCreateIntent: intent, preferenceStatus: "idle" });
        return true;
      },
      reset: () => {
        hydration++; preferenceWrite++;
        set({ scope: null, ready: false, generation: get().generation + 1, presentationRevision: 0, operation: null, operations: [], unresolvedOperations: [], defaultCreateIntent: "create_only", preferenceStatus: "idle", persistenceError: false });
      },
    };
  });
}
