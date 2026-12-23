/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setApiInstance } from "../api";
import type { ApiClient } from "../api/client";
import { EMPTY_KNOWLEDGE_DOCUMENT, EMPTY_KNOWLEDGE_FOLDER } from "../api/schemas";
import type { KnowledgeDocument, KnowledgeFolder } from "../types/knowledge";
import { isRecentLocalKnowledgeEcho, resetLocalKnowledgeEchoes } from "./cache";
import { useUpdateKnowledgeDocument, useUpdateKnowledgeFolder } from "./mutations";
import { knowledgeKeys } from "./queries";

function createWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

describe("knowledge optimistic mutations", () => {
  let qc: QueryClient;

  beforeEach(() => {
    resetLocalKnowledgeEchoes();
    qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });

  afterEach(() => {
    cleanup();
    qc.clear();
    resetLocalKnowledgeEchoes();
    vi.restoreAllMocks();
  });

  it("optimistically updates folder metadata, preserves WS echo suppression, and reconciles on success", async () => {
    const folder: KnowledgeFolder = {
      ...EMPTY_KNOWLEDGE_FOLDER,
      id: "folder-1",
      name: "Architecture",
      description: "Old desc",
      position: 1,
    };
    qc.setQueryData(knowledgeKeys.folders(), [folder]);

    let resolveWrite!: (value: KnowledgeFolder) => void;
    const updateKnowledgeFolder = vi.fn(
      () => new Promise<KnowledgeFolder>((resolve) => { resolveWrite = resolve; }),
    );
    setApiInstance({ updateKnowledgeFolder } as unknown as ApiClient);

    const { result } = renderHook(() => useUpdateKnowledgeFolder(), {
      wrapper: createWrapper(qc),
    });

    let pending!: Promise<KnowledgeFolder>;
    await act(async () => {
      pending = result.current.mutateAsync({
        id: "folder-1",
        input: { name: "System Design" },
      });
    });

    // Optimistically patched while request is in flight without clobbering untouched fields.
    expect(qc.getQueryData<KnowledgeFolder[]>(knowledgeKeys.folders())).toEqual([
      { ...folder, name: "System Design", description: "Old desc" },
    ]);
    // Local WS echo arriving in flight is suppressed.
    expect(
      isRecentLocalKnowledgeEcho({ action: "folder_updated", folder_id: "folder-1" }),
    ).toBe(true);

    const serverFolder: KnowledgeFolder = {
      ...folder,
      name: "System Design",
      updated_at: "2026-12-23T01:00:00Z",
    };
    await act(async () => {
      resolveWrite(serverFolder);
      await pending;
    });

    expect(qc.getQueryData<KnowledgeFolder[]>(knowledgeKeys.folders())).toEqual([serverFolder]);
    expect(qc.getQueryState(knowledgeKeys.folders())?.isInvalidated).toBe(true);
  });

  it("rolls back folder cache and cancels echo suppression on error", async () => {
    const folder: KnowledgeFolder = {
      ...EMPTY_KNOWLEDGE_FOLDER,
      id: "folder-1",
      name: "Architecture",
      description: "Original",
    };
    qc.setQueryData(knowledgeKeys.folders(), [folder]);

    let rejectWrite!: (err: Error) => void;
    setApiInstance({
      updateKnowledgeFolder: vi.fn(
        () => new Promise<never>((_resolve, reject) => { rejectWrite = reject; }),
      ),
    } as unknown as ApiClient);

    const { result } = renderHook(() => useUpdateKnowledgeFolder(), {
      wrapper: createWrapper(qc),
    });

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current
        .mutateAsync({ id: "folder-1", input: { name: "Renamed" } })
        .catch((err) => err);
    });

    expect(qc.getQueryData<KnowledgeFolder[]>(knowledgeKeys.folders())?.[0]?.name).toBe("Renamed");

    await act(async () => {
      rejectWrite(new Error("server unavailable"));
      await pending;
    });

    expect(qc.getQueryData<KnowledgeFolder[]>(knowledgeKeys.folders())).toEqual([folder]);
    // Cancelled echo handle must not swallow subsequent remote WS events.
    expect(
      isRecentLocalKnowledgeEcho({ action: "folder_updated", folder_id: "folder-1" }),
    ).toBe(false);
  });

  it("optimistically updates document detail and lists, preserves lightweight list projection, and invalidates changed projections on success", async () => {
    const doc: KnowledgeDocument = {
      ...EMPTY_KNOWLEDGE_DOCUMENT,
      id: "doc-1",
      folder_id: "folder-1",
      kind: "note",
      title: "Original Title",
      summary: "Old summary",
      content: "Original body",
      tags: ["go"],
      status: "active",
    };
    const detailKey = knowledgeKeys.documentDetail("doc-1");
    const fullListKey = knowledgeKeys.documentList({ status: "active", include_content: true });
    const lightListKey = knowledgeKeys.documentList({ status: "active", include_content: false });
    const oldFolderKey = knowledgeKeys.documentList({
      status: "active",
      folder_id: "folder-1",
      include_content: false,
    });
    qc.setQueryData(detailKey, doc);
    qc.setQueryData(fullListKey, [doc]);
    qc.setQueryData(lightListKey, [{ ...doc, content: "" }]);
    qc.setQueryData(oldFolderKey, [{ ...doc, content: "" }]);

    let resolveWrite!: (value: KnowledgeDocument) => void;
    setApiInstance({
      updateKnowledgeDocument: vi.fn(
        () => new Promise<KnowledgeDocument>((resolve) => { resolveWrite = resolve; }),
      ),
    } as unknown as ApiClient);

    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useUpdateKnowledgeDocument(), {
      wrapper: createWrapper(qc),
    });

    let pending!: Promise<KnowledgeDocument>;
    await act(async () => {
      pending = result.current.mutateAsync({
        id: "doc-1",
        input: { title: "Updated Title", folder_id: "folder-2", content: "New body" },
      });
    });

    expect(qc.getQueryData<KnowledgeDocument>(detailKey)?.title).toBe("Updated Title");
    expect(qc.getQueryData<KnowledgeDocument>(detailKey)?.folder_id).toBe("folder-2");
    expect(qc.getQueryData<KnowledgeDocument[]>(fullListKey)?.[0]?.content).toBe("New body");
    expect(qc.getQueryData<KnowledgeDocument[]>(lightListKey)?.[0]?.content).toBe("");
    expect(qc.getQueryData<KnowledgeDocument[]>(lightListKey)?.[0]?.title).toBe("Updated Title");
    expect(qc.getQueryData<KnowledgeDocument[]>(oldFolderKey)).toEqual([]);
    expect(
      isRecentLocalKnowledgeEcho({ action: "document_updated", document_id: "doc-1" }),
    ).toBe(true);

    const serverDoc: KnowledgeDocument = {
      ...doc,
      title: "Updated Title",
      folder_id: "folder-2",
      content: "New body",
      updated_at: "2026-12-23T02:00:00Z",
    };
    await act(async () => {
      resolveWrite(serverDoc);
      await pending;
    });

    // Because onSuccess diffs against the pre-optimistic snapshot, folder_id change
    // still triggers folders + documents invalidation.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: knowledgeKeys.folders() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: knowledgeKeys.documents() });
    expect(qc.getQueryData<KnowledgeDocument>(detailKey)).toEqual(serverDoc);
  });

  it("rolls back document detail and list caches on error", async () => {
    const doc: KnowledgeDocument = {
      ...EMPTY_KNOWLEDGE_DOCUMENT,
      id: "doc-1",
      folder_id: "folder-1",
      title: "Original Title",
      content: "Original body",
      tags: ["go"],
      status: "active",
    };
    const detailKey = knowledgeKeys.documentDetail("doc-1");
    const folderListKey = knowledgeKeys.documentList({
      status: "active",
      folder_id: "folder-1",
      include_content: false,
    });
    qc.setQueryData(detailKey, doc);
    qc.setQueryData(folderListKey, [{ ...doc, content: "" }]);

    let rejectWrite!: (err: Error) => void;
    setApiInstance({
      updateKnowledgeDocument: vi.fn(
        () => new Promise<never>((_resolve, reject) => { rejectWrite = reject; }),
      ),
    } as unknown as ApiClient);

    const { result } = renderHook(() => useUpdateKnowledgeDocument(), {
      wrapper: createWrapper(qc),
    });

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current
        .mutateAsync({ id: "doc-1", input: { title: "Failed Edit", folder_id: "folder-2" } })
        .catch((err) => err);
    });

    expect(qc.getQueryData<KnowledgeDocument>(detailKey)?.title).toBe("Failed Edit");
    expect(qc.getQueryData<KnowledgeDocument[]>(folderListKey)).toEqual([]);

    await act(async () => {
      rejectWrite(new Error("network error"));
      await pending;
    });

    expect(qc.getQueryData<KnowledgeDocument>(detailKey)).toEqual(doc);
    expect(qc.getQueryData<KnowledgeDocument[]>(folderListKey)).toEqual([{ ...doc, content: "" }]);
    expect(
      isRecentLocalKnowledgeEcho({ action: "document_updated", document_id: "doc-1" }),
    ).toBe(false);
  });

  it("does not clobber unrelated document lists or resurrect cleared caches on error rollback", async () => {
    const doc1: KnowledgeDocument = {
      ...EMPTY_KNOWLEDGE_DOCUMENT,
      id: "doc-1",
      folder_id: "folder-1",
      title: "Doc 1",
      status: "active",
    };
    const doc2: KnowledgeDocument = {
      ...EMPTY_KNOWLEDGE_DOCUMENT,
      id: "doc-2",
      folder_id: "folder-9",
      title: "Doc 2",
      status: "active",
    };
    const detailKey = knowledgeKeys.documentDetail("doc-1");
    const unrelatedListKey = knowledgeKeys.documentList({
      status: "active",
      folder_id: "folder-9",
      include_content: false,
    });
    qc.setQueryData(detailKey, doc1);
    qc.setQueryData(unrelatedListKey, [doc2]);

    let rejectWrite!: (err: Error) => void;
    setApiInstance({
      updateKnowledgeDocument: vi.fn(
        () => new Promise<never>((_resolve, reject) => { rejectWrite = reject; }),
      ),
    } as unknown as ApiClient);

    const { result } = renderHook(() => useUpdateKnowledgeDocument(), {
      wrapper: createWrapper(qc),
    });

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current
        .mutateAsync({ id: "doc-1", input: { title: "Edited" } })
        .catch((err) => err);
    });

    // While doc-1 update is in flight, unrelated list updates and detail is cleared (e.g., disconnect/logout).
    const doc2Updated = { ...doc2, title: "Doc 2 Fresh" };
    qc.setQueryData(unrelatedListKey, [doc2Updated]);
    qc.removeQueries({ queryKey: detailKey });

    await act(async () => {
      rejectWrite(new Error("network error"));
      await pending;
    });

    expect(qc.getQueryData<KnowledgeDocument[]>(unrelatedListKey)).toEqual([doc2Updated]);
    expect(qc.getQueryData(detailKey)).toBeUndefined();
  });
});
