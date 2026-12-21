"use client";

import { PageLoading } from "../../common/page-loading";
import { FailureSummary, FailureDetails } from "../../common/task-failure";
import type { ReactNode } from "react";

import { PageGuideEntry, PageGuideHost, usePageGuideController } from "../../help/page-guide-entry";
import {
  useState,
  useEffect,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
} from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { resolveInboxAttention, resolveInboxStatusCategory, splitInboxAttention, type InboxAttention } from "@multica/core/inbox";
import { ApiError, errorCode } from "@multica/core/api";
import { inboxPath, type AccountInboxDestination, type InboxFilter, useWorkspacePaths } from "@multica/core/paths";
import { useModalStore } from "@multica/core/modals";
import {
  getShortcut,
  isEditableShortcutTarget,
  isPortalLayerShortcutTarget,
  shortcutMatchesEvent,
} from "@multica/core/shortcuts";
import { isImeComposing } from "@multica/core/utils";
import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import {
  inboxListOptions,
  archivedInboxListOptions,
  snoozedInboxListOptions,
  deduplicateInboxItems,
  deduplicateArchivedInboxItems,
  deduplicateSnoozedInboxItems,
  useInboxUnreadCount,
  inboxGroupKey,
  isInboxItemPinned,
  sortInboxItemsByActivity,
  sortPinnedInboxItems,
} from "@multica/core/inbox/queries";
import {
  useMarkInboxRead,
  useMarkInboxUnread,
  useArchiveInbox,
  useUnarchiveInbox,
  useMarkAllInboxRead,
  useInboxBatchArchive,
  useRetrySourceContextQuickCreate,
  useSnoozeInboxItem,
  useUnsnoozeInboxItem,
  useUndoInboxSnooze,
  useSetInboxPin,
} from "@multica/core/inbox/mutations";
import {
  filterInboxItems,
  EMPTY_INBOX_FILTERS,
  inboxFiltersForPrioritySupport,
  inboxFilterCount,
  inboxPriorityFilterSupport,
  useInboxFilters,
  useInboxFilterStore,
} from "@multica/core/inbox/filter-store";

import { IssueDetail, issueHighlightMementoKey } from "../../issues/components";
import { useViewStateWriter } from "../../platform";
import { ErrorBoundary } from "@multica/ui/components/common/error-boundary";
import { useNavigation, useReportNavigating } from "../../navigation";
import { toast } from "sonner";
import {
  AlertCircle,
  MoreHorizontal,
  Inbox,
  CheckCheck,
  Archive,
  ArchiveRestore,
  BookCheck,
  ChevronLeft,
  ListChecks,
  ArrowLeft,
  BellRing,
  Clock,
} from "lucide-react";
import type { InboxItem, InboxSnoozeReceipt } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@multica/ui/components/ui/resizable";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@multica/ui/components/ui/dropdown-menu";
import { useIsCompact } from "@multica/ui/hooks/use-mobile";
import { cn } from "@multica/ui/lib/utils";
import { PAGE_GUTTER, PageHeader } from "../../layout/page-header";
import { CollectionPageState } from "../../layout/collection-page";
import { useTimeAgo } from "./inbox-list-item";
import { InboxList } from "./inbox-list";
import { InboxWelcome } from "./inbox-welcome";
import { InboxFilterMenu } from "./inbox-filter-menu";
import { InboxContextMenuProvider } from "./inbox-context-menu";
import { ARCHIVED_VIEW_PARAM, SNOOZED_VIEW_PARAM, type InboxView } from "./inbox-view";
import { InboxSnoozePicker, type InboxSnoozeTarget } from "./inbox-snooze-picker";
import {
  InboxDecisionBanner,
  InboxApprovalDetail,
  hasActiveInboxDecisionGate,
} from "./inbox-decision-banner";
import { formatInboxReminderTime } from "./inbox-reminder-time";
import { useTypeLabels } from "./inbox-detail-label";
import {
  getInboxDisplayTitle,
  getInboxDestination,
  isQuickCreateOutcome,
  resolveDetailItem,
} from "./inbox-display";
import { useT } from "../../i18n";
import { useIssueLimitUpgradePrompt } from "../../modals/use-issue-limit-upgrade-prompt";

export interface InboxPageProps {
  destination?: AccountInboxDestination;
  workspaceScope?: { id: string; slug: string };
  headerSlot?: ReactNode;
  renderHeader?: (actions: ReactNode, refreshing: boolean) => ReactNode;
  bypassFilters?: boolean;
  onRestoreFilters?: () => void;
}

