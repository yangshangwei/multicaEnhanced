"use client";

import { iterationCapabilitiesOptions } from "@multica/core/iterations";
import { triageSettingsOptions, triageCountsOptions } from "@multica/core/triage";

import { issueStatusCategory } from "@multica/core/issues";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@multica/ui/lib/utils";
import { useScrollFade } from "@multica/ui/hooks/use-scroll-fade";
import { Button } from "@multica/ui/components/ui/button";
import { AppLink, useNavigation, currentPath } from "../navigation";
import { SidebarAccountMenu } from "./sidebar-account-menu";
import { SearchTrigger } from "../search/search-trigger";
import { PageGuideSheet } from "../help/page-guide-sheet";
import { useCurrentPageGuide } from "../help/use-current-page-guide";
import type { PageGuideContext } from "../help/page-guide-catalog";
import type { SettingsGuideTab } from "../settings/components/settings-nav";
import { PersonalSettingsPanel, type PersonalSettingsSection } from "./personal-settings-panel";
import { NavigationGroup, useNavigationGroupDisclosure } from "./sidebar-navigation-group";
import { SidebarPinList, SortablePinItem, type PinMoveActions } from "./sidebar-pins";
import { Layers,
  ChevronDown,
  ChevronRight,
  Plus,
  Check,
  SquarePen,
  MessageSquare,
  UsersRound,
  Inbox,
  BookOpen,
  RefreshCw,
  MoreHorizontal,
  X,
} from "lucide-react";
import { WorkspaceAvatar } from "../workspace/workspace-avatar";
import { Tooltip, TooltipTrigger, TooltipContent } from "@multica/ui/components/ui/tooltip";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@multica/ui/components/ui/collapsible";
import { CappedNumberFlow } from "@multica/ui/components/ui/number-flow";
import { StatusIcon } from "../issues/components/status-icon";
import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import { openCreateIssueWithPreference } from "@multica/core/issues/stores/create-mode-store";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@multica/ui/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { useAuthStore } from "@multica/core/auth";
import { issueViewDetailOptions } from "@multica/core/issue-views/queries";
import {
  issueViewContainerKey,
  useActiveIssueViewStore,
} from "@multica/core/issue-views/active-view-store";
import { useCurrentWorkspace, useWorkspacePaths, paths, accountPath, inboxPath, knowledgePath, parseAccountPath } from "@multica/core/paths";
import { workspaceListOptions, myInvitationListOptions, workspaceKeys } from "@multica/core/workspace/queries";
import { unmarkWorkspaceLeavePending } from "@multica/core/workspace/pending-delete";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { inboxUnreadSummaryOptions, hasOtherWorkspaceUnread } from "@multica/core/inbox/queries";
import { inboxEntryOptions } from "@multica/core/inbox";
import { knowledgeCountsOptions } from "@multica/core/knowledge";
import { chatSessionsOptions } from "@multica/core/chat/queries";
import { countUnreadChatMessages } from "@multica/core/chat/unread";
import { useChatStore } from "@multica/core/chat";
import { api, ApiError, getApi } from "@multica/core/api";
import { useModalStore } from "@multica/core/modals";
import { useConfigStore } from "@multica/core/config";
import { pinListOptions } from "@multica/core/pins/queries";
import { useDeletePin, useReorderPins } from "@multica/core/pins/mutations";
import { issueDetailOptions } from "@multica/core/issues/queries";
import { projectDetailOptions } from "@multica/core/projects/queries";
import type { PinnedItem, Workspace } from "@multica/core/types";
import { ProjectIcon } from "../projects/components/project-icon";
import { routeIconForPath } from "./route-icon-components";
import { useT } from "../i18n";
import {
  formatShortcut,
  getShortcutPlatform,
  useShortcut,
} from "@multica/core/shortcuts";
import { ShortcutKeycaps } from "../common/shortcut-keycaps";
import { useAppForeground } from "../common/use-app-foreground";
import { collaborationKeys, isCollaborationScopeCurrent, useCollaborationScope, type CollaborationScope } from "@multica/core/collaboration";
import { useWSEvent, useWSReconnect } from "@multica/core/realtime";
import { useScopeHistoryStore, useSidebarPreferences, type SidebarEntryId } from "@multica/core/navigation";
import { CollaborationCreationEntry } from "../collaboration/creation-form";

// Top-level nav items stay active when the user is on a child route
// (e.g. "Projects" stays lit on /:slug/projects/:id). Pinned items keep
// strict equality elsewhere — a pinned project shouldn't highlight on
// sub-pages of itself.
function isNavActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + "/");
}

// Stable empty arrays for query defaults. Using an inline `= []` default on
// `useQuery` creates a new array reference on every render when `data` is
// undefined (e.g. query disabled or loading) — which in turn breaks any
// `useEffect`/`useMemo` that depends on the value, and can trigger infinite
// re-render loops when the effect itself calls `setState`.
const EMPTY_PINS: PinnedItem[] = [];
const EMPTY_WORKSPACES: Awaited<ReturnType<typeof api.listWorkspaces>> = [];
const EMPTY_INVITATIONS: Awaited<ReturnType<typeof api.listMyInvitations>> = [];
const EMPTY_INBOX_SUMMARY: Awaited<ReturnType<typeof api.getInboxUnreadSummary>> = [];

import { personalNav, workNav, aiTeamNav, resourceNav, bottomNav, commonNav, SIDEBAR_NAVIGATION_ENTRIES, sidebarEntryAvailability, sidebarEntryHref, currentSidebarEntry, sidebarMoreIsActive, type SidebarCapabilitySnapshot, type NavItem } from "./sidebar-navigation-model";

import { useSidebarNavigationPreferences } from "./use-sidebar-navigation-preferences";
import { SidebarNavigationPanel, type SidebarNavigationPanelEntry } from "./sidebar-navigation-panel";
import { SidebarNavigationEditor } from "./sidebar-navigation-editor";

interface SidebarOverflowProps {
  simple: boolean;
  pinnedEntryIds: readonly SidebarEntryId[];
  onOpenPanel: (kind: "all" | "collaboration", opener: HTMLElement) => void;

  onStartCollaboration: () => void;
  moreTrigger: React.RefObject<HTMLButtonElement | null>;
  collaborationOpen: boolean;
}

function DraftDot() {
  const hasDraft = useIssueDraftStore((s) => s.hasDraft());
  if (!hasDraft) return null;
  return <span className="absolute top-0 right-0 size-1.5 rounded-full bg-brand" />;
}

/**
 * One top-level nav row. Every nav group renders through this, which is what
 * keeps their active and hover treatment identical across the four sections.
 * The icon is derived from the destination path rather than passed in, so the
 * sidebar and the desktop tab bar always agree — see route-icon-components.tsx.
 */
