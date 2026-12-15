"use client";
import { PageGuideEntry } from "../help/page-guide-entry";
import { useEffect, useRef, useState } from "react";
import { Archive, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, Clock, Plus, Search, UsersRound, X } from "lucide-react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { compareInboxInstants } from "@multica/core/inbox";
import {
  collaborationWorkbenchOptions,
  useCollaborationScope,
  useCollaborationWorkbenchTriage,
  type CollaborationWorkbenchFilter,
} from "@multica/core/collaboration";
import { useCollaborationRealtime } from "@multica/core/realtime";
import { accountPath, accountRouteKey, type AccountDestination, type AccountWorkbenchDestination } from "@multica/core/paths";
import type { IssueStatusCategory } from "@multica/core/types";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { AppLink } from "../navigation";
import { useT } from "../i18n";
import { useCollaborationLabels } from "./labels";
import { CollaborationQueryState } from "./query-state";
import { CollaborationDetail } from "./collaboration-detail";
import { CollaborationSelectionHost } from "./collaboration-selection-host";
import { CollaborationNotifications } from "./notifications";
import { CollaborationNotificationsPage } from "./notifications-page";
import { UnifiedInboxPage } from "../inbox/unified-inbox-page";
import { InboxSectionHeading } from "../inbox/components/inbox-section-heading";
import { InboxSnoozePicker, type SnoozePickerTarget } from "../inbox/components/inbox-snooze-picker";
import { formatInboxReminderTime } from "../inbox/components/inbox-reminder-time";
import { CollaborationCreationEntry } from "./creation-form";
import { CollaborationWelcome } from "./collaboration-welcome";
import {
  WorkbenchListItem,
  WorkbenchStatusFilterBar,
  buildStatusFilterBuckets,
  resolveWorkbenchStatusCategory,
  type CollaborationWorkbenchItem,
} from "./workbench-list-item";
import { recoverFocus } from "./focus";
import { cn } from "@multica/ui/lib/utils";
import { useRestoredScrollRef, useRestoredViewState, useViewStateWriter } from "../platform";
import { AdminCollaborationPage, AdminCollaborationEntry } from "../admin/collaboration/collaboration-page";
import adminStyles from "../admin/admin-visual.module.css";

/** Account identity owns every query; selected detail is independent of list membership. */
export function AccountWorkbenchPage({ destination, administrationHref, navigationInSidebar = false }: { destination: AccountDestination; administrationHref?: string; navigationInSidebar?: boolean }) {
  return destination.view === "inbox" ? <UnifiedInboxPage destination={destination} />
    : destination.view === "notifications" ? <CollaborationNotificationsPage destination={destination} />
    : destination.administration ? <AccountAdministrationPage issueId={destination.issueId} />
    : <CollaborationWorkbenchPage destination={destination} administrationHref={administrationHref} navigationInSidebar={navigationInSidebar} />;
}

function AccountAdministrationPage({ issueId }: { issueId: string | null }) {
  const { t } = useT("collaboration");
  const scroll = useRestoredScrollRef("account-administration");
  return <main ref={scroll} data-tab-scroll-root="account-administration" className={`${adminStyles.theme} h-full min-h-0 min-w-0 space-y-6 overflow-y-auto p-4 text-foreground sm:p-6`}>
    <AppLink href={accountPath()} className="inline-flex min-h-11 items-center text-body underline underline-offset-4">{t(($) => $.page.title)}</AppLink>
    <AdminCollaborationPage issueId={issueId} hrefForIssue={(id) => accountPath({ administration: true, issueId: id })} />
  </main>;
}