export function InboxPage({ destination, workspaceScope, headerSlot, renderHeader, bypassFilters = false, onRestoreFilters }: InboxPageProps = {}) {
  const embedded = destination !== undefined;
  const pageGuide = usePageGuideController();
  const { t, i18n } = useT("inbox");
  const showIssueLimitUpgradePrompt = useIssueLimitUpgradePrompt();
  const { searchParams, replace, push } = useNavigation();
  const urlIssue = destination ? destination.issueId ?? destination.itemId ?? "" : searchParams.get("issue") ?? "";
  const routeView = destination?.inboxFilter ?? searchParams.get("view");
  const urlView: InboxView =
    routeView === ARCHIVED_VIEW_PARAM ? "archived"
      : routeView === SNOOZED_VIEW_PARAM ? "snoozed" : "inbox";
  const wsPaths = useWorkspacePaths();

  const [selectedKey, setSelectedKeyState] = useState(() => urlIssue);
  const [view, setViewState] = useState<InboxView>(() => urlView);
  const selectedKeyRef = useRef(selectedKey);
  const viewRef = useRef(view);
  const [pendingRemovalKey, setPendingRemovalKey] = useState<string | null>(null);
  const [snoozeTarget, setSnoozeTarget] = useState<InboxSnoozeTarget | null>(null);
  const [pinsCollapsed, setPinsCollapsed] = useState(false);
  const [actionRequiredCollapsed, setActionRequiredCollapsed] = useState(false);
  const [waitingCollapsed, setWaitingCollapsed] = useState(false);
  const [otherCollapsed, setOtherCollapsed] = useState(false);
  const [pendingPins, setPendingPins] = useState<ReadonlySet<string>>(() => new Set());
  const pendingPinsRef = useRef(new Set<string>());
  const snoozeTargetRef = useRef<InboxSnoozeTarget | null>(null);

  // Sync from URL when searchParams change (e.g. navigation)
  useEffect(() => {
    selectedKeyRef.current = urlIssue;
    setSelectedKeyState(urlIssue);
  }, [urlIssue]);
  useEffect(() => {
    viewRef.current = urlView;
    setViewState(urlView);
  }, [urlView]);

  const wsId = useWorkspaceId();
  const inboxQuery = useQuery(inboxListOptions(wsId));
  const { data: rawItems = [] } = inboxQuery;
  const items = useMemo(() => deduplicateInboxItems(rawItems), [rawItems]);
  const statusCatalog = useIssueStatuses(wsId);
  const attentionByKey = useMemo(() => {
    const result = new Map<string, InboxAttention>();
    for (const item of items) {
      const category = resolveInboxStatusCategory(item.issue_status, item.issue_status ? statusCatalog.entryOf(item.issue_status)?.category : null);
      const attention = resolveInboxAttention(item, category, item.issue_latest_task_status);
      if (attention) result.set(inboxGroupKey(item), attention);
    }
    return result;
  }, [items, statusCatalog]);

  const isArchivedView = view === "archived";
  const isSnoozedView = view === "snoozed";
  const isInboxView = view === "inbox";
  const needsEmptyHistoryCheck = isInboxView && inboxQuery.isSuccess && rawItems.length === 0;

  // Load archive and snoozed lists on demand rather than fanning them out on
  // every main-inbox mount. When the active inbox is empty we still probe both
  // so first-use welcome gating keeps existing archived/snoozed history intact.
  const archivedQuery = useQuery({
    ...archivedInboxListOptions(wsId),
    enabled: isArchivedView || needsEmptyHistoryCheck,
  });
  const {
    data: rawArchivedItems = [],
    isLoading: archivedLoading,
    isError: archivedError,
  } = archivedQuery;
  const archivedItems = useMemo(
    () => deduplicateArchivedInboxItems(rawArchivedItems),
    [rawArchivedItems],
  );

  const snoozedQuery = useQuery({
    ...snoozedInboxListOptions(wsId),
    enabled: isSnoozedView || Boolean(snoozeTarget) || needsEmptyHistoryCheck,
  });
  const { data: rawSnoozedItems = [] } = snoozedQuery;
  const snoozedItems = useMemo(() => deduplicateSnoozedInboxItems(rawSnoozedItems), [rawSnoozedItems]);

  const viewQuery = isArchivedView ? archivedQuery : isSnoozedView ? snoozedQuery : inboxQuery;
  const viewError = viewQuery.isError;
  const viewHasData = viewQuery.data !== undefined;
  const viewLoadFailed = viewError && !viewHasData;
  const viewItems = isArchivedView ? archivedItems : isSnoozedView ? snoozedItems : items;
  const filters = useInboxFilters(wsId);
  const clearFilters = useInboxFilterStore((state) => state.clearFilters);
  // Active and archived endpoints return the same row contract and are both
  // already loaded on this page. Requiring the combined response to expose the
  // projection prevents one pod in a rolling deploy from advertising a
  // capability the other pod does not have yet.
  const priorityFilterSupport = useMemo(
    () => inboxPriorityFilterSupport([...rawItems, ...rawArchivedItems, ...rawSnoozedItems]),
    [rawItems, rawArchivedItems, rawSnoozedItems],
  );
  const effectiveFilters = useMemo(
    () => inboxFiltersForPrioritySupport(
      bypassFilters ? EMPTY_INBOX_FILTERS : destination ? { ...filters, unreadOnly: destination.inboxFilter === "unread" } : filters,
      priorityFilterSupport,
    ),
    [filters, priorityFilterSupport, bypassFilters, destination],
  );
  const visibleItems = useMemo(
    () => {
      const filtered = filterInboxItems(viewItems, effectiveFilters);
      return isInboxView ? sortPinnedInboxItems(filtered) : filtered;
    },
    [viewItems, effectiveFilters, isInboxView],
  );
  const displayedItems = useMemo(() => {
    if (!isInboxView) return visibleItems;
    // InboxList renders pinned -> action_required -> waiting -> ordinary. Keep action
    // neighbors aligned with that sequence so archiving/snoozing the selected
    // row moves to the same next visible item that keyboard navigation uses.
    const pinned = visibleItems.filter(isInboxItemPinned);
    const unpinnedItems = visibleItems.filter((item) => !isInboxItemPinned(item));
    const split = splitInboxAttention(unpinnedItems.map((item) => ({
      item,
      attention: attentionByKey.get(inboxGroupKey(item)) ?? null,
    })));
    const actionRequired = actionRequiredCollapsed ? [] : sortInboxItemsByActivity(split.actionRequired.map((row) => row.item));
    const waiting = waitingCollapsed ? [] : sortInboxItemsByActivity(split.waiting.map((row) => row.item));
    const other = otherCollapsed ? [] : split.other.map((row) => row.item);
    return [...(pinsCollapsed ? [] : pinned), ...actionRequired, ...waiting, ...other];
  }, [visibleItems, isInboxView, actionRequiredCollapsed, waitingCollapsed, otherCollapsed, pinsCollapsed, attentionByKey]);
  const hasActiveFilters = inboxFilterCount(effectiveFilters) > 0;

  const selected =
    visibleItems.find((i) => (i.issue_id ?? i.id) === selectedKey) ?? null;
  const selectedInView =
    viewItems.find((i) => (i.issue_id ?? i.id) === selectedKey) ?? null;
  const selectionFilteredOut =
    selectedKey.length > 0 && selectedInView !== null && selected === null;

  // What the DETAIL pane shows, one React transition behind the click.
  //
  // Mounting `IssueDetail` is the expensive half of switching rows, and driven
  // straight off `selectedKey` it ran as an urgent update: the main thread
  // blocked from the click until the new detail was ready, which is the
  // "click, freeze, jump" the desktop shell showed (MUL-6404). Deferred, the
  // click commits the row highlight and the URL right away, React renders the
  // new detail at transition priority — interruptible, so the shell keeps
  // painting — and the previous issue stays on screen until it is ready.
  const detailKey = useDeferredValue(selectedKey);
  const detailSwapping = detailKey !== selectedKey;
  const detailItems = embedded ? [...items, ...archivedItems, ...snoozedItems, ...rawItems, ...rawArchivedItems, ...rawSnoozedItems] : visibleItems;
  const detailItem = resolveDetailItem(detailItems, selectedKey, detailKey);
  // A processed row can leave its filtered list. The authorized issue query
  // remains the detail owner; never preserve server payload in local state.
  const detailIssueId = detailItem?.issue_id ?? (embedded && destination?.issueId === detailKey ? detailKey : null);

  // The gap above is invisible to the navigation adapter — the inbox stays on
  // the same route and only rewrites `?issue=` — so report it explicitly and
  // the shell's progress bar covers the swap on both platforms.
  useReportNavigating(detailSwapping);

  // Track the last key we actually resolved against the inbox list. Lets the
  // fallback effect distinguish "shared-link to a notification not in our
  // inbox" (never resolved → redirect to the issue page) from "item was in
  // our inbox and just got removed" (was resolved → stay on /inbox).
  const lastResolvedKeyRef = useRef<string>("");
  useEffect(() => {
    if (selected) lastResolvedKeyRef.current = selectedKey;
  }, [selected, selectedKey]);

  // Both the view and the selection live in the URL, so every write has to
  // carry the other one — a bare `?issue=` would silently drop the user out of
  // the archived view on the next selection.
  const buildInboxUrl = useCallback(
    (nextView: InboxView, key: string) => {
      if (destination) {
        const item = [...rawItems, ...rawArchivedItems, ...rawSnoozedItems].find((item) => (item.issue_id ?? item.id) === key);
        return inboxPath({ source: "workspace", workspaceId: workspaceScope?.id ?? destination.workspaceId,
          inboxFilter: nextView === "inbox" ? (destination.inboxFilter === "unread" && view === "inbox" ? "unread" : "all") : nextView,
          issueId: item?.issue_id ?? (key && key === destination.issueId ? key : null),
          itemId: item?.id ?? (key && key === destination.itemId ? key : null),
          commentId: item?.issue_id ? item.details?.comment_id ?? null : null,
        });
      }
      const params = new URLSearchParams();
      if (nextView === "archived") params.set("view", ARCHIVED_VIEW_PARAM);
      if (nextView === "snoozed") params.set("view", SNOOZED_VIEW_PARAM);
      if (key) params.set("issue", key);
      const query = params.toString();
      const workspaceInboxPath = wsPaths.inbox();
      return query ? `${workspaceInboxPath}?${query}` : workspaceInboxPath;
    },
    [wsPaths, destination, workspaceScope?.id, rawItems, rawArchivedItems, rawSnoozedItems, view],
  );

  const setSelectedKey = useCallback((key: string) => {
    selectedKeyRef.current = key;
    setSelectedKeyState(key);
    (embedded ? push : replace)(buildInboxUrl(view, key));
  }, [replace, push, embedded, buildInboxUrl, view]);

  // Switching views always clears the selection: the two lists are mutually
  // exclusive, so a key carried across would never resolve, and the fallback
  // effect below would bounce the user to the issue page.
  const setView = useCallback((nextView: InboxView) => {
    viewRef.current = nextView;
    selectedKeyRef.current = "";
    setViewState(nextView);
    setSelectedKeyState("");
    setSnoozeTarget(null);
    setPendingRemovalKey(null);
    (embedded ? push : replace)(buildInboxUrl(nextView, ""));
  }, [replace, push, embedded, buildInboxUrl]);

  const openArchived = useCallback(() => setView("archived"), [setView]);
  const openSnoozed = useCallback(() => setView("snoozed"), [setView]);

  // Applying a filter can remove the open row from the list. Clear that local
  // selection instead of treating it as a broken deep link and redirecting to
  // the issue page; the notification still exists, it is simply filtered out.
  useEffect(() => {
    if (!embedded && selectionFilteredOut) setSelectedKey("");
  }, [embedded, selectionFilteredOut, setSelectedKey]);

  // Whether the list currently on screen has finished its first load. The
  // fallback and drain effects below both key on this, and getting it wrong in
  // the archived view means acting on an empty list that simply hasn't arrived.
  const viewLoading = viewQuery.isLoading;

  // Shared inbox links (?issue=<id>) may point to notifications not in this
  // user's inbox (archived, or never received). Fall back to the issue page
  // so the URL still resolves to something meaningful. But if the key was
  // previously resolvable (e.g. the issue was just deleted in another tab
  // and `onInboxIssueDeleted` pruned the cache), the issue detail would 404
  // too — clear the selection and stay on /inbox instead.
  useEffect(() => {
    if (embedded || viewLoading || viewError || !viewHasData) return;
    if (!selectedKey) return;
    if (selected) return;
    if (pendingRemovalKey === selectedKey) return;
    if (selectionFilteredOut) return;
    if (lastResolvedKeyRef.current === selectedKey) {
      setSelectedKey("");
      return;
    }
    replace(wsPaths.issueDetail(selectedKey));
  }, [
    embedded,
    viewLoading,
    viewError,
    viewHasData,
    selectedKey,
    selected,
    pendingRemovalKey,
    selectionFilteredOut,
    replace,
    wsPaths,
    setSelectedKey,
  ]);

  // Never strand the user on an empty archive: when the last archived issue is
  // restored (or a new notification revives it into the main inbox), fall back
  // to the main list. Same fallback chat's archived view has. Gated on the load
  // so a cold `?view=archived` open doesn't bounce before the data lands.
  useEffect(() => {
    if (embedded || !isArchivedView) return;
    if (archivedLoading) return;
    // A failed fetch is also "no items" — bouncing here would swap the error
    // message for the main list and leave the user with no idea it failed.
    if (archivedError) return;
    // Let the fallback effect above settle an unresolved selection first. On a
    // deep link like `?view=archived&issue=X` into an empty archive both would
    // otherwise fire in the same commit, and this one's replace() would land
    // last and swallow the redirect to X.
    if (selectedKey) return;
    if (archivedItems.length > 0) return;
    setView("inbox");
  }, [
    embedded,
    isArchivedView,
    archivedLoading,
    archivedError,
    archivedItems.length,
    selectedKey,
    setView,
  ]);

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "multica_inbox_layout",
  });

  const isCompact = useIsCompact();
  const unreadCount = useInboxUnreadCount(wsId);

  const markReadMutation = useMarkInboxRead();
  const markUnreadMutation = useMarkInboxUnread();
  const archiveMutation = useArchiveInbox();
  const unarchiveMutation = useUnarchiveInbox();
  const markAllReadMutation = useMarkAllInboxRead();
  const batchArchive = useInboxBatchArchive(wsId);
  const statuses = useIssueStatuses(wsId);
  const readCount = items.length - unreadCount;
  const completedCount = items.filter((item) => {
    if (!item.issue_status) return false;
    const category = statuses.categoryOf(item.issue_status);
    return category === "done" || category === "cancelled";
  }).length;
  const batchDisabled = inboxQuery.isError || !viewHasData || batchArchive.isPending || markAllReadMutation.isPending;
  const retrySourceContextMutation = useRetrySourceContextQuickCreate();
  const snoozeMutation = useSnoozeInboxItem(wsId);
  const unsnoozeMutation = useUnsnoozeInboxItem(wsId);
  const undoSnoozeMutation = useUndoInboxSnooze(wsId);
  const pinMutation = useSetInboxPin(wsId);
  const snoozeBusy = snoozeMutation.isPending || unsnoozeMutation.isPending;
  const snoozeScopeRef = useRef(wsId);
  const timeAgo = useTimeAgo();
  const typeLabels = useTypeLabels();


  // An explicit "mark as unread" on the row that is currently open has to
  // survive the auto-read effect below, which would otherwise fire on the very
  // next commit and silently undo it. Holds that one item's id, and only while
  // it stays selected: moving the selection elsewhere releases the guard, so
  // re-opening the row later marks it read again like any other open.
  const manualUnreadIdRef = useRef<string | null>(null);
  const reminderUnreadKeyRef = useRef<string | null>(null);
  const observedReminderRef = useRef<{ key: string; time: string | null } | null>(null);

  useEffect(() => {
    snoozeTargetRef.current = snoozeTarget;
  }, [snoozeTarget]);

  useEffect(() => {
    if (!snoozeTarget || snoozeBusy || inboxQuery.data === undefined || snoozedQuery.data === undefined) return;
    if (inboxQuery.isError || snoozedQuery.isError) return;
    const key = snoozeTarget.item.issue_id ?? snoozeTarget.item.id;
    const exists = [...rawItems, ...rawSnoozedItems].some((item) => item.archived !== true && (item.issue_id ?? item.id) === key);
    if (!exists) setSnoozeTarget(null);
  }, [snoozeTarget, snoozeBusy, inboxQuery.data, inboxQuery.isError, snoozedQuery.data, snoozedQuery.isError, rawItems, rawSnoozedItems]);

  useEffect(() => {
    snoozeScopeRef.current = wsId;
    setSnoozeTarget(null);
    setPendingRemovalKey(null);
    reminderUnreadKeyRef.current = null;
    observedReminderRef.current = null;
    setPinsCollapsed(false);
  }, [wsId]);

  // A reminder arriving while its older detail is already open is a new
  // unread intent. A deliberate row click below acknowledges it instead.
  const selectedReminderTime = selected?.reminded_at ?? null;
  useEffect(() => {
    if (!selected) {
      observedReminderRef.current = null;
      return;
    }
    const previous = observedReminderRef.current;
    if (previous?.key === selectedKey && selectedReminderTime && previous.time !== selectedReminderTime) {
      reminderUnreadKeyRef.current = selectedKey;
    }
    observedReminderRef.current = { key: selectedKey, time: selectedReminderTime };
  }, [selected, selectedKey, selectedReminderTime]);

  // Auto-mark-read whenever a selected item is unread — covers both click-
  // to-select and URL-param-select (e.g. OS notification click on desktop).
  // The mutation flips `read: true` optimistically, so this effect settles
  // in one pass and can't loop. Kept in a `useEffect` rather than inlined
  // in handleSelect so URL-driven selection triggers it too.
  const markReadMutate = markReadMutation.mutate;
  const selectedId = selected?.id;
  const selectedRead = selected?.read;
  useEffect(() => {
    if (!selectedId || selectedRead) return;
    if (manualUnreadIdRef.current === selectedId) return;
    if (reminderUnreadKeyRef.current === selectedKey) return;
    markReadMutate(selectedId, {
      onError: (err) =>
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : t(($) => $.errors.mark_read_failed),
        ),
    });
  }, [selectedId, selectedRead, selectedKey, markReadMutate, t]);

  // Release the guard as soon as the selection moves off the parked row.
  useEffect(() => {
    if (manualUnreadIdRef.current && manualUnreadIdRef.current !== selectedId) {
      manualUnreadIdRef.current = null;
    }
  }, [selectedId]);
  useEffect(() => {
    if (reminderUnreadKeyRef.current && reminderUnreadKeyRef.current !== selectedKey) reminderUnreadKeyRef.current = null;
  }, [selectedKey]);

  const writeViewState = useViewStateWriter();
  // Bumped when the already-open notification row is re-clicked; threaded to
  // IssueDetail so it replays the comment-highlight landing without a
  // remount. Selection changes don't need it — they remount the detail (key
  // by issue) and a fresh mount with a cleared memento entry lands by itself.
  const [highlightRequestToken, setHighlightRequestToken] = useState(0);
  const handleSelect = (item: InboxItem) => {
    const nextKey = item.issue_id ?? item.id;
    if (reminderUnreadKeyRef.current === nextKey) {
      reminderUnreadKeyRef.current = null;
      handleMarkRead(item.id);
    }
    // Every click on a notification row is a fresh deep-link intent: clear
    // the "highlight already landed" memento entry so the comment jump runs
    // again even if this issue's detail was opened (and its landing
    // consumed) before. Selection restored from the URL on a remount goes
    // through the effects above, not through here, so a tab switch back
    // keeps the entry and does NOT re-jump.
    if (item.issue_id) {
      writeViewState(issueHighlightMementoKey(item.issue_id), undefined);
      if (nextKey === selectedKey) {
        setHighlightRequestToken((t) => t + 1);
      }
    }
    setSelectedKey(nextKey);
  };

  const handleMarkRead = (id: string) => {
    // Reading it back explicitly cancels an earlier park on the same row.
    if (manualUnreadIdRef.current === id) manualUnreadIdRef.current = null;
    if (selected?.id === id) reminderUnreadKeyRef.current = null;
    markReadMutation.mutate(id, {
      onError: (err) =>
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : t(($) => $.errors.mark_read_failed),
        ),
    });
  };

  const handleMarkUnread = (id: string) => {
    // Only the open row needs the guard — the auto-read effect never touches
    // the others, and arming it for a background row would suppress the very
    // first open of that row later.
    if (selected?.id === id) manualUnreadIdRef.current = id;
    markUnreadMutation.mutate(id, {
      onError: (err) =>
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : t(($) => $.errors.mark_unread_failed),
        ),
    });
  };

  const handleTogglePin = (snapshot: InboxItem) => {
    const groupKey = inboxGroupKey(snapshot);
    if (pendingPinsRef.current.has(groupKey)) return;
    // Menus can stay open through a new representative or a remote pin. Resolve
    // the latest group state at activation rather than invert their old item.
    const item = viewItems.find((entry) => inboxGroupKey(entry) === groupKey);
    if (!item) return;
    const pinned = !isInboxItemPinned(item);
    pendingPinsRef.current.add(groupKey);
    setPendingPins(new Set(pendingPinsRef.current));
    void pinMutation.mutateAsync({
      id: item.id, issueId: item.issue_id, pinned, expectedRevision: item.pin_revision ?? 0,
    }).then(() => {
      if (pinned && snoozeScopeRef.current === wsId) setPinsCollapsed(false);
    }, (error: unknown) => {
      toast.error(error instanceof ApiError && error.status === 409
        ? t(($) => $.pin.changed) : t(($) => $.pin.failed));
    }).finally(() => {
      pendingPinsRef.current.delete(groupKey);
      setPendingPins(new Set(pendingPinsRef.current));
    });
  };

  // Both archive and unarchive remove the row from the list it was actioned
  // from, so both have to move the selection off it first. `list` is whichever
  // list the row came from — the main one for archive, the archived one for
  // unarchive.
  const advanceSelectionPast = (id: string, list: InboxItem[]) => {
    if (embedded) return;
    const idx = list.findIndex((i) => i.id === id);
    const target = idx >= 0 ? list[idx] : null;
    const wasSelected = !!target && (target.issue_id ?? target.id) === selectedKeyRef.current;
    if (!wasSelected) return;
    // List is sorted newest-first; prefer the next (older) item, fall back
    // to the previous (newer) one when actioning at the bottom, and only
    // clear the selection when nothing else is left.
    const next = list[idx + 1] ?? list[idx - 1] ?? null;
    setSelectedKey(next ? (next.issue_id ?? next.id) : "");
  };

  // Toasts live in these shared handlers so every archive surface confirms alike.
  const handleArchive = (id: string) => {
    const target = visibleItems.find((item) => item.id === id);
    const key = target ? target.issue_id ?? target.id : null;
    if (isSnoozedView && key === selectedKeyRef.current) setPendingRemovalKey(key);
    if (!isSnoozedView) advanceSelectionPast(id, displayedItems);
    archiveMutation.mutate(id, {
      onSuccess: () => {
        if (isSnoozedView && viewRef.current === view) advanceSelectionPast(id, displayedItems);
        setPendingRemovalKey((current) => current === key ? null : current);
        toast.success(t(($) => $.toasts.archived));
      },
      onError: (err) => {
        setPendingRemovalKey((current) => current === key ? null : current);
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : t(($) => $.errors.archive_failed),
        );
      },
    });
  };

  const showUndo = (receipt: InboxSnoozeReceipt, item: InboxItem, message: string) => {
    const token = receipt.undo_token;
    toast.success(message, token ? {
      action: {
        label: t(($) => $.snooze.undo),
        onClick: () => {
          void undoSnoozeMutation.mutateAsync({ id: item.id, undoToken: token }).then(
            () => toast.success(t(($) => $.snooze.undone)),
            (failure: unknown) => toast.error(failure instanceof ApiError && failure.status === 409
              ? t(($) => $.snooze.undo_changed) : t(($) => $.snooze.undo_failed)),
          );
        },
      },
    } : undefined);
  };

  const handleOpenSnooze = (id: string, anchor?: HTMLElement) => {
    if (snoozeBusy) return;
    const item = viewItems.find((entry) => entry.id === id);
    if (!item || item.archived === true) return;
    const selection = Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-inbox-selection]"))
      .find((button) => button.dataset.inboxSelection === id);
    const trigger = anchor ?? selection ?? null;
    setSnoozeTarget({ item, anchor: trigger, focusScope: trigger?.closest<HTMLElement>("[data-inbox-page]") ?? null });
  };

  const handleSaveSnooze = async (until: string, note?: string) => {
    // Submit the revision rendered by this picker; the ref's passive effect
    // may still hold the previous target immediately after a conflict refresh.
    const target = snoozeTarget;
    if (!target) return;
    const key = target.item.issue_id ?? target.item.id;
    if (isInboxView && key === selectedKeyRef.current) setPendingRemovalKey(key);
    try {
      const receipt = await snoozeMutation.mutateAsync({
        id: target.item.id,
        snoozedUntil: until,
        expectedRevision: target.item.snooze_revision ?? 0,
        ...(note ? { note } : {}),
      });
      if (snoozeScopeRef.current !== wsId) return;
      if (snoozeTargetRef.current === target) {
        if (isInboxView && viewRef.current === view) advanceSelectionPast(target.item.id, displayedItems);
        setSnoozeTarget(null);
      }
      showUndo(receipt, target.item, receipt.snoozed_until
        ? t(($) => $.snooze.saved, { time: formatInboxReminderTime(receipt.snoozed_until, i18n?.language ?? "en") })
        : t(($) => $.snooze.restored));
    } finally {
      setPendingRemovalKey((current) => current === key ? null : current);
    }
  };

  const handleRefreshSnooze = async () => {
    const target = snoozeTargetRef.current;
    if (!target) return;
    const current = await Promise.all([inboxQuery.refetch(), snoozedQuery.refetch(), archivedQuery.refetch()]);
    const key = target.item.issue_id ?? target.item.id;
    const latest = current.filter((result) => !result.isError).flatMap((result) => result.data ?? [])
      .filter((entry) => entry.archived !== true && (entry.issue_id ?? entry.id) === key)
      .sort((a, b) => (b.snooze_revision ?? 0) - (a.snooze_revision ?? 0))[0];
    if (!latest) throw new Error(t(($) => $.snooze.unavailable));
    if (snoozeScopeRef.current === wsId) setSnoozeTarget({ ...target, item: latest });
  };

  const handleUnsnooze = (id: string) => {
    const item = viewItems.find((entry) => entry.id === id);
    if (!item || snoozeBusy) return;
    const key = item.issue_id ?? item.id;
    if (key === selectedKeyRef.current) setPendingRemovalKey(key);
    void unsnoozeMutation.mutateAsync({ id, expectedRevision: item.snooze_revision ?? 0 }).then(
      (receipt) => {
        if (snoozeScopeRef.current !== wsId) return;
        reminderUnreadKeyRef.current = item.issue_id ?? item.id;
        if (viewRef.current === view) advanceSelectionPast(id, displayedItems);
        showUndo(receipt, item, t(($) => $.snooze.restored));
      },
      (failure: unknown) => toast.error(failure instanceof ApiError && failure.status === 409
        ? t(($) => $.snooze.changed) : t(($) => $.snooze.remind_failed)),
    ).finally(() => setPendingRemovalKey((current) => current === key ? null : current));
  };

  const snoozePicker = <InboxSnoozePicker target={snoozeTarget} busy={snoozeBusy}
    onClose={() => setSnoozeTarget(null)} onSave={handleSaveSnooze} onRefresh={handleRefreshSnooze} />;

  const handleUnarchive = (id: string) => {
    advanceSelectionPast(id, displayedItems);
    unarchiveMutation.mutate(id, {
      onSuccess: () => toast.success(t(($) => $.toasts.unarchived)),
      onError: (err) =>
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : t(($) => $.errors.unarchive_failed),
        ),
    });
  };

  // Keep the listener stable while using the latest selected-item action.
  const actionOnSelectedRef = useRef<(() => void) | null>(null);
  const toggleReadOnSelectedRef = useRef<(() => void) | null>(null);
  const bulkTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    actionOnSelectedRef.current = selected
      ? () => (isArchivedView ? handleUnarchive(selected.id) : handleArchive(selected.id))
      : null;
    toggleReadOnSelectedRef.current =
      selected && !isArchivedView
        ? () => (selected.read ? handleMarkUnread(selected.id) : handleMarkRead(selected.id))
        : null;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isImeComposing(event)) return;
      if (isEditableShortcutTarget(event.target)) return;
      if (isPortalLayerShortcutTarget(event.target)) return;
      if (useModalStore.getState().modal) return;
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key.toLowerCase() === "u"
      ) {
        const toggleRead = toggleReadOnSelectedRef.current;
        if (!toggleRead) return;
        event.preventDefault();
        toggleRead();
        return;
      }
      if (!shortcutMatchesEvent(getShortcut("archiveInboxItem"), event)) return;
      const run = actionOnSelectedRef.current;
      if (!run) return;
      event.preventDefault();
      run();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Batch operations
  const handleMarkAllRead = () => {
    markAllReadMutation.mutate(undefined, {
      onError: (err) =>
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : t(($) => $.errors.mark_all_read_failed),
        ),
    });
  };

  const handleBatchArchive = (action: "archive-all" | "archive-all-read" | "archive-completed") => {
    batchArchive.mutate(action, {
      onSuccess: ({ count, undo_token: token }) => {
        if (count === 0) {
          toast.success(t(($) => $.toasts.nothing_to_archive));
          return;
        }
        toast.success(t(($) => $.toasts.batch_archived, { count }), token ? {
          duration: 10000,
          action: {
            label: t(($) => $.snooze.undo),
            onClick: () => {
              batchArchive.mutate({ undoToken: token, workspaceId: wsId }, {
                onSuccess: ({ count: restored }) => toast.success(t(($) => $.toasts.batch_restored, { count: restored })),
                onError: () => toast.error(t(($) => $.errors.restore_batch_failed)),
              });
            },
          },
        } : undefined);
      },
      onError: () => toast.error(t(($) => $.errors.archive_all_failed)),
    });
  };

  // -- Shared sub-components --------------------------------------------------

  const withPageGuide = (content: ReactNode) => <>
    <PageGuideHost context={{ id: "inbox", variant: view }} controller={pageGuide} />
    {content}
  </>;

  const listActions = (
    <div className="flex shrink-0 items-center gap-0.5">
      <InboxFilterMenu
        wsId={wsId}
        items={viewItems}
        priorityFilterSupport={priorityFilterSupport}
        unreadOnly={destination ? destination.inboxFilter === "unread" : undefined}
        onUnreadOnlyChange={destination ? (unread) => push(inboxPath({ source: "workspace", workspaceId: workspaceScope?.id ?? destination.workspaceId, inboxFilter: unread ? "unread" : "all" })) : undefined}
      />
      {/* Batch actions are main-view only. Every entry archives from the MAIN
          inbox, so offering them while the archived list is on screen reads as
          "archive all of these" and does the opposite of what it looks like. */}
      {isInboxView && (
      <DropdownMenu
        onOpenChange={(open, details) => {
          if (!open && details.reason === "escape-key") {
            requestAnimationFrame(() => bulkTriggerRef.current?.focus({ preventScroll: true }));
          }
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              ref={bulkTriggerRef}
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t(($) => $.menu.actions_aria)}
            />
          }
        >
          <MoreHorizontal className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto" finalFocus={bulkTriggerRef}>
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t(($) => $.menu.entire_inbox)}</DropdownMenuLabel>
            <DropdownMenuItem disabled={batchDisabled || unreadCount === 0} onClick={handleMarkAllRead}>
              <CheckCheck className="h-4 w-4" />
              {t(($) => $.menu.mark_all_read, { count: unreadCount })}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={batchDisabled || items.length === 0} onClick={() => handleBatchArchive("archive-all")}>
              <Archive className="h-4 w-4" />
              {t(($) => $.menu.archive_all, { count: items.length })}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={batchDisabled || readCount === 0} onClick={() => handleBatchArchive("archive-all-read")}>
              <BookCheck className="h-4 w-4" />
              {t(($) => $.menu.archive_all_read, { count: readCount })}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={batchDisabled || !statuses.isLoaded || completedCount === 0} onClick={() => handleBatchArchive("archive-completed")}>
              <ListChecks className="h-4 w-4" />
              {t(($) => $.menu.archive_completed, { count: completedCount })}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      )}
    </div>
  );

  const resolvedHeader = renderHeader ? renderHeader(listActions, viewQuery.isRefetching) : headerSlot;

  const listHeader = embedded ? (
    <div className="flex shrink-0 items-center gap-1 border-b px-3 pb-2">
      <div className="flex min-w-0 flex-1 items-center gap-0.5 @[280px]/inbox:gap-1" aria-label={t(($) => $.filters.tooltip)}>
        {(["all", "unread", "snoozed", "archived"] as const).map((filter: InboxFilter) => <Button
          key={filter} size="sm" variant={destination.inboxFilter === filter ? "secondary" : "ghost"}
          className="h-7 min-w-0 flex-1 px-1.5 text-caption @[280px]/inbox:flex-initial @[280px]/inbox:px-2"
          aria-pressed={destination.inboxFilter === filter}
          onClick={() => push(inboxPath({ source: "workspace", workspaceId: workspaceScope?.id ?? destination.workspaceId, inboxFilter: filter }))}
        ><span className="truncate">{filter === "all" ? t(($) => $.unified.all) : filter === "unread" ? t(($) => $.unified.unread) : filter === "snoozed" ? t(($) => $.unified.snoozed) : t(($) => $.unified.archived)}</span></Button>)}
      </div>
      {!renderHeader && listActions}
    </div>
  ) : (
    <PageHeader>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <h1 className="text-body font-semibold">{t(($) => $.page.title)}</h1>
        <PageGuideEntry context={{ id: "inbox", variant: view }} controller={pageGuide} />
        {unreadCount > 0 && (
          <NumberFlow
            value={unreadCount}
            animated={false}
            format={{ maximumFractionDigits: 0 }}
            aria-label={String(unreadCount)}
            className="text-caption text-muted-foreground"
          />
        )}
      </div>
      {listActions}
    </PageHeader>
  );

  // Back out of the archive. Sits inside the list panel rather than replacing
  // the PageHeader: the user is still in the Inbox, so the page title stays put
  // and this reads as a sub-view — the same shape chat's archived view uses.
  const subViewBackRow = (
    <button
      type="button"
      onClick={() => setView("inbox")}
      className="flex min-h-11 w-full shrink-0 items-center gap-1.5 border-b px-3 py-2 text-left text-caption font-medium text-muted-foreground outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
    >
      <ChevronLeft className="size-4 shrink-0" />
      <span className="truncate">{isSnoozedView ? t(($) => $.list.snoozed_title) : t(($) => $.list.archived_title)}</span>
      <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
        {viewItems.length}
      </span>
    </button>
  );

  const list = viewLoadFailed ? (
    <CollectionPageState
      icon={AlertCircle}
      role="alert"
      title={isArchivedView ? t(($) => $.errors.archived_load_failed) : isSnoozedView ? t(($) => $.errors.snoozed_load_failed) : t(($) => $.errors.load_failed)}
      actions={
        <Button variant="outline" size="sm" disabled={viewQuery.isFetching} onClick={() => void viewQuery.refetch()}>
          {t(($) => $.errors.retry)}
        </Button>
      }
    />
  ) : (
    <InboxContextMenuProvider
      view={view}
      items={viewItems}
      attentionByKey={attentionByKey}
      actions={{
        onMarkRead: handleMarkRead,
        onMarkUnread: handleMarkUnread,
        onAction: isArchivedView ? handleUnarchive : handleArchive,
        onSnooze: handleOpenSnooze,
        onUnsnooze: handleUnsnooze,
        onTogglePin: handleTogglePin,
        isPinPending: (item) => pendingPins.has(inboxGroupKey(item)),
      }}
    >
      <InboxList
        items={visibleItems}
        attentionByKey={attentionByKey}
        view={view}
        pinsCollapsed={pinsCollapsed}
        onPinsCollapsedChange={setPinsCollapsed}
        actionRequiredCollapsed={actionRequiredCollapsed}
        onActionRequiredCollapsedChange={setActionRequiredCollapsed}
        waitingCollapsed={waitingCollapsed}
        onWaitingCollapsedChange={setWaitingCollapsed}
        otherCollapsed={otherCollapsed}
        onOtherCollapsedChange={setOtherCollapsed}
        selectedKey={selectedKey}
        revealSelection={embedded}
        archivedCount={archivedQuery.data !== undefined ? archivedItems.length : undefined}
        snoozedCount={snoozedQuery.data !== undefined ? snoozedItems.length : undefined}
        onSelect={handleSelect}
        onAction={isArchivedView ? handleUnarchive : handleArchive}
        onOpenArchived={openArchived}
        onOpenSnoozed={openSnoozed}
        emptyLabel={
          hasActiveFilters && viewItems.length > 0 && visibleItems.length === 0
            ? t(($) => $.filters.empty)
            : undefined
        }
        emptyAction={
          hasActiveFilters && viewItems.length > 0 && visibleItems.length === 0 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => clearFilters(wsId)}
            >
              {t(($) => $.filters.clear)}
            </Button>
          ) : undefined
        }
      />
    </InboxContextMenuProvider>
  );

  const refreshError = viewError && viewHasData ? (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 text-caption text-muted-foreground">
      <span>{t(($) => $.errors.refresh_failed)}</span>
      <Button variant="outline" size="sm" disabled={viewQuery.isFetching} onClick={() => void viewQuery.refetch()}>
        {t(($) => $.errors.retry)}
      </Button>
    </div>
  ) : null;

  const listPanel = (
    <>
      {resolvedHeader}
      {listHeader}
      {!embedded && !isInboxView && subViewBackRow}
      {bypassFilters && <div role="status" className="px-3 py-2 text-caption text-muted-foreground">
        {t(($) => $.unified.bypass)} <Button variant="link" size="sm" onClick={onRestoreFilters}>{t(($) => $.unified.restore_filters)}</Button>
      </div>}
      {refreshError}
      {list}
    </>
  );

  // Compact widths only: the detail fills the screen there, so the trip back to
  // the list has to live inside it. On desktop the list is still on screen in
  // the left panel and needs no back control at all.
  //
  // The detail owns the whole compact screen in four states — loaded, loading,
  // not-found and crashed — so this control is threaded into all four below.
  // Miss one and that state strands the reader with no way out.
  const compactBackAction = isCompact ? (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => setSelectedKey("")}
      className="-ml-2 shrink-0 gap-1.5 text-muted-foreground"
    >
      <ArrowLeft className="h-4 w-4" />
      {/* Back goes to the list the user came FROM, so the label has to
          name it — "Inbox" here would be a lie about the destination. */}
      {isArchivedView ? t(($) => $.list.archived_title) : isSnoozedView ? t(($) => $.list.snoozed_title) : t(($) => $.page.back)}
    </Button>
  ) : undefined;

  const compactBackBar = compactBackAction ? (
    <div className={cn("flex h-12 shrink-0 items-center gap-2 border-b", PAGE_GUTTER)}>
      {compactBackAction}
      <PageGuideEntry context={{ id: "inbox", variant: view }} controller={pageGuide} />
    </div>
  ) : null;

  const renderDetailSnoozeControls = (variant: "ghost" | "outline") => {
    if (!detailItem || isArchivedView) return null;
    const labeled = variant === "outline";
    const snoozeLabel = isSnoozedView ? t(($) => $.snooze.change_time) : t(($) => $.snooze.action);
    const remindNowLabel = t(($) => $.snooze.remind_now);
    const buttonClassName = cn(
      "shrink-0",
      labeled ? "[@media(pointer:coarse)]:min-h-11" : "[@media(pointer:coarse)]:size-11 text-muted-foreground",
    );
    return (
      <>
        <Button
          variant={variant}
          size={labeled ? "sm" : "icon-sm"}
          disabled={snoozeBusy}
          aria-label={labeled ? undefined : snoozeLabel}
          title={labeled ? undefined : snoozeLabel}
          aria-haspopup="dialog"
          aria-expanded="false"
          onClick={(event) => handleOpenSnooze(detailItem.id, event.currentTarget)}
          className={buttonClassName}
        >
          <Clock className={labeled ? "size-3.5" : undefined} />
          {labeled && snoozeLabel}
        </Button>
        {isSnoozedView && (
          <Button
            variant={variant}
            size={labeled ? "sm" : "icon-sm"}
            disabled={snoozeBusy}
            aria-label={labeled ? undefined : remindNowLabel}
            title={labeled ? undefined : remindNowLabel}
            onClick={() => handleUnsnooze(detailItem.id)}
            className={buttonClassName}
          >
            <BellRing className={labeled ? "size-3.5" : undefined} />
            {labeled && remindNowLabel}
          </Button>
        )}
      </>
    );
  };

  const detailSnoozeControls = renderDetailSnoozeControls("outline");
  const detailSnoozeHeaderControls = renderDetailSnoozeControls("ghost");
  const detailHeaderActions = isArchivedView && detailItem ? (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={t(($) => $.detail.unarchive)}
      title={t(($) => $.detail.unarchive)}
      onClick={() => handleUnarchive(detailItem.id)}
      className="shrink-0 text-muted-foreground [@media(pointer:coarse)]:size-11"
    >
      <ArchiveRestore />
    </Button>
  ) : detailSnoozeHeaderControls;

  const detailContent = detailIssueId ? (
    // Key by issue_id (not inbox-item id): a new comment/reaction generates a
    // new inbox notification for the same issue, and the dedup helper picks the
    // newest one — keying on its id would remount IssueDetail on every event,
    // wiping the comment composer draft and resetting scroll position.
    <ErrorBoundary
      resetKeys={[detailIssueId]}
      // The default fallback is a bare message card. On a phone it would be the
      // only thing on screen, so it has to carry the way back too — the bar is
      // the point here, the message is whatever the boundary caught.
      fallback={compactBackAction ? ({ error }) => (
        <div className="flex flex-1 min-h-0 flex-col">
          {compactBackBar}
          <div className="flex flex-1 min-h-0 items-center justify-center px-4 text-center text-body text-muted-foreground">
            {error.message}
          </div>
        </div>
      ) : undefined}
    >
      <div className="flex flex-1 min-h-0 flex-col">
        {detailItem && !isArchivedView && hasActiveInboxDecisionGate(detailItem) && (
          <InboxDecisionBanner item={detailItem} workspaceId={wsId} />
        )}
        <div className="flex flex-1 min-h-0 flex-col">
          <IssueDetail
            key={`${wsId}:${detailIssueId}`}
            issueId={detailIssueId}
            workspaceScope={workspaceScope}
            defaultSidebarOpen={false}
            layoutId="multica_inbox_issue_detail_layout"
            highlightCommentId={destination?.commentId ?? detailItem?.details?.comment_id ?? undefined}
            highlightRunId={destination?.runId ?? undefined}
            highlightRequestToken={highlightRequestToken}
            // Host controls replace the detail's fallback navigation trigger; the
            // split layout already owns navigation in the list header.
            leadingAction={compactBackAction
              ? <div className="flex min-w-0 items-center gap-2">{compactBackAction}{isCompact && <PageGuideEntry context={{ id: "inbox", variant: view }} controller={pageGuide} />}</div>
              : false}
            headerActions={detailHeaderActions}
            inboxFloatingControls={detailItem ? {
              isArchived: isArchivedView,
              isSnoozed: isSnoozedView,
              isRead: detailItem.read === true,
              isPinned: isInboxItemPinned(detailItem),
              snoozedUntil: detailItem.snoozed_until ?? null,
              snoozeNote: detailItem.snooze_note ?? null,
              snoozeBusy,
              pinBusy: pendingPins.has(inboxGroupKey(detailItem)),
              onSnooze: (anchor) => handleOpenSnooze(detailItem.id, anchor),
              onUnsnooze: isSnoozedView ? () => handleUnsnooze(detailItem.id) : undefined,
              onArchiveToggle: () =>
                isArchivedView ? handleUnarchive(detailItem.id) : handleArchive(detailItem.id),
              onReadToggle: () =>
                detailItem.read ? handleMarkUnread(detailItem.id) : handleMarkRead(detailItem.id),
              onPinToggle: !isArchivedView ? () => handleTogglePin(detailItem) : undefined,
            } : undefined}
            onDelete={() => {
              // Issue cleanup deletes its inbox rows server-side, and the
              // issue:deleted WS event prunes them from the inbox cache. Just clear
              // the selection — calling archive here would 404 on a row that no
              // longer exists.
              setSelectedKey("");
            }}
            onDone={isArchivedView ? undefined : () => {
              if (detailItem) handleArchive(detailItem.id);
            }}
          />
        </div>
      </div>
    </ErrorBoundary>
  ) : detailItem ? (
    <div className="p-6">
      <h2 className="text-title font-semibold">{getInboxDisplayTitle(detailItem)}</h2>
      <p className="mt-1 text-body text-muted-foreground">
        {typeLabels[detailItem.type]} · {timeAgo(detailItem.created_at)}
      </p>
      {(detailItem.type === "agent_approval_required" || Boolean(detailItem.pending_approval_id)) ? (
        <InboxApprovalDetail item={detailItem} workspaceId={wsId} />
      ) : detailItem.body && (
        <div className="mt-4 whitespace-pre-wrap text-body leading-relaxed text-foreground">
          {detailItem.body}
        </div>
      )}
      {detailItem.type === "quick_create_failed" && detailItem.details?.task_id && (
        <div className="mt-4 space-y-2">
          {detailItem.failure_diagnostic_summary && <FailureSummary summary={detailItem.failure_diagnostic_summary} advice />}
          <FailureDetails taskId={detailItem.details.task_id} workspaceId={wsId} summary={detailItem.failure_diagnostic_summary} showTranscript showExplanation={!detailItem.failure_diagnostic_summary} />
        </div>
      )}
      {isQuickCreateOutcome(detailItem.type) && detailItem.details?.original_prompt && (
        <div className="mt-4 rounded-md border bg-muted/40 p-3">
          <p className="text-caption font-medium text-muted-foreground">
            {t(($) => $.detail.original_input)}
          </p>
          <p className="mt-1 whitespace-pre-wrap text-body">{detailItem.details.original_prompt}</p>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {(detailItem.type === "iteration" || detailItem.type === "triage" || detailItem.type === "project_update") && (
          <Button
            size="sm"
            data-testid="open-triage-notification"
            onClick={() => {
              const destination = getInboxDestination(detailItem, wsPaths);
              if (destination) push(destination);
            }}
          >
            {detailItem.type === "iteration" ? t(($) => $.detail.open_iteration) : detailItem.type === "project_update" ? t(($) => $.detail.open_project_update) : t(($) => $.detail.open_triage)}
          </Button>
        )}
        {detailItem.type === "quick_create_failed" &&
          detailItem.details?.source_context_id &&
          detailItem.details?.task_id && (
            <Button
              size="sm"
              data-testid="retry-source-context"
              disabled={retrySourceContextMutation.isPending}
              onClick={async () => {
                try {
                  await retrySourceContextMutation.mutateAsync(detailItem.details!.task_id!);
                  toast.success(t(($) => $.toasts.source_context_retry_started));
                } catch (error) {
                  if (
                    error instanceof ApiError &&
                    errorCode(error) === "issue_limit_reached"
                  ) {
                    showIssueLimitUpgradePrompt();
                    return;
                  }
                  const code = error instanceof ApiError ? errorCode(error) : undefined;
                  // The agent's level is why the first run failed, so a retry
                  // fails the same way; the generic copy would invite another.
                  toast.error(
                    code === "agent_autonomy_insufficient"
                      ? t(($) => $.errors.source_context_retry_autonomy)
                      : code === "source_context_retry_unavailable"
                        ? t(($) => $.errors.source_context_retry_unavailable)
                        : t(($) => $.errors.source_context_retry_failed),
                  );
                }
              }}
            >
              {t(($) => $.detail.retry_with_context)}
            </Button>
          )}
        {isQuickCreateOutcome(detailItem.type) && (
          <Button
            size="sm"
            onClick={() => {
              // Seed the legacy advanced form with the original prompt so the
              // user can recover their input in the full editor instead of
              // retyping. The agent picker hint becomes the assignee
              // candidate (still editable).
              const prompt = detailItem.details?.original_prompt ?? "";
              const agentId = detailItem.details?.agent_id;
              useIssueDraftStore.getState().setManual({
                description: prompt,
                ...(agentId
                  ? { assigneeType: "agent" as const, assigneeId: agentId }
                  : {}),
              });
              useModalStore.getState().open("create-issue");
            }}
          >
            {t(($) => $.detail.edit_advanced)}
          </Button>
        )}
        {detailSnoozeControls}
        {/* Mirrors the row action: the button always reverses the view the
            item is being read in. */}
        {isArchivedView ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => handleUnarchive(detailItem.id)}
          >
            <ArchiveRestore className="size-3.5" />
            {t(($) => $.detail.unarchive)}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={() => handleArchive(detailItem.id)}
          >
            <Archive className="size-3.5" />
            {t(($) => $.detail.archive)}
          </Button>
        )}
      </div>
    </div>
  ) : null;

  if (viewLoadFailed) {
    return withPageGuide(<div data-inbox-page="" className="@container/inbox flex flex-1 flex-col min-h-0">{listPanel}{snoozePicker}</div>);
  }

  // Empty filtered/sub-views are not first-use states. Wait for all existing
  // history queries so archived or snoozed notifications keep their directory.
  const showWelcome = isInboxView && urlView === "inbox" && !hasActiveFilters
    && !selectedKey && !urlIssue && !snoozeTarget && !pendingRemovalKey
    && [inboxQuery, archivedQuery, snoozedQuery].every((query) =>
      query.data !== undefined && !query.isLoading && !query.isError && query.data.length === 0,
    );
  if (showWelcome) {
    return withPageGuide(
      <div data-inbox-page="" className="@container/inbox flex min-h-0 flex-1 flex-col">
        {resolvedHeader}
        {listHeader}
        <InboxWelcome onOpenIssues={() => push(wsPaths.myIssues())} onOpenSnoozed={openSnoozed} />
      </div>
    );
  }

  // -- Compact layout: list / detail toggle -----------------------------------

  if (isCompact) {
    if (viewLoading) {
      return withPageGuide(
        <div data-inbox-page="" className="@container/inbox flex flex-1 flex-col min-h-0">
          {resolvedHeader}
          {listHeader}
          <PageLoading>
            <div className="flex-1 min-h-0 overflow-y-auto space-y-1 p-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 px-2 py-2.5">
                  <Skeleton className="h-7 w-7 shrink-0 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          </PageLoading>
          {snoozePicker}
        </div>
      );
    }

    // Compact: show detail full-screen when an item is selected. The two kinds
    // of selection get their chrome from different places, so they render
    // differently — `InboxItem.issue_id` is nullable and a null one is a plain
    // notification (a failed quick-create, say), not an issue.
    if (detailIssueId) {
      // No scroll container and no back bar of our own: `IssueDetail` owns
      // both, and takes the way back through `leadingAction`. Wrapping it in
      // an `overflow-y-auto` used to collapse its inner scroller to content
      // height, which took its header (and the done/pin/more/sidebar actions
      // in it) out of the pinned position, made `position: sticky` inside it a
      // no-op, and pointed both scroll restoration and the timeline
      // virtualizer at an element that never scrolls. This wrapper only has to
      // give the detail a definite height to fill.
      return withPageGuide(<div data-inbox-page="" className="flex flex-1 flex-col min-h-0">{refreshError}{detailContent}{snoozePicker}</div>);
    }

    if (detailItem) {
      // A notification body is a plain block with no header to host a leading
      // slot and no scroller of its own, so this branch keeps supplying both.
      return withPageGuide(
        <div data-inbox-page="" className="flex flex-1 flex-col min-h-0">
          {compactBackBar}
          {refreshError}
          <div className="flex-1 min-h-0 overflow-y-auto">{detailContent}</div>
          {snoozePicker}
        </div>
      );
    }

    // Compact: full-screen list
    return withPageGuide(<div data-inbox-page="" className="@container/inbox flex flex-1 flex-col min-h-0">{listPanel}{snoozePicker}</div>);
  }

  // -- Desktop layout: resizable two-panel -----------------------------------

  if (viewLoading) {
    return withPageGuide(
      <><ResizablePanelGroup data-inbox-page="" orientation="horizontal" className="flex-1 min-h-0" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged}>
        <ResizablePanel id="list" defaultSize={320} minSize={240} maxSize={480} groupResizeBehavior="preserve-pixel-size">
          <div className="@container/inbox flex flex-col border-r h-full">
            {resolvedHeader}
            {listHeader}
            <PageLoading>
              <div className="flex-1 min-h-0 overflow-y-auto space-y-1 p-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3 px-2 py-2.5">
                    <Skeleton className="h-7 w-7 shrink-0 rounded-full" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-4 w-3/4" />
                      <Skeleton className="h-3 w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            </PageLoading>
          </div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="detail" minSize="40%">
          <div className="p-6">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="mt-4 h-4 w-32" />
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>{snoozePicker}</>
    );
  }

  return withPageGuide(
    <><ResizablePanelGroup data-inbox-page="" orientation="horizontal" className="flex-1 min-h-0" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged}>
      <ResizablePanel id="list" defaultSize={320} minSize={240} maxSize={480} groupResizeBehavior="preserve-pixel-size">
      <div className="@container/inbox flex flex-col border-r h-full">
        {listPanel}
      </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="detail" minSize="40%">
      <div className="flex flex-col min-h-0 h-full">
        {detailContent ?? (
          <div className="flex h-full flex-col items-center justify-center text-muted-foreground">
            <Inbox className="mb-3 h-10 w-10 text-faint-foreground" />
            <p className="text-body">
              {visibleItems.length === 0
                ? isSnoozedView ? t(($) => $.detail.snoozed_empty) : t(($) => $.detail.empty)
                : t(($) => $.detail.select_prompt)}
            </p>
          </div>
        )}
      </div>
      </ResizablePanel>
    </ResizablePanelGroup>{snoozePicker}</>
  );
}
