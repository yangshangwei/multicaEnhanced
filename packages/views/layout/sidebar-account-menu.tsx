"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronRight, ChevronUp, CircleHelp, Keyboard, LogOut, Moon, PanelLeft, SlidersHorizontal } from "lucide-react";
import { getApi } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import { SidebarWidthOptions, useSidebar } from "@multica/ui/components/ui/sidebar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { toast } from "sonner";
import { useLogout } from "../auth";
import { useT } from "../i18n";
import { currentPath, useNavigation } from "../navigation";
import { HelpMenuContent } from "./help-launcher";
import type { PageGuideContext } from "../help/page-guide-catalog";
import type { PersonalSettingsSection } from "./personal-settings-panel";
import type { useSidebarNavigationPreferences } from "./use-sidebar-navigation-preferences";

const rowClass = "min-h-9 gap-2.5 px-2 max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11";
const radioClass = "min-h-8 min-w-0 flex-1 justify-center px-2 text-muted-foreground data-checked:bg-background data-checked:font-medium data-checked:text-foreground data-checked:focus:bg-background focus-visible:ring-2 focus-visible:ring-ring [&_[data-slot=dropdown-menu-radio-item-indicator]]:hidden max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11";

export function SidebarAccountMenu({ preferences, triggerRef, onEditNavigation, onOpenSettings, onFeedback, returnFocus, versionSlot, appearanceAvailable = false, pageGuide, onPageIntroduction, iconOnly = false }: {
  preferences: ReturnType<typeof useSidebarNavigationPreferences>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onEditNavigation: () => void;
  onOpenSettings: (section: PersonalSettingsSection) => void;
  onFeedback: () => void;
  returnFocus: () => HTMLElement | null;
  versionSlot?: ReactNode;
  appearanceAvailable?: boolean;
  pageGuide?: PageGuideContext | null;
  onPageIntroduction?: () => void;
  iconOnly?: boolean;
}) {
  const { t } = useT("layout");
  const { t: settings } = useT("settings");
  const user = useAuthStore((state) => state.user);
  const authStatus = useAuthStore((state) => state.status);
  const logout = useLogout();
  const [open, setOpen] = useState(false);
  const [escapeCloseComplete, setEscapeCloseComplete] = useState(false);
  const [themePending, setThemePending] = useState(false);
  const themeOperation = useRef<symbol | null>(null);
  const handingOff = useRef(false);
  const sidebarSettingsTrigger = useRef<HTMLDivElement>(null);
  const helpTrigger = useRef<HTMLDivElement>(null);
  const restoreEscapeFocus = useRef(false);
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const client = getApi();
  const sessionScope = client.getSessionScope();
  const viewerId = user?.id;
  const { theme, setTheme } = useTheme();
  const modeLabelId = useId();
  const modeDescriptionId = useId();
  const themeLabelId = useId();
  const { state, isCompact } = useSidebar();
  const iconCollapsed = iconOnly || (state === "collapsed" && !isCompact);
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
    // Native nested-menu cleanup may return focus to a retiring child after
    // root Escape. Restore only after the completed close has committed and
    // only if it left focus without a live control; respect deliberate moves.
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      returnFocus()?.focus({ preventScroll: true });
    }
  }, [escapeCloseComplete, open, returnFocus]);
  useEffect(() => {
    themeOperation.current = null;
    setThemePending(false);
  }, [client, sessionScope, viewerId, authStatus]);
  const ownerIsCurrent = () => {
    const auth = useAuthStore.getState();
    return getApi() === client && client.getSessionScope() === sessionScope
      && auth.status === "authenticated" && auth.user?.id === viewerId;
  };
  const chooseTheme = async (value: string) => {
    if ((value !== "light" && value !== "dark" && value !== "system") || themeOperation.current !== null || value === theme || !ownerIsCurrent()) return;
    const operation = Symbol();
    themeOperation.current = operation;
    setThemePending(true);
    try {
      const saved = await setTheme(value);
      // Native persistence reports its own failure; false is never success.
      if (saved !== false && ownerIsCurrent()) toast.success(settings(($) => $.auto_save.toast_saved), { id: "settings-auto-save" });
    } catch {
      if (ownerIsCurrent()) toast.error(t(($) => $.account_menu.theme_failed));
    } finally {
      if (themeOperation.current === operation) {
        themeOperation.current = null;
        setThemePending(false);
      }
    }
  };
  const handoff = (action: () => void) => {
    handingOff.current = true;
    restoreEscapeFocus.current = false;
    setOpen(false);
    action();
  };
  const name = user?.name || user?.email || "Multica";
  const initials = (user?.name || user?.email || "U").charAt(0).toUpperCase();
  const avatarUrl = resolvePublicFileUrl(user?.avatar_url);
  return <DropdownMenu open={open} onOpenChange={(next, details) => {
    if (next) {
      handingOff.current = false;
      restoreEscapeFocus.current = false;
      setEscapeCloseComplete(false);
    } else if (details.reason === "escape-key" && !handingOff.current) {
      restoreEscapeFocus.current = true;
    }
    setOpen(next);
  }} onOpenChangeComplete={(next) => {
    if (!next && restoreEscapeFocus.current) setEscapeCloseComplete(true);
  }}>
    <Tooltip>
      <DropdownMenuTrigger ref={triggerRef} render={<TooltipTrigger data-slot="dropdown-menu-trigger" />}
        aria-label={name} title={name}
        className={cn("inline-flex h-8 min-w-0 max-w-full items-center gap-2 rounded-md px-2 text-body font-medium text-sidebar-foreground outline-hidden transition-colors hover:bg-sidebar-accent data-popup-open:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:h-11 max-lg:min-w-11 [@media(any-pointer:coarse)]:h-11 [@media(any-pointer:coarse)]:min-w-11", iconCollapsed && "justify-center px-1")}
      >
        <span aria-hidden="true"><ActorAvatar name={name} initials={initials} avatarUrl={avatarUrl} size="sm" /></span>
        {!iconCollapsed && <><span className="min-w-0 truncate">{name}</span><ChevronUp aria-hidden className="size-3 shrink-0 text-muted-foreground" /></>}
      </DropdownMenuTrigger>
      <TooltipContent side="right" hidden={!iconCollapsed}>{name}</TooltipContent>
    </Tooltip>
    <DropdownMenuContent align={iconOnly ? "end" : "start"} side={iconOnly ? "right" : "top"} sideOffset={8}
      finalFocus={() => handingOff.current ? false : returnFocus()}
      className="w-80 max-w-[calc(100vw-2rem)]"
    >
      <DropdownMenuItem className="gap-3 px-2 py-3" aria-label={t(($) => $.account_menu.profile)} aria-description={`${name}${user?.email ? ` · ${user.email}` : ""}`} onClick={() => handoff(() => onOpenSettings("profile"))}>
        <span aria-hidden="true"><ActorAvatar name={name} initials={initials} avatarUrl={avatarUrl} size="lg" /></span>
        <span className="min-w-0 flex-1"><span className="block truncate text-body font-medium">{user?.name || name}</span><span className="block truncate text-caption text-muted-foreground">{user?.email}</span></span>
        <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuGroup className="flex min-h-10 items-center gap-2 px-2 py-1 max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11">
        <Moon aria-hidden className="size-4 shrink-0" />
        <DropdownMenuLabel id={themeLabelId} className="min-w-0 flex-1 p-0 text-body font-normal text-foreground">{settings(($) => $.preferences.theme.title)}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(value) => { void chooseTheme(value); }} aria-labelledby={themeLabelId} aria-busy={themePending} className="flex shrink-0 gap-0.5 rounded-md bg-muted p-0.5">
          {(["light", "dark", "system"] as const).map((value) => <DropdownMenuRadioItem key={value} value={value} closeOnClick={false} aria-disabled={themePending} className={cn(radioClass, "min-w-max flex-none whitespace-nowrap")}>{settings(($) => $.preferences.theme[value])}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      <DropdownMenuSub onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key") sidebarSettingsTrigger.current?.focus({ preventScroll: true });
      }}>
        <DropdownMenuSubTrigger ref={sidebarSettingsTrigger} openOnHover={false} className={rowClass} aria-label={t(($) => $.account_menu.sidebar_settings)}>
          <PanelLeft aria-hidden /><span className="flex-1">{t(($) => $.account_menu.sidebar_settings)}</span><span className="text-caption text-muted-foreground">{t(($) => $.navigation[preferences.mode])}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-64 max-w-[calc(100vw-2rem)]" finalFocus={false}>
          <DropdownMenuGroup>
            <DropdownMenuLabel id={modeLabelId}>{t(($) => $.navigation.mode)}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={preferences.mode} onValueChange={(value) => { if (value === "simple" || value === "full") preferences.setMode(value); }} aria-labelledby={modeLabelId} aria-describedby={modeDescriptionId} className="mx-1 flex gap-1 rounded-md bg-muted p-1">
              {(["simple", "full"] as const).map((mode) => <DropdownMenuRadioItem key={mode} value={mode} closeOnClick={false} disabled={!preferences.ready} className={radioClass}>{t(($) => $.navigation[mode])}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
            <p id={modeDescriptionId} className="px-2 py-2 text-caption text-muted-foreground">{preferences.mode === "simple" ? t(($) => $.navigation.simple_description) : t(($) => $.navigation.full_description)}</p>
            <DropdownMenuItem disabled={!preferences.ready} className={rowClass} onClick={() => handoff(onEditNavigation)}><SlidersHorizontal aria-hidden />{t(($) => $.navigation.edit_simple)}</DropdownMenuItem>
            {preferences.mode === "full" && <p className="px-2 py-1 text-caption text-muted-foreground">{t(($) => $.account_menu.favorites_hint)}</p>}
          </DropdownMenuGroup>
          {!isCompact && <><DropdownMenuSeparator /><SidebarWidthOptions onSelect={() => setOpen(false)} /></>}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem className={rowClass} aria-label={settings(($) => $.page.tabs.preferences)} onClick={() => handoff(() => onOpenSettings("preferences"))}><SlidersHorizontal aria-hidden /><span className="flex-1">{settings(($) => $.page.tabs.preferences)}</span><span className="text-caption text-muted-foreground">{appearanceAvailable ? t(($) => $.account_menu.preferences_hint) : settings(($) => $.preferences.language.title)}</span><ChevronRight aria-hidden className="size-4 text-muted-foreground" /></DropdownMenuItem>
      <DropdownMenuItem className={rowClass} onClick={() => handoff(() => onOpenSettings("shortcuts"))}><Keyboard aria-hidden /><span className="flex-1">{settings(($) => $.page.tabs.shortcuts)}</span><ChevronRight aria-hidden className="size-4 text-muted-foreground" /></DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuSub onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key") helpTrigger.current?.focus({ preventScroll: true });
      }}>
        <DropdownMenuSubTrigger ref={helpTrigger} openOnHover={false} className={rowClass}><CircleHelp aria-hidden />{t(($) => $.account_menu.help_feedback)}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent finalFocus={false} className="min-w-48 max-w-64 max-lg:[&_[role=menuitem]]:min-h-11 [@media(any-pointer:coarse)]:[&_[role=menuitem]]:min-h-11"><HelpMenuContent versionSlot={versionSlot} pageGuide={pageGuide} onPageIntroduction={onPageIntroduction ? () => handoff(onPageIntroduction) : undefined} onFeedback={() => handoff(onFeedback)} /></DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem variant="destructive" className={rowClass} onClick={logout}><LogOut aria-hidden />{t(($) => $.sidebar.log_out)}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}
