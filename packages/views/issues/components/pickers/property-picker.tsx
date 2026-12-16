"use client";

import { cloneElement, isValidElement, useState, useCallback, useRef, useEffect, useLayoutEffect, useId } from "react";
import { Check, Search } from "lucide-react";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@multica/ui/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { isImeComposing } from "@multica/core/utils";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../../i18n";

const HIGHLIGHT_CLASS = "bg-accent";
const ITEM_SELECTOR = "button[data-picker-item]:not(:disabled)";
/**
 * Marks the fixed empty-value row ("No project", "Unassigned", …). The row is
 * pinned first for the eye, but it is not a search result — typing a query and
 * pressing Enter must commit the first real match, never clear the field.
 */
const EMPTY_ITEM_ATTR = "data-picker-empty";

const isEmptyItem = (el: HTMLButtonElement | undefined) =>
  el?.hasAttribute(EMPTY_ITEM_ATTR) === true;

/**
 * Default class of the picker popover trigger. Shared with the deferred
 * (pre-mount) lookalike trigger in `DeferredPopup` call sites so the swap on
 * first interaction is pixel-identical.
 */
export const PICKER_TRIGGER_CLASS =
  "flex items-center gap-1.5 cursor-pointer rounded px-1 -mx-1 hover:bg-accent/30 transition-colors overflow-hidden";

/** Keep named cold triggers and their mounted popovers equivalent. */
export function usePickerTrigger<T extends React.ReactElement>({
  trigger,
  triggerRender,
  triggerAriaLabel,
  triggerAriaDescription,
}: {
  trigger?: React.ReactNode;
  triggerRender?: T;
  triggerAriaLabel?: string;
  triggerAriaDescription?: string;
}) {
  const valueId = useId();
  if (!triggerAriaLabel) return { trigger, triggerRender };

  const render = isValidElement<Record<string, unknown> & { children?: React.ReactNode }>(triggerRender)
    ? triggerRender
    : null;
  // Base UI gives render-element children precedence over trigger content.
  // Resolve that first so custom children cannot discard the description ID.
  const visibleContent = render?.props.children ?? trigger;
  const content = triggerAriaDescription !== undefined ? (
    <>
      <span id={valueId} className="sr-only">{triggerAriaDescription}</span>
      {visibleContent}
    </>
  ) : (
    <span id={valueId} className="contents">{visibleContent}</span>
  );
  const ariaProps = {
    "aria-label": triggerAriaLabel,
    "aria-describedby": valueId,
  };
  return {
    trigger: content,
    triggerRender: render
      ? cloneElement(render, ariaProps, content)
      : <button type="button" className={PICKER_TRIGGER_CLASS} {...ariaProps}>{content}</button>,
  };
}

// ---------------------------------------------------------------------------
// PropertyPicker — generic Popover shell with optional search
// ---------------------------------------------------------------------------

