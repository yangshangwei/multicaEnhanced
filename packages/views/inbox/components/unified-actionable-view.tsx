"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDefaultLayout } from "react-resizable-panels";
import { AlertCircle, Archive, ArrowLeft, CheckCircle2, Clock, Pin, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { ApiError } from "@multica/core/api";
import {
  useCollaborationNotificationPreference,
  useCollaborationScope,
  useUpdateCollaborationIssueNotifications,
  type CollaborationScope,
} from "@multica/core/collaboration";
import {
  accountActionableInboxOptions,
  useArchiveInbox,
  useMarkInboxRead,
  useSnoozeInboxItem,
  useWorkspaceInboxRealtime,
  type UnifiedActionableCollaborationItem,
  type UnifiedActionableItem,
  type UnifiedActionableWorkspaceItem,
} from "@multica/core/inbox";
import { inboxPath, WorkspaceScopeProvider, type AccountInboxDestination } from "@multica/core/paths";
import { useModalStore } from "@multica/core/modals";
import { useCollaborationRealtime } from "@multica/core/realtime";
import {
  getShortcut,
  isEditableShortcutTarget,
  isPortalLayerShortcutTarget,
  shortcutMatchesEvent,
} from "@multica/core/shortcuts";
import { isImeComposing } from "@multica/core/utils";
import { ErrorBoundary } from "@multica/ui/components/common/error-boundary";
import { Button } from "@multica/ui/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@multica/ui/components/ui/resizable";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { useIsCompact } from "@multica/ui/hooks/use-mobile";
import { cn } from "@multica/ui/lib/utils";
import { FloatingChat } from "../../chat/floating-chat";
import { CollaborationDetail } from "../../collaboration/collaboration-detail";
import { CollaborationSelectionHost } from "../../collaboration/collaboration-selection-host";
import { useT } from "../../i18n";
import { IssueDetail } from "../../issues/components";
import { PageHeader } from "../../layout/page-header";
import { ModalRegistry } from "../../modals/registry";
import { useNavigation } from "../../navigation";
import { SelectionActionHost } from "../../selection-actions/selection-action-host";
import {
  hasActiveInboxDecisionGate,
  InboxApprovalDetail,
  InboxDecisionBanner,
} from "./inbox-decision-banner";
import { getInboxDisplayTitle } from "./inbox-display";
import { useTimeAgo } from "./inbox-list-item";
import { InboxSnoozePicker, type SnoozePickerTarget } from "./inbox-snooze-picker";

export interface UnifiedActionableViewProps {
  destination: AccountInboxDestination;
  renderHeader: (
    headerActions?: ReactNode,
    refresh?: { onRefresh: () => void; isFetching: boolean },
  ) => ReactNode;
  onBrowseAll: () => void;
  onFallbackToAll?: () => void;
}

const KNOWN_REASON_KEYS = new Set([
  "approval",
  "fork_decision",
  "code_review",
  "triage_assigned",
  "blocked",
  "failed",
  "quick_create",
  "follow_up",
  "review",
  "ai_failed",
  "ai_stopped",
  "stage_rollback_observed",
  "information_requested",
  "acceptance_submitted",
  "stage_proposal",
  "stage_proposal_created",
  "stage_proposal_revised",
]);

type ActionableCategoryFilter =
  | "all"
  | "approval"
  | "code_review"
  | "fork_decision"
  | "collaboration"
  | "other";

const CATEGORY_FILTER_ORDER: Exclude<ActionableCategoryFilter, "all">[] = [
  "approval",
  "code_review",
  "fork_decision",
  "collaboration",
  "other",
];

function classifyActionableCategory(
  entry: UnifiedActionableItem,
): Exclude<ActionableCategoryFilter, "all"> {
  if (entry.source === "collaboration") return "collaboration";
  switch (entry.attention_reason) {
    case "approval":
      return "approval";
    case "code_review":
    case "review":
      return "code_review";
    case "fork_decision":
      return "fork_decision";
    default:
      return "other";
  }
}

function actionableItemKey(entry: UnifiedActionableItem): string {
  return entry.source === "workspace"
    ? `ws:${entry.workspace_id}:${entry.item.id}`
    : `collab:${entry.notification.id}`;
}

function isActionableUnread(entry: UnifiedActionableItem): boolean {
  return entry.source === "workspace"
    ? !entry.item.read
    : entry.unread_count > 0 || entry.notification.read_at === null;
}

function buildActionableEntryPath(entry: UnifiedActionableItem): string {
  if (entry.source === "workspace") {
    return inboxPath({
      source: "actionable",
      workspaceId: entry.workspace_id,
      itemId: entry.item.id,
    });
  }
  return inboxPath({
    source: "actionable",
    notificationId: entry.notification.id,
    issueId: entry.notification.can_open ? entry.notification.issue_id : null,
  });
}

function destinationMatchesEntry(
  destination: AccountInboxDestination,
  entry: UnifiedActionableItem,
): boolean {
  if (entry.source === "workspace") {
    return (
      destination.itemId === entry.item.id &&
      (!destination.workspaceId || destination.workspaceId === entry.workspace_id)
    );
  }
  return destination.notificationId === entry.notification.id;
}

function canSnoozeActionableEntry(entry: UnifiedActionableItem): boolean {
  if (entry.source === "workspace") return true;
  return Boolean(entry.notification.can_open && entry.notification.issue_id);
}

function canArchiveActionableEntry(entry: UnifiedActionableItem): boolean {
  if (entry.source === "workspace") return true;
  return Boolean(entry.notification.issue_id);
}

function buildCollaborationDestination(
  entry: UnifiedActionableCollaborationItem,
): AccountInboxDestination {
  const n = entry.notification;
  return {
    view: "inbox",
    source: "collaboration",
    workspaceId: null,
    inboxFilter: "all",
    itemId: null,
    notificationId: n.id,
    windowPosition: null,
    issueId: n.can_open ? n.issue_id : null,
    commentId: n.can_open && n.source_kind === "comment" ? n.source_id : null,
    ...(n.can_open && n.information_handoff_id
      ? { informationHandoffId: n.information_handoff_id }
      : n.can_open && n.run_id
        ? { runId: n.run_id }
        : n.can_open && n.source_kind === "body"
          ? { anchor: "description" as const }
          : {}),
  };
}

function ActionableWorkspaceRealtime({ workspaceId }: { workspaceId: string }) {
  const scope = useCollaborationScope();
  useCollaborationRealtime(scope, null);
  useWorkspaceInboxRealtime(workspaceId);
  return null;
}

function ActionableCollaborationRealtime({
  scope,
  issueId,
}: {
  scope: CollaborationScope;
  issueId: string | null;
}) {
  useCollaborationRealtime(scope, issueId);
  return null;
}

export function UnifiedActionableView({
  destination,
  renderHeader,
  onBrowseAll,
  onFallbackToAll,
}: UnifiedActionableViewProps) {
  const { t } = useT("inbox");
  const timeAgo = useTimeAgo();
  const scope = useCollaborationScope();
  const client = useQueryClient();
  const navigation = useNavigation();
  const isCompact = useIsCompact();
  const [chatContainer, setChatContainer] = useState<HTMLDivElement | null>(null);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "multica_inbox_actionable_split_v1",
  });

  const markInboxRead = useMarkInboxRead();
  const archiveInbox = useArchiveInbox();
  const snoozeInboxItem = useSnoozeInboxItem("");
  const updateCollabNotifications = useUpdateCollaborationIssueNotifications(scope);
  const collabPreference = useCollaborationNotificationPreference(scope);

  const query = useQuery({
    ...accountActionableInboxOptions(client, scope),
    enabled: scope.userId !== "",
  });

  // Graceful rolling-deploy fallback when talking to an older backend without /api/me/inbox/actionable.
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 404) {
      onFallbackToAll?.();
    }
  }, [query.error, onFallbackToAll]);

  const items = useMemo(() => query.data?.items ?? [], [query.data?.items]);

  const [categoryFilter, setCategoryFilter] = useState<ActionableCategoryFilter>("all");
  const [workspaceFilter, setWorkspaceFilter] = useState<string>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [compactShowDetail, setCompactShowDetail] = useState(
    () => Boolean(destination.itemId || destination.notificationId),
  );
  const [snoozeState, setSnoozeState] = useState<{
    entry: UnifiedActionableItem;
    anchor: HTMLElement | null;
  } | null>(null);
  const [archivingKey, setArchivingKey] = useState<string | null>(null);
  const autoReadAttemptedRef = useRef<Set<string>>(new Set());
  const listItemRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const workspaceOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of items) {
      if (entry.source === "workspace" && !map.has(entry.workspace_id)) {
        map.set(entry.workspace_id, entry.workspace_name);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [items]);

  // Fall back to "all" when the selected workspace no longer has any actionable items,
  // avoiding a hidden/mismatched ghost filter without extra setState-in-effect churn.
  const effectiveWorkspaceFilter = useMemo(() => {
    if (workspaceFilter === "all") return "all";
    return workspaceOptions.some((ws) => ws.id === workspaceFilter) ? workspaceFilter : "all";
  }, [workspaceFilter, workspaceOptions]);

  const categoryCounts = useMemo(() => {
    const counts: Record<Exclude<ActionableCategoryFilter, "all">, number> = {
      approval: 0,
      code_review: 0,
      fork_decision: 0,
      collaboration: 0,
      other: 0,
    };
    for (const entry of items) {
      if (
        effectiveWorkspaceFilter !== "all" &&
        (entry.source !== "workspace" || entry.workspace_id !== effectiveWorkspaceFilter)
      ) {
        continue;
      }
      counts[classifyActionableCategory(entry)] += 1;
    }
    return counts;
  }, [items, effectiveWorkspaceFilter]);

  const visibleCategories = useMemo(
    () =>
      CATEGORY_FILTER_ORDER.filter(
        (cat) => categoryCounts[cat] > 0 || categoryFilter === cat,
      ),
    [categoryCounts, categoryFilter],
  );

  const hasActiveFilters = categoryFilter !== "all" || effectiveWorkspaceFilter !== "all";
  const showFilterBar =
    items.length > 0 &&
    (visibleCategories.length > 1 || workspaceOptions.length > 1 || hasActiveFilters);

  const filteredItems = useMemo(() => {
    if (!hasActiveFilters) return items;
    return items.filter((entry) => {
      if (effectiveWorkspaceFilter !== "all") {
        if (entry.source !== "workspace" || entry.workspace_id !== effectiveWorkspaceFilter) {
          return false;
        }
      }
      if (categoryFilter !== "all") {
        if (classifyActionableCategory(entry) !== categoryFilter) {
          return false;
        }
      }
      return true;
    });
  }, [items, hasActiveFilters, effectiveWorkspaceFilter, categoryFilter]);

  const sections = useMemo(() => {
    const pinned: UnifiedActionableItem[] = [];
    const blocking: UnifiedActionableItem[] = [];
    const decision: UnifiedActionableItem[] = [];
    for (const entry of filteredItems) {
      if (entry.pinned_at) {
        pinned.push(entry);
      } else if (entry.attention_kind === "blocking") {
        blocking.push(entry);
      } else {
        decision.push(entry);
      }
    }
    const groups: { id: string; label: string; entries: UnifiedActionableItem[] }[] = [];
    if (pinned.length > 0) {
      groups.push({ id: "pinned", label: t(($) => $.actionable.pinned_heading), entries: pinned });
    }
    if (blocking.length > 0) {
      groups.push({ id: "blocking", label: t(($) => $.actionable.blocking_heading), entries: blocking });
    }
    if (decision.length > 0) {
      groups.push({ id: "decision", label: t(($) => $.actionable.decision_heading), entries: decision });
    }
    return groups;
  }, [filteredItems, t]);

  const orderedVisibleItems = useMemo(
    () => sections.flatMap((section) => section.entries),
    [sections],
  );

  // Keep local selection in sync with URL navigation (deep links, browser back/forward).
  useEffect(() => {
    if (destination.itemId) {
      const byItem = items.find(
        (entry): entry is UnifiedActionableWorkspaceItem =>
          entry.source === "workspace" &&
          entry.item.id === destination.itemId &&
          (!destination.workspaceId || entry.workspace_id === destination.workspaceId),
      );
      if (byItem) {
        setSelectedKey(actionableItemKey(byItem));
        if (isCompact) setCompactShowDetail(true);
      }
      return;
    }
    if (destination.notificationId) {
      const byNotif = items.find(
        (entry): entry is UnifiedActionableCollaborationItem =>
          entry.source === "collaboration" &&
          entry.notification.id === destination.notificationId,
      );
      if (byNotif) {
        setSelectedKey(actionableItemKey(byNotif));
        if (isCompact) setCompactShowDetail(true);
      }
      return;
    }
    if (isCompact) {
      setCompactShowDetail(false);
    }
  }, [destination.itemId, destination.workspaceId, destination.notificationId, items, isCompact]);

  const selected: UnifiedActionableItem | null = useMemo(() => {
    if (orderedVisibleItems.length === 0) return null;
    if (selectedKey) {
      const match = orderedVisibleItems.find((entry) => actionableItemKey(entry) === selectedKey);
      if (match) return match;
    }
    if (destination.itemId) {
      const byItem = orderedVisibleItems.find(
        (entry): entry is UnifiedActionableWorkspaceItem =>
          entry.source === "workspace" &&
          entry.item.id === destination.itemId &&
          (!destination.workspaceId || entry.workspace_id === destination.workspaceId),
      );
      if (byItem) return byItem;
    }
    if (destination.notificationId) {
      const byNotif = orderedVisibleItems.find(
        (entry): entry is UnifiedActionableCollaborationItem =>
          entry.source === "collaboration" &&
          entry.notification.id === destination.notificationId,
      );
      if (byNotif) return byNotif;
    }
    return isCompact ? null : orderedVisibleItems[0] ?? null;
  }, [orderedVisibleItems, selectedKey, destination.itemId, destination.workspaceId, destination.notificationId, isCompact]);

  const activeKey = selected ? actionableItemKey(selected) : null;

  // Replace stale URL deep-link params when the referenced actionable item
  // disappears (archived, snoozed, or gate resolved). Do not rewrite the URL
  // while local filters are hiding an otherwise existing item.
  useEffect(() => {
    if (query.isPending || query.isError || hasActiveFilters) return;
    const hasRouteSelection = Boolean(destination.itemId || destination.notificationId);
    if (!hasRouteSelection) return;
    if (selected && destinationMatchesEntry(destination, selected)) return;
    const fallbackPath = selected && !isCompact
      ? buildActionableEntryPath(selected)
      : inboxPath({ source: "actionable" });
    navigation.replace(fallbackPath);
  }, [query.isPending, query.isError, hasActiveFilters, destination, selected, isCompact, navigation]);

  // Automatically mark the active workspace actionable entry as read on view.
  // Collaboration notifications require an explicit Mark as read action so
  // viewing them in Actionable matches the Collaboration inbox contract.
  useEffect(() => {
    if (!selected || selected.source !== "workspace") return;
    if (isCompact && !compactShowDetail) return;
    if (!isActionableUnread(selected)) return;
    const key = actionableItemKey(selected);
    if (autoReadAttemptedRef.current.has(key)) return;
    autoReadAttemptedRef.current.add(key);

    markInboxRead.mutate({ id: selected.item.id, workspaceId: selected.workspace_id });
  }, [selected, isCompact, compactShowDetail, markInboxRead]);

  function getReasonLabel(entry: UnifiedActionableItem): string {
    if (KNOWN_REASON_KEYS.has(entry.attention_reason)) {
      const reasons = t(($) => $.actionable.reasons, { returnObjects: true }) as Record<string, string>;
      const mapped = reasons[entry.attention_reason];
      if (mapped) return mapped;
    }
    switch (entry.attention_kind) {
      case "blocking":
        return t(($) => $.actionable.badge_blocking);
      case "decision":
        return t(($) => $.actionable.badge_decision);
      default:
        return t(($) => $.actionable.badge_follow_up);
    }
  }

  function handleSelect(entry: UnifiedActionableItem) {
    setSelectedKey(actionableItemKey(entry));
    if (isCompact) setCompactShowDetail(true);
    if (!destinationMatchesEntry(destination, entry)) {
      navigation.push(buildActionableEntryPath(entry));
    }
  }

  async function handleArchive(entry: UnifiedActionableItem) {
    if (!canArchiveActionableEntry(entry)) return;
    const key = actionableItemKey(entry);
    if (archivingKey === key) return;
    setArchivingKey(key);
    try {
      if (entry.source === "workspace") {
        await archiveInbox.mutateAsync({ id: entry.item.id, workspaceId: entry.workspace_id });
      } else if (entry.notification.issue_id) {
        await updateCollabNotifications.mutateAsync({
          issueId: entry.notification.issue_id,
          action: "archive",
        });
      }
      toast.success(t(($) => $.toasts.archived));
    } catch {
      toast.error(t(($) => $.errors.archive_failed));
    } finally {
      setArchivingKey((current) => (current === key ? null : current));
    }
  }

  const snoozePickerTarget: SnoozePickerTarget | null = useMemo(() => {
    if (!snoozeState) return null;
    const { entry, anchor } = snoozeState;
    if (entry.source === "workspace") {
      return {
        key: actionableItemKey(entry),
        snoozedUntil: entry.item.snoozed_until,
        snoozeNote: entry.item.snooze_note,
        anchor,
      };
    }
    return {
      key: actionableItemKey(entry),
      snoozedUntil: entry.notification.snoozed_until ?? null,
      snoozeNote: entry.notification.snooze_note ?? null,
      anchor,
    };
  }, [snoozeState]);

  async function handleSnoozeSave(until: string, note?: string) {
    if (!snoozeState) return;
    const { entry } = snoozeState;
    if (entry.source === "workspace") {
      await snoozeInboxItem.mutateAsync({
        id: entry.item.id,
        workspaceId: entry.workspace_id,
        snoozedUntil: until,
        expectedRevision: entry.item.snooze_revision ?? 0,
        ...(note !== undefined ? { note } : {}),
      });
    } else if (entry.notification.can_open && entry.notification.issue_id) {
      await collabPreference.mutateAsync({
        issueId: entry.notification.issue_id,
        action: "snooze",
        snoozedUntil: until,
        expectedRevision: entry.notification.snooze_revision ?? 0,
        ...(note !== undefined ? { note } : {}),
      });
    }
  }

  function openSnoozeForEntry(entry: UnifiedActionableItem, anchor?: HTMLElement | null) {
    if (!canSnoozeActionableEntry(entry)) return;
    const key = actionableItemKey(entry);
    const resolvedAnchor =
      anchor ??
      listItemRefs.current.get(key)?.querySelector<HTMLElement>("[data-actionable-snooze]") ??
      listItemRefs.current.get(key) ??
      null;
    setSnoozeState({ entry, anchor: resolvedAnchor });
  }

  const keyboardStateRef = useRef<{
    orderedVisibleItems: UnifiedActionableItem[];
    selected: UnifiedActionableItem | null;
    snoozeOpen: boolean;
    onSelect: (entry: UnifiedActionableItem) => void;
    onArchive: (entry: UnifiedActionableItem) => void;
    onSnooze: (entry: UnifiedActionableItem) => void;
  }>({
    orderedVisibleItems: [],
    selected: null,
    snoozeOpen: false,
    onSelect: handleSelect,
    onArchive: (entry) => { void handleArchive(entry); },
    onSnooze: (entry) => openSnoozeForEntry(entry),
  });

  useEffect(() => {
    keyboardStateRef.current = {
      orderedVisibleItems,
      selected,
      snoozeOpen: snoozeState !== null,
      onSelect: handleSelect,
      onArchive: (entry) => { void handleArchive(entry); },
      onSnooze: (entry) => openSnoozeForEntry(entry),
    };
  });

  // Keyboard navigation flow: j/k (or ArrowDown/ArrowUp) to move between items,
  // e (archiveInboxItem) to archive, h to open Snooze picker.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isImeComposing(event)) return;
      if (isEditableShortcutTarget(event.target)) return;
      if (isPortalLayerShortcutTarget(event.target)) return;
      if (useModalStore.getState().modal) return;
      const state = keyboardStateRef.current;
      if (state.snoozeOpen) return;

      if (shortcutMatchesEvent(getShortcut("archiveInboxItem"), event)) {
        if (!state.selected || !canArchiveActionableEntry(state.selected)) return;
        event.preventDefault();
        state.onArchive(state.selected);
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();

      if (key === "j" || event.key === "ArrowDown") {
        if (state.orderedVisibleItems.length === 0) return;
        event.preventDefault();
        const currentIdx = state.selected
          ? state.orderedVisibleItems.findIndex(
              (entry) => actionableItemKey(entry) === actionableItemKey(state.selected!),
            )
          : -1;
        const nextIdx =
          currentIdx < 0
            ? 0
            : Math.min(currentIdx + 1, state.orderedVisibleItems.length - 1);
        const next = state.orderedVisibleItems[nextIdx];
        if (next) {
          state.onSelect(next);
          listItemRefs.current.get(actionableItemKey(next))?.scrollIntoView?.({ block: "nearest" });
        }
        return;
      }

      if (key === "k" || event.key === "ArrowUp") {
        if (state.orderedVisibleItems.length === 0) return;
        event.preventDefault();
        const currentIdx = state.selected
          ? state.orderedVisibleItems.findIndex(
              (entry) => actionableItemKey(entry) === actionableItemKey(state.selected!),
            )
          : state.orderedVisibleItems.length;
        const prevIdx = Math.max(currentIdx - 1, 0);
        const prev = state.orderedVisibleItems[prevIdx];
        if (prev) {
          state.onSelect(prev);
          listItemRefs.current.get(actionableItemKey(prev))?.scrollIntoView?.({ block: "nearest" });
        }
        return;
      }

      if (key === "h") {
        if (!state.selected || !canSnoozeActionableEntry(state.selected)) return;
        event.preventDefault();
        state.onSnooze(state.selected);
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const refreshHandle = {
    onRefresh: () => void query.refetch(),
    isFetching: query.isFetching,
  };

  function getCategoryFilterLabel(cat: ActionableCategoryFilter): string {
    switch (cat) {
      case "all":
        return t(($) => $.actionable.filters.all);
      case "approval":
        return t(($) => $.actionable.filters.approval);
      case "code_review":
        return t(($) => $.actionable.filters.code_review);
      case "fork_decision":
        return t(($) => $.actionable.filters.fork_decision);
      case "collaboration":
        return t(($) => $.actionable.filters.collaboration);
      case "other":
        return t(($) => $.actionable.filters.other);
    }
  }

  const listPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-col border-r bg-background">
      {renderHeader(undefined, refreshHandle)}
      {showFilterBar && (
        <div
          role="region"
          aria-label={t(($) => $.actionable.filters.region_label)}
          className="flex shrink-0 flex-col gap-1.5 border-b px-2.5 py-2"
        >
          {(workspaceOptions.length > 1 || effectiveWorkspaceFilter !== "all") && (
            <select
              aria-label={t(($) => $.actionable.filters.workspace_label)}
              value={effectiveWorkspaceFilter}
              onChange={(event) => setWorkspaceFilter(event.target.value)}
              className="h-7 w-full min-w-0 truncate rounded-md border border-border bg-muted/40 px-2 text-label font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <option value="all">{t(($) => $.actionable.filters.all_workspaces)}</option>
              {workspaceOptions.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </select>
          )}
          {(visibleCategories.length > 1 || categoryFilter !== "all") && (
            <div className="flex flex-wrap items-center gap-1">
              {(["all", ...visibleCategories] as ActionableCategoryFilter[]).map((cat) => {
                const active = categoryFilter === cat;
                const count =
                  cat === "all"
                    ? effectiveWorkspaceFilter === "all"
                      ? items.length
                      : Object.values(categoryCounts).reduce((sum, n) => sum + n, 0)
                    : categoryCounts[cat];
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setCategoryFilter((current) => (current === cat && cat !== "all" ? "all" : cat))
                    }
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-caption font-medium transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                      active
                        ? "bg-surface-selected text-surface-selected-foreground"
                        : "bg-muted/60 text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                    )}
                  >
                    <span>{getCategoryFilterLabel(cat)}</span>
                    <span className="text-micro tabular-nums opacity-75">{count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      <div
        role="region"
        aria-label={t(($) => $.unified.actionable)}
        className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
      >
        {query.isPending ? (
          <div className="space-y-2 px-1 py-2">
            <Skeleton className="h-16 w-full rounded-md" />
            <Skeleton className="h-16 w-full rounded-md" />
            <Skeleton className="h-16 w-full rounded-md" />
          </div>
        ) : query.isError ? (
          <div role="status" className="flex flex-col items-start gap-2.5 px-3 py-8 text-body text-muted-foreground">
            <div className="flex items-center gap-2 text-destructive">
              <AlertCircle aria-hidden className="size-4 shrink-0" />
              <span>{t(($) => $.actionable.load_failed)}</span>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                <RefreshCw aria-hidden className="mr-1.5 size-3.5" />
                {t(($) => $.unified.retry)}
              </Button>
              <Button variant="ghost" size="sm" onClick={onBrowseAll}>
                {t(($) => $.actionable.view_all)}
              </Button>
            </div>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
            <CheckCircle2 aria-hidden className="mb-3 size-8 text-faint-foreground" />
            <p className="text-body font-medium text-foreground">{t(($) => $.actionable.empty_title)}</p>
            <p className="mt-1 max-w-xs text-caption text-muted-foreground">
              {t(($) => $.actionable.empty_description)}
            </p>
            <Button variant="outline" size="sm" className="mt-4" onClick={onBrowseAll}>
              {t(($) => $.actionable.view_all)}
            </Button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
            <p className="text-body font-medium text-foreground">
              {t(($) => $.actionable.filters.empty_title)}
            </p>
            <p className="mt-1 max-w-xs text-caption text-muted-foreground">
              {t(($) => $.actionable.filters.empty_description)}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                setCategoryFilter("all");
                setWorkspaceFilter("all");
              }}
            >
              {t(($) => $.actionable.filters.clear)}
            </Button>
          </div>
        ) : (
          <div className="space-y-3" role="list">
            {sections.map((section) => (
              <div key={section.id} className="space-y-1">
                <div className="flex items-center justify-between px-2 py-1 text-label font-medium text-muted-foreground">
                  <span>{section.label}</span>
                  <span className="text-caption tabular-nums">{section.entries.length}</span>
                </div>
                {section.entries.map((entry) => {
                  const key = actionableItemKey(entry);
                  const isActive = key === activeKey;
                  const unread = isActionableUnread(entry);
                  const isBlocking = entry.attention_kind === "blocking";
                  const isDecision = entry.attention_kind === "decision";
                  const sourceLabel =
                    entry.source === "workspace"
                      ? entry.workspace_name
                      : t(($) => $.actionable.source_collaboration);
                  const title =
                    entry.source === "workspace"
                      ? getInboxDisplayTitle(entry.item)
                      : (entry.notification.issue_title ?? t(($) => $.actionable.source_collaboration));
                  const reasonLabel = getReasonLabel(entry);

                  const allowArchive = canArchiveActionableEntry(entry);
                  const allowSnooze = canSnoozeActionableEntry(entry);
                  const isArchiving = archivingKey === key;

                  return (
                    <div
                      key={key}
                      ref={(node) => {
                        if (node) listItemRefs.current.set(key, node);
                        else listItemRefs.current.delete(key);
                      }}
                      role="listitem"
                      data-active={isActive ? "" : undefined}
                      data-actionable-source={entry.source}
                      data-attention-kind={entry.attention_kind}
                      className={cn(
                        "group relative flex w-full items-stretch rounded-md transition-colors",
                        "hover:bg-surface-hover",
                        "data-active:bg-surface-selected data-active:text-surface-selected-foreground data-active:hover:bg-surface-selected",
                      )}
                    >
                      <button
                        type="button"
                        aria-current={isActive ? "true" : undefined}
                        onClick={() => handleSelect(entry)}
                        className={cn(
                          "flex min-w-0 flex-1 flex-col gap-1.5 rounded-md px-2.5 py-2 text-left",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        )}
                      >
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {unread && (
                              <span
                                aria-hidden
                                className="size-1.5 shrink-0 rounded-full bg-brand"
                              />
                            )}
                            <span className="max-w-[140px] truncate rounded bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
                              {sourceLabel}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 rounded px-1.5 py-0.5 text-micro font-medium",
                                isBlocking
                                  ? "bg-destructive/12 text-destructive-foreground"
                                  : isDecision
                                    ? "bg-brand/12 text-brand"
                                    : "bg-muted text-muted-foreground",
                              )}
                            >
                              {reasonLabel}
                            </span>
                          </div>
                          <div
                            className={cn(
                              "flex shrink-0 items-center gap-1 text-micro text-muted-foreground",
                              (allowArchive || allowSnooze) &&
                                "[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0",
                            )}
                          >
                            {entry.pinned_at && <Pin aria-hidden className="size-3" />}
                            <span className="tabular-nums">{timeAgo(entry.attention_at)}</span>
                          </div>
                        </div>
                        <p
                          className={cn(
                            "line-clamp-2 text-body leading-snug text-foreground",
                            (unread || isActive) && "font-medium",
                          )}
                        >
                          {title}
                        </p>
                      </button>
                      {(allowArchive || allowSnooze) && (
                        <div className="pointer-events-none absolute right-1.5 top-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:shrink-0 [@media(hover:none)]:self-center [@media(hover:none)]:pr-1.5 [@media(hover:none)]:opacity-100">
                          {allowSnooze && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              data-actionable-snooze=""
                              aria-label={t(($) => $.snooze.action)}
                              title={t(($) => $.snooze.action)}
                              disabled={snoozeInboxItem.isPending || collabPreference.isPending}
                              className="size-6 bg-background/85 text-muted-foreground hover:text-foreground [@media(hover:none)]:size-8 [@media(hover:none)]:bg-transparent"
                              onClick={(event) => {
                                event.stopPropagation();
                                openSnoozeForEntry(entry, event.currentTarget);
                              }}
                            >
                              <Clock className="size-3.5" aria-hidden="true" />
                            </Button>
                          )}
                          {allowArchive && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t(($) => $.context_menu.archive)}
                              title={t(($) => $.context_menu.archive)}
                              disabled={isArchiving}
                              className="size-6 bg-background/85 text-muted-foreground hover:text-foreground [@media(hover:none)]:size-8 [@media(hover:none)]:bg-transparent"
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleArchive(entry);
                              }}
                            >
                              <Archive className="size-3.5" aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const readableCollaborationIssueId = selected?.source === "collaboration" && selected.notification.can_open
    ? selected.notification.issue_id
    : null;
  const detailPane = (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {isCompact && selected && (
        <PageHeader
          leading={
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 gap-1.5 text-muted-foreground"
              onClick={() => {
                setCompactShowDetail(false);
                navigation.replace(inboxPath({ source: "actionable" }));
              }}
            >
              <ArrowLeft aria-hidden className="size-4" />
              {t(($) => $.page.back)}
            </Button>
          }
        />
      )}
      {!selected ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-body text-muted-foreground">
          {items.length === 0 ? t(($) => $.actionable.empty_title) : t(($) => $.actionable.select_prompt)}
        </div>
      ) : selected.source === "workspace" ? (
        <WorkspaceScopeProvider
          key={`${scope.apiScope}:${scope.userId}:${selected.workspace_id}`}
          scope={{ id: selected.workspace_id, slug: selected.workspace_slug }}
        >
          <ActionableWorkspaceRealtime workspaceId={selected.workspace_id} />
          {selected.item.issue_id ? (
            <ErrorBoundary>
              <div className="flex min-h-0 flex-1 flex-col">
                {hasActiveInboxDecisionGate(selected.item) && (
                  <InboxDecisionBanner
                    item={selected.item}
                    workspaceId={selected.workspace_id}
                  />
                )}
                <div className="flex min-h-0 flex-1 flex-col">
                  <IssueDetail
                    key={`${selected.workspace_id}:${selected.item.issue_id}`}
                    issueId={selected.item.issue_id}
                    workspaceScope={{
                      id: selected.workspace_id,
                      slug: selected.workspace_slug,
                    }}
                    defaultSidebarOpen={false}
                    layoutId="multica_inbox_actionable_issue_detail_layout"
                    highlightCommentId={selected.item.details?.comment_id ?? undefined}
                  />
                </div>
              </div>
            </ErrorBoundary>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-6">
              <h2 className="text-title font-semibold">
                {getInboxDisplayTitle(selected.item)}
              </h2>
              {selected.item.type === "agent_approval_required" ||
              Boolean(selected.item.pending_approval_id) ? (
                <InboxApprovalDetail
                  item={selected.item}
                  workspaceId={selected.workspace_id}
                />
              ) : (
                selected.item.body && (
                  <div className="mt-4 whitespace-pre-wrap text-body leading-relaxed text-foreground">
                    {selected.item.body}
                  </div>
                )
              )}
            </div>
          )}
          <ModalRegistry workspaceOnly />
          <SelectionActionHost />
          <FloatingChat container={chatContainer} />
        </WorkspaceScopeProvider>
      ) : (
        <CollaborationSelectionHost scope={scope} issueId={readableCollaborationIssueId} chatContainer={chatContainer}>
          <ActionableCollaborationRealtime scope={scope} issueId={readableCollaborationIssueId} />
          <section
            data-tab-scroll-root="account-detail"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-10 pt-4 lg:px-8"
          >
            {readableCollaborationIssueId ? (
              <CollaborationDetail
                key={`${scope.apiScope}:${scope.userId}:${readableCollaborationIssueId}`}
                scope={scope}
                destination={buildCollaborationDestination(selected)}
              />
            ) : (
              <p className="py-8 text-body text-muted-foreground">
                {t(($) => $.actionable.select_prompt)}
              </p>
            )}
          </section>
        </CollaborationSelectionHost>
      )}
    </div>
  );

  const snoozePicker = (
    <InboxSnoozePicker
      target={snoozePickerTarget}
      busy={snoozeInboxItem.isPending || collabPreference.isPending}
      onClose={() => setSnoozeState(null)}
      onSave={handleSnoozeSave}
      onRefresh={async () => {
        await query.refetch();
      }}
    />
  );

  const panes = isCompact
    ? (compactShowDetail && selected ? detailPane : listPane)
    : (
      <ResizablePanelGroup
        orientation="horizontal"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
        className="min-h-0 flex-1"
      >
        <ResizablePanel
          id="actionable-list"
          defaultSize={340}
          minSize={260}
          maxSize={500}
          groupResizeBehavior="preserve-pixel-size"
        >
          {listPane}
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="actionable-detail" minSize="40%">
          {detailPane}
        </ResizablePanel>
      </ResizablePanelGroup>
    );

  return (
    <div ref={setChatContainer} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {panes}
      {snoozePicker}
    </div>
  );
}
