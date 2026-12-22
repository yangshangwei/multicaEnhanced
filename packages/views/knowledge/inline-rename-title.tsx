"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

const TITLE_CLICK_DISAMBIGUATION_MS = 220;

export interface InlineRenameTitleProps {
  value: string;
  editing: boolean;
  canRename?: boolean;
  maxLength?: number;
  titleClassName?: string;
  inputClassName?: string;
  inputRef?: React.MutableRefObject<HTMLInputElement | null>;
  shouldIgnoreBlur?: () => boolean;
  onOpen?: () => void;
  onStartEdit: () => void;
  onCommit: (nextValue: string) => Promise<void>;
  onCancel: () => void;
}

/**
 * Shared inline-rename title used on knowledge base and note cards/rows.
 * Uses a native button inside the heading for keyboard access without nested
 * interactive elements, disambiguates pointer single-click vs double-click to
 * prevent accidental navigation, and guards Enter/blur/Esc/IME edge cases.
 */
export function InlineRenameTitle({
  value,
  editing,
  canRename = true,
  maxLength = 120,
  titleClassName,
  inputClassName,
  inputRef: externalInputRef,
  shouldIgnoreBlur,
  onOpen,
  onStartEdit,
  onCommit,
  onCancel,
}: InlineRenameTitleProps) {
  const { t } = useT("knowledge");
  const [draft, setDraft] = useState(value);
  const [isSaving, setIsSaving] = useState(false);

  const localInputRef = useRef<HTMLInputElement | null>(null);
  const submittingRef = useRef(false);
  const cancelledRef = useRef(false);
  const clickTimerRef = useRef<number | null>(null);

  const setInputNode = useCallback(
    (node: HTMLInputElement | null) => {
      localInputRef.current = node;
      if (externalInputRef) {
        externalInputRef.current = node;
      }
    },
    [externalInputRef],
  );

  const clearPendingOpen = useCallback(() => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearPendingOpen, [clearPendingOpen]);

  useEffect(() => {
    if (!editing) return;
    clearPendingOpen();
    setDraft(value);
    submittingRef.current = false;
    cancelledRef.current = false;

    const focusInput = () => {
      const el = localInputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    };

    focusInput();
    // Fallback after Base UI menu-close focus transition settles in real browsers.
    const raf = window.requestAnimationFrame(() => {
      if (
        localInputRef.current &&
        document.activeElement !== localInputRef.current
      ) {
        focusInput();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [clearPendingOpen, editing, value]);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    setDraft(value);
    onCancel();
  }, [onCancel, value]);

  const commit = useCallback(async () => {
    if (submittingRef.current || cancelledRef.current) return;
    const trimmed = draft.trim();
    if (!trimmed || trimmed === value.trim()) {
      cancelledRef.current = true;
      onCancel();
      return;
    }
    submittingRef.current = true;
    setIsSaving(true);
    try {
      await onCommit(trimmed);
    } catch {
      cancelledRef.current = true;
      setDraft(value);
      onCancel();
    } finally {
      submittingRef.current = false;
      setIsSaving(false);
    }
  }, [draft, onCancel, onCommit, value]);

  if (editing) {
    return (
      <div
        className="flex min-w-0 items-center gap-1"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          if (shouldIgnoreBlur?.()) return;
          if (cancelledRef.current || submittingRef.current) return;
          void commit();
        }}
      >
        <input
          ref={setInputNode}
          type="text"
          value={draft}
          maxLength={maxLength}
          disabled={isSaving}
          aria-label={t(($) => $.card.rename_input_label, { name: value })}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              void commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            }
          }}
          className={cn(
            "h-7 min-w-0 flex-1 rounded-md border border-brand bg-surface px-2 text-body font-semibold text-foreground outline-none ring-2 ring-brand/15",
            inputClassName,
          )}
        />
        <button
          type="button"
          disabled={isSaving}
          aria-label={t(($) => $.card.rename_confirm)}
          title={t(($) => $.card.rename_confirm)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            void commit();
          }}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-brand text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          <Check className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={isSaving}
          aria-label={t(($) => $.card.rename_cancel)}
          title={t(($) => $.card.rename_cancel)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            cancel();
          }}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-surface-border bg-surface text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <h3 className="min-w-0">
      <button
        type="button"
        title={canRename ? t(($) => $.card.double_click_rename_hint) : undefined}
        onClick={(e) => {
          if (!onOpen) return;
          e.stopPropagation();
          clearPendingOpen();
          if (!canRename) {
            onOpen();
            return;
          }
          if (e.detail >= 2) {
            return;
          }
          clickTimerRef.current = window.setTimeout(() => {
            clickTimerRef.current = null;
            onOpen();
          }, TITLE_CLICK_DISAMBIGUATION_MS);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            clearPendingOpen();
            onOpen?.();
          }
        }}
        onDoubleClick={(e) => {
          if (!canRename) return;
          e.preventDefault();
          e.stopPropagation();
          clearPendingOpen();
          onStartEdit();
        }}
        className={cn(
          "block max-w-full cursor-pointer rounded-sm text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
          titleClassName ??
            "line-clamp-1 text-body-lg font-semibold text-foreground",
        )}
      >
        {value}
      </button>
    </h3>
  );
}
