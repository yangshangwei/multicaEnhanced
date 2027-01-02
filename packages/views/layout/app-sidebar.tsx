"use client";

import { iterationCapabilitiesOptions } from "@multica/core/iterations";
import { triageSettingsOptions, triageCountsOptions } from "@multica/core/triage";
import { issueStatusCategory } from "@multica/core/issues";
import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@multica/ui/lib/utils";
import { useScrollFade } from "@multica/ui/hooks/use-scroll-fade";
import { Button } from "@multica/ui/components/ui/button";
import { AppLink, useNavigation, currentPath } from "../navigation";
import { SidebarAccountMenu } from "./sidebar-account-menu";
import { SidebarGlobalRail } from "./sidebar-global-rail";
import { SidebarNavigationMenu } from "./sidebar-navigation-menu";
import { WorkspaceDispatchPulse } from "./live-dispatch-pulse";
import { SearchTrigger } from "../search/search-trigger";
import { useCurrentPageGuide } from "../help/use-current-page-guide";
import type { PageGuideContext } from "../help/page-guide-catalog";
import type { SettingsGuideTab } from "../settings/components/settings-nav";
import type { PersonalSettingsExtraTab, PersonalSettingsSection } from "./personal-settings-panel";
import { NavigationGroup } from "./sidebar-navigation-group";
import { SidebarPinList, SortablePinItem, type PinMoveActions } from "./sidebar-pins";
import {
  Layers,
  ChevronRight,
  Plus,
  SquarePen,
  MessageSquare,
  UsersRound,
  Inbox,
  RefreshCw,
  MoreHorizontal,
  X,
} from "lucide-react";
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
  useSidebar,
} from "@multica/ui/components/ui/sidebar";
import { DropdownMenuItem } from "@multica/ui/components/ui/dropdown-menu";
import { useAuthStore } from "@multica/core/auth";
import { issueViewDetailOptions } from "@multica/core/issue-views/queries";
import {
  issueViewContainerKey,
  useActiveIssueViewStore,
} from "@multica/core/issue-views/active-view-store";
import { useCurrentWorkspace, useWorkspacePaths, paths, accountPath, parseAccountPath } from "@multica/core/paths";
import { workspaceListOptions, myInvitationListOptions } from "@multica/core/workspace/queries";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { chatSessionsOptions } from "@multica/core/chat/queries";
import { countUnreadChatMessages } from "@multica/core/chat/unread";
import { isChatWorkbench } from "../chat/lib/workbench";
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
import { useCollaborationScope } from "@multica/core/collaboration";
import { useSidebarPreferences, type SidebarEntryId } from "@multica/core/navigation";
import {
  personalNav,
  workNav,
  aiTeamNav,
  resourceNav,
  SIDEBAR_NAVIGATION_ENTRIES,
  sidebarEntryAvailability,
  sidebarEntryHref,
  currentSidebarEntry,
  sidebarMoreIsActive,
  resolveSidebarContext,
  isRailOnlySidebarContext,
  type SidebarCapabilitySnapshot,
  type NavItem,
} from "./sidebar-navigation-model";
import { useSidebarNavigationPreferences } from "./use-sidebar-navigation-preferences";
import { SidebarNavigationPanel, type SidebarNavigationPanelEntry } from "./sidebar-navigation-panel";
import { SidebarNavigationEditor } from "./sidebar-navigation-editor";

const PageGuideSheet = lazy(() =>
  import("../help/page-guide-sheet").then((m) => ({ default: m.PageGuideSheet })),
);
const PersonalSettingsPanel = lazy(() =>
  import("./personal-settings-panel").then((m) => ({ default: m.PersonalSettingsPanel })),
);
const CollaborationCreationEntry = lazy(() =>
  import("../collaboration/creation-form").then((m) => ({ default: m.CollaborationCreationEntry })),
);

// Top-level nav items stay active when the user is on a child route
// (e.g. "Projects" stays lit on /:slug/projects/:id). Pinned items keep
// strict equality elsewhere — a pinned project shouldn't highlight on
// sub-pages of itself.
function isNavActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + "/");
}

// Stable empty arrays for query defaults.
const EMPTY_PINS: PinnedItem[] = [];
const EMPTY_WORKSPACES: Awaited<ReturnType<typeof api.listWorkspaces>> = [];
const EMPTY_INVITATIONS: Awaited<ReturnType<typeof api.listMyInvitations>> = [];

interface SidebarOverflowProps {
  simple: boolean;
  pinnedEntryIds: readonly SidebarEntryId[];
  onOpenPanel: (opener: HTMLElement) => void;
  moreTrigger: React.RefObject<HTMLButtonElement | null>;
}

function DraftDot() {
  const hasDraft = useIssueDraftStore((s) => s.hasDraft());
  if (!hasDraft) return null;
  return <span className="absolute top-0 right-0 size-1.5 rounded-full bg-brand" />;
}

/**
 * One top-level nav row. Every nav group renders through this, which is what
 * keeps their active and hover treatment identical across sections.
 * The icon is derived from the destination path rather than passed in, so the
 * sidebar and the desktop tab bar always agree — see route-icon-components.tsx.
 */
function NavRow({
  href,
  label,
  isActive,
  trailing,
  description,
  className,
}: {
  href: string;
  label: string;
  isActive: boolean;
  trailing?: React.ReactNode;
  description?: string;
  className?: string;
}) {
  const { pathname } = useNavigation();
  const Icon = routeIconForPath(href);
  return (
    <SidebarMenuItem className="min-w-0">
      <SidebarMenuButton
        isActive={isActive}
        aria-current={isActive ? (pathname === href ? "page" : "location") : undefined}
        aria-label={description ? label : undefined}
        aria-description={description}
        title={description ? `${label} · ${description}` : label}
        render={<AppLink href={href} />}
        className={cn(
          "text-muted-foreground hover:not-data-active:bg-sidebar-accent/70 data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent",
          className,
        )}
      >
        <Icon aria-hidden />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {trailing && <span className="shrink-0">{trailing}</span>}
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
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:not-data-active:bg-sidebar-accent/70 hover:not-data-active:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-11 [@media(any-pointer:coarse)]:size-11"
      >
        <Icon aria-hidden className="size-4" />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function PinMenuItem({
  href,
  label,
  iconNode,
  isActive,
  onNavigate,
  linkRef,
}: {
  href: string;
  label: string;
  iconNode: React.ReactNode;
  isActive: boolean;
  onNavigate?: () => void;
  linkRef?: React.Ref<HTMLAnchorElement>;
}) {
  return (
    <DropdownMenuItem
      render={<AppLink ref={linkRef} href={href} newTabTitle={label} />}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "min-h-8 focus:bg-surface-hover focus:text-foreground [@media(any-pointer:coarse)]:min-h-11",
        isActive && "bg-surface-selected font-medium text-surface-selected-foreground focus:bg-surface-selected focus:text-surface-selected-foreground",
      )}
      onClick={onNavigate}
    >
      {iconNode}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </DropdownMenuItem>
  );
}

