import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  KnowledgeCountsSchema,
  KnowledgeDistillationJobSchema,
  KnowledgeDistillResultSchema,
  KnowledgeDocumentSchema,
  KnowledgeFolderSchema,
  ListKnowledgeDistillationJobsResponseSchema,
  ListKnowledgeDocumentsResponseSchema,
  ListKnowledgeFoldersResponseSchema,
  ListKnowledgeTagsResponseSchema,
  EMPTY_KNOWLEDGE_COUNTS,
  EMPTY_KNOWLEDGE_DISTILLATION_JOB,
  EMPTY_KNOWLEDGE_DISTILL_RESULT,
  EMPTY_KNOWLEDGE_DOCUMENT,
  EMPTY_KNOWLEDGE_FOLDER,
} from "../api/schemas";
import { parseWithFallback } from "../api/schema";
import { accountRouteKey, knowledgePath, parseAccountPath } from "../paths/account";
import {
  beginLocalKnowledgeMutation,
  handlePersonalKnowledgeRealtimeEvent,
  isRecentLocalKnowledgeEcho,
  markLocalKnowledgeMutation,
  patchKnowledgeDocumentInCaches,
  resetLocalKnowledgeEchoes,
} from "./cache";
import {
  buildKnowledgeExportFilename,
  formatMarkdownKnowledgeExport,
  parseMarkdownKnowledgeImport,
} from "./markdown";
import { knowledgeKeys } from "./queries";
import {
  clampKnowledgeTreeSidebarWidth,
  createKnowledgeViewStore,
  KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH,
  KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH,
  KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH,
  useKnowledgeViewStore,
} from "./store";
import type { KnowledgeDocument } from "../types/knowledge";
import type { StorageAdapter } from "../types/storage";

function makeMemoryStorage(): StorageAdapter & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe("knowledge view store", () => {
  it("defaults to grid mode and updates view mode", () => {
    expect(useKnowledgeViewStore.getState().viewMode).toBe("grid");
    useKnowledgeViewStore.getState().setViewMode("list");
    expect(useKnowledgeViewStore.getState().viewMode).toBe("list");
    useKnowledgeViewStore.getState().setViewMode("grid");
  });

  it("clamps sidebar width, persists durable layout preferences, and keeps open tabs session-only", () => {
    expect(clampKnowledgeTreeSidebarWidth(100)).toBe(KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH);
    expect(clampKnowledgeTreeSidebarWidth(999)).toBe(KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH);
    expect(clampKnowledgeTreeSidebarWidth(Number.NaN)).toBe(
      KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH,
    );

    const storage = makeMemoryStorage();
    const storeA = createKnowledgeViewStore(storage);
    storeA.getState().setTreeSidebarWidth(360);
    storeA.getState().setTreeSidebarCollapsed(true);
    storeA.getState().setIntroCollapsed(true);
    storeA.getState().toggleFolderCollapsed("folder-1");
    storeA.getState().openDocTab("kb-1", "doc-1");
    storeA.getState().openDocTab("kb-1", "doc-2");
    storeA.getState().openDocTab("kb-1", "doc-1"); // deduplicates

    expect(storeA.getState().openDocTabsByKb["kb-1"]).toEqual(["doc-1", "doc-2"]);
    storeA.getState().closeDocTab("kb-1", "doc-1");
    expect(storeA.getState().openDocTabsByKb["kb-1"]).toEqual(["doc-2"]);
    storeA.getState().removeDocFromAllTabs("doc-2");
    expect(storeA.getState().openDocTabsByKb["kb-1"]).toEqual([]);

    // Rehydrate a fresh store instance from the same StorageAdapter.
    const storeB = createKnowledgeViewStore(storage);
    expect(storeB.getState().treeSidebarWidth).toBe(360);
    expect(storeB.getState().treeSidebarCollapsed).toBe(true);
    expect(storeB.getState().introCollapsed).toBe(true);
    expect(storeB.getState().collapsedFolders).toEqual({ "folder-1": true });
    expect(storeB.getState().openDocTabsByKb).toEqual({});

    storeB.getState().toggleIntroCollapsed();
    expect(storeB.getState().introCollapsed).toBe(false);
    storeB.getState().resetTreeSidebarWidth();
    expect(storeB.getState().treeSidebarWidth).toBe(
      KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH,
    );
  });
});