function NavRow({
  href,
  label,
  isActive,
  trailing,
  scopeCaption,
  description,
  className,
}: {
  href: string;
  label: string;
  isActive: boolean;
  /** Right-aligned adornment, e.g. an unread count. */
  trailing?: React.ReactNode;
  /** Supporting scope text stays out of the action's stable accessible name. */
  scopeCaption?: string;
  /** Additional accessible detail, such as a positive unread-message count. */
  description?: string;
  className?: string;
}) {
  const { pathname } = useNavigation();
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const Icon = routeIconForPath(href);
  return (
    <SidebarMenuItem className="min-w-0">
      <SidebarMenuButton
        isActive={isActive}
        aria-current={isActive ? (pathname === href ? "page" : "location") : undefined}
        aria-label={iconCollapsed || scopeCaption || description ? label : undefined}
        aria-description={description ?? scopeCaption}
        title={description ? `${label} · ${description}` : scopeCaption ?? label}
        tooltip={iconCollapsed ? `${label}${description ?? scopeCaption ? ` · ${description ?? scopeCaption}` : ""}` : undefined}
        render={<AppLink href={href} />}
        className={cn("text-muted-foreground hover:not-data-active:bg-sidebar-accent/70 data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground",
          scopeCaption && "h-auto min-h-10 py-1.5 pointer-coarse:min-h-11 data-active:font-medium", iconCollapsed && "relative mx-auto", className)}
      >
        <Icon aria-hidden />
        {!iconCollapsed && (scopeCaption ? <span className="flex min-w-0 flex-1 flex-col items-start">
          <span className="max-w-full truncate">{label}</span>
          <span aria-hidden="true" className="max-w-full truncate text-caption font-normal">{scopeCaption}</span>
        </span> : <span className="min-w-0 flex-1 truncate">{label}</span>)}
        {trailing && <span className={iconCollapsed ? "absolute right-0 top-0 rounded bg-sidebar px-0.5 text-micro" : "shrink-0"}>{trailing}</span>}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function SidebarSettingsIconLink({
  href,
  label,
  isActive,
  pathname,
}: {
  href: string;
  label: string;
  isActive: boolean;
  pathname: string;
}) {
  const Icon = routeIconForPath(href);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<AppLink href={href} />}
        data-sidebar="menu-button"
        data-href={href}
        data-active={isActive ? "true" : undefined}
        aria-label={label}
        aria-current={isActive ? (pathname === href ? "page" : "location") : undefined}
        title={label}
        className="ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:not-data-active:bg-sidebar-accent/70 hover:not-data-active:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-11 [@media(any-pointer:coarse)]:size-11"
      >
        <Icon aria-hidden className="size-4" />
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function PinMenuItem({ href, label, iconNode, isActive, onNavigate, linkRef }: {
  href: string; label: string; iconNode: React.ReactNode; isActive: boolean; onNavigate?: () => void; linkRef?: React.Ref<HTMLAnchorElement>;
}) {
  return <DropdownMenuItem render={<AppLink ref={linkRef} href={href} newTabTitle={label} />} aria-current={isActive ? "page" : undefined}
    className={cn("min-h-8 [@media(any-pointer:coarse)]:min-h-11", isActive && "bg-accent font-medium text-accent-foreground")} onClick={onNavigate}>
    {iconNode}<span className="min-w-0 flex-1 truncate">{label}</span>
  </DropdownMenuItem>;
}

/**
 * Smart wrapper that resolves a pin's display data (label + status/icon)
 * from the issue / project detail query cache. Both queries are declared
 * unconditionally with `enabled` gates so the hook order stays stable
 * regardless of `pin.item_type`.
 *
 * Loading: render a flat skeleton so the sidebar height doesn't jump.
 * Transient failures retain cached details; cold/denied reads retain a retry.
 * Issue/project 404s auto-unpin, while old-backend view 404s remain retryable.
 */
export function PinRow({
  pin,
  href,
  pathname,
  onUnpin,
  wsId,
  inMenu = false,
  moveActions,
}: {
  pin: PinnedItem;
  href: string;
  pathname: string;
  onUnpin: () => void;
  wsId: string;
  inMenu?: boolean;
  moveActions?: PinMoveActions;
}) {
  const isIssue = pin.item_type === "issue";
  const isView = pin.item_type === "view";
  const { t } = useT("layout");
  const client = useQueryClient();
  const retryElement = useRef<HTMLElement | null>(null);
  const restoreRetryFocus = useRef(false);
  const trackRetry = useCallback((element: HTMLElement | null) => {
    if (!element) restoreRetryFocus.current = retryElement.current === document.activeElement;
    retryElement.current = element;
  }, []);
  const focusRecoveredLink = useCallback((element: HTMLAnchorElement | null) => {
    if (element && restoreRetryFocus.current) {
      restoreRetryFocus.current = false;
      element.focus({ preventScroll: true });
    }
  }, []);
  const p = useWorkspacePaths();
  const setActiveView = useActiveIssueViewStore((s) => s.setActive);
  const issueQuery = useQuery({
    ...issueDetailOptions(wsId, pin.item_id),
    enabled: isIssue,
  });
  const projectQuery = useQuery({
    ...projectDetailOptions(wsId, pin.item_id),
    enabled: pin.item_type === "project",
  });
  const viewQuery = useQuery({
    ...issueViewDetailOptions(wsId, pin.item_id),
    enabled: isView,
  });

  const query = isView ? viewQuery : isIssue ? issueQuery : projectQuery;
  const unavailable = query.error instanceof ApiError && !query.error.isStaleAuthResponse &&
    [401, 403, 404].includes(query.error.status);
  const queryKey = isView ? issueViewDetailOptions(wsId, pin.item_id).queryKey
    : isIssue ? issueDetailOptions(wsId, pin.item_id).queryKey : projectDetailOptions(wsId, pin.item_id).queryKey;
  const deniedEntry = unavailable ? client.getQueryCache().find({ queryKey, exact: true }) : undefined;
  useEffect(() => {
    if (!deniedEntry || query.data == null) return;
    const entry = client.getQueryCache().find({ queryKey: deniedEntry.queryKey, exact: true });
    // Clear only the denied snapshot, never a newer response or a replacement query.
    if (entry !== deniedEntry || entry.state.error !== query.error || entry.state.data !== query.data) return;
    entry.setData(undefined, { manual: true, updatedAt: 0 });
    entry.setState({ error: query.error, status: "error" });
  }, [client, deniedEntry, query.data, query.error]);

  const triggeredRef = useRef(false);
  useEffect(() => {
    // Views are exempt from 404-auto-unpin: an installed desktop client
    // talking to an older backend without the view endpoints sees 404 for
    // every view pin — auto-unpinning would permanently delete them all.
    // The row remains unavailable/retryable without deleting the saved pin.
    if (isView) return;
    const err = isIssue ? issueQuery.error : projectQuery.error;
    if (err instanceof ApiError && !err.isStaleAuthResponse && err.status === 404 && !triggeredRef.current) {
      triggeredRef.current = true;
      onUnpin();
    }
  }, [isIssue, isView, issueQuery.error, onUnpin, projectQuery.error]);

  const activeViewByContainer = useActiveIssueViewStore((s) => s.active);
  const failed = query.isError || (query.isFetching && query.errorUpdatedAt > query.dataUpdatedAt);
  if (unavailable || (query.data == null && failed)) {
    const retry = () => { if (!query.isFetching) void query.refetch({ cancelRefetch: false }); };
    if (inMenu) return <DropdownMenuItem ref={trackRetry} closeOnClick={false} aria-disabled={query.isFetching || undefined}
      aria-label={t(($) => $.sidebar.pin_retry)} aria-description={t(($) => unavailable ? $.sidebar.pin_access_unavailable : $.sidebar.pin_retry_hint)}
      className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11" onClick={retry}>
      <RefreshCw aria-hidden className={query.isFetching ? "animate-spin motion-reduce:animate-none" : undefined} />
      {t(($) => query.isFetching ? $.sidebar.pin_retrying : $.sidebar.pin_unavailable)}
    </DropdownMenuItem>;
    return <SidebarMenuItem>
      <SidebarMenuButton ref={trackRetry} aria-label={t(($) => $.sidebar.pin_retry)} aria-disabled={query.isFetching || undefined}
        aria-description={t(($) => unavailable ? $.sidebar.pin_access_unavailable : $.sidebar.pin_retry_hint)} onClick={retry}
        className="text-muted-foreground aria-disabled:pointer-events-auto">
        <RefreshCw aria-hidden className={query.isFetching ? "animate-spin motion-reduce:animate-none" : undefined} />
        <span className="min-w-0 flex-1 truncate">{t(($) => query.isFetching ? $.sidebar.pin_retrying : $.sidebar.pin_unavailable)}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>;
  }
  if (query.data == null) return <PinSkeleton />;
  if (isView) {
    const view = viewQuery.data;
    if (!view) return null;
    // One resolved scope drives the path AND the container key so an
    // unrecognised scope_type from a newer backend degrades coherently.
    const scopeType: "workspace" | "my" | "project" =
      view.scope_type === "my"
        ? "my"
        : view.scope_type === "project" && view.scope_id
          ? "project"
          : "workspace";
    const viewPath =
      scopeType === "my"
        ? p.myIssues()
        : scopeType === "project"
          ? p.projectDetail(view.scope_id!)
          : p.issues();
    const containerKey = issueViewContainerKey(wsId, {
      scope_type: scopeType,
      scope_id: scopeType === "project" ? view.scope_id : null,
    });
    if (inMenu) return <PinMenuItem linkRef={focusRecoveredLink} href={`${viewPath}?view=${view.id}`} label={view.name} iconNode={<Layers aria-hidden />}
      isActive={pathname === viewPath && activeViewByContainer[containerKey] === view.id} onNavigate={() => setActiveView(containerKey, view.id)} />;
    return (
      <SortablePinItem
        linkRef={focusRecoveredLink}
        {...moveActions!}
        pin={pin}
        // ?view= keeps a web reload on the view for the surfaces that mount
        // the URL-sync hook (/issues, /my-issues). Project pages don't sync
        // yet — there the query is inert and reload falls back to the plain
        // page; click-through activation still works everywhere.
        href={`${viewPath}?view=${view.id}`}
        pathname={pathname}
        onUnpin={onUnpin}
        label={view.name}
        iconNode={<Layers aria-hidden className="shrink-0" />}
        // Active only when this exact view is open on its surface — the
        // path alone also matches the plain tab.
        isActiveOverride={
          pathname === viewPath && activeViewByContainer[containerKey] === view.id
        }
        onNavigate={() => setActiveView(containerKey, view.id)}
      />
    );
  }

  if (isIssue) {
    const issue = issueQuery.data;
    if (!issue) return null;
    const label = issue.title;
    const iconNode = (
      <StatusIcon
        status={issue.status}
        category={issueStatusCategory(issue) ?? undefined}
        className="shrink-0"
      />
    );
    if (inMenu) return <PinMenuItem linkRef={focusRecoveredLink} href={href} label={label} iconNode={iconNode} isActive={pathname === href} />;
    return (
      <SortablePinItem
        linkRef={focusRecoveredLink}
        {...moveActions!}
        pin={pin}
        href={href}
        pathname={pathname}
        onUnpin={onUnpin}
        label={label}
        iconNode={iconNode}
      />
    );
  }

  const project = projectQuery.data;
  if (!project) return null;
  const iconNode = <ProjectIcon project={project} size="sm" />;
  if (inMenu) return <PinMenuItem linkRef={focusRecoveredLink} href={href} label={project.title} iconNode={iconNode} isActive={pathname === href} />;
  return (
    <SortablePinItem
      linkRef={focusRecoveredLink}
      {...moveActions!}
      pin={pin}
      href={href}
      pathname={pathname}
      onUnpin={onUnpin}
      label={project.title}
      iconNode={iconNode}
    />
  );
}

function PinSkeleton() {
  return (
    <SidebarMenuItem>
      <div className="flex h-8 w-full items-center gap-2 px-2">
        <div className="size-4 shrink-0 rounded-sm bg-sidebar-accent/40" />
        <div className="h-3.5 w-24 rounded bg-sidebar-accent/40" />
      </div>
    </SidebarMenuItem>
  );
}

interface AppSidebarProps {
  topSlot?: React.ReactNode;
  searchSlot?: React.ReactNode;
  versionSlot?: React.ReactNode;
  personalAppearanceSlot?: React.ReactNode;
  pageGuideSettingsTabs?: readonly SettingsGuideTab[];
  headerClassName?: string;
  headerStyle?: React.CSSProperties;
  /** A navigation preview only; never installs a workspace route/provider. */
  navigationWorkspace?: Workspace | null;
  onWorkspaceSelect?: (slug: string) => void;
  workspaceListUnavailable?: boolean;
  onRetryWorkspaces?: () => void;
}

export function AppSidebar({ topSlot, searchSlot, versionSlot, personalAppearanceSlot, headerClassName, headerStyle,
  navigationWorkspace, onWorkspaceSelect, workspaceListUnavailable = false, onRetryWorkspaces, pageGuideSettingsTabs }: AppSidebarProps = {}) {
  const { t } = useT("layout");
  const { t: ui } = useT("ui");
  const preferences = useSidebarNavigationPreferences();
  const { ready: preferencesReady, mode, simpleModeHintSeen, markSimpleModeHintSeen } = preferences;
  const simple = mode === "simple";
  const [panel, setPanel] = useState<"all" | "collaboration" | null>(null);
  const [showSimpleModeHint, setShowSimpleModeHint] = useState(false);
  const simpleModeHintEvaluated = useRef(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [personalSection, setPersonalSection] = useState<PersonalSettingsSection | null>(null);
  const feedbackOpen = useModalStore((state) => state.modal === "feedback");
  const pageGuide = useCurrentPageGuide(pageGuideSettingsTabs);
  const [guideRequest, setGuideRequest] = useState<PageGuideContext | null>(null);
  const navigationOpener = useRef<HTMLElement | null>(null);
  const creationOpener = useRef<HTMLElement | null>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const navigation = useNavigation();
  const routeWorkspace = useCurrentWorkspace();
  const workspace = navigationWorkspace === undefined ? routeWorkspace : navigationWorkspace;
  const activeWorkspace = workspace !== null && routeWorkspace?.id === workspace.id && isNavActive(navigation.pathname, `/${workspace.slug}`);
  const { data: workspaces = EMPTY_WORKSPACES } = useQuery(workspaceListOptions());
  const { data: invitations = EMPTY_INVITATIONS } = useQuery(myInvitationListOptions());
  const creationDisabled = useConfigStore((state) => state.workspaceCreationDisabled);
  const selectWorkspace = (slug: string) => {
    useModalStore.getState().cancelWorkspaceIssueCreation();
    if (onWorkspaceSelect) onWorkspaceSelect(slug);
    else navigation.push(paths.workspace(slug).issues());
  };
  const pickerProps = { workspace, workspaces, invitations, creationDisabled, selectWorkspace };
  const { setOpenMobile, state, isCompact, hasExternalTrigger } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const scope = useCollaborationScope();
  const [collaborationOpen, setCollaborationOpen] = useState(false);
  const collaborationTrigger = useRef<HTMLButtonElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const fullPath = currentPath(navigation);
  const creationKey = `${scope.apiScope}:${scope.userId}:${workspace?.id ?? "account"}`;
  const restoreCollaborationFocus = useRef(false);
  const visibleFocusTarget = useCallback((preferred?: HTMLElement | null) => {
    const candidates = [preferred, moreTrigger.current, collaborationTrigger.current, ...document.querySelectorAll<HTMLElement>('[data-slot="sidebar-trigger"]')];
    return candidates.find((element) => element?.isConnected && element !== document.body && (element.checkVisibility ? element.checkVisibility({ checkVisibilityCSS: true }) : !element.closest("[hidden]") && getComputedStyle(element).display !== "none" && getComputedStyle(element).visibility !== "hidden")) ?? null;
  }, []);
  const collaborationReturnFocus = React.useMemo(() => ({
    get current() { return visibleFocusTarget(creationOpener.current); },
  }), [visibleFocusTarget]);
  const personalReturnFocus = useCallback(() => visibleFocusTarget(accountTrigger.current), [visibleFocusTarget]);
  const openPageIntroduction = () => {
    if (!pageGuide) return;
    setOpenMobile(false);
    setPanel(null);
    setEditorOpen(false);
    setGuideRequest(pageGuide);
  };
  const openPersonalSettings = (section: PersonalSettingsSection) => {
    setOpenMobile(false);
    setPanel(null);
    setEditorOpen(false);
    setPersonalSection(section);
  };
  const openFeedback = () => {
    setOpenMobile(false);
    setPanel(null);
    setEditorOpen(false);
    useModalStore.getState().open("feedback", { returnFocus: personalReturnFocus });
  };
  const openPanel = (kind: "all" | "collaboration", opener: HTMLElement) => {
    navigationOpener.current = opener;
    setOpenMobile(false);
    setPanel(kind);
  };
  const openEditor = (opener: HTMLElement) => {
    navigationOpener.current = opener;
    setOpenMobile(false);
    setPanel(null);
    setEditorOpen(true);
  };
  const onStartCollaboration = () => {
    creationOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPanel(null);
    useModalStore.getState().cancelWorkspaceIssueCreation();
    restoreCollaborationFocus.current = false;
    setOpenMobile(false);
    setCollaborationOpen(true);
  };
  const onCollaborationDismiss = () => {
    if (isCompact) {
      restoreCollaborationFocus.current = true;
      setOpenMobile(true);
    }
  };
  const overflow = { onStartCollaboration, moreTrigger, collaborationOpen, simple, pinnedEntryIds: preferences.pinnedEntryIds, onOpenPanel: openPanel };
  useEffect(() => { setPanel(null); setEditorOpen(false); }, [preferences.mode, preferences.owner, fullPath]);
  useEffect(() => {
    if (panel !== "all") {
      simpleModeHintEvaluated.current = false;
      setShowSimpleModeHint(false);
      return;
    }
    if (!preferencesReady || simpleModeHintEvaluated.current) return;
    simpleModeHintEvaluated.current = true;
    const shouldShowHint = mode === "simple" && !simpleModeHintSeen;
    setShowSimpleModeHint(shouldShowHint);
    if (shouldShowHint) markSimpleModeHintSeen();
  }, [panel, preferencesReady, mode, simpleModeHintSeen, markSimpleModeHintSeen]);
  useEffect(() => { restoreCollaborationFocus.current = false; setOpenMobile(false); }, [fullPath, creationKey, setOpenMobile]);
  useEffect(() => { if (!useSidebarPreferences.persist.hasHydrated()) void useSidebarPreferences.persist.rehydrate(); }, []);
  const scroll = useRef<HTMLDivElement>(null);
  const fade = useScrollFade(scroll, 24);
  const header = (
    <SidebarHeader className={cn("px-0 pt-3 pb-0", headerClassName, iconCollapsed && "items-center")} style={headerStyle}>
      {!hasExternalTrigger && !isCompact && <div className={cn("flex h-8 items-center", !iconCollapsed && "justify-end px-2")}>
        {iconCollapsed ? <Tooltip>
          <TooltipTrigger data-slot="sidebar-trigger" render={<SidebarTrigger className="hidden lg:inline-flex [@media(any-pointer:coarse)]:size-11" />} />
          <TooltipContent side="right">{ui(($) => $.toggle_sidebar)}</TooltipContent>
        </Tooltip> : <SidebarTrigger className="hidden lg:inline-flex [@media(any-pointer:coarse)]:size-11" />}
      </div>}
      <div data-sidebar-scope="workspace" className="min-w-0 w-full">
        {activeWorkspace && workspace ? <ActiveWorkspacePicker {...pickerProps} workspace={workspace} /> : <WorkspacePicker {...pickerProps} />}
        <SidebarGroup className={cn("py-1", iconCollapsed && "items-center px-0")}>
          <div role="group" aria-label={t(($) => $.sidebar.start_work)} className="min-w-0 w-full">
            <SidebarMenu className="gap-0.5">
              {activeWorkspace && searchSlot && <SidebarMenuItem>{searchSlot}</SidebarMenuItem>}
              {!activeWorkspace && workspace && <SidebarMenuItem><SearchTrigger workspaceHref={paths.workspace(workspace.slug).issues()} workspaceName={workspace.name} /></SidebarMenuItem>}
              <SidebarCreateIssue workspace={workspace} workspaceActive={activeWorkspace} />
            </SidebarMenu>
          </div>
        </SidebarGroup>
      </div>
    </SidebarHeader>
  );
  const collaborationNavigation = <CollaborationNavigation key="collaboration" simple={simple} onStartCollaboration={onStartCollaboration} collaborationTrigger={collaborationTrigger} />;
  const directory = <>
    <UnifiedInboxNavigation workspace={workspace} workspaceActive={activeWorkspace} />
    {!workspace && simple && collaborationNavigation}
    <div data-sidebar-scope="workspace" className="min-w-0">
      {activeWorkspace && workspace ? <WorkspaceNavigation workspace={workspace} overflow={overflow} collaborationNavigation={collaborationNavigation} /> : <>
        {!simple && <SidebarWorkspaceLinks workspace={workspace} workspaceActive={false} />}
        {workspace && <WorkspacePreview workspace={workspace} overflow={overflow} collaborationNavigation={collaborationNavigation} />}
      </>}
      {!workspace && <>
        {(workspaceListUnavailable || !iconCollapsed || !simple) && <SidebarGroup className={iconCollapsed ? "items-center px-0" : undefined}><SidebarGroupContent>
          {workspaceListUnavailable ? <SidebarMenu><SidebarMenuItem><SidebarMenuButton onClick={onRetryWorkspaces}>
            <RefreshCw aria-hidden /><span className={iconCollapsed ? "sr-only" : undefined}>{t(($) => $.sidebar.retry_workspaces)}</span>
          </SidebarMenuButton></SidebarMenuItem></SidebarMenu> : !iconCollapsed && <p className="px-2 py-2 text-caption text-muted-foreground">{t(($) => $.sidebar.no_workspace_selected)}</p>}
          {!simple && iconCollapsed && <SidebarMore {...overflow} />}
        </SidebarGroupContent></SidebarGroup>}
        {simple && <SimpleNavigation overflow={overflow} />}
      </>}
    </div>
    {!workspace && !simple && collaborationNavigation}
  </>;
  const footerNav = !workspace
    ? []
    : iconCollapsed
      ? bottomNav.filter((item) => item.key === "settings")
      : simple
        ? []
        : bottomNav;
  const simpleSettingsHref = workspace && simple && !iconCollapsed ? paths.workspace(workspace.slug).settings() : null;
  return <><Sidebar variant="inset" collapsible="icon" compactFinalFocus={personalSection !== null || editorOpen || feedbackOpen || guideRequest !== null ? false : undefined} compactInitialFocus={() => {
    const requested = restoreCollaborationFocus.current;
    restoreCollaborationFocus.current = false;
    return requested ? visibleFocusTarget(simple ? moreTrigger.current : collaborationTrigger.current) : true;
  }}>
    {topSlot}
    <nav aria-label={t(($) => $.global_navigation.label)} className="flex min-h-0 flex-1 flex-col" onClickCapture={(event) => {
      if (event.target instanceof Element && event.target.closest("a[href]")) {
        useModalStore.getState().cancelWorkspaceIssueCreation();
      }
    }}>
      {isCompact ? <SidebarContent ref={scroll} style={fade}>
        <div className="shrink-0">{header}{directory}</div>
      </SidebarContent> : <>
        {header}
        <SidebarContent ref={scroll} style={fade}>{directory}</SidebarContent>
      </>}
      <SidebarFooter className={cn("p-2", iconCollapsed && "items-center px-0")}>
        {footerNav.length > 0 && workspace && <SidebarMenu className="gap-0.5">{footerNav.map((item) => {
          const href = paths.workspace(workspace.slug)[item.key]();
          return <NavRow key={item.key} href={href} label={t(($) => $.nav[item.labelKey])} scopeCaption={iconCollapsed ? workspace.name : undefined} isActive={isNavActive(navigation.pathname, href)} />;
        })}</SidebarMenu>}
        <div data-testid="sidebar-footer-row" className={cn("flex min-w-0 items-center gap-2", iconCollapsed && "flex-col")}>
          <SidebarAccountMenu preferences={preferences} triggerRef={accountTrigger} versionSlot={versionSlot}
            pageGuide={pageGuide} onPageIntroduction={openPageIntroduction}
            appearanceAvailable={personalAppearanceSlot != null} onOpenSettings={openPersonalSettings} onFeedback={openFeedback} returnFocus={personalReturnFocus}
            onEditNavigation={() => { if (accountTrigger.current) openEditor(accountTrigger.current); }} />
          {simpleSettingsHref && <SidebarSettingsIconLink href={simpleSettingsHref} label={t(($) => $.nav.settings)} isActive={isNavActive(navigation.pathname, simpleSettingsHref)} pathname={navigation.pathname} />}
        </div>
      </SidebarFooter>
    </nav>
    <SidebarRail />
  </Sidebar>
    <NavigationSurfaces workspace={workspace} panel={panel} setPanel={setPanel} editorOpen={editorOpen} setEditorOpen={setEditorOpen}
      preferences={preferences} compact={isCompact} anchor={navigationOpener} finalFocus={collaborationOpen ? false : () => visibleFocusTarget(navigationOpener.current)}
      showSimpleModeHint={showSimpleModeHint} onDismissSimpleModeHint={() => setShowSimpleModeHint(false)}
      onSwitchToFullMode={() => { preferences.setMode("full"); setShowSimpleModeHint(false); setPanel(null); }}
      onStartCollaboration={onStartCollaboration} editorFinalFocus={() => visibleFocusTarget(accountTrigger.current)} />
    {guideRequest && <PageGuideSheet context={pageGuide ?? guideRequest} open onClose={() => setGuideRequest(null)} finalFocus={personalReturnFocus} />}
    {/* The host retains ownership of unresolved saves even after its Sheet closes. */}
    <PersonalSettingsPanel section={personalSection} onClose={() => setPersonalSection(null)} appearanceSlot={personalAppearanceSlot} finalFocus={personalReturnFocus} />
    {/* Sidebar replaces its children when it switches to a compact Sheet. */}
    <CollaborationCreationEntry key={creationKey} scope={scope} sourceWorkspaceId={workspace?.id} open={collaborationOpen} onOpenChange={setCollaborationOpen} onDismiss={onCollaborationDismiss} hideTrigger returnFocus={collaborationReturnFocus} />
  </>;
}

function SidebarCreateIssue({ workspace, workspaceActive }: {
  workspace: Workspace | null;
  workspaceActive: boolean;
}) {
  const { t } = useT("layout");
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const shortcut = useShortcut("createIssue");
  const pendingCreation = useModalStore((state) => state.workspaceIssueCreation);
  const userId = useAuthStore((state) => state.user?.id);
  const authStatus = useAuthStore((state) => state.status);
  const workspaceCaption = workspace?.name ?? t(($) => $.sidebar.open_workspace_to_create);
  const createTooltip = `${t(($) => $.sidebar.new_issue)} · ${workspaceCaption}${workspaceActive && shortcut ? ` · ${formatShortcut(shortcut, getShortcutPlatform())}` : ""}`;

  useEffect(() => {
    if (!pendingCreation) return;
    const client = getApi();
    const viewer = useAuthStore.getState();
    // A preview may retain the handoff, but only ModalRegistry can consume it.
    useModalStore.getState().reconcileWorkspaceIssueCreation(pendingCreation, {
      api: client, sessionScope: client.getSessionScope(),
      userId: viewer.status === "authenticated" ? viewer.user?.id ?? null : null,
      path: fullPath,
    });
  }, [pendingCreation, fullPath, userId, authStatus]);

  const createIssue = () => {
    if (!workspace) return;
    if (workspaceActive) {
      openCreateIssueWithPreference();
      return;
    }
    const viewer = useAuthStore.getState();
    if (viewer.status !== "authenticated" || !viewer.user) return;
    const client = getApi();
    const targetPath = paths.workspace(workspace.slug).issues();
    useModalStore.getState().queueWorkspaceIssueCreation({
      api: client, sessionScope: client.getSessionScope(), userId: viewer.user.id,
      workspaceId: workspace.id, workspaceSlug: workspace.slug,
      originPath: fullPath, targetPath,
    });
    navigation.push(targetPath);
  };

  return <SidebarMenuItem className="min-w-0"><SidebarMenuButton disabled={!workspace} onClick={createIssue}
          aria-label={t(($) => $.sidebar.new_issue)}
          aria-description={workspace ? workspace.name : t(($) => $.sidebar.open_workspace_to_create)}
          title={createTooltip}
          tooltip={iconCollapsed ? `${t(($) => $.sidebar.new_issue)} · ${workspaceCaption}` : undefined}
          className={cn("font-medium [@media(any-pointer:coarse)]:min-h-11", iconCollapsed ? "relative mx-auto" : "bg-sidebar-accent/70 hover:bg-sidebar-accent")}>
          <SquarePen aria-hidden />
          {!iconCollapsed && <span className="min-w-0 flex-1 truncate">{t(($) => $.sidebar.new_issue)}</span>}
          {!iconCollapsed && workspaceActive && <span className="absolute right-1 top-1 size-1.5"><DraftDot /></span>}
          {iconCollapsed && workspaceActive && <DraftDot />}
          {!iconCollapsed && workspaceActive && shortcut && <ShortcutKeycaps shortcut={shortcut} decorative className="pointer-events-none ms-auto shrink-0" />}
        </SidebarMenuButton></SidebarMenuItem>;
}

function SidebarWorkspaceLinks({ workspace, workspaceActive, inboxUnread, chatUnread }: {
  workspace: Workspace | null;
  workspaceActive: boolean;
  inboxUnread?: number;
  chatUnread?: number;
}) {
  const { t } = useT("layout");
  const navigation = useNavigation();
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  return <SidebarGroup className={cn("py-1", iconCollapsed && "items-center px-0")}>
      <SidebarMenu className="gap-0.5">
        {workspace ? workspaceActive ? <WorkspaceChatLink workspace={workspace} unread={chatUnread} /> : <WorkspaceChatLink workspace={workspace} />
          : <SidebarMenuItem className="min-w-0"><SidebarMenuButton disabled aria-label={t(($) => $.nav.chat)}
            aria-description={t(($) => $.sidebar.open_workspace_to_chat)} title={t(($) => $.sidebar.open_workspace_to_chat)}
            className={cn("text-muted-foreground", iconCollapsed && "mx-auto")}>
            <MessageSquare aria-hidden />
            {!iconCollapsed && <span className="min-w-0 flex-1 truncate">{t(($) => $.nav.chat)}</span>}
          </SidebarMenuButton></SidebarMenuItem>}
        {workspace && !iconCollapsed && personalNav.map((item) => {
          const href = paths.workspace(workspace.slug)[item.key]();
          const count = item.key === "inbox" ? inboxUnread : undefined;
          return <NavRow key={item.key} href={href} label={t(($) => $.nav[item.labelKey])}
            isActive={isNavActive(navigation.pathname, href)}
            trailing={count !== undefined && count > 0 ? <CappedNumberFlow value={count} animated={false} className="ml-auto text-caption" /> : undefined} />;
        })}
      </SidebarMenu>
  </SidebarGroup>;
}

function WorkspaceChatLink({ workspace, unread }: { workspace: Workspace; unread?: number }) {
  const { t } = useT("layout");
  const { pathname } = useNavigation();
  const href = paths.workspace(workspace.slug).chat();
  const hasUnread = unread !== undefined && unread > 0;
  const description = hasUnread
    ? `${workspace.name} · ${t(($) => $.sidebar.chat_unread, { count: unread })}`
    : workspace.name;
  return <NavRow href={href} label={t(($) => $.nav.chat)} isActive={isNavActive(pathname, href)}
    description={description}
    trailing={hasUnread ? <CappedNumberFlow value={unread} animated={false} className="ml-auto text-caption" /> : undefined} />;
}

/** Only a real workspace route observes its unread messages and live selection. */
function useWorkspaceChatUnread(workspace: Workspace) {
  const { pathname } = useNavigation();
  const { data: chatSessions } = useQuery(chatSessionsOptions(workspace.id));
  const activeSessionId = useChatStore((state) => state.activeSessionId);
  const floatingChatOpen = useChatStore((state) => state.isOpen);
  const appForeground = useAppForeground();
  const href = paths.workspace(workspace.slug).chat();
  // Foreground reading excludes the current thread; background replies stay unread.
  const viewedSessionId = appForeground && (floatingChatOpen || isNavActive(pathname, href)) ? activeSessionId : null;
  const unread = React.useMemo(() => chatSessions ? countUnreadChatMessages(chatSessions, viewedSessionId) : undefined,
    [chatSessions, viewedSessionId]);
  return unread;
}

function SidebarCountBadge({
  value,
  collapsed,
  ariaLabel,
  className,
  ...props
}: {
  value: number;
  collapsed: boolean;
  ariaLabel?: string;
} & Omit<React.ComponentPropsWithoutRef<"span">, "children">) {
  return (
    <span
      {...props}
      data-sidebar-count-badge={collapsed ? "collapsed" : "expanded"}
      className={cn(
        collapsed
          ? "absolute top-0.5 right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 font-semibold text-brand-foreground text-micro leading-none ring-2 ring-sidebar group-data-active/menu-button:ring-sidebar-accent"
          : "ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-brand/10 px-1.5 font-semibold text-brand text-micro leading-none ring-1 ring-inset ring-brand/15 transition-colors dark:bg-brand/15 dark:ring-brand/25 group-data-active/menu-button:bg-surface group-data-active/menu-button:ring-brand/20 group-data-active/menu-button:shadow-2xs dark:group-data-active/menu-button:bg-surface dark:group-data-active/menu-button:ring-brand/35",
        className,
      )}
    >
      <CappedNumberFlow
        value={value}
        animated={false}
        aria-label={ariaLabel}
        className="text-micro leading-none"
      />
    </span>
  );
}

function UnifiedInboxNavigation({ workspace, workspaceActive }: { workspace: Workspace | null; workspaceActive: boolean }) {
  const { t } = useT("inbox");
  const navigation = useNavigation();
  const scope = useCollaborationScope();
  const client = useQueryClient();
  const destination = parseAccountPath(currentPath(navigation));
  const owner = JSON.stringify([scope.apiScope, scope.userId]);
  const rememberedWorkspace = useScopeHistoryStore((state) => state.inboxOwner === owner ? state.inboxWorkspaceId : null);
  const workspaceId = destination?.view === "inbox" && destination.workspaceId ? destination.workspaceId
    : destination?.view === "inbox" ? rememberedWorkspace ?? workspace?.id ?? null : workspace?.id ?? null;
  const entry = useQuery({ ...inboxEntryOptions(client, scope, workspaceId), enabled: scope.userId !== "" });
  const actionRequiredCount = !entry.isError && entry.data
    ? (entry.data.account?.action_required_count ?? 0)
    : 0;
  const unreadCount = !entry.isError && entry.data
    ? (entry.data.account?.unread_count ?? (entry.data.workspace.unread_count + entry.data.collaboration.unread_count))
    : 0;
  const badgeLabel = actionRequiredCount > 0
    ? t(($) => $.unified.action_required_count, { count: actionRequiredCount })
    : unreadCount > 0
      ? t(($) => $.unified.unread_count, { count: unreadCount })
      : undefined;
  const { state, isCompact } = useSidebar();
  const collapsed = state === "collapsed" && !isCompact;
  const selected = destination?.view === "inbox";
  return <SidebarGroup className={collapsed ? "items-center px-0" : undefined}>
    {workspaceActive && <WorkspaceNotificationRealtime scope={scope} />}
    <SidebarMenu>
      <SidebarMenuItem><SidebarMenuButton render={<AppLink href={inboxPath({ workspaceId })} />}
      isActive={selected} aria-current={selected ? "page" : undefined} aria-label={t(($) => $.page.title)}
      aria-description={badgeLabel}
      tooltip={collapsed ? (badgeLabel ? `${t(($) => $.page.title)} · ${badgeLabel}` : t(($) => $.page.title)) : undefined}
      className={cn("relative text-muted-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent", collapsed && "mx-auto")}>
      <Inbox aria-hidden />{!collapsed && <span className="min-w-0 flex-1 truncate">{t(($) => $.page.title)}</span>}
      {actionRequiredCount > 0 ? (
        <SidebarCountBadge
          data-inbox-badge="action-required"
          value={actionRequiredCount}
          collapsed={collapsed}
          ariaLabel={badgeLabel}
        />
      ) : unreadCount > 0 ? (
        <span
          data-inbox-badge="unread-dot"
          aria-hidden="true"
          className={
            collapsed
              ? "absolute right-1 top-1 size-1.5 rounded-full bg-muted-foreground/60"
              : "ml-auto size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
          }
        />
      ) : null}
    </SidebarMenuButton></SidebarMenuItem>
      <KnowledgeBaseMenuItem collapsed={collapsed} selected={destination?.view === "knowledge"} enabled={scope.userId !== ""} />
    </SidebarMenu>
  </SidebarGroup>;
}

function KnowledgeBaseMenuItem({ collapsed, selected, enabled }: { collapsed: boolean; selected: boolean; enabled: boolean }) {
  const { t } = useT("layout");
  const { data: counts } = useQuery({
    ...knowledgeCountsOptions(),
    enabled,
  });
  const draftCount = counts?.draft ?? 0;
  const label = t(($) => $.nav.knowledge);
  const draftLabel = draftCount > 0
    ? t(($) => $.sidebar.knowledge_drafts, { count: draftCount })
    : undefined;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        render={<AppLink href={knowledgePath()} />}
        isActive={selected}
        aria-current={selected ? "page" : undefined}
        aria-label={label}
        aria-description={draftLabel}
        tooltip={collapsed ? (draftLabel ? `${label} · ${draftLabel}` : label) : undefined}
        className={cn(
          "relative text-muted-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent",
          collapsed && "mx-auto",
        )}
      >
        <BookOpen aria-hidden />
        {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
        {draftCount > 0 && (
          <SidebarCountBadge
            data-knowledge-badge="pending-drafts"
            value={draftCount}
            collapsed={collapsed}
            ariaLabel={draftLabel}
          />
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function WorkspaceNotificationRealtime({ scope }: { scope: CollaborationScope }) {
  const client = useQueryClient();
  const refresh = useCallback(() => {
    if (isCollaborationScopeCurrent(scope)) {
      void client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) }, { cancelRefetch: false });
      void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] }, { cancelRefetch: false });
      void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] }, { cancelRefetch: false });
    }
  }, [client, scope]);
  useWSEvent("collaboration:workbench_changed", refresh);
  useWSReconnect(refresh);
  return null;
}

