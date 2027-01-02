"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Ellipsis, ListPlus, MessageSquareQuote, Plus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@multica/ui/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { usePopupVisibility } from "@multica/ui/components/ui/popup-visibility";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { captureSelectionScope, isSelectionScopeCurrent, useSelectionActionStore, type SelectionAction, type SelectionExcerpt, type SelectionScope } from "@multica/core/selection-actions";
import { useSelectionChatDestination } from "../chat/use-selection-chat-destination";
import { useT } from "../i18n";
import { captureSourceSelection, isSelectionSourceVisible } from "./capture-selection";

export type SelectionSourceMetadata = Omit<SelectionExcerpt, "version" | "text" | "capturedAt">;
export interface SelectionActionRequest { action: SelectionAction; excerpt: SelectionExcerpt; scope: SelectionScope }
interface CapturedSelection { excerpt: SelectionExcerpt; scope: SelectionScope; range: Range; focus: HTMLElement | null }

function AskTooltip() {
  const { t } = useT("selection-actions");
  const { floating } = useSelectionChatDestination();
  return floating ? t(($) => $.menu.ask_floating_hint) : t(($) => $.menu.ask_hint);
}

function ChatActionButton({ hint, inline, onClick, children }: {
  hint: ReactNode;
  inline: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const hintId = useId();
  const [open, setOpen] = useState(false);
  return <Tooltip open={open} onOpenChange={setOpen}>
    <TooltipTrigger
      aria-describedby={open ? hintId : undefined}
      render={<Button size="sm" variant="ghost" onClick={onClick} />}
    >
      {children}
    </TooltipTrigger>
    <TooltipContent id={hintId} role="tooltip" side={inline ? "top" : "bottom"}>{hint}</TooltipContent>
  </Tooltip>;
}

/** A registered source owns capture; the core operation store owns the handoff. */
export function SelectionSource({ source, resolveMetadata, renderExtraActions, workspaceId, canCapture, inlineActions = false, className, children, onAction }: {
  source: SelectionSourceMetadata | null;
  resolveMetadata?: (capture: { text: string; range: Range; root: HTMLElement }) => SelectionSourceMetadata | null;
  renderExtraActions?: (ctx: { excerpt: SelectionExcerpt; close: () => void }) => ReactNode;
  workspaceId: string | null;
  canCapture?: () => boolean;
  inlineActions?: boolean;
  className?: string;
  children: ReactNode | ((actions: ReactNode) => ReactNode);
  /** An explicit callback is useful for embedded owners and component tests. */
  onAction?: (request: SelectionActionRequest) => void | Promise<void>;
}) {
  const { t } = useT("selection-actions");
  const visible = usePopupVisibility();
  const storeScope = useSelectionActionStore((state) => state.scope);
  const rootRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(false);
  const composingRef = useRef(false);
  const mountedRef = useRef(true);
  const pointerDownInsideRef = useRef(false);
  const captureRef = useRef<() => void>(() => {});
  const [captured, setCaptured] = useState<CapturedSelection | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const sourceKey = JSON.stringify([workspaceId, source?.source, source?.label, source?.locatorPath]);
  const current = source && captured && visible && isSelectionScopeCurrent(captured.scope) ? captured : null;
  const sourceKeyRef = useRef(sourceKey);
  const canCaptureRef = useRef(canCapture);
  const resolveMetadataRef = useRef(resolveMetadata);
  canCaptureRef.current = canCapture;
  resolveMetadataRef.current = resolveMetadata;

  const close = useCallback((restoreFocus = false) => {
    const ownedFocus = toolbarRef.current?.contains(document.activeElement);
    setCaptured(null); setMoreOpen(false);
    if (restoreFocus && ownedFocus && captured?.focus?.isConnected) captured.focus.focus({ preventScroll: true });
  }, [captured]);

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useLayoutEffect(() => {
    if (sourceKeyRef.current !== sourceKey || !visible || (captured && !isSelectionScopeCurrent(captured.scope))) {
      setCaptured(null); setMoreOpen(false);
    }
    sourceKeyRef.current = sourceKey;
  }, [sourceKey, visible, storeScope, captured]);

  const capture = () => {
    const root = rootRef.current;
    if (!source || !workspaceId || !visible || !root || composingRef.current || canCaptureRef.current?.() === false) { close(); return; }
    const scope = captureSelectionScope(workspaceId);
    const selection = captureSourceSelection(root, root.ownerDocument.getSelection());
    if (!scope || !selection) { close(); return; }
    const metadata = resolveMetadataRef.current
      ? resolveMetadataRef.current({ text: selection.text, range: selection.range, root })
      : source;
    if (!metadata) { close(); return; }
    setMoreOpen(false);
    setCaptured({
      scope, range: selection.range,
      focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      excerpt: { ...metadata, version: 1, text: selection.text, capturedAt: new Date().toISOString() },
    });
  };

  useEffect(() => {
    if (!current) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || toolbarRef.current?.contains(target) || (target instanceof Element && target.closest('[data-selection-action-popup]'))) return;
      close();
    };
    const dismissScroll = (event: Event) => {
      if (event.target instanceof Node && toolbarRef.current?.contains(event.target)) return;
      close();
    };
    const dismissSelection = () => {
      if (document.activeElement?.closest('[data-selection-action-popup]')) return;
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) { close(); return; }
      const range = selection.getRangeAt(0);
      if (range.startContainer !== current.range.startContainer || range.startOffset !== current.range.startOffset || range.endContainer !== current.range.endContainer || range.endOffset !== current.range.endOffset) close();
    };
    const dismissBlur = () => close();
    const keyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || moreOpen) return;
      const target = event.target instanceof Node ? event.target : null;
      const inToolbar = !!target && toolbarRef.current?.contains(target);
      const inSource = !!target && rootRef.current?.contains(target);
      if (event.key === "Escape" && (inToolbar || inSource || document.activeElement === document.body)) {
        event.preventDefault(); event.stopPropagation(); close(true);
      } else if (event.key === "Tab" && !event.shiftKey && !inToolbar && (inSource || document.activeElement === document.body)) {
        const first = toolbarRef.current?.querySelector<HTMLButtonElement>("button");
        if (first) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    // Handle Escape before a focused tooltip consumes it. More owns its own Escape.
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("selectionchange", dismissSelection);
    window.addEventListener("scroll", dismissScroll, true);
    window.addEventListener("resize", dismissScroll);
    window.addEventListener("blur", dismissBlur);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("selectionchange", dismissSelection);
      window.removeEventListener("scroll", dismissScroll, true);
      window.removeEventListener("resize", dismissScroll);
      window.removeEventListener("blur", dismissBlur);
    };
  }, [current, moreOpen, close]);

  useLayoutEffect(() => {
    const element = toolbarRef.current;
    if (inlineActions || !current || !element) return;
    const rect = current.range.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const gutter = 8;
    const left = Math.max(gutter, Math.min(rect.left, window.innerWidth - width - gutter));
    const top = rect.bottom + height + gutter * 2 <= window.innerHeight ? rect.bottom + gutter : Math.max(gutter, rect.top - height - gutter);
    element.style.left = `${left}px`; element.style.top = `${top}px`;
  }, [current, inlineActions]);

  const launch = async (action: SelectionAction) => {
    if (!current || pendingRef.current) return;
    const snapshot = current;
    const isValid = () => mountedRef.current && sourceKeyRef.current === sourceKey && isSelectionScopeCurrent(snapshot.scope) && !!rootRef.current && isSelectionSourceVisible(rootRef.current) && canCaptureRef.current?.() !== false;
    if (!isValid()) { close(); toast.error(t(($) => $.errors.stale)); return; }
    pendingRef.current = true;
    try {
      if (onAction) await onAction({ action, excerpt: snapshot.excerpt, scope: snapshot.scope });
      else {
        const ready = await useSelectionActionStore.getState().hydrate(snapshot.scope);
        if (!ready || !isValid()) { toast.error(t(($) => $.errors.stale)); return; }
        const operation = useSelectionActionStore.getState().begin(action, snapshot.excerpt, snapshot.scope);
        if (!operation) { toast.error(t(($) => $.errors.prepare)); return; }
      }
      if (mountedRef.current) close();
    } catch {
      if (isSelectionScopeCurrent(snapshot.scope)) toast.error(t(($) => $.errors.prepare));
    } finally { pendingRef.current = false; }
  };

  const actions = current ? <div
    ref={toolbarRef}
    role="toolbar"
    aria-label={t(($) => $.menu.label)}
    data-selection-action-popup=""
    className={inlineActions ? "flex max-w-full flex-wrap items-center gap-1 border-t border-border pt-1" : "fixed z-popover flex max-w-[calc(100vw-1rem)] flex-wrap items-center gap-1 rounded-lg border border-border bg-popover p-1 shadow-menu"}
    onMouseDown={(event) => {
      event.preventDefault();
      // Portaled menu items still bubble through the owning editor in React.
      // Keep its container focus handler from collapsing the source selection.
      event.stopPropagation();
    }}
    onKeyDown={(event) => {
      if (event.isPropagationStopped() || event.nativeEvent.isComposing || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (index < 0) return;
      event.preventDefault(); event.stopPropagation();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}
  >
    <ChatActionButton hint={t(($) => $.menu.quote_hint)} inline={inlineActions} onClick={() => void launch("quote")}>
      <MessageSquareQuote aria-hidden className="size-3.5" />
      {t(($) => $.menu.quote)}
    </ChatActionButton>
    <ChatActionButton hint={<AskTooltip />} inline={inlineActions} onClick={() => void launch("ask")}>
      <Sparkles aria-hidden className="size-3.5 text-brand" />
      {t(($) => $.menu.ask)}
    </ChatActionButton>
    <Button size="sm" variant="ghost" onClick={() => void launch("create_issue")}>
      <Plus aria-hidden className="size-3.5" />
      {t(($) => $.menu.create_issue)}
    </Button>
    {renderExtraActions?.({ excerpt: current.excerpt, close: () => close(false) })}
    <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
      <DropdownMenuTrigger render={<Button size="sm" variant="ghost" />}>
        <Ellipsis aria-hidden className="size-3.5" />
        {t(($) => $.menu.more)}
      </DropdownMenuTrigger>
      <DropdownMenuContent data-selection-action-popup="" align="end">
        <DropdownMenuItem onClick={() => void launch("append_issue")}>
          <ListPlus aria-hidden className="size-3.5" />
          {t(($) => $.menu.append_issue)}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div> : null;

  captureRef.current = capture;
  useEffect(() => {
    const onDocumentPointerUp = (event: PointerEvent) => {
      if (!pointerDownInsideRef.current) return;
      pointerDownInsideRef.current = false;
      const target = event.target;
      if (target instanceof Element && target.closest("[data-selection-action-popup]")) return;
      // Releases inside rootRef are already handled by React's onPointerUp;
      // handle releases outside (e.g. dragged onto line-number gutter or padding).
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      captureRef.current();
    };
    document.addEventListener("pointerup", onDocumentPointerUp);
    return () => { document.removeEventListener("pointerup", onDocumentPointerUp); };
  }, []);

  return <div ref={rootRef} className={className} data-selection-source={source?.source.kind}
    onInput={() => close()}
    onCompositionStart={() => { composingRef.current = true; close(); }}
    onCompositionEnd={() => { composingRef.current = false; }}
    onPointerDown={(event) => {
      pointerDownInsideRef.current = !(event.target instanceof Element && event.target.closest("[data-selection-action-popup]"));
    }}
    onPointerUp={(event) => {
      pointerDownInsideRef.current = false;
      if (event.target instanceof Element && !event.target.closest("[data-selection-action-popup]")) capture();
    }} onKeyUp={(event) => {
    if (event.target instanceof Element && event.target.closest("[data-selection-action-popup]")) return;
    if (event.nativeEvent.isComposing || event.key === "Escape" || event.key === "Tab") return;
    if (event.shiftKey || event.key === "Shift") capture();
  }}>
    {typeof children === "function" ? children(inlineActions ? actions : null) : children}
    {!inlineActions && actions && createPortal(actions, document.body)}
  </div>;
}