function CollaborationWorkbenchPage({ destination, administrationHref, navigationInSidebar }: { destination: AccountWorkbenchDestination; administrationHref?: string; navigationInSidebar: boolean }) {
  const { t } = useT("collaboration");
  const scope = useCollaborationScope();
  useCollaborationRealtime(scope, destination.issueId);
  const currentScopeKey = `${scope.apiScope}:${scope.userId}`;
  const [triageFilterState, setTriageFilterState] = useState<{ scopeKey: string; filter: CollaborationWorkbenchFilter }>({
    scopeKey: currentScopeKey,
    filter: "active",
  });
  const triageFilter: CollaborationWorkbenchFilter =
    destination.view === "current" && triageFilterState.scopeKey === currentScopeKey
      ? triageFilterState.filter
      : "active";
  const setTriageFilter = (next: CollaborationWorkbenchFilter) => {
    setTriageFilterState({ scopeKey: currentScopeKey, filter: next });
  };
  return <main className="relative flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground">
    <header className="flex shrink-0 flex-col border-b border-border bg-background">
      <div className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-title-sm font-semibold tracking-tight text-foreground">
            {navigationInSidebar ? destination.view === "current" ? t(($) => $.page.current) : t(($) => $.page.participating) : t(($) => $.page.title)}
          </h1>
          <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-brand/30 bg-brand/8 px-1.5 font-mono text-micro font-medium uppercase tracking-wide text-info-foreground dark:border-brand/45 dark:bg-brand/15 dark:text-brand">
            {t(($) => $.beta.label)}
          </span>
          <PageGuideEntry context={{ id: "collaboration", variant: destination.view }} />
        </div>
        {!navigationInSidebar && <nav aria-label={t(($) => $.page.title)} className="inline-flex w-full min-w-0 items-center gap-0.5 rounded-md bg-muted p-0.5 text-label md:w-auto">
          {(["current", "participating"] as const).map((view) => <AppLink key={view} href={accountPath({ ...destination, view })}
            aria-current={destination.view === view ? "page" : undefined}
            className="inline-flex h-7 items-center rounded-sm px-2.5 text-muted-foreground transition-colors duration-150 hover:text-foreground aria-[current=page]:bg-surface aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-[0_1px_2px_rgb(15_23_42/0.05)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
            {view === "current" ? t(($) => $.page.current) : t(($) => $.page.participating)}
          </AppLink>)}
        </nav>}
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-2 gap-y-2 [&>button]:h-auto [&>button]:min-h-8 [&>button]:whitespace-normal pointer-coarse:[&>button]:min-h-11">
          {!navigationInSidebar && <CollaborationCreationEntry key={`create:${scope.apiScope}:${scope.userId}`} scope={scope} />}
          {administrationHref && <AdminCollaborationEntry href={administrationHref} />}
          {!navigationInSidebar && <CollaborationNotifications key={`${scope.apiScope}:${scope.userId}`} scope={scope} />}
        </div>
      </div>
      <p className="border-t border-border/70 bg-app-shell/60 px-4 py-1.5 text-caption text-muted-foreground dark:bg-app-shell/40">
        {t(($) => $.beta.description)}
      </p>
    </header>
    <CollaborationSelectionHost scope={scope} issueId={destination.issueId}>
      <WorkbenchBody
        key={`${scope.apiScope}:${scope.userId}:${accountRouteKey(accountPath(destination))}`}
        scope={scope}
        destination={destination}
        triageFilter={triageFilter}
        onTriageFilterChange={setTriageFilter}
      />
    </CollaborationSelectionHost>
  </main>;
}

