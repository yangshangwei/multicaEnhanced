"use client";

import { PageGuideEntry } from "../help/page-guide-entry";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { Archive, ArchiveRestore, ArrowLeft, Bell, BellRing, Check, CheckCheck, Clock, Inbox, MoreHorizontal, Pin, PinOff, RefreshCw } from "lucide-react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type UseInfiniteQueryResult } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, type ApiClient } from "@multica/core/api";
import type { InboxSnoozeReceipt } from "@multica/core/types";
import { collaborationInboxDestination, compareInboxInstants } from "@multica/core/inbox";
import {
  COLLABORATION_NOTIFICATION_VIEWS,
  collaborationNotificationAnchorOptions,
  collaborationNotificationsOptions,
  flattenNotificationPages,
  groupCollaborationNotificationsByIssue,
  isCollaborationDenied,
  isCollaborationNotificationView,
  splitCollaborationAttention,
  useArchiveReadCollaborationNotifications,
  useCollaborationScope,
  useMarkAllCollaborationNotificationsRead,
  useUpdateCollaborationIssueNotifications,
  useUpdateCollaborationNotification,
  useCollaborationNotificationPreference,
  type CollaborationNotification,
  type CollaborationNotificationGroup,
  type CollaborationNotificationView,
  type CollaborationScope,
} from "@multica/core/collaboration";
import { useCollaborationRealtime } from "@multica/core/realtime";
import { accountPath, inboxPath, legacyNotificationsToInbox, parseAccountPath, type AccountInboxDestination, type AccountNotificationsDestination } from "@multica/core/paths";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { RowActionsMenu, type RowActionItem } from "../common/row-actions-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@multica/ui/components/ui/resizable";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { PageLoading } from "../common/page-loading";
import { useIsCompact } from "@multica/ui/hooks/use-mobile";
import { cn } from "@multica/ui/lib/utils";
import { StatusPill } from "../issues/components/status-pill";
import { AppLink, currentPath, rowLinkInteractiveProps, useNavigation, useRowLink } from "../navigation";
import { useLocale, useT, useTimeAgo } from "../i18n";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";
import { useScrollRestorationAdapter } from "../platform/scroll-restoration";
import { CollaborationDetail } from "./collaboration-detail";
import { CollaborationSelectionHost } from "./collaboration-selection-host";
import { recoverFocus } from "./focus";
import { INBOX_SECTION_ORDER, InboxSectionHeading, type InboxSection } from "../inbox/components/inbox-section-heading";
import { InboxSnoozePicker, type SnoozePickerTarget } from "../inbox/components/inbox-snooze-picker";
import { formatInboxReminderTime } from "../inbox/components/inbox-reminder-time";
import { InboxMessagePreview } from "../inbox/components/inbox-message-preview";
import { useCollaborationLabels } from "./labels";
import { useCollaborationNotificationLabel } from "./notifications";
import { CollaborationQueryState } from "./query-state";
import { CollaborationWelcome } from "./collaboration-welcome";

type NotificationPage = NonNullable<Awaited<ReturnType<ApiClient["getCollaborationNotifications"]>>>;
type NotificationsQuery = UseInfiniteQueryResult<InfiniteData<NotificationPage>>;
type NotificationDestination = AccountInboxDestination & { inboxFilter: CollaborationNotificationView };
type AnchorRead = { pending: boolean; error: Error | null; retry: () => void };
type CollaborationSnoozeTarget = SnoozePickerTarget & { issueId: string; snoozeRevision: number };

