"use client";

import { useCallback, useContext, useId, useRef } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useIntentPrefetch } from "@multica/core/hooks/use-intent-prefetch";
import { issueDetailOptions, issueTimelineOptions } from "@multica/core/issues/queries";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { StatusIcon } from "../../issues/components/status-icon";
import { statusPillClassName } from "../../issues/components/status-pill";
import {
  IssueAgentActivityIndicator,
} from "../../issues/components/issue-agent-activity-indicator";
import { ActorAvatar } from "../../common/actor-avatar";
import { Archive, ArchiveRestore, Clock, Pin } from "lucide-react";
import type { InboxItem } from "@multica/core/types";
import type { InboxView } from "./inbox-view";
import { InboxDetailLabel } from "./inbox-detail-label";
import { InboxMessagePreview } from "./inbox-message-preview";
import { getInboxDisplayTitle, getInboxDestination } from "./inbox-display";
import { useInboxContextMenu, useInboxRowActions } from "./inbox-context-menu";
import { useStatusLabel } from "../../issues/utils/status-label";
import { InboxRowMenu } from "./inbox-row-menu";
import { useT } from "../../i18n";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import { resolveClickIntent, useIntentNavigate } from "../../navigation";
import { formatInboxReminderTime } from "./inbox-reminder-time";
import { inboxGroupKey, isInboxItemPinned } from "@multica/core/inbox/queries";
import { useInboxPinAction } from "./inbox-item-actions";
import type { InboxAttention } from "@multica/core/inbox";
import { cn } from "@multica/ui/lib/utils";

