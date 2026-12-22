import { describe, expect, it } from "vitest";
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
  buildKnowledgeExportFilename,
  formatMarkdownKnowledgeExport,
  parseMarkdownKnowledgeImport,
} from "./markdown";
import {
  clampKnowledgeTreeSidebarWidth,
  createKnowledgeViewStore,
  KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH,
  KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH,
  KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH,
  useKnowledgeViewStore,
} from "./store";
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
    expect(storeB.getState().collapsedFolders).toEqual({ "folder-1": true });
    expect(storeB.getState().openDocTabsByKb).toEqual({});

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
});
