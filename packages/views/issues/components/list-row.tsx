"use client";

import { memo, useCallback, type Ref } from "react";
import { useSortable, defaultAnimateLayoutChanges } from "@dnd-kit/sortable";
import type { AnimateLayoutChanges } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { IssueCalendarDate } from "./issue-calendar-date";
import { AppLink } from "../../navigation";
import type { Issue, Project,
  IssueProperty,
} from "@multica/core/types";
import { ActorAvatar } from "../../common/actor-avatar";
import { SourceCollaborationAccount } from "../../collaboration/source-bridge";
import { PropertyIcon } from "../../common/property-icon";
import { useWorkspacePaths } from "@multica/core/paths";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useViewStore } from "@multica/core/issues/stores/view-store-context";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIntentPrefetch } from "@multica/core/hooks/use-intent-prefetch";
import { issueDetailOptions, issueTimelineOptions } from "@multica/core/issues/queries";
import { propertyListOptions } from "@multica/core/properties";
import { CustomPropertyValueDisplay } from "./pickers/custom-property-picker";
import { ProjectIcon } from "../../projects/components/project-icon";
import { PriorityIcon } from "./priority-icon";
import { ProgressRing } from "./progress-ring";
import { IssueActionsContextMenu } from "../actions";
import { LabelChip } from "../../labels/label-chip";
import { CustomStatusChip } from "./custom-status-chip";
import { IssueAgentActivityIndicator } from "./issue-agent-activity-indicator";
import { IssueMicroProgress } from "./execution-trace/issue-micro-progress";
import { useIssueSurfaceSelection } from "../surface/selection-context";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { useT } from "../../i18n";
import { ReorderControls, type ReorderOptions } from "./reorder-controls";
import { IssueReminderBadge } from "./issue-reminder-badge";
import { HighlightText } from "../../search/highlight-text";

export interface ChildProgress {
  done: number;
  total: number;
}

