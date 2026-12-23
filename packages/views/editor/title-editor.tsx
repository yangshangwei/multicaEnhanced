"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import Placeholder from "@tiptap/extension-placeholder";
import {
  getShortcut,
  isPlainShortcut,
  type ShortcutChord,
} from "@multica/core/shortcuts";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { createSubmitShortcutExtension } from "./extensions/submit-shortcut";
import "./title-editor.css";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TitleEditorProps {
  defaultValue?: string;
  placeholder?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-required"?: boolean;
  "aria-invalid"?: boolean;
  className?: string;
  autoFocus?: boolean;
  onSubmit?: () => void;
  /**
   * Fires on the configured `send` chord, independent of `onSubmit`'s plain
   * Enter path. Hosts that submit on plain Enter pass `onSubmit`; hosts that
   * want an explicit chord (create-issue, MUL-4931) pass this instead.
   *
   * Plain Enter is deliberately never a trigger here even when `send` is
   * configured as plain Enter: the keymap below already owns that key for
   * "finish editing", and this single-line editor has no newline to trade it
   * against. Shadowing it would silently create from a half-typed title —
   * exactly what #5532 removed.
   */
  onSubmitShortcut?: () => void;
  onBlur?: (value: string) => void;
  onChange?: (value: string) => void;
  /**
   * Called once when the Tiptap instance exists and its DOM is attached
   * (creation is deferred past first paint by `immediatelyRender: false`).
   * Same contract as ContentEditorProps.onReady.
   */
  onReady?: () => void;
}

interface TitleEditorRef {
  getText: () => string;
  focus: () => void;
  /**
   * Focus and place the caret at the document position under the given
   * viewport coordinates — same contract as ContentEditorRef.focusAtCoords,
   * so readonly-first hosts (useLazyEditor) can treat both editors alike.
   * Must be called while the editor element is laid out (not display: none).
   */
  focusAtCoords: (coords: { x: number; y: number }) => void;
  /**
   * Insert plain text at the current selection (or buffer it while Tiptap is
   * still mounting). Used by `useLazyEditor` to flush keystrokes typed between
   * activation and `onReady`.
   */
  insertText?: (text: string) => void;
}

// ---------------------------------------------------------------------------
// Single-paragraph document — prevents Enter from creating new lines
// ---------------------------------------------------------------------------

const SingleLineDocument = Document.extend({
  content: "paragraph",
});

// ---------------------------------------------------------------------------
// Keyboard shortcuts: Enter → submit, Escape → blur
// ---------------------------------------------------------------------------

/**
 * Whether `onSubmitShortcut` may fire for the configured `send` chord.
 *
 * Plain Enter is excluded on purpose. The keymap below already owns that key
 * ("finish editing"), and unlike a prose editor a single-line title has no
 * newline to trade it against — so a `send` configured as plain Enter would
 * turn every Enter into a create from a half-typed title. That is exactly the
 * misfire #5532 removed, so the title keeps plain Enter inert and only honors
 * an explicit chord. Hosts wanting plain-Enter submit still pass `onSubmit`.
 */
export function titleShortcutSubmitAllowed(
  sendShortcut: ShortcutChord | null,
): boolean {
  if (!sendShortcut) return false;
  return !isPlainShortcut(sendShortcut, "Enter");
}

