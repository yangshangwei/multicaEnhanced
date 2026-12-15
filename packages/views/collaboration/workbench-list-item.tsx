"use client";

import {
  Archive,
  ArchiveRestore,
  BellRing,
  ChevronRight,
  Clock,
  ExternalLink,
  Pin,
  PinOff,
} from "lucide-react";
import { statusCategoryOfKey } from "@multica/core/issues";
import type {
  CollaborationWorkbench,
  CollaborationWorkbenchFilter,
} from "@multica/core/collaboration";
import type { AccountView } from "@multica/core/paths";
import { accountPath } from "@multica/core/paths";
import type { IssueStatusCategory } from "@multica/core/types";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { cn } from "@multica/ui/lib/utils";
import { RowActionsMenu, type RowActionItem } from "../common/row-actions-menu";
import { INBOX_MENU_CONTENT_CLASS } from "../inbox/components/inbox-item-actions";
import { formatInboxReminderTime } from "../inbox/components/inbox-reminder-time";
import { StatusIcon } from "../issues/components/status-icon";
import { PriorityIcon } from "../issues/components/priority-icon";
import { AppLink } from "../navigation";
import { useT } from "../i18n";
import type { useCollaborationLabels } from "./labels";

export type CollaborationWorkbenchItem = CollaborationWorkbench["items"][number];

export interface WorkbenchItemTriageActions {
  filter: CollaborationWorkbenchFilter;
  pending: boolean;
  snoozeOpen: boolean;
  onTogglePin: (item: CollaborationWorkbenchItem) => void;
  onSnooze: (item: CollaborationWorkbenchItem, anchor: HTMLElement | null) => void;
  onUnsnooze: (item: CollaborationWorkbenchItem) => void;
  onToggleArchive: (item: CollaborationWorkbenchItem) => void;
}

const STATUS_CATEGORIES: readonly IssueStatusCategory[] = [
  "blocked",
  "in_review",
  "in_progress",
  "todo",
  "backlog",
  "done",
  "cancelled",
];

export function resolveWorkbenchStatusCategory(
  status: string,
  statusCategory?: string,
): IssueStatusCategory {
  if (
    statusCategory &&
    (STATUS_CATEGORIES as readonly string[]).includes(statusCategory)
  ) {
    return statusCategory as IssueStatusCategory;
  }
  return statusCategoryOfKey(status);
}

/** Semantic chip tone strictly following Multica DESIGN.md AA text tokens. */
const STATUS_CHIP_TONE: Record<IssueStatusCategory, string> = {
  in_review:
    "bg-warning/15 text-warning-foreground border-warning/35 dark:bg-warning/15 dark:border-warning/35",
  in_progress:
    "bg-info/10 text-info-foreground border-info/25 dark:bg-info/15 dark:border-info/35",
  blocked:
    "bg-destructive/10 text-destructive-foreground border-destructive/25 dark:bg-destructive/15 dark:border-destructive/35",
  done:
    "bg-success/10 text-success-foreground border-success/25 dark:bg-success/15 dark:border-success/35",
  todo:
    "bg-secondary text-muted-foreground border-surface-border",
  backlog:
    "bg-secondary text-muted-foreground border-surface-border",
  cancelled:
    "bg-secondary text-muted-foreground border-surface-border",
};

const STATUS_DOT_TONE: Record<IssueStatusCategory, string> = {
  in_review: "bg-warning",
  in_progress: "bg-brand",
  blocked: "bg-destructive",
  done: "bg-success",
  todo: "bg-faint-foreground",
  backlog: "bg-faint-foreground",
  cancelled: "bg-faint-foreground",
};

const HOVER_ACTION_BUTTON_CLASS =
  "hidden rounded p-0.5 text-muted-foreground outline-none hover:bg-accent hover:text-foreground aria-pressed:text-primary aria-disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-ring [@media(hover:hover)]:group-hover:inline-flex [@media(hover:hover)]:group-focus-within:inline-flex [@media(hover:hover)]:group-data-[snooze-open]:inline-flex";

function getInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return Array.from(trimmed)[0]?.toLocaleUpperCase() ?? "?";
}

function useCompactRelativeTime() {
  const { t, i18n } = useT("collaboration");
  const locale = i18n?.language ?? "en";
  return (iso: string): { short: string; full: string } => {
    const date = new Date(iso);
    const ms = date.getTime();
    if (Number.isNaN(ms)) return { short: "", full: "" };
    const full = date.toLocaleString(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const diffMinutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
    if (diffMinutes < 1) return { short: t(($) => $.page.timeJustNow), full };
    if (diffMinutes < 60) return { short: t(($) => $.page.timeMinutes, { count: diffMinutes }), full };
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return { short: t(($) => $.page.timeHours, { count: diffHours }), full };
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) return { short: t(($) => $.page.timeDays, { count: diffDays }), full };
    return {
      short: date.toLocaleDateString(locale, { month: "numeric", day: "numeric" }),
      full,
    };
  };
}

