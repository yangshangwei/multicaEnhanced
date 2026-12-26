"use client";
import { PersonalWorkSource } from "../../collaboration/personal-work-source";

const DistillToKnowledgeDialog = lazy(() =>
  import("../../knowledge").then((m) => ({ default: m.DistillToKnowledgeDialog })),
);
const RevisionConflictCompare = lazy(() =>
  import("./revision-conflict-compare").then((m) => ({ default: m.RevisionConflictCompare })),
);
const ExecutionTopologyDialog = lazy(() =>
  import("./execution-trace/execution-topology-dialog").then((m) => ({
    default: m.ExecutionTopologyDialog,
  })),
);

import { isFormalAdmission } from "@multica/core/triage";

import {
  issueBehavesAs,
  issueBehavesAsAny,
  issueStatusCategory,
  statusCategoryOfKey,
} from "@multica/core/issues";
import { useStatusLabel } from "../utils/status-label";
import { priorityLabel } from "../utils/priority-label";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef, useId, Fragment, type ReactNode } from "react";
import { useSourceCodeStore } from "@multica/core/source-code/store";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { AppLink, useBackOrReplace } from "../../navigation";
import {
  Archive,
  Bookmark,
  BookOpen,
  Calendar,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  CircleCheck,
  CodeXml,
  GripVertical,
  MoreHorizontal,
  PanelRight,
} from "lucide-react";
import { BreadcrumbHeader, type BreadcrumbSegment } from "../../layout/breadcrumb-header";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { PageLoading } from "../../common/page-loading";
import { Button } from "@multica/ui/components/ui/button";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@multica/ui/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle } from "@multica/ui/components/ui/sheet";
import { useIsMobile } from "@multica/ui/hooks/use-mobile";
import { type ContentEditorRef, TitleEditor, type TitleEditorRef, useFileDropZone, FileDropOverlay, useLazyEditor, useEditorUpload, ImageSequenceProvider } from "../../editor";
import { collectImageSequence, type ImageSequenceBlock } from "@multica/core/attachments/image-sequence";
import { FileUploadButton } from "@multica/ui/components/common/file-upload-button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@multica/ui/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@multica/ui/components/ui/dropdown-menu";
import { ActorAvatar } from "../../common/actor-avatar";
import type { Attachment, Issue, IssueStatus, IssueStatusCategory, IssuePriority, TimelineEntry } from "@multica/core/types";
import { issueDescriptionDraftKey } from "@multica/core/issues/stores/description-draft-store";
import { IssueDescriptionEditor } from "./issue-description-editor";
import { STATUS_CONFIG } from "@multica/core/issues/config";
import { formatDateOnly } from "@multica/core/issues/date";
import { api, ApiError, errorCode } from "@multica/core/api";
import { StatusIcon } from "./status-icon";
import { PriorityIcon } from "./priority-icon";
import { IssueActionsDropdown, useIssueActions } from "../actions";
import { LocalDirectoryHint } from "../../projects/components/local-directory-hint";
import { CommentCard } from "./comment-card";
import { SourceContextBadge } from "./source-context-viewer";
import { CommentInput } from "./comment-input";
import { CurrentIssueRenderContextProvider } from "../current-issue-render-context";
import { ResolvedThreadBar } from "./resolved-thread-bar";
import { getShortcut, isEditableShortcutTarget, isPortalLayerShortcutTarget, shortcutMatchesEvent } from "@multica/core/shortcuts";
import { isImeComposing } from "@multica/core/utils";
import { ThreadMinimap } from "./thread-minimap";
import { ThreadNavPanel, mentionsUser, type ThreadNavThread } from "./thread-nav-panel";
import { collectThreadReplies, deriveThreadResolution } from "./thread-utils";
import { IssueAgentHeaderChip } from "./issue-agent-header-chip";
import { IssueRunAnchor } from "./execution-log-section";
import {
  IssueLiveExecutionBannerZone,
  IssueLiveExecutionSidebarPanel,
  IssueLiveExecutionTabLabel,
  IssueLiveExecutionZone,
  useIssueExecutionPresence,
} from "./issue-live-execution-zone";
import { IssueReactionsBar } from "./issue-reactions-bar";
import { IssueSubIssuesSection, groupSubIssuesByStage } from "./issue-sub-issues-section";
import { IssueSubscribersControl } from "./issue-subscribers-control";
import { IssuePropertiesSidebar } from "./issue-properties-sidebar";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspacePaths, WorkspaceScopeProvider } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import { useWorkspaceId } from "@multica/core/hooks";
import { useRecentContextStore } from "@multica/core/chat";
import { useModalStore } from "@multica/core/modals";
import {
  issueListOptions,
  issueDetailOptions,
  childIssuesOptions,
  issueAttachmentsOptions,
  flattenIssueBuckets,
} from "@multica/core/issues/queries";
import { useClearIssueReminder, useIssueReminder, useSetIssueReminder } from "@multica/core/issues/reminders";
import { ReminderTimePicker } from "../../common/reminder-time-picker";
import { formatInboxReminderTime } from "../../inbox/components/inbox-reminder-time";
import { DetailFloatingActionBar, type InboxFloatingControls } from "./detail-floating-action-bar";
import { IssueReminderBanner } from "./issue-reminder-banner";
import { SourceCollaborationDetail } from "../../collaboration/source-bridge";
import { findSourceIssue } from "@multica/core/issues";
import { projectDetailOptions } from "@multica/core/projects/queries";
import { ProjectIcon } from "../../projects/components/project-icon";
import { memberListOptions } from "@multica/core/workspace/queries";
import {
  selectExpandedResolved,
  useRecentIssuesStore,
  useResolvedExpandStore,
} from "@multica/core/issues/stores";
import { useIssueTimeline } from "../hooks/use-issue-timeline";
import { toast } from "sonner";
import { useLocale, useTimeAgo } from "../../i18n";
import {
  useRestoredScrollOffset,
  useRestoredScrollRef,
  useRestoredViewState,
  useViewStateWriter,
} from "../../platform";
import { cn } from "@multica/ui/lib/utils";
import { PageHeader, PAGE_GUTTER } from "../../layout/page-header";

import { ProgressRing } from "./progress-ring";
import { useT } from "../../i18n";
import { useIssueDetailScrollRestore } from "../hooks/use-issue-detail-scroll-restore";
import { DEFAULT_SIDEBAR_WIDTH, useIssueSidebarWidth } from "../hooks/use-issue-sidebar-width";
import { useInPageFind } from "../hooks/use-in-page-find";
import { useStickyComposer } from "../hooks/use-sticky-composer";
import { FindBar } from "./find-bar";
import {
  AnimatedRightSidebar,
  getAnimatedRightSidebarInitialOpen,
  rightSidebarPanelMotionProps,
  useAnimatedRightSidebarState,
  useRightSidebarShortcut,
} from "../../layout/animated-right-sidebar";

export { groupSubIssuesByStage };

const EMPTY_ISSUES: Issue[] = [];

type IssueListCacheData = Parameters<typeof flattenIssueBuckets>[0];

