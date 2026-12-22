import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeDocument } from "@multica/core/types";
import { useKnowledgeDocDraft } from "./use-knowledge-doc-draft";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@multica/ui/lib/clipboard", () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

vi.mock("../i18n", () => ({
  useT: () => ({
    t: (selector: (dict: Record<string, Record<string, string>>) => string) =>
      selector({
        list: { untitled: "Untitled" },
        errors: { save_failed: "Save failed" },
        editor: {
          folder_none: "Unfiled",
          reference_copied: "Copied",
        },
      }),
  }),
}));

function makeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-1",
    folder_id: "folder-1",
    title: "Original title",
    summary: "Original summary",
    content: "Original body",
    tags: ["alpha"],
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
    updated_at: "2026-12-20T00:00:00Z",
    published_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

describe("useKnowledgeDocDraft", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("syncs incoming remote updates when clean and never clobbers them via autosave", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const v1 = makeDoc();
    const { result, rerender } = renderHook(
      ({ doc }) =>
        useKnowledgeDocDraft({
          doc,
          flatFolders: [],
          onSave,
          autosaveDelayMs: 1000,
        }),
      { initialProps: { doc: v1 } },
    );

    expect(result.current.isDirty).toBe(false);
    expect(result.current.content).toBe("Original body");

    // Simulate agent or another tab updating the document remotely
    const v2 = makeDoc({
      title: "Agent updated title",
      content: "Agent updated body",
      updated_at: "2026-12-20T00:05:00Z",
    });
    rerender({ doc: v2 });

    expect(result.current.title).toBe("Agent updated title");
    expect(result.current.content).toBe("Agent updated body");
    expect(result.current.isDirty).toBe(false);

    // Advance well past the autosave window: must NEVER overwrite v2 with v1
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(onSave).not.toHaveBeenCalled();
  });

  it("flushes unsaved local edits on unmount within the autosave debounce window", () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const doc = makeDoc();
    const { result, unmount } = renderHook(() =>
      useKnowledgeDocDraft({
        doc,
        flatFolders: [],
        onSave,
        autosaveDelayMs: 1000,
      }),
    );

    act(() => {
      result.current.setContent("Typed right before switching tabs");
    });
    expect(result.current.isDirty).toBe(true);
    expect(onSave).not.toHaveBeenCalled();

    // Unmount before the 1000ms autosave timer fires
    unmount();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "Typed right before switching tabs",
      }),
    );
  });

  it("preserves unsaved local edits if a remote update arrives while dirty", () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const v1 = makeDoc();
    const { result, rerender } = renderHook(
      ({ doc }) =>
        useKnowledgeDocDraft({
          doc,
          flatFolders: [],
          onSave,
          autosaveDelayMs: 1000,
        }),
      { initialProps: { doc: v1 } },
    );

    act(() => {
      result.current.setContent("Local work in progress");
    });

    const v2 = makeDoc({
      content: "Concurrent remote content",
      updated_at: "2026-12-20T00:05:00Z",
    });
    rerender({ doc: v2 });

    expect(result.current.content).toBe("Local work in progress");
    expect(result.current.isDirty).toBe(true);
  });
});