function CollaborationNavigation({ simple, onStartCollaboration, collaborationTrigger }: {
  simple: boolean;
  onStartCollaboration: () => void;
  collaborationTrigger: React.RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useT("layout");
  const { t: collaboration } = useT("collaboration");
  const navigation = useNavigation();
  const destination = parseAccountPath(currentPath(navigation));
  const disclosure = useNavigationGroupDisclosure("collaboration", destination !== null && !destination.administration);
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  if (simple || iconCollapsed) return null;
  return <SidebarGroup data-sidebar-scope="collaboration">
    <Collapsible {...disclosure}>
      <div className="flex min-w-0 items-center gap-1">
      <Tooltip>
        <SidebarGroupLabel aria-label={disclosure.open ? collaboration(($) => $.page.collapseNavigation) : collaboration(($) => $.page.expandNavigation)} aria-description={collaboration(($) => $.beta.description)} render={<TooltipTrigger render={<CollapsibleTrigger />} />} className="h-auto min-h-8 min-w-0 flex-1 shrink cursor-pointer gap-2 text-left hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11">
          <span className="flex min-w-0 flex-1 items-center gap-2"><span className="min-w-0 truncate">{collaboration(($) => $.page.title)}</span><span aria-hidden="true" className="shrink-0 rounded bg-sidebar-accent/50 px-1 py-0.5 text-micro font-normal">{collaboration(($) => $.beta.label)}</span></span>
          <ChevronRight aria-hidden className={cn("size-3 transition-transform duration-150 motion-reduce:transition-none", disclosure.open && "rotate-90")} />
        </SidebarGroupLabel>
        <TooltipContent side="right">{collaboration(($) => $.beta.description)}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger render={<SidebarMenuButton ref={collaborationTrigger}
          aria-label={t(($) => $.sidebar.start_collaboration)} aria-description={collaboration(($) => $.beta.description)}
          className="w-8 shrink-0 justify-center p-0 text-muted-foreground max-lg:w-11 [@media(any-pointer:coarse)]:min-w-11"
          onClick={onStartCollaboration} />}><Plus aria-hidden /></TooltipTrigger>
        <TooltipContent side="right">{t(($) => $.sidebar.start_collaboration)} · {t(($) => $.sidebar.cross_workspace)}</TooltipContent>
      </Tooltip>
      </div>
      {disclosure.open && <CollapsibleContent><SidebarGroupContent><SidebarMenu className="gap-0.5">
      {(["current", "participating"] as const).map((view) => {
        const Icon = view === "current" ? Inbox : UsersRound;
        const selected = destination !== null && !destination.administration && destination.view === view;
        return <SidebarMenuItem key={view}><SidebarMenuButton render={<AppLink href={accountPath({ view })} />} isActive={selected} aria-current={selected ? destination.issueId ? "location" : "page" : undefined}
          className="text-muted-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent">
          <Icon aria-hidden /><span>{view === "current" ? collaboration(($) => $.page.current) : collaboration(($) => $.page.participating)}</span>
        </SidebarMenuButton></SidebarMenuItem>;
      })}
      </SidebarMenu></SidebarGroupContent></CollapsibleContent>}
    </Collapsible>
  </SidebarGroup>;
}

interface WorkspacePickerProps {
  workspace: Workspace | null;
  workspaces: readonly Workspace[];
  invitations: Awaited<ReturnType<typeof api.listMyInvitations>>;
  creationDisabled: boolean;
  selectWorkspace(slug: string): void;
  otherUnread?: boolean;
  unreadCounts?: ReadonlyMap<string, number>;
}

/** The picker observes unread summaries only inside the current workspace route. */
function ActiveWorkspacePicker(props: WorkspacePickerProps & { workspace: Workspace }) {
  const wsId = props.workspace.id;
  // Cross-workspace unread summary backs the workspace-switcher dot and dropdown counts. One
  // shared cache entry across workspaces; gated on an active workspace since
  // the endpoint resolves through the workspace-member middleware.
  const { data: unreadSummary = EMPTY_INBOX_SUMMARY } = useQuery({
    ...inboxUnreadSummaryOptions(wsId),
    enabled: !!wsId,
  });
  const otherWorkspaceUnread = React.useMemo(
    () => hasOtherWorkspaceUnread(unreadSummary, wsId),
    [unreadSummary, wsId],
  );
  const unreadCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of unreadSummary) {
      if (item.count > 0) counts.set(item.workspace_id, item.count);
    }
    return counts;
  }, [unreadSummary]);
  return <WorkspacePicker {...props} otherUnread={otherWorkspaceUnread} unreadCounts={unreadCounts} />;
}