function findCachedListIssue(
  queryClient: ReturnType<typeof useQueryClient>,
  wsId: string,
  issueId: string | null | undefined,
): Issue | undefined {
  if (!issueId) return undefined;
  const cached = queryClient.getQueryData<IssueListCacheData | Issue[]>(
    issueListOptions(wsId).queryKey,
  );
  if (cached) {
    const list = Array.isArray(cached)
      ? cached
      : cached.byStatus
        ? flattenIssueBuckets(cached)
        : [];
    const found = list.find((item) => item.id === issueId);
    if (found) return found;
  }

  // Board and Table views populate server-grouped table-query caches rather
  // than the legacy list cache. Scan them so clicking a card can render header
  // & properties immediately on frame 0 without waiting for the detail fetch.
  const tableQueries = queryClient.getQueriesData<unknown>({
    queryKey: ["issues", wsId, "table-query", "rows"],
  });
  for (const [, data] of tableQueries) {
    if (!data || typeof data !== "object") continue;
    const pages = (data as { pages?: Array<{ issues?: Issue[] }> }).pages;
    if (Array.isArray(pages)) {
      for (const page of pages) {
        const hit = page?.issues?.find((item) => item.id === issueId);
        if (hit) return hit;
      }
      continue;
    }
    const issues = (data as { issues?: Issue[] }).issues;
    if (Array.isArray(issues)) {
      const hit = issues.find((item) => item.id === issueId);
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * Memento entry recording that the comment-highlight deep link for this
 * issue already landed on the current route (value: the consumed comment
 * id). Lets a remount that merely restores the view (tab switch back) skip
 * the jump-and-highlight, while a fresh selection — which clears the entry
 * (see InboxPage.handleSelect) — runs it again.
 */
export function issueHighlightMementoKey(issueId: string): string {
  return `highlight:${issueId}`;
}

type ActivityT = ReturnType<typeof useT<"issues">>["t"];

/**
 * Labels a status key from the activity feed. `resolveLabel` is the workspace
 * catalog resolver, which names custom statuses; without it — or for a status
 * since deleted — a built-in still gets its i18n name and anything else falls
 * back to the raw key. (MUL-6243)
 */
function statusLabel(
  status: string,
  t: ActivityT,
  resolveLabel?: (statusKey: string) => string,
): string {
  if (resolveLabel) return resolveLabel(status);
  if (status in STATUS_CONFIG) {
    return t(($) => $.status[statusCategoryOfKey(status)]);
  }
  return status;
}

function formatActivity(
  entry: TimelineEntry,
  t: ActivityT,
  locale: string,
  resolveActorName?: (type: string, id: string) => string,
  resolveStatusLabel?: (statusKey: string) => string,
): string {
  const details = (entry.details ?? {}) as Record<string, string>;
  switch (entry.action) {
    case "created":
      return t(($) => $.activity.created);
    case "status_changed":
      return t(($) => $.activity.status_changed, {
        from: statusLabel(details.from ?? "?", t, resolveStatusLabel),
        to: statusLabel(details.to ?? "?", t, resolveStatusLabel),
      });
    case "priority_changed":
      return t(($) => $.activity.priority_changed, {
        from: priorityLabel(details.from ?? "?", t),
        to: priorityLabel(details.to ?? "?", t),
      });
    case "assignee_changed": {
      const isSelfAssign = details.to_type === entry.actor_type && details.to_id === entry.actor_id;
      if (isSelfAssign) return t(($) => $.activity.self_assigned);
      const toName = details.to_id && details.to_type && resolveActorName
        ? resolveActorName(details.to_type, details.to_id)
        : null;
      if (toName) return t(($) => $.activity.assigned_to, { name: toName });
      if (details.from_id && !details.to_id) return t(($) => $.activity.removed_assignee);
      return t(($) => $.activity.changed_assignee);
    }
    case "start_date_changed": {
      if (!details.to) return t(($) => $.activity.start_date_removed);
      const formatted = formatDateOnly(details.to, undefined, locale);
      return t(($) => $.activity.start_date_set, { date: formatted });
    }
    case "due_date_changed": {
      if (!details.to) return t(($) => $.activity.due_date_removed);
      const formatted = formatDateOnly(details.to, undefined, locale);
      return t(($) => $.activity.due_date_set, { date: formatted });
    }
    case "title_changed":
      return t(($) => $.activity.title_renamed, {
        from: details.from ?? "?",
        to: details.to ?? "?",
      });
    case "description_updated":
      return t(($) => $.activity.description_updated);
    case "task_completed":
      return t(($) => $.activity.task_completed, { count: entry.coalesced_count ?? 1 });
    case "task_failed":
      return t(($) => $.activity.task_failed, { count: entry.coalesced_count ?? 1 });
    case "squad_leader_evaluated": {
      const reason = details.reason?.trim();
      switch (details.outcome) {
        case "action":
          return reason
            ? t(($) => $.activity.squad_leader_action_reason, { reason })
            : t(($) => $.activity.squad_leader_action);
        case "no_action":
          return reason
            ? t(($) => $.activity.squad_leader_no_action_reason, { reason })
            : t(($) => $.activity.squad_leader_no_action);
        case "failed":
          return reason
            ? t(($) => $.activity.squad_leader_failed_reason, { reason })
            : t(($) => $.activity.squad_leader_failed);
        default:
          return t(($) => $.activity.squad_leader_evaluated);
      }
    }
    default:
      return entry.action ?? "";
  }
}


// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Stable reference for threads with no replies. Inline `[]` would create a
// new array on every render and bust React.memo on CommentCard / ResolvedThreadBar.
const EMPTY_REPLIES: TimelineEntry[] = [];

// Shallow array equality by element identity. Used to reuse the previous
// render's per-thread reply slice when nothing in *this* thread changed,
// even if the surrounding `timeline` array was rebuilt by a WS event in
// some unrelated thread.
function shallowEqualEntries(a: TimelineEntry[], b: TimelineEntry[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// Flat per-item shape consumed by <Virtuoso>. Virtuoso needs a flat array
// where each entry is one rendered row; we keep the grouping logic from
// `timelineView.groups` (consecutive same-actor activities still collapse
// into one activity-group row) but project it into a discriminated union
// the itemContent dispatcher can switch on.
type TimelineItem =
  | { kind: "comment"; id: string; entry: TimelineEntry }
  | { kind: "resolved-bar"; id: string; entry: TimelineEntry }
  | { kind: "activity-group"; id: string; entries: TimelineEntry[] };

type RawTimelineGroup = {
  type: "comment" | "activities";
  entries: TimelineEntry[];
};

function flattenGroups(
  groups: ReadonlyArray<RawTimelineGroup>,
  expandedResolved: ReadonlySet<string>,
): TimelineItem[] {
  const out: TimelineItem[] = [];
  for (const group of groups) {
    if (group.type === "comment") {
      const entry = group.entries[0]!;
      const isResolved = !!entry.resolved_at;
      const isExpanded = expandedResolved.has(entry.id);
      out.push(
        isResolved && !isExpanded
          ? { kind: "resolved-bar", id: entry.id, entry }
          : { kind: "comment", id: entry.id, entry },
      );
    } else {
      out.push({
        kind: "activity-group",
        id: group.entries[0]!.id,
        entries: group.entries,
      });
    }
  }
  return out;
}

function TimelineSkeleton() {
  return (
    <div className="mt-4 flex flex-col gap-3">
      {[0, 1].map((i) => (
        <div key={i} className="flex gap-3 p-4">
          <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

// When the trailing block is expanded, we still truncate its body to the most
// recent N entries — a single block of 50 status flips drowns the comment area
// as badly as N blocks of 1 would. Older entries fold behind a "Show N more
// activities" line that expands in place.
const LAST_ACTIVITY_BLOCK_VISIBLE_LIMIT = 8;

// Collapsible wrapper for an activity block. Older blocks default to a single
// "N activities" summary line so the timeline isn't dominated by status /
// priority / assignee churn; the trailing block stays expanded because it
// usually answers "what just happened?". Expansion state is owned by the
// parent so it survives Virtuoso's mount/unmount on scroll.
function ActivityBlock({
  entries,
  expanded,
  onToggle,
  truncateOlder,
  showOlder,
  onToggleShowOlder,
  getActorName,
  resolveStatusLabel,
  resolveStatusCategory,
  resolveStatusColor,
  t,
  timeAgo,
}: {
  entries: TimelineEntry[];
  expanded: boolean;
  onToggle: () => void;
  // Trailing block only: when true, the body shows only the most recent
  // LAST_ACTIVITY_BLOCK_VISIBLE_LIMIT entries with the older ones folded
  // behind a "Show N more activities" inline toggle.
  truncateOlder: boolean;
  showOlder: boolean;
  onToggleShowOlder: () => void;
  getActorName: (type: string, id: string) => string;
  resolveStatusLabel: (statusKey: string) => string;
  resolveStatusCategory: (statusKey: string) => IssueStatusCategory;
  /** A custom status's own `#rrggbb`; null for built-ins and unknown keys. */
  resolveStatusColor: (statusKey: string) => string | null;
  t: ActivityT;
  timeAgo: (dateStr: string) => string;
}) {
  const contentId = useId();
  const locale = useLocale();
  if (!expanded) {
    const count = entries.length;
    return (
      <div className="pb-3 px-4 max-md:px-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={false}
          aria-controls={contentId}
          className="flex items-center gap-1.5 text-caption text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronRight className="h-3 w-3 shrink-0" />
          <span>{t(($) => $.activity.activity_count, { count })}</span>
        </button>
        <div id={contentId} hidden />
      </div>
    );
  }
  const hiddenOlderCount =
    truncateOlder && !showOlder && entries.length > LAST_ACTIVITY_BLOCK_VISIBLE_LIMIT
      ? entries.length - LAST_ACTIVITY_BLOCK_VISIBLE_LIMIT
      : 0;
  const visibleEntries =
    hiddenOlderCount > 0 ? entries.slice(-LAST_ACTIVITY_BLOCK_VISIBLE_LIMIT) : entries;
  // Hide the "v N activities" collapse header while we're in the truncated
  // default state. The "Show N more" link is the only control users need
  // when they're glancing at recent activity — stacking two chevron rows
  // looked like nested folds and added visual noise without value. Once the
  // user explicitly reveals older entries, the header reappears so they can
  // fold the whole block back to a single count line.
  const showHeader = hiddenOlderCount === 0;
  return (
    <div className="pb-3 px-4 max-md:px-3 flex flex-col gap-3">
      {showHeader && (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={true}
          aria-controls={contentId}
          className="flex items-center gap-1.5 text-caption text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronDown className="h-3 w-3 shrink-0" />
          <span>{t(($) => $.activity.activity_count, { count: entries.length })}</span>
        </button>
      )}
      {hiddenOlderCount > 0 && (
        <button
          type="button"
          onClick={onToggleShowOlder}
          aria-expanded={false}
          aria-controls={contentId}
          className="flex items-center gap-1.5 text-caption text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronRight className="h-3 w-3 shrink-0" />
          <span>{t(($) => $.activity.show_more_activities, { count: hiddenOlderCount })}</span>
        </button>
      )}
      <div id={contentId} className="flex flex-col gap-3">
      {visibleEntries.map((entry) => {
        const details = (entry.details ?? {}) as Record<string, string>;
        const isStatusChange = entry.action === "status_changed";
        const isPriorityChange = entry.action === "priority_changed";
        const isStartDateChange = entry.action === "start_date_changed";
        const isDueDateChange = entry.action === "due_date_changed";

        let leadIcon: React.ReactNode;
        if (isStatusChange && details.to) {
          leadIcon = (
            <StatusIcon
              status={details.to as IssueStatus}
              category={resolveStatusCategory(details.to ?? "")}
              color={resolveStatusColor(details.to ?? "")}
              className="h-4 w-4 shrink-0"
            />
          );
        } else if (isPriorityChange && details.to) {
          leadIcon = <PriorityIcon priority={details.to as IssuePriority} className="h-4 w-4 shrink-0" />;
        } else if (isStartDateChange) {
          leadIcon = <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" />;
        } else if (isDueDateChange) {
          leadIcon = <Calendar className="h-4 w-4 shrink-0 text-muted-foreground" />;
        } else {
          leadIcon = <ActorAvatar actorType={entry.actor_type} actorId={entry.actor_id} size="sm" />;
        }

        return (
          <div key={entry.id} className="flex items-center text-caption text-muted-foreground">
            <div className="mr-2 flex w-4 shrink-0 justify-center">
              {leadIcon}
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <span className="shrink-0 font-medium">{getActorName(entry.actor_type, entry.actor_id)}</span>
              <span className="truncate">{formatActivity(entry, t, locale, getActorName, resolveStatusLabel)}</span>
              {(entry.coalesced_count ?? 1) > 1 &&
                entry.action !== "task_completed" &&
                entry.action !== "task_failed" && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-caption font-medium tabular-nums text-muted-foreground">
                    {t(($) => $.activity.coalesced_badge, { count: entry.coalesced_count ?? 1 })}
                  </span>
                )}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="ml-auto shrink-0 cursor-default">
                      {timeAgo(entry.created_at)}
                    </span>
                  }
                />
                <TooltipContent side="top">
                  {new Date(entry.created_at).toLocaleString()}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface IssueDetailProps {
  issueId: string;
  workspaceScope?: { id: string; slug: string };
  /** Routed details retain only this disclosure intent across address normalization. */
  iterationHistoryOpen?: boolean;
  onIterationHistoryOpenChange?: (open: boolean) => void;
  onDelete?: () => void;
  /** Called after the issue is marked as done via the toolbar button. */
  onDone?: () => void;
  defaultSidebarOpen?: boolean;
  layoutId?: string;
  /** Triage hosts the review controls and admission context beside the title. */
  presentation?: "default" | "triage";
  reviewContext?: ReactNode;
  /** When set, the issue detail will auto-scroll to this comment and briefly highlight it. */
  highlightCommentId?: string;
  /** Source routes and embedded hosts pass the selected collaboration run UUID. */
  highlightRunId?: string;
  /**
   * Bump to replay the `highlightCommentId` landing on an already-mounted
   * detail. A remount replays it by itself (fresh mount, cleared memento
   * entry); this token is for the one path with neither remount nor
   * guaranteed re-render — re-clicking the notification row that is already
   * open (see InboxPage.handleSelect). The bump both re-arms the landing
   * guard and forces the render that re-reads the cleared memento entry.
   */
  highlightRequestToken?: number;
  /**
   * Far-left header slot, replacing the mobile sidebar trigger. A host that
   * embeds this detail one level deep (the inbox, on a phone) passes its own
   * "back" control here instead of stacking a second 48px bar above us — the
   * breadcrumb this header already renders names the issue's container, not
   * the surface the reader arrived from, so only the host can spell that trip.
   */
  leadingAction?: ReactNode;
  /**
   * Extra right-side header actions supplied by an embedding host (e.g. inbox
   * snooze controls), rendered alongside the detail's own quick actions.
   */
  headerActions?: ReactNode;
  /**
   * When embedded in the Inbox detail pane, supplies the inbox-specific
   * floating action controls (snooze / archive / unread) for the shared
   * bottom floating pill.
   */
  inboxFloatingControls?: InboxFloatingControls;
  /** A retained identifier resolution can fail independently of UUID data. */
  resolutionError?: { isRetrying: boolean; onRetry: () => void };
}

// ---------------------------------------------------------------------------
// Not found
// ---------------------------------------------------------------------------

/**
 * Exported so `IssueDetailRoute` can render it for an identifier that names no
 * issue. The route must NOT fall through to `IssueDetail` in that case: doing
 * so mounts a second observer on the already-failed query, which refetches it
 * and restarts the resolve/remount cycle indefinitely.
 */
export function IssueNotFound({
  showBackLink = true,
  leading,
}: {
  showBackLink?: boolean;
  /**
   * Host-supplied way back, mirrored from `IssueDetailProps.leadingAction`. A
   * host that hands its whole screen to this component (the inbox, on a phone)
   * has no bar of its own left, so this state has to carry the trip back or
   * there is none.
   */
  leading?: ReactNode;
}) {
  const { t } = useT("issues");
  const backOrReplace = useBackOrReplace();
  const paths = useWorkspacePaths();

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {leading && <PageHeader leading={leading}>{null}</PageHeader>}
      <div className="flex flex-1 min-h-0 flex-col items-center justify-center gap-3 text-body text-muted-foreground">
        <p>{t(($) => $.detail.not_found)}</p>
        {showBackLink && (
          <Button variant="outline" size="sm" onClick={() => backOrReplace(paths.issues())}>
            <ChevronLeft className="mr-1 h-3.5 w-3.5" />
            {t(($) => $.detail.back)}
          </Button>
        )}
      </div>
    </div>
  );
}

export function IssueLoadError({
  retained = false,
  accessDenied = false,
  isRetrying,
  onRetry,
  leading,
}: {
  retained?: boolean;
  accessDenied?: boolean;
  isRetrying: boolean;
  onRetry: () => void;
  leading?: ReactNode;
}) {
  const { t } = useT("issues");
  return (
    <div className={retained ? "shrink-0 border-b border-surface-border" : "flex min-h-0 flex-1 flex-col"}>
      {leading && <PageHeader leading={leading}>{null}</PageHeader>}
      <div role="alert" className={cn("flex flex-wrap items-center gap-3 px-4 py-3 text-body", !retained && "flex-1 justify-center content-center")}>
        <p>{accessDenied ? t(($) => $.detail.access_denied) : retained ? t(($) => $.detail.refresh_failed) : t(($) => $.detail.load_failed)}</p>
        {!accessDenied && (
          <Button variant="outline" size="sm" disabled={isRetrying} onClick={onRetry}>
            {isRetrying ? t(($) => $.detail.retrying) : t(($) => $.detail.retry)}
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Loading skeleton
// ---------------------------------------------------------------------------

/**
 * Exported so `IssueDetailRoute` can show the identical frame while it resolves
 * an identifier URL to its issue — the two waits are indistinguishable to the
 * user, and rendering the same skeleton keeps them that way.
 */
export function IssueDetailSkeleton({ leading, presentation = "default" }: { leading?: ReactNode; presentation?: "default" | "triage" } = {}) {
  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {/* The way back is real from the first frame, not once the issue lands:
          a host that gave up its own bar for `leadingAction` has nothing else
          to offer while this skeleton owns the screen. */}
      <PageHeader leading={leading}>
        {!leading && (
          <>
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-4" />
            <Skeleton className="h-4 w-24" />
          </>
        )}
      </PageHeader>
      <PageLoading>
      <div className="flex flex-1 min-h-0">
        {/* Same scrollbar-gutter as the loaded scroller below, so the skeleton
            column doesn't shift sideways when real content mounts. */}
        <div className={cn("flex-1 overflow-y-auto", presentation === "triage" ? "[scrollbar-gutter:stable]" : "[scrollbar-gutter:stable_both-edges]")}>
          {/* Gutters match the loaded column exactly (see its comment), so the
              skeleton doesn't reflow sideways when real content mounts. */}
          <div className={cn(
            "w-full max-w-4xl space-y-6",
            presentation === "triage"
              ? cn(PAGE_GUTTER, "py-5 md:py-6")
              : "mx-auto px-3 py-6 md:px-8 md:py-8",
          )}>
            <Skeleton className="h-8 w-3/4" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-2/3" />
            </div>
            <Skeleton className="h-px w-full" />
            <div className="space-y-3">
              <Skeleton className="h-4 w-20" />
              <div className="flex items-start gap-3">
                <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-16 w-full rounded-lg" />
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="hidden md:block w-80 border-l p-4 space-y-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex items-center gap-2">
              <Skeleton className="h-3 w-16 shrink-0" />
              <Skeleton className="h-5 w-24" />
            </div>
          ))}
          <Skeleton className="h-px w-full" />
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="flex items-center gap-2">
              <Skeleton className="h-3 w-16 shrink-0" />
              <Skeleton className="h-4 w-28" />
            </div>
          ))}
        </div>
      </div>
      </PageLoading>
    </div>
  );
}

// ---------------------------------------------------------------------------
// IssueDetail
// ---------------------------------------------------------------------------

export function IssueDetail(props: IssueDetailProps) {
  if (props.workspaceScope) {
    return <WorkspaceScopeProvider scope={props.workspaceScope}><ScopedIssueDetail {...props} /></WorkspaceScopeProvider>;
  }
  return <ScopedIssueDetail {...props} />;
}

function ScopedIssueDetail(props: IssueDetailProps) {
  const wsId = useWorkspaceId();
  const client = useQueryClient();
  const query = useQuery({ ...issueDetailOptions(wsId, props.issueId), refetchOnMount: "always", retryOnMount: false });
  const denied = query.error instanceof ApiError && [401, 403, 404].includes(query.error.status);
  if (denied && query.error instanceof ApiError && query.error.status === 404) return <IssueNotFound showBackLink={!props.onDelete} leading={props.leadingAction} />;
  if (denied || (!query.data && (query.error || query.errorUpdatedAt > 0))) return <IssueLoadError accessDenied={denied} isRetrying={query.isFetching} onRetry={() => void query.refetch()} leading={props.leadingAction} />;
  if (!query.data) return <IssueDetailSkeleton leading={props.leadingAction} presentation={props.presentation} />;
  const known = findSourceIssue(client, wsId, query.data.id);
  if (query.data.collaboration || known?.collaboration) return <SourceCollaborationDetail issueId={query.data.id} commentId={props.highlightCommentId} runId={props.highlightRunId} leading={props.leadingAction} actions={props.headerActions} />;
  return <OrdinaryIssueDetail {...props} />;
}

const IssueSourceDrawer = lazy(() => import("../../source-code/issue-source-drawer"));

function OrdinaryIssueDetail({ issueId, iterationHistoryOpen, onIterationHistoryOpenChange, onDelete, onDone, defaultSidebarOpen = true, layoutId = "multica_issue_detail_layout", presentation = "default", reviewContext, highlightCommentId, highlightRunId, highlightRequestToken, leadingAction, headerActions, inboxFloatingControls, resolutionError }: IssueDetailProps) {
  const { t, i18n } = useT("issues");
  const { t: kbT } = useT("knowledge");
  const [distillOpen, setDistillOpen] = useState(false);
  const timeAgo = useTimeAgo();
  const id = issueId;
  const user = useAuthStore((s) => s.user);
  const paths = useWorkspacePaths();
  const openModal = useModalStore((state) => state.open);

  // Issue navigation — read from TQ list cache on demand (no workspace-wide subscription)
  const wsId = useWorkspaceId();
  const queryClient = useQueryClient();
  // Workspace owners and admins moderate any comment authored by anyone
  // (mirrors backend `comment.go:507-512`). Projected through `select` so
  // unrelated member updates do not re-render OrdinaryIssueDetail.
  const { data: canModerateComments = false } = useQuery({
    ...memberListOptions(wsId),
    select: (members) => {
      const role = members.find((m) => m.user_id === user?.id)?.role ?? null;
      return role === "owner" || role === "admin";
    },
  });
  const { getActorName } = useActorName();
  const resolveStatusLabel = useStatusLabel(wsId);
  // The glyph set is per CATEGORY (MUL-6243), so a status-change entry for a
  // custom status drew the same icon as the built-in it sits beside — an
  // "In Review → Awaiting Response" line looked like nothing had moved. Colour
  // is what carries a custom status's own identity, as the inbox row and the
  // status-changed detail label already render it. `colorOf` is what keeps a
  // built-in on its semantic token instead of the catalog's seed hex.
  const { categoryOf: resolveStatusCategory, colorOf: resolveStatusColor } =
    useIssueStatuses(wsId);
  // Description autosave is deliberately NOT gated (no explicit submit; the
  // editor already strips `blob:` before serializing and binds ids on the
  // later save). It still needs the failure toast, or a failed upload just
  // erases its own placeholder and the file disappears unexplained.
  const { uploadWithToast } = useEditorUpload();
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: layoutId,
  });
  const sidebarRef = usePanelRef();
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const isMobile = useIsMobile();
  const desktopSidebarInitialOpen = getAnimatedRightSidebarInitialOpen(
    defaultSidebarOpen,
    defaultLayout,
  );
  const {
    open: desktopSidebarOpen,
    visualOpen: desktopSidebarVisualOpen,
    motionEnabled: desktopSidebarMotionEnabled,
    beginToggle: beginDesktopSidebarToggle,
    handleResize: handleDesktopSidebarResize,
  } = useAnimatedRightSidebarState(desktopSidebarInitialOpen);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  useEffect(() => {
    if (isMobile) {
      setMobileSidebarOpen(false);
    }
  }, [isMobile]);
  const sidebarOpen = isMobile ? mobileSidebarOpen : desktopSidebarOpen;
  // Virtuoso's `customScrollParent` wants the HTMLElement, not a ref. A plain
  // `useRef.current` does not trigger a re-render when it populates, so the
  // Virtuoso prop would never receive the element. Callback ref + state fixes
  // that: setState triggers the re-render that hands Virtuoso the element.
  const [scrollContainerEl, setScrollContainerEl] = useState<HTMLDivElement | null>(null);
  // Bottom comment composer. Measured when scrolling a freshly posted comment
  // into view so its bottom lands above the composer rather than behind it.
  const composerRef = useRef<HTMLDivElement | null>(null);
  // Pull-based scroll restoration (MUL-4741): the platform serves the offset
  // captured when this route was last left. The ref-attach assignment covers
  // the flat render modes (real heights at commit); the virtualized browsing
  // mode feeds the offset into Virtuoso's initialScrollTop below so the
  // list's first render already materializes the rows around it.
  //
  // The container key carries the issue id: on the issue route that is
  // redundant with the route scoping, but in the inbox the selection lives
  // in the query string while memento entries key by pathname — a bare
  // "main" would restore notification A's offset into notification B's
  // detail.
  const scrollContainerKey = `main:${id}`;
  const restoredScrollTop = useRestoredScrollOffset(scrollContainerKey);
  const restoreScrollRef = useRestoredScrollRef(scrollContainerKey);
  // Whether this issue's comment-highlight deep link already landed here
  // (survives the tab's unmount, unlike didHighlightRef below): a remount
  // that restores the view must not re-run the jump.
  //
  // The landing effect reads it through a ref, NOT through its dependency
  // array: recording the landing writes this very value, and as an effect
  // dependency that write would re-fire the effect one commit after the
  // jump — whose cleanup cancels the centering rAF loop and the highlight
  // fade before a single frame ran. Every path that must re-evaluate the
  // landing already re-runs the effect through another dependency (mount,
  // items arriving, token bump), and the render that precedes it refreshes
  // this ref.
  const consumedHighlightId = useRestoredViewState(issueHighlightMementoKey(id));
  const consumedHighlightRef = useRef(consumedHighlightId);
  consumedHighlightRef.current = consumedHighlightId;
  const writeViewState = useViewStateWriter();
  const rightSidebarShortcutTargetRef = useRef<HTMLDivElement | null>(null);
  const attachScrollContainer = useCallback(
    (el: HTMLDivElement | null) => {
      rightSidebarShortcutTargetRef.current = el;
      setScrollContainerEl(el);
      restoreScrollRef(el);
    },
    [restoreScrollRef],
  );
  const [pendingPostedCommentId, setPendingPostedCommentId] = useState<string | null>(null);
  const scrollToTimelineBottom = useCallback((commentId: string) => {
    setPendingPostedCommentId(commentId);
  }, []);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  // User preference: pin the bottom comment bar to the scroll viewport. Off
  // below `md` regardless of the preference — see the hook.
  const stickyComposer = useStickyComposer();
  const issueReminder = useIssueReminder(wsId, id);
  const setIssueReminder = useSetIssueReminder(wsId);
  const clearIssueReminder = useClearIssueReminder(wsId);
  const [reminderAnchor, setReminderAnchor] = useState<HTMLElement | null>(null);
  const reminderButtonRef = useRef<HTMLButtonElement | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  useEffect(() => {
    const el = scrollContainerEl;
    if (!el) return;
    const update = () => {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowScrollToBottom(distanceFromBottom > 240);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    return () => el.removeEventListener("scroll", update);
  }, [scrollContainerEl]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableShortcutTarget(event.target) || isPortalLayerShortcutTarget(event.target)) return;
      if (event.key.toLowerCase() !== "h") return;
      if (inboxFloatingControls) {
        if (inboxFloatingControls.isArchived) return;
        event.preventDefault();
        const anchor = reminderButtonRef.current ?? document.body;
        inboxFloatingControls.onSnooze(anchor);
        return;
      }
      event.preventDefault();
      setReminderAnchor(reminderButtonRef.current ?? document.body);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inboxFloatingControls]);

  const handleSaveIssueReminder = useCallback(
    async (isoTime: string, note: string) => {
      const previousRemindAt = issueReminder?.remind_at ?? null;
      const previousNote = issueReminder?.note ?? "";
      await setIssueReminder.mutateAsync({ issueId: id, remindAt: isoTime, note });
      const formatted = formatInboxReminderTime(isoTime, i18n?.language ?? "en");
      toast.success(t(($) => $.reminder.saved_toast, { time: formatted }), {
        action: {
          label: t(($) => $.reminder.undo),
          onClick: () => {
            if (previousRemindAt) {
              void setIssueReminder.mutateAsync({
                issueId: id,
                remindAt: previousRemindAt,
                note: previousNote,
              });
            } else {
              void clearIssueReminder.mutateAsync({ issueId: id });
            }
          },
        },
      });
    },
    [clearIssueReminder, i18n?.language, id, issueReminder?.note, issueReminder?.remind_at, setIssueReminder, t],
  );

  const handleClearIssueReminder = useCallback(async () => {
    const previousRemindAt = issueReminder?.remind_at ?? null;
    const previousNote = issueReminder?.note ?? "";
    await clearIssueReminder.mutateAsync({ issueId: id });
    toast.success(t(($) => $.reminder.cleared_toast), previousRemindAt
      ? {
          action: {
            label: t(($) => $.reminder.undo),
            onClick: () => {
              void setIssueReminder.mutateAsync({
                issueId: id,
                remindAt: previousRemindAt,
                note: previousNote,
              });
            },
          },
        }
      : undefined);
  }, [clearIssueReminder, id, issueReminder?.note, issueReminder?.remind_at, setIssueReminder, t]);

  const handleScrollToBottom = useCallback(() => {
    scrollContainerEl?.scrollTo({
      top: scrollContainerEl.scrollHeight,
      behavior: "smooth",
    });
  }, [scrollContainerEl]);

  // Per-session: which resolved threads the user has temporarily expanded.
  // Not persisted (matches Linear) — reload collapses everything back to bars.
  // Store-backed (not component state) so the command palette's fold/unfold
  // all-comments commands can drive it from outside this page.
  const expandedResolved = useResolvedExpandStore(selectExpandedResolved(id));
  const setResolvedExpanded = useResolvedExpandStore((s) => s.setExpanded);
  const toggleResolvedExpand = useCallback((commentId: string, expand: boolean) => {
    setResolvedExpanded(id, commentId, expand);
    // On collapse the thread shrinks and the viewport would jump to whatever was
    // below; pull the just-folded thread back into view with the smallest
    // movement. rAF waits for the collapse to land before measuring.
    if (!expand) {
      requestAnimationFrame(() =>
        document.getElementById(`comment-${commentId}`)?.scrollIntoView({ block: "nearest" }),
      );
    }
  }, [id, setResolvedExpanded]);
  const clearResolvedExpand = useCallback((commentId: string) => {
    setResolvedExpanded(id, commentId, false);
  }, [id, setResolvedExpanded]);

  // Per-session activity-block expansion overrides. The default rule is
  // "only the trailing block is expanded" (computed from timelineView.groups
  // below); these two sets capture user clicks that diverge from the default.
  // Two sets are needed because "default" can flip when a new activity block
  // appends — without an explicit collapse override, a manually-collapsed
  // older block would re-expand when it stops being the trailing one (or vice
  // versa). Not persisted, matches the resolved-thread behaviour above.
  const [expandedActivityIds, setExpandedActivityIds] = useState<Set<string>>(() => new Set());
  const [collapsedActivityIds, setCollapsedActivityIds] = useState<Set<string>>(() => new Set());
  // Block IDs where the user has explicitly chosen to also reveal the older
  // (pre-last-8) entries within the trailing block. Kept independent of the
  // expanded/collapsed sets so collapsing then re-expanding preserves the
  // "show all" choice, and so the choice survives the block losing its
  // trailing position when a new comment lands after it.
  const [showOlderActivityIds, setShowOlderActivityIds] = useState<Set<string>>(() => new Set());
  const toggleActivityBlock = useCallback((id: string, currentlyExpanded: boolean) => {
    if (currentlyExpanded) {
      setCollapsedActivityIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      setExpandedActivityIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    } else {
      setExpandedActivityIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      setCollapsedActivityIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, []);
  const showOlderActivities = useCallback((id: string) => {
    setShowOlderActivityIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);
  const didHighlightRef = useRef<string | null>(null);
  // Last seen highlightRequestToken; a bump re-arms didHighlightRef so the
  // landing effect below replays on an already-mounted detail.
  const lastHighlightRequestTokenRef = useRef(highlightRequestToken);

  // Issue data from TQ — uses detail query, seeded from list cache if available.
  // Only seed when description is present; the list API omits it, so a partial
  // list row must not masquerade as a hydrated issue detail.
  const issueQuery = useQuery({
    ...issueDetailOptions(wsId, id),
    // List rows and issue-created realtime payloads intentionally omit the
    // detail-only source-context snapshot. They can still seed this query via
    // initialData, so always reconcile with the authoritative detail endpoint
    // when the detail view mounts. Without this, the global Infinity staleTime
    // hides source context until a full page refresh.
    refetchOnMount: false,
    initialData: () => {
      const cached = findCachedListIssue(queryClient, wsId, id);
      return cached?.description != null ? cached : undefined;
    },
    // When only a summary row (without description) exists in Board/Table/List
    // caches, paint the title, identifier, and sidebar properties immediately
    // on frame 0 while the full detail (description + source_context) arrives.
    placeholderData: () => findCachedListIssue(queryClient, wsId, id),
  });
  const issueUnavailable = issueQuery.error instanceof ApiError && [401, 403, 404].includes(issueQuery.error.status);
  const issueNotFound = issueQuery.error instanceof ApiError && issueQuery.error.status === 404;
  const issue = issueUnavailable ? null : (issueQuery.data ?? null);
  const issueLoading = issueQuery.isLoading;
  const refetchIssue = issueQuery.refetch;
  const executionAllowed = issue != null && isFormalAdmission(issue.admission_status);
  const { t: triageT } = useT("triage");
  const openCommentSubIssue = useCallback((commentId: string) => {
    if (!issue || !isFormalAdmission(issue.admission_status)) return;
    openModal("quick-create-issue", {
      anchor_comment_id: commentId,
      parent_issue_id: issue.id,
      parent_issue_identifier: issue.identifier,
      ...(issue.project_id ? { project_id: issue.project_id } : {}),
      ...(issue.assignee_type && issue.assignee_id
        ? { assignee_type: issue.assignee_type, assignee_id: issue.assignee_id }
        : {}),
    });
  }, [issue, openModal]);

  // Record recent visit
  const recordVisit = useRecentIssuesStore((s) => s.recordVisit);
  const recordRecentContext = useRecentContextStore((s) => s.recordVisit);
  useEffect(() => {
    if (issue) {
      recordVisit(wsId, issue.id);
      recordRecentContext(wsId, {
        type: "issue",
        id: issue.id,
        label: issue.identifier,
        subtitle: issue.title,
        status: issue.status,
      });
    }
  }, [issue?.id, wsId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fire `onDelete` once when the issue transitions from loaded to missing.
  // Delete goes through a shell-level modal, so the caller (e.g. inbox) can't
  // be notified directly — instead, the detail page observes its own cache
  // clearing and runs the callback. We navigate via `onDeletedFallbackPath` on
  // the actions menu when no callback is supplied (standalone routes).
  const hadIssueRef = useRef(false);
  const firedDeleteCallbackRef = useRef(false);
  useEffect(() => {
    if (issue) {
      hadIssueRef.current = true;
      firedDeleteCallbackRef.current = false;
      return;
    }
    if (
      hadIssueRef.current &&
      !issueLoading &&
      (!issueQuery.isError || issueNotFound) &&
      !firedDeleteCallbackRef.current &&
      onDelete
    ) {
      firedDeleteCallbackRef.current = true;
      onDelete();
    }
  }, [issue, issueLoading, issueQuery.isError, issueNotFound, onDelete]);

  // Custom hooks — encapsulate timeline, reactions, subscribers
  const {
    timeline, loading: timelineLoading,
    submitComment, submitReply,
    editComment, deleteComment, toggleResolveComment, toggleReaction: handleToggleReaction,
  } = useIssueTimeline(id, user?.id);

  // Resolve / unresolve must always clear the per-session expand entry so
  // re-resolving an already-expanded thread folds it back to the bar (the
  // expand Set is keyed only on commentId, not on resolution state). Without
  // this wrapper, an expand → unresolve → resolve sequence keeps the thread
  // visually expanded after the second resolve.
  const handleResolveToggle = useCallback(
    (commentId: string, resolved: boolean) => {
      // Fold the thread back on any resolve change: clear the thread ROOT's
      // expand entry (expand state is keyed on root id, but a resolve target
      // can be a reply). Walk parent_id up to the root.
      const byId = new Map(timeline.map((e) => [e.id, e]));
      let cur = byId.get(commentId);
      while (cur?.parent_id && byId.get(cur.parent_id)) cur = byId.get(cur.parent_id)!;
      clearResolvedExpand(cur?.id ?? commentId);
      toggleResolveComment(commentId, resolved);
    },
    [timeline, clearResolvedExpand, toggleResolveComment],
  );

  // Memoized timeline grouping. Each render rebuilds the per-parent map from
  // the latest timeline, then pre-flattens each thread's reply subtree into a
  // dedicated `threadReplies` slice per root. Slices are stabilized against
  // the previous render via `prevThreadRepliesRef`: if a thread's flat list
  // is shallow-equal to the previous one, we reuse the previous array so
  // React.memo on CommentCard / ResolvedThreadBar can short-circuit. Without
  // this, every WS event (including reactions, edits, AI streaming on an
  // unrelated thread) hands every card a brand-new prop reference and forces
  // every thread subtree to re-render in lockstep.
  const prevThreadRepliesRef = useRef<Map<string, TimelineEntry[]>>(new Map());
  const timelineView = useMemo(() => {
    // Group entries: top-level = activities + root comments; replies are
    // bucketed under their parent's id and rendered nested inside CommentCard.
    // No orphan rescue needed: the timeline is fetched in full, so every
    // reply's parent is always in the same array.
    const topLevel = timeline.filter(
      (e) => e.type === "activity" || !e.parent_id,
    );
    const repliesByParent = new Map<string, TimelineEntry[]>();
    for (const e of timeline) {
      if (e.type === "comment" && e.parent_id) {
        const list = repliesByParent.get(e.parent_id) ?? [];
        list.push(e);
        repliesByParent.set(e.parent_id, list);
      }
    }

    // Pre-flatten each top-level comment's thread subtree (parent + every
    // descendant in render order). Reuse the previous array reference when
    // the thread is unchanged so unrelated CommentCards keep their memo.
    const prevThreadReplies = prevThreadRepliesRef.current;
    const threadReplies = new Map<string, TimelineEntry[]>();
    for (const root of topLevel) {
      if (root.type !== "comment") continue;
      const fresh = collectThreadReplies(root.id, repliesByParent);
      const previous = prevThreadReplies.get(root.id);
      threadReplies.set(
        root.id,
        previous && shallowEqualEntries(previous, fresh) ? previous : fresh,
      );
    }
    prevThreadRepliesRef.current = threadReplies;

    // Coalesce consecutive activities from the same actor + action.
    // - task_completed / task_failed: no time limit (these repeat across runs)
    // - all other actions: within a 2-minute window
    // - squad_leader_evaluated: never coalesce; outcome/reason are audit data
    const COALESCE_MS = 2 * 60 * 1000;
    const NO_TIME_LIMIT_ACTIONS = new Set(["task_completed", "task_failed"]);
    const NEVER_COALESCE_ACTIONS = new Set(["squad_leader_evaluated"]);
    const coalesced: TimelineEntry[] = [];
    for (const entry of topLevel) {
      if (entry.type === "activity") {
        const prev = coalesced[coalesced.length - 1];
        if (
          !NEVER_COALESCE_ACTIONS.has(entry.action!) &&
          prev?.type === "activity" &&
          prev.action === entry.action &&
          prev.actor_type === entry.actor_type &&
          prev.actor_id === entry.actor_id &&
          (NO_TIME_LIMIT_ACTIONS.has(entry.action!) ||
            Math.abs(new Date(entry.created_at).getTime() - new Date(prev.created_at).getTime()) <= COALESCE_MS)
        ) {
          coalesced[coalesced.length - 1] = { ...entry, coalesced_count: (prev.coalesced_count ?? 1) + 1 };
          continue;
        }
      }
      coalesced.push(entry);
    }

    // Group consecutive activities together so the connector line works
    const groups: { type: "activities" | "comment"; entries: TimelineEntry[] }[] = [];
    for (const entry of coalesced) {
      if (entry.type === "activity") {
        const last = groups[groups.length - 1];
        if (last?.type === "activities") {
          last.entries.push(entry);
        } else {
          groups.push({ type: "activities", entries: [entry] });
        }
      } else {
        groups.push({ type: "comment", entries: [entry] });
      }
    }

    return { threadReplies, groups };
  }, [timeline]);

  // Flat array consumed by <Virtuoso>. Recomputed when timelineView.groups
  // changes (timeline events) or expandedResolved flips (user toggles a
  // resolved thread). Kept in a useMemo so Virtuoso's data identity is stable
  // across unrelated re-renders.
  const items = useMemo<TimelineItem[]>(
    () => flattenGroups(timelineView.groups, expandedResolved),
    [timelineView.groups, expandedResolved],
  );

  // In-page find (Cmd/Ctrl+F). `items.length` is the content signal that
  // triggers a match recompute when comments are added/removed; text edits
  // are caught by the hook's own MutationObserver. Opening find forces the
  // timeline to render flat below so every comment is in the DOM to match.
  const find = useInPageFind({
    container: scrollContainerEl,
    contentKey: items.length,
    enabled: !!issue,
  });
  // Close the bar (and drop highlights) when navigating to another issue —
  // the web route reuses this component instead of remounting.
  const closeFind = find.closeFind;
  useEffect(() => {
    closeFind();
  }, [id, closeFind]);

  // ID of the trailing activity block — the only one expanded by default.
  const lastActivityGroupId = useMemo(() => {
    for (let i = timelineView.groups.length - 1; i >= 0; i--) {
      const g = timelineView.groups[i]!;
      if (g.type === "activities") return g.entries[0]!.id;
    }
    return null;
  }, [timelineView.groups]);

  // Map of reply-comment id → root-comment id, so a deep-link to a reply
  // (which lives inside a CommentCard, not in the flat items array) can fall
  // back to scrolling the root thread into view. Without this, an inbox
  // notification on a reply would land at items[-1] and short-circuit.
  const replyToRoot = useMemo(() => {
    const map = new Map<string, string>();
    for (const [rootId, replies] of timelineView.threadReplies) {
      for (const reply of replies) {
        map.set(reply.id, rootId);
      }
    }
    return map;
  }, [timelineView.threadReplies]);

  // Deep-link target index in the flat items array. For root comments this is
  // a direct findIndex hit; for reply ids we look up the enclosing root.
  const targetIdx = useMemo(() => {
    if (!highlightCommentId) return -1;
    const direct = items.findIndex((it) => it.id === highlightCommentId);
    if (direct >= 0) return direct;
    const rootId = replyToRoot.get(highlightCommentId);
    if (!rootId) return -1;
    return items.findIndex((it) => it.id === rootId);
  }, [items, highlightCommentId, replyToRoot]);

  // One entry per comment thread (folded resolved bars included), activity
  // groups skipped. Derived from the same flat `items` array Virtuoso renders
  // so the order always matches the page. Feeds both thread navigators — the
  // right-edge rail and the header panel — from one derivation, so they can
  // never disagree about what the threads are or what order they are in.
  //
  // The resolved flag comes from `deriveThreadResolution`, not from the
  // `resolved-bar` kind: that kind only covers root resolutions that are
  // currently folded, so it would miss reply resolutions and would flip off
  // as soon as the user expanded a resolved thread.
  const minimapThreads = useMemo<ThreadNavThread[]>(
    () =>
      items.flatMap((it) => {
        if (it.kind !== "comment" && it.kind !== "resolved-bar") return [];
        const replies = timelineView.threadReplies.get(it.id) ?? EMPTY_REPLIES;
        const currentUserId = user?.id ?? "";
        // "@me" means the thread concerns this reader: they started it,
        // answered in it, or were @mentioned anywhere in it. Authorship counts
        // because a thread you spoke in is one you are expected to follow —
        // narrowing to literal mentions would drop most of them.
        const involvesMe =
          currentUserId !== "" &&
          ([it.entry, ...replies].some(
            (entry) =>
              (entry.actor_type === "member" && entry.actor_id === currentUserId) ||
              mentionsUser(entry.content, currentUserId),
          ));
        return [
          {
            id: it.id,
            entry: it.entry,
            resolved: deriveThreadResolution(it.entry, replies).kind !== "none",
            replyCount: replies.length,
            involvesMe,
          },
        ];
      }),
    [items, timelineView.threadReplies, user?.id],
  );

  // When the timeline renders flat (deep-link or in-page find), there is no
  // Virtuoso instance — minimap jumps drive the scroll container directly.
  const isFlatTimeline = !!highlightCommentId || find.open;
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  // Scroll a freshly posted comment into view, aligned so its bottom sits just
  // above the sticky composer (never behind it). A reply lives inside its root
  // CommentCard, so the containing top-level row is the scroll target. Flat and
  // virtualized timelines need separate scroll drivers, so they split into two
  // effects below — kept apart because only the flat one depends on
  // `scrollContainerEl`, and adding that dep to the virtualized effect would
  // let a container re-measure cancel its in-flight scroll mid-flight.

  // Virtualized mode: Virtuoso owns the scroll. The first jump materializes the
  // row at its estimated height; once measured, the repeat aligns using the
  // real height. The extra `offset` lifts the row's bottom clear of the sticky
  // composer.
  useEffect(() => {
    if (!pendingPostedCommentId || isFlatTimeline) return;
    const rootId = replyToRoot.get(pendingPostedCommentId) ?? pendingPostedCommentId;
    const index = items.findIndex((item) => item.id === rootId);
    if (index < 0) return;
    let timer: number | undefined;
    const scrollEnd = () => {
      const composerHeight = composerRef.current?.getBoundingClientRect().height ?? 0;
      virtuosoRef.current?.scrollToIndex({ index, align: "end", offset: composerHeight });
    };
    const frame = requestAnimationFrame(() => {
      scrollEnd();
      timer = window.setTimeout(() => {
        scrollEnd();
        setPendingPostedCommentId(null);
      }, 100);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [pendingPostedCommentId, items, replyToRoot, isFlatTimeline]);

  // Flat mode (find bar / deep link) has no Virtuoso, so drive scrollTop by
  // hand: align the row's bottom to the composer's top edge. The comment's
  // async layout (markdown, code highlight, images) keeps shifting its height,
  // so re-align each frame until it settles (within 1px) or ~0.5s elapses — the
  // same rAF stabilization the deep-link landing uses.
  useEffect(() => {
    if (!pendingPostedCommentId || !isFlatTimeline) return;
    const rootId = replyToRoot.get(pendingPostedCommentId) ?? pendingPostedCommentId;
    if (items.findIndex((item) => item.id === rootId) < 0) return;
    let rafId = 0;
    let frames = 0;
    let last = -1;
    const alignBottom = () => {
      const el = document.getElementById(`comment-${rootId}`);
      const container = scrollContainerEl;
      if (el && container) {
        const c = container.getBoundingClientRect();
        const e = el.getBoundingClientRect();
        const composerHeight = composerRef.current?.getBoundingClientRect().height ?? 0;
        const target = Math.max(0, container.scrollTop + (e.bottom - c.bottom) + composerHeight);
        container.scrollTop = target;
        if (Math.abs(target - last) > 1 && ++frames < 30) {
          last = target;
          rafId = requestAnimationFrame(alignBottom);
          return;
        }
      }
      setPendingPostedCommentId(null);
    };
    rafId = requestAnimationFrame(alignBottom);
    return () => cancelAnimationFrame(rafId);
  }, [pendingPostedCommentId, items, replyToRoot, isFlatTimeline, scrollContainerEl]);
  const jumpFlashTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (jumpFlashTimerRef.current !== null) window.clearTimeout(jumpFlashTimerRef.current);
    },
    [],
  );
  const jumpToThread = useCallback(
    (threadId: string) => {
      if (isFlatTimeline) {
        // Flat mode mounts every row, so the anchor is always in the DOM.
        // Drive the container's scrollTop directly — never native
        // scrollIntoView, which also scrolls the desktop shell (#3929).
        const el = document.getElementById(`comment-${threadId}`);
        const container = scrollContainerEl;
        if (!el || !container) return;
        const c = container.getBoundingClientRect();
        const e = el.getBoundingClientRect();
        container.scrollTop = Math.max(0, container.scrollTop + (e.top - c.top) - 16);
      } else {
        // Virtualized mode: the target row may not be mounted, so scroll by
        // index and let Virtuoso mount it. Offset leaves a small top gap.
        const index = items.findIndex((it) => it.id === threadId);
        if (index < 0) return;
        virtuosoRef.current?.scrollToIndex({ index, align: "start", offset: -16 });
      }
      // Flash the landed thread the same way inbox deep-links do, so the eye
      // has an anchor after the instant jump. (Folded resolved bars don't
      // take the highlight prop — the scroll itself is the feedback there.)
      setHighlightedId(threadId);
      if (jumpFlashTimerRef.current !== null) window.clearTimeout(jumpFlashTimerRef.current);
      jumpFlashTimerRef.current = window.setTimeout(() => setHighlightedId(null), 2000);
    },
    [isFlatTimeline, items, scrollContainerEl],
  );

  // Header thread navigator. `open` and `pinned` live here rather than inside
  // the panel because the global shortcut has to be able to open it already
  // pinned, and because the rail needs `threadNavHoverId` to light the tick
  // the panel's pointer is resting on — the two navigators share one
  // coordinate system (MUL-5755).
  const [threadNavOpen, setThreadNavOpen] = useState(false);
  const [threadNavPinned, setThreadNavPinned] = useState(false);
  const [threadNavHoverId, setThreadNavHoverId] = useState<string | null>(null);
  const handleThreadNavOpenChange = useCallback((open: boolean, pinned: boolean) => {
    setThreadNavOpen(open);
    setThreadNavPinned(pinned);
    if (!open) setThreadNavHoverId(null);
  }, []);

  // Global Mod+Shift+O. Scoped to the mounted issue detail and gated on
  // visibility the same way Cmd+F is, so on desktop only the visible tab
  // intercepts the key.
  useEffect(() => {
    if (minimapThreads.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || isImeComposing(e)) return;
      if (!shortcutMatchesEvent(getShortcut("openThreadNav"), e)) return;
      if (!scrollContainerEl || scrollContainerEl.getClientRects().length === 0) return;
      e.preventDefault();
      // The shortcut is a deliberate act, so it opens the pinned state
      // directly. Pressing it again over a hover preview pins that preview
      // rather than closing it, matching what pressing the button does.
      if (threadNavOpen && threadNavPinned) {
        handleThreadNavOpenChange(false, false);
      } else {
        handleThreadNavOpenChange(true, true);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    handleThreadNavOpenChange,
    minimapThreads.length,
    scrollContainerEl,
    threadNavOpen,
    threadNavPinned,
  ]);

  // Attachments uploaded against this issue. Drives the description
  // editor's click-time fresh-sign download: NodeViews match
  // `src`/`href` against this list to resolve an attachment id before
  // calling `/api/attachments/{id}`.
  const { data: issueAttachments } = useQuery(issueAttachmentsOptions(id, wsId));

  // Parent issue query — seeded on demand from TQ list cache without subscribing.
  const parentIssueId = issue?.parent_issue_id;
  const { data: parentIssue = null } = useQuery({
    ...issueDetailOptions(wsId, parentIssueId ?? ""),
    enabled: !!parentIssueId,
    initialData: () => findCachedListIssue(queryClient, wsId, parentIssueId),
  });

  // Project segment in the breadcrumb. The issue's project_id is the source of
  // truth — same URL renders the same breadcrumb regardless of entry path.
  const issueProjectId = issue?.project_id;
  const sourceKey = `issue:${wsId}:${issueProjectId}:${id}`;
  const sourceOpen = useSourceCodeStore((state) => !!issueProjectId && state.issueDrawerOpen[sourceKey] === true);
  const setDrawerOpen = useSourceCodeStore((state) => state.setIssueDrawerOpen);
  const sourceToggle = useRef<HTMLButtonElement>(null);
  const closeSource = useCallback((revealSidebar = false) => {
    if (!isMobile) {
      const restoreOpen = revealSidebar || desktopSidebarOpen;
      beginDesktopSidebarToggle(restoreOpen);
      window.requestAnimationFrame(() => {
        if (restoreOpen) sidebarRef.current?.expand();
        else sidebarRef.current?.collapse();
      });
    }
    setDrawerOpen(sourceKey, false);
    sourceToggle.current?.focus();
  }, [beginDesktopSidebarToggle, desktopSidebarOpen, isMobile, setDrawerOpen, sidebarRef, sourceKey]);
  const { data: breadcrumbProject = null } = useQuery({
    ...projectDetailOptions(wsId, issueProjectId ?? ""),
    enabled: !!issueProjectId,
  });
  // Parent's children — used to render the "x/y" progress next to the
  // "Sub-issue of …" breadcrumb under the title and stage max in sidebar.
  const { data: parentChildIssues = EMPTY_ISSUES } = useQuery({
    ...childIssuesOptions(wsId, parentIssueId ?? ""),
    enabled: !!parentIssueId,
  });

  const loading = issueLoading;

  // Deep-link landing. Semantically equivalent to navigating to
  // `#comment-${id}`: find the element with that id, scrollIntoView it.
  // When `highlightCommentId` is set the timeline below renders flat (no
  // virtualization), so every comment id is in the DOM by the time this
  // effect runs after commit.
  //
  // For a reply inside a folded resolved thread, the reply is not in items
  // (only the resolved-bar root is). Auto-expand the thread first; the
  // effect re-runs once items re-flatten.
  //
  // `scrollContainerEl` is in deps because the component early-returns a
  // loading skeleton while the issue query is pending. The scroll-container
  // ref populates only on the post-loading render, so it's the signal that
  // the timeline (and the deep-link target id) has actually rendered.
  useEffect(() => {
    if (!highlightCommentId || items.length === 0) return;
    // An explicit replay request (re-click on the already-open notification
    // row): the host cleared the memento entry and bumped the token, so
    // re-arm the landing guard and fall through to the jump.
    if (lastHighlightRequestTokenRef.current !== highlightRequestToken) {
      lastHighlightRequestTokenRef.current = highlightRequestToken;
      didHighlightRef.current = null;
    }
    if (didHighlightRef.current === highlightCommentId) return;
    // The deep link already landed before this mount (memento entry — a tab
    // switch back or an in-tab return). The restored scroll offset is the
    // state the user left, and the jump must not fight it. A fresh selection
    // clears the entry, so this only ever suppresses a *repeat* landing.
    if (consumedHighlightRef.current === highlightCommentId) {
      didHighlightRef.current = highlightCommentId;
      return;
    }

    const rootId = replyToRoot.get(highlightCommentId);
    if (rootId && rootId !== highlightCommentId) {
      // Root resolved → the whole thread is a folded bar.
      if (items[targetIdx]?.kind === "resolved-bar") {
        toggleResolvedExpand(rootId, true);
        return;
      }
      // A reply is the resolution → the other replies fold behind the
      // "N comments" bar; expand if the target is one of those folded replies.
      const rootItem = items[targetIdx];
      if (rootItem?.kind === "comment" && !expandedResolved.has(rootId)) {
        const resolution = deriveThreadResolution(
          rootItem.entry,
          timelineView.threadReplies.get(rootId) ?? EMPTY_REPLIES,
        );
        if (resolution.kind === "reply" && resolution.resolutionId !== highlightCommentId) {
          toggleResolvedExpand(rootId, true);
          return;
        }
      }
    }

    const el = document.getElementById(`comment-${highlightCommentId}`);
    const container = scrollContainerEl;
    if (!el || !container) return;

    didHighlightRef.current = highlightCommentId;
    // Record the landing in the memento so a remount that merely restores
    // this view (tab switch back) skips the jump instead of replaying it
    // over the restored scroll position.
    writeViewState(issueHighlightMementoKey(id), highlightCommentId);

    // Center the target comment WITHIN its own scroll container by driving the
    // container's scrollTop directly — never native scrollIntoView. Native
    // scrollIntoView is spec'd to scroll EVERY scrollable ancestor: on a cold
    // mount where the timeline is still growing (streaming agent), the inner
    // scroller can't satisfy centering on its own, so the scroll propagates up
    // and moves the desktop shell's `overflow:hidden` wrapper — shoving the
    // whole page, header included, off the top with no scrollbar to recover,
    // until a resize reflows it (#3929). Scoping the scroll to `container`
    // keeps it contained; re-centering across frames lands the comment
    // precisely once async heights (markdown, code highlight, streamed replies)
    // settle, instead of leaning on the ancestor scroll the way native did.
    let rafId = 0;
    let frames = 0;
    let last = -1;
    const center = () => {
      const c = container.getBoundingClientRect();
      const e = el.getBoundingClientRect();
      const target = Math.max(
        0,
        container.scrollTop + (e.top - c.top) - (container.clientHeight - e.height) / 2,
      );
      container.scrollTop = target;
      // Content is still laying out → the centered offset keeps shifting; keep
      // re-centering until it stabilizes (within 1px) or we hit ~0.5s of frames.
      if (Math.abs(target - last) > 1 && ++frames < 30) {
        last = target;
        rafId = requestAnimationFrame(center);
      }
    };
    rafId = requestAnimationFrame(center);

    setHighlightedId(highlightCommentId);
    const fade = window.setTimeout(() => setHighlightedId(null), 2500);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(fade);
    };
  }, [highlightCommentId, highlightRequestToken, id, writeViewState, items, targetIdx, scrollContainerEl, replyToRoot, expandedResolved, timelineView, toggleResolvedExpand]);

  const descEditorRef = useRef<ContentEditorRef>(null);
  // Keep the description editor mounted from the start. Unlike the empty
  // composer shells, a long rendered description cannot swap between
  // react-markdown and ProseMirror without small per-block height differences
  // accumulating into a visible scroll/layout jump. The chunked Markdown path
  // keeps this single eager editor affordable; title and composers stay lazy.
  const titleEditorRef = useRef<TitleEditorRef>(null);
  const titleBaseRef = useRef<string | undefined>(issue?.title);
  const [titleConflictDraft, setTitleConflictDraft] = useState<string | null>(null);
  // Bumped when a conflicting title draft is discarded. TitleEditor reads its
  // text from `defaultValue` at mount and exposes no imperative setter, so
  // remounting is the only way to put the server's title back in the editor.
  const [titleResetToken, setTitleResetToken] = useState(0);
  useEffect(() => {
    setTitleConflictDraft(null);
    titleBaseRef.current = undefined;
  }, [id]);
  const titleLazy = useLazyEditor({ editorRef: titleEditorRef, resetKey: id });
  const { isDragOver: descDragOver, dropZoneProps: descDropZoneProps } = useFileDropZone({
    onDrop: (files) => files.forEach((file) => descEditorRef.current?.uploadFile(file)),
  });
  // Pending uploads in the description editor. We don't pass `issueId` on
  // upload (to avoid orphaning attachments when the user deletes the file
  // from the markdown), so they start unattached and we re-bind them via
  // `attachment_ids` on the next description save. Drives editor previews
  // so text/code attachments show an Eye before the bind round-trips.
  const [descPendingAttachments, setDescPendingAttachments] = useState<Attachment[]>([]);
  const descPendingAttachmentsRef = useRef<Attachment[]>([]);
  // Memoized because the image sequence below keys off this array: without it
  // the concat branch hands a fresh reference to every render and rebuilds the
  // whole issue's sequence on each one.
  const descEditorAttachments = useMemo(
    () =>
      descPendingAttachments.length > 0
        ? [...(issueAttachments ?? []), ...descPendingAttachments]
        : issueAttachments,
    [issueAttachments, descPendingAttachments],
  );

  // Every image in this issue, in the order the page renders them: the
  // description first, then each timeline comment with its thread replies
  // nested under it (MUL-5752). Built from `items` rather than the flat
  // timeline so a reply sits next to the root it renders under, and from data
  // rather than the DOM because Virtuoso only mounts the visible window.
  //
  // A resolved thread that is currently collapsed still contributes its
  // images: they belong to the issue and are one click from being on screen,
  // so leaving them out would make the counter change depending on which
  // threads happen to be folded.
  const imageSequence = useMemo(() => {
    const blocks: ImageSequenceBlock[] = [
      { content: issue?.description, attachments: descEditorAttachments },
    ];
    for (const item of items) {
      if (item.kind === "activity-group") continue;
      blocks.push({
        content: item.entry.content,
        attachments: item.entry.attachments,
      });
      for (const reply of timelineView.threadReplies.get(item.entry.id) ?? []) {
        blocks.push({ content: reply.content, attachments: reply.attachments });
      }
    }
    return collectImageSequence(blocks);
  }, [issue?.description, descEditorAttachments, items, timelineView.threadReplies]);

  const handleDescriptionUpload = useCallback(
    async (file: File) => {
      const result = await uploadWithToast(file);
      if (result) {
        descPendingAttachmentsRef.current = [
          ...descPendingAttachmentsRef.current,
          result,
        ];
        setDescPendingAttachments(descPendingAttachmentsRef.current);
      }
      return result;
    },
    [uploadWithToast],
  );

  useEffect(() => {
    descPendingAttachmentsRef.current = [];
    setDescPendingAttachments([]);
  }, [id]);

  // Shared issue actions (mutations, pin, copy-link, modal dispatch, etc.).
  // Called before the `if (!issue)` early return so hook order stays stable.
  const actions = useIssueActions(issue);
  const handleUpdateField = actions.updateField;

  const handleToggleSidebar = useCallback(() => {
    if (sourceOpen) {
      closeSource(true);
      return;
    }
    if (isMobile) {
      setMobileSidebarOpen((open) => !open);
      return;
    }

    const panel = sidebarRef.current;
    if (!panel) return;
    const nextOpen = panel.isCollapsed();
    beginDesktopSidebarToggle(nextOpen);
    window.requestAnimationFrame(() => {
      if (nextOpen) panel.expand();
      else panel.collapse();
    });
  }, [beginDesktopSidebarToggle, closeSource, isMobile, sidebarRef, sourceOpen]);

  const [sidebarTabChoice, setSidebarTabChoice] = useState<"trace" | "properties" | null>(null);
  const [commentPrefill, setCommentPrefill] = useState<{ id: number; markdown: string } | null>(null);
  const [topologyOpen, setTopologyOpen] = useState(false);
  const handleOpenTopology = useCallback(() => setTopologyOpen(true), []);
  const sidebarTraceContainerRef = useRef<HTMLDivElement>(null);
  const [traceHighlightPulse, setTraceHighlightPulse] = useState(false);
  const traceHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setSidebarTabChoice(null);
    setCommentPrefill(null);
    setTopologyOpen(false);
    setTraceHighlightPulse(false);
    if (traceHighlightTimerRef.current) {
      clearTimeout(traceHighlightTimerRef.current);
      traceHighlightTimerRef.current = null;
    }
  }, [id]);
  useEffect(() => {
    return () => {
      if (traceHighlightTimerRef.current) {
        clearTimeout(traceHighlightTimerRef.current);
      }
    };
  }, []);

  // Lightweight presence projection only (`hasTasks`, `hasActiveTask`).
  // The full `useLiveExecutionTrace` subscription (1s `nowMs` timer + WS
  // `task:message` stream + 7 queries) lives inside `IssueLiveExecutionZone`
  // so ticks and streaming chunks trigger 0 re-renders on OrdinaryIssueDetail.
  // Resolve to `issue.id` so human-readable route identifiers share the exact
  // `issueKeys.tasks(issue.id, wsId)` cache entry with `useLiveExecutionTrace`.
  const resolvedIssueIdForTrace = issue?.id ?? id;
  const {
    hasTasks: hasExecutionTasks,
  } = useIssueExecutionPresence(resolvedIssueIdForTrace, wsId, executionAllowed && !!issue);
  const resolvedAssigneeType = issue?.assignee_type ?? null;
  const resolvedAssigneeId = issue?.assignee_id ?? null;
  const liveExecutionIssue = useMemo(
    () => ({
      id: resolvedIssueIdForTrace,
      assignee_type: resolvedAssigneeType,
      assignee_id: resolvedAssigneeId,
    }),
    [resolvedIssueIdForTrace, resolvedAssigneeType, resolvedAssigneeId],
  );

  const handleJumpToTraceComment = useCallback(
    (commentId: string) => {
      // Replies belong to their root thread id in the virtualized timeline.
      const byId = new Map(timeline.map((e) => [e.id, e]));
      let cur = byId.get(commentId);
      while (cur?.parent_id && byId.get(cur.parent_id)) {
        cur = byId.get(cur.parent_id)!;
      }
      const targetId = cur?.id ?? commentId;
      if (isMobile) setMobileSidebarOpen(false);
      jumpToThread(targetId);
    },
    [isMobile, jumpToThread, timeline],
  );

  const handlePrefillTraceComment = useCallback(
    (markdown: string) => {
      if (isMobile) setMobileSidebarOpen(false);
      setCommentPrefill((prev) => ({ id: (prev?.id ?? 0) + 1, markdown }));
      if (scrollContainerEl) {
        scrollContainerEl.scrollTop = scrollContainerEl.scrollHeight;
      }
    },
    [isMobile, scrollContainerEl],
  );

  const showTraceTab = executionAllowed && hasExecutionTasks;
  const activeSidebarTab: "trace" | "properties" = showTraceTab
    ? (sidebarTabChoice ?? "trace")
    : "properties";
  const sidebarWidth = useIssueSidebarWidth({
    layoutId, tab: sourceOpen ? "source" : activeSidebarTab, panelRef: sidebarRef,
    open: desktopSidebarOpen || sourceOpen, defaultLayout, onLayoutChanged,
  });
  const toggleSidebarWidthRef = useRef(sidebarWidth.toggleWidth);
  toggleSidebarWidthRef.current = sidebarWidth.toggleWidth;
  const handleToggleSidebarWidth = useCallback(() => {
    toggleSidebarWidthRef.current();
  }, []);
  const widthLabel = sidebarWidth.action === "widen"
    ? t(($) => $.detail.sidebar_widen)
    : sidebarWidth.action === "restore"
      ? t(($) => $.detail.sidebar_restore)
      : t(($) => $.detail.sidebar_reset);

  const revealSidebarTrace = useCallback(() => {
    window.requestAnimationFrame(() => {
      const el = sidebarTraceContainerRef.current;
      if (!el) return;
      const scrollParent = el.closest<HTMLElement>(".overflow-y-auto");
      if (scrollParent) {
        if (typeof scrollParent.scrollTo === "function") {
          scrollParent.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          scrollParent.scrollTop = 0;
        }
      } else if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
    setTraceHighlightPulse(true);
    if (traceHighlightTimerRef.current) {
      clearTimeout(traceHighlightTimerRef.current);
    }
    traceHighlightTimerRef.current = setTimeout(() => {
      setTraceHighlightPulse(false);
      traceHighlightTimerRef.current = null;
    }, 900);
  }, []);

  const handleOpenExecutionTrace = useCallback(() => {
    if (!showTraceTab) {
      setTopologyOpen(true);
      return;
    }
    if (sourceOpen) {
      setSidebarTabChoice("trace");
      handleToggleSidebar();
      return;
    }

    if (isMobile) {
      if (mobileSidebarOpen && activeSidebarTab === "trace") {
        setTopologyOpen(true);
        return;
      }
      setSidebarTabChoice("trace");
      setMobileSidebarOpen(true);
      revealSidebarTrace();
      return;
    }

    const panel = sidebarRef.current;
    const sidebarCollapsed = panel ? panel.isCollapsed() : !desktopSidebarOpen;

    // When the right sidebar is already expanded on the trace tab, pulse and
    // focus it in place instead of abruptly launching another modal.
    if (!sidebarCollapsed && activeSidebarTab === "trace") {
      revealSidebarTrace();
      return;
    }

    setSidebarTabChoice("trace");
    if (sidebarCollapsed) {
      if (panel) {
        beginDesktopSidebarToggle(true);
        window.requestAnimationFrame(() => {
          panel.expand();
          revealSidebarTrace();
        });
        return;
      }
      setTopologyOpen(true);
      return;
    }

    revealSidebarTrace();
  }, [
    activeSidebarTab,
    beginDesktopSidebarToggle,
    desktopSidebarOpen,
    isMobile,
    mobileSidebarOpen,
    revealSidebarTrace,
    showTraceTab,
    sidebarRef,
    sourceOpen,
    handleToggleSidebar,
  ]);

  useRightSidebarShortcut(rightSidebarShortcutTargetRef, handleToggleSidebar);

  useIssueDetailScrollRestore({
    restoreKey: `${wsId}:${id}`,
    scrollContainerEl,
    ready: !!issue && !loading && !timelineLoading,
    // Disabled only while the comment deep link still has a landing to run —
    // the jump owns the scroll then. Once the landing is consumed (a tab
    // switch back), this hook's retry loop IS the restore: the one-shot
    // ref-attach assignment clamps against a container whose async content
    // (markdown, images) hasn't reached its captured height yet.
    disabled: !!highlightCommentId && consumedHighlightId !== highlightCommentId,
    // The tab memento's offset, when the platform serves one. It must win
    // over this hook's module-level map — see the parameter doc.
    overrideTop: restoredScrollTop,
  });

  // Keep the identity value stable across unrelated issue-detail updates so
  // context consumers only re-render when the owning issue changes identity.
  const resolvedIssueId = issue?.id;
  const resolvedIssueIdentifier = issue?.identifier;
  const currentIssueRenderContext = useMemo(
    () =>
      resolvedIssueId && resolvedIssueIdentifier
        ? { id: resolvedIssueId, identifier: resolvedIssueIdentifier }
        : null,
    [resolvedIssueId, resolvedIssueIdentifier],
  );

  if (issueUnavailable && !issueNotFound) {
    return <IssueLoadError accessDenied isRetrying={false} onRetry={() => void refetchIssue()} leading={leadingAction} />;
  }

  if (!issue && !issueNotFound && (issueQuery.isError || issueQuery.errorUpdatedAt > 0)) {
    return <IssueLoadError isRetrying={issueQuery.isFetching} onRetry={() => void refetchIssue()} leading={leadingAction} />;
  }

  if (loading) {
    return <IssueDetailSkeleton leading={leadingAction} presentation={presentation} />;
  }

  if (!issue) {
    return <IssueNotFound showBackLink={!onDelete} leading={leadingAction} />;
  }

  const descriptionServer = api.getBaseUrl();
  const descriptionDraftKey = issueDescriptionDraftKey(descriptionServer, user?.id ?? "", wsId, issue.id);

  const widthButton = !isMobile && (
    <Button
      variant="outline"
      size="sm"
      className="shrink-0 gap-1 px-2 text-caption"
      aria-label={widthLabel}
      title={widthLabel}
      onClick={handleToggleSidebarWidth}
    >
      {sidebarWidth.action === "widen" ? <ChevronsLeft /> : <ChevronsRight />}
      <span className="hidden @min-[340px]:inline">{widthLabel}</span>
    </Button>
  );

  const propertiesSidebarBody = (
    <IssuePropertiesSidebar
      wsId={wsId}
      issue={issue}
      issueId={id}
      executionAllowed={executionAllowed}
      parentIssue={parentIssue}
      parentChildIssues={parentChildIssues}
      iterationHistoryOpen={iterationHistoryOpen}
      onIterationHistoryOpenChange={onIterationHistoryOpenChange}
      onUpdateField={handleUpdateField}
      onRemoveParent={actions.removeParent}
      widthAction={!isMobile && !showTraceTab ? sidebarWidth.action : null}
      onToggleWidth={handleToggleSidebarWidth}
    />
  );

  const sidebarContent = showTraceTab ? (
    <div className="space-y-3">
      <div className="@container flex items-center gap-2">
        <div
          role="tablist"
          aria-label={t(($) => $.execution_trace.sidebar_tabs_aria)}
          className="grid min-w-0 flex-1 grid-cols-[1.6fr_1fr] gap-1 rounded-lg border border-border bg-muted/45 p-0.5 @min-[340px]:grid-cols-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSidebarTab === "trace"}
            onClick={() => setSidebarTabChoice("trace")}
            className={cn(
              "flex min-w-0 items-center justify-center gap-1.5 rounded-md px-1 py-1 text-label font-medium transition-colors",
              activeSidebarTab === "trace"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <IssueLiveExecutionTabLabel />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSidebarTab === "properties"}
            onClick={() => setSidebarTabChoice("properties")}
            className={cn(
              "flex min-w-0 items-center justify-center rounded-md px-1 py-1 text-label font-medium transition-colors",
              activeSidebarTab === "properties"
                ? "bg-background text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="truncate">{t(($) => $.detail.section_properties)}</span>
          </button>
        </div>
        {widthButton}
      </div>
      {activeSidebarTab === "trace" ? (
        <div
          ref={sidebarTraceContainerRef}
          className={cn(
            "rounded-xl transition-shadow duration-300",
            traceHighlightPulse && "ring-2 ring-info/45 ring-offset-2 ring-offset-background",
          )}
        >
          <IssueLiveExecutionSidebarPanel
            issueId={id}
            workspaceId={wsId}
            identifier={issue.identifier}
            onJumpToComment={handleJumpToTraceComment}
            onPrefillComment={handlePrefillTraceComment}
            onOpenTopology={handleOpenTopology}
          />
        </div>
      ) : (
        propertiesSidebarBody
      )}
    </div>
  ) : (
    propertiesSidebarBody
  );

  // Shared row renderer for both timeline render modes (flat / virtualized).
  // The wrapper `id="comment-..."` is the deep-link target — equivalent to
  // a native `<a href="#comment-...">` anchor.
  const renderItem = (_i: number, item: TimelineItem): React.ReactElement => {
    if (item.kind === "resolved-bar") {
      return (
        <div className="pb-3" id={`comment-${item.id}`}>
          <ResolvedThreadBar
            entry={item.entry}
            replies={timelineView.threadReplies.get(item.id) ?? EMPTY_REPLIES}
            onExpand={() => toggleResolvedExpand(item.id, true)}
          />
        </div>
      );
    }
    if (item.kind === "comment") {
      const isResolved = !!item.entry.resolved_at;
      return (
        <div className="pb-3" id={`comment-${item.id}`}>
          <CommentCard
            issueId={id}
            entry={item.entry}
            replies={timelineView.threadReplies.get(item.id) ?? EMPTY_REPLIES}
            currentUserId={user?.id}
            canModerate={canModerateComments}
            onReply={submitReply}
            onReplyAccepted={scrollToTimelineBottom}
            onEdit={editComment}
            onDelete={deleteComment}
            onToggleReaction={handleToggleReaction}
            onCreateSubIssue={executionAllowed ? openCommentSubIssue : undefined}
            onResolveToggle={handleResolveToggle}
            onCollapseResolved={isResolved ? () => toggleResolvedExpand(item.id, false) : undefined}
            expandedResolvedIds={expandedResolved}
            onResolvedExpandChange={toggleResolvedExpand}
            highlightedCommentId={highlightedId}
          />
        </div>
      );
    }
    // activity-group
    const expanded = expandedActivityIds.has(item.id)
      ? true
      : collapsedActivityIds.has(item.id)
        ? false
        : item.id === lastActivityGroupId;
    const truncateOlder = item.id === lastActivityGroupId;
    const showOlder = showOlderActivityIds.has(item.id);
    return (
      <ActivityBlock
        entries={item.entries}
        expanded={expanded}
        onToggle={() => toggleActivityBlock(item.id, expanded)}
        truncateOlder={truncateOlder}
        showOlder={showOlder}
        onToggleShowOlder={() => showOlderActivities(item.id)}
        getActorName={getActorName}
        resolveStatusLabel={resolveStatusLabel}
        resolveStatusCategory={resolveStatusCategory}
        resolveStatusColor={resolveStatusColor}
        t={t}
        timeAgo={timeAgo}
      />
    );
  };

  // Breadcrumb shows the single most-direct container, never a fabricated chain.
  // project_id and parent_issue_id are orthogonal (a sub-issue can live in a
  // different project than its parent), so we never render both: parent wins,
  // else project, else nothing. The project is still shown in the properties
  // panel. The workspace name is intentionally absent — "all issues" is a view,
  // not a container.
  const breadcrumbSegments: BreadcrumbSegment[] = parentIssue
    ? [{ href: paths.issueDetail(parentIssue.id), label: parentIssue.identifier }]
    : breadcrumbProject
      ? [
          {
            href: paths.projectDetail(breadcrumbProject.id),
            className: "flex items-center gap-1 min-w-0 max-w-72",
            label: (
              <>
                <ProjectIcon project={breadcrumbProject} size="sm" />
                <span className="min-w-0 truncate">{breadcrumbProject.title}</span>
              </>
            ),
          },
        ]
      : [];

  const detailContent = (
    // Hosts the one image viewer this issue's images page through — see
    // ImageSequenceProvider. Wraps the whole column so the description
    // editor's images and the timeline's images share one sequence.
    <CurrentIssueRenderContextProvider value={currentIssueRenderContext}>
    <ImageSequenceProvider items={imageSequence}>
    <div className="relative flex h-full min-w-0 flex-1 flex-col">
        {/* In-page find bar — floats over the top-right of the content column
            (below the breadcrumb header), outside the scroll container so it
            stays put while the timeline scrolls and its own text isn't walked.
            z-30: must beat every sticky affordance pinned at the timeline's
            top-0 (comment headers z-10, resolve collapse bars z-20) — at equal
            z the later-in-DOM sticky bar paints over the find bar and orphans
            its close button (MUL-4414). On desktop it also steps inside the
            thread rail's right-edge strip, so an open find bar can't cover
            the topmost ticks. */}
        {find.open && (
          <FindBar
            find={find}
            className={cn("absolute top-14 z-30", isMobile ? "right-4" : "right-10")}
          />
        )}
        <BreadcrumbHeader
          leading={leadingAction}
          segments={presentation === "triage" ? [] : breadcrumbSegments}
          leaf={
            <AppLink
              href={paths.issueDetail(issue.id)}
              className="flex min-w-0 transition-opacity hover:opacity-80"
            >
              <span className="truncate font-medium text-foreground">
                {issue.identifier}{presentation !== "triage" && ` ${issue.title}`}
              </span>
            </AppLink>
          }
          actions={
            <>
            {/* Live "agent is working" chip, leftmost in the right cluster so
                it never overlaps the title (which truncates to make room).
                It self-hides when no agent is active. */}
            <IssueAgentHeaderChip issueId={id} />
            {issueProjectId && (
              <Tooltip>
                <TooltipTrigger render={
                  <Button ref={sourceToggle} size="icon-sm" variant={sourceOpen ? "secondary" : "ghost"}
                    className={sourceOpen ? undefined : "text-muted-foreground"}
                    aria-expanded={sourceOpen} aria-label={t(($) => $.detail.view_source)}
                    onClick={() => sourceOpen ? closeSource() : setDrawerOpen(sourceKey, true)}>
                    <CodeXml />
                  </Button>
                } />
                <TooltipContent side="bottom">{t(($) => $.detail.view_source)}</TooltipContent>
              </Tooltip>
            )}
            {/* Thread navigator. Leftmost of the action buttons because it
                navigates the document, while everything to its right acts on
                the issue. Hidden on mobile with the rail: the panel would work
                there, but it needs a sheet rather than a popover to be usable
                one-handed, which is its own change. */}
            {!isMobile && (
              <ThreadNavPanel
                threads={minimapThreads}
                onJump={jumpToThread}
                onHoverThread={setThreadNavHoverId}
                open={threadNavOpen}
                pinned={threadNavPinned}
                onOpenChange={handleThreadNavOpenChange}
              />
            )}
            {executionAllowed && onDone && !issueBehavesAsAny(issue, ["done", "cancelled"]) && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground"
                      onClick={() => {
                        handleUpdateField(
                          { status: "done" },
                          { onSuccess: () => onDone?.() },
                        );
                      }}
                      aria-label={t(($) => $.detail.mark_done_tooltip)}
                    >
                      <CircleCheck />
                    </Button>
                  }
                />
                <TooltipContent side="bottom">{t(($) => $.detail.mark_done_tooltip)}</TooltipContent>
              </Tooltip>
            )}
            {executionAllowed && onDone && issueBehavesAs(issue, "done") && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground"
                      onClick={() => { onDone(); }}
                      aria-label={t(($) => $.detail.archive_tooltip)}
                    >
                      <Archive />
                    </Button>
                  }
                />
                <TooltipContent side="bottom">{t(($) => $.detail.archive_tooltip)}</TooltipContent>
              </Tooltip>
            )}
            {headerActions}
            {((executionAllowed && onDone && (!issueBehavesAsAny(issue, ["done", "cancelled"]) || issueBehavesAs(issue, "done"))) || headerActions) && (
              <div aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    onClick={() => setDistillOpen(true)}
                    aria-label={kbT(($) => $.distill.trigger_label)}
                  >
                    <BookOpen />
                  </Button>
                }
              />
              <TooltipContent side="bottom">{kbT(($) => $.distill.trigger_tooltip)}</TooltipContent>
            </Tooltip>
            {distillOpen && (
              <Suspense fallback={null}>
                <DistillToKnowledgeDialog
                  open={distillOpen}
                  onOpenChange={setDistillOpen}
                  sourceType="issue"
                  sourceWorkspaceId={issue.workspace_id}
                  sourceRefId={issue.id}
                />
              </Suspense>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn("text-muted-foreground", actions.isPinned && "text-foreground")}
                    onClick={actions.togglePin}
                    aria-label={actions.isPinned ? t(($) => $.detail.unpin_tooltip) : t(($) => $.detail.pin_tooltip)}
                  >
                    <Bookmark className={cn(actions.isPinned && "fill-current")} />
                  </Button>
                }
              />
              <TooltipContent side="bottom">{actions.isPinned ? t(($) => $.detail.unpin_tooltip) : t(($) => $.detail.pin_tooltip)}</TooltipContent>
            </Tooltip>
            {executionAllowed ? <IssueActionsDropdown
              issue={issue}
              align="end"
              // When a parent passes `onDelete`, we detect deletion via effect
              // above and skip navigation. Otherwise the modal takes us back
              // to the list we came from, falling back to all issues.
              onDeletedFallbackPath={onDelete ? undefined : paths.issues()}
              trigger={
                <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={t(($) => $.detail.actions_tooltip)}>
                  <MoreHorizontal />
                </Button>
              }
            /> : <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t(($) => $.detail.actions_tooltip)}><MoreHorizontal /></Button>} />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={actions.copyLink}>{t(($) => $.actions.copy_link)}</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={() => actions.openDeleteConfirm({ onDeletedFallbackPath: onDelete ? undefined : paths.issues() })}>{t(($) => $.actions.delete_issue)}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant={sidebarOpen && !sourceOpen ? "secondary" : "ghost"}
                    size="icon-sm"
                    className={sidebarOpen ? "" : "text-muted-foreground"}
                    onClick={handleToggleSidebar}
                    ref={sidebarToggleRef}
                    aria-expanded={sidebarOpen && !sourceOpen}
                    aria-label={t(($) => $.detail.sidebar_tooltip)}
                  >
                    <PanelRight />
                  </Button>
                }
              />
              <TooltipContent side="bottom">{t(($) => $.detail.sidebar_tooltip)}</TooltipContent>
            </Tooltip>
            </>
          }
        />

        {(issueQuery.isError || resolutionError) && (
          <IssueLoadError
            retained
            isRetrying={issueQuery.isFetching || resolutionError?.isRetrying === true}
            onRetry={() => {
              if (issueQuery.isError) void refetchIssue();
              resolutionError?.onRetry();
            }}
          />
        )}

        {!executionAllowed && presentation !== "triage" && (
          <div role="status" className="shrink-0 border-b border-surface-border bg-muted/40 px-4 py-3 text-body">
            <p>{triageT(($) => $.admission_hint)}</p>
            <AppLink
              className="inline-flex min-h-11 items-center underline md:min-h-8"
              href={`${paths.triage()}?issue=${encodeURIComponent(issue.id)}${issue.admission_status === "pending" ? "" : "&view=history"}`}
            >
              {triageT(($) => $.review_link)}
            </AppLink>
          </div>
        )}

        {executionAllowed && (
          <IssueLiveExecutionBannerZone
            onOpenTrace={handleOpenExecutionTrace}
            tracePanelOpen={desktopSidebarOpen && showTraceTab && activeSidebarTab === "trace"}
          />
        )}

        {/* scrollbar-gutter both-edges: with classic (space-taking) scrollbars —
            macOS with a mouse or "always show", Windows, Linux — the global
            `scrollbar-width: thin` carves ~11px off the right side only, so the
            centered column reads 32px left vs 43px right (MUL-4404). Mirroring
            the gutter restores symmetry; overlay-scrollbar platforms reserve
            nothing and render unchanged. Triage is left aligned with its host
            header and footer, so only the right scrollbar gutter is reserved. */}
        <div
          ref={attachScrollContainer}
          data-tab-scroll-root={scrollContainerKey}
          className={cn("relative flex-1 overflow-y-auto", presentation === "triage" ? "[scrollbar-gutter:stable]" : "[scrollbar-gutter:stable_both-edges]")}
        >
        {/* Gutters: 32px is a comfortable reading margin on a desktop column
            but eats 16% of a 393px phone, so below `md` they drop to 12px. */}
        <div className={cn(
          "w-full max-w-4xl",
          presentation === "triage"
            ? cn(PAGE_GUTTER, "py-5 md:py-6")
            : "mx-auto px-3 py-6 md:px-8 md:py-8",
        )}>
          {titleLazy.active && (
            <div className={titleLazy.ready ? undefined : "hidden"}>
              <TitleEditor
                key={`title-${id}-${titleResetToken}`}
                ref={titleEditorRef}
                defaultValue={titleConflictDraft ?? issue.title}
                placeholder={t(($) => $.detail.title_placeholder)}
                className="w-full text-display-sm font-bold leading-snug tracking-tight"
                onReady={titleLazy.onReady}
                onBlur={(value) => {
                  const trimmed = value.trim();
                  if (trimmed && trimmed !== issue.title) {
                    handleUpdateField({
                      title: trimmed,
                      title_base: titleBaseRef.current,
                    }, {
                      onSuccess: (serverIssue) => {
                        setTitleConflictDraft(null);
                        titleBaseRef.current = serverIssue.title;
                      },
                      onError: (error) => {
                        if (errorCode(error) === "revision_conflict") {
                          setTitleConflictDraft(trimmed);
                        }
                      },
                    });
                  }
                }}
              />
            </div>
          )}
          {!titleLazy.ready && (
            <div
              role="button"
              tabIndex={0}
              className="w-full cursor-text text-display-sm font-bold leading-snug tracking-tight"
              onClick={(e) => {
                // A drag-selection (copying the title) must not summon the editor.
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed) return;
                titleBaseRef.current = issue.title;
                titleLazy.activate({ x: e.clientX, y: e.clientY });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  titleBaseRef.current = issue.title;
                  titleLazy.activate();
                }
              }}
            >
              {issue.title}
            </div>
          )}
          <IssueReminderBanner
            className="mt-3"
            reminder={inboxFloatingControls ? null : issueReminder}
            inboxSnooze={
              inboxFloatingControls && !inboxFloatingControls.isArchived
                ? {
                    snoozedUntil: inboxFloatingControls.snoozedUntil,
                    snoozeNote: inboxFloatingControls.snoozeNote,
                    onEdit: inboxFloatingControls.onSnooze,
                  }
                : undefined
            }
            busy={
              inboxFloatingControls
                ? inboxFloatingControls.snoozeBusy
                : setIssueReminder.isPending || clearIssueReminder.isPending
            }
            onEdit={(anchor) => setReminderAnchor(anchor)}
            onClear={() => void handleClearIssueReminder()}
          />
          {presentation === "triage" && reviewContext && (
            <div className="mt-3">{reviewContext}</div>
          )}
          {titleConflictDraft !== null ? (
            <Suspense fallback={null}>
              <RevisionConflictCompare
              className="mt-2"
              title={t(($) => $.revision.compare_title)}
              serverLabel={t(($) => $.revision.server_version)}
              localLabel={t(($) => $.revision.local_version)}
              serverValue={issue.title}
              localValue={titleConflictDraft}
              serverAction={(
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    // Local-only: the server already holds this title, so
                    // discarding writes nothing. The remount is what puts it
                    // back into the editor (see titleResetToken).
                    setTitleConflictDraft(null);
                    titleBaseRef.current = issue.title;
                    setTitleResetToken((token) => token + 1);
                  }}
                >
                  {t(($) => $.revision.use_server)}
                </Button>
              )}
              localAction={(
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const draft = titleConflictDraft.trim();
                    if (!draft) return;
                    handleUpdateField(
                      { title: draft, title_base: issue.title },
                      {
                        onSuccess: (serverIssue) => {
                          setTitleConflictDraft(null);
                          titleBaseRef.current = serverIssue.title;
                        },
                      },
                    );
                  }}
                >
                  {t(($) => $.revision.keep_local)}
                </Button>
              )}
              />
            </Suspense>
          ) : null}

          {parentIssue && !issue.source_context && (
            <AppLink
              href={paths.issueDetail(parentIssue.id)}
              className="mt-2 inline-flex max-w-full items-center gap-1.5 text-caption text-muted-foreground hover:text-foreground transition-colors group/parent"
            >
              <span className="font-medium shrink-0">{t(($) => $.detail.sub_issue_of)}</span>
              <StatusIcon
                  status={parentIssue.status}
                  category={issueStatusCategory(parentIssue) ?? undefined}
                  className="h-3.5 w-3.5 shrink-0"
                />
              <span className="tabular-nums shrink-0">{parentIssue.identifier}</span>
              <span className="truncate group-hover/parent:text-foreground">
                {parentIssue.title}
              </span>
              {parentChildIssues.length > 0 && (() => {
                const done = parentChildIssues.filter((c) => issueBehavesAs(c, "done")).length;
                return (
                  <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 shrink-0">
                    <ProgressRing done={done} total={parentChildIssues.length} size={11} />
                    <span className="tabular-nums text-micro font-medium">
                      {done}/{parentChildIssues.length}
                    </span>
                  </span>
                );
              })()}
            </AppLink>
          )}

          <PersonalWorkSource workspaceId={wsId} issueId={issue.id} />

          {issue.source_context && (
            <SourceContextBadge
              context={issue.source_context}
              parentIssue={parentIssue}
              parentProgress={parentChildIssues.length > 0
                ? {
                    done: parentChildIssues.filter((child) => issueBehavesAs(child, "done")).length,
                    total: parentChildIssues.length,
                  }
                : undefined}
              refetchIssue={async () => {
                const result = await refetchIssue();
                return result.isError ? null : result.data;
              }}
            />
          )}

          <div
            {...descDropZoneProps}
            className="relative mt-5 rounded-lg"
          >
            {issueQuery.isPlaceholderData ? (
              <div className="space-y-2 py-2" aria-busy="true">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ) : (
              <IssueDescriptionEditor
                key={descriptionDraftKey}
                draftKey={descriptionDraftKey}
                server={descriptionServer}
                userId={user?.id ?? ""}
                issueId={issue.id}
                issueIdentifier={issue.identifier}
                editorRef={descEditorRef}
                pendingAttachments={descPendingAttachmentsRef}
                description={issue.description ?? ""}
                onUploadFile={handleDescriptionUpload}
                currentIssueId={executionAllowed ? id : undefined}
                attachments={descEditorAttachments}
              />
            )}

            <div className="flex items-center gap-1 mt-3">
              <IssueReactionsBar issueId={id} userId={user?.id} />
              <FileUploadButton
                size="sm"
                multiple
                onSelect={(file) => descEditorRef.current?.uploadFile(file)}
              />
            </div>
            {descDragOver && <FileDropOverlay />}
          </div>

          {/* Sub-issues — Linear-style */}
          <IssueSubIssuesSection
            wsId={wsId}
            issueId={id}
            resolvedIssueId={issue.id}
            executionAllowed={executionAllowed}
            onOpenCreateSubIssue={actions.openCreateSubIssue}
            onOpenTopology={executionAllowed ? handleOpenTopology : undefined}
          />

          <div className="my-8 border-t" />

          {/* Activity / Comments */}
          <div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <h2 className="text-title-sm font-semibold">{t(($) => $.detail.activity_section)}</h2>
              </div>
              <IssueSubscribersControl wsId={wsId} issueId={id} userId={user?.id} />
            </div>

            <LocalDirectoryHint projectId={issue?.project_id} />

            {/* The "agent is working" live signal now lives in the header
                (IssueAgentHeaderChip) so it stays in one fixed place and
                doesn't compete with sticky banners in this content column.
                The per-task timeline + past runs live in the right panel
                via ExecutionLogSection. */}

            {/* Timeline entries — virtualized via react-virtuoso to keep
                first-paint cost O(viewport) instead of O(N). On a 500-comment
                issue the unvirtualized .map froze the page for several
                seconds (markdown parse + lowlight code highlight runs per
                CommentCard on mount).

                customScrollParent guard: callback ref populates after the
                first commit. Without this null guard Virtuoso falls back to
                its own scroller, grabs 0 height inside overflow-y-auto, and
                miscomputes total-height on first paint. */}
            {timelineLoading && timelineView.groups.length === 0 ? (
              <TimelineSkeleton />
            ) : (
              // Two render modes:
              //   - `highlightCommentId` set (came from inbox deep-link) →
              //     render flat. Every comment mounts, every height is real,
              //     the target id is in the DOM the instant the useEffect
              //     above runs `scrollIntoView`. No virtualization estimate
              //     errors, no spacer reflow drift. Pays cold-mount cost
              //     proportional to items.length (markdown + lowlight per
              //     comment), which is acceptable in the deep-link case —
              //     the user has explicit intent to land on a specific item.
              //   - `find.open` (in-page Cmd/Ctrl+F) → also render flat, so
              //     every comment is in the DOM for the find walk to match
              //     and highlight. Same explicit-intent cold-mount trade-off.
              //   - otherwise → Virtuoso. Browsing mode, virtualization
              //     wins on first-paint perf for long timelines.
              //
              // The split is deliberate: virtualization and "land precisely
              // on a target" have fundamentally opposed contracts (estimated
              // heights vs real heights). Trying to satisfy both in one
              // path is what produced the bug history this PR closes.
              !highlightCommentId && !find.open ? (
                !scrollContainerEl ? (
                  // Skeleton while the callback ref populates so the gap
                  // between IssueDetail mount and Virtuoso mount doesn't
                  // flash empty.
                  <TimelineSkeleton />
                ) : (
                  <div className="mt-4">
                    <Virtuoso
                      key={`${wsId}:${id}`}
                      ref={virtuosoRef}
                      customScrollParent={scrollContainerEl}
                      data={items}
                      initialScrollTop={restoredScrollTop}
                      increaseViewportBy={{ top: 800, bottom: 800 }}
                      computeItemKey={(_i, item) => `${item.kind}:${item.id}`}
                      skipAnimationFrameInResizeObserver
                      // followOutput intentionally NOT set. Virtuoso treats
                      // it as a sticky "is at bottom" flag and resets
                      // scrollTop to maxScrollTop on every height-change
                      // tick — issue-detail is document-shaped, not chat.
                      itemContent={renderItem}
                    />
                  </div>
                )
              ) : (
                <div className="mt-4">
                  {items.map((item, i) => (
                    <Fragment key={`${item.kind}:${item.id}`}>
                      {renderItem(i, item)}
                    </Fragment>
                  ))}
                </div>
              )
            )}

          </div>

          {/* Bottom comment input — no avatar, full width. Direct child of
              the content column (not the Activity section): a sticky box
              can't leave its containing block, and the Activity div only
              spans the timeline — at column level `sticky bottom-0` can pin
              the composer across the whole scroll range.

              Sticky treatment mirrors list-grid's sticky header, bottom
              edge: opaque bg-background under/around the card (its rounded
              corners would otherwise leak scrolled text), a 16px gradient
              fade above (exactly the mt-4 gap, so at rest it sits over the
              page background and is invisible), and pb-4 so the card floats
              off the viewport edge — with -mb-4 giving the padding back to
              the column's py-8 so the at-rest layout doesn't shift. */}
          <div
            ref={composerRef}
            className={cn(
              "mt-4",
              stickyComposer &&
                "sticky bottom-0 z-10 -mb-4 bg-background pb-4 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-gradient-to-t before:from-background before:to-transparent",
            )}
          >
            <div className="mb-3">
              <DetailFloatingActionBar
                issue={issue}
                executionAllowed={executionAllowed}
                hidden={composerFocused}
                showScrollToBottom={showScrollToBottom}
                onScrollToBottom={handleScrollToBottom}
                onUpdateField={handleUpdateField}
                reminder={issueReminder}
                reminderBusy={setIssueReminder.isPending || clearIssueReminder.isPending}
                onOpenReminder={(anchor) => setReminderAnchor(anchor)}
                reminderButtonRef={reminderButtonRef}
                isPinned={actions.isPinned}
                onTogglePin={actions.togglePin}
                onCopyLink={actions.copyLink}
                onDelete={() =>
                  actions.openDeleteConfirm({
                    onDeletedFallbackPath: onDelete ? undefined : paths.issues(),
                  })
                }
                inboxControls={inboxFloatingControls}
              />
            </div>
            {!inboxFloatingControls && (
              <ReminderTimePicker
                open={reminderAnchor !== null}
                anchor={reminderAnchor}
                side="top"
                align="center"
                currentRemindAt={issueReminder?.remind_at ?? null}
                currentNote={issueReminder?.note ?? ""}
                busy={setIssueReminder.isPending || clearIssueReminder.isPending}
                onClose={() => setReminderAnchor(null)}
                onSave={handleSaveIssueReminder}
                onClear={issueReminder ? handleClearIssueReminder : undefined}
              />
            )}
            {/* key={id}: web's /issues/[id] route doesn't remount on
                issueId change, so without an explicit key the editor
                keeps the previous issue's in-memory content and the
                next keystroke would flush it into the new issue's
                draft key. */}
            <div
              onFocusCapture={() => setComposerFocused(true)}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setComposerFocused(false);
                }
              }}
            >
              <CommentInput
                key={id}
                issueId={id}
                executionAllowed={executionAllowed}
                onSubmit={submitComment}
                onAccepted={scrollToTimelineBottom}
                prefillRequest={commentPrefill}
              />
            </div>
          </div>
        </div>
        </div>

        {/* Thread quick-jump rail — rides the scroll container's right edge,
            next to the scrollbar, where the pointer already is while
            scrolling (MUL-4522). right-3 is the inset that works in both
            scrollbar modes: it clears a classic scrollbar's ~11px gutter,
            and the rail's own 20px width lands it exactly on the content
            column's px-8 padding when the gutter is 0 (overlay scrollbars),
            so it covers neither the scrollbar nor body text. It also clears
            the resize handle's 4px drag strip at the panel edge. Hover
            previews a thread, click jumps to it. Hidden on mobile: no
            hover, and the gutter is too tight. */}
        {!isMobile && (
          <ThreadMinimap
            threads={minimapThreads}
            scrollContainerEl={scrollContainerEl}
            onJump={jumpToThread}
            highlightedThreadId={threadNavHoverId}
            className="absolute bottom-0 right-3 top-12"
          />
        )}
      </div>
      {topologyOpen && executionAllowed && issue && (
        <Suspense fallback={null}>
          <ExecutionTopologyDialog
            open={topologyOpen}
            onOpenChange={setTopologyOpen}
            workspaceId={wsId}
            defaultScope="issue"
            issue={{
              id: issue.id,
              identifier: issue.identifier,
              title: issue.title,
            }}
          />
        </Suspense>
      )}
    </ImageSequenceProvider>
    </CurrentIssueRenderContextProvider>
  );

  const sourceDrawer = sourceOpen && issueProjectId && (
    <Suspense fallback={<Skeleton className="h-full w-full" />}>
      <IssueSourceDrawer key={sourceKey} scopeKey={sourceKey} projectId={issueProjectId}
        projectName={breadcrumbProject?.title ?? ""} issueId={issue.id} onClose={() => closeSource()} />
    </Suspense>
  );

  const layoutTree = isMobile ? (
    <div className="flex flex-1 min-h-0">
      {detailContent}
      <Sheet open={sourceOpen} onOpenChange={(open) => setDrawerOpen(sourceKey, open)}>
        <SheetContent side="right" showCloseButton={false} showMaximizeButton={false} finalFocus={sourceToggle}
          className="gap-0 overflow-hidden p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-full">
          <SheetTitle className="sr-only">{t(($) => $.detail.view_source)}</SheetTitle>
          {sourceDrawer}
        </SheetContent>
      </Sheet>
      {highlightRunId && executionAllowed && <IssueRunAnchor key={highlightRunId} issueId={id} workspaceId={wsId} runId={highlightRunId} />}
      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent side="right" className="w-[320px] overflow-y-auto p-4 pt-16">
          <SheetTitle className="sr-only">{t(($) => $.detail.section_properties)}</SheetTitle>
          {sidebarContent}
        </SheetContent>
      </Sheet>
    </div>
  ) : (
    <ResizablePanelGroup
      orientation="horizontal"
      className="flex-1 min-h-0"
      defaultLayout={defaultLayout}
      resizeTargetMinimumSize={{ fine: 12, coarse: 28 }}
      {...sidebarWidth.groupProps}
    >
      <ResizablePanel id="content" minSize={sidebarWidth.contentMin}>
        {detailContent}
        {highlightRunId && executionAllowed && <IssueRunAnchor key={highlightRunId} issueId={id} workspaceId={wsId} runId={highlightRunId} />}
      </ResizablePanel>
      <ResizableHandle
        {...sidebarWidth.handleProps}
        aria-label={sourceOpen ? t(($) => $.detail.resize_source) : t(($) => $.detail.sidebar_resize)}
        className="group/grip z-10 after:w-3 hover:before:bg-info focus-visible:before:bg-info data-[separator=active]:before:bg-info"
      >
        {(desktopSidebarOpen || sourceOpen) && (
          <span className="pointer-events-none relative z-10 flex h-11 w-3 shrink-0 items-center justify-center rounded-full border border-border bg-background text-muted-foreground group-hover/grip:border-info group-hover/grip:text-info group-focus-visible/grip:border-info group-data-[separator=active]/grip:border-info group-data-[separator=active]/grip:bg-info group-data-[separator=active]/grip:text-primary-foreground">
            <GripVertical className="size-3.5 shrink-0" />
            <span
              ref={sidebarWidth.measurement}
              aria-hidden
              className="absolute bottom-full mb-2 hidden whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-caption tabular-nums text-background group-hover/grip:block group-focus-visible/grip:block group-data-[separator=active]/grip:block"
            />
          </span>
        )}
      </ResizableHandle>
      <ResizablePanel
        id="sidebar"
        {...rightSidebarPanelMotionProps}
        data-right-sidebar-motion={desktopSidebarMotionEnabled ? "enabled" : undefined}
        defaultSize={desktopSidebarOpen ? DEFAULT_SIDEBAR_WIDTH : 0}
        minSize={sidebarWidth.sidebarMin}
        collapsible={!sourceOpen}
        groupResizeBehavior="preserve-pixel-size"
        panelRef={sidebarRef}
        onResize={sourceOpen ? undefined : handleDesktopSidebarResize}
      >
        {sourceOpen ? sourceDrawer : <AnimatedRightSidebar open={desktopSidebarVisualOpen} motionEnabled={desktopSidebarMotionEnabled} returnFocusRef={sidebarToggleRef}>
          {sidebarContent}
        </AnimatedRightSidebar>}
      </ResizablePanel>
    </ResizablePanelGroup>
  );

  return (
    <IssueLiveExecutionZone
      issue={liveExecutionIssue}
      workspaceId={wsId}
      enabled={executionAllowed}
      comments={timeline}
    >
      {layoutTree}
    </IssueLiveExecutionZone>
  );
}
