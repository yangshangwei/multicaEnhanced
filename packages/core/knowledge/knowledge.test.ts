import { describe, expect, it } from "vitest";
import {
  KnowledgeCountsSchema,
  KnowledgeDistillResultSchema,
  KnowledgeDocumentSchema,
  KnowledgeFolderSchema,
  ListKnowledgeDocumentsResponseSchema,
  ListKnowledgeFoldersResponseSchema,
  ListKnowledgeTagsResponseSchema,
  EMPTY_KNOWLEDGE_COUNTS,
  EMPTY_KNOWLEDGE_DISTILL_RESULT,
  EMPTY_KNOWLEDGE_DOCUMENT,
  EMPTY_KNOWLEDGE_FOLDER,
} from "../api/schemas";
import { parseWithFallback } from "../api/schema";
import { accountRouteKey, knowledgePath, parseAccountPath } from "../paths/account";
import { useKnowledgeViewStore } from "./store";

describe("knowledge view store", () => {
  it("defaults to grid mode and updates view mode", () => {
    expect(useKnowledgeViewStore.getState().viewMode).toBe("grid");
    useKnowledgeViewStore.getState().setViewMode("list");
    expect(useKnowledgeViewStore.getState().viewMode).toBe("list");
    useKnowledgeViewStore.getState().setViewMode("grid");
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
});