// Hook returning a localized relative-time formatter — the i18n equivalent
// of the previous static `timeAgo` function. Returning a function (rather
// than a string) keeps call-site usage identical: `timeAgo(dateStr)`.
export function useTimeAgo() {
  const { t } = useT("inbox");
  return (dateStr: string): string => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return t(($) => $.list.time.just_now);
    if (minutes < 60) return t(($) => $.list.time.minutes, { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t(($) => $.list.time.hours, { count: hours });
    const days = Math.floor(hours / 24);
    return t(($) => $.list.time.days, { count: days });
  };
}

export function InboxListItem({
  item,
  view,
  isSelected,
  onClick,
  onAction,
  position,
  totalCount,
  onSelectionMount,
  onPinMount,
  attention,
}: {
  item: InboxItem;
  view: InboxView;
  isSelected: boolean;
  onClick: () => void;
  // Archive in the main list, unarchive in the archived one — the row action is
  // always the reversal of the current view, so the two lists share this row.
  onAction: () => void;
  position?: number;
  totalCount?: number;
  onSelectionMount?: (id: string, button: HTMLButtonElement | null) => void;
  onPinMount?: (id: string, button: HTMLButtonElement | null) => void;
  attention?: InboxAttention | null;
}) {
  const { t, i18n } = useT("inbox");
  const timeAgo = useTimeAgo();
  // Inbox is a cross-workspace surface, so the catalog is read against the
  // item's OWN workspace rather than the route's. (MUL-6243)
  const { categoryOf: statusCategoryOf, colorOf: statusColorOf } =
    useIssueStatuses(item.workspace_id);
  const statusLabelOf = useStatusLabel(item.workspace_id);
  const openContextMenu = useInboxContextMenu();
  const rowActions = useInboxRowActions();
  const pinAction = useInboxPinAction(item, rowActions);
  const groupKey = inboxGroupKey(item);
  // Null-safe slug (not useWorkspacePaths, which throws): the row renders in
  // tests and could render outside a workspace route; without a slug the
  // modifier-click affordance simply stays off.
  const slug = useWorkspaceSlug();
  const issueHref = slug ? getInboxDestination(item, paths.workspace(slug)) : null;
  const intentNavigate = useIntentNavigate();
  const queryClient = useContext(QueryClientContext);
  const prefetchTargetIssue = useCallback(() => {
    if (!queryClient || !item.issue_id || !item.workspace_id) return;
    void queryClient.prefetchQuery(issueDetailOptions(item.workspace_id, item.issue_id));
    void queryClient.prefetchQuery(issueTimelineOptions(item.issue_id, item.workspace_id));
  }, [queryClient, item.workspace_id, item.issue_id]);
  const prefetchHandlers = useIntentPrefetch(prefetchTargetIssue, {
    enabled: Boolean(queryClient && item.issue_id && item.workspace_id),
  });
  const displayTitle = getInboxDisplayTitle(item);
  const detailId = useId();
  const timeId = useId();
  const selectionButton = useRef<HTMLButtonElement | null>(null);
  const attachSelection = useCallback((button: HTMLButtonElement | null) => {
    selectionButton.current = button;
    onSelectionMount?.(groupKey, button);
  }, [groupKey, onSelectionMount]);
  const attachPin = useCallback((button: HTMLButtonElement | null) => {
    onPinMount?.(groupKey, button);
  }, [groupKey, onPinMount]);
  const isArchivedView = view === "archived";
  const isPinned = isInboxItemPinned(item);
  // Archiving deliberately leaves `read` untouched so unarchiving restores the
  // real unread state, so archived rows would otherwise keep an unread marker
  // the user cannot clear from this view. Suppress the affordance here only.
  const showUnread = item.read !== true && !isArchivedView;
  const ActionIcon = isArchivedView ? ArchiveRestore : Archive;
  const actionLabel = isArchivedView
    ? t(($) => $.list.unarchive_tooltip)
    : t(($) => $.list.archive_tooltip);
  const actorType = item.actor_type ?? item.recipient_type;
  // The glyph is per CATEGORY, so it alone cannot tell "In Review" from a
  // custom "Human Review" — moving between two statuses of the same category
  // left this row pixel-identical and read as "the inbox never updated"
  // (MUL-6395). Colour is what carries a custom status's own identity, exactly
  // as the status-changed detail label already renders it. `colorOf` returns
  // null for a built-in, which keeps it on its semantic token.
  const statusColor = item.issue_status ? statusColorOf(item.issue_status) : null;
  const reminderTime = item.snoozed_until
    ? formatInboxReminderTime(item.snoozed_until, i18n?.language ?? "en")
    : "";
  const actionable = attention != null && !isArchivedView;
  const isBlockingAttention = actionable && attention.kind === "blocking";
  const isDecisionAttention = actionable && attention.kind === "decision";
  const isWaitingAttention = actionable && attention.priority === "waiting";
  const isBrandAttention = isDecisionAttention || isWaitingAttention;
  const attentionReason = attention
    ? t(($) => $.list.attention.reasons[attention.reason])
    : "";
  const attentionLabel = attention
    ? t(($) => $.list.attention.badges[attention.reason])
    : "";
  const snoozeNote = item.snooze_note ? ` · ${item.snooze_note}` : "";
  const detail = view === "snoozed" && reminderTime ? (
    <>{t(($) => $.snooze.remind_at, { time: reminderTime })}{snoozeNote}</>
  ) : (
    <>
      {item.reminded_at && showUnread && <span>{t(($) => $.snooze.reminder)}{snoozeNote} · </span>}
      <InboxDetailLabel item={item} />
    </>
  );

  const row = (
    // The title selects this notification. Other row controls remain siblings
    // rather than descendants of a button/listbox option, where assistive
    // technology can lose their independent semantics.
    <div
      role="listitem"
      aria-posinset={position}
      aria-setsize={totalCount}
      onPointerEnter={prefetchHandlers.onPointerEnter}
      onPointerLeave={prefetchHandlers.onPointerLeave}
      onFocus={prefetchHandlers.onFocus}
      onPointerDown={prefetchHandlers.onPointerDown}
      onClick={(e) => {
        if (e.defaultPrevented) return;
        const control = e.target instanceof Element ? e.target.closest("button, a, input, [role=button]") : null;
        if (control && control !== selectionButton.current) return;
        // Plain click keeps the master-detail selection; a modifier click on
        // a row that references an issue opens that issue as its own tab.
        if (issueHref) {
          const intent = resolveClickIntent(e);
          if (intent !== "push") {
            intentNavigate(issueHref, intent);
            return;
          }
        }
        // Safari does not focus a button on pointer activation.
        selectionButton.current?.focus({ preventScroll: true });
        onClick();
      }}
      onAuxClick={(e) => {
        if (e.defaultPrevented || e.button !== 1 || !issueHref) return;
        e.preventDefault();
        intentNavigate(issueHref, "background-tab");
      }}
      // Right-click opens the list's shared menu (mark read/unread, archive).
      // `select-none` mirrors what Base UI's own trigger used to merge in, so
      // right-clicking a row never starts a text selection.
      onContextMenu={
        openContextMenu ? (e) => openContextMenu(item, e) : undefined
      }
      data-inbox-attention={attention?.priority ?? undefined}
      data-inbox-attention-kind={attention?.kind ?? undefined}
      className={cn(
        "group flex w-full cursor-default select-none items-center gap-3 rounded-md px-2 py-2.5 text-left outline-none transition-colors has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring",
        isSelected ? "bg-surface-selected text-surface-selected-foreground" : "hover:bg-surface-hover data-[popup-open]:bg-surface-hover",
        isBlockingAttention && "bg-destructive/5",
        isBlockingAttention && isSelected && "bg-destructive/10",
        isBrandAttention && "bg-brand/5",
        isBrandAttention && isSelected && "bg-brand/10",
      )}
    >
      <ActorAvatar
        actorType={actorType}
        actorId={item.actor_id ?? item.recipient_id}
        size="lg"
        enableHoverCard
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {showUnread && (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
            )}
            {isPinned && !isArchivedView && (
              <Pin
                aria-hidden="true"
                className="size-3 shrink-0 -rotate-45 fill-current text-muted-foreground"
              />
            )}
            <button
              ref={attachSelection}
              type="button"
              data-inbox-preview=""
              data-inbox-selection={item.id}
              data-inbox-focus-key={groupKey}
              data-inbox-focus-control="selection"
              aria-current={isSelected ? "true" : undefined}
              aria-describedby={`${detailId} ${timeId}${attention ? ` ${detailId}-attention` : ""}`}
              className={cn("truncate text-left text-body outline-none", showUnread || actionable ? "font-medium" : "text-muted-foreground", actionable && "text-foreground")}
            >
              {displayTitle}
            </button>
          </div>
          {attention && (
            <div id={`${detailId}-attention`} className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-caption leading-4">
              <span className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded px-1.5 text-micro font-medium",
                isBlockingAttention
                  ? "bg-destructive/15 text-destructive-foreground"
                  : isBrandAttention
                    ? "bg-brand/15 text-brand"
                    : "text-muted-foreground",
              )}>
                {attentionLabel}
              </span>
              <span data-inbox-preview="" className="min-w-0 truncate text-caption text-muted-foreground">{attentionReason}</span>
            </div>
          )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {pinAction && (
              <button
                ref={attachPin}
                type="button"
                title={pinAction.label}
                aria-label={pinAction.label}
                aria-pressed={isPinned}
                // Native disabled blurs a keyboard-activated button before the
                // confirmed pin can move it. Keep focus while blocking repeats.
                aria-disabled={pinAction.disabled === true}
                data-inbox-focus-key={groupKey}
                data-inbox-focus-control="pin"
                onClick={(event) => {
                  event.stopPropagation();
                  if (pinAction.disabled) return;
                  pinAction.onSelect();
                }}
                onAuxClick={(event) => event.stopPropagation()}
                className="hidden rounded p-0.5 text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground aria-pressed:text-primary aria-disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-ring [@media(hover:hover)]:group-hover:inline-flex [@media(hover:hover)]:group-focus-within:inline-flex"
              >
                {pinAction.icon}
              </button>
            )}
            {!isArchivedView && rowActions?.onSnooze && (
              <button
                type="button"
                title={view === "snoozed" ? t(($) => $.snooze.change_time) : t(($) => $.snooze.action)}
                aria-label={view === "snoozed" ? t(($) => $.snooze.change_time) : t(($) => $.snooze.action)}
                aria-haspopup="dialog"
                aria-expanded="false"
                onClick={(event) => {
                  event.stopPropagation();
                  rowActions.onSnooze?.(item.id, event.currentTarget);
                }}
                className="hidden rounded p-0.5 text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [@media(hover:hover)]:group-hover:inline-flex [@media(hover:hover)]:group-focus-within:inline-flex [@media(hover:hover)]:group-data-[snooze-open]:inline-flex"
              >
                <Clock className="h-3.5 w-3.5" />
              </button>
            )}
            {/* Pointer-only affordance: revealed on hover, and on keyboard
                focus anywhere in the row so it is reachable by Tab. Touch has
                neither, so it stays hidden on a pointer that cannot hover and
                the compact menu below carries the same action. */}
            <button
              type="button"
              title={actionLabel}
              aria-label={actionLabel}
              onClick={(e) => {
                e.stopPropagation();
                onAction();
              }}
              className="hidden rounded p-0.5 text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [@media(hover:hover)]:group-hover:inline-flex [@media(hover:hover)]:group-focus-within:inline-flex"
            >
              <ActionIcon className="h-3.5 w-3.5" />
            </button>
            <InboxRowMenu item={item} view={view} attention={attention} />
            {item.issue_status && (() => {
              const statusCategory = statusCategoryOf(item.issue_status);
              const statusLabel = statusLabelOf(item.issue_status);
              return (
                <span
                  title={statusLabel}
                  data-status-category={statusCategory}
                  style={statusColor ? { color: statusColor } : undefined}
                  className={statusPillClassName(item.issue_status, statusCategory, statusColor)}
                >
                  <StatusIcon
                    status={item.issue_status}
                    category={statusCategory}
                    color={statusColor}
                    inheritColor={!statusColor}
                    className="h-3 w-3 shrink-0"
                  />
                  <span>{statusLabel}</span>
                </span>
              );
            })()}
          </div>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p id={detailId} data-inbox-preview="" className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-caption text-muted-foreground">
            {detail}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* Badge only, no hover card (MUL-5189). "An agent is on this"
                is worth showing while triaging; the card behind it adds only
                elapsed time, which does not change whether you open the row.
                The row already carries the ActorAvatar hover card on the
                left, so a second popup here was mostly noise. */}
            {item.issue_id && (
              <IssueAgentActivityIndicator
                issueId={item.issue_id}
                hoverCard={false}
              />
            )}
            <span id={timeId} className="text-caption text-muted-foreground">
              {timeAgo(item.created_at)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <InboxMessagePreview title={displayTitle} metadata={attentionReason} detail={detail}>
      {row}
    </InboxMessagePreview>
  );
}
