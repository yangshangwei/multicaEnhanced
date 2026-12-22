"use client";

import { useCallback } from "react";
import { Search } from "lucide-react";
import { SidebarMenuButton, useSidebar } from "@multica/ui/components/ui/sidebar";
import {
  formatShortcut,
  getShortcutPlatform,
  useShortcut,
} from "@multica/core/shortcuts";
import { useSearchStore } from "./search-store";
import { useT } from "../i18n";
import { ShortcutKeycaps } from "../common/shortcut-keycaps";
import { cn } from "@multica/ui/lib/utils";

export function SearchTrigger() {
  const { t } = useT("search");
  const shortcut = useShortcut("openSearch");
  const { state, isCompact, setOpenMobile } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const label = t(($) => $.trigger.label);
  const hint = shortcut ? `${label} · ${formatShortcut(shortcut, getShortcutPlatform())}` : label;
  const openSearch = useCallback(() => {
    if (isCompact) setOpenMobile(false);
    useSearchStore.getState().setOpen(true);
  }, [isCompact, setOpenMobile]);

  return (
    <SidebarMenuButton
      aria-label={label}
      title={hint}
      tooltip={hint}
      className={cn("text-muted-foreground", iconCollapsed && "mx-auto")}
      onClick={openSearch}
    >
      <Search aria-hidden />
      {!iconCollapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {!iconCollapsed && shortcut ? (
        <ShortcutKeycaps shortcut={shortcut} decorative className="pointer-events-none ml-auto" />
      ) : null}
    </SidebarMenuButton>
  );
}