/**
 * Smart wrapper that resolves a pin's display data (label + status/icon)
 * from the issue / project / view detail query cache.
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
  const unavailable =
    query.error instanceof ApiError &&
    !query.error.isStaleAuthResponse &&
    [401, 403, 404].includes(query.error.status);
  const queryKey = isView
    ? issueViewDetailOptions(wsId, pin.item_id).queryKey
    : isIssue
      ? issueDetailOptions(wsId, pin.item_id).queryKey
      : projectDetailOptions(wsId, pin.item_id).queryKey;
  const deniedEntry = unavailable ? client.getQueryCache().find({ queryKey, exact: true }) : undefined;
  useEffect(() => {
    if (!deniedEntry || query.data == null) return;
    const entry = client.getQueryCache().find({ queryKey: deniedEntry.queryKey, exact: true });
    if (entry !== deniedEntry || entry.state.error !== query.error || entry.state.data !== query.data) return;
    entry.setData(undefined, { manual: true, updatedAt: 0 });
    entry.setState({ error: query.error, status: "error" });
  }, [client, deniedEntry, query.data, query.error]);

  const triggeredRef = useRef(false);
  useEffect(() => {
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
    const retry = () => {
      if (!query.isFetching) void query.refetch({ cancelRefetch: false });
    };
    if (inMenu) {
      return (
        <DropdownMenuItem
          ref={trackRetry}
          closeOnClick={false}
          aria-disabled={query.isFetching || undefined}
          aria-label={t(($) => $.sidebar.pin_retry)}
          aria-description={t(($) =>
            unavailable ? $.sidebar.pin_access_unavailable : $.sidebar.pin_retry_hint,
          )}
          className="max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11"
          onClick={retry}
        >
          <RefreshCw
            aria-hidden
            className={query.isFetching ? "animate-spin motion-reduce:animate-none" : undefined}
          />
          {t(($) => (query.isFetching ? $.sidebar.pin_retrying : $.sidebar.pin_unavailable))}
        </DropdownMenuItem>
      );
    }
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          ref={trackRetry}
          aria-label={t(($) => $.sidebar.pin_retry)}
          aria-disabled={query.isFetching || undefined}
          aria-description={t(($) =>
            unavailable ? $.sidebar.pin_access_unavailable : $.sidebar.pin_retry_hint,
          )}
          onClick={retry}
          className="text-muted-foreground aria-disabled:pointer-events-auto"
        >
          <RefreshCw
            aria-hidden
            className={query.isFetching ? "animate-spin motion-reduce:animate-none" : undefined}
          />
          <span className="min-w-0 flex-1 truncate">
            {t(($) => (query.isFetching ? $.sidebar.pin_retrying : $.sidebar.pin_unavailable))}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }
  if (query.data == null) return <PinSkeleton />;
  if (isView) {
    const view = viewQuery.data;
    if (!view) return null;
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
    if (inMenu) {
      return (
        <PinMenuItem
          linkRef={focusRecoveredLink}
          href={`${viewPath}?view=${view.id}`}
          label={view.name}
          iconNode={<Layers aria-hidden />}
          isActive={pathname === viewPath && activeViewByContainer[containerKey] === view.id}
          onNavigate={() => setActiveView(containerKey, view.id)}
        />
      );
    }
    return (
      <SortablePinItem
        linkRef={focusRecoveredLink}
        {...moveActions!}
        pin={pin}
        href={`${viewPath}?view=${view.id}`}
        pathname={pathname}
        onUnpin={onUnpin}
        label={view.name}
        iconNode={<Layers aria-hidden className="shrink-0" />}
        isActiveOverride={pathname === viewPath && activeViewByContainer[containerKey] === view.id}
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
    if (inMenu) {
      return (
        <PinMenuItem
          linkRef={focusRecoveredLink}
          href={href}
          label={label}
          iconNode={iconNode}
          isActive={pathname === href}
        />
      );
    }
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
  if (inMenu) {
    return (
      <PinMenuItem
        linkRef={focusRecoveredLink}
        href={href}
        label={project.title}
        iconNode={iconNode}
        isActive={pathname === href}
      />
    );
  }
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
  personalExtraTabs?: readonly PersonalSettingsExtraTab[];
  pageGuideSettingsTabs?: readonly SettingsGuideTab[];
  headerClassName?: string;
  headerStyle?: React.CSSProperties;
  /** A navigation preview only; never installs a workspace route/provider. */
  navigationWorkspace?: Workspace | null;
  onWorkspaceSelect?: (slug: string) => void;
  workspaceListUnavailable?: boolean;
  onRetryWorkspaces?: () => void;
}

