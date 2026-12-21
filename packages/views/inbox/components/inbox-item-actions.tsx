"use client";

import { Archive, ArchiveRestore, BellRing, Check, CircleAlert, CircleDot, Clock, ExternalLink, Pin, PinOff } from "lucide-react";
import { isInboxItemPinned } from "@multica/core/inbox/queries";
import type { InboxAttention } from "@multica/core/inbox";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import type { InboxItem } from "@multica/core/types";
import type { RowActionItem } from "../../common/row-actions-menu";
import { useIntentNavigate } from "../../navigation";
import { useT } from "../../i18n";
import type { InboxView } from "./inbox-view";
import { getInboxDestination } from "./inbox-display";

export const INBOX_MENU_CONTENT_CLASS = "[@media(pointer:coarse)]:[&_[role=menuitem]]:min-h-11";

/** Row-level actions the menus invoke, all keyed by inbox item id. */
export interface InboxRowActions {
  onMarkRead: (id: string) => void;
  onMarkUnread: (id: string) => void;
  /**
   * Archive in the main list, unarchive in the archived one — the same
   * reversal-of-the-current-view the row's inline button performs.
   */
  onAction: (id: string) => void;
  onSnooze?: (id: string, anchor?: HTMLElement) => void;
  onUnsnooze?: (id: string) => void;
  onTogglePin?: (item: InboxItem) => void;
  isPinPending?: (item: InboxItem) => boolean;
}

/** One definition for the hover button, context menu and touch menu. */
export function useInboxPinAction(item: InboxItem, actions: InboxRowActions | null): RowActionItem | null {
  const { t } = useT("inbox");
  if (!actions?.onTogglePin) return null;
  const pinned = isInboxItemPinned(item);
  return {
    key: "pin-toggle",
    label: pinned ? t(($) => $.pin.unpin) : t(($) => $.pin.pin),
    icon: pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5 -rotate-45" />,
    disabled: actions.isPinPending?.(item) === true,
    onSelect: () => actions.onTogglePin?.(item),
  };
}

/**
 * The actions an inbox row offers, grouped the way separators divide them.
 *
 * Shared by the desktop right-click menu and the compact per-row menu that
 * stands in for the hover button wherever the pointer cannot hover, so the two
 * can never drift: a pointer with no hover state gets exactly the actions a
 * right-click gives.
 *
 * `actions` may be null (no provider); the row then has nothing to offer.
 */
export function useInboxItemActions(
  item: InboxItem,
  view: InboxView,
  actions: InboxRowActions | null,
  attention: InboxAttention | null = null,
): RowActionItem[][] {
  const { t } = useT("inbox");
  // Null-safe slug (not useWorkspacePaths, which throws): keeps the menus
  // renderable outside a workspace route; the item just doesn't show.
  const slug = useWorkspaceSlug();
  const intentNavigate = useIntentNavigate();
  const pinAction = useInboxPinAction(item, actions);
  if (!actions) return [];

  const issueHref = slug ? getInboxDestination(item, paths.workspace(slug)) : null;
  const isArchivedView = view === "archived";
  const isSnoozedView = view === "snoozed";

  const groups: RowActionItem[][] = [];
  const currentAttention = view === "inbox" ? attention : null;
  if (currentAttention) groups.push([{
    key: "attention",
    label: t(($) => $.list.attention.reasons[currentAttention.reason]),
    icon: (
      <CircleAlert
        className={
          currentAttention.kind === "blocking"
            ? "h-4 w-4 text-destructive"
            : "h-4 w-4 text-brand"
        }
      />
    ),
    onSelect: () => {},
    disabled: true,
  }]);
  if (pinAction) groups.push([pinAction]);

  // An explicit "Open in new tab" CTA is a foreground open — focus follows,
  // per the navigation spec's right-click row. Only rows that reference an
  // issue have somewhere to open.
  if (issueHref) {
    groups.push([
      {
        key: "open-in-new-tab",
        label: t(($) => $.context_menu.open_in_new_tab),
        icon: <ExternalLink className="h-4 w-4" />,
        onSelect: () => intentNavigate(issueHref, "foreground-tab"),
      },
    ]);
  }

  // The read toggle is main-view only. Archived rows deliberately render as
  // read (archiving preserves `read` so a restore can bring the real state
  // back) and the unread count excludes archived items — so a toggle here
  // would report success and change nothing on screen.
  if (!isArchivedView) {
    groups.push([
      item.read === true
        ? {
            key: "mark-unread",
            label: t(($) => $.context_menu.mark_unread),
            icon: <CircleDot className="h-4 w-4" />,
            onSelect: () => actions.onMarkUnread(item.id),
          }
        : {
            key: "mark-read",
            label: t(($) => $.context_menu.mark_read),
            icon: <Check className="h-4 w-4" />,
            onSelect: () => actions.onMarkRead(item.id),
          },
    ]);
  }

  if (!isArchivedView && actions.onSnooze) {
    const snoozeActions: RowActionItem[] = [
      {
        key: "snooze",
        label: isSnoozedView
          ? t(($) => $.snooze.change_time_menu)
          : t(($) => $.snooze.menu),
        icon: <Clock className="h-4 w-4" />,
        onSelect: () => actions.onSnooze?.(item.id),
      },
    ];
    if (isSnoozedView && actions.onUnsnooze) {
      snoozeActions.push({
        key: "remind-now",
        label: t(($) => $.snooze.remind_now),
        icon: <BellRing className="h-4 w-4" />,
        onSelect: () => actions.onUnsnooze?.(item.id),
      });
    }
    groups.push(snoozeActions);
  }

  groups.push([
    {
      key: "archive-toggle",
      label: isArchivedView
        ? t(($) => $.context_menu.unarchive)
        : t(($) => $.context_menu.archive),
      icon: isArchivedView ? (
        <ArchiveRestore className="h-4 w-4" />
      ) : (
        <Archive className="h-4 w-4" />
      ),
      onSelect: () => actions.onAction(item.id),
    },
  ]);

  return groups;
}
