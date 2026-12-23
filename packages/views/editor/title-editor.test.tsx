import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";

const mockFocus = vi.hoisted(() => vi.fn());
const mockViewFocus = vi.hoisted(() => vi.fn());
const mockDispatch = vi.hoisted(() => vi.fn());
const mockSetSelection = vi.hoisted(() => vi.fn((selection: unknown) => ({ selection })));
const mockSetContent = vi.hoisted(() => vi.fn());
const mockInsertContent = vi.hoisted(() => vi.fn());
const mockBlur = vi.hoisted(() => vi.fn());
const editorState = vi.hoisted(() => ({
  isFocused: false,
  isDestroyed: false,
  text: "",
  available: true,
  deferOnCreate: false,
}));

vi.mock("../i18n", () => ({
  useT: () => ({ t: (fn: unknown) => (typeof fn === "function" ? "" : "") }),
}));

const editorRef = vi.hoisted<{ current: unknown }>(() => ({ current: null }));
const onCreateFired = vi.hoisted(() => ({ value: false }));
const latestEditorOptions = vi.hoisted<{
  current?: {
    onCreate?: (args: { editor: unknown }) => void;
    onUpdate?: (args: { editor: unknown }) => void;
  };
}>(() => ({}));

vi.mock("@tiptap/react", () => ({
  useEditor: (options?: {
    onCreate?: (args: { editor: unknown }) => void;
    onUpdate?: (args: { editor: unknown }) => void;
  }) => {
    latestEditorOptions.current = options;
    if (!editorState.available) {
      return null;
    }
    if (!editorRef.current) {
      editorRef.current = {
        get isFocused() {
          return editorState.isFocused;
        },
        get isDestroyed() {
          return editorState.isDestroyed;
        },
        commands: {
          focus: mockFocus,
          blur: mockBlur,
          setContent: mockSetContent,
          insertContent: mockInsertContent,
        },
        state: { doc: { type: "doc" }, tr: { setSelection: mockSetSelection } },
        view: { dispatch: mockDispatch, focus: mockViewFocus },
        getText: () => editorState.text,
      };
    }
    if (!onCreateFired.value && !editorState.deferOnCreate) {
      onCreateFired.value = true;
      options?.onCreate?.({ editor: editorRef.current });
    }
    return editorRef.current;
  },
  EditorContent: () => <div data-testid="editor-content" />,
}));

vi.mock("@tiptap/pm/state", () => ({
  Selection: { atEnd: (doc: unknown) => ({ atEndOf: doc }) },
}));

import { createShortcutChord } from "@multica/core/shortcuts";
import {
  TitleEditor,
  titleShortcutSubmitAllowed,
  type TitleEditorRef,
} from "./title-editor";