function WorkspacePicker({ workspace, workspaces, invitations, creationDisabled, selectWorkspace, otherUnread = false, unreadCounts }: WorkspacePickerProps) {
  const { t } = useT("layout");
  const { push } = useNavigation();
  const client = useQueryClient();
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const accept = useMutation({ mutationFn: (id: string) => api.acceptInvitation(id), onSuccess: async (member, id) => {
    const invitation = invitations.find((entry) => entry.id === id);
    const joinedWsId = member?.workspace_id || invitation?.workspace_id;
    // Clear any post-leave grace mark immediately so WorkspaceRouteLayout /
    // WorkspaceLayout adopts the rejoined workspace even if `member:added` WS
    // has not arrived yet.
    if (joinedWsId) unmarkWorkspaceLeavePending(joinedWsId);
    void client.invalidateQueries({ queryKey: workspaceKeys.myInvitations() });
    const loaded = await client.fetchQuery({ ...workspaceListOptions(), staleTime: 0 });
    const joined = loaded.find((entry) => entry.id === joinedWsId);
    if (joined) selectWorkspace(joined.slug);
  } });
  const decline = useMutation({ mutationFn: (id: string) => api.declineInvitation(id), onSuccess: () => { void client.invalidateQueries({ queryKey: workspaceKeys.myInvitations() }); } });
  return <SidebarGroup className={cn("pb-0", iconCollapsed && "items-center px-0")}>
    {!iconCollapsed && !workspace && <SidebarGroupLabel>{t(($) => $.sidebar.workspaces_label)}</SidebarGroupLabel>}
    <div className="flex min-w-0 items-center gap-1">
      <DropdownMenu key={iconCollapsed ? "icon" : "full"}><DropdownMenuTrigger render={<SidebarMenuButton aria-label={t(($) => $.sidebar.switch_workspace)} aria-description={workspace?.name} title={t(($) => $.sidebar.switch_workspace)} tooltip={iconCollapsed ? `${t(($) => $.sidebar.switch_workspace)}${workspace ? ` · ${workspace.name}` : ""}` : undefined} className={iconCollapsed ? "mx-auto justify-center" : workspace ? "min-w-0 flex-1 font-medium" : "text-muted-foreground"}>
        {workspace && <span aria-hidden="true" className="relative shrink-0"><WorkspaceAvatar name={workspace.name} avatarUrl={workspace.avatar_url} size="sm" />
          {(invitations.length > 0 || otherUnread) && <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-brand ring-1 ring-sidebar" />}
        </span>}
        {!iconCollapsed && workspace && <span className="min-w-0 flex-1 truncate">{workspace.name}</span>}
        {!workspace && <span className={iconCollapsed ? "sr-only" : "flex-1"}>{t(($) => $.sidebar.switch_workspace)}</span>}
        {(!iconCollapsed || !workspace) && <ChevronDown aria-hidden className="size-4" />}
      </SidebarMenuButton>} />
        <DropdownMenuContent align="start" side={iconCollapsed ? "right" : "bottom"} className="min-w-56 max-w-[calc(100vw-2rem)] max-lg:[&_[role=menuitem]]:min-h-11 [@media(any-pointer:coarse)]:[&_[role=menuitem]]:min-h-11">
          <DropdownMenuGroup><DropdownMenuLabel>{t(($) => $.sidebar.workspaces_label)}</DropdownMenuLabel>
            {workspaces.map((entry) => {
              const unreadCount = unreadCounts?.get(entry.id) ?? 0;
              return <DropdownMenuItem key={entry.id} onClick={() => selectWorkspace(entry.slug)}>
                <WorkspaceAvatar name={entry.name} avatarUrl={entry.avatar_url} size="sm" /><span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.id === workspace?.id ? <Check aria-hidden className="size-3.5" /> : unreadCount > 0 && <CappedNumberFlow value={unreadCount} animated={false} className="text-caption text-muted-foreground" />}
              </DropdownMenuItem>;
            })}
            {!creationDisabled && <DropdownMenuItem onClick={() => push(paths.newWorkspace())}><Plus aria-hidden />{t(($) => $.sidebar.create_workspace)}</DropdownMenuItem>}
          </DropdownMenuGroup>
          {invitations.length > 0 && <><DropdownMenuSeparator /><DropdownMenuGroup><DropdownMenuLabel>{t(($) => $.sidebar.pending_invitations_label)}</DropdownMenuLabel>
            {invitations.map((invitation) => <div key={invitation.id} className="flex min-w-0 items-center gap-2 px-2 py-1.5"><span className="min-w-0 flex-1 truncate text-body">{invitation.workspace_name ?? t(($) => $.sidebar.invitation_workspace_fallback)}</span>
              <button type="button" disabled={accept.isPending} className="min-h-8 max-lg:min-h-11 rounded px-2 text-caption hover:bg-accent [@media(any-pointer:coarse)]:min-h-11" onClick={() => accept.mutate(invitation.id)}>{t(($) => $.sidebar.invitation_join)}</button>
              <button type="button" disabled={decline.isPending} className="min-h-8 max-lg:min-h-11 rounded px-2 text-caption text-muted-foreground hover:bg-accent [@media(any-pointer:coarse)]:min-h-11" onClick={() => decline.mutate(invitation.id)}>{t(($) => $.sidebar.invitation_decline)}</button>
            </div>)}
          </DropdownMenuGroup></>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </SidebarGroup>;
}

function SidebarMore({ workspace, personalCounts, pinned, iterationEnabled = false, triageEnabled = false, triageCount,
  onStartCollaboration, moreTrigger, collaborationOpen }: SidebarOverflowProps & {
  workspace?: Workspace;
  personalCounts?: { inbox: number };
  pinned?: React.ReactNode;
  iterationEnabled?: boolean;
  triageEnabled?: boolean;
  triageCount?: number;
}) {
  const { t } = useT("layout");
  const { t: collaboration } = useT("collaboration");
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const destination = parseAccountPath(fullPath);
  const p = workspace ? paths.workspace(workspace.slug) : null;
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [fullPath, workspace?.id]);
  const omittedWork = workNav.filter((item) => (item.key === "iterations" && iterationEnabled) || (item.key === "triage" && triageEnabled));
  const groups = [
    { label: t(($) => $.sidebar.my_work_group), items: personalNav.filter((item) => item.key === "inbox") },
    { label: t(($) => $.sidebar.work_group), items: omittedWork },
    { label: t(($) => $.sidebar.ai_team_group), items: aiTeamNav.filter((item) => item.key !== "agents") },
    { label: t(($) => $.sidebar.resources_group), items: resourceNav },
  ];
  const workspaceOmittedActive = p !== null && [...groups.flatMap((group) => group.items), ...bottomNav.filter((item) => item.key === "usage")].some((item) => isNavActive(navigation.pathname, p[item.key]()));
  const accountOmittedActive = destination !== null && !destination.administration && destination.view !== "notifications" && destination.view !== "inbox";
  const active = workspaceOmittedActive || accountOmittedActive;
  const row = (item: NavItem) => {
    if (!p) return null;
    const href = p[item.key]();
    const selected = isNavActive(navigation.pathname, href);
    const Icon = routeIconForPath(href);
    const count = item.key === "inbox" ? personalCounts?.inbox : item.key === "triage" ? triageCount : undefined;
    return <DropdownMenuItem key={item.key} render={<AppLink href={href} />}
      aria-current={selected ? navigation.pathname === href ? "page" : "location" : undefined}
      className={cn("min-h-8 [@media(any-pointer:coarse)]:min-h-11", selected && "bg-accent font-medium text-accent-foreground")}
      onClick={() => useModalStore.getState().cancelWorkspaceIssueCreation()}>
      <Icon aria-hidden /><span className="min-w-0 flex-1 truncate">{t(($) => $.nav[item.labelKey])}</span>
      {count !== undefined && (count > 0 || item.key === "triage") && <CappedNumberFlow value={count} animated={false} className="text-caption" />}
    </DropdownMenuItem>;
  };
  return <SidebarMenu className="mt-2"><SidebarMenuItem><DropdownMenu open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger render={<SidebarMenuButton ref={moreTrigger} aria-label={t(($) => $.sidebar.more_navigation)}
      aria-current={active ? "location" : undefined} isActive={active} tooltip={t(($) => $.sidebar.more_navigation)} className="mx-auto">
      <MoreHorizontal aria-hidden />
    </SidebarMenuButton>} />
    <DropdownMenuContent data-sidebar-more="navigation" side="right" align="start" sideOffset={8}
      finalFocus={collaborationOpen ? false : undefined} className="min-w-56 max-w-[calc(100vw-2rem)]">
      <DropdownMenuGroup><DropdownMenuLabel>{t(($) => $.sidebar.cross_workspace)}</DropdownMenuLabel>
        <DropdownMenuItem aria-description={collaboration(($) => $.beta.description)} className="min-h-8 [@media(any-pointer:coarse)]:min-h-11" onClick={onStartCollaboration}>
          <UsersRound aria-hidden /><span className="min-w-0 flex-1">{t(($) => $.sidebar.start_collaboration)}</span><span aria-hidden className="rounded bg-muted px-1 text-micro text-muted-foreground">{collaboration(($) => $.beta.label)}</span>
        </DropdownMenuItem>
        {(["current", "participating"] as const).map((view) => {
          const selected = destination !== null && !destination.administration && destination.view === view;
          const Icon = view === "current" ? Inbox : UsersRound;
          return <DropdownMenuItem key={view} render={<AppLink href={accountPath({ view })} />} aria-current={selected ? destination.issueId ? "location" : "page" : undefined}
            className={cn("min-h-8 [@media(any-pointer:coarse)]:min-h-11", selected && "bg-accent font-medium text-accent-foreground")}>
            <Icon aria-hidden />{view === "current" ? collaboration(($) => $.page.current) : collaboration(($) => $.page.participating)}
          </DropdownMenuItem>;
        })}
      </DropdownMenuGroup>
      {workspace && <><DropdownMenuSeparator /><DropdownMenuGroup><DropdownMenuLabel>{workspace.name}</DropdownMenuLabel>
        {groups.filter((group) => group.items.length > 0).map((group) => <DropdownMenuSub key={group.label}>
          <DropdownMenuSubTrigger className="min-h-8 [@media(any-pointer:coarse)]:min-h-11">{group.label}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-48 max-w-[calc(100vw-2rem)]">{group.items.map(row)}</DropdownMenuSubContent>
        </DropdownMenuSub>)}
        {pinned && <DropdownMenuSub><DropdownMenuSubTrigger className="min-h-8 [@media(any-pointer:coarse)]:min-h-11">{t(($) => $.sidebar.pinned_label)}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-56 max-w-[calc(100vw-2rem)]">{pinned}</DropdownMenuSubContent>
        </DropdownMenuSub>}
        {bottomNav.filter((item) => item.key === "usage").map(row)}
      </DropdownMenuGroup></>}
    </DropdownMenuContent>
  </DropdownMenu></SidebarMenuItem></SidebarMenu>;
}

