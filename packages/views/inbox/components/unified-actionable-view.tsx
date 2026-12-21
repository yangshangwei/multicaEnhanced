"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDefaultLayout } from "react-resizable-panels";
import { AlertCircle, ArrowLeft, CheckCircle2, Pin, RefreshCw } from "lucide-react";
import { ApiError } from "@multica/core/api";
import { useCollaborationScope, type CollaborationScope } from "@multica/core/collaboration";
import {
  accountActionableInboxOptions,
  useWorkspaceInboxRealtime,
  type UnifiedActionableCollaborationItem,
  type UnifiedActionableItem,
  type UnifiedActionableWorkspaceItem,
} from "@multica/core/inbox";
import { WorkspaceScopeProvider, type AccountInboxDestination } from "@multica/core/paths";
import { useCollaborationRealtime } from "@multica/core/realtime";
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
import { CollaborationDetail } from "../../collaboration/collaboration-detail";
import { useT } from "../../i18n";
import { IssueDetail } from "../../issues/components";
import { ModalRegistry } from "../../modals/registry";
import { SelectionActionHost } from "../../selection-actions/selection-action-host";
import {
  hasActiveInboxDecisionGate,
  InboxApprovalDetail,
  InboxDecisionBanner,
} from "./inbox-decision-banner";
import { getInboxDisplayTitle } from "./inbox-display";
import { useTimeAgo } from "./inbox-list-item";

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
  const isCompact = useIsCompact();
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: "multica_inbox_actionable_split_v1",
  });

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

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [compactShowDetail, setCompactShowDetail] = useState(false);

  const selected: UnifiedActionableItem | null = useMemo(() => {
    if (items.length === 0) return null;
    if (selectedKey) {
      const match = items.find((entry) => actionableItemKey(entry) === selectedKey);
      if (match) return match;
    }
    if (destination.itemId) {
      const byItem = items.find(
        (entry): entry is UnifiedActionableWorkspaceItem =>
          entry.source === "workspace" &&
          entry.item.id === destination.itemId &&
          (!destination.workspaceId || entry.workspace_id === destination.workspaceId),
      );
      if (byItem) return byItem;
    }
    if (destination.notificationId) {
      const byNotif = items.find(
        (entry): entry is UnifiedActionableCollaborationItem =>
          entry.source === "collaboration" &&
          entry.notification.id === destination.notificationId,
      );
      if (byNotif) return byNotif;
    }
    return isCompact ? null : items[0] ?? null;
  }, [items, selectedKey, destination.itemId, destination.workspaceId, destination.notificationId, isCompact]);

  const activeKey = selected ? actionableItemKey(selected) : null;

  const sections = useMemo(() => {
    const pinned: UnifiedActionableItem[] = [];
    const blocking: UnifiedActionableItem[] = [];
    const decision: UnifiedActionableItem[] = [];
    for (const entry of items) {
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
  }, [items, t]);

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
  }

  const refreshHandle = {
    onRefresh: () => void query.refetch(),
    isFetching: query.isFetching,
  };

  const listPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-col border-r bg-background">
      {renderHeader(undefined, refreshHandle)}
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
        ) : (
          <div className="space-y-3" role="list">
            {sections.map((section) => (
              <div key={section.id} className="space-y-1">
                <div className="flex items-center justify-between px-2 py-1 text-micro font-medium uppercase tracking-wider text-muted-foreground">
                  <span>{section.label}</span>
                  <span className="tabular-nums">{section.entries.length}</span>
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

                  return (
                    <button
                      key={key}
                      type="button"
                      role="listitem"
                      data-active={isActive ? "" : undefined}
                      data-actionable-source={entry.source}
                      data-attention-kind={entry.attention_kind}
                      aria-current={isActive ? "true" : undefined}
                      onClick={() => handleSelect(entry)}
                      className={cn(
                        "group flex w-full flex-col gap-1.5 rounded-md px-2.5 py-2 text-left transition-colors",
                        "hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        "data-active:bg-accent data-active:font-medium data-active:text-accent-foreground data-active:hover:bg-accent",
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
                                ? "bg-destructive/12 text-destructive"
                                : isDecision
                                  ? "bg-brand/12 text-brand"
                                  : "bg-muted text-muted-foreground",
                            )}
                          >
                            {reasonLabel}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 text-micro text-muted-foreground">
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
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const detailPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {isCompact && selected && (
        <div className="flex shrink-0 items-center border-b px-3 py-2">
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5 text-muted-foreground"
            onClick={() => setCompactShowDetail(false)}
          >
            <ArrowLeft aria-hidden className="size-4" />
            {t(($) => $.page.back)}
          </Button>
        </div>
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
        </WorkspaceScopeProvider>
      ) : (
        <>
          <ActionableCollaborationRealtime
            scope={scope}
            issueId={selected.notification.can_open ? selected.notification.issue_id : null}
          />
          <section
            data-tab-scroll-root="account-detail"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-10 pt-4 lg:px-8"
          >
            {selected.notification.can_open && selected.notification.issue_id ? (
              <CollaborationDetail
                key={`${scope.apiScope}:${scope.userId}:${selected.notification.issue_id}`}
                scope={scope}
                destination={buildCollaborationDestination(selected)}
              />
            ) : (
              <p className="py-8 text-body text-muted-foreground">
                {t(($) => $.actionable.select_prompt)}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );

  if (isCompact) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {compactShowDetail && selected ? detailPane : listPane}
      </div>
    );
  }

  return (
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
}