export interface StatusFilterBucket {
  category: IssueStatusCategory;
  count: number;
}

export function buildStatusFilterBuckets(
  items: readonly CollaborationWorkbenchItem[],
): StatusFilterBucket[] {
  const counts = new Map<IssueStatusCategory, number>();
  for (const item of items) {
    const category = resolveWorkbenchStatusCategory(item.status, item.status_category);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return STATUS_CATEGORIES.flatMap((category) => {
    const count = counts.get(category);
    return count ? [{ category, count }] : [];
  });
}

export function WorkbenchStatusFilterBar({
  totalCount,
  buckets,
  activeCategory,
  onSelect,
  labels,
}: {
  totalCount: number;
  buckets: readonly StatusFilterBucket[];
  activeCategory: IssueStatusCategory | "all";
  onSelect: (category: IssueStatusCategory | "all") => void;
  labels: ReturnType<typeof useCollaborationLabels>;
}) {
  const { t } = useT("collaboration");
  if (buckets.length < 2 && activeCategory === "all") return null;

  return (
    <div
      role="group"
      aria-label={t(($) => $.page.statusFilter)}
      className="flex items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <button
        type="button"
        aria-pressed={activeCategory === "all"}
        onClick={() => onSelect("all")}
        className={cn(
          "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm border px-2 text-micro font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-9",
          activeCategory === "all"
            ? "border-primary bg-primary text-primary-foreground"
            : "border-transparent bg-transparent text-muted-foreground hover:border-surface-border hover:bg-surface-hover hover:text-foreground",
        )}
      >
        <span>{t(($) => $.page.allStatuses)}</span>
        <span className="font-mono tabular-nums">{totalCount}</span>
      </button>
      {buckets.map(({ category, count }) => {
        const active = activeCategory === category;
        return (
          <button
            key={category}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(active ? "all" : category)}
            className={cn(
              "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm border px-2 text-micro font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-9",
              active
                ? "border-brand/40 bg-brand/10 text-info-foreground dark:border-brand/50 dark:bg-brand/20 dark:text-foreground"
                : "border-transparent bg-transparent text-muted-foreground hover:border-surface-border hover:bg-surface-hover hover:text-foreground",
            )}
          >
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT_TONE[category])}
            />
            <span>{labels.status(category)}</span>
            <span className="font-mono tabular-nums">{count}</span>
          </button>
        );
      })}
    </div>
  );
}