function ListRowContent({
  issue,
  searchQuery = "",
  childProgress,
  project,
  isDragging,
  containerRef,
  containerStyle,
  containerProps,
  checkboxProps,
  reorder,
}: {
  issue: Issue;
  searchQuery?: string;
  childProgress?: ChildProgress;
  project?: Project;
  isDragging?: boolean;
  containerRef?: Ref<HTMLDivElement>;
  containerStyle?: React.CSSProperties;
  containerProps?: Record<string, unknown>;
  reorder?: ReorderOptions;
  checkboxProps?: Pick<React.HTMLAttributes<HTMLDivElement>, "onClick" | "onMouseDown" | "onPointerDown">;
}) {
  const { t } = useT("issues");
  const selection = useIssueSurfaceSelection();
  const selected = selection.selectedIds.has(issue.id);
  const toggle = selection.toggle;
  const p = useWorkspacePaths();
  const storeProperties = useViewStore((s) => s.cardProperties);
  const cardPropertyIds = useViewStore((s) => s.cardPropertyIds);
  const rowWsId = useWorkspaceId();
  const queryClient = useQueryClient();
  const prefetchIssue = useCallback(() => {
    void queryClient.prefetchQuery(issueDetailOptions(rowWsId, issue.id));
    void queryClient.prefetchQuery(issueTimelineOptions(issue.id, rowWsId));
  }, [queryClient, rowWsId, issue.id]);
  const prefetchHandlers = useIntentPrefetch(prefetchIssue, {
    enabled: !isDragging,
  });
  const { data: workspaceProperties = [] } = useQuery(propertyListOptions(rowWsId));
  const cardCustomProperties = cardPropertyIds
    .map((id) => workspaceProperties.find((p) => p.id === id))
    .filter((p): p is IssueProperty => !!p && issue.properties?.[p.id] !== undefined);
  const labels = issue.labels ?? [];

  const showProject = storeProperties.project && project;
  const showChildProgress = storeProperties.childProgress && childProgress;
  const showAssignee = storeProperties.assignee && issue.assignee_type && issue.assignee_id;
  const showStartDate = storeProperties.startDate && issue.start_date;
  const showDueDate = storeProperties.dueDate && issue.due_date;
  const showLabels = storeProperties.labels && labels.length > 0;

  return (
    <IssueActionsContextMenu issue={issue}>
      <div
        ref={containerRef}
        style={containerStyle}
        {...containerProps}
        className={`group/row flex h-9 items-center gap-2 px-4 text-body transition-colors ${
          selected
            ? "bg-surface-selected text-surface-selected-foreground hover:not-data-[popup-open]:bg-surface-selected data-[popup-open]:bg-surface-selected"
            : "hover:not-data-[popup-open]:bg-surface-hover data-[popup-open]:bg-surface-hover"
        } ${isDragging ? "opacity-30" : ""}`}
      >
        <div
          className="relative flex shrink-0 items-center justify-center w-4 h-4"
          {...checkboxProps}
        >
          <PriorityIcon
            priority={issue.priority}
            className={selected ? "opacity-0" : "group-hover/row:opacity-0 group-focus-within/row:opacity-0"}
          />
          <Checkbox
            aria-label={t(($) => $.table.select_issue, { identifier: issue.identifier })}
            checked={selected}
            onCheckedChange={() => toggle(issue.id)}
            className="absolute inset-0 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 data-checked:opacity-100"
          />
        </div>
        <AppLink
          href={p.issueDetail(issue.id)}
          newTabTitle={issue.identifier}
          className={`flex flex-1 items-center gap-2 min-w-0 ${isDragging ? "pointer-events-none" : ""}`}
          {...prefetchHandlers}
        >
          <span className="w-16 shrink-0 text-label tabular-nums text-muted-foreground">
            <HighlightText text={issue.identifier} query={searchQuery} />
          </span>
          <IssueMicroProgress
            issueId={issue.id}
            variant="list"
            fallback={<IssueAgentActivityIndicator issueId={issue.id} />}
          />

          <span className="flex min-w-0 sm:min-w-[180px] flex-1 items-center gap-1.5 overflow-hidden">
            <span className="min-w-0 truncate font-normal"><HighlightText text={issue.title} query={searchQuery} /></span>
            {/* List sections are categories, so a custom status needs to name
                itself on the row. Silent for built-ins. (MUL-6243) */}
            <CustomStatusChip status={issue.status} className="shrink-0" />
            {showChildProgress && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5">
                <ProgressRing done={childProgress!.done} total={childProgress!.total} size={14} />
                <span className="text-micro text-muted-foreground tabular-nums font-medium">
                  {childProgress!.done}/{childProgress!.total}
                </span>
              </span>
            )}
          </span>
          {showLabels && (
            <span className="hidden lg:inline-flex shrink-0 items-center gap-1 max-w-[180px] overflow-hidden">
              {labels.slice(0, 3).map((label) => (
                <LabelChip key={label.id} label={label} />
              ))}
              {labels.length > 3 && (
                <span className="text-micro tabular-nums text-muted-foreground">
                  +{labels.length - 3}
                </span>
              )}
            </span>
          )}
          {cardCustomProperties.length > 0 && (
            <span className="hidden xl:inline-flex shrink-0 items-center gap-1 max-w-[160px] overflow-hidden">
              {cardCustomProperties.slice(0, 3).map((property) => (
                <span
                  key={property.id}
                  className="inline-flex max-w-[120px] items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-micro text-muted-foreground"
                >
                  <PropertyIcon property={property} className="size-3 text-micro" />
                  <CustomPropertyValueDisplay property={property} value={issue.properties?.[property.id]} />
                </span>
              ))}
            </span>
          )}
          {showProject && (
            <span className="hidden md:inline-flex shrink-0 items-center gap-1 text-label text-muted-foreground max-w-[120px]">
              <ProjectIcon project={project} size="sm" />
              <span className="truncate">{project!.title}</span>
            </span>
          )}
          {showStartDate && (
            <span className="hidden xl:inline-flex shrink-0 text-caption tabular-nums text-muted-foreground">
              <IssueCalendarDate value={issue.start_date!} />
            </span>
          )}
          <IssueReminderBadge issueId={issue.id} />
          {showDueDate && (
            <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
              <IssueCalendarDate value={issue.due_date!} />
            </span>
          )}
          {showAssignee && (
            issue.collaboration ? <SourceCollaborationAccount account={issue.collaboration.handler} /> :
            <ActorAvatar
              actorType={issue.assignee_type!}
              actorId={issue.assignee_id!}
              size="sm"
              enableHoverCard
            />
          )}
        </AppLink>
        {reorder && <ReorderControls id={issue.id} name={issue.identifier} {...reorder} />}
      </div>
    </IssueActionsContextMenu>
  );
}

export const ListRow = memo(function ListRow({
  issue,
  searchQuery,
  childProgress,
  project,
}: {
  issue: Issue;
  searchQuery?: string;
  childProgress?: ChildProgress;
  project?: Project;
}) {
  return (
    <ListRowContent
      searchQuery={searchQuery}
      issue={issue}
      childProgress={childProgress}
      project={project}
    />
  );
});

const animateLayoutChanges: AnimateLayoutChanges = (args) => {
  const { isSorting, wasDragging } = args;
  if (isSorting || wasDragging) return false;
  return defaultAnimateLayoutChanges(args);
};

const stopDrag = (e: React.SyntheticEvent) => {
  e.stopPropagation();
};

export const DraggableListRow = memo(function DraggableListRow({
  issue,
  searchQuery,
  childProgress,
  project,
  disableSorting,
  reorder,
}: {
  issue: Issue;
  searchQuery?: string;
  childProgress?: ChildProgress;
  project?: Project;
  disableSorting?: boolean;
  reorder?: ReorderOptions;
}) {
  const {
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: issue.id,
    data: { status: issue.status },
    animateLayoutChanges,
    disabled: disableSorting ? { droppable: true } : undefined,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <ListRowContent
      searchQuery={searchQuery}
      issue={issue}
      childProgress={childProgress}
      project={project}
      isDragging={isDragging}
      containerRef={setNodeRef}
      containerStyle={style}
      containerProps={listeners}
      reorder={reorder}
      checkboxProps={{ onClick: stopDrag, onMouseDown: stopDrag, onPointerDown: stopDrag }}
    />
  );
});