function createTitleKeymap(opts: {
  onSubmitRef: React.RefObject<(() => void) | undefined>;
}) {
  return Extension.create({
    name: "titleKeymap",
    addKeyboardShortcuts() {
      return {
        Enter: ({ editor }) => {
          opts.onSubmitRef.current?.();
          editor.commands.blur();
          return true;
        },
        "Shift-Enter": () => true, // swallow — no line breaks
        Escape: ({ editor }) => {
          editor.commands.blur();
          return true;
        },
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const NON_TEXT_INPUT_TYPES = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

/**
 * True when focus is in a text-entry field other than this title editor.
 * `isFocused` is Tiptap's own focus flag; it never reads the view, which may
 * not be mounted yet.
 */
function otherTextEntryFocused(
  editor: { isFocused: boolean },
  ownPreMountEl?: HTMLElement | null,
): boolean {
  if (editor.isFocused) return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  if (ownPreMountEl && active === ownPreMountEl) return false;
  // ProseMirror marks its root with the attribute; reading it (rather than
  // isContentEditable) also keeps the check meaningful under jsdom.
  if (active.closest('[contenteditable]:not([contenteditable="false"])') || active instanceof HTMLTextAreaElement) return true;
  return active instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(active.type);
}

function buildTitleDoc(text: string) {
  return text
    ? {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      }
    : "";
}

function focusEditorEndNow(ed: Editor) {
  try {
    const { state, view } = ed;
    view.dispatch(state.tr.setSelection(Selection.atEnd(state.doc)));
    view.focus();
  } catch {
    // The view is not mounted yet or already unmounted.
  }
}

const TitleEditor = forwardRef<TitleEditorRef, TitleEditorProps>(
  function TitleEditor(
    {
      defaultValue = "",
      placeholder: placeholderText = "",
      "aria-labelledby": ariaLabelledBy,
      "aria-describedby": ariaDescribedBy,
      "aria-required": ariaRequired,
      "aria-invalid": ariaInvalid,
      className,
      autoFocus = false,
      onSubmit,
      onSubmitShortcut,
      onBlur,
      onChange,
      onReady,
    },
    ref,
  ) {
    const { t } = useT("editor");
    const onSubmitRef = useRef(onSubmit);
    const onSubmitShortcutRef = useRef(onSubmitShortcut);
    const onBlurRef = useRef(onBlur);
    const onChangeRef = useRef(onChange);
    const onReadyRef = useRef(onReady);

    onSubmitRef.current = onSubmit;
    onSubmitShortcutRef.current = onSubmitShortcut;
    onBlurRef.current = onBlur;
    onChangeRef.current = onChange;
    onReadyRef.current = onReady;

    // `useEditor` reads `extensions` once at mount and no host toggles this
    // prop over its lifetime, so pin the mount-time answer rather than let the
    // extension list depend on whichever render happened to create the editor.
    const shortcutSubmitEnabled = useRef(onSubmitShortcut !== undefined).current;

    // With `immediatelyRender: false` Tiptap mounts after the first paint.
    // Latch imperative `focus()` / `autoFocus` intent and any keystrokes typed
    // into the pre-mount `<input>` so the first frame never drops focus or text.
    const focusOnReadyRef = useRef<"imperative" | "autofocus" | null>(
      autoFocus ? "autofocus" : null,
    );
    const createdRef = useRef(false);
    const autoFocusedRef = useRef(false);
    const preMountInputRef = useRef<HTMLInputElement | null>(null);
    const preMountValueRef = useRef<string | null>(null);
    const preMountFocusedRef = useRef(false);

    const ariaLabel = placeholderText || t(($) => $.title_editor.title_aria_label);

    const editor = useEditor({
      immediatelyRender: false,
      content: buildTitleDoc(defaultValue),
      extensions: [
        SingleLineDocument,
        Paragraph,
        Text,
        Placeholder.configure({
          placeholder: placeholderText,
          showOnlyCurrent: false,
        }),
        createTitleKeymap({ onSubmitRef }),
        // Added last so its ProseMirror plugin sits ahead of the keymap above
        // — same placement the ContentEditor extension list relies on. It
        // brings the configured `send` chord, the IME guards, and key-repeat
        // protection with it, none of which a hand-rolled keydown would have.
        ...(shortcutSubmitEnabled
          ? [
              createSubmitShortcutExtension(() => {
                const fn = onSubmitShortcutRef.current;
                if (!fn) return false;
                if (!titleShortcutSubmitAllowed(getShortcut("send"))) return false;
                fn();
                return true;
              }),
            ]
          : []),
      ],
      editorProps: {
        attributes: {
          class: cn("title-editor outline-none", className),
          role: "textbox",
          "aria-multiline": "false",
          "aria-label": ariaLabel,
          ...(ariaLabelledBy ? { "aria-labelledby": ariaLabelledBy } : {}),
          ...(ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {}),
          ...(ariaRequired !== undefined ? { "aria-required": String(ariaRequired) } : {}),
          ...(ariaInvalid !== undefined ? { "aria-invalid": String(ariaInvalid) } : {}),
        },
      },
      onCreate: ({ editor: ed }) => {
        createdRef.current = true;
        if (preMountValueRef.current !== null) {
          const buffered = preMountValueRef.current;
          preMountValueRef.current = null;
          if (!ed.isDestroyed) {
            ed.commands.setContent(buildTitleDoc(buffered), { emitUpdate: false });
            onChangeRef.current?.(buffered);
          }
        }
        const pendingFocus =
          focusOnReadyRef.current ?? (preMountFocusedRef.current ? "autofocus" : null);
        focusOnReadyRef.current = null;
        preMountFocusedRef.current = false;
        if (pendingFocus === "imperative") {
          if (autoFocus) autoFocusedRef.current = true;
          if (!ed.isDestroyed) {
            focusEditorEndNow(ed);
          }
        } else if (pendingFocus === "autofocus") {
          if (autoFocus) autoFocusedRef.current = true;
          // Check and focus in the same task — `commands.focus` would defer
          // `view.focus()` to the next animation frame, after the check went stale.
          if (!ed.isDestroyed && !otherTextEntryFocused(ed, preMountInputRef.current)) {
            focusEditorEndNow(ed);
          }
        }
      },
      onUpdate: ({ editor: ed }) => {
        onChangeRef.current?.(ed.getText());
      },
      onBlur: ({ editor: ed }) => {
        onBlurRef.current?.(ed.getText());
      },
    });

    // Signal readonly-first hosts that the deferred editor now exists. Fired
    // from a passive effect so it runs after the commit that attached the
    // editor DOM — same pattern as ContentEditor.
    const readyFiredRef = useRef(false);
    useEffect(() => {
      if (!editor || readyFiredRef.current) return;
      readyFiredRef.current = true;
      onReadyRef.current?.();
    }, [editor]);

    // Honor `autoFocus` through `onCreate` while mounting, or immediately in the
    // same task if `autoFocus` flips true after the editor has already created.
    useEffect(() => {
      if (!autoFocus) {
        autoFocusedRef.current = false;
        return;
      }
      if (autoFocusedRef.current) return;
      if (!editor || !createdRef.current) {
        if (focusOnReadyRef.current !== "imperative") {
          focusOnReadyRef.current = "autofocus";
        }
        return;
      }
      autoFocusedRef.current = true;
      if (editor.isDestroyed || otherTextEntryFocused(editor, preMountInputRef.current)) return;
      focusEditorEndNow(editor);
    }, [autoFocus, editor]);

    // Track the last `defaultValue` we've reconciled against, so we can tell
    // "focused + dirty" (user typed something that diverges from external)
    // apart from "focused + clean" (user just clicked in without typing).
    const lastDefaultValueRef = useRef(defaultValue);

    // Sync external `defaultValue` changes into the editor.
    // Tiptap `useEditor` consumes `content` only at mount, so a WS-driven
    // title update would otherwise leave the editor showing stale text — and
    // the next blur would silently roll the external change back via onBlur's
    // value-vs-issue.title compare.
    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      // Preserve pre-mount user typing until `onCreate` injects it into Tiptap.
      if (preMountValueRef.current !== null) return;
      const prevDefaultValue = lastDefaultValueRef.current;
      lastDefaultValueRef.current = defaultValue;

      // Already in sync — nothing to do.
      if (editor.getText() === defaultValue) return;

      // Focused + dirty: editor text diverges from the previous external
      // value, meaning the user has typed in this session. Preserve input.
      // Focused + clean (text still equals prev defaultValue) falls through
      // so we accept the new external value instead of letting the next blur
      // roll it back.
      if (editor.isFocused && editor.getText() !== prevDefaultValue) return;

      editor.commands.setContent(buildTitleDoc(defaultValue), {
        emitUpdate: false,
      });
    }, [defaultValue, editor]);

    useImperativeHandle(ref, () => ({
      getText: () =>
        preMountValueRef.current !== null
          ? preMountValueRef.current
          : (editor?.getText() ?? ""),
      focus: () => {
        if (editor && !editor.isDestroyed) {
          editor.commands.focus("end");
          return;
        }
        preMountInputRef.current?.focus();
        focusOnReadyRef.current = "imperative";
      },
      focusAtCoords: (coords: { x: number; y: number }) => {
        if (!editor) {
          preMountInputRef.current?.focus();
          focusOnReadyRef.current = "imperative";
          return;
        }
        const pos = editor.view.posAtCoords({ left: coords.x, top: coords.y });
        if (pos) editor.commands.focus(pos.pos);
        else editor.commands.focus("end");
      },
      insertText: (text: string) => {
        if (!text) return;
        if (!editor || editor.isDestroyed) {
          preMountValueRef.current = (preMountValueRef.current ?? defaultValue) + text;
          return;
        }
        editor.commands.insertContent(text);
      },
    }));

    if (!editor) {
      return (
        <input
          ref={preMountInputRef}
          type="text"
          data-editor-premount="title"
          defaultValue={defaultValue}
          placeholder={placeholderText}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          aria-required={ariaRequired}
          aria-invalid={ariaInvalid}
          className={cn(
            "title-editor w-full bg-transparent outline-none placeholder:text-muted-foreground",
            className,
          )}
          onFocus={() => {
            preMountFocusedRef.current = true;
          }}
          onBlur={() => {
            preMountFocusedRef.current = false;
          }}
          onChange={(event) => {
            preMountValueRef.current = event.target.value;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
                event.preventDefault();
                onSubmitRef.current?.();
                event.currentTarget.blur();
              }
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      );
    }

    return <EditorContent editor={editor} />;
  },
);

export { TitleEditor, type TitleEditorProps, type TitleEditorRef };