function WorkspaceLinks({ workspace, personalCounts, pinned, isActivePinnedRoute = false, iterationEnabled = false, triageEnabled = false, triageCount, chatUnread, overflow, collaborationNavigation }: {
  workspace: Workspace; personalCounts?: { inbox: number }; pinned?: React.ReactNode; isActivePinnedRoute?: boolean;
  iterationEnabled?: boolean; triageEnabled?: boolean; triageCount?: number; chatUnread?: number;
  overflow: SidebarOverflowProps;
  collaborationNavigation: React.ReactNode;
}) {
  const { t } = useT("layout");
  const { pathname } = useNavigation();
  const p = paths.workspace(workspace.slug);
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const renderRows = (items: NavItem[]) => <SidebarMenu className="gap-0.5">{items.map((item) => {
    const href = p[item.key]();
    const count = item.key === "inbox" ? personalCounts?.inbox : item.key === "triage" ? triageCount : undefined;
    return <NavRow key={item.key} href={href} label={item.key === "issues" ? t(($) => $.sidebar.workspace_issues) : t(($) => $.nav[item.labelKey])}
      scopeCaption={iconCollapsed ? workspace.name : undefined}
      isActive={!(!iconCollapsed && isActivePinnedRoute && (item.key === "issues" || item.key === "projects")) && isNavActive(pathname, href)}
      trailing={count !== undefined && (count > 0 || item.key === "triage") ? <CappedNumberFlow value={count} animated={false} className="ml-auto text-caption" /> : undefined} />;
  })}</SidebarMenu>;
  return <>
    {overflow.simple && collaborationNavigation}
    {overflow.simple && <SimpleNavigation workspace={workspace} overflow={overflow} iterationEnabled={iterationEnabled} triageEnabled={triageEnabled} chatUnread={chatUnread} />}
    {!overflow.simple && iconCollapsed && <SidebarGroup className="items-center px-0"><SidebarGroupContent>
      {renderRows(commonNav)}
      <SidebarMore {...overflow} workspace={workspace} personalCounts={personalCounts} pinned={pinned} iterationEnabled={iterationEnabled} triageEnabled={triageEnabled} triageCount={triageCount} />
    </SidebarGroupContent></SidebarGroup>}
    {overflow.simple && iconCollapsed && pinned && <SidebarGroup className="items-center px-0"><DropdownMenu><DropdownMenuTrigger render={<SidebarMenuButton aria-label={t(($) => $.sidebar.pinned_label)} tooltip={t(($) => $.sidebar.pinned_label)} className="mx-auto"><Layers aria-hidden /></SidebarMenuButton>} /><DropdownMenuContent side="right" align="start" className="min-w-56">{pinned}</DropdownMenuContent></DropdownMenu></SidebarGroup>}
    {!iconCollapsed && pinned}
    <NavigationGroup visible={!overflow.simple && !iconCollapsed} group="work" label={t(($) => $.sidebar.work_group)} active={workNav.some((item) => isNavActive(pathname, p[item.key]()))}>
      {renderRows(workNav.filter((item) => (item.key !== "iterations" || iterationEnabled) && (item.key !== "triage" || triageEnabled)))}
    </NavigationGroup>
    <NavigationGroup visible={!overflow.simple && !iconCollapsed} group="ai" label={t(($) => $.sidebar.ai_team_group)} active={aiTeamNav.some((item) => isNavActive(pathname, p[item.key]()))}>{renderRows(aiTeamNav)}</NavigationGroup>
    {!overflow.simple && collaborationNavigation}
    <NavigationGroup visible={!overflow.simple && !iconCollapsed} group="resources" label={t(($) => $.sidebar.resources_group)} active={resourceNav.some((item) => isNavActive(pathname, p[item.key]()))}>{renderRows(resourceNav)}</NavigationGroup>
  </>;
}