/** Notification identity and exact content stay route-owned across confirmed writes. */
export function CollaborationNotificationsPage({ destination: input, embedded = false, headerSlot, renderHeader, isAnchorCommitAllowed }: {
  destination: AccountInboxDestination | AccountNotificationsDestination; embedded?: boolean;
  headerSlot?: ReactNode;
  renderHeader?: (actions: ReactNode, refresh?: { onRefresh: () => void; isFetching: boolean }) => ReactNode;
  /** The host fences source/workspace navigation before its route has committed. */
  isAnchorCommitAllowed?: () => boolean;
}) {
  const destination = useMemo<NotificationDestination>(() => {
    const inbox = input.view === "notifications" ? legacyNotificationsToInbox(input) : input;
    return { ...inbox, inboxFilter: isCollaborationNotificationView(inbox.inboxFilter) ? inbox.inboxFilter : "unread" };
  }, [input]);
  const { t } = useT("collaboration");
  const scope = useCollaborationScope();
  const client = useQueryClient();
  const navigation = useNavigation();
  const navigationDestination = parseAccountPath(currentPath(navigation));
  const renderedPath = accountPath(destination);
  const returnRestorationKey = navigation.isHistoryTraversal || navigation.isScopeResume
    ? navigationDestination?.view === "inbox" && accountPath(navigationDestination) === renderedPath ||
      input.view === "notifications" && navigationDestination?.view === "notifications" && accountPath(navigationDestination) === accountPath(input)
      ? `${navigation.navigationKey ?? 0}:${renderedPath}` : null
    : undefined;
  const needsAnchor = input.view === "inbox" && destination.notificationId !== null && destination.windowPosition === null;
  const anchor = useQuery({ ...collaborationNotificationAnchorOptions(client, scope, destination.inboxFilter, destination.notificationId ?? ""),
    enabled: scope.userId !== "" && needsAnchor });
  // Explicit links retain manual browsing when an older server lacks windows or
  // the selected notification has left its filter. Keep the positioning error;
  // protected detail reads still decide whether the original target is readable.
  const waitingForAnchor = needsAnchor && !(anchor.isError && !isCollaborationDenied(anchor.error));
  const query = useInfiniteQuery({ ...collaborationNotificationsOptions(client, scope, destination.inboxFilter, destination.windowPosition), enabled: scope.userId !== "" && !waitingForAnchor });
  const abandonedAnchor = useRef(false);
  const anchorNavigation = `${scope.apiScope}:${scope.userId}:${navigation.navigationKey ?? 0}:${renderedPath}`;
  const anchorAttempt = useRef({ key: anchorNavigation, attempt: navigation.getNavigationAttemptKey?.() });
  if (anchorAttempt.current.key !== anchorNavigation) {
    anchorAttempt.current = { key: anchorNavigation, attempt: navigation.getNavigationAttemptKey?.() };
  }
  useEffect(() => { abandonedAnchor.current = false; }, [anchorNavigation]);
  useEffect(() => {
    if (!needsAnchor || !anchor.data || abandonedAnchor.current || navigation.getNavigationAttemptKey?.() !== anchorAttempt.current.attempt || isAnchorCommitAllowed?.() === false || navigationDestination?.view !== "inbox" || accountPath(navigationDestination) !== renderedPath) return;
    const position = anchor.data.position_cursor;
    const options = collaborationNotificationsOptions(client, scope, destination.inboxFilter, position);
    client.setQueryData(options.queryKey, { pages: [{ ...anchor.data, anchor_id: null }], pageParams: [undefined] });
    abandonedAnchor.current = true;
    const selected = anchor.data.items.find((item) => item.id === destination.notificationId);
    const verified = selected?.can_open === false ? collaborationInboxDestination(selected, destination.inboxFilter) : destination;
    navigation.replace(inboxPath({ ...verified, windowPosition: position }));
  }, [anchor.data, anchorNavigation, client, destination, isAnchorCommitAllowed, navigation, navigationDestination, needsAnchor, renderedPath, scope]);
  const retryRead = () => needsAnchor ? waitingForAnchor ? anchor.refetch() : Promise.all([anchor.refetch(), query.refetch()]) : query.refetch();
  const anchorRead: AnchorRead | undefined = needsAnchor ? { pending: anchor.isPending, error: !waitingForAnchor && query.error ? query.error : anchor.error, retry: () => { void retryRead(); } } : undefined;
  const items = waitingForAnchor ? [] : flattenNotificationPages(query.data?.pages ?? []);
  const selected = items.find((item) => item.id === destination.notificationId);
  const hasSelection = destination.notificationId !== null;
  // Wait for the list's protected read. A known denied/mismatched notification
  // never mounts or subscribes to its route's private issue. A target beyond
  // loaded pages can still use the canonical issue-access boundary.
  const readableIssueId = hasSelection && !waitingForAnchor && query.data && !isCollaborationDenied(query.error) && destination.issueId &&
    (!selected || selected.can_open === true && selected.kind !== "removed" && selected.issue_id === destination.issueId) ? destination.issueId : null;
  useCollaborationRealtime(scope, readableIssueId);
  const compact = useIsCompact();
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "multica_inbox_layout",
  });
  const handleLayoutChanged = useCallback((layout: Record<string, number>) => {
    if ("list" in layout && "detail" in layout) {
      onLayoutChanged(layout);
    }
  }, [onLayoutChanged]);
  const identity = `${scope.apiScope}:${scope.userId}`;
  const listRoot = useRef<HTMLElement>(null);
  const detailRoot = useRef<HTMLElement>(null);
  const backLink = useRef<HTMLAnchorElement>(null);
  const previousSelection = useRef(destination.notificationId);
  useEffect(() => {
    if (previousSelection.current === destination.notificationId) return;
    previousSelection.current = destination.notificationId;
    if (compact && hasSelection && (document.activeElement === document.body || listRoot.current?.contains(document.activeElement))) backLink.current?.focus({ preventScroll: true });
    if (!hasSelection) recoverFocus(() => listRoot.current);
  }, [compact, hasSelection, destination.notificationId]);
  const unread = waitingForAnchor ? undefined : query.data?.pages[0]?.unread_count;
  const selectedOutside = query.isSuccess && !query.hasNextPage && !query.hasPreviousPage && !selected && readableIssueId !== null;
  const notificationLabel = useCollaborationNotificationLabel();
  const showWelcome = !needsAnchor && !destination.windowPosition && query.isSuccess && !query.hasNextPage && !query.hasPreviousPage && items.length === 0 && !hasSelection && destination.issueId === null;
  const backHref = inboxPath({ source: "collaboration", inboxFilter: destination.inboxFilter, windowPosition: destination.windowPosition });
  const markAllRead = useMarkAllCollaborationNotificationsRead(scope);
  const archiveRead = useArchiveReadCollaborationNotifications(scope);
  const batchBusy = markAllRead.isPending || archiveRead.isPending;
  const isArchivedView = destination.inboxFilter === "archived";
  const isSnoozedView = destination.inboxFilter === "snoozed";

  async function handleMarkAllRead() {
    if (batchBusy || !unread) return;
    try {
      await markAllRead.mutateAsync();
      await query.refetch({ cancelRefetch: false });
      toast.success(t(($) => $.notifications.batch.markAllReadDone));
    } catch {
      toast.error(t(($) => $.notifications.batch.markAllReadError));
    }
  }

  async function handleArchiveRead() {
    if (batchBusy) return;
    try {
      const receipt = await archiveRead.mutateAsync();
      await query.refetch({ cancelRefetch: false });
      if (receipt && receipt.updated_count === 0) {
        toast.success(t(($) => $.notifications.batch.nothingToArchive));
      } else {
        toast.success(t(($) => $.notifications.batch.archiveReadDone));
      }
    } catch {
      toast.error(t(($) => $.notifications.batch.archiveReadError));
    }
  }

  const batchControls = !isArchivedView && !isSnoozedView ? (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        type="button"
        size={embedded ? "icon-sm" : "icon"}
        variant="ghost"
        aria-label={t(($) => $.notifications.batch.markAllRead)}
        title={t(($) => $.notifications.batch.markAllRead)}
        className={cn(embedded ? "text-muted-foreground" : "", "pointer-coarse:min-h-11 pointer-coarse:min-w-11")}
        disabled={batchBusy || !unread || unread <= 0}
        onClick={() => void handleMarkAllRead()}
      >
        <CheckCheck aria-hidden="true" className={embedded ? "size-3.5" : "size-4"} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              size={embedded ? "icon-sm" : "icon"}
              variant="ghost"
              aria-label={t(($) => $.notifications.batch.moreActions)}
              title={t(($) => $.notifications.batch.moreActions)}
              className={cn(embedded ? "text-muted-foreground" : "", "pointer-coarse:min-h-11 pointer-coarse:min-w-11")}
              disabled={batchBusy || !query.data}
            />
          }
        >
          <MoreHorizontal aria-hidden="true" className={embedded ? "size-3.5" : "size-4"} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={batchBusy || !unread || unread <= 0}
            onClick={() => void handleMarkAllRead()}
          >
            <CheckCheck aria-hidden="true" className="size-4" />
            {t(($) => $.notifications.batch.markAllRead)}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={batchBusy}
            onClick={() => void handleArchiveRead()}
          >
            <Archive aria-hidden="true" className="size-4" />
            {t(($) => $.notifications.batch.archiveRead)}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  ) : null;

  function restoreActionFocus(row: HTMLElement | null) {
    recoverFocus(() => row?.querySelector<HTMLElement>("a, button:not(:disabled)"), () => listRoot.current, () => backLink.current, () => detailRoot.current);
  }
  const resolvedHeader = renderHeader
    ? renderHeader(batchControls, {
        onRefresh: () => { void retryRead(); },
        isFetching: needsAnchor ? anchor.isFetching : query.isFetching,
      })
    : headerSlot;

  const embeddedControls = (
    <div className="shrink-0 space-y-1.5 border-b px-3 pb-2">
      <nav aria-label={t(($) => $.notifications.views)} className="flex min-w-0 items-center gap-0.5 @[280px]/inbox:gap-1">
        {COLLABORATION_NOTIFICATION_VIEWS.map((view) => <AppLink key={view} href={inboxPath({ source: "collaboration", inboxFilter: view })}
          aria-current={destination.inboxFilter === view ? "page" : undefined}
          className={cn(
            "inline-flex h-7 min-w-0 items-center justify-center rounded-md px-1.5 text-label text-muted-foreground hover:bg-surface-hover hover:text-foreground aria-[current=page]:bg-surface-selected aria-[current=page]:font-medium aria-[current=page]:text-surface-selected-foreground aria-[current=page]:hover:bg-surface-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @[280px]/inbox:px-2 pointer-coarse:min-h-11",
            renderHeader && "flex-1 @[280px]/inbox:flex-initial",
          )}>
          <span className="truncate">{t(($) => $.notifications.filters[view])}</span>
        </AppLink>)}
        {!renderHeader && <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {batchControls}
          <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            aria-label={t(($) => $.notifications.refresh)} title={t(($) => $.notifications.refresh)} disabled={needsAnchor ? anchor.isFetching : query.isFetching} onClick={() => void retryRead()}><RefreshCw aria-hidden="true" className="size-3.5" /></Button>
        </div>}
      </nav>
      {destination.windowPosition && <AppLink href={inboxPath({ source: "collaboration", inboxFilter: destination.inboxFilter })}
        className="inline-flex min-h-7 items-center rounded-sm text-caption text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">{t(($) => $.notifications.returnLatest)}</AppLink>}
    </div>
  );

  const notificationsList = (
    <NotificationsList key={`${identity}:${destination.inboxFilter}:${destination.windowPosition ?? "latest"}`} scope={scope} query={query} anchorRead={anchorRead} items={items} destination={destination}
      root={listRoot} showWelcome={showWelcome} hidden={compact && hasSelection} embedded={embedded} returnRestorationKey={returnRestorationKey} onActionSettled={restoreActionFocus} />
  );

  const detailSection = <>
    {hasSelection && <div className="shrink-0 border-b px-4 lg:hidden">
      <AppLink ref={backLink} href={backHref} className="inline-flex min-h-11 items-center gap-2 rounded-md text-body text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ArrowLeft aria-hidden="true" className="size-4" />{t(($) => $.notifications.back)}</AppLink>
    </div>}
    <section ref={detailRoot} data-tab-scroll-root="account-detail" tabIndex={-1} aria-label={t(($) => $.detail.title)}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto [overflow-anchor:none] px-4 pb-10 pt-4 outline-none lg:px-8">
      {hasSelection ? <>
        {selectedOutside && <p role="status" className="mb-6 text-caption text-muted-foreground">{t(($) => $.notifications.filteredOut)}</p>}
        {readableIssueId ? <CollaborationDetail key={`${identity}:${readableIssueId}`} scope={scope} destination={destination} returnRestorationKey={returnRestorationKey} />
          : (needsAnchor ? anchor.isPending : query.isPending) ? <PageLoading label={t(($) => $.notifications.loading)}><p role="status" className="py-8 text-body text-muted-foreground">{t(($) => $.notifications.loading)}</p></PageLoading>
            : needsAnchor && anchor.error ? <CollaborationQueryState error={anchor.error} retry={() => void anchor.refetch()} />
              : query.error && !query.data ? <CollaborationQueryState error={query.error} retry={() => void query.refetch()} />
              : <p className="py-8 text-body text-muted-foreground">{selected?.kind === "removed" ? notificationLabel("removed") : t(($) => $.page.notificationUnavailable)}</p>}
      </> : <p className="mx-auto max-w-prose py-16 text-body text-muted-foreground">{t(($) => $.notifications.select)}</p>}
    </section>
  </>;

  return <section className="relative flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground" onClickCapture={(event) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.target instanceof Element && event.target.closest("a[href]")) abandonedAnchor.current = true;
  }}>
    <CollaborationSelectionHost scope={scope} issueId={readableIssueId}>
    {!embedded && <PageHeader>
      <Bell aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-center gap-2"><h1 className="min-w-0 truncate text-body font-medium">{t(($) => $.notifications.title)}</h1>
        <PageGuideEntry context={{ id: "collaboration-notifications", variant: destination.inboxFilter }} />
      </div>
      {unread !== undefined && unread > 0 && <span className="shrink-0 text-caption tabular-nums text-muted-foreground">{t(($) => $.page.unread, { count: unread })}</span>}
      {batchControls}
      <Button type="button" size="icon" variant="ghost" aria-label={t(($) => $.notifications.refresh)} title={t(($) => $.notifications.refresh)}
        className="pointer-coarse:min-h-11 pointer-coarse:min-w-11" disabled={needsAnchor ? anchor.isFetching : query.isFetching} onClick={() => void retryRead()}><RefreshCw aria-hidden="true" className="size-4" /></Button>
    </PageHeader>}
    {!embedded && <div className={`${PAGE_GUTTER} shrink-0 space-y-3 py-3`}>
      <p className="text-caption text-muted-foreground">{t(($) => $.notifications.description)}</p>
      <nav aria-label={t(($) => $.notifications.views)} className="flex min-w-0 flex-wrap gap-1">
        {COLLABORATION_NOTIFICATION_VIEWS.map((view) => <AppLink key={view} href={inboxPath({ source: "collaboration", inboxFilter: view })}
          aria-current={destination.inboxFilter === view ? "page" : undefined}
          className="inline-flex min-h-8 items-center rounded-md px-3 py-2 text-body text-muted-foreground hover:bg-surface-hover hover:text-foreground aria-[current=page]:bg-surface-selected aria-[current=page]:font-semibold aria-[current=page]:text-surface-selected-foreground aria-[current=page]:hover:bg-surface-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
          {t(($) => $.notifications.filters[view])}
        </AppLink>)}
      </nav>
      {destination.windowPosition && <AppLink href={inboxPath({ source: "collaboration", inboxFilter: destination.inboxFilter })}
        className="inline-flex min-h-8 items-center rounded-sm text-caption text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">{t(($) => $.notifications.returnLatest)}</AppLink>}
    </div>}
    {!compact ? (
      <ResizablePanelGroup orientation="horizontal" className="flex-1 min-h-0" defaultLayout={showWelcome ? undefined : defaultLayout} onLayoutChanged={showWelcome ? undefined : handleLayoutChanged}>
        <ResizablePanel
          id="list"
          defaultSize={showWelcome ? undefined : 320}
          minSize={showWelcome ? undefined : 240}
          maxSize={showWelcome ? undefined : 480}
          groupResizeBehavior={showWelcome ? undefined : "preserve-pixel-size"}
        >
          <div className={cn(embedded && "@container/inbox", "flex h-full min-h-0 min-w-0 flex-col", !showWelcome && "border-r border-border")}>
            {embedded && resolvedHeader}
            {embedded && embeddedControls}
            {notificationsList}
          </div>
        </ResizablePanel>
        {!showWelcome && <ResizableHandle />}
        {!showWelcome && <ResizablePanel id="detail" minSize="40%">
          <div key={`${identity}:${destination.issueId ?? "notification"}`} className="flex h-full min-h-0 min-w-0 flex-col">
            {detailSection}
          </div>
        </ResizablePanel>}
      </ResizablePanelGroup>
    ) : (
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-1">
        {embedded ? <div
          aria-hidden={compact && hasSelection || undefined}
          inert={compact && hasSelection}
          className={cn(
            destination.notificationId ? "invisible lg:visible" : "visible",
            "@container/inbox col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col",
          )}
        >
          {resolvedHeader}
          {embeddedControls}
          {notificationsList}
        </div> : notificationsList}
        {/* Overlapping compact cells retain real list geometry and its scroll offset. */}
        {!showWelcome && <div key={`${identity}:${destination.issueId ?? "notification"}`} aria-hidden={compact && !hasSelection || undefined} inert={compact && !hasSelection}
          className={`${hasSelection ? "visible" : "invisible lg:visible"} col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col`}>
          {detailSection}
        </div>}
      </div>
    )}
    </CollaborationSelectionHost>
  </section>;
}

