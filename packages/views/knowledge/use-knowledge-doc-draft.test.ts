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

  it("does not clobber trailing whitespace in title/summary when server echoes trimmed values", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const v1 = makeDoc({ title: "Note", summary: "Summary" });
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
      result.current.setTitle("Note Two ");
      result.current.setSummary("Summary Two ");
    });
    expect(result.current.isDirty).toBe(true);

    await act(async () => {
      await result.current.handleManualSave();
    });

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Note Two",
        summary: "Summary Two",
      }),
    );

    // Server returns trimmed values with a newer updated_at; local trailing space must survive.
    rerender({
      doc: makeDoc({
        title: "Note Two",
        summary: "Summary Two",
        updated_at: "2026-12-20T00:02:00Z",
      }),
    });
    expect(result.current.title).toBe("Note Two ");
    expect(result.current.summary).toBe("Summary Two ");
    expect(result.current.isDirty).toBe(false);

    // A genuine remote title change still syncs when clean.
    rerender({
      doc: makeDoc({
        title: "Remote Renamed Title",
        summary: "Summary Two",
        updated_at: "2026-12-20T00:03:00Z",
      }),
    });
    expect(result.current.title).toBe("Remote Renamed Title");
  });

  it("serializes overlapping saves and flushes the latest edits after the first save finishes", async () => {
    let resolveFirst!: () => void;
    let activeCalls = 0;
    let maxConcurrentCalls = 0;

    const onSave = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          activeCalls += 1;
          maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);
          if (onSave.mock.calls.length === 1) {
            resolveFirst = () => {
              activeCalls -= 1;
              resolve();
            };
          } else {
            activeCalls -= 1;
            resolve();
          }
        }),
    );

    const doc = makeDoc();
    const { result } = renderHook(() =>
      useKnowledgeDocDraft({
        doc,
        flatFolders: [],
        onSave,
        autosaveDelayMs: 1000,
      }),
    );

    act(() => {
      result.current.setContent("First edit");
    });

    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.handleManualSave();
    });
    expect(onSave).toHaveBeenCalledTimes(1);

    // Edit again and trigger a second save while the first is still in flight.
    act(() => {
      result.current.setContent("Second edit while saving");
      void result.current.handleManualSave();
    });
    expect(onSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst();
      await firstPromise;
    });

    expect(maxConcurrentCalls).toBe(1);
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ content: "First edit" }),
    );
    expect(onSave).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ content: "Second edit while saving" }),
    );
    expect(result.current.isDirty).toBe(false);
  });

  it("persists a revert-to-original edit made mid-save and deduplicates repeated Cmd+S with no new edits", async () => {
    let resolveFirst!: () => void;
    const onSave = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          if (onSave.mock.calls.length === 1) {
            resolveFirst = resolve;
          } else {
            resolve();
          }
        }),
    );

    const doc = makeDoc({ content: "Original body" });
    const { result } = renderHook(() =>
      useKnowledgeDocDraft({
        doc,
        flatFolders: [],
        onSave,
        autosaveDelayMs: 1000,
      }),
    );

    // Edit to new value and start save 1.
    act(() => {
      result.current.setContent("Temporary edit");
    });
    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.handleManualSave();
    });
    expect(onSave).toHaveBeenCalledTimes(1);

    // Revert back to the original content while save 1 is in flight (isDirty temporarily flips false).
    act(() => {
      result.current.setContent("Original body");
    });
    await act(async () => {
      resolveFirst();
      await firstPromise;
    });

    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ content: "Temporary edit" }),
    );
    expect(onSave).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ content: "Original body" }),
    );

    // Repeated Cmd+S with no further changes while in flight must not send a duplicate request.
    onSave.mockClear();
    let resolveThird!: () => void;
    onSave.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveThird = resolve;
        }),
    );
    act(() => {
      result.current.setContent("Final body");
    });
    let thirdPromise!: Promise<void>;
    act(() => {
      thirdPromise = result.current.handleManualSave();
      void result.current.handleManualSave();
    });
    await act(async () => {
      resolveThird();
      await thirdPromise;
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