function readCachedQuery<T>(
  client: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
): T | undefined {
  return client.getQueryCache().find({ queryKey, exact: true })?.state.data as T | undefined;
}

function useCachedPinsSubscription(client: ReturnType<typeof useQueryClient>, wsId: string) {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const cache = client.getQueryCache();
    if (typeof cache.subscribe !== "function") return;
    return cache.subscribe((event) => {
      if (event.type !== "added" && event.type !== "updated" && event.type !== "removed") return;
      const [scope, queryWsId, kind] = event.query.queryKey;
      if (
        (scope === "pins" && queryWsId === wsId) ||
        ((scope === "issues" || scope === "projects" || scope === "issue-views") && queryWsId === wsId && kind === "detail")
      ) {
        setVersion((v) => v + 1);
      }
    });
  }, [client, wsId]);
}

function PinnedGroupSection({ count, children }: { count: number; children: React.ReactNode }) {
  const { t } = useT("layout");
  return (
    <Collapsible key="entity-pins" defaultOpen>
      <SidebarGroup className="group/pinned">
        <SidebarGroupLabel render={<CollapsibleTrigger />} data-pin-disclosure
          className="group/trigger cursor-pointer gap-2 text-left hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11">
          <span className="min-w-0 flex-1 truncate">{t(($) => $.sidebar.pinned_label)}</span>
          <span className="text-micro tabular-nums text-muted-foreground">{count}</span>
          <ChevronRight aria-hidden className="size-3 transition-transform duration-150 motion-reduce:transition-none group-data-[panel-open]/trigger:rotate-90" />
        </SidebarGroupLabel>
        <CollapsibleContent><SidebarGroupContent>{children}</SidebarGroupContent></CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

/** Cached capabilities and pins may reveal links, but account scope never requests them. */
function WorkspacePreview({ workspace, overflow, collaborationNavigation }: { workspace: Workspace; overflow: SidebarOverflowProps; collaborationNavigation: React.ReactNode }) {
  const client = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const setActiveView = useActiveIssueViewStore((s) => s.setActive);
  const p = paths.workspace(workspace.slug);
  const { data: iteration } = useQuery({ ...iterationCapabilitiesOptions(workspace.id), enabled: false });
  const { data: triage } = useQuery({ ...triageSettingsOptions(workspace.id), enabled: false });
  useCachedPinsSubscription(client, workspace.id);

  // Read cached pins and details directly without mounting workspace queries or mutations.
  const cachedPins = userId
    ? readCachedQuery<PinnedItem[]>(client, pinListOptions(workspace.id, userId).queryKey) ?? EMPTY_PINS
    : EMPTY_PINS;
  const resolvedPins: Array<{
    id: string;
    href: string;
    label: string;
    iconNode: React.ReactNode;
    onNavigate?: () => void;
  }> = cachedPins.flatMap((pin) => {
    if (pin.item_type === "issue") {
      const issue = readCachedQuery<Awaited<ReturnType<typeof api.getIssue>>>(
        client,
        issueDetailOptions(workspace.id, pin.item_id).queryKey,
      );
      if (!issue) return [];
      return [{
        id: pin.id,
        href: p.issueDetail(pin.item_id),
        label: issue.title,
        iconNode: (
          <StatusIcon
            status={issue.status}
            category={issueStatusCategory(issue) ?? undefined}
            className="shrink-0"
          />
        ),
      }];
    }
    if (pin.item_type === "project") {
      const project = readCachedQuery<Awaited<ReturnType<typeof api.getProject>>>(
        client,
        projectDetailOptions(workspace.id, pin.item_id).queryKey,
      );
      if (!project) return [];
      return [{
        id: pin.id,
        href: p.projectDetail(pin.item_id),
        label: project.title,
        iconNode: <ProjectIcon project={project} size="sm" />,
      }];
    }
    if (pin.item_type === "view") {
      const view = readCachedQuery<Awaited<ReturnType<typeof api.getIssueView>>>(
        client,
        issueViewDetailOptions(workspace.id, pin.item_id).queryKey,
      );
      if (!view) return [];
      const scopeType: "workspace" | "my" | "project" =
        view.scope_type === "my"
          ? "my"
          : view.scope_type === "project" && view.scope_id
            ? "project"
            : "workspace";
      const viewPath =
        scopeType === "my"
          ? p.myIssues()
          : scopeType === "project"
            ? p.projectDetail(view.scope_id!)
            : p.issues();
      const containerKey = issueViewContainerKey(workspace.id, {
        scope_type: scopeType,
        scope_id: scopeType === "project" ? view.scope_id : null,
      });
      return [{
        id: pin.id,
        href: `${viewPath}?view=${view.id}`,
        label: view.name,
        iconNode: <Layers aria-hidden className="shrink-0" />,
        onNavigate: () => setActiveView(containerKey, view.id),
      }];
    }
    return [];
  });

  const pinned = resolvedPins.length > 0 ? (iconCollapsed ? resolvedPins.map((item) => (
    <PinMenuItem
      key={item.id}
      href={item.href}
      label={item.label}
      iconNode={item.iconNode}
      isActive={false}
      onNavigate={item.onNavigate}
    />
  )) : (
    <PinnedGroupSection count={resolvedPins.length}>
      <SidebarMenu className="gap-0.5">
        {resolvedPins.map((item) => (
          <SidebarMenuItem key={item.id} data-pin-id={item.id} className="min-w-0">
            <SidebarMenuButton
              title={item.label}
              render={<AppLink href={item.href} newTabTitle={item.label} draggable={false} />}
              onClick={item.onNavigate}
              className="min-w-0 flex-1 text-muted-foreground hover:not-data-active:bg-sidebar-accent/70 data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground"
            >
              {item.iconNode}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </PinnedGroupSection>
  )) : null;

  return <WorkspaceLinks workspace={workspace} pinned={pinned} overflow={overflow} collaborationNavigation={collaborationNavigation}
    iterationEnabled={iteration?.supported === true && iteration.manual === true && iteration.enabled === true}
    triageEnabled={triage?.enabled === true} />;
}

/** Workspace hooks and implicit-header mutations mount only under the active route. */
function WorkspaceNavigation({ workspace, overflow, collaborationNavigation }: { workspace: Workspace; overflow: SidebarOverflowProps; collaborationNavigation: React.ReactNode }) {
  const { pathname } = useNavigation();
  const userId = useAuthStore((state) => state.user?.id);
  const p = useWorkspacePaths();
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const wsId = workspace.id;
  const chatUnread = useWorkspaceChatUnread(workspace);
  const { data: iterationCapability } = useQuery({ ...iterationCapabilitiesOptions(wsId ?? ""), enabled: !!wsId });
  const { data: triageSettings } = useQuery({ ...triageSettingsOptions(wsId ?? ""), enabled: !!wsId });
  const { data: triageCounts } = useQuery({ ...triageCountsOptions(wsId ?? ""), enabled: !!wsId && triageSettings?.enabled === true });
  const { data: pinnedItems = EMPTY_PINS } = useQuery({
    ...pinListOptions(wsId ?? "", userId ?? ""),
    enabled: !!wsId && !!userId,
  });
  const deletePin = useDeletePin();
  const reorderPins = useReorderPins();
  const getPinHref = useCallback(
    (pin: PinnedItem) =>
      pin.item_type === "issue"
        ? p.issueDetail(pin.item_id)
        : pin.item_type === "project"
          ? p.projectDetail(pin.item_id)
          // Views know their target only after their detail loads — the row
          // resolves its own href; this placeholder never renders as a link.
          : "",
    [p],
  );

  // Pin labels/targets are resolved by each row; Query remains the order owner.
  const isActivePinnedRoute = pinnedItems.some((pin) => pathname === getPinHref(pin));
  const pinned = pinnedItems.length > 0 ? (iconCollapsed ? pinnedItems.map((pin) => <PinRow key={pin.id} pin={pin} href={getPinHref(pin)} pathname={pathname}
    onUnpin={() => deletePin.mutate({ itemType: pin.item_type, itemId: pin.item_id })} wsId={wsId} inMenu />) : (
    <PinnedGroupSection count={pinnedItems.length}>
      <SidebarPinList key={`${wsId}:${userId}`} pins={pinnedItems} onReorder={(items) => reorderPins.mutate(items)}>
        {(pin, moveActions) => <PinRow key={pin.id} pin={pin} href={getPinHref(pin)} pathname={pathname}
          onUnpin={() => deletePin.mutate({ itemType: pin.item_type, itemId: pin.item_id })} wsId={wsId} moveActions={moveActions} />}
      </SidebarPinList>
    </PinnedGroupSection>
  )) : null;
  return <>
    {!overflow.simple && <SidebarWorkspaceLinks workspace={workspace} workspaceActive chatUnread={chatUnread} />}
    <WorkspaceLinks workspace={workspace} chatUnread={chatUnread} pinned={pinned} isActivePinnedRoute={isActivePinnedRoute} overflow={overflow} collaborationNavigation={collaborationNavigation}
      iterationEnabled={iterationCapability?.supported === true && iterationCapability.manual === true && iterationCapability.enabled === true}
      triageEnabled={triageSettings?.enabled === true} triageCount={triageCounts?.ready} />
  </>;
}

function SimpleNavigation({ workspace, overflow, iterationEnabled, triageEnabled, chatUnread }: {
  workspace?: Workspace;
  overflow: SidebarOverflowProps;
  iterationEnabled?: boolean;
  triageEnabled?: boolean;
  chatUnread?: number;
}) {
  const { t } = useT("layout");
  const navigation = useNavigation();
  const { state, isCompact } = useSidebar();
  const iconCollapsed = state === "collapsed" && !isCompact;
  const fullPath = currentPath(navigation);
  const current = currentSidebarEntry(fullPath, workspace?.slug ?? null);
  const moreActive = sidebarMoreIsActive(fullPath, workspace?.slug ?? null, overflow.pinnedEntryIds);
  const moreUnread = !overflow.pinnedEntryIds.includes("chat") && chatUnread !== undefined && chatUnread > 0 ? chatUnread : undefined;
  const description = moreUnread ? t(($) => $.navigation.chat_unread, { count: moreUnread }) : moreActive ? t(($) => $.navigation.current_page) : undefined;
  const capabilities = { hasWorkspace: !!workspace, iterationEnabled, triageEnabled };
  return <SidebarGroup className={iconCollapsed ? "items-center px-0" : undefined}>
    {!iconCollapsed && <SidebarGroupLabel>{t(($) => $.navigation.favorites)}</SidebarGroupLabel>}
    <SidebarGroupContent><SidebarMenu className="gap-0.5">
      {overflow.pinnedEntryIds.filter((id) => sidebarEntryAvailability(id, capabilities) === "available").map((id) => {
        if (id === "collaboration") return <SidebarMenuItem key={id}><SidebarMenuButton aria-label={t(($) => $.nav.collaboration)}
          aria-description={t(($) => $.sidebar.cross_workspace)} tooltip={iconCollapsed ? t(($) => $.nav.collaboration) : undefined}
          isActive={current === id} aria-current={current === id ? "location" : undefined}
          className={cn("text-muted-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent", iconCollapsed && "mx-auto")}
          onClick={(event) => overflow.onOpenPanel("collaboration", event.currentTarget)}><UsersRound aria-hidden />{!iconCollapsed && <span>{t(($) => $.nav.collaboration)}</span>}</SidebarMenuButton></SidebarMenuItem>;
        if (!workspace) return null;
        if (id === "chat") return <WorkspaceChatLink key={id} workspace={workspace} unread={chatUnread} />;
        return <NavRow key={id} href={paths.workspace(workspace.slug)[id]()} label={t(($) => $.nav[SIDEBAR_NAVIGATION_ENTRIES[id].labelKey])}
          scopeCaption={iconCollapsed ? workspace.name : undefined} isActive={current === id} />;
      })}
      <SidebarMenuItem><SidebarMenuButton ref={overflow.moreTrigger} aria-label={t(($) => $.navigation.more)} aria-description={description}
        tooltip={iconCollapsed ? `${t(($) => $.navigation.more)}${description ? ` · ${description}` : ""}` : undefined}
        aria-current={moreActive ? "location" : undefined} isActive={moreActive} className={iconCollapsed ? "relative mx-auto" : undefined}
        onClick={(event) => overflow.onOpenPanel("all", event.currentTarget)}><MoreHorizontal aria-hidden />{!iconCollapsed && <span className="min-w-0 flex-1 truncate">{t(($) => $.navigation.more)}</span>}
        {moreUnread && <span className={iconCollapsed ? "absolute right-0 top-0 rounded bg-sidebar px-0.5" : "ml-auto"}><CappedNumberFlow value={moreUnread} animated={false} className="text-caption" /></span>}
      </SidebarMenuButton></SidebarMenuItem>

    </SidebarMenu></SidebarGroupContent>
  </SidebarGroup>;
}

type NavigationSurfacesProps = {
  workspace: Workspace | null;
  panel: "all" | "collaboration" | null;
  setPanel: (panel: "all" | "collaboration" | null) => void;
  editorOpen: boolean;
  setEditorOpen: (open: boolean) => void;
  preferences: ReturnType<typeof useSidebarNavigationPreferences>;
  compact: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  finalFocus: false | (() => HTMLElement | null);
  editorFinalFocus: () => HTMLElement | null;
  onStartCollaboration: () => void;
  showSimpleModeHint: boolean;
  onDismissSimpleModeHint: () => void;
  onSwitchToFullMode: () => void;
};

function NavigationSurfaces(props: NavigationSurfacesProps) {
  // The popup is outside Sidebar so closing its compact Sheet does not unmount it.
  // Only an existing workspace gets cache observers; this never issues a request.
  return props.workspace ? <WorkspaceNavigationSurfaces {...props} workspace={props.workspace} /> : <NavigationSurfacesContent {...props} capabilities={{ hasWorkspace: false }} />;
}
function WorkspaceNavigationSurfaces(props: NavigationSurfacesProps & { workspace: Workspace }) {
  const { data: iteration } = useQuery({ ...iterationCapabilitiesOptions(props.workspace.id), enabled: false });
  const { data: triage } = useQuery({ ...triageSettingsOptions(props.workspace.id), enabled: false });
  return <NavigationSurfacesContent {...props} capabilities={{ hasWorkspace: true,
    iterationEnabled: iteration ? iteration.supported === true && iteration.manual === true && iteration.enabled === true : undefined,
    triageEnabled: triage ? triage.enabled === true : undefined }} />;
}
function NavigationSurfacesContent({ workspace, panel, setPanel, editorOpen, setEditorOpen, preferences, compact, anchor, finalFocus, editorFinalFocus,
  onStartCollaboration, showSimpleModeHint, onDismissSimpleModeHint, onSwitchToFullMode, capabilities }: NavigationSurfacesProps & { capabilities: SidebarCapabilitySnapshot }) {
  const { t } = useT("layout");
  const { t: collaboration } = useT("collaboration");
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const destination = parseAccountPath(fullPath);
  const current = currentSidebarEntry(fullPath, workspace?.slug ?? null);
  const entries: SidebarNavigationPanelEntry[] = Object.values(SIDEBAR_NAVIGATION_ENTRIES).flatMap((entry) => {
    if (entry.id === "collaboration" || panel === "collaboration" || sidebarEntryAvailability(entry.id, capabilities) !== "available") return [];
    const href = sidebarEntryHref(entry.id, workspace?.slug ?? null);
    if (!href) return [];
    const Icon = routeIconForPath(href);
    const pinned = preferences.pinnedEntryIds.includes(entry.id);
    return [{ id: entry.id, label: t(($) => $.nav[entry.labelKey]), group: t(($) => $.navigation.groups[entry.group]), href,
      active: entry.id === current, keywords: entry.keywords, icon: <Icon aria-hidden className="size-4 shrink-0" />,
      pin: {
        pinned, disabled: !preferences.ready || entry.id === "myIssues",
        disabledReason: entry.id === "myIssues" ? t(($) => $.navigation.required) : undefined,
        onToggle: () => preferences.setPinnedEntryIds(pinned
          ? preferences.pinnedEntryIds.filter((id) => id !== entry.id)
          : [...preferences.pinnedEntryIds, entry.id]),
      } }];
  });
  entries.push(...(["current", "participating"] as const).map((view) => ({ id: view,
    label: view === "current" ? collaboration(($) => $.page.current) : collaboration(($) => $.page.participating),
    group: t(($) => $.sidebar.cross_workspace), href: accountPath({ view }), active: destination !== null && !destination.administration && destination.view === view,
    keywords: ["collaboration", view], icon: <UsersRound aria-hidden className="size-4 shrink-0" /> })),
    { id: "startCollaboration", label: t(($) => $.sidebar.start_collaboration), group: t(($) => $.sidebar.cross_workspace), onSelect: onStartCollaboration, keywords: ["collaboration", "create"], icon: <Plus aria-hidden className="size-4 shrink-0" /> });
  const hintTitleId = "simple-navigation-hint-title";
  const navigationHint = panel === "all" && showSimpleModeHint ? <aside aria-labelledby={hintTitleId}
    className="shrink-0 rounded-md border border-border bg-sidebar-accent/50 p-3">
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <p id={hintTitleId} className="text-label font-medium text-sidebar-accent-foreground">{t(($) => $.navigation.simple_mode_hint_title)}</p>
        <p className="mt-1 text-caption text-sidebar-accent-foreground">{t(($) => $.navigation.simple_mode_hint_description)}</p>
      </div>
      <Button type="button" variant="ghost" size="icon" aria-label={t(($) => $.navigation.dismiss_simple_mode_hint)}
        onClick={onDismissSimpleModeHint} className="size-7 shrink-0">
        <X aria-hidden className="size-4" />
      </Button>
    </div>
    <Button type="button" size="sm" onClick={onSwitchToFullMode} className="mt-2">
      {t(($) => $.navigation.switch_to_full_mode)}
    </Button>
  </aside> : undefined;
  return <>
    <SidebarNavigationPanel open={panel !== null} onOpenChange={(open) => { if (!open) setPanel(null); }} entries={entries} compact={compact} anchor={anchor}
      title={panel === "collaboration" ? t(($) => $.nav.collaboration) : undefined} notice={navigationHint} finalFocus={finalFocus} />
    <SidebarNavigationEditor open={editorOpen} onOpenChange={setEditorOpen} pinnedEntryIds={preferences.pinnedEntryIds}
      onPinnedEntryIdsChange={preferences.setPinnedEntryIds} onReset={preferences.resetPinnedEntryIds} disabled={!preferences.ready} finalFocus={editorFinalFocus}
      entries={Object.values(SIDEBAR_NAVIGATION_ENTRIES).map((entry) => ({ id: entry.id, label: t(($) => $.nav[entry.labelKey]), availability: sidebarEntryAvailability(entry.id, capabilities) }))} />
  </>;
}
