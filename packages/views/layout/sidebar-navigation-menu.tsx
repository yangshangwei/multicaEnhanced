"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { SlidersHorizontal } from "lucide-react";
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
  "min-h-8 min-w-0 flex-1 justify-center px-2 text-muted-foreground data-checked:bg-background data-checked:font-medium data-checked:text-foreground data-checked:hover:bg-background data-checked:focus:bg-background focus-visible:ring-2 focus-visible:ring-ring [&_[data-slot=dropdown-menu-radio-item-indicator]]:hidden max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11";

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
  const handingOff = useRef(false);
  const modeLabelId = useId();
  const modeDescriptionId = useId();

  useEffect(() => {
    setOpen(false);
  }, [preferences.owner, fullPath, client, sessionScope, authStatus, isCompact]);

  const label = t(($) => $.navigation.customize_sidebar);

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) handingOff.current = false;
        setOpen(next);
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
        <TooltipContent side="right">{label}</TooltipContent>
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
            className="mx-1 flex gap-1 rounded-md bg-muted p-1"
          >
            {(["simple", "full"] as const).map((mode) => (
              <DropdownMenuRadioItem
                key={mode}
                value={mode}
                closeOnClick={false}
                disabled={!preferences.ready}
                className={radioClass}
              >
                {t(($) => $.navigation[mode])}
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