describe("personal knowledge path helpers", () => {
  it("builds and parses account knowledge paths across tabs, folders, tags, and docs", () => {
    const docId = "11111111-1111-4111-8111-111111111111";
    const folderId = "22222222-2222-4222-8222-222222222222";

    expect(knowledgePath()).toBe("/account?view=knowledge");
    expect(parseAccountPath("/account?view=knowledge")).toEqual({
      view: "knowledge",
      issueId: null,
      commentId: null,
      knowledgeTab: "all",
      knowledgeDocId: null,
      knowledgeFolderId: null,
      knowledgeTag: null,
    });

    const full = knowledgePath({
      knowledgeTab: "drafts",
      knowledgeDocId: docId,
      knowledgeFolderId: folderId,
      knowledgeTag: "postgres",
    });
    expect(full).toBe(
      `/account?view=knowledge&tab=drafts&doc=${docId}&folder=${folderId}&tag=postgres`,
    );
    expect(parseAccountPath(full)).toEqual({
      view: "knowledge",
      issueId: null,
      commentId: null,
      knowledgeTab: "drafts",
      knowledgeDocId: docId,
      knowledgeFolderId: folderId,
      knowledgeTag: "postgres",
    });
    expect(accountRouteKey(full)).toBe(full);

    // Unfiled sentinel folder is valid; invalid UUIDs or unknown tabs are rejected.
    expect(parseAccountPath("/account?view=knowledge&folder=unfiled")?.view).toBe("knowledge");
    expect(parseAccountPath("/account?view=knowledge&tab=invalid")).toBeNull();
    expect(parseAccountPath("/account?view=knowledge&doc=not-a-uuid")).toBeNull();
    expect(parseAccountPath("/account?view=knowledge&issue=" + docId)).toBeNull();
  });
});

describe("personal knowledge API schemas", () => {
  it("falls back safely on malformed payloads", () => {
    expect(
      parseWithFallback(null, KnowledgeDocumentSchema, EMPTY_KNOWLEDGE_DOCUMENT, {
        endpoint: "GET /api/me/knowledge/documents/{id}",
      }),
    ).toEqual(EMPTY_KNOWLEDGE_DOCUMENT);

    expect(
      parseWithFallback({ documents: "corrupt" }, ListKnowledgeDocumentsResponseSchema, { documents: [] }, {
        endpoint: "GET /api/me/knowledge/documents",
      }),
    ).toEqual({ documents: [] });

    expect(
      parseWithFallback("not-json-object", ListKnowledgeFoldersResponseSchema, { folders: [] }, {
        endpoint: "GET /api/me/knowledge/folders",
      }),
    ).toEqual({ folders: [] });

    expect(
      parseWithFallback(123, KnowledgeFolderSchema, EMPTY_KNOWLEDGE_FOLDER, {
        endpoint: "POST /api/me/knowledge/folders",
      }),
    ).toEqual(EMPTY_KNOWLEDGE_FOLDER);

    expect(
      parseWithFallback(undefined, KnowledgeCountsSchema, EMPTY_KNOWLEDGE_COUNTS, {
        endpoint: "GET /api/me/knowledge/counts",
      }),
    ).toEqual(EMPTY_KNOWLEDGE_COUNTS);

    expect(
      parseWithFallback(null, KnowledgeDistillResultSchema, EMPTY_KNOWLEDGE_DISTILL_RESULT, {
        endpoint: "POST /api/me/knowledge/distill",
      }),
    ).toEqual(EMPTY_KNOWLEDGE_DISTILL_RESULT);

    expect(
      parseWithFallback({ tags: "corrupt" }, ListKnowledgeTagsResponseSchema, { tags: [] }, {
        endpoint: "GET /api/me/knowledge/tags",
      }),
    ).toEqual({ tags: [] });
  });

  it("coerces unknown enum strings cleanly on partial document responses", () => {
    const parsed = KnowledgeDocumentSchema.parse({
      id: "doc-1",
      title: "Runbook",
      tags: "not-an-array",
      status: "future_status",
      origin: "future_origin",
      source_type: "future_source",
      suggested_action: "future_action",
    });
    expect(parsed.id).toBe("doc-1");
    expect(parsed.tags).toEqual([]);
    expect(parsed.status).toBe("active");
    expect(parsed.origin).toBe("manual");
    expect(parsed.source_type).toBe("manual");
    expect(parsed.suggested_action).toBe("create");
  });

  it("defaults missing or malformed folder description and document_count safely", () => {
    // Older backend payload omitting description and document_count.
    const legacy = KnowledgeFolderSchema.parse({
      id: "folder-legacy",
      parent_id: null,
      name: "Architecture",
      position: 0,
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:00:00Z",
    });
    expect(legacy.description).toBe("");
    expect(legacy.document_count).toBe(0);

    // Malformed field types coerce to safe defaults instead of throwing.
    const corrupt = KnowledgeFolderSchema.parse({
      id: "folder-corrupt",
      name: "Runbooks",
      description: 42,
      document_count: -5,
    });
    expect(corrupt.description).toBe("");
    expect(corrupt.document_count).toBe(0);

    // Valid description and document_count pass through intact.
    const valid = KnowledgeFolderSchema.parse({
      id: "folder-ok",
      name: "Playbooks",
      description: "Production incident playbooks",
      document_count: 7,
    });
    expect(valid.description).toBe("Production incident playbooks");
    expect(valid.document_count).toBe(7);
  });

  it("falls back safely on malformed distillation job payloads", () => {
    expect(
      parseWithFallback(
        { jobs: "corrupt" },
        ListKnowledgeDistillationJobsResponseSchema,
        { jobs: [] },
        { endpoint: "GET /api/me/knowledge/distillation-jobs" },
      ),
    ).toEqual({ jobs: [] });

    expect(
      parseWithFallback(
        null,
        KnowledgeDistillationJobSchema,
        EMPTY_KNOWLEDGE_DISTILLATION_JOB,
        { endpoint: "POST /api/me/knowledge/distillation-jobs/{id}/retry" },
      ),
    ).toEqual(EMPTY_KNOWLEDGE_DISTILLATION_JOB);

    const parsed = KnowledgeDistillationJobSchema.parse({
      id: "job-1",
      source_type: "future_source",
      status: "future_status",
      trigger_mode: "future_mode",
      source_message_count: -3,
      error_code: 123,
    });
    expect(parsed.id).toBe("job-1");
    expect(parsed.source_type).toBe("manual");
    expect(parsed.status).toBe("failed");
    expect(parsed.trigger_mode).toBe("auto");
    expect(parsed.source_message_count).toBe(0);
    expect(parsed.error_code).toBe("");
  });
});