function findNotificationRow(root: HTMLElement, id: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-notification-id="${id}"]`)
    ?? root.querySelector<HTMLElement>(`[data-notification-ids~="${id}"]`);
}

function NotificationsList({ scope, query, anchorRead, items, destination, root, hidden, showWelcome, embedded = false, returnRestorationKey, onActionSettled }: {
  scope: CollaborationScope; query: NotificationsQuery; anchorRead?: AnchorRead; items: CollaborationNotification[]; destination: NotificationDestination;
  root: RefObject<HTMLElement | null>; hidden: boolean; showWelcome: boolean; embedded?: boolean; returnRestorationKey?: string | null; onActionSettled: (row: HTMLElement | null) => void;
}) {
  const { t } = useT("collaboration");
  const { t: inboxT, i18n } = useT("inbox");
  const restoration = useScrollRestorationAdapter();
  const restored = useRef(false);
  const consumedReturn = useRef<string | null>(null);
  const restoredReturn = useRef<{ key: string; hasMemento: boolean } | null>(null);
  const positionedSelection = useRef<string | null>(null);
  const prepend = useRef<{ data: NotificationsQuery["data"]; top: number; height: number } | null>(null);
  const visibleRow = useRef<{ id: string; offset: number; data: NotificationsQuery["data"] } | null>(null);
  const [collapsed, setCollapsed] = useState<Record<InboxSection, boolean>>({
    pinned: false, action_required: false, waiting: false, other: false,
  });
  const [snoozeTarget, setSnoozeTarget] = useState<CollaborationSnoozeTarget | null>(null);
  const snoozeTargetRef = useRef(snoozeTarget);
  const preference = useCollaborationNotificationPreference(scope);
  const preferencePendingFor = (issueId: string | null) => issueId !== null && preference.pendingIssueId === issueId;

  useEffect(() => {
    snoozeTargetRef.current = snoozeTarget;
  }, [snoozeTarget]);

  const isActiveView = destination.inboxFilter !== "archived" && destination.inboxFilter !== "snoozed";
  const groups = useMemo(() => groupCollaborationNotificationsByIssue(items), [items]);
  const sections = useMemo(() => {
    if (!isActiveView) return { pinned: [], action_required: [], waiting: [], other: groups };
    const pinned = groups.filter((group) => group.pinnedAt !== null).sort((left, right) =>
      compareInboxInstants(right.pinnedAt, left.pinnedAt) || (left.issueId ?? "").localeCompare(right.issueId ?? ""));
    const { actionRequired, waiting, other } = splitCollaborationAttention(groups.filter((group) => group.pinnedAt === null));
    return { pinned, action_required: actionRequired, waiting, other };
  }, [groups, isActiveView]);
  const labels = {
    pinned: inboxT(($) => $.pin.pinned),
    action_required: t(($) => $.notifications.attention.actionRequiredHeading),
    waiting: t(($) => $.notifications.attention.waitingHeading),
    other: t(($) => $.notifications.attention.otherHeading),
  };

  function setSectionCollapsed(section: InboxSection, value: boolean) {
    setCollapsed((current) => current[section] === value ? current : { ...current, [section]: value });
  }
  function openSnooze(group: CollaborationNotificationGroup, anchor: HTMLElement | null) {
    if (!group.issueId || preferencePendingFor(group.issueId)) return;
    setSnoozeTarget({
      key: group.issueId,
      issueId: group.issueId,
      snoozedUntil: group.snoozedUntil,
      snoozeRevision: group.snoozeRevision,
      snoozeNote: group.snoozeNote,
      anchor,
      focusScope: root.current,
    });
  }

  async function refreshSnoozeTarget() {
    const target = snoozeTargetRef.current;
    if (!target) return;
    const result = await query.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
    const refreshed = groupCollaborationNotificationsByIssue(flattenNotificationPages(result.data?.pages ?? []))
      .find((group) => group.issueId === target.issueId);
    if (!refreshed) throw new Error(inboxT(($) => $.snooze.unavailable));
    if (snoozeTargetRef.current?.issueId !== target.issueId) return;
    setSnoozeTarget({
      ...target,
      snoozedUntil: refreshed.snoozedUntil,
      snoozeRevision: refreshed.snoozeRevision,
      snoozeNote: refreshed.snoozeNote,
    });
  }

  // Same toast and undo as the workspace inbox; the undo token is single-use.
  function showSnoozeUndo(issueId: string, receipt: InboxSnoozeReceipt, message: string) {
    const token = receipt.undo_token;
    toast.success(message, token ? {
      action: {
        label: inboxT(($) => $.snooze.undo),
        onClick: () => {
          void preference.mutateAsync({ issueId, action: "undo", undoToken: token }).then(
            async () => {
              await query.refetch({ cancelRefetch: false });
              toast.success(inboxT(($) => $.snooze.undone));
            },
            (failure: unknown) => toast.error(failure instanceof ApiError && failure.status === 409
              ? inboxT(($) => $.snooze.undo_changed) : inboxT(($) => $.snooze.undo_failed)),
          );
        },
      },
    } : undefined);
  }

  // The picker shows the save failure itself, so this only reports success.
  async function saveSnooze(until: string, note?: string) {
    // Submit the revision this picker rendered, not a newer list projection.
    const target = snoozeTarget;
    if (!target) return;
    const receipt = await preference.mutateAsync({
      issueId: target.issueId,
      action: "snooze",
      snoozedUntil: until,
      expectedRevision: target.snoozeRevision,
      ...(note ? { note } : {}),
    });
    if (snoozeTargetRef.current === target) setSnoozeTarget(null);
    await query.refetch({ cancelRefetch: false });
    showSnoozeUndo(target.issueId, receipt, receipt.snoozed_until
      ? inboxT(($) => $.snooze.saved, { time: formatInboxReminderTime(receipt.snoozed_until, i18n?.language ?? "en") })
      : inboxT(($) => $.snooze.restored));
    onActionSettled(null);
  }

  async function togglePin(group: CollaborationNotificationGroup) {
    if (!group.issueId || preferencePendingFor(group.issueId)) return;
    try {
      await preference.mutateAsync({
        issueId: group.issueId,
        action: "pin",
        pinned: group.pinnedAt === null,
        expectedRevision: group.pinRevision,
      });
      if (group.pinnedAt === null) setSectionCollapsed("pinned", false);
      await query.refetch({ cancelRefetch: false });
    } catch (error) {
      toast.error(error instanceof ApiError && error.status === 409
        ? inboxT(($) => $.pin.changed) : inboxT(($) => $.pin.failed));
    }
  }

  async function remindNow(group: CollaborationNotificationGroup) {
    const issueId = group.issueId;
    if (!issueId || preferencePendingFor(issueId)) return;
    try {
      const receipt = await preference.mutateAsync({ issueId, action: "unsnooze", expectedRevision: group.snoozeRevision });
      await query.refetch({ cancelRefetch: false });
      showSnoozeUndo(issueId, receipt, inboxT(($) => $.snooze.restored));
      onActionSettled(null);
    } catch (error) {
      toast.error(error instanceof ApiError && error.status === 409
        ? inboxT(($) => $.snooze.changed) : inboxT(($) => $.snooze.remind_failed));
    }
  }

  const revealedSelection = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = destination.notificationId;
    if (!id) {
      revealedSelection.current = null;
      return;
    }
    if (!isActiveView || revealedSelection.current === id) return;
    const section = INBOX_SECTION_ORDER.find((key) => sections[key].some((group) => group.notificationIds.includes(id)));
    if (!section) return;
    revealedSelection.current = id;
    setSectionCollapsed(section, false);
  }, [destination.notificationId, isActiveView, sections]);
  const rememberVisibleRow = useCallback(() => {
    if (!root.current) return;
    const top = root.current.getBoundingClientRect().top;
    const row = [...root.current.querySelectorAll<HTMLElement>("[data-notification-id]")].find((item) => item.getBoundingClientRect().bottom > top);
    visibleRow.current = row ? { id: row.dataset.notificationId!, offset: row.getBoundingClientRect().top - top, data: query.data } : null;
  }, [query.data, root]);
  useLayoutEffect(() => {
    const before = prepend.current;
    if (!root.current) return;
    if (before && before.data !== query.data) {
      root.current.scrollTop = before.top + root.current.scrollHeight - before.height;
      prepend.current = null;
    } else if (!before && returnRestorationKey === undefined && visibleRow.current?.data !== query.data) {
      const saved = visibleRow.current;
      const target = saved && findNotificationRow(root.current, saved.id);
      if (target) root.current.scrollTop += target.getBoundingClientRect().top - root.current.getBoundingClientRect().top - saved!.offset;
    }
    rememberVisibleRow();
  }, [query.data, rememberVisibleRow, returnRestorationKey, root]);
  useEffect(() => {
    if (anchorRead || !query.data || !root.current || returnRestorationKey === null) return;
    if (returnRestorationKey === undefined ? restored.current : consumedReturn.current === returnRestorationKey) return;
    const saved = restoration?.get("account-notifications-list");
    if (returnRestorationKey !== undefined || saved) root.current.scrollTop = saved?.top ?? 0;
    if (returnRestorationKey !== undefined) {
      consumedReturn.current = returnRestorationKey;
      restoredReturn.current = { key: returnRestorationKey, hasMemento: saved !== undefined };
    }
    restored.current = true;
  }, [anchorRead, query.data, restoration, root, returnRestorationKey]);
  useEffect(() => {
    const id = destination.notificationId;
    const positioningKey = `${returnRestorationKey ?? "initial"}:${id ?? ""}`;
    if (anchorRead || !query.data || !root.current || !id || positionedSelection.current === positioningKey || returnRestorationKey === null) return;
    if (returnRestorationKey !== undefined) {
      const restoredState = restoredReturn.current;
      if (restoredState?.key !== returnRestorationKey || restoredState.hasMemento) return;
    }
    const target = findNotificationRow(root.current, id);
    if (!target) return;
    positionedSelection.current = positioningKey;
    const bounds = root.current.getBoundingClientRect();
    const row = target.getBoundingClientRect();
    // Move only this list's scroll root; native scrollIntoView can also move the page.
    if (row.top < bounds.top) root.current.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) root.current.scrollTop += row.bottom - bounds.bottom;
  }, [anchorRead, destination.notificationId, query.data, returnRestorationKey, root, collapsed]);
  function loadNewer() {
    if (!root.current || query.isFetching) return;
    prepend.current = { data: query.data, top: root.current.scrollTop, height: root.current.scrollHeight };
    void query.fetchPreviousPage().then((result) => { if (result.isError) prepend.current = null; });
  }
  const pending = anchorRead?.pending ?? query.isPending;
  const error = anchorRead ? anchorRead.error : query.error;
  const retry = () => anchorRead ? anchorRead.retry() : query.isFetchPreviousPageError ? loadNewer() : void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch());

  const renderRows = (list: CollaborationNotificationGroup[]) => (
    <ul className="space-y-1">
      {list.map((group) => (
        <NotificationRow
          key={group.key}
          scope={scope}
          group={group}
          query={query}
          destination={destination}
          onActionSettled={onActionSettled}
          onTogglePin={() => void togglePin(group)}
          onSnooze={(anchor) => openSnooze(group, anchor)}
          onUnsnooze={() => void remindNow(group)}
          preferencePending={preferencePendingFor(group.issueId)}
          snoozeOpen={snoozeTarget?.issueId === group.issueId}
        />
      ))}
    </ul>
  );

  return <section ref={root} onScroll={rememberVisibleRow} data-tab-scroll-root="account-notifications-list" tabIndex={-1} aria-label={t(($) => $.notifications.list)}
    aria-hidden={!embedded && hidden || undefined} inert={!embedded && hidden}
    className={cn(
      embedded ? "min-h-0 min-w-0 flex-1 overflow-y-auto [overflow-anchor:none] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        : cn(destination.notificationId ? "invisible lg:visible" : "visible", "col-start-1 row-start-1 min-h-0 min-w-0 flex-1 overflow-y-auto [overflow-anchor:none] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"),
      !showWelcome && (embedded ? "px-2 pt-2 pb-6" : "px-2 pb-6"),
    )}>
    {pending && <PageLoading label={t(($) => $.notifications.loading)} compact={!!destination.notificationId}><div role="status" aria-label={t(($) => $.notifications.loading)} className="space-y-4 px-3 py-4">
      <span className="sr-only">{t(($) => $.notifications.loading)}</span>
      {[0, 1, 2].map((key) => <div key={key} aria-hidden="true" className="space-y-2"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-4 w-2/3" /></div>)}
    </div></PageLoading>}
    {error && <div className="px-3"><CollaborationQueryState error={error} retry={retry} /></div>}
    {showWelcome && <CollaborationWelcome view="notifications" embedded
      emptyMessage={t(($) => $.notifications.empty[destination.inboxFilter])}
      action={<AppLink href={accountPath({ view: "current" })} className={cn(buttonVariants(), "h-auto min-h-11 gap-2 whitespace-normal px-4")}>
        <Inbox aria-hidden="true" className="size-4" />{t(($) => $.welcome.openCurrent)}
      </AppLink>} />}
    {!showWelcome && !anchorRead && query.isSuccess && !query.hasNextPage && !query.hasPreviousPage && groups.length === 0 && <p className="px-3 py-8 text-body text-muted-foreground">{destination.windowPosition ? t(($) => $.notifications.emptyWindow) : t(($) => $.notifications.empty[destination.inboxFilter])}</p>}
    {query.hasPreviousPage && <Button type="button" variant="ghost" className="my-2 h-auto min-h-8 w-full whitespace-normal pointer-coarse:min-h-11" disabled={query.isFetching}
      onClick={loadNewer}>{query.isFetchingPreviousPage ? t(($) => $.notifications.loading) : t(($) => $.notifications.loadNewer)}</Button>}
    {groups.length > 0 && (
      <div className="space-y-1">
        {INBOX_SECTION_ORDER.map((section) => {
          const messages = sections[section];
          if (!messages.length) return null;
          return (
            <div key={section}>
              {isActiveView && (
                <InboxSectionHeading
                  source="collaboration"
                  section={section}
                  label={labels[section]}
                  count={messages.length}
                  collapsed={collapsed[section]}
                  onCollapsedChange={(value) => setSectionCollapsed(section, value)}
                />
              )}
              {(!isActiveView || !collapsed[section]) && renderRows(messages)}
            </div>
          );
        })}
      </div>
    )}
    {query.hasNextPage && <Button type="button" variant="ghost" className="mt-4 h-auto min-h-8 w-full whitespace-normal pointer-coarse:min-h-11" disabled={query.isFetchingNextPage}
      onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? t(($) => $.notifications.loading) : destination.windowPosition ? t(($) => $.notifications.loadOlder) : t(($) => $.page.more)}</Button>}
    <InboxSnoozePicker target={snoozeTarget} busy={preferencePendingFor(snoozeTarget?.issueId ?? null)}
      onClose={() => setSnoozeTarget(null)} onSave={saveSnooze} onRefresh={refreshSnoozeTarget} />
  </section>;
}

function NotificationRow({ scope, group, query, destination, onActionSettled, onTogglePin, onSnooze, onUnsnooze, preferencePending, snoozeOpen }: {
  scope: CollaborationScope; group: CollaborationNotificationGroup; query: NotificationsQuery; destination: NotificationDestination;
  onActionSettled: (row: HTMLElement | null) => void;
  onTogglePin: () => void;
  onSnooze: (anchor: HTMLElement | null) => void;
  onUnsnooze: () => void;
  preferencePending: boolean;
  snoozeOpen: boolean;
}) {
  const { t } = useT("collaboration");
  const { t: inboxT } = useT("inbox");
  const locale = useLocale();
  const timeAgo = useTimeAgo();
  const notificationLabel = useCollaborationNotificationLabel();
  const labels = useCollaborationLabels();
  const rowLink = useRowLink();
  const updateSingle = useUpdateCollaborationNotification(scope);
  const updateIssue = useUpdateCollaborationIssueNotifications(scope);
  const root = useRef<HTMLLIElement>(null);
  const metadataId = useId();
  const attentionId = useId();

  const item = group.latest;
  const useIssueMutation = group.canOpen && group.issueId !== null;
  const isPending = updateSingle.isPending || updateIssue.isPending;
  const activeError = useIssueMutation ? updateIssue.error : updateSingle.error;
  const activeAction = useIssueMutation ? updateIssue.variables?.action : updateSingle.variables?.action;

  const confirmedSingle = !useIssueMutation && updateSingle.data?.id === item.id ? updateSingle.data : undefined;
  const confirmedIssueAction = useIssueMutation && updateIssue.isSuccess && updateIssue.variables?.issueId === group.issueId
    ? updateIssue.variables.action
    : undefined;
  const isArchivedView = destination.inboxFilter === "archived";
  const isSnoozedView = destination.inboxFilter === "snoozed";
  const unread = confirmedSingle
    ? confirmedSingle.read_at === null
    : confirmedIssueAction === "read"
      ? false
      : group.unreadCount > 0;
  const archived = confirmedSingle
    ? confirmedSingle.archived_at !== null
    : confirmedIssueAction === "archive"
      ? true
      : confirmedIssueAction === "unarchive"
        ? false
        : group.archived;
  const canOpen = group.canOpen;

  const previewSource = canOpen
    ? group.items.find((entry) => (entry.kind === "information_requested" || entry.kind === "information_returned") && entry.information_handoff_id)
    : undefined;
  const informationHandoffId = previewSource?.information_handoff_id;
  const informationPreview = previewSource?.information_preview;

  const selected = destination.notificationId !== null && group.notificationIds.includes(destination.notificationId);
  const activeNotificationId = selected && destination.notificationId ? destination.notificationId : item.id;

  const linkTarget = item;
  const linkHandoffId = canOpen && (linkTarget.kind === "information_requested" || linkTarget.kind === "information_returned")
    ? linkTarget.information_handoff_id
    : undefined;
  const href = inboxPath({
    source: "collaboration",
    inboxFilter: destination.inboxFilter,
    windowPosition: destination.windowPosition,
    notificationId: linkTarget.id,
    issueId: canOpen ? linkTarget.issue_id : null,
    informationHandoffId: linkHandoffId,
    runId: canOpen && !linkHandoffId ? linkTarget.run_id : null,
    commentId: canOpen && !linkHandoffId && linkTarget.source_kind === "comment" ? linkTarget.source_id : null,
    anchor: canOpen && !linkHandoffId && linkTarget.source_kind === "body" ? "description" : undefined,
  });

  const attention = !isArchivedView && !isSnoozedView ? group.attention : null;
  const title = canOpen ? item.issue_title : t(($) => $.page.notificationUnavailable);
  const summary = item.is_mention ? t(($) => $.notifications.mention) : notificationLabel(item.kind);
  const attentionReason = attention ? t(($) => $.notifications.attention.reasons[attention.reason]) : "";
  const isBlockingAttention = attention?.kind === "blocking";
  const isBrandAttention = attention !== null && attention.kind !== "blocking";
  const actionable = attention !== null;
  const date = new Date(item.created_at);
  const pinLabel = group.pinnedAt ? inboxT(($) => $.pin.unpin) : inboxT(($) => $.pin.pin);
  const snoozeLabel = isSnoozedView ? inboxT(($) => $.snooze.change_time_menu) : inboxT(($) => $.snooze.menu);
  const rowActions: RowActionItem[][] = canOpen ? [[{
    key: "pin-toggle",
    icon: group.pinnedAt ? <PinOff className="size-4" /> : <Pin className="size-4 -rotate-45" />,
    label: pinLabel,
    onSelect: onTogglePin,
    disabled: preferencePending,
  }], ...(!isArchivedView ? [[{
    key: "snooze",
    icon: <Clock className="size-4" />,
    label: snoozeLabel,
    onSelect: () => onSnooze(root.current),
    disabled: preferencePending,
  }, ...(isSnoozedView ? [{
    key: "remind-now",
    icon: <BellRing className="size-4" />,
    label: inboxT(($) => $.snooze.remind_now),
    onSelect: onUnsnooze,
    disabled: preferencePending,
  }] : [])]] : [])] : [];

  async function change(action: "read" | "archive" | "unarchive") {
    if (isPending) return;
    let rowStaysInView = true;
    try {
      if (useIssueMutation && group.issueId) {
        await updateIssue.mutateAsync({ issueId: group.issueId, action });
        rowStaysInView = action === "read"
          ? destination.inboxFilter === "all"
          : action === "archive"
            ? destination.inboxFilter === "archived"
            : destination.inboxFilter !== "archived";
      } else {
        const receipt = await updateSingle.mutateAsync({ id: item.id, action });
        rowStaysInView = destination.inboxFilter === "archived" ? receipt.archived_at !== null
          : receipt.archived_at === null && (destination.inboxFilter === "all" || receipt.read_at === null);
      }
      // Prefix invalidation starts every view's refresh; join this list's read.
      await query.refetch({ cancelRefetch: false });
    } catch { /* The mutation keeps its own visible failure and explicit retry. */ }
    // A confirmed row can still be mounted while its filtered Query projection commits.
    onActionSettled(rowStaysInView ? root.current : null);
  }

  const row = (
    <li
      ref={root}
      {...rowLink(href)}
      data-notification-id={activeNotificationId}
      data-notification-ids={group.notificationIds.join(" ")}
      data-collaboration-attention={attention?.priority ?? undefined}
      data-collaboration-attention-kind={attention?.kind ?? undefined}
      data-unread={unread || undefined}
      data-selected={selected || undefined}
      className={cn(
        "group/notification min-w-0 cursor-pointer rounded-md px-2.5 py-2.5 transition-colors [overflow-wrap:anywhere]",
        selected ? "bg-surface-selected text-surface-selected-foreground" : "hover:bg-surface-hover",
        isBlockingAttention && "bg-destructive/5",
        isBlockingAttention && selected && "bg-destructive/10",
        isBrandAttention && "bg-brand/5",
        isBrandAttention && selected && "bg-brand/10",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 @[280px]/inbox:flex-nowrap">
        <div className="min-w-0 basis-full flex-1 @[280px]/inbox:basis-auto">
          <div className="flex min-w-0 items-start gap-1.5">
            <span aria-hidden="true" className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", unread && "bg-brand")} />
            {unread && <span className="sr-only">{t(($) => $.notifications.unread)}</span>}
            {group.pinnedAt !== null && !isArchivedView && (
              <Pin
                aria-hidden="true"
                className="mt-1 size-3 shrink-0 -rotate-45 fill-current text-muted-foreground"
              />
            )}
            <AppLink
              href={href}
              {...rowLinkInteractiveProps}
              data-inbox-preview=""
              aria-current={selected ? "true" : undefined}
              aria-describedby={attention ? `${attentionId} ${metadataId}` : metadataId}
              className={cn(
                "line-clamp-2 min-w-0 flex-1 rounded-sm text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 @[280px]/inbox:line-clamp-none",
                selected ? "font-semibold text-foreground" : (unread || actionable) ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {title}
            </AppLink>
          </div>
          {attention && (
            <div id={attentionId} className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 pl-3 text-caption leading-4">
              <span
                className={cn(
                  "inline-flex shrink-0 items-center rounded px-1.5 text-micro font-medium",
                  isBlockingAttention ? "bg-destructive/15 text-destructive-foreground" : "bg-brand/15 text-brand",
                )}
              >
                {t(($) => $.notifications.attention.badges[attention.reason])}
              </span>
              <span data-inbox-preview="" className="min-w-0 truncate text-caption text-muted-foreground">
                {attentionReason}
              </span>
            </div>
          )}
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1 @[280px]/inbox:ml-0 @[280px]/inbox:flex-nowrap @[280px]/inbox:shrink-0">
          <div
            {...rowLinkInteractiveProps}
            className="flex shrink-0 gap-0.5 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/notification:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-focus-within/notification:opacity-100"
          >
            {unread && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t(($) => $.page.read)}
                title={t(($) => $.page.read)}
                className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={isPending}
                onClick={() => void change("read")}
              >
                <Check aria-hidden="true" className="size-3.5" />
              </Button>
            )}
            {canOpen && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={pinLabel}
                aria-pressed={group.pinnedAt !== null}
                title={pinLabel}
                className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={preferencePending}
                onClick={onTogglePin}
              >
                {group.pinnedAt ? <PinOff aria-hidden="true" className="size-3.5" /> : <Pin aria-hidden="true" className="size-3.5 -rotate-45" />}
              </Button>
            )}
            {canOpen && !isArchivedView && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-collaboration-snooze-trigger=""
                aria-label={snoozeLabel}
                title={snoozeLabel}
                aria-haspopup="dialog"
                aria-expanded={snoozeOpen}
                className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={preferencePending}
                onClick={(event) => onSnooze(event.currentTarget)}
              >
                <Clock aria-hidden="true" className="size-3.5" />
              </Button>
            )}
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t(($) => $.page.archive)}
                title={t(($) => $.page.archive)}
                className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={isPending}
                onClick={() => void change("archive")}
              >
                <Archive aria-hidden="true" className="size-3.5" />
              </Button>
            )}
            {isSnoozedView && canOpen && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={inboxT(($) => $.snooze.remind_now)}
                title={inboxT(($) => $.snooze.remind_now)}
                className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={preferencePending}
                onClick={onUnsnooze}
              >
                <BellRing aria-hidden="true" className="size-3.5" />
              </Button>
            )}
            {isArchivedView && archived && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t(($) => $.page.unarchive)}
                title={t(($) => $.page.unarchive)}
                className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={isPending}
                onClick={() => void change("unarchive")}
              >
                <ArchiveRestore aria-hidden="true" className="size-3.5" />
              </Button>
            )}
          </div>
          {rowActions.length > 0 && <RowActionsMenu label={inboxT(($) => $.list.actions_aria)} groups={rowActions}
            triggerClassName="pointer-coarse:size-11" contentClassName="[@media(pointer:coarse)]:[&_[role=menuitem]]:min-h-11" />}
          {canOpen && group.issueStatus && (
            <StatusPill
              status={group.issueStatus}
              label={labels.status(group.issueStatus)}
            />
          )}
        </div>
      </div>
      <div className="mt-1 flex min-w-0 items-center justify-between gap-2 pl-3 text-caption text-muted-foreground">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
          <p id={metadataId} data-inbox-preview="" className="truncate">{summary}</p>
          {group.count > 1 && (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-micro font-medium tabular-nums text-muted-foreground">
              {unread && !isArchivedView && group.unreadCount > 0
                ? t(($) => $.notifications.group.unread, { count: group.unreadCount })
                : t(($) => $.notifications.group.updates, { count: group.count })}
            </span>
          )}
          {canOpen && group.workspaceName && (
            <span data-inbox-preview="" className="truncate text-micro text-muted-foreground">· {group.workspaceName}</span>
          )}
          {isSnoozedView && group.snoozedUntil && (
            <span className="inline-flex shrink-0 items-center gap-1 text-micro tabular-nums" title={group.snoozeNote ?? undefined}>
              <Clock aria-hidden="true" className="size-3" />
              {inboxT(($) => $.snooze.remind_at, { time: formatInboxReminderTime(group.snoozedUntil, locale) })}
            </span>
          )}
        </div>
        <time dateTime={item.created_at} title={date.toLocaleString(locale)} className="shrink-0 whitespace-nowrap tabular-nums">
          {Date.now() - date.getTime() < 7 * 86400_000 ? timeAgo(item.created_at) : date.toLocaleDateString(locale)}
        </time>
      </div>
      {informationHandoffId && informationPreview && (
        <p data-inbox-preview="" className="mt-2 line-clamp-3 pl-3 text-body text-foreground [overflow-wrap:anywhere]">{informationPreview}</p>
      )}
      {isPending && (
        <p role="status" className="mt-2 pl-3 text-caption text-muted-foreground">
          {activeAction === "read"
            ? t(($) => $.notifications.reading)
            : activeAction === "unarchive"
              ? t(($) => $.notifications.unarchiving)
              : t(($) => $.notifications.archiving)}
        </p>
      )}
      {activeError && (
        <div role="alert" className="mt-2 space-y-2 pl-3 text-caption">
          <p>
            {activeAction === "archive"
              ? t(($) => $.notifications.archiveError)
              : activeAction === "unarchive"
                ? t(($) => $.notifications.unarchiveError)
                : t(($) => $.notifications.readError)}
          </p>
          <Button
            {...rowLinkInteractiveProps}
            type="button"
            variant="outline"
            size="sm"
            className="h-auto min-h-8 whitespace-normal pointer-coarse:min-h-11"
            onClick={(event) => { event.stopPropagation(); void change(activeAction ?? "read"); }}
          >
            {activeAction === "archive"
              ? t(($) => $.notifications.retryArchive)
              : activeAction === "unarchive"
                ? t(($) => $.notifications.retryUnarchive)
                : t(($) => $.notifications.retryRead)}
          </Button>
        </div>
      )}
    </li>
  );

  if (!canOpen) return row;
  return (
    <InboxMessagePreview
      title={title}
      metadata={[summary, group.workspaceName, attentionReason].filter(Boolean).join(" · ")}
      detail={informationPreview}
    >
      {row}
    </InboxMessagePreview>
  );
}
