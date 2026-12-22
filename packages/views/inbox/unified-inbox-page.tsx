"use client";

import { PageLoading } from "../common/page-loading";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isCancelledError, useInfiniteQuery, useQuery, useQueryClient, type FetchQueryOptions, type QueryKey } from "@tanstack/react-query";
import { ChevronDown, Inbox, RefreshCw } from "lucide-react";
import { ApiError } from "@multica/core/api";
import { useScopeHistoryStore, navigationScope } from "@multica/core/navigation";
import { accountRouteKey, inboxPath, parseAccountPath, WorkspaceScopeProvider, type AccountInboxDestination } from "@multica/core/paths";
import { useWorkspaceList } from "@multica/core/workspace";
import {
  archivedInboxListOptions, cancelInboxEntryIntent, commitInboxEntryIntent, createInboxEntryIntent,
  deduplicateArchivedInboxItems, deduplicateInboxItems, deduplicateSnoozedInboxItems,
  INBOX_ENTRY_STALE_TIME_MS, inboxEntryOptions, inboxListOptions, inboxUnreadSummaryOptions,
  isInboxEntryIntentCurrent, recomputeInboxEntryIntent, resolveInboxEntry, snoozedInboxListOptions,
  useWorkspaceInboxRealtime, type InboxEntryIntent,
} from "@multica/core/inbox";
import type { InboxItem } from "@multica/core/types";
import {
  collaborationIssueOptions, collaborationNotificationAnchorOptions, collaborationNotificationsOptions,
  useCollaborationScope,
} from "@multica/core/collaboration";
import { useCollaborationRealtime } from "@multica/core/realtime";
import { Button } from "@multica/ui/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { cn } from "@multica/ui/lib/utils";
import { FloatingChat } from "../chat/floating-chat";
import { CollaborationNotificationsPage } from "../collaboration/notifications-page";
import { PageGuideEntry } from "../help/page-guide-entry";
import { useT } from "../i18n";
import { PageHeader } from "../layout/page-header";
import { ModalRegistry } from "../modals/registry";
import { currentPath, useNavigation } from "../navigation";
import { useScrollRestorationAdapter } from "../platform/scroll-restoration";
import { SelectionActionHost } from "../selection-actions/selection-action-host";
import { InboxPage } from "./components/inbox-page";
import { InboxResolving } from "./components/inbox-resolving";
import { UnifiedActionableView } from "./components/unified-actionable-view";

class EntryTargetChanged extends Error {}

/** One account host; server snapshots never become navigation subscriptions. */
export function UnifiedInboxPage({ destination }: { destination: AccountInboxDestination }) {
  const scope = useCollaborationScope();
  return <InboxSession key={`${scope.apiScope}:${scope.userId}`} destination={destination} />;
}

