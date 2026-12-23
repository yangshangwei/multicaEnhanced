"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronUp, CircleHelp, Keyboard, LogOut, Monitor, Moon, Settings, Sun } from "lucide-react";
import { getApi } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { useTheme } from "@multica/ui/components/common/theme-provider";
import { useSidebar } from "@multica/ui/components/ui/sidebar";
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

const rowClass = "min-h-9 gap-2.5 px-2 max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11";
const themeRadioClass =
  "h-7 w-7 min-w-0 flex-none justify-center rounded-sm p-0 text-muted-foreground hover:text-foreground data-checked:bg-background data-checked:text-foreground data-checked:shadow-xs data-checked:hover:bg-background data-checked:focus:bg-background focus-visible:ring-2 focus-visible:ring-ring [&_[data-slot=dropdown-menu-radio-item-indicator]]:hidden max-lg:h-10 max-lg:w-10 [@media(any-pointer:coarse)]:h-10 [@media(any-pointer:coarse)]:w-10";

const THEME_OPTIONS = [
  { value: "light", Icon: Sun },
  { value: "dark", Icon: Moon },
  { value: "system", Icon: Monitor },
] as const;

export function SidebarAccountMenu({ ownerKey, triggerRef, onOpenSettings, onFeedback, returnFocus, versionSlot, pageGuide, onPageIntroduction, iconOnly = false }: {
  ownerKey?: string | null;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onOpenSettings: (section: PersonalSettingsSection) => void;
  onFeedback: () => void;
  returnFocus: () => HTMLElement | null;
  versionSlot?: ReactNode;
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
  const helpTrigger = useRef<HTMLDivElement>(null);
  const restoreEscapeFocus = useRef(false);
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const client = getApi();
  const sessionScope = client.getSessionScope();
  const viewerId = user?.id;
  const { theme, setTheme } = useTheme();
  const themeLabelId = useId();
  const { state, isCompact } = useSidebar();
  const iconCollapsed = iconOnly || (state === "collapsed" && !isCompact);

  useEffect(() => {
    restoreEscapeFocus.current = false;
    setEscapeCloseComplete(false);
    setOpen(false);
  }, [ownerKey, fullPath, client, sessionScope, authStatus, isCompact]);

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
      await setTheme(value);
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
  const email = user?.email?.trim() || "";
  const subtitle = email || t(($) => $.account_menu.profile);
  const ActiveThemeIcon = theme === "light" ? Sun : theme === "dark" ? Moon : Monitor;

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
      className="w-64 max-w-[calc(100vw-2rem)]"
    >
      <DropdownMenuItem className="gap-3 px-2 py-2.5" aria-label={t(($) => $.account_menu.profile)} aria-description={`${name}${email ? ` · ${email}` : ""}`} onClick={() => handoff(() => onOpenSettings("profile"))}>
        <span aria-hidden="true"><ActorAvatar name={name} initials={initials} avatarUrl={avatarUrl} size="lg" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium">{user?.name || name}</span>
          <span className="block truncate text-caption text-muted-foreground">{subtitle}</span>
        </span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem className={rowClass} onClick={() => handoff(() => onOpenSettings("preferences"))}>
        <Settings aria-hidden />
        <span className="flex-1">{settings(($) => $.page.title)}</span>
      </DropdownMenuItem>
      <DropdownMenuGroup className="flex min-h-9 items-center gap-2.5 px-2 py-1 max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11">
        <ActiveThemeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <DropdownMenuLabel id={themeLabelId} className="min-w-0 flex-1 p-0 text-body font-normal text-foreground">{settings(($) => $.preferences.theme.title)}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(value) => { void chooseTheme(value); }} aria-labelledby={themeLabelId} aria-busy={themePending} className="flex shrink-0 gap-0.5 rounded-md bg-muted p-0.5">
          {THEME_OPTIONS.map(({ value, Icon }) => {
            const optionLabel = settings(($) => $.preferences.theme[value]);
            return (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                closeOnClick={false}
                aria-disabled={themePending}
                aria-label={optionLabel}
                title={optionLabel}
                className={themeRadioClass}
              >
                <Icon aria-hidden className="size-3.5" />
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem className={rowClass} onClick={() => handoff(() => onOpenSettings("shortcuts"))}>
        <Keyboard aria-hidden />
        <span className="flex-1">{settings(($) => $.page.tabs.shortcuts)}</span>
      </DropdownMenuItem>
      <DropdownMenuSub onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key") helpTrigger.current?.focus({ preventScroll: true });
      }}>
        <DropdownMenuSubTrigger ref={helpTrigger} className={rowClass}><CircleHelp aria-hidden />{t(($) => $.account_menu.help_feedback)}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent finalFocus={false} className="min-w-48 max-w-64 max-lg:[&_[role=menuitem]]:min-h-11 [@media(any-pointer:coarse)]:[&_[role=menuitem]]:min-h-11"><HelpMenuContent versionSlot={versionSlot} pageGuide={pageGuide} onPageIntroduction={onPageIntroduction ? () => handoff(onPageIntroduction) : undefined} onFeedback={() => handoff(onFeedback)} /></DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" className={rowClass} onClick={logout}><LogOut aria-hidden />{t(($) => $.sidebar.log_out)}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}