describe("personal knowledge markdown import/export helpers", () => {
  it("parses frontmatter title, summary, inline/list tags, and strips leading H1 when title is absent", () => {
    const withFrontmatter = [
      "---",
      'title: "PG17 Migration Guide"',
      "summary: Lock-free index checklist",
      "tags: [Postgres, #SQL, sql]",
      "---",
      "",
      "Always use CREATE INDEX CONCURRENTLY.",
    ].join("\n");
    expect(parseMarkdownKnowledgeImport(withFrontmatter, "fallback.md")).toEqual({
      title: "PG17 Migration Guide",
      summary: "Lock-free index checklist",
      tags: ["postgres", "sql"],
      content: "Always use CREATE INDEX CONCURRENTLY.",
    });

    const withListTagsAndH1 = [
      "---",
      "tags:",
      "  - Backend",
      "  - Runbook",
      "---",
      "",
      "# Incident Playbook",
      "",
      "Step 1: inspect logs.",
    ].join("\n");
    expect(parseMarkdownKnowledgeImport(withListTagsAndH1, "play.md")).toEqual({
      title: "Incident Playbook",
      summary: "",
      tags: ["backend", "runbook"],
      content: "Step 1: inspect logs.",
    });

    const plainBody = "Just raw notes without heading.";
    expect(parseMarkdownKnowledgeImport(plainBody, "deploy-notes.md")).toEqual({
      title: "deploy-notes",
      summary: "",
      tags: [],
      content: "Just raw notes without heading.",
    });
  });

  it("formats markdown exports with frontmatter and safe filenames", () => {
    const exported = formatMarkdownKnowledgeExport({
      title: "Cache: Invalidation",
      summary: "How cache keys reset",
      tags: ["Redis", "Cache"],
      content: "## Rules\n\nInvalidate on write.",
    });
    expect(exported).toContain('title: "Cache: Invalidation"');
    expect(exported).toContain("summary: How cache keys reset");
    expect(exported).toContain("tags: [redis, cache]");
    expect(exported).toContain("# Cache: Invalidation\n\n## Rules");

    // Round-trip through import preserves fields cleanly.
    const roundTripped = parseMarkdownKnowledgeImport(exported);
    expect(roundTripped.title).toBe("Cache: Invalidation");
    expect(roundTripped.summary).toBe("How cache keys reset");
    expect(roundTripped.tags).toEqual(["redis", "cache"]);

    expect(buildKnowledgeExportFilename('API / Auth: "Guide"')).toBe("API - Auth- -Guide.md");
    expect(buildKnowledgeExportFilename("   ")).toBe("knowledge-note.md");
  });

  it("parses ListKnowledgeDocumentsResponseSchema has_more leniently", () => {
    const withMore = parseWithFallback(
      { documents: [], has_more: true },
      ListKnowledgeDocumentsResponseSchema,
      { documents: [], has_more: false },
      { endpoint: "test:list-docs-has-more" },
    );
    expect(withMore.has_more).toBe(true);

    const legacy = parseWithFallback(
      { documents: [] },
      ListKnowledgeDocumentsResponseSchema,
      { documents: [], has_more: false },
      { endpoint: "test:list-docs-legacy" },
    );
    expect(legacy.has_more).toBe(false);

    const malformed = parseWithFallback(
      { documents: [], has_more: "yes" },
      ListKnowledgeDocumentsResponseSchema,
      { documents: [], has_more: false },
      { endpoint: "test:list-docs-malformed" },
    );
    expect(malformed.has_more).toBe(false);
  });

  it("patches cached detail and lightweight list in place with zero invalidations on content/title autosave", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const baseDoc: KnowledgeDocument = {
      ...EMPTY_KNOWLEDGE_DOCUMENT,
      id: "doc-1",
      folder_id: "folder-1",
      title: "Original",
      summary: "Old summary",
      content: "Old body",
      tags: ["go"],
      status: "active",
      updated_at: "2026-12-22T00:00:00Z",
    };

    const catalogKey = knowledgeKeys.documentList({
      status: "active",
      include_content: false,
      limit: 200,
    });
    const fullKey = knowledgeKeys.documentList({
      status: "active",
      include_content: true,
      limit: 50,
    });
    qc.setQueryData(knowledgeKeys.documentDetail("doc-1"), baseDoc);
    qc.setQueryData(catalogKey, [{ ...baseDoc, content: "" }]);
    qc.setQueryData(fullKey, [baseDoc]);

    const updatedDoc: KnowledgeDocument = {
      ...baseDoc,
      title: "Edited Title",
      content: "Updated markdown body",
      updated_at: "2026-12-22T00:01:00Z",
    };
    patchKnowledgeDocumentInCaches(qc, updatedDoc, baseDoc);

    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(qc.getQueryData<KnowledgeDocument>(knowledgeKeys.documentDetail("doc-1"))?.content).toBe(
      "Updated markdown body",
    );
    const patchedCatalog = qc.getQueryData<KnowledgeDocument[]>(catalogKey);
    expect(patchedCatalog?.[0]?.title).toBe("Edited Title");
    // Lightweight catalog list must stay content-free after patch.
    expect(patchedCatalog?.[0]?.content).toBe("");
    const patchedFull = qc.getQueryData<KnowledgeDocument[]>(fullKey);
    expect(patchedFull?.[0]?.content).toBe("Updated markdown body");

    // Moving folders invalidates only folders + documents and removes from mismatched folder list.
    const folderScopedKey = knowledgeKeys.documentList({
      status: "active",
      folder_id: "folder-1",
      include_content: false,
      limit: 200,
    });
    qc.setQueryData(folderScopedKey, [{ ...updatedDoc, content: "" }]);
    patchKnowledgeDocumentInCaches(
      qc,
      { ...updatedDoc, folder_id: "folder-2" },
      updatedDoc,
    );
    expect(qc.getQueryData<KnowledgeDocument[]>(folderScopedKey)).toEqual([]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: knowledgeKeys.folders() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: knowledgeKeys.documents() });
  });

  it("suppresses recent local WS echoes and scopes remote knowledge:changed invalidations", () => {
    resetLocalKnowledgeEchoes();
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    markLocalKnowledgeMutation("document_updated", "doc-1", 1000);
    expect(
      isRecentLocalKnowledgeEcho(
        { action: "document_updated", document_id: "doc-1" },
        1500,
      ),
    ).toBe(true);
    // Consumed once so a second remote event for the same doc is not dropped.
    expect(
      isRecentLocalKnowledgeEcho(
        { action: "document_updated", document_id: "doc-1" },
        1501,
      ),
    ).toBe(false);

    markLocalKnowledgeMutation("document_updated", "doc-2");
    handlePersonalKnowledgeRealtimeEvent(qc, {
      action: "document_updated",
      document_id: "doc-2",
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Remote distillation job transition refreshes distillation jobs and sidebar health counts.
    handlePersonalKnowledgeRealtimeEvent(qc, {
      action: "distillation_job_updated",
      status: "failed",
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: knowledgeKeys.distillationJobsAll(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: knowledgeKeys.counts(),
    });

    invalidateSpy.mockClear();
    handlePersonalKnowledgeRealtimeEvent(qc, {
      action: "folder_updated",
      folder_id: "folder-9",
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: knowledgeKeys.folders(),
    });
  });

  it("suppresses WS echoes that arrive before HTTP finalize and cancels cleanly on error", () => {
    resetLocalKnowledgeEchoes();

    // Case 1: WS echo beats HTTP response; finalize() must not leave a stale marker.
    const fastWsHandle = beginLocalKnowledgeMutation("document_updated", "doc-fast", 1000);
    expect(
      isRecentLocalKnowledgeEcho(
        { action: "document_updated", document_id: "doc-fast" },
        1020,
      ),
    ).toBe(true);
    fastWsHandle.finalize(1030);
    expect(
      isRecentLocalKnowledgeEcho(
        { action: "document_updated", document_id: "doc-fast" },
        1040,
      ),
    ).toBe(false);

    // Case 2: HTTP finishes first; post-finalize WS echo within TTL is suppressed.
    const slowWsHandle = beginLocalKnowledgeMutation("document_updated", "doc-slow", 2000);
    slowWsHandle.finalize(2050);
    expect(
      isRecentLocalKnowledgeEcho(
        { action: "document_updated", document_id: "doc-slow" },
        2500,
      ),
    ).toBe(true);

    // Case 3: Failed mutation cancels its marker so genuine remote updates still sync.
    const failedHandle = beginLocalKnowledgeMutation("document_updated", "doc-err", 3000);
    failedHandle.cancel();
    expect(
      isRecentLocalKnowledgeEcho(
        { action: "document_updated", document_id: "doc-err" },
        3050,
      ),
    ).toBe(false);
  });

  it("parses knowledge kind and distillation health counts leniently for backward compatibility", () => {
    const legacyDoc = parseWithFallback(
      { id: "d1", title: "Legacy Note" },
      KnowledgeDocumentSchema,
      EMPTY_KNOWLEDGE_DOCUMENT,
      { endpoint: "test:legacy-doc-kind" },
    );
    expect(legacyDoc.kind).toBe("note");

    const invalidKindDoc = parseWithFallback(
      { id: "d2", title: "Future Kind", kind: "diagram" },
      KnowledgeDocumentSchema,
      EMPTY_KNOWLEDGE_DOCUMENT,
      { endpoint: "test:invalid-doc-kind" },
    );
    expect(invalidKindDoc.kind).toBe("note");

    const cardDoc = parseWithFallback(
      { id: "d3", title: "Spec Card", kind: "card" },
      KnowledgeDocumentSchema,
      EMPTY_KNOWLEDGE_DOCUMENT,
      { endpoint: "test:card-doc-kind" },
    );
    expect(cardDoc.kind).toBe("card");

    const legacyCounts = parseWithFallback(
      { active: 4, draft: 1, archived: 0 },
      KnowledgeCountsSchema,
      EMPTY_KNOWLEDGE_COUNTS,
      { endpoint: "test:legacy-counts" },
    );
    expect(legacyCounts).toMatchObject({
      active: 4,
      draft: 1,
      archived: 0,
      llm_configured: false,
      distillation_queued: 0,
      distillation_running: 0,
      distillation_failed: 0,
    });

    const liveCounts = parseWithFallback(
      {
        active: 4,
        draft: 1,
        archived: 0,
        llm_configured: true,
        distillation_queued: 2,
        distillation_running: 1,
        distillation_failed: "bad",
      },
      KnowledgeCountsSchema,
      EMPTY_KNOWLEDGE_COUNTS,
      { endpoint: "test:live-counts" },
    );
    expect(liveCounts).toMatchObject({
      llm_configured: true,
      distillation_queued: 2,
      distillation_running: 1,
      distillation_failed: 0,
    });
  });
});
