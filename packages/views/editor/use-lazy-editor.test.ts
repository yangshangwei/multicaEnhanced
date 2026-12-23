import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useLazyEditor, type LazyEditorHandle } from "./use-lazy-editor";

function makeHandle() {
  return {
    focus: vi.fn(),
    focusAtCoords: vi.fn(),
    uploadFile: vi.fn(),
    insertText: vi.fn(),
  };
}

describe("useLazyEditor", () => {
  it("starts static, activates on intent, focuses at the click coords once ready", () => {
    const handle = makeHandle();
    const editorRef = { current: handle as LazyEditorHandle };
    const { result } = renderHook(() => useLazyEditor({ editorRef }));

    expect(result.current.active).toBe(false);
    expect(result.current.ready).toBe(false);

    act(() => result.current.activate({ x: 10, y: 20 }));
    expect(result.current.active).toBe(true);
    expect(result.current.ready).toBe(false);

    act(() => result.current.onReady());
    expect(result.current.ready).toBe(true);
    expect(handle.focusAtCoords).toHaveBeenCalledWith({ x: 10, y: 20 });
  });

  it("mounts immediately when initialActive is set (unsent draft)", () => {
    const editorRef = { current: makeHandle() as LazyEditorHandle };
    const { result } = renderHook(() => useLazyEditor({ editorRef, initialActive: true }));

    expect(result.current.active).toBe(true);
  });

  it("queues uploads against the stand-in and flushes them on ready", () => {
    const handle = makeHandle();
    const editorRef = { current: handle as LazyEditorHandle };
    const { result } = renderHook(() => useLazyEditor({ editorRef }));

    const file = new File(["x"], "x.txt", { type: "text/plain" });
    act(() => result.current.uploadOrQueue([file]));
    // Queuing summons the editor but must not upload into a dead handle.
    expect(result.current.active).toBe(true);
    expect(handle.uploadFile).not.toHaveBeenCalled();

    act(() => result.current.onReady());
    expect(handle.uploadFile).toHaveBeenCalledWith(file);
  });

  it("resets to the stand-in during the render that changes resetKey", () => {
    const editorRef = { current: makeHandle() as LazyEditorHandle };
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useLazyEditor({ editorRef, resetKey: key }),
      { initialProps: { key: "issue-1" } },
    );

    act(() => result.current.activate());
    act(() => result.current.onReady());
    expect(result.current.ready).toBe(true);

    // Same-render reset: after the rerender that carries the new key, the
    // hook must already report the stand-in state — an effect-based reset
    // would let a keyed editor mount once for the new subject first.
    rerender({ key: "issue-2" });
    expect(result.current.active).toBe(false);
    expect(result.current.ready).toBe(false);
  });

  it("buffers printable keystrokes typed between activate() and onReady() and flushes them in order", () => {
    const handle = makeHandle();
    const editorRef = { current: handle as LazyEditorHandle };
    const { result } = renderHook(() => useLazyEditor({ editorRef }));

    act(() => result.current.activate({ x: 12, y: 24 }));

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "H", cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x", cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "!", cancelable: true }));
      // Modifier chords and IME composing events must be ignored.
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true, cancelable: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, cancelable: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", isComposing: true, cancelable: true }),
      );
    });

    expect(handle.insertText).not.toHaveBeenCalled();

    act(() => result.current.onReady());

    expect(handle.focusAtCoords).toHaveBeenCalledWith({ x: 12, y: 24 });
    expect(handle.insertText).toHaveBeenCalledExactlyOnceWith("Hi!");
    expect(handle.focusAtCoords.mock.invocationCallOrder[0]).toBeLessThan(
      handle.insertText.mock.invocationCallOrder[0]!,
    );
  });

  it("ignores keystrokes aimed at another active input (including checkboxes) while activating", () => {
    const handle = makeHandle();
    const editorRef = { current: handle as LazyEditorHandle };
    const { result } = renderHook(() => useLazyEditor({ editorRef }));

    const otherInput = document.body.appendChild(document.createElement("input"));
    const checkbox = document.body.appendChild(document.createElement("input"));
    checkbox.type = "checkbox";
    try {
      act(() => result.current.activate());
      act(() => {
        otherInput.dispatchEvent(
          new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true }),
        );
        checkbox.dispatchEvent(
          new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
        );
      });
      act(() => result.current.onReady());
      expect(handle.insertText).not.toHaveBeenCalled();
    } finally {
      otherInput.remove();
      checkbox.remove();
    }
  });

  it("supports explicit bufferInput() before and after ready, and clears buffered input on resetKey change", () => {
    const handle = makeHandle();
    const editorRef = { current: handle as LazyEditorHandle };
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useLazyEditor({ editorRef, resetKey: key }),
      { initialProps: { key: "issue-1" } },
    );

    act(() => result.current.bufferInput("draft "));
    act(() => result.current.bufferInput("text"));
    expect(result.current.active).toBe(true);
    expect(handle.insertText).not.toHaveBeenCalled();

    // Switching subject before ready drops stale buffered input.
    rerender({ key: "issue-2" });
    act(() => result.current.activate());
    act(() => result.current.onReady());
    expect(handle.insertText).not.toHaveBeenCalled();

    // Once ready, bufferInput inserts directly.
    act(() => result.current.bufferInput("live"));
    expect(handle.insertText).toHaveBeenCalledExactlyOnceWith("live");
  });
});