export function PropertyPicker({
  open,
  onOpenChange,
  trigger,
  triggerRender,
  triggerAriaLabel,
  triggerAriaDescription,
  width = "w-48",
  align = "end",
  side = "bottom",
  searchable = false,
  searchPlaceholder,
  searchMaxLength,
  onSearchChange,
  navigationResetKey,
  searchInputRef,
  listboxId,
  listboxLabel,
  multiple = false,
  contentClassName,
  header,
  tooltip,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  trigger: React.ReactNode;
  triggerRender?: React.ReactElement;
  triggerAriaLabel?: string;
  triggerAriaDescription?: string;
  width?: string;
  align?: "start" | "center" | "end";
  side?: React.ComponentProps<typeof PopoverContent>["side"];
  searchable?: boolean;
  searchPlaceholder?: string | undefined;
  searchMaxLength?: number;
  onSearchChange?: (query: string) => void;
  /** Invalidate navigation after an external result change. Typed search wins
   * over a simultaneous reset; append-only display pages may keep this key. */
  navigationResetKey?: string;
  searchInputRef?: React.Ref<HTMLInputElement>;
  /** Opt-in native textbox relationship; children own the named listbox/options. */
  listboxId?: string;
  /** Own the named option list here instead of requiring a caller wrapper. */
  listboxLabel?: string;
  multiple?: boolean;
  contentClassName?: string;
  /** Custom sticky header rendered above the scrollable list. Use for
   *  filter toggles, search inputs, or any UI that must stay visible while
   *  the list scrolls. The built-in `searchable` input renders just above
   *  this header when both are present. */
  header?: React.ReactNode;
  /** Optional design-system tooltip shown when the trigger is hovered while
   *  the popover is closed. Suppressed automatically when the popover is
   *  open (otherwise tooltip + popover would stack on the same anchor). */
  tooltip?: React.ReactNode;
  children: React.ReactNode;
  /**
   * Optional footer rendered below the listbox. Unlike items rendered as
   * children, the footer is *not* included in arrow-key navigation — use it
   * for actions like "Create new…" or "Manage…" that shouldn't be treated as
   * selectable listbox options.
   */
  footer?: React.ReactNode;
}) {
  const { t } = useT("issues");
  const placeholder = searchPlaceholder ?? t(($) => $.filters.placeholder);
  const filterAria = t(($) => $.pickers.filter_options_aria);
  const accessibleTrigger = usePickerTrigger({ trigger, triggerRender, triggerAriaLabel, triggerAriaDescription });
  const [query, setQuery] = useState("");
  const highlightedIndex = useRef(-1);
  const [activeOptionId, setActiveOptionId] = useState<string>();
  const navigation = useRef<{ key: string | undefined; items: HTMLButtonElement[] }>({ key: navigationResetKey, items: [] });
  const suppressUniqueSelection = useRef(false);
  const [tooltipHover, setTooltipHover] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const setSearchInput = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (typeof searchInputRef === "function") return searchInputRef(node);
    if (searchInputRef) searchInputRef.current = node;
  }, [searchInputRef]);
  const listRef = useRef<HTMLDivElement>(null);
  const ownsListbox = !!listboxId && !!listboxLabel;
  // Show the tooltip only while the trigger is hovered AND the popover is
  // closed — avoids the awkward state where the tooltip floats next to (or
  // on top of) the popover that just opened on click.
  const tooltipOpen = !!tooltip && tooltipHover && !open;

  const getItems = useCallback(() => {
    if (!listRef.current) return [];
    return Array.from(
      listRef.current.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR),
    );
  }, []);

  const pendingSearchHighlight = useRef(false);
  const paintHighlight = useCallback((items: HTMLButtonElement[], index: number) => {
    highlightedIndex.current = index;
    for (const item of items) {
      item.classList.remove(HIGHLIGHT_CLASS);
    }
    items[index]?.classList.add(HIGHLIGHT_CLASS);
    const active = items[index];
    setActiveOptionId(listboxId && active?.id && active.getAttribute("role") === "option" &&
      active.closest('[role="listbox"]')?.id === listboxId ? active.id : undefined);
  }, [listboxId]);

  // Resolve against the committed candidates, not the previous search DOM.
  // Also called at keydown: a child layout effect can fire Enter before this
  // shell's layout effect has observed a changed candidate signature.
  const syncNavigation = useCallback((items: HTMLButtonElement[]) => {
    const previous = navigation.current;
    if (pendingSearchHighlight.current) {
      pendingSearchHighlight.current = false;
      suppressUniqueSelection.current = false;
      paintHighlight(items, items.findIndex((item) => !isEmptyItem(item)));
    } else if (navigationResetKey !== undefined && (
      previous.key !== navigationResetKey ||
      previous.items.some((item, index) => item !== items[index])
    )) {
      suppressUniqueSelection.current = true;
      paintHighlight(items, -1);
    } else {
      paintHighlight(items, highlightedIndex.current);
    }
    navigation.current = { key: navigationResetKey, items };
  }, [navigationResetKey, paintHighlight]);

  useLayoutEffect(() => {
    if (open) syncNavigation(getItems());
    else paintHighlight(getItems(), -1);
  }, [children, getItems, syncNavigation, open, paintHighlight]);

  // Reset the search state on the open -> closed transition rather than inside
  // an open-change handler. Every picker closes itself after a selection by
  // calling its own `setOpen(false)`, which flips this `open` prop directly and
  // never routes through the popover's `onOpenChange` — so a handler-only reset
  // left the stale query (and the filtered list) in place on the next open.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      setQuery("");
      highlightedIndex.current = -1;
      pendingSearchHighlight.current = false;
      suppressUniqueSelection.current = false;
      navigation.current = { key: navigationResetKey, items: [] };
      onSearchChange?.("");
    }
    wasOpen.current = open;
  }, [open, onSearchChange, navigationResetKey]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // IME is composing — Enter/Arrow belong to the IME (Enter commits
      // composition; Arrow rotates candidates). Don't hijack them.
      if (isImeComposing(e)) return;
      const items = getItems();
      syncNavigation(items);
      if (items.length === 0) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        suppressUniqueSelection.current = false;
        const next = highlightedIndex.current < items.length - 1 ? highlightedIndex.current + 1 : 0;
        paintHighlight(items, next);
        items[next]?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        suppressUniqueSelection.current = false;
        const next = highlightedIndex.current > 0 ? highlightedIndex.current - 1 : items.length - 1;
        paintHighlight(items, next);
        items[next]?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Home" || e.key === "End") {
        if (e.currentTarget instanceof HTMLInputElement) return;
        e.preventDefault();
        suppressUniqueSelection.current = false;
        const next = e.key === "Home" ? 0 : items.length - 1;
        paintHighlight(items, next);
        items[next]?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" || (e.key === " " && !(e.currentTarget instanceof HTMLInputElement))) {
        e.preventDefault();
        if (highlightedIndex.current >= 0 && highlightedIndex.current < items.length) {
          items[highlightedIndex.current]?.click();
        } else if (!suppressUniqueSelection.current && items.length === 1 && !isEmptyItem(items[0])) {
          // Auto-select when only one result. The empty row is excluded: a
          // query with no matches leaves it as the sole item, and Enter there
          // would clear the field the user was trying to search in.
          items[0]?.click();
        }
      }
    },
    [getItems, syncNavigation, paintHighlight],
  );

  const popoverTrigger = (
    <PopoverTrigger
      className={accessibleTrigger.triggerRender ? undefined : PICKER_TRIGGER_CLASS}
      render={accessibleTrigger.triggerRender}
    >
      {accessibleTrigger.trigger}
    </PopoverTrigger>
  );

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {tooltip ? (
        <Tooltip open={tooltipOpen} onOpenChange={setTooltipHover}>
          <TooltipTrigger render={popoverTrigger} />
          <TooltipContent side="top">{tooltip}</TooltipContent>
        </Tooltip>
      ) : (
        popoverTrigger
      )}
      <PopoverContent align={align} side={side} className={cn(width, "gap-0 p-0", contentClassName)}
        aria-label={listboxLabel}
        initialFocus={ownsListbox && !searchable ? () => {
          const items = getItems();
          const selected = items.findIndex((item) => item.getAttribute("aria-selected") === "true");
          paintHighlight(items, selected >= 0 ? selected : 0);
          return listRef.current;
        } : undefined}
      >
        {searchable && (
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <Search aria-hidden className="size-3.5 shrink-0 text-faint-foreground" />
            <input
              ref={setSearchInput}
              type="text"
              value={query}
              maxLength={searchMaxLength}
              onChange={(e) => {
                setQuery(e.target.value);
                pendingSearchHighlight.current = true;
                onSearchChange?.(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              aria-label={filterAria}
              aria-controls={open ? listboxId : undefined}
              aria-haspopup={listboxId ? "listbox" : undefined}
              aria-activedescendant={open ? activeOptionId : undefined}
              className="w-full min-w-0 bg-transparent text-body placeholder:text-muted-foreground outline-none pointer-coarse:min-h-11"
            />
          </div>
        )}
        {header && <div className="border-b">{header}</div>}
        <div ref={listRef}
          id={ownsListbox ? listboxId : undefined}
          role={ownsListbox ? "listbox" : undefined}
          aria-label={listboxLabel}
          aria-multiselectable={ownsListbox && multiple ? true : undefined}
          aria-activedescendant={ownsListbox && !searchable ? activeOptionId : undefined}
          tabIndex={ownsListbox && !searchable ? 0 : undefined}
          onKeyDown={ownsListbox ? handleKeyDown : undefined}
          onClickCapture={ownsListbox ? (event) => {
            const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(ITEM_SELECTOR) : null;
            if (!target) return;
            const items = getItems();
            const index = items.indexOf(target);
            if (index < 0) return;
            paintHighlight(items, index);
            // The textbox/listbox owns active-descendant focus. Return to it
            // before the row toggles or unmounts, including multi-selection.
            (searchable ? inputRef.current : listRef.current)?.focus({ preventScroll: true });
          } : undefined}
          onFocusCapture={ownsListbox ? (event) => {
            const items = getItems();
            const focusedItem = items.findIndex((item) => item.isSameNode(event.target));
            if (focusedItem >= 0) paintHighlight(items, focusedItem);
            else if (event.target === event.currentTarget && highlightedIndex.current < 0) {
              const selected = items.findIndex((item) => item.getAttribute("aria-selected") === "true");
              paintHighlight(items, selected >= 0 ? selected : 0);
            }
          } : undefined}
          className="p-1 max-h-72 overflow-y-auto outline-none"
        >{children}</div>
        {footer && <div className="border-t p-1">{footer}</div>}
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// PickerItem — single selectable row
// ---------------------------------------------------------------------------

export function PickerItem({
  selected,
  disabled,
  onClick,
  hoverClassName,
  checkClassName,
  optionId,
  ariaLabel,
  className,
  tooltip,
  emptyValue = false,
  toggle = false,
  children,
}: {
  selected: boolean;
  disabled?: boolean;
  onClick: () => void;
  hoverClassName?: string;
  checkClassName?: string;
  /** Supplying an option ID opts this native row into listbox semantics. */
  optionId?: string;
  /** Expose native pressed state for reversible choices. Listbox options and
   * fixed empty-value commands keep their existing semantics. */
  toggle?: boolean;
  ariaLabel?: string;
  className?: string;
  /**
   * Marks this row as the field's fixed empty value ("No project",
   * "Unassigned", "No stage"). Such a row is pinned first for the eye but
   * excluded from search-result keyboard defaults, so typing a query and
   * pressing Enter commits the first real match instead of clearing the
   * field. Arrow keys can still reach it. Set this on rows that write
   * null/undefined — not on a real enum member that happens to read as
   * "none" (issue priority), which is a value like any other.
   */
  emptyValue?: boolean;
  /** Design-system tooltip for the row — useful when truncated content needs
   *  the full string, or when the row carries metadata that doesn't fit on
   *  a single line. Wrapped in a real Tooltip component (200ms delay,
   *  styled), not a native `title` attribute. */
  tooltip?: React.ReactNode;
  children: React.ReactNode;
}) {
  const button = (
    <button
      type="button"
      data-picker-item
      id={optionId}
      role={optionId ? "option" : undefined}
      aria-label={ariaLabel}
      aria-selected={optionId ? selected : undefined}
      aria-pressed={!optionId && toggle && !emptyValue ? selected : undefined}
      aria-disabled={optionId ? disabled === true : undefined}
      tabIndex={optionId ? -1 : undefined}
      {...(emptyValue ? { [EMPTY_ITEM_ATTR]: "" } : {})}
      disabled={disabled}
      onClick={onClick}
      className={cn("flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-body pointer-coarse:min-h-11", disabled ? "opacity-50 cursor-not-allowed" : hoverClassName ?? "hover:bg-accent", "transition-colors", className)}
    >
      {/* min-w-0 lets long children (like truncated label names) shrink
          inside the flex row instead of pushing the selected checkmark off
          the right edge. The check column always reserves its 14px slot
          (visible when selected, invisible otherwise) so unselected rows
          align with selected rows and the eye doesn't chase a jittery
          right edge. */}
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      <Check
        aria-hidden
        className={cn(
          "h-3.5 w-3.5 shrink-0 text-muted-foreground",
          checkClassName,
          selected ? "" : "invisible",
        )}
      />
    </button>
  );

  if (!tooltip) return button;

  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// PickerSection — group header
// ---------------------------------------------------------------------------

export function PickerSection({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="px-2 pt-2 pb-1 text-caption font-medium text-muted-foreground uppercase tracking-wider">
        {label}
      </div>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PickerEmpty — no results state
// ---------------------------------------------------------------------------

export function PickerEmpty() {
  const { t } = useT("issues");
  return (
    <div role="status" className="px-2 py-3 text-center text-body text-muted-foreground">
      {t(($) => $.pickers.no_results)}
    </div>
  );
}
