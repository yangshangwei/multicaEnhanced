// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { KnowledgeDocument, KnowledgeFolder } from "@multica/core/types";
import {
  buildKnowledgeFolderTree,
  collectSubtreeFolderIds,
  filterKnowledgeSubtree,
  findKnowledgeFolderNode,
  flattenKnowledgeFolderOptions,
  getKnowledgeFolderBreadcrumbs,
  matchesKnowledgeQuery,
} from "./folder-tree";

function makeFolder(overrides: Partial<KnowledgeFolder> = {}): KnowledgeFolder {
  return {
    id: "f-root",
    parent_id: null,
    name: "Engineering",
    description: "",
    document_count: 0,
    position: 0,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-21T00:00:00Z",
    ...overrides,
  };
}

function makeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-1",
    folder_id: "f-root",
    title: "AGENTS.md",
    summary: "Repository guidelines",
    content: "# Guidelines\n\nRun make test before pushing.",
    tags: ["monorepo"],
    status: "active",
    origin: "manual",
    source_type: "manual",
    source_workspace_id: null,
    source_ref_id: null,
    source_title: "",
    suggested_action: "create",
    suggested_target_doc_id: null,
    distillation_reason: "",
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-21T00:00:00Z",
    published_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

describe("folder-tree subtree helpers", () => {
  const folders: KnowledgeFolder[] = [
    makeFolder({ id: "kb-1", parent_id: null, name: "Engineering", position: 0 }),
    makeFolder({ id: "sub-arch", parent_id: "kb-1", name: "Architecture", position: 0 }),
    makeFolder({ id: "sub-pg", parent_id: "sub-arch", name: "Postgres", position: 0 }),
    makeFolder({ id: "sub-test", parent_id: "kb-1", name: "test", position: 1 }),
    makeFolder({ id: "kb-other", parent_id: null, name: "Other KB", position: 1 }),
  ];

  const docs: KnowledgeDocument[] = [
    makeDoc({
      id: "d-agents",
      folder_id: "kb-1",
      title: "AGENTS.md",
      summary: "Repo structure",
      content: "Maven build commands",
      tags: ["guidelines"],
    }),
    makeDoc({
      id: "d-index",
      folder_id: "sub-pg",
      title: "Concurrent Index Rules",
      summary: "Zero-downtime index creation",
      content: "Use CREATE INDEX CONCURRENTLY",
      tags: ["postgres", "migration"],
    }),
    makeDoc({
      id: "d-e2e",
      folder_id: "sub-test",
      title: "Playwright Checklist",
      summary: "Smoke suite guide",
      content: "Warm up routes first",
      tags: ["e2e"],
    }),
    makeDoc({
      id: "d-other",
      folder_id: "kb-other",
      title: "Unrelated Note",
      summary: "Belongs to another KB",
      content: "Should never appear inside kb-1 subtree",
      tags: ["postgres"],
    }),
  ];

  it("collects subtree ids and ignores documents outside the knowledge base", () => {
    const tree = buildKnowledgeFolderTree(folders);
    const root = findKnowledgeFolderNode(tree, "kb-1")!;
    expect([...collectSubtreeFolderIds(root)].sort()).toEqual([
      "kb-1",
      "sub-arch",
      "sub-pg",
      "sub-test",
    ]);

    const unfiltered = filterKnowledgeSubtree(root, docs, "");
    expect(unfiltered.totalDocCount).toBe(3);
    expect(unfiltered.matchedDocCount).toBe(3);
    expect(unfiltered.subfolderCount).toBe(3);
    expect(unfiltered.subtreeDocCounts.get("kb-1")).toBe(3);
    expect(unfiltered.subtreeDocCounts.get("sub-arch")).toBe(1);
    expect(unfiltered.subtreeDocCounts.get("sub-pg")).toBe(1);
    expect(unfiltered.subtreeDocCounts.get("sub-test")).toBe(1);
    expect(unfiltered.docsByFolder.has("kb-other")).toBe(false);
  });

  it("matches documents across title, summary, content, and tags (case-insensitive)", () => {
    const doc = docs[1]!;
    expect(matchesKnowledgeQuery(doc, "")).toBe(true);
    expect(matchesKnowledgeQuery(doc, "concurrent")).toBe(true);
    expect(matchesKnowledgeQuery(doc, "zero-downtime")).toBe(true);
    expect(matchesKnowledgeQuery(doc, "CREATE INDEX")).toBe(true);
    expect(matchesKnowledgeQuery(doc, "MIGRATION")).toBe(true);
    expect(matchesKnowledgeQuery(doc, "kubernetes")).toBe(false);
  });

  it("keeps ancestor folders visible when searching deep documents and hides non-matching branches", () => {
    const tree = buildKnowledgeFolderTree(folders);
    const root = findKnowledgeFolderNode(tree, "kb-1")!;

    const byContent = filterKnowledgeSubtree(root, docs, "CONCURRENTLY");
    expect(byContent.totalDocCount).toBe(3);
    expect(byContent.matchedDocCount).toBe(1);
    expect(byContent.visibleFolderIds.has("kb-1")).toBe(true);
    expect(byContent.visibleFolderIds.has("sub-arch")).toBe(true);
    expect(byContent.visibleFolderIds.has("sub-pg")).toBe(true);
    expect(byContent.visibleFolderIds.has("sub-test")).toBe(false);
    expect(byContent.docsByFolder.get("sub-pg")?.map((d) => d.id)).toEqual([
      "d-index",
    ]);

    // Matching by folder name keeps that branch visible even if no doc inside matches.
    const byFolderName = filterKnowledgeSubtree(root, docs, "test");
    expect(byFolderName.visibleFolderIds.has("sub-test")).toBe(true);
    expect(byFolderName.visibleFolderIds.has("sub-pg")).toBe(false);

    // Lightweight catalog rows (`content: ""`) still surface when matched by server search IDs.
    const catalogDocs = docs.map((d) => ({ ...d, content: "" }));
    const byServerMatch = filterKnowledgeSubtree(
      root,
      catalogDocs,
      "CONCURRENTLY",
      new Set(["d-index"]),
    );
    expect(byServerMatch.matchedDocCount).toBe(1);
    expect(byServerMatch.visibleFolderIds.has("sub-pg")).toBe(true);
    expect(byServerMatch.docsByFolder.get("sub-pg")?.map((d) => d.id)).toEqual([
      "d-index",
    ]);
  });

  it("flattens nested options and resolves breadcrumbs cleanly", () => {
    const tree = buildKnowledgeFolderTree(folders);
    expect(
      getKnowledgeFolderBreadcrumbs(tree, "sub-pg").map((n) => n.folder.name),
    ).toEqual(["Engineering", "Architecture", "Postgres"]);
    expect(
      flattenKnowledgeFolderOptions(tree).map((opt) => opt.label),
    ).toEqual([
      "Engineering",
      "Engineering / Architecture",
      "Engineering / Architecture / Postgres",
      "Engineering / test",
      "Other KB",
    ]);
  });
});