export function WorkbenchListItem({
  item,
  view,
  selected,
  isCurrentUserHandler = false,
  labels,
  triageActions,
}: {
  item: CollaborationWorkbenchItem;
  view: AccountView;
  selected: boolean;
  isCurrentUserHandler?: boolean;
  labels: ReturnType<typeof useCollaborationLabels>;
  triageActions?: WorkbenchItemTriageActions;
}) {
  const { t, i18n } = useT("collaboration");
  const { t: inboxT } = useT("inbox");
  const formatRelativeTime = useCompactRelativeTime();
  const locale = i18n?.language ?? "en";
  const category = resolveWorkbenchStatusCategory(item.status, item.status_category);
  const statusLabel = labels.status(item.status);
  const identifier = item.source_workspace.identifier.trim();
  const workspaceName = item.source_workspace.name.trim();
  const showPriority = item.priority !== "" && item.priority !== "none";
  const showMyTurnSignal = view === "participating" && isCurrentUserHandler;
  const time = formatRelativeTime(item.updated_at);

  const filter = triageActions?.filter ?? "active";
  const isArchivedView = filter === "archived";
  const isSnoozedView = filter === "snoozed";
  const isPinned = item.pinned_at !== null && !isArchivedView;
  const pending = triageActions?.pending === true;
  const snoozeOpen = triageActions?.snoozeOpen === true;

  const pinLabel = isPinned ? inboxT(($) => $.pin.unpin) : inboxT(($) => $.pin.pin);
  const snoozeLabel = isSnoozedView ? inboxT(($) => $.snooze.change_time) : inboxT(($) => $.snooze.action);
  const snoozeMenuLabel = isSnoozedView ? inboxT(($) => $.snooze.change_time_menu) : inboxT(($) => $.snooze.menu);
  const archiveLabel = isArchivedView ? t(($) => $.page.unarchive) : t(($) => $.page.archive);
  const ArchiveIcon = isArchivedView ? ArchiveRestore : Archive;

  const reminderTime = item.snoozed_until
    ? formatInboxReminderTime(item.snoozed_until, locale)
    : "";
  const snoozeNoteSuffix = item.snooze_note ? ` · ${item.snooze_note}` : "";

  const menuGroups: RowActionItem[][] = [];
  if (triageActions) {
    if (!isArchivedView) {
      menuGroups.push([
        {
          key: "pin-toggle",
          label: pinLabel,
          icon: isPinned ? <PinOff className="size-4" /> : <Pin className="size-4 -rotate-45" />,
          disabled: pending,
          onSelect: () => triageActions.onTogglePin(item),
        },
      ]);
      const snoozeGroup: RowActionItem[] = [
        {
          key: "snooze",
          label: snoozeMenuLabel,
          icon: <Clock className="size-4" />,
          disabled: pending,
          onSelect: () => triageActions.onSnooze(item, null),
        },
      ];
      if (isSnoozedView) {
        snoozeGroup.push({
          key: "remind-now",
          label: inboxT(($) => $.snooze.remind_now),
          icon: <BellRing className="size-4" />,
          disabled: pending,
          onSelect: () => triageActions.onUnsnooze(item),
        });
      }
      menuGroups.push(snoozeGroup);
    }
    menuGroups.push([
      {
        key: "archive-toggle",
        label: archiveLabel,
        icon: isArchivedView ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />,
        disabled: pending,
        onSelect: () => triageActions.onToggleArchive(item),
      },
    ]);
  }

  return (
    <li
      role="listitem"
      data-snooze-open={snoozeOpen ? "" : undefined}
      className="group relative"
    >
      <AppLink
        href={accountPath({ view, issueId: item.id })}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "relative flex min-w-0 flex-col gap-1.5 rounded-lg border px-2.5 py-2.5 transition-[background-color,border-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3",
          selected
            ? "border-brand/30 bg-brand/8 shadow-[0_1px_2px_rgb(15_23_42/0.04)] dark:border-brand/45 dark:bg-brand/14 dark:shadow-[0_1px_2px_rgb(0_0_0/0.24)]"
            : "border-transparent bg-transparent hover:border-surface-border hover:bg-surface-hover group-hover:border-surface-border group-hover:bg-surface-hover group-data-[snooze-open]:border-surface-border group-data-[snooze-open]:bg-surface-hover dark:hover:bg-surface/80 dark:group-hover:bg-surface/80 dark:group-data-[snooze-open]:bg-surface/80",
        )}
      >
        {/* Row 1: Telemetry Header (Identifier + Status Chip | Priority + Time) */}
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            {identifier !== "" && (
              <span
                className={cn(
                  "shrink-0 font-mono text-micro font-medium tabular-nums tracking-tight",
                  selected ? "text-info-foreground dark:text-brand" : "text-muted-foreground",
                )}
              >
                {identifier}
              </span>
            )}
            <span
              data-status-category={category}
              className={cn(
                "inline-flex h-5 max-w-full shrink-0 items-center gap-1 rounded-full border px-1.5 text-micro font-medium leading-none",
                STATUS_CHIP_TONE[category],
              )}
            >
              <StatusIcon
                status={item.status}
                category={category}
                inheritColor
                className="size-3 shrink-0"
              />
              <span className="truncate">{statusLabel}</span>
            </span>
          </span>
          <span
            className={cn(
              "flex shrink-0 items-center gap-1.5",
              triageActions &&
                "transition-opacity duration-150 [@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0 [@media(hover:hover)]:group-data-[snooze-open]:opacity-0 [@media(hover:none)]:pr-8",
            )}
          >
            {showPriority && (
              <PriorityIcon priority={item.priority} className="size-3.5" />
            )}
            {time.short !== "" && (
              <time
                dateTime={item.updated_at}
                title={time.full}
                className="font-mono text-micro tabular-nums text-muted-foreground"
              >
                {time.short}
              </time>
            )}
            {selected && (
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 shrink-0 text-brand"
              />
            )}
          </span>
        </span>

        {/* Row 2: Pin Indicator + Issue Title */}
        <span className="flex min-w-0 items-start gap-1.5">
          {isPinned && (
            <Pin
              aria-hidden="true"
              className="mt-1 size-3 shrink-0 -rotate-45 fill-current text-muted-foreground"
            />
          )}
          <span
            className={cn(
              "line-clamp-2 min-w-0 flex-1 text-body leading-5 text-foreground [overflow-wrap:anywhere]",
              selected ? "font-semibold" : "font-medium",
            )}
          >
            {item.title}
          </span>
        </span>

        {/* Optional Snooze Schedule / Reminder Sub-line */}
        {isSnoozedView && reminderTime !== "" && (
          <span className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
            <Clock aria-hidden="true" className="size-3 shrink-0" />
            <span className="min-w-0 truncate">
              {inboxT(($) => $.snooze.remind_at, { time: reminderTime })}
              {snoozeNoteSuffix}
            </span>
          </span>
        )}
        {!isSnoozedView && !isArchivedView && item.reminded_at !== null && (
          <span className="flex min-w-0 items-center gap-1 text-caption font-medium text-info-foreground dark:text-brand">
            <BellRing aria-hidden="true" className="size-3 shrink-0" />
            <span className="min-w-0 truncate">
              {inboxT(($) => $.snooze.reminder)}
              {snoozeNoteSuffix}
            </span>
          </span>
        )}

        {/* Row 3: Source Workspace + Handler & External Signal */}
        <span className="flex min-w-0 items-center justify-between gap-2 text-caption text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            {workspaceName !== "" && (
              <span
                aria-hidden="true"
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm border border-surface-border bg-app-shell font-mono text-micro font-semibold text-foreground"
              >
                {getInitial(workspaceName)}
              </span>
            )}
            <span className="truncate">{workspaceName}</span>
          </span>

          <span className="flex shrink-0 items-center gap-1.5">
            {showMyTurnSignal && (
              <span className="inline-flex h-4 items-center gap-1 rounded-sm border border-brand/30 bg-brand/8 px-1 text-micro font-medium text-info-foreground dark:border-brand/45 dark:bg-brand/15 dark:text-brand">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-brand" />
                <span>{t(($) => $.page.handlingByMe)}</span>
              </span>
            )}
            {item.handler.external === true && (
              <span className="inline-flex h-4 items-center gap-0.5 rounded-sm border border-info/25 bg-info/10 px-1 text-micro font-medium text-info-foreground dark:border-info/35 dark:bg-info/15">
                <ExternalLink aria-hidden="true" className="size-2.5 shrink-0" />
                <span>{t(($) => $.detail.external)}</span>
              </span>
            )}
            <ActorAvatar
              name={item.handler.name}
              initials={getInitial(item.handler.name)}
              avatarUrl={item.handler.avatar_url || null}
              size="xs"
            />
            <span
              className={cn(
                "max-w-24 truncate text-caption",
                showMyTurnSignal ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {item.handler.name}
            </span>
          </span>
        </span>
      </AppLink>

      {/* Sibling Inbox-style Hover Actions & Touch Menu */}
      {triageActions && (
        <div className="pointer-events-auto absolute top-2.5 right-2.5 z-10 flex items-center gap-1">
          {!isArchivedView && (
            <button
              type="button"
              title={pinLabel}
              aria-label={pinLabel}
              aria-pressed={isPinned}
              aria-disabled={pending}
              onClick={(event) => {
                event.stopPropagation();
                if (pending) return;
                triageActions.onTogglePin(item);
              }}
              onAuxClick={(event) => event.stopPropagation()}
              className={HOVER_ACTION_BUTTON_CLASS}
            >
              {isPinned ? (
                <PinOff aria-hidden="true" className="size-3.5" />
              ) : (
                <Pin aria-hidden="true" className="size-3.5 -rotate-45" />
              )}
            </button>
          )}
          {!isArchivedView && (
            <button
              type="button"
              title={snoozeLabel}
              aria-label={snoozeLabel}
              aria-haspopup="dialog"
              aria-expanded={snoozeOpen}
              aria-disabled={pending}
              onClick={(event) => {
                event.stopPropagation();
                if (pending) return;
                triageActions.onSnooze(item, event.currentTarget);
              }}
              onAuxClick={(event) => event.stopPropagation()}
              className={HOVER_ACTION_BUTTON_CLASS}
            >
              <Clock aria-hidden="true" className="size-3.5" />
            </button>
          )}
          {isSnoozedView && (
            <button
              type="button"
              title={inboxT(($) => $.snooze.remind_now)}
              aria-label={inboxT(($) => $.snooze.remind_now)}
              aria-disabled={pending}
              onClick={(event) => {
                event.stopPropagation();
                if (pending) return;
                triageActions.onUnsnooze(item);
              }}
              onAuxClick={(event) => event.stopPropagation()}
              className={HOVER_ACTION_BUTTON_CLASS}
            >
              <BellRing aria-hidden="true" className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            title={archiveLabel}
            aria-label={archiveLabel}
            aria-disabled={pending}
            onClick={(event) => {
              event.stopPropagation();
              if (pending) return;
              triageActions.onToggleArchive(item);
            }}
            onAuxClick={(event) => event.stopPropagation()}
            className={HOVER_ACTION_BUTTON_CLASS}
          >
            <ArchiveIcon aria-hidden="true" className="size-3.5" />
          </button>
          <RowActionsMenu
            label={t(($) => $.page.triage.actions)}
            groups={menuGroups}
            triggerClassName="size-6"
            contentClassName={INBOX_MENU_CONTENT_CLASS}
          />
        </div>
      )}
    </li>
  );
}