export function AppSidebar({
  topSlot,
  searchSlot,
  versionSlot,
  personalAppearanceSlot,
  personalExtraTabs,
  headerClassName,
  headerStyle,
  navigationWorkspace,
  onWorkspaceSelect,
  workspaceListUnavailable = false,
  onRetryWorkspaces,
  pageGuideSettingsTabs,
}: AppSidebarProps = {}) {
  const { t } = useT("layout");
  const preferences = useSidebarNavigationPreferences();
  const { ready: preferencesReady, mode, simpleModeHintSeen, markSimpleModeHintSeen } = preferences;
  const simple = mode === "simple";
  const [panelOpen, setPanelOpen] = useState(false);
  const [showSimpleModeHint, setShowSimpleModeHint] = useState(false);
  const simpleModeHintEvaluated = useRef(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [personalSection, setPersonalSection] = useState<PersonalSettingsSection | null>(null);
  const personalSettingsRequest = useModalStore((state) => state.personalSettingsRequest);
  const feedbackOpen = useModalStore((state) => state.modal === "feedback");
  const chatOpen = useChatStore((state) => state.isOpen);
  const pageGuide = useCurrentPageGuide(pageGuideSettingsTabs);
  const [guideRequest, setGuideRequest] = useState<PageGuideContext | null>(null);
  const navigationOpener = useRef<HTMLElement | null>(null);
  const creationOpener = useRef<HTMLElement | null>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const navigationMenuTrigger = useRef<HTMLButtonElement>(null);
  const collaborationTrigger = useRef<HTMLButtonElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);

  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const contextMode = resolveSidebarContext(fullPath);
  const railOnlyContext = isRailOnlySidebarContext(contextMode) ||
    (navigation.pathname.endsWith("/chat") && isChatWorkbench(navigation.searchParams));

  const routeWorkspace = useCurrentWorkspace();
  const workspace = navigationWorkspace === undefined ? routeWorkspace : navigationWorkspace;
  const activeWorkspace =
    workspace !== null &&
    routeWorkspace?.id === workspace.id &&
    isNavActive(navigation.pathname, `/${workspace.slug}`);
  const { data: workspaces = EMPTY_WORKSPACES } = useQuery(workspaceListOptions());
  const { data: invitations = EMPTY_INVITATIONS } = useQuery(myInvitationListOptions());
  const creationDisabled = useConfigStore((state) => state.workspaceCreationDisabled);
  const selectWorkspace = (slug: string) => {
    useModalStore.getState().cancelWorkspaceIssueCreation();
    if (onWorkspaceSelect) onWorkspaceSelect(slug);
    else navigation.push(paths.workspace(slug).issues());
  };

  const { setOpenMobile, state, isCompact, setRailOnly } = useSidebar();
  // Keep global surfaces with their own navigation (Knowledge, Inbox, Help) in rail-only width
  // without mutating the user's expanded/collapsed preference for Workspace/Collaboration.
  useLayoutEffect(() => {
    setRailOnly(railOnlyContext);
    return () => setRailOnly(false);
  }, [railOnlyContext, setRailOnly]);

  const showSubSidebar = isCompact || (!railOnlyContext && state === "expanded");
  const scope = useCollaborationScope();
  const [collaborationOpen, setCollaborationOpen] = useState(false);
  const [hasOpenedCollaboration, setHasOpenedCollaboration] = useState(false);
  if (collaborationOpen && !hasOpenedCollaboration) setHasOpenedCollaboration(true);
  const [hasOpenedPersonalSettings, setHasOpenedPersonalSettings] = useState(false);
  if (personalSection !== null && !hasOpenedPersonalSettings) setHasOpenedPersonalSettings(true);
  const creationKey = `${scope.apiScope}:${scope.userId}:${workspace?.id ?? "account"}`;
  const restoreCollaborationFocus = useRef(false);

  const visibleFocusTarget = useCallback((preferred?: HTMLElement | null) => {
    const candidates = [
      preferred,
      navigationMenuTrigger.current,
      moreTrigger.current,
      collaborationTrigger.current,
      accountTrigger.current,
      ...document.querySelectorAll<HTMLElement>('[data-slot="sidebar-trigger"]'),
    ];
    return (
      candidates.find(
        (element) =>
          element?.isConnected &&
          element !== document.body &&
          (element.checkVisibility
            ? element.checkVisibility({ checkVisibilityCSS: true })
            : !element.closest("[hidden]") &&
              getComputedStyle(element).display !== "none" &&
              getComputedStyle(element).visibility !== "hidden"),
      ) ?? null
    );
  }, []);

  const collaborationReturnFocus = React.useMemo(
    () => ({
      get current() {
        return visibleFocusTarget(creationOpener.current);
      },
    }),
    [visibleFocusTarget],
  );
  const personalReturnFocus = useCallback(
    () => visibleFocusTarget(accountTrigger.current),
    [visibleFocusTarget],
  );

  const openPageIntroduction = () => {
    if (!pageGuide) return;
    setOpenMobile(false);
    setPanelOpen(false);
    setEditorOpen(false);
    setGuideRequest(pageGuide);
  };
  const openPersonalSettings = (section: PersonalSettingsSection) => {
    setOpenMobile(false);
    setPanelOpen(false);
    setEditorOpen(false);
    setPersonalSection(section);
  };
  const openFeedback = () => {
    setOpenMobile(false);
    setPanelOpen(false);
    setEditorOpen(false);
    useModalStore.getState().open("feedback", { returnFocus: personalReturnFocus });
  };
  const openPanel = (opener: HTMLElement) => {
    navigationOpener.current = opener;
    setOpenMobile(false);
    setPanelOpen(true);
  };
  const openEditor = (opener: HTMLElement) => {
    navigationOpener.current = opener;
    setOpenMobile(false);
    setPanelOpen(false);
    setEditorOpen(true);
  };
  const onStartCollaboration = () => {
    creationOpener.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPanelOpen(false);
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

  const overflow: SidebarOverflowProps = {
    moreTrigger,
    simple,
    pinnedEntryIds: preferences.pinnedEntryIds,
    onOpenPanel: openPanel,
  };

  useEffect(() => {
    setPanelOpen(false);
    setEditorOpen(false);
  }, [preferences.mode, preferences.owner, fullPath]);

  useEffect(() => {
    if (!personalSettingsRequest) return;
    useModalStore.getState().clearPersonalSettingsRequest();
    setOpenMobile(false);
    setPanelOpen(false);
    setEditorOpen(false);
    setPersonalSection(personalSettingsRequest.section);
  }, [personalSettingsRequest, setOpenMobile]);

  useEffect(() => {
    if (!panelOpen) {
      simpleModeHintEvaluated.current = false;
      setShowSimpleModeHint(false);
      return;
    }
    if (!preferencesReady || simpleModeHintEvaluated.current) return;
    simpleModeHintEvaluated.current = true;
    const shouldShowHint = mode === "simple" && !simpleModeHintSeen;
    setShowSimpleModeHint(shouldShowHint);
    if (shouldShowHint) markSimpleModeHintSeen();
  }, [panelOpen, preferencesReady, mode, simpleModeHintSeen, markSimpleModeHintSeen]);

  const pendingCreation = useModalStore((state) => state.workspaceIssueCreation);
  const viewerId = useAuthStore((state) => state.user?.id);
  const authStatus = useAuthStore((state) => state.status);

  useEffect(() => {
    if (!pendingCreation) return;
    const client = getApi();
    const viewer = useAuthStore.getState();
    useModalStore.getState().reconcileWorkspaceIssueCreation(pendingCreation, {
      api: client,
      sessionScope: client.getSessionScope(),
      userId: viewer.status === "authenticated" ? (viewer.user?.id ?? null) : null,
      path: fullPath,
    });
  }, [pendingCreation, fullPath, viewerId, authStatus]);

  useEffect(() => {
    restoreCollaborationFocus.current = false;
    setOpenMobile(false);
  }, [fullPath, creationKey, setOpenMobile]);

  useEffect(() => {
    if (!useSidebarPreferences.persist.hasHydrated()) {
      void useSidebarPreferences.persist.rehydrate();
    }
  }, []);

  const scroll = useRef<HTMLDivElement>(null);
  const fade = useScrollFade(scroll, 24);

  const accountMenu = (
    <SidebarAccountMenu
      iconOnly
      ownerKey={preferences.owner}
      triggerRef={accountTrigger}
      versionSlot={versionSlot}
      pageGuide={pageGuide}
      onPageIntroduction={openPageIntroduction}
      onOpenSettings={openPersonalSettings}
      onFeedback={openFeedback}
      returnFocus={personalReturnFocus}
    />
  );

  // In compact mobile drawers opened from rail-only routes (Inbox / Knowledge),
  // show the preview workspace directory beside the rail so users can jump straight into work.
  const subSidebarKind: "collaboration" | "workspace" =
    contextMode === "collaboration" ? "collaboration" : "workspace";

  const workspaceSettingsHref = workspace ? paths.workspace(workspace.slug).settings() : null;
  const workspaceUsageHref = workspace ? paths.workspace(workspace.slug).usage() : null;

  const subSidebar = showSubSidebar ? (
    <div
      data-sidebar="context-panel"
      data-sidebar-context={subSidebarKind}
      className="flex min-h-0 min-w-0 flex-1 flex-col pl-1"
    >
      {subSidebarKind === "collaboration" ? (
        <CollaborationContextPanel
          onStartCollaboration={onStartCollaboration}
          collaborationTrigger={collaborationTrigger}
          headerClassName={headerClassName}
          headerStyle={headerStyle}
        />
      ) : (
        <>
          <SidebarHeader
            data-sidebar-scope="workspace"
            className={cn("px-0 pt-2 pb-0", headerClassName)}
            style={headerStyle}
          >
            <div className="flex min-w-0 items-center gap-1 px-2 py-1">
              <span className="min-w-0 flex-1 truncate text-body font-semibold text-sidebar-foreground">
                {workspace ? workspace.name : t(($) => $.sidebar.workspaces_label)}
              </span>
              <SidebarNavigationMenu
                preferences={preferences}
                triggerRef={navigationMenuTrigger}
                onEditNavigation={openEditor}
              />
              {workspaceSettingsHref && (
                <SidebarSettingsIconLink
                  href={workspaceSettingsHref}
                  label={t(($) => $.sidebar.workspace_settings)}
                  isActive={isNavActive(navigation.pathname, workspaceSettingsHref)}
                  pathname={navigation.pathname}
                />
              )}
            </div>
            <SidebarGroup className="py-1">
              <div role="group" aria-label={t(($) => $.sidebar.start_work)} className="min-w-0 w-full">
                <SidebarMenu className="gap-0.5">
                  {searchSlot ? (
                    <SidebarMenuItem>{searchSlot}</SidebarMenuItem>
                  ) : !activeWorkspace && workspace ? (
                    <SidebarMenuItem>
                      <SearchTrigger />
                    </SidebarMenuItem>
                  ) : null}
                  <SidebarCreateIssue workspace={workspace} workspaceActive={activeWorkspace} />
                </SidebarMenu>
              </div>
            </SidebarGroup>
          </SidebarHeader>

          <SidebarContent ref={scroll} style={fade}>
            <div data-sidebar-scope="workspace" className="min-w-0">
              {activeWorkspace && workspace ? (
                <WorkspaceNavigation workspace={workspace} overflow={overflow} />
              ) : (
                <>
                  {!simple && <SidebarWorkspaceLinks workspace={workspace} workspaceActive={false} />}
                  {workspace && <WorkspacePreview workspace={workspace} overflow={overflow} />}
                </>
              )}
              {!workspace && (
                <>
                  <SidebarGroup>
                    <SidebarGroupContent>
                      {workspaceListUnavailable ? (
                        <SidebarMenu>
                          <SidebarMenuItem>
                            <SidebarMenuButton onClick={onRetryWorkspaces}>
                              <RefreshCw aria-hidden />
                              <span>{t(($) => $.sidebar.retry_workspaces)}</span>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        </SidebarMenu>
                      ) : (
                        <p className="px-2 py-2 text-caption text-muted-foreground">
                          {t(($) => $.sidebar.no_workspace_selected)}
                        </p>
                      )}
                    </SidebarGroupContent>
                  </SidebarGroup>
                  {simple && <SimpleNavigation overflow={overflow} />}
                </>
              )}
            </div>
          </SidebarContent>

          {workspace && (
            <SidebarFooter className="gap-1 px-2 pt-1 pb-2">
              <WorkspaceDispatchPulse workspace={workspace} activeWorkspace={activeWorkspace} />
              {!simple && workspaceUsageHref && (
                <SidebarMenu className="gap-0.5">
                  <NavRow
                    href={workspaceUsageHref}
                    label={t(($) => $.nav.usage)}
                    isActive={isNavActive(navigation.pathname, workspaceUsageHref)}
                  />
                </SidebarMenu>
              )}
            </SidebarFooter>
          )}
        </>
      )}
    </div>
  ) : null;

  return (
    <>
      <Sidebar
        variant="inset"
        collapsible="icon"
        compactFinalFocus={
          personalSection !== null || editorOpen || feedbackOpen || guideRequest !== null || chatOpen
            ? false
            : undefined
        }
        compactInitialFocus={() => {
          const requested = restoreCollaborationFocus.current;
          restoreCollaborationFocus.current = false;
          return requested ? visibleFocusTarget(collaborationTrigger.current) : true;
        }}
      >
        {topSlot}
        <nav
          aria-label={t(($) => $.global_navigation.label)}
          className="flex min-h-0 flex-1 flex-row"
          onClickCapture={(event) => {
            if (event.target instanceof Element && event.target.closest("a[href]")) {
              useModalStore.getState().cancelWorkspaceIssueCreation();
            }
          }}
        >
          <SidebarGlobalRail
            contextMode={contextMode}
            workspace={workspace}
            activeWorkspace={activeWorkspace}
            workspaces={workspaces}
            invitations={invitations}
            creationDisabled={creationDisabled}
            selectWorkspace={selectWorkspace}
            workspaceListUnavailable={workspaceListUnavailable}
            onRetryWorkspaces={onRetryWorkspaces}
            showDivider={showSubSidebar}
            accountMenu={accountMenu}
          />
          {subSidebar}
        </nav>
        <SidebarRail />
      </Sidebar>

      <NavigationSurfaces
        workspace={workspace}
        panelOpen={panelOpen}
        setPanelOpen={setPanelOpen}
        editorOpen={editorOpen}
        setEditorOpen={setEditorOpen}
        preferences={preferences}
        compact={isCompact}
        anchor={navigationOpener}
        finalFocus={collaborationOpen ? false : () => visibleFocusTarget(navigationOpener.current)}
        showSimpleModeHint={showSimpleModeHint}
        onDismissSimpleModeHint={() => setShowSimpleModeHint(false)}
        onSwitchToFullMode={() => {
          preferences.setMode("full");
          setShowSimpleModeHint(false);
          setPanelOpen(false);
        }}
        editorFinalFocus={() =>
          visibleFocusTarget(navigationOpener.current ?? navigationMenuTrigger.current)
        }
      />

      {guideRequest && (
        <Suspense fallback={null}>
          <PageGuideSheet
            context={pageGuide ?? guideRequest}
            open
            onClose={() => setGuideRequest(null)}
            finalFocus={personalReturnFocus}
          />
        </Suspense>
      )}
      {/* The host retains ownership of unresolved saves even after its Sheet closes. */}
      {hasOpenedPersonalSettings && (
        <Suspense fallback={null}>
          <PersonalSettingsPanel
            section={personalSection}
            onClose={() => setPersonalSection(null)}
            appearanceSlot={personalAppearanceSlot}
            extraTabs={personalExtraTabs}
            workspaceScope={
              contextMode === "workspace" && workspace
                ? { id: workspace.id, slug: workspace.slug, name: workspace.name }
                : null
            }
            finalFocus={personalReturnFocus}
          />
        </Suspense>
      )}
      {/* Sidebar replaces its children when it switches to a compact Sheet. */}
      {hasOpenedCollaboration && (
        <Suspense fallback={null}>
          <CollaborationCreationEntry
            key={creationKey}
            scope={scope}
            sourceWorkspaceId={workspace?.id}
            open={collaborationOpen}
            onOpenChange={setCollaborationOpen}
            onDismiss={onCollaborationDismiss}
            hideTrigger
            returnFocus={collaborationReturnFocus}
          />
        </Suspense>
      )}
    </>
  );
}

function CollaborationContextPanel({
  onStartCollaboration,
  collaborationTrigger,
  headerClassName,
  headerStyle,
}: {
  onStartCollaboration: () => void;
  collaborationTrigger: React.RefObject<HTMLButtonElement | null>;
  headerClassName?: string;
  headerStyle?: React.CSSProperties;
}) {
  const { t } = useT("layout");
  const { t: collaboration } = useT("collaboration");
  const navigation = useNavigation();
  const destination = parseAccountPath(currentPath(navigation));

  return (
    <>
      <SidebarHeader
        data-sidebar-scope="collaboration"
        className={cn("px-0 pt-2 pb-0", headerClassName)}
        style={headerStyle}
      >
        <div className="flex min-w-0 items-center gap-2 px-2 py-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-body font-semibold text-sidebar-foreground" />
              }
            >
              <span className="min-w-0 truncate">{collaboration(($) => $.page.title)}</span>
              <span
                aria-hidden="true"
                className="shrink-0 rounded bg-sidebar-accent/70 px-1.5 py-0.5 text-micro font-medium text-muted-foreground"
              >
                {collaboration(($) => $.beta.label)}
              </span>
            </TooltipTrigger>
            <TooltipContent side="right">{collaboration(($) => $.beta.description)}</TooltipContent>
          </Tooltip>
        </div>
        <SidebarGroup className="py-1">
          <SidebarMenu className="gap-0.5">
            <SidebarMenuItem className="min-w-0">
              <SidebarMenuButton
                ref={collaborationTrigger}
                onClick={onStartCollaboration}
                aria-label={t(($) => $.sidebar.start_collaboration)}
                aria-description={collaboration(($) => $.beta.description)}
                title={`${t(($) => $.sidebar.start_collaboration)} · ${t(($) => $.sidebar.cross_workspace)}`}
                className="bg-sidebar-accent/70 font-medium hover:bg-sidebar-accent [@media(any-pointer:coarse)]:min-h-11"
              >
                <Plus aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {t(($) => $.sidebar.start_collaboration)}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarHeader>

      <SidebarContent data-sidebar-scope="collaboration">
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu className="gap-0.5">
              {(["current", "participating"] as const).map((view) => {
                const Icon = view === "current" ? Inbox : UsersRound;
                const selected =
                  destination !== null && !destination.administration && destination.view === view;
                return (
                  <SidebarMenuItem key={view}>
                    <SidebarMenuButton
                      render={<AppLink href={accountPath({ view })} />}
                      isActive={selected}
                      aria-current={selected ? (destination.issueId ? "location" : "page") : undefined}
                      className="text-muted-foreground hover:not-data-active:bg-sidebar-accent/70 data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent"
                    >
                      <Icon aria-hidden />
                      <span className="min-w-0 flex-1 truncate">
                        {view === "current"
                          ? collaboration(($) => $.page.current)
                          : collaboration(($) => $.page.participating)}
                      </span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </>
  );
}

function SidebarCreateIssue({
  workspace,
  workspaceActive,
}: {
  workspace: Workspace | null;
  workspaceActive: boolean;
}) {
  const { t } = useT("layout");
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const shortcut = useShortcut("createIssue");
  const workspaceCaption = workspace?.name ?? t(($) => $.sidebar.open_workspace_to_create);
  const createTooltip = `${t(($) => $.sidebar.new_issue)} · ${workspaceCaption}${
    workspaceActive && shortcut ? ` · ${formatShortcut(shortcut, getShortcutPlatform())}` : ""
  }`;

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
      api: client,
      sessionScope: client.getSessionScope(),
      userId: viewer.user.id,
      workspaceId: workspace.id,
      workspaceSlug: workspace.slug,
      originPath: fullPath,
      targetPath,
    });
    navigation.push(targetPath);
  };

  return (
    <SidebarMenuItem className="min-w-0">
      <SidebarMenuButton
        disabled={!workspace}
        onClick={createIssue}
        aria-label={t(($) => $.sidebar.new_issue)}
        aria-description={workspace ? workspace.name : t(($) => $.sidebar.open_workspace_to_create)}
        title={createTooltip}
        className="bg-sidebar-accent/70 font-medium hover:bg-sidebar-accent [@media(any-pointer:coarse)]:min-h-11"
      >
        <SquarePen aria-hidden />
        <span className="min-w-0 flex-1 truncate">{t(($) => $.sidebar.new_issue)}</span>
        {workspaceActive && (
          <span className="absolute right-1 top-1 size-1.5">
            <DraftDot />
          </span>
        )}
        {workspaceActive && shortcut && (
          <ShortcutKeycaps
            shortcut={shortcut}
            decorative
            className="pointer-events-none ms-auto shrink-0"
          />
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function SidebarWorkspaceLinks({
  workspace,
  workspaceActive,
  chatUnread,
}: {
  workspace: Workspace | null;
  workspaceActive: boolean;
  chatUnread?: number;
}) {
  const { t } = useT("layout");
  const navigation = useNavigation();
  return (
    <SidebarGroup className="py-1">
      <SidebarMenu className="gap-0.5">
        {workspace ? (
          workspaceActive ? (
            <WorkspaceChatLink workspace={workspace} unread={chatUnread} />
          ) : (
            <WorkspaceChatLink workspace={workspace} />
          )
        ) : (
          <SidebarMenuItem className="min-w-0">
            <SidebarMenuButton
              disabled
              aria-label={t(($) => $.nav.chat)}
              aria-description={t(($) => $.sidebar.open_workspace_to_chat)}
              title={t(($) => $.sidebar.open_workspace_to_chat)}
              className="text-muted-foreground"
            >
              <MessageSquare aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t(($) => $.nav.chat)}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
        {workspace &&
          personalNav.map((item) => {
            const href = paths.workspace(workspace.slug)[item.key]();
            return (
              <NavRow
                key={item.key}
                href={href}
                label={t(($) => $.nav[item.labelKey])}
                isActive={isNavActive(navigation.pathname, href)}
              />
            );
          })}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function WorkspaceChatLink({ workspace, unread }: { workspace: Workspace; unread?: number }) {
  const { t } = useT("layout");
  const { pathname } = useNavigation();
  const href = paths.workspace(workspace.slug).chat();
  const hasUnread = unread !== undefined && unread > 0;
  const description = hasUnread
    ? `${workspace.name} · ${t(($) => $.sidebar.chat_unread, { count: unread })}`
    : workspace.name;
  return (
    <NavRow
      href={href}
      label={t(($) => $.nav.chat)}
      isActive={isNavActive(pathname, href)}
      description={description}
      trailing={
        hasUnread ? (
          <CappedNumberFlow value={unread} animated={false} className="ml-auto text-caption" />
        ) : undefined
      }
    />
  );
}

/** Only a real workspace route observes its unread messages and live selection. */
function useWorkspaceChatUnread(workspace: Workspace) {
  const { pathname, searchParams } = useNavigation();
  const { data: chatSessions } = useQuery(chatSessionsOptions(workspace.id));
  const activeSessionId = useChatStore((state) => state.activeSessionId);
  const floatingChatOpen = useChatStore((state) => state.isOpen);
  const appForeground = useAppForeground();
  const href = paths.workspace(workspace.slug).chat();
  const viewedSessionId =
    appForeground && (isNavActive(pathname, href) ? !isChatWorkbench(searchParams) : floatingChatOpen)
      ? activeSessionId : null;
  return React.useMemo(
    () => (chatSessions ? countUnreadChatMessages(chatSessions, viewedSessionId) : undefined),
    [chatSessions, viewedSessionId],
  );
}

function WorkspaceLinks({
  workspace,
  pinned,
  isActivePinnedRoute = false,
  iterationEnabled = false,
  triageEnabled = false,
  triageCount,
  chatUnread,
  overflow,
}: {
  workspace: Workspace;
  pinned?: React.ReactNode;
  isActivePinnedRoute?: boolean;
  iterationEnabled?: boolean;
  triageEnabled?: boolean;
  triageCount?: number;
  chatUnread?: number;
  overflow: SidebarOverflowProps;
}) {
  const { t } = useT("layout");
  const { pathname } = useNavigation();
  const p = paths.workspace(workspace.slug);
  const renderRows = (items: NavItem[]) => (
    <SidebarMenu className="gap-0.5">
      {items.map((item) => {
        const href = p[item.key]();
        const count = item.key === "triage" ? triageCount : undefined;
        return (
          <NavRow
            key={item.key}
            href={href}
            label={
              item.key === "issues"
                ? t(($) => $.sidebar.workspace_issues)
                : t(($) => $.nav[item.labelKey])
            }
            isActive={
              !(isActivePinnedRoute && (item.key === "issues" || item.key === "projects")) &&
              isNavActive(pathname, href)
            }
            trailing={
              count !== undefined && (count > 0 || item.key === "triage") ? (
                <CappedNumberFlow value={count} animated={false} className="ml-auto text-caption" />
              ) : undefined
            }
          />
        );
      })}
    </SidebarMenu>
  );

  return (
    <>
      {overflow.simple && (
        <SimpleNavigation
          workspace={workspace}
          overflow={overflow}
          iterationEnabled={iterationEnabled}
          triageEnabled={triageEnabled}
          chatUnread={chatUnread}
        />
      )}
      {pinned}
      <NavigationGroup
        visible={!overflow.simple}
        group="work"
        label={t(($) => $.sidebar.work_group)}
        active={workNav.some((item) => isNavActive(pathname, p[item.key]()))}
      >
        {renderRows(
          workNav.filter(
            (item) =>
              (item.key !== "iterations" || iterationEnabled) &&
              (item.key !== "triage" || triageEnabled),
          ),
        )}
      </NavigationGroup>
      <NavigationGroup
        visible={!overflow.simple}
        group="ai"
        label={t(($) => $.sidebar.ai_team_group)}
        active={aiTeamNav.some((item) => isNavActive(pathname, p[item.key]()))}
      >
        {renderRows(aiTeamNav)}
      </NavigationGroup>
      <NavigationGroup
        visible={!overflow.simple}
        group="resources"
        label={t(($) => $.sidebar.resources_group)}
        active={resourceNav.some((item) => isNavActive(pathname, p[item.key]()))}
      >
        {renderRows(resourceNav)}
      </NavigationGroup>
    </>
  );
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
        ((scope === "issues" || scope === "projects" || scope === "issue-views") &&
          queryWsId === wsId &&
          kind === "detail")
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
        <SidebarGroupLabel
          render={<CollapsibleTrigger />}
          data-pin-disclosure
          className="group/trigger cursor-pointer gap-2 text-left hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11"
        >
          <span className="min-w-0 flex-1 truncate">{t(($) => $.sidebar.pinned_label)}</span>
          <span className="text-micro tabular-nums text-muted-foreground">{count}</span>
          <ChevronRight
            aria-hidden
            className="size-3 transition-transform duration-150 motion-reduce:transition-none group-data-[panel-open]/trigger:rotate-90"
          />
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarGroupContent>{children}</SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

/** Cached capabilities and pins may reveal links, but account scope never requests them. */
function WorkspacePreview({
  workspace,
  overflow,
}: {
  workspace: Workspace;
  overflow: SidebarOverflowProps;
}) {
  const client = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const setActiveView = useActiveIssueViewStore((s) => s.setActive);
  const p = paths.workspace(workspace.slug);
  const { data: iteration } = useQuery({ ...iterationCapabilitiesOptions(workspace.id), enabled: false });
  const { data: triage } = useQuery({ ...triageSettingsOptions(workspace.id), enabled: false });
  useCachedPinsSubscription(client, workspace.id);

  const cachedPins = userId
    ? (readCachedQuery<PinnedItem[]>(client, pinListOptions(workspace.id, userId).queryKey) ?? EMPTY_PINS)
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
      return [
        {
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
        },
      ];
    }
    if (pin.item_type === "project") {
      const project = readCachedQuery<Awaited<ReturnType<typeof api.getProject>>>(
        client,
        projectDetailOptions(workspace.id, pin.item_id).queryKey,
      );
      if (!project) return [];
      return [
        {
          id: pin.id,
          href: p.projectDetail(pin.item_id),
          label: project.title,
          iconNode: <ProjectIcon project={project} size="sm" />,
        },
      ];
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
      return [
        {
          id: pin.id,
          href: `${viewPath}?view=${view.id}`,
          label: view.name,
          iconNode: <Layers aria-hidden className="shrink-0" />,
          onNavigate: () => setActiveView(containerKey, view.id),
        },
      ];
    }
    return [];
  });

  const pinned =
    resolvedPins.length > 0 ? (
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
    ) : null;

  return (
    <WorkspaceLinks
      workspace={workspace}
      pinned={pinned}
      overflow={overflow}
      iterationEnabled={
        iteration?.supported === true && iteration.manual === true && iteration.enabled === true
      }
      triageEnabled={triage?.enabled === true}
    />
  );
}

/** Workspace hooks and implicit-header mutations mount only under the active route. */
function WorkspaceNavigation({
  workspace,
  overflow,
}: {
  workspace: Workspace;
  overflow: SidebarOverflowProps;
}) {
  const { pathname } = useNavigation();
  const userId = useAuthStore((state) => state.user?.id);
  const p = useWorkspacePaths();
  const wsId = workspace.id;
  const chatUnread = useWorkspaceChatUnread(workspace);
  const { data: iterationCapability } = useQuery({
    ...iterationCapabilitiesOptions(wsId ?? ""),
    enabled: !!wsId,
  });
  const { data: triageSettings } = useQuery({
    ...triageSettingsOptions(wsId ?? ""),
    enabled: !!wsId,
  });
  const { data: triageCounts } = useQuery({
    ...triageCountsOptions(wsId ?? ""),
    enabled: !!wsId && triageSettings?.enabled === true,
  });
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
          : "",
    [p],
  );

  const isActivePinnedRoute = pinnedItems.some((pin) => pathname === getPinHref(pin));
  const pinned =
    pinnedItems.length > 0 ? (
      <PinnedGroupSection count={pinnedItems.length}>
        <SidebarPinList
          key={`${wsId}:${userId}`}
          pins={pinnedItems}
          onReorder={(items) => reorderPins.mutate(items)}
        >
          {(pin, moveActions) => (
            <PinRow
              key={pin.id}
              pin={pin}
              href={getPinHref(pin)}
              pathname={pathname}
              onUnpin={() => deletePin.mutate({ itemType: pin.item_type, itemId: pin.item_id })}
              wsId={wsId}
              moveActions={moveActions}
            />
          )}
        </SidebarPinList>
      </PinnedGroupSection>
    ) : null;

  return (
    <>
      {!overflow.simple && (
        <SidebarWorkspaceLinks workspace={workspace} workspaceActive chatUnread={chatUnread} />
      )}
      <WorkspaceLinks
        workspace={workspace}
        chatUnread={chatUnread}
        pinned={pinned}
        isActivePinnedRoute={isActivePinnedRoute}
        overflow={overflow}
        iterationEnabled={
          iterationCapability?.supported === true &&
          iterationCapability.manual === true &&
          iterationCapability.enabled === true
        }
        triageEnabled={triageSettings?.enabled === true}
        triageCount={triageCounts?.ready}
      />
    </>
  );
}

function SimpleNavigation({
  workspace,
  overflow,
  iterationEnabled,
  triageEnabled,
  chatUnread,
}: {
  workspace?: Workspace;
  overflow: SidebarOverflowProps;
  iterationEnabled?: boolean;
  triageEnabled?: boolean;
  chatUnread?: number;
}) {
  const { t } = useT("layout");
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const current = currentSidebarEntry(fullPath, workspace?.slug ?? null);
  const moreActive = sidebarMoreIsActive(fullPath, workspace?.slug ?? null, overflow.pinnedEntryIds);
  const moreUnread =
    !overflow.pinnedEntryIds.includes("chat") && chatUnread !== undefined && chatUnread > 0
      ? chatUnread
      : undefined;
  const description = moreUnread
    ? t(($) => $.navigation.chat_unread, { count: moreUnread })
    : moreActive
      ? t(($) => $.navigation.current_page)
      : undefined;
  const capabilities = { hasWorkspace: !!workspace, iterationEnabled, triageEnabled };
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{t(($) => $.navigation.favorites)}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu className="gap-0.5">
          {overflow.pinnedEntryIds
            .filter((id) => sidebarEntryAvailability(id, capabilities) === "available")
            .map((id) => {
              if (!workspace) return null;
              if (id === "chat") return <WorkspaceChatLink key={id} workspace={workspace} unread={chatUnread} />;
              return (
                <NavRow
                  key={id}
                  href={paths.workspace(workspace.slug)[id]()}
                  label={t(($) => $.nav[SIDEBAR_NAVIGATION_ENTRIES[id].labelKey])}
                  isActive={current === id}
                />
              );
            })}
          <SidebarMenuItem>
            <SidebarMenuButton
              ref={overflow.moreTrigger}
              aria-label={t(($) => $.navigation.more)}
              aria-description={description}
              aria-current={moreActive ? "location" : undefined}
              isActive={moreActive}
              onClick={(event) => overflow.onOpenPanel(event.currentTarget)}
            >
              <MoreHorizontal aria-hidden />
              <span className="min-w-0 flex-1 truncate">{t(($) => $.navigation.more)}</span>
              {moreUnread && (
                <span className="ml-auto">
                  <CappedNumberFlow value={moreUnread} animated={false} className="text-caption" />
                </span>
              )}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

type NavigationSurfacesProps = {
  workspace: Workspace | null;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  editorOpen: boolean;
  setEditorOpen: (open: boolean) => void;
  preferences: ReturnType<typeof useSidebarNavigationPreferences>;
  compact: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  finalFocus: false | (() => HTMLElement | null);
  editorFinalFocus: () => HTMLElement | null;
  showSimpleModeHint: boolean;
  onDismissSimpleModeHint: () => void;
  onSwitchToFullMode: () => void;
};

function NavigationSurfaces(props: NavigationSurfacesProps) {
  return props.workspace ? (
    <WorkspaceNavigationSurfaces {...props} workspace={props.workspace} />
  ) : (
    <NavigationSurfacesContent {...props} capabilities={{ hasWorkspace: false }} />
  );
}

function WorkspaceNavigationSurfaces(props: NavigationSurfacesProps & { workspace: Workspace }) {
  const { data: iteration } = useQuery({
    ...iterationCapabilitiesOptions(props.workspace.id),
    enabled: false,
  });
  const { data: triage } = useQuery({
    ...triageSettingsOptions(props.workspace.id),
    enabled: false,
  });
  return (
    <NavigationSurfacesContent
      {...props}
      capabilities={{
        hasWorkspace: true,
        iterationEnabled: iteration
          ? iteration.supported === true && iteration.manual === true && iteration.enabled === true
          : undefined,
        triageEnabled: triage ? triage.enabled === true : undefined,
      }}
    />
  );
}

function NavigationSurfacesContent({
  workspace,
  panelOpen,
  setPanelOpen,
  editorOpen,
  setEditorOpen,
  preferences,
  compact,
  anchor,
  finalFocus,
  editorFinalFocus,
  showSimpleModeHint,
  onDismissSimpleModeHint,
  onSwitchToFullMode,
  capabilities,
}: NavigationSurfacesProps & { capabilities: SidebarCapabilitySnapshot }) {
  const { t } = useT("layout");
  const navigation = useNavigation();
  const fullPath = currentPath(navigation);
  const current = currentSidebarEntry(fullPath, workspace?.slug ?? null);
  const entries: SidebarNavigationPanelEntry[] = Object.values(SIDEBAR_NAVIGATION_ENTRIES).flatMap(
    (entry) => {
      if (sidebarEntryAvailability(entry.id, capabilities) !== "available") return [];
      const href = sidebarEntryHref(entry.id, workspace?.slug ?? null);
      if (!href) return [];
      const Icon = routeIconForPath(href);
      const pinned = preferences.pinnedEntryIds.includes(entry.id);
      return [
        {
          id: entry.id,
          label: t(($) => $.nav[entry.labelKey]),
          group: t(($) => $.navigation.groups[entry.group]),
          href,
          active: entry.id === current,
          keywords: entry.keywords,
          icon: <Icon aria-hidden className="size-4 shrink-0" />,
          pin: {
            pinned,
            disabled: !preferences.ready || entry.id === "myIssues",
            disabledReason: entry.id === "myIssues" ? t(($) => $.navigation.required) : undefined,
            onToggle: () =>
              preferences.setPinnedEntryIds(
                pinned
                  ? preferences.pinnedEntryIds.filter((id) => id !== entry.id)
                  : [...preferences.pinnedEntryIds, entry.id],
              ),
          },
        },
      ];
    },
  );

  const hintTitleId = "simple-navigation-hint-title";
  const navigationHint =
    panelOpen && showSimpleModeHint ? (
      <aside
        aria-labelledby={hintTitleId}
        className="shrink-0 rounded-md border border-border bg-sidebar-accent/50 p-3"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p id={hintTitleId} className="text-label font-medium text-sidebar-accent-foreground">
              {t(($) => $.navigation.simple_mode_hint_title)}
            </p>
            <p className="mt-1 text-caption text-sidebar-accent-foreground">
              {t(($) => $.navigation.simple_mode_hint_description)}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t(($) => $.navigation.dismiss_simple_mode_hint)}
            onClick={onDismissSimpleModeHint}
            className="size-7 shrink-0"
          >
            <X aria-hidden className="size-4" />
          </Button>
        </div>
        <Button type="button" size="sm" onClick={onSwitchToFullMode} className="mt-2">
          {t(($) => $.navigation.switch_to_full_mode)}
        </Button>
      </aside>
    ) : undefined;

  return (
    <>
      <SidebarNavigationPanel
        open={panelOpen}
        onOpenChange={setPanelOpen}
        entries={entries}
        compact={compact}
        anchor={anchor}
        notice={navigationHint}
        finalFocus={finalFocus}
      />
      <SidebarNavigationEditor
        open={editorOpen}
        onOpenChange={setEditorOpen}
        pinnedEntryIds={preferences.pinnedEntryIds}
        onPinnedEntryIdsChange={preferences.setPinnedEntryIds}
        onReset={preferences.resetPinnedEntryIds}
        disabled={!preferences.ready}
        finalFocus={editorFinalFocus}
        entries={Object.values(SIDEBAR_NAVIGATION_ENTRIES).map((entry) => ({
          id: entry.id,
          label: t(($) => $.nav[entry.labelKey]),
          availability: sidebarEntryAvailability(entry.id, capabilities),
        }))}
      />
    </>
  );
}