function InboxSession({ destination }: { destination: AccountInboxDestination }) {
  const { t } = useT("inbox");
  const scope = useCollaborationScope();
  const client = useQueryClient();
  const navigation = useNavigation();
  const restoration = useScrollRestorationAdapter();
  const path = currentPath(navigation);
  const owner = JSON.stringify([scope.apiScope, scope.userId]);
  const directory = useWorkspaceList({ enabled: scope.userId !== "" });
  const history = useScopeHistoryStore();
  const memory = history.inboxOwner === owner ? history.inboxPaths : {};
  const recentPath = history.inboxOwner === owner ? history.recentInboxPath : null;
  const recent = recentPath ? parseAccountPath(recentPath) : null;
  const previousWorkspacePath = history.workspacePath;
  const rememberedSlug = previousWorkspacePath ? navigationScope(previousWorkspacePath)?.slug : undefined;
  const rememberedWorkspaceId = history.inboxOwner === owner ? history.inboxWorkspaceId : null;
  const workspace = destination.workspaceId
    ? directory.workspaces.find((item) => item.id === destination.workspaceId)
    : directory.workspaces.find((item) => item.id === rememberedWorkspaceId) ??
      directory.workspaces.find((item) => item.slug === rememberedSlug) ?? directory.workspaces[0];
  const workspaceId = workspace?.id ?? null;
  const invalidWorkspace = directory.ready && destination.workspaceId !== null && !workspace;
  const selectedSource = destination.source;
  const entry = useQuery({ ...inboxEntryOptions(client, scope, workspaceId), enabled: scope.userId !== "" && !invalidWorkspace });
  const ordinary = useQuery({ ...inboxListOptions(workspaceId ?? ""), enabled: workspaceId !== null && !invalidWorkspace && selectedSource !== "collaboration" && selectedSource !== "actionable" });
  const collaboration = useInfiniteQuery({ ...collaborationNotificationsOptions(client, scope), enabled: scope.userId !== "" && entry.isError });
  const workspaceDenied = ordinary.error instanceof ApiError && [401, 403, 404].includes(ordinary.error.status);
  const showWorkspaceSelector = selectedSource !== "collaboration" && selectedSource !== "actionable" && directory.workspaces.length > 0 && (directory.workspaces.length > 1 || invalidWorkspace || workspaceDenied);
  const summaries = useQuery({ ...inboxUnreadSummaryOptions(workspaceId ?? undefined), enabled: workspaceId !== null && showWorkspaceSelector });
  const manualWorkspace = workspaceDenied ? directory.workspaces.find((item) => item.id !== workspaceId) : workspace ?? directory.workspaces[0];
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"resolving" | "unavailable" | "changed" | null>(null);
  const [bypassPath, setBypassPath] = useState<string | null>(null);
  const intent = useRef<InboxEntryIntent | null>(null);
  const manualNavigationKey = useRef<string | null>(null);
  const context = {
    apiScope: scope.apiScope, userId: scope.userId, workspaceId,
    navigationKey: `${navigation.viewInstanceKey ?? ""}:${navigation.navigationKey ?? 0}:${path}`,
  };
  const latest = useRef(context);
  latest.current = context;
  const route = useRef(navigation);
  route.current = navigation;
  const routeAttempt = useRef({ key: context.navigationKey, attempt: navigation.getNavigationAttemptKey?.() });
  if (routeAttempt.current.key !== context.navigationKey) {
    routeAttempt.current = { key: context.navigationKey, attempt: navigation.getNavigationAttemptKey?.() };
  }
  const isRestore = navigation.isHistoryTraversal === true || navigation.isScopeResume === true;
  const auto = destination.source === null;

  useEffect(() => { useScopeHistoryStore.getState().recordInbox(owner, path); }, [owner, path]);

  useEffect(() => {
    const navigationAttempt = routeAttempt.current.attempt;
    if (!auto || !directory.ready || invalidWorkspace || route.current.getNavigationAttemptKey?.() !== navigationAttempt) return;
    const current = createInboxEntryIntent(latest.current);
    intent.current = current;
    setStatus("resolving");
    const stillCurrent = () => isInboxEntryIntentCurrent(current, latest.current) && route.current.getNavigationAttemptKey?.() === navigationAttempt;

    async function readPending<T>(queryKey: QueryKey, pending: Promise<T>): Promise<T> {
      const cache = client.getQueryCache();
      const query = cache.find<unknown, Error, T>({ queryKey, exact: true });
      let seen = query?.promise;
      for (;;) {
        try { return await pending; } catch (error) {
          // Invalidation can replace a joined fetch. Follow only that same
          // query's existing replacement; never restart a cancelled read.
          if (!isCancelledError(error) || !stillCurrent() || !query || cache.get(query.queryHash) !== query ||
            query.state.fetchStatus !== "fetching" || !query.promise || query.promise === seen) throw error;
          seen = query.promise;
          pending = seen;
        }
      }
    }
    function readQuery<T, TKey extends QueryKey>(options: FetchQueryOptions<T, Error, T, TKey>): Promise<T> {
      return readPending(options.queryKey, client.fetchQuery(options));
    }

    async function prepare(target: AccountInboxDestination, unread: boolean): Promise<AccountInboxDestination> {
      async function prepareWorkspaceList<TKey extends QueryKey>(
        listOptions: FetchQueryOptions<InboxItem[], Error, InboxItem[], TKey>,
        dedupe: (items: InboxItem[]) => InboxItem[],
        target: AccountInboxDestination,
        unread: boolean,
      ): Promise<AccountInboxDestination> {
        const matches = (items: InboxItem[]) => {
          const item = dedupe(items).find((row) => target.itemId ? row.id === target.itemId : row.issue_id === target.issueId);
          return Boolean(item && (!unread || !item.read));
        };
        const before = client.getQueryState(listOptions.queryKey)?.dataUpdatedAt ?? 0;
        const existing = await readQuery({ ...listOptions, staleTime: INBOX_ENTRY_STALE_TIME_MS });
        if (matches(existing)) return target;
        const after = client.getQueryState(listOptions.queryKey)?.dataUpdatedAt ?? 0;
        if (after === before) {
          const refreshed = await readQuery({ ...listOptions, staleTime: 0 });
          if (matches(refreshed)) return target;
        }
        throw new EntryTargetChanged();
      }
      if (target.source === "workspace" && target.workspaceId && (target.itemId || target.issueId)) {
        const ws = target.workspaceId;
        const filter = target.inboxFilter;
        if (filter === "archived") return prepareWorkspaceList(archivedInboxListOptions(ws), deduplicateArchivedInboxItems, target, unread);
        if (filter === "snoozed") return prepareWorkspaceList(snoozedInboxListOptions(ws), deduplicateSnoozedInboxItems, target, unread);
        return prepareWorkspaceList(inboxListOptions(ws), deduplicateInboxItems, target, unread);
      }
      if (target.source === "collaboration" && target.notificationId) {
        const view = target.inboxFilter === "all" || target.inboxFilter === "archived" || target.inboxFilter === "snoozed" ? target.inboxFilter : "unread";
        if (target.windowPosition) {
          const options = collaborationNotificationsOptions(client, scope, view, target.windowPosition);
          await readPending(options.queryKey, client.fetchInfiniteQuery(options));
          if (target.issueId) await readQuery(collaborationIssueOptions(client, scope, target.issueId));
          return target;
        }
        const window = await readQuery(collaborationNotificationAnchorOptions(client, scope, view, target.notificationId));
        const item = window.items.find((row) => row.id === target.notificationId);
        if (!item || unread && item.read_at !== null || target.issueId && (!item.can_open || item.issue_id !== target.issueId)) throw new EntryTargetChanged();
        client.setQueryData(collaborationNotificationsOptions(client, scope, view, window.position_cursor).queryKey, { pages: [window], pageParams: [undefined] });
        return { ...target, windowPosition: window.position_cursor };
      }
      return target;
    }

    async function open() {
      // History restores coordinates, including an empty list, without comparing unread.
      if (isRestore) {
        const fallback = recent?.view === "inbox" && recent.source && (recent.source === "actionable" || recent.source === "collaboration" || recent.workspaceId === workspaceId)
          ? recent : { source: workspaceId ? "workspace" as const : "collaboration" as const, workspaceId, inboxFilter: "all" as const };
        if (stillCurrent() && commitInboxEntryIntent(current, latest.current)) route.current.replace(inboxPath(fallback));
        return;
      }
      while (stillCurrent()) {
        try {
          const snapshot = await readQuery(inboxEntryOptions(client, scope, workspaceId));
          if (!stillCurrent()) return;
          let validRecent: AccountInboxDestination | null = null;
          if (!snapshot.workspace.oldest_unread && !snapshot.collaboration.oldest_unread && recent?.view === "inbox" && recent.source &&
            (recent.source === "collaboration" || recent.workspaceId === workspaceId)) {
            try { validRecent = await prepare(recent, false); } catch (error) {
              if (isCancelledError(error)) throw error;
              // An invalid remembered selection falls back to the current snapshot.
            }
          }
          const resolution = resolveInboxEntry(snapshot, { workspaceId, recent: validRecent ?? (recent?.view === "inbox" ? recent : null), isRecentSelectionValid: () => validRecent !== null });
          const target = await prepare(resolution.destination, resolution.reason.endsWith("unread"));
          if (!stillCurrent() || !commitInboxEntryIntent(current, latest.current)) return;
          const next = inboxPath(target);
          if (resolution.bypassFilters) {
            setBypassPath(next);
            restoration?.setViewState?.("inbox-bypass-filters", "true", accountRouteKey(next) ?? next);
          }
          setStatus(null);
          route.current.replace(next);
          return;
        } catch (error) {
          if (!stillCurrent()) return;
          const changed = error instanceof EntryTargetChanged || error instanceof ApiError && [403, 404, 409, 410].includes(error.status);
          if (changed && recomputeInboxEntryIntent(current, latest.current)) continue;
          cancelInboxEntryIntent(current);
          setStatus(changed ? "changed" : "unavailable");
          return;
        }
      }
    }
    void open();
    return () => cancelInboxEntryIntent(current);
    // Counts, cache refreshes and source memory are deliberately not entry triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, path, context.navigationKey, scope.apiScope, scope.userId, workspaceId, directory.ready, invalidWorkspace, attempt]);

  function cancel() {
    if (intent.current) cancelInboxEntryIntent(intent.current);
    manualNavigationKey.current = latest.current.navigationKey;
    setStatus(null);
  }
  function cancelAutomaticEntry(target: EventTarget | null) {
    if (!auto || !intent.current || !(target instanceof Element) || !target.closest('a[href], button, select, input, [role="button"], [role="tab"], [role="listitem"]')) return;
    cancelInboxEntryIntent(intent.current);
    setStatus("changed");
  }
  function switchSource(source: "actionable" | "workspace" | "collaboration", mode: "push" | "replace" = "push") {
    cancel();
    if (source === "actionable") {
      const target = inboxPath({ source: "actionable" });
      if (mode === "replace") route.current.replace(target);
      else route.current.push(target);
      return;
    }
    const selectedWorkspaceId = source === "workspace" ? manualWorkspace?.id ?? null : null;
    const remembered = memory[source === "workspace" ? `workspace:${selectedWorkspaceId}` : "collaboration"];
    const target = remembered ?? inboxPath({ source, workspaceId: selectedWorkspaceId, inboxFilter: source === "workspace" ? "all" : "unread" });
    if (mode === "replace") route.current.replace(target);
    else route.current.push(target);
  }
  function switchToAll(mode: "push" | "replace" = "push") {
    const preferred = manualWorkspace ? "workspace" : "collaboration";
    switchSource(preferred, mode);
  }
  const counts = entry.isError ? undefined : entry.data;
  const actionRequiredCount = counts?.account?.action_required_count;
  const workspaceCount = directory.ready && workspace && !ordinary.isError ? counts?.workspace.unread_count ?? (ordinary.data ? deduplicateInboxItems(ordinary.data).filter((item) => !item.read).length : undefined) : undefined;
  const collaborationCount = counts?.collaboration.unread_count ?? (!collaboration.isError ? collaboration.data?.pages[0]?.unread_count : undefined);
  const allUnreadCount = counts?.account?.unread_count
    ?? (workspaceCount !== undefined && collaborationCount !== undefined ? workspaceCount + collaborationCount : undefined);
  const bypass = bypassPath === path || restoration?.getViewState?.("inbox-bypass-filters") === "true";
  const workspaceError = directory.unavailable ? "workspace_failed" : invalidWorkspace || workspaceDenied ? "workspace_unavailable" : directory.ready && !workspace ? "no_workspace" : null;
  const entryStatus = directory.unavailable || invalidWorkspace ? "unavailable" : status ?? "resolving";
  function retry() { cancel(); manualNavigationKey.current = null; void directory.refetch(); setAttempt((value) => value + 1); }

  const hasActionablePanel = selectedSource === "actionable";
  const hasWorkspacePanel = selectedSource === "workspace" && Boolean(workspace) && !workspaceDenied;
  const hasCollaborationPanel = selectedSource === "collaboration";
  const hasEmbeddedPanel = hasActionablePanel || hasWorkspacePanel || hasCollaborationPanel;
  const showSingleWorkspaceLabel = selectedSource !== "collaboration" && selectedSource !== "actionable" && !showWorkspaceSelector && Boolean(workspace);
  const showScopeBar = selectedSource !== "actionable" && (selectedSource === "collaboration" || showWorkspaceSelector || showSingleWorkspaceLabel || Boolean(workspaceError) || directory.unavailable);
  const topTab: "actionable" | "all" | null = selectedSource === "actionable" ? "actionable" : selectedSource ? "all" : null;

  const renderInboxHeader = (headerActions?: ReactNode, refresh?: { onRefresh: () => void; isFetching: boolean }, workspaceRefreshing = false) => (
    <div className={cn("shrink-0", !hasEmbeddedPanel && "border-b")}>
      <PageHeader>
        <Inbox aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <h1 className="min-w-0 truncate text-body font-semibold">{t(($) => $.page.title)}</h1>
          <PageGuideEntry
            compactMode="container"
            context={{ id: "inbox", variant: destination.inboxFilter === "archived" || destination.inboxFilter === "snoozed" ? destination.inboxFilter : "inbox" }}
          />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {headerActions}
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            aria-label={t(($) => $.unified.retry)}
            title={t(($) => $.unified.retry)}
            disabled={entry.isFetching || refresh?.isFetching}
            onClick={() => {
              if (auto) retry();
              else {
                void entry.refetch();
                refresh?.onRefresh();
              }
            }}
          >
            {!auto && (entry.isRefetching || refresh?.isFetching || workspaceRefreshing) ? (
              <PageLoading compact>
                <RefreshCw aria-hidden className="size-3.5 motion-safe:animate-spin" />
              </PageLoading>
            ) : (
              <RefreshCw aria-hidden className={cn("size-3.5", (entry.isFetching || refresh?.isFetching) && "motion-safe:animate-spin")} />
            )}
          </Button>
        </div>
      </PageHeader>
      <div className="space-y-2 px-3 pt-2.5 pb-2">
        <div role="tablist" aria-label={t(($) => $.unified.views)} className="grid h-8 w-full grid-cols-2 rounded-lg bg-muted p-0.5 text-muted-foreground">
          <button
            type="button"
            role="tab"
            aria-selected={topTab === "actionable"}
            data-active={topTab === "actionable" ? "" : undefined}
            onClick={() => switchSource("actionable")}
            className={cn(
              "group/inbox-tab inline-flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 text-caption transition-colors @[280px]/inbox:gap-1.5 @[280px]/inbox:px-2 pointer-coarse:min-h-9",
              "hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              "data-active:bg-background data-active:font-semibold data-active:text-foreground data-active:shadow-xs",
            )}
          >
            <span className="truncate">{t(($) => $.unified.actionable)}</span>
            {actionRequiredCount !== undefined && (
              <span
                data-inbox-tab-badge="action-required"
                className={cn(
                  "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 font-semibold text-micro leading-none tabular-nums transition-colors",
                  actionRequiredCount > 0
                    ? "bg-brand/10 text-brand ring-1 ring-inset ring-brand/15 dark:bg-brand/15 dark:ring-brand/25 group-data-active/inbox-tab:bg-surface group-data-active/inbox-tab:ring-brand/20 group-data-active/inbox-tab:shadow-2xs dark:group-data-active/inbox-tab:bg-surface dark:group-data-active/inbox-tab:ring-brand/35"
                    : "bg-background/70 font-medium text-muted-foreground ring-1 ring-inset ring-border/60",
                )}
              >
                {actionRequiredCount > 99 ? "99+" : actionRequiredCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={topTab === "all"}
            data-active={topTab === "all" ? "" : undefined}
            onClick={() => { if (topTab !== "all") switchToAll(); }}
            className={cn(
              "inline-flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 text-caption transition-colors @[280px]/inbox:gap-1.5 @[280px]/inbox:px-2 pointer-coarse:min-h-9",
              "hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              "data-active:bg-background data-active:font-semibold data-active:text-foreground data-active:shadow-xs",
            )}
          >
            <span className="truncate">{t(($) => $.unified.all)}</span>
            {allUnreadCount !== undefined && allUnreadCount > 0 && (
              <span className="shrink-0 rounded bg-background/70 px-1 text-caption tabular-nums text-muted-foreground">
                {allUnreadCount > 99 ? "99+" : allUnreadCount}
              </span>
            )}
          </button>
        </div>
        {selectedSource !== "actionable" && (
          <TabsList aria-label={t(($) => $.unified.sources)} className="grid h-8 w-full grid-cols-2">
            {(["workspace", "collaboration"] as const).map((source) => {
              const count = source === "workspace" ? workspaceCount : collaborationCount;
              return <TabsTrigger key={source} value={source} disabled={source === "workspace" && !manualWorkspace} className="min-w-0 gap-1 px-1.5 text-caption data-active:font-semibold @[280px]/inbox:gap-1.5 @[280px]/inbox:px-2 pointer-coarse:min-h-9">
                <span className="truncate">{t(($) => $.unified[source])}</span>
                <span className="shrink-0 rounded bg-background/70 px-1 text-caption tabular-nums text-muted-foreground" aria-label={count === undefined ? t(($) => $.unified.unknown) : undefined}>{count ?? "—"}</span>
              </TabsTrigger>;
            })}
          </TabsList>
        )}
        {showScopeBar && <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
          {selectedSource === "collaboration" ? <p className="leading-snug">{t(($) => $.unified.scope)}</p>
            : showWorkspaceSelector ? <div className="relative w-full min-w-0">
              <select aria-label={t(($) => $.unified.choose_workspace)} value={invalidWorkspace || workspaceDenied ? "" : workspaceId ?? ""} className="h-7 w-full min-w-0 appearance-none truncate rounded-md border border-border bg-muted/40 pl-2.5 pr-7 text-caption font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:min-h-9" onChange={(event) => {
                cancel(); const ws = event.target.value; navigation.push(memory[`workspace:${ws}`] ?? inboxPath({ source: "workspace", workspaceId: ws, inboxFilter: "all" }));
              }}><option value="" disabled>{t(($) => $.unified.choose_workspace)}</option>{directory.workspaces.map((item) => {
                const count = item.id === workspaceId && workspaceCount !== undefined
                  ? workspaceCount
                  : (summaries.data?.find((summary) => summary.workspace_id === item.id)?.count ?? 0);
                const suffix = count > 0 ? ` · ${count > 99 ? "99+" : count}` : "";
                return <option key={item.id} value={item.id} disabled={workspaceDenied && item.id === workspaceId}>{item.name}{suffix}</option>;
              })}</select>
              <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            </div>
            : showSingleWorkspaceLabel && workspace ? <p className="truncate font-medium text-foreground">{workspace.name}</p> : null}
          {workspaceError && <p role="status" className="leading-snug">{t(($) => $.unified[workspaceError])}</p>}
          {directory.unavailable && <Button variant="link" size="sm" className="h-auto px-0 text-caption" onClick={retry}>{t(($) => $.unified.retry)}</Button>}
        </div>}
      </div>
    </div>
  );
  const inboxHeader = renderInboxHeader();

  return <main className="@container/inbox flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
    onPointerDownCapture={(event) => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) cancelAutomaticEntry(event.target); }}
    onKeyDownCapture={(event) => { if (event.key === "Enter" || event.key === " ") cancelAutomaticEntry(event.target); }}>
    <Tabs value={selectedSource} onValueChange={(value) => { if (value === "workspace" && manualWorkspace || value === "collaboration") switchSource(value); }} className="flex min-h-0 flex-1 flex-col gap-0">
      {!hasEmbeddedPanel && inboxHeader}
      {auto && (entryStatus === "resolving" ? <InboxResolving /> : (
        <div role="status" className="space-y-3 px-4 py-8 text-body text-muted-foreground">
          <p>{t(($) => $.unified[entryStatus])}</p>
          {(status === "unavailable" || status === "changed") && <Button variant="outline" onClick={retry}>{t(($) => $.unified.retry)}</Button>}
        </div>
      ))}
      <TabsContent value="actionable" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {hasActionablePanel && (
          <UnifiedActionableView
            destination={destination}
            renderHeader={(actions, refresh) => renderInboxHeader(actions, refresh)}
            onBrowseAll={() => switchToAll("push")}
            onFallbackToAll={() => switchToAll("replace")}
          />
        )}
      </TabsContent>
      <TabsContent value="workspace" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {selectedSource === "workspace" && !workspace && !directory.ready && !directory.unavailable && <PageLoading />}
        {hasWorkspacePanel && workspace && <WorkspaceScopeProvider key={`${owner}:${workspace.id}`} scope={{ id: workspace.id, slug: workspace.slug }}>
          <WorkspaceRealtime workspaceId={workspace.id} />
          <InboxPage destination={destination} workspaceScope={{ id: workspace.id, slug: workspace.slug }} renderHeader={(actions, refreshing) => renderInboxHeader(actions, undefined, refreshing)} bypassFilters={bypass} onRestoreFilters={() => {
            setBypassPath(null); restoration?.setViewState?.("inbox-bypass-filters", undefined);
          }} />
          <ModalRegistry workspaceOnly />
          <SelectionActionHost />
          <FloatingChat />
        </WorkspaceScopeProvider>}
      </TabsContent>
      <TabsContent value="collaboration" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {hasCollaborationPanel && <CollaborationNotificationsPage destination={destination} embedded renderHeader={renderInboxHeader}
          isAnchorCommitAllowed={() => manualNavigationKey.current !== latest.current.navigationKey && route.current.getNavigationAttemptKey?.() === routeAttempt.current.attempt} />}
      </TabsContent>
    </Tabs>
  </main>;
}

function WorkspaceRealtime({ workspaceId }: { workspaceId: string }) {
  const scope = useCollaborationScope();
  useCollaborationRealtime(scope, null);
  useWorkspaceInboxRealtime(workspaceId);
  return null;
}