describe("TitleEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editorState.isFocused = false;
    editorState.isDestroyed = false;
    editorState.text = "";
    editorState.available = true;
    editorState.deferOnCreate = false;
    editorRef.current = null;
    onCreateFired.value = false;
    latestEditorOptions.current = undefined;
  });

  it("syncs editor content when defaultValue changes externally and editor is unfocused", () => {
    editorState.text = "old title";
    const { rerender } = render(<TitleEditor defaultValue="old title" />);

    expect(mockSetContent).not.toHaveBeenCalled();

    rerender(<TitleEditor defaultValue="new title from server" />);

    expect(mockSetContent).toHaveBeenCalledTimes(1);
    expect(mockSetContent).toHaveBeenCalledWith(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "new title from server" }],
          },
        ],
      },
      { emitUpdate: false },
    );
  });

  it("does not overwrite the user's in-flight edits when the editor is focused and dirty", () => {
    editorState.text = "old title";
    const { rerender } = render(<TitleEditor defaultValue="old title" />);

    editorState.isFocused = true;
    editorState.text = "user typed but not yet blurred";

    rerender(<TitleEditor defaultValue="external update" />);

    expect(mockSetContent).not.toHaveBeenCalled();
  });

  // Regression: a focused but clean editor (user clicked in but never typed)
  // must still accept external updates, otherwise the subsequent blur would
  // compare stale editor text to the new server value and silently roll the
  // external update back.
  it("syncs to new defaultValue when editor is focused but clean", () => {
    editorState.text = "old title";
    const { rerender } = render(<TitleEditor defaultValue="old title" />);

    // User clicked into the title field but has not typed anything yet:
    // editor text still equals the previous defaultValue.
    editorState.isFocused = true;
    editorState.text = "old title";

    rerender(<TitleEditor defaultValue="new title from server" />);

    expect(mockSetContent).toHaveBeenCalledTimes(1);
    expect(mockSetContent).toHaveBeenCalledWith(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "new title from server" }],
          },
        ],
      },
      { emitUpdate: false },
    );
  });

  it("short-circuits when editor text already equals incoming defaultValue", () => {
    editorState.text = "same title";
    const { rerender } = render(<TitleEditor defaultValue="same title" />);

    // Force the effect to re-run by rendering with a different prop, then
    // back to the same value. Even an identity-equal prop should be skipped.
    rerender(<TitleEditor defaultValue="same title" />);

    expect(mockSetContent).not.toHaveBeenCalled();
  });

  it("clears the editor when defaultValue transitions to empty", () => {
    editorState.text = "old title";
    const { rerender } = render(<TitleEditor defaultValue="old title" />);

    rerender(<TitleEditor defaultValue="" />);

    expect(mockSetContent).toHaveBeenCalledTimes(1);
    expect(mockSetContent).toHaveBeenCalledWith("", { emitUpdate: false });
  });

  describe("autoFocus", () => {
    beforeEach(() => {
      editorState.deferOnCreate = true;
    });
    afterEach(() => {
      document.body.replaceChildren();
    });

    it("focuses the title at its end immediately on onCreate without a 50ms timer", () => {
      render(<TitleEditor autoFocus />);
      expect(mockViewFocus).not.toHaveBeenCalled();

      act(() => {
        latestEditorOptions.current?.onCreate?.({ editor: editorRef.current });
      });

      expect(mockSetSelection).toHaveBeenCalledWith({ atEndOf: { type: "doc" } });
      expect(mockDispatch).toHaveBeenCalledWith({ selection: { atEndOf: { type: "doc" } } });
      expect(mockViewFocus).toHaveBeenCalledTimes(1);
    });

    // The deferred command focuses in the next animation frame, after the
    // check below could already be stale; the autofocus must not use it.
    it("focuses in the same task as the focus check", () => {
      render(<TitleEditor autoFocus />);
      act(() => {
        latestEditorOptions.current?.onCreate?.({ editor: editorRef.current });
      });
      expect(mockFocus).not.toHaveBeenCalled();
      expect(mockViewFocus).toHaveBeenCalledTimes(1);
    });

    it("still focuses the title when focus sits on a non-text control", () => {
      const button = document.body.appendChild(document.createElement("button"));
      render(<TitleEditor autoFocus />);
      button.focus();
      act(() => {
        latestEditorOptions.current?.onCreate?.({ editor: editorRef.current });
      });
      expect(mockViewFocus).toHaveBeenCalledTimes(1);
    });

    // Regression: autofocus must never steal focus when the user already moved
    // into another text field before onCreate ran.
    it.each([
      // ProseMirror sets the attribute; jsdom does not reflect the property.
      ["a rich-text editor", () => {
        const editable = document.createElement("div");
        editable.setAttribute("contenteditable", "true");
        editable.tabIndex = 0;
        return editable;
      }],
      ["a text input", () => document.createElement("input")],
      ["a textarea", () => document.createElement("textarea")],
    ])("does not steal focus from %s the user moved to first", (_label, make) => {
      const field = document.body.appendChild(make());
      render(<TitleEditor autoFocus />);
      field.focus();
      expect(document.activeElement).toBe(field);
      act(() => {
        latestEditorOptions.current?.onCreate?.({ editor: editorRef.current });
      });
      expect(mockViewFocus).not.toHaveBeenCalled();
      expect(mockFocus).not.toHaveBeenCalled();
    });
  });

  describe("pre-mount focus latch and keystroke buffering", () => {
    beforeEach(() => {
      editorState.available = false;
      editorState.deferOnCreate = true;
    });

    it("latches imperative focus() while editor is null and focuses ProseMirror on onCreate", () => {
      const ref = createRef<TitleEditorRef>();
      const { rerender } = render(<TitleEditor ref={ref} placeholder="Issue title" />);

      const preMountInput = screen.getByPlaceholderText("Issue title");
      expect(preMountInput).toHaveAttribute("data-editor-premount", "title");

      act(() => {
        ref.current?.focus();
      });
      expect(document.activeElement).toBe(preMountInput);
      expect(mockViewFocus).not.toHaveBeenCalled();

      editorState.available = true;
      rerender(<TitleEditor ref={ref} placeholder="Issue title" />);

      act(() => {
        latestEditorOptions.current?.onCreate?.({ editor: editorRef.current });
      });

      expect(mockSetSelection).toHaveBeenCalledWith({ atEndOf: { type: "doc" } });
      expect(mockDispatch).toHaveBeenCalledWith({ selection: { atEndOf: { type: "doc" } } });
      expect(mockViewFocus).toHaveBeenCalledTimes(1);
    });

    it("captures typing in the pre-mount input while editor is null and flushes it into Tiptap on onCreate", () => {
      const ref = createRef<TitleEditorRef>();
      const onChange = vi.fn();
      const { rerender } = render(
        <TitleEditor ref={ref} placeholder="Issue title" onChange={onChange} />,
      );

      const preMountInput = screen.getByPlaceholderText("Issue title");
      fireEvent.focus(preMountInput);
      fireEvent.change(preMountInput, { target: { value: "First-frame title" } });

      expect(ref.current?.getText()).toBe("First-frame title");
      expect(onChange).not.toHaveBeenCalled();

      // Tiptap mounts and renders EditorContent before onCreate fires.
      editorState.available = true;
      rerender(
        <TitleEditor ref={ref} placeholder="Issue title" onChange={onChange} />,
      );
      expect(mockSetContent).not.toHaveBeenCalled();

      // Deferred onCreate injects buffered text, emits onChange, and restores focus.
      act(() => {
        latestEditorOptions.current?.onCreate?.({ editor: editorRef.current });
      });

      expect(mockSetContent).toHaveBeenCalledTimes(1);
      expect(mockSetContent).toHaveBeenCalledWith(
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "First-frame title" }],
            },
          ],
        },
        { emitUpdate: false },
      );
      expect(onChange).toHaveBeenCalledExactlyOnceWith("First-frame title");
      expect(mockViewFocus).toHaveBeenCalledTimes(1);
    });

    it("does not emit spurious onChange or setContent when pre-mount input is untouched", () => {
      const onChange = vi.fn();
      const { rerender } = render(
        <TitleEditor defaultValue="Initial" placeholder="Issue title" onChange={onChange} />,
      );

      editorState.available = true;
      editorState.text = "Initial";
      rerender(
        <TitleEditor defaultValue="Initial" placeholder="Issue title" onChange={onChange} />,
      );

      act(() => {
        latestEditorOptions.current?.onCreate?.({ editor: editorRef.current });
      });

      expect(mockSetContent).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
    });

    it("inserts directly via insertContent once mounted even before deferred onCreate fires", () => {
      editorState.available = true;
      editorState.text = "Fix bug";
      const ref = createRef<TitleEditorRef>();
      render(<TitleEditor ref={ref} defaultValue="Fix bug" />);

      act(() => {
        ref.current?.insertText?.(" now");
      });

      expect(mockInsertContent).toHaveBeenCalledExactlyOnceWith(" now");
      expect(mockSetContent).not.toHaveBeenCalled();
    });
  });
});

// MUL-4931 — which `send` bindings the title's shortcut-submit path honors.
describe("titleShortcutSubmitAllowed", () => {
  it("allows the default Mod+Enter chord", () => {
    expect(
      titleShortcutSubmitAllowed(createShortcutChord("Enter", { primary: true })),
    ).toBe(true);
  });

  it("refuses plain Enter, which the single-line keymap already owns", () => {
    // A user may bind `send` to plain Enter for chat. The title must not
    // inherit it — Enter there means "done", and creating from a half-typed
    // title is the misfire #5532 removed.
    expect(titleShortcutSubmitAllowed(createShortcutChord("Enter"))).toBe(false);
  });

  it("refuses an unbound send action", () => {
    expect(titleShortcutSubmitAllowed(null)).toBe(false);
  });
});