function WorkbenchBody({
  scope,
  destination,
  triageFilter,
  onTriageFilterChange,
}: {
  scope: ReturnType<typeof useCollaborationScope>;
  destination: AccountWorkbenchDestination;
  triageFilter: CollaborationWorkbenchFilter;
  onTriageFilterChange: (filter: CollaborationWorkbenchFilter) => void;
}) {
  const { t } = useT("collaboration");
  const { t: inboxT, i18n } = useT("inbox");
  const labels = useCollaborationLabels();
  const client = useQueryClient();
  const isCurrentView = destination.view === "current";
  const effectiveFilter: CollaborationWorkbenchFilter = isCurrentView ? triageFilter : "active";
  const list = useInfiniteQuery({
    ...collaborationWorkbenchOptions(client, scope, destination.view, effectiveFilter),
    enabled: scope.userId !== "",
  });
  const triage = useCollaborationWorkbenchTriage(scope);
  const savedSearch = useRestoredViewState("account-search");
  const savedSort = useRestoredViewState("account-sort");
  const [search, setSearch] = useState(savedSearch ?? "");
  const [statusFilter, setStatusFilter] = useState<IssueStatusCategory | "all">("all");
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  const [otherCollapsed, setOtherCollapsed] = useState(false);
  const [pendingIssueId, setPendingIssueId] = useState<string | null>(null);
  const [snoozeTarget, setSnoozeTarget] = useState<SnoozePickerTarget | null>(null);
  const snoozeTargetRef = useRef<SnoozePickerTarget | null>(null);
  useEffect(() => {
    snoozeTargetRef.current = snoozeTarget;
  }, [snoozeTarget]);
  const searchInput = useRef<HTMLInputElement>(null);
  const welcomeAction = useRef<HTMLElement>(null);
  const [creationOpen, setCreationOpen] = useState(false);
  const [sort, setSort] = useState(savedSort === "title" ? "title" : "updated");
  const writeView = useViewStateWriter();
  const restoreList = useRestoredScrollRef("account-list");
  const restoreDetail = useRestoredScrollRef("account-detail");
  const listRoot = useRef<HTMLDivElement>(null);
  const listRestored = useRef(false);
  useEffect(() => {
    if (!list.data || listRestored.current) return;
    restoreList(listRoot.current);
    listRestored.current = true;
  }, [list.data, restoreList]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (!searchInput.current) return;
      event.preventDefault();
      searchInput.current.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const rows = [...new Map((list.data?.pages.flatMap((page) => page.items) ?? []).map((item) => [item.id, item])).values()];
  useEffect(() => {
    if (!isCurrentView || effectiveFilter === "active") return;
    if (list.isSuccess && !list.isFetching && !list.hasNextPage && rows.length === 0) {
      onTriageFilterChange("active");
    }
  }, [isCurrentView, effectiveFilter, list.isSuccess, list.isFetching, list.hasNextPage, rows.length, onTriageFilterChange]);
  const searchTerm = search.trim().toLocaleLowerCase();
  const searchMatched = rows.filter((item) =>
    `${item.title} ${item.handler.name} ${item.source_workspace.name} ${item.source_workspace.identifier}`.toLocaleLowerCase().includes(searchTerm),
  );
  const statusBuckets = buildStatusFilterBuckets(searchMatched);
  const visible = searchMatched
    .filter((item) => statusFilter === "all" || resolveWorkbenchStatusCategory(item.status, item.status_category) === statusFilter)
    .sort((a, b) => sort === "title" ? a.title.localeCompare(b.title) : b.updated_at.localeCompare(a.updated_at));
  const total = list.data?.pages[0]?.total;
  const snoozedCount = list.data?.pages[0]?.snoozed_count ?? 0;
  const archivedCount = list.data?.pages[0]?.archived_count ?? 0;
  const hasActiveFilter = searchTerm !== "" || statusFilter !== "all";
  const selectedOutside = list.isSuccess && !list.hasNextPage && destination.issueId !== null && !rows.some((item) => item.id === destination.issueId);
  const showWelcome =
    effectiveFilter === "active" &&
    list.isSuccess &&
    !list.hasNextPage &&
    rows.length === 0 &&
    total === 0 &&
    snoozedCount === 0 &&
    archivedCount === 0 &&
    destination.issueId === null &&
    searchTerm === "";

  const isGroupedActive = isCurrentView && effectiveFilter === "active";
  const pinnedItems = isGroupedActive
    ? visible
        .filter((item) => item.pinned_at !== null)
        .sort((a, b) => compareInboxInstants(b.pinned_at, a.pinned_at) || b.updated_at.localeCompare(a.updated_at))
    : [];
  const unpinnedItems = isGroupedActive
    ? visible.filter((item) => item.pinned_at === null)
    : visible;

  async function handleTogglePin(item: CollaborationWorkbenchItem) {
    if (!isCurrentView || pendingIssueId !== null) return;
    const nextPinned = item.pinned_at === null;
    setPendingIssueId(item.id);
    try {
      await triage.mutateAsync({ issueId: item.id, action: "pin", pinned: nextPinned });
      if (nextPinned) setPinnedCollapsed(false);
      await list.refetch({ cancelRefetch: false });
    } catch {
      toast.error(t(($) => $.page.triage.pinFailed));
    } finally {
      setPendingIssueId((current) => (current === item.id ? null : current));
    }
  }

  function handleOpenSnooze(item: CollaborationWorkbenchItem, anchor: HTMLElement | null) {
    if (!isCurrentView || pendingIssueId !== null || item.archived_at !== null) return;
    setSnoozeTarget({
      key: item.id,
      snoozedUntil: item.snoozed_until,
      snoozeNote: item.snooze_note || null,
      anchor,
      focusScope: listRoot.current,
    });
  }

  async function handleSaveSnooze(until: string, note?: string) {
    const target = snoozeTarget;
    if (!target) return;
    setPendingIssueId(target.key);
    try {
      const receipt = await triage.mutateAsync({
        issueId: target.key,
        action: "snooze",
        snoozedUntil: until,
        ...(note ? { note } : {}),
      });
      if (snoozeTargetRef.current === target) setSnoozeTarget(null);
      await list.refetch({ cancelRefetch: false });
      const formattedTime = receipt.snoozed_until
        ? formatInboxReminderTime(receipt.snoozed_until, i18n?.language ?? "en")
        : "";
      const prevUntil = target.snoozedUntil;
      const prevNote = target.snoozeNote ?? "";
      const hasFuturePrev =
        prevUntil !== null && prevUntil !== undefined && new Date(prevUntil).getTime() > Date.now();
      toast.success(
        formattedTime
          ? inboxT(($) => $.snooze.saved, { time: formattedTime })
          : t(($) => $.page.triage.restoredToast),
        {
          action: {
            label: t(($) => $.page.triage.undo),
            onClick: () => {
              void (
                hasFuturePrev
                  ? triage.mutateAsync({
                      issueId: target.key,
                      action: "snooze",
                      snoozedUntil: prevUntil,
                      ...(prevNote ? { note: prevNote } : {}),
                    })
                  : triage.mutateAsync({ issueId: target.key, action: "unsnooze" })
              ).then(
                async () => {
                  await list.refetch({ cancelRefetch: false });
                },
                () => {
                  toast.error(t(($) => $.page.triage.unsnoozeFailed));
                },
              );
            },
          },
        },
      );
    } finally {
      setPendingIssueId((current) => (current === target.key ? null : current));
    }
  }

  async function handleRefreshSnooze() {
    const target = snoozeTargetRef.current;
    if (!target) return;
    const result = await list.refetch({ cancelRefetch: false });
    if (result.isError) throw result.error;
    const refreshed = result.data?.pages
      .flatMap((page) => page.items)
      .find((item) => item.id === target.key);
    if (!refreshed || refreshed.archived_at !== null) {
      throw new Error(inboxT(($) => $.snooze.unavailable));
    }
    if (snoozeTargetRef.current?.key !== target.key) return;
    setSnoozeTarget({
      ...target,
      snoozedUntil: refreshed.snoozed_until,
      snoozeNote: refreshed.snooze_note || null,
    });
  }

  async function handleUnsnooze(item: CollaborationWorkbenchItem) {
    if (!isCurrentView || pendingIssueId !== null) return;
    const prevUntil = item.snoozed_until;
    const prevNote = item.snooze_note;
    const hasFuturePrev = prevUntil !== null && new Date(prevUntil).getTime() > Date.now();
    setPendingIssueId(item.id);
    try {
      await triage.mutateAsync({ issueId: item.id, action: "unsnooze" });
      await list.refetch({ cancelRefetch: false });
      toast.success(
        t(($) => $.page.triage.restoredToast),
        hasFuturePrev
          ? {
              action: {
                label: t(($) => $.page.triage.undo),
                onClick: () => {
                  void triage
                    .mutateAsync({
                      issueId: item.id,
                      action: "snooze",
                      snoozedUntil: prevUntil,
                      ...(prevNote ? { note: prevNote } : {}),
                    })
                    .then(
                      async () => {
                        await list.refetch({ cancelRefetch: false });
                      },
                      () => {
                        toast.error(t(($) => $.page.triage.snoozeFailed));
                      },
                    );
                },
              },
            }
          : undefined,
      );
    } catch {
      toast.error(t(($) => $.page.triage.unsnoozeFailed));
    } finally {
      setPendingIssueId((current) => (current === item.id ? null : current));
    }
  }

  async function handleToggleArchive(item: CollaborationWorkbenchItem) {
    if (!isCurrentView || pendingIssueId !== null) return;
    const nextArchived = effectiveFilter !== "archived";
    setPendingIssueId(item.id);
    try {
      await triage.mutateAsync({ issueId: item.id, action: "archive", archived: nextArchived });
      await list.refetch({ cancelRefetch: false });
      toast.success(
        nextArchived ? t(($) => $.page.triage.archivedToast) : t(($) => $.page.triage.unarchivedToast),
        {
          action: {
            label: t(($) => $.page.triage.undo),
            onClick: () => {
              void triage
                .mutateAsync({ issueId: item.id, action: "archive", archived: !nextArchived })
                .then(
                  async () => {
                    await list.refetch({ cancelRefetch: false });
                  },
                  () => {
                    toast.error(
                      nextArchived
                        ? t(($) => $.page.triage.unarchiveFailed)
                        : t(($) => $.page.triage.archiveFailed),
                    );
                  },
                );
            },
          },
        },
      );
    } catch {
      toast.error(
        nextArchived ? t(($) => $.page.triage.archiveFailed) : t(($) => $.page.triage.unarchiveFailed),
      );
    } finally {
      setPendingIssueId((current) => (current === item.id ? null : current));
    }
  }

  const renderListItem = (item: CollaborationWorkbenchItem) => (
    <WorkbenchListItem
      key={item.id}
      item={item}
      view={destination.view}
      selected={item.id === destination.issueId}
      isCurrentUserHandler={scope.userId !== "" && item.handler.user_id.toLowerCase() === scope.userId.toLowerCase()}
      labels={labels}
      triageActions={
        isCurrentView
          ? {
              filter: effectiveFilter,
              pending: pendingIssueId === item.id,
              snoozeOpen: snoozeTarget?.key === item.id,
              onTogglePin: (entry) => void handleTogglePin(entry),
              onSnooze: handleOpenSnooze,
              onUnsnooze: (entry) => void handleUnsnooze(entry),
              onToggleArchive: (entry) => void handleToggleArchive(entry),
            }
          : undefined
      }
    />
  );

  const emptyListMessage = !isCurrentView
    ? t(($) => $.page.emptyParticipating)
    : effectiveFilter === "snoozed"
      ? t(($) => $.page.triage.snoozedEmpty)
      : effectiveFilter === "archived"
        ? t(($) => $.page.triage.archivedEmpty)
        : t(($) => $.page.emptyCurrent);

  return <>
    {destination.view === "participating" && <CollaborationCreationEntry scope={scope} hideTrigger open={creationOpen} onOpenChange={setCreationOpen}
      returnFocus={welcomeAction} onDismiss={() => recoverFocus(() => welcomeAction.current, () => searchInput.current)} />}
    {showWelcome ? <CollaborationWelcome view={destination.view}
    emptyMessage={destination.view === "current" ? t(($) => $.page.emptyCurrent) : t(($) => $.page.emptyParticipating)}
    action={destination.view === "current"
      ? <AppLink ref={(node) => { welcomeAction.current = node; }} href={accountPath({ view: "participating" })} className={cn(buttonVariants(), "h-auto min-h-11 gap-2 whitespace-normal px-4")}>
        <UsersRound aria-hidden="true" className="size-4" />{t(($) => $.page.openParticipating)}
      </AppLink>
      : <Button ref={(node) => { welcomeAction.current = node; }} type="button" className="h-auto min-h-11 gap-2 whitespace-normal px-4" onClick={() => setCreationOpen(true)}><Plus aria-hidden="true" className="size-4" />{t(($) => $.creation.entry)}</Button>} />
    : <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(17rem,23rem)_minmax(0,1fr)]">
    <section aria-label={t(($) => $.page.list)} className={`${destination.issueId ? "hidden md:flex" : "flex"} min-h-0 min-w-0 flex-col border-r border-border bg-background`}>
      {/* Precision Dispatch Control Deck */}
      <div className="space-y-2.5 border-b border-border bg-app-shell/50 px-3 py-3 dark:bg-app-shell/40">
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
            <Input
              ref={searchInput}
              aria-label={t(($) => $.page.search)}
              placeholder={t(($) => $.page.search)}
              value={search}
              onChange={(event) => { setSearch(event.target.value); writeView("account-search", event.target.value); }}
              className="h-8 min-w-0 bg-surface pl-8 pr-8 text-label shadow-[0_1px_2px_rgb(15_23_42/0.03)] dark:bg-surface/80 pointer-coarse:min-h-11"
            />
            {search === "" ? (
              <kbd
                aria-hidden="true"
                className="pointer-events-none absolute right-2 inline-flex h-4 min-w-4 items-center justify-center rounded-sm border border-surface-border bg-app-shell px-1 font-mono text-micro font-medium text-muted-foreground"
              >
                /
              </kbd>
            ) : (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t(($) => $.page.clearSearch)}
                title={t(($) => $.page.clearSearch)}
                className="absolute right-1 shrink-0 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                onClick={() => {
                  setSearch("");
                  writeView("account-search", "");
                  searchInput.current?.focus();
                  recoverFocus(() => searchInput.current, () => welcomeAction.current);
                }}
              >
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            )}
          </div>
          <div className="relative shrink-0">
            <ArrowUpDown aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
            <select
              aria-label={t(($) => $.page.sort)}
              value={sort}
              onChange={(event) => { setSort(event.target.value); writeView("account-sort", event.target.value); }}
              className="h-8 max-w-full cursor-pointer appearance-none rounded-md border border-surface-border bg-surface pl-7 pr-6 text-caption font-medium text-foreground shadow-[0_1px_2px_rgb(15_23_42/0.03)] transition-colors duration-150 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-surface/80 pointer-coarse:min-h-11"
            >
              <option value="updated">{t(($) => $.page.updated)}</option>
              <option value="title">{t(($) => $.page.titleSort)}</option>
            </select>
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
          </div>
        </div>

        <WorkbenchStatusFilterBar
          totalCount={searchMatched.length}
          buckets={statusBuckets}
          activeCategory={statusFilter}
          onSelect={setStatusFilter}
          labels={labels}
        />

        {(total !== undefined || (searchTerm !== "" && list.hasNextPage)) && (
          <div className="space-y-1 text-caption text-muted-foreground">
            <div role="status" className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 tabular-nums">
              {total !== undefined && (
                <p className="font-mono text-micro font-medium text-muted-foreground">
                  {list.hasNextPage || rows.length !== total
                    ? t(($) => $.page.loadedCount, { loaded: rows.length, total })
                    : t(($) => $.page.count, { count: total })}
                </p>
              )}
              {total !== undefined && hasActiveFilter && (
                <p className="font-mono text-micro font-medium text-info-foreground dark:text-brand">
                  {t(($) => $.page.matchCount, { count: visible.length })}
                </p>
              )}
            </div>
            {searchTerm !== "" && list.hasNextPage && (
              <p className="text-micro text-muted-foreground">{t(($) => $.page.partialSearch)}</p>
            )}
          </div>
        )}
      </div>

      {isCurrentView && effectiveFilter !== "active" && (
        <button
          type="button"
          onClick={() => onTriageFilterChange("active")}
          aria-label={t(($) => $.page.triage.backToCurrent)}
          className="flex min-h-10 w-full shrink-0 items-center gap-1.5 border-b border-border px-3 py-2 text-left text-caption font-medium text-muted-foreground outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-11"
        >
          <ChevronLeft aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">
            {effectiveFilter === "snoozed" ? t(($) => $.page.triage.snoozedTitle) : t(($) => $.page.triage.archivedTitle)}
          </span>
          {total !== undefined && (
            <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
              {total}
            </span>
          )}
        </button>
      )}

      {/* Telemetry Task List */}
      <div ref={listRoot} data-tab-scroll-root="account-list" className="min-h-0 flex-1 overflow-y-auto px-2 py-2 pb-6">
        {list.isPending && (
          <div className="space-y-2 px-1 py-2">
            <p role="status" className="px-1 text-caption text-muted-foreground">{t(($) => $.page.loading)}</p>
            {[0, 1, 2, 3].map((slot) => (
              <div key={slot} aria-hidden="true" className="space-y-2 rounded-lg border border-border/70 bg-surface/60 p-2.5 motion-safe:animate-pulse">
                <div className="flex items-center justify-between gap-2">
                  <div className="h-3.5 w-24 rounded-sm bg-muted" />
                  <div className="h-3 w-10 rounded-sm bg-muted" />
                </div>
                <div className="h-4 w-5/6 rounded-sm bg-muted" />
                <div className="flex items-center justify-between gap-2">
                  <div className="h-3 w-28 rounded-sm bg-muted" />
                  <div className="h-3 w-14 rounded-sm bg-muted" />
                </div>
              </div>
            ))}
          </div>
        )}
        {list.error && <CollaborationQueryState error={list.error} retry={() => void list.refetch()} />}
        {list.isSuccess && !list.hasNextPage && rows.length === 0 && (
          <div className="space-y-2 rounded-lg border border-dashed border-surface-border bg-app-shell/40 px-3 py-6 text-body text-muted-foreground">
            <p>{emptyListMessage}</p>
            {isCurrentView && effectiveFilter === "active" && (
              <AppLink
                href={accountPath({ ...destination, view: "participating" })}
                className="inline-flex min-h-11 items-center rounded-md text-label font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t(($) => $.page.openParticipating)}
              </AppLink>
            )}
          </div>
        )}
        {list.isSuccess && rows.length > 0 && visible.length === 0 && (
          <div className="space-y-2 rounded-lg border border-dashed border-surface-border bg-app-shell/40 px-3 py-6 text-caption text-muted-foreground">
            <p>{t(($) => $.page.noMatches)}</p>
            {statusFilter !== "all" && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setStatusFilter("all")}
              >
                {t(($) => $.page.clearStatusFilter)}
              </Button>
            )}
          </div>
        )}
        {visible.length > 0 && (
          pinnedItems.length > 0 ? (
            <div className="space-y-1">
              <div>
                <InboxSectionHeading
                  source="collaboration"
                  section="pinned"
                  label={inboxT(($) => $.pin.pinned)}
                  count={pinnedItems.length}
                  collapsed={pinnedCollapsed}
                  onCollapsedChange={setPinnedCollapsed}
                />
                {!pinnedCollapsed && (
                  <ul className="space-y-1">
                    {pinnedItems.map(renderListItem)}
                  </ul>
                )}
              </div>
              {unpinnedItems.length > 0 && (
                <div>
                  <InboxSectionHeading
                    source="collaboration"
                    section="other"
                    label={t(($) => $.page.triage.otherHeading)}
                    count={unpinnedItems.length}
                    collapsed={otherCollapsed}
                    onCollapsedChange={setOtherCollapsed}
                  />
                  {!otherCollapsed && (
                    <ul className="space-y-1">
                      {unpinnedItems.map(renderListItem)}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ) : (
            <ul className="space-y-1">
              {visible.map(renderListItem)}
            </ul>
          )
        )}
        {list.hasNextPage && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3 h-auto min-h-8 w-full whitespace-normal bg-surface text-caption font-medium pointer-coarse:min-h-11"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? t(($) => $.page.loading) : t(($) => $.page.more)}
          </Button>
        )}
      </div>

      {isCurrentView && effectiveFilter === "active" && (snoozedCount > 0 || archivedCount > 0) && (
        <div className="flex shrink-0 flex-col gap-1 border-t border-border bg-background px-2 py-2">
          {snoozedCount > 0 && (
            <button
              type="button"
              data-collaboration-snoozed-entry=""
              onClick={() => onTriageFilterChange("snoozed")}
              aria-label={`${t(($) => $.page.triage.snoozedTitle)} ${snoozedCount}`}
              className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-caption text-muted-foreground outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:h-11"
            >
              <span className="flex size-6 shrink-0 items-center justify-center">
                <Clock aria-hidden="true" className="size-4" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {t(($) => $.page.triage.snoozedTitle)}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {snoozedCount}
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-faint-foreground" />
            </button>
          )}
          {archivedCount > 0 && (
            <button
              type="button"
              data-collaboration-archived-entry=""
              onClick={() => onTriageFilterChange("archived")}
              aria-label={`${t(($) => $.page.triage.archivedTitle)} ${archivedCount}`}
              className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-caption text-muted-foreground outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:h-11"
            >
              <span className="flex size-6 shrink-0 items-center justify-center">
                <Archive aria-hidden="true" className="size-4" />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {t(($) => $.page.triage.archivedTitle)}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {archivedCount}
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-faint-foreground" />
            </button>
          )}
        </div>
      )}

      {/* Compact Telemetry Footer */}
      {total !== undefined && rows.length > 0 && (
        <div className="flex shrink-0 items-center justify-between border-t border-border bg-app-shell/40 px-3 py-1.5 font-mono text-micro tabular-nums text-muted-foreground dark:bg-app-shell/30">
          <span>{destination.view === "current" ? t(($) => $.page.current) : t(($) => $.page.participating)}</span>
          <span>{rows.length} / {total}</span>
        </div>
      )}
    </section>
    {/* This root restores an explicit offset; late query banners must not re-anchor it. */}
    <section ref={restoreDetail} data-tab-scroll-root="account-detail" aria-label={t(($) => $.detail.title)} className={`${destination.issueId ? "flex" : "hidden md:flex"} min-h-0 min-w-0 flex-col overflow-y-auto [overflow-anchor:none] px-4 pb-10 md:px-8`}>
      {destination.issueId ? <>
        <AppLink className="mb-4 inline-flex min-h-11 items-center self-start text-body text-muted-foreground hover:text-foreground md:hidden" href={accountPath({ view: destination.view })}>{t(($) => $.page.back)}</AppLink>
        {selectedOutside && <div className="mb-6 space-y-2 text-caption text-muted-foreground"><p role="status">{t(($) => $.page.filteredOut)}</p>{destination.view === "current" && <AppLink className="underline underline-offset-4" href={accountPath({ ...destination, view: "participating" })}>{t(($) => $.page.openParticipating)}</AppLink>}</div>}
        <CollaborationDetail key={`${scope.apiScope}:${scope.userId}:${destination.issueId}`} scope={scope} destination={destination} />
      </> : <p className="m-auto max-w-prose py-16 text-body text-muted-foreground">{t(($) => $.page.select)}</p>}
    </section>
  </div>}
    {isCurrentView && (
      <InboxSnoozePicker
        target={snoozeTarget}
        busy={pendingIssueId !== null}
        hint={t(($) => $.page.triage.snoozeHint)}
        onClose={() => setSnoozeTarget(null)}
        onSave={handleSaveSnooze}
        onRefresh={handleRefreshSnooze}
      />
    )}
  </>;
}
