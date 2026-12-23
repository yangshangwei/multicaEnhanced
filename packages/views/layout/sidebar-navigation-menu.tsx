"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Check, SlidersHorizontal } from "lucide-react";
import { getApi } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useSidebar } from "@multica/ui/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { useT } from "../i18n";
import { currentPath, useNavigation } from "../navigation";
import type { useSidebarNavigationPreferences } from "./use-sidebar-navigation-preferences";

const rowClass =
  "min-h-9 gap-2.5 px-2 max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11";
const radioClass =
  "min-h-7 min-w-0 flex-1 justify-center gap-1.5 rounded-md border border-transparent px-2 text-label font-normal text-muted-foreground hover:bg-transparent hover:text-foreground focus:bg-transparent focus:text-foreground data-checked:border-surface-border data-checked:bg-surface data-checked:font-semibold data-checked:text-foreground data-checked:shadow-sm data-checked:hover:bg-surface data-checked:focus:bg-surface dark:data-checked:border-input-fill dark:data-checked:bg-surface-selected dark:data-checked:hover:bg-surface-selected dark:data-checked:focus:bg-surface-selected focus-visible:ring-2 focus-visible:ring-ring [&_[data-slot=dropdown-menu-radio-item-indicator]]:hidden max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11";

/**
 * In-context sidebar customization control anchored in the workspace sidebar
 * header so navigation mode and favorites live directly beside the sidebar
 * they govern rather than inside the personal account menu.
 */
export function SidebarNavigationMenu({
  preferences,
  triggerRef,
  onEditNavigation,
}: {
  preferences: ReturnType<typeof useSidebarNavigationPreferences>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onEditNavigation: (opener: HTMLElement) => void;
}) {
  const { t } = useT("layout");
  const authStatus = useAuthStore((state) => state.status);
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const client = getApi();
  const sessionScope = client.getSessionScope();
  const { isCompact } = useSidebar();
  const [open, setOpen] = useState(false);
  const [escapeCloseComplete, setEscapeCloseComplete] = useState(false);
  const handingOff = useRef(false);
  const restoreEscapeFocus = useRef(false);
  const modeLabelId = useId();
  const modeDescriptionId = useId();

  useEffect(() => {
    restoreEscapeFocus.current = false;
    setEscapeCloseComplete(false);
    setOpen(false);
  }, [preferences.owner, fullPath, client, sessionScope, authStatus, isCompact]);

  useEffect(() => {
    if (!escapeCloseComplete) return;
    setEscapeCloseComplete(false);
    if (open || handingOff.current || !restoreEscapeFocus.current) return;
    restoreEscapeFocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [escapeCloseComplete, open, triggerRef]);

  const label = t(($) => $.navigation.customize_sidebar);

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next, details) => {
        if (next) {
          handingOff.current = false;
          restoreEscapeFocus.current = false;
          setEscapeCloseComplete(false);
        } else if (details.reason === "escape-key" && !handingOff.current) {
          restoreEscapeFocus.current = true;
        }
        setOpen(next);
      }}
      onOpenChangeComplete={(next) => {
        if (!next && restoreEscapeFocus.current) setEscapeCloseComplete(true);
      }}
    >
      <Tooltip>
        <DropdownMenuTrigger
          ref={triggerRef}
          render={<TooltipTrigger data-slot="dropdown-menu-trigger" />}
          aria-label={label}
          title={label}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-11 [@media(any-pointer:coarse)]:size-11"
        >
          <SlidersHorizontal aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="bottom"
        align="end"
        sideOffset={6}
        finalFocus={() => (handingOff.current ? false : triggerRef.current)}
        className="w-64 max-w-[calc(100vw-2rem)]"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel id={modeLabelId}>
            {t(($) => $.navigation.mode)}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={preferences.mode}
            onValueChange={(value) => {
              if (value === "simple" || value === "full") preferences.setMode(value);
            }}
            aria-labelledby={modeLabelId}
            aria-describedby={modeDescriptionId}
            className="mx-1 grid grid-cols-2 gap-0.5 rounded-lg border border-surface-border bg-input-fill/75 p-0.5 dark:bg-app-shell"
          >
            {(["simple", "full"] as const).map((mode) => (
              <DropdownMenuRadioItem
                key={mode}
                value={mode}
                closeOnClick={false}
                disabled={!preferences.ready}
                className={radioClass}
              >
                {preferences.mode === mode ? (
                  <Check aria-hidden className="size-3.5 shrink-0 text-brand" />
                ) : null}
                <span>{t(($) => $.navigation[mode])}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <p
            id={modeDescriptionId}
            className="px-2 py-2 text-caption text-muted-foreground"
          >
            {preferences.mode === "simple"
              ? t(($) => $.navigation.simple_description)
              : t(($) => $.navigation.full_description)}
          </p>
          <DropdownMenuItem
            disabled={!preferences.ready}
            className={rowClass}
            onClick={() => {
              handingOff.current = true;
              setOpen(false);
              if (triggerRef.current) onEditNavigation(triggerRef.current);
            }}
          >
            <SlidersHorizontal aria-hidden />
            {t(($) => $.navigation.edit_simple)}
          </DropdownMenuItem>
          {preferences.mode === "full" && (
            <p className="px-2 py-1 text-caption text-muted-foreground">
              {t(($) => $.navigation.favorites_hint)}
            </p>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
