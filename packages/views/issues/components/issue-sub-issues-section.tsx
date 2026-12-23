"use client";

import { Fragment, memo, useCallback, useEffect, useId, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronDown, Plus, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { errorCode } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import {
  issueBehavesAs,
  issueBehavesAsAny,
  issueStatusCategory,
} from "@multica/core/issues";
import { isPastDateOnly } from "@multica/core/issues/date";
import {
  useUpdateIssue,
  withObservedIssueFieldRevision,
} from "@multica/core/issues/mutations";
import {
  childIssueProgressOptions,
  childIssuesOptions,
} from "@multica/core/issues/queries";
import {
  SUB_ISSUE_ROW_PROPERTY_KEYS,
  useSubIssueDisplayStore,
  useSubIssuesCollapseStore,
  type SubIssueRowProperties,
  type SubIssueRowPropertyKey,
} from "@multica/core/issues/stores";
import { useIssueSelectionStore } from "@multica/core/issues/stores/selection-store";
import { accountPath, useWorkspacePaths } from "@multica/core/paths";
import { propertyListOptions } from "@multica/core/properties";
import type { Issue, IssueProperty, UpdateIssueRequest } from "@multica/core/types";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { Switch } from "@multica/ui/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { SourceCollaborationAccount } from "../../collaboration/source-bridge";
import { ActorAvatar } from "../../common/actor-avatar";
import { PropertyIcon } from "../../common/property-icon";
import { useT } from "../../i18n";
import { LabelChip } from "../../labels/label-chip";
import { AppLink } from "../../navigation";
import { IssueActionsContextMenu, IssueContextMenuProvider } from "../actions";
import { useCompletionHintGate } from "../actions/completion-hint-gate";
import { useStatusLabel } from "../utils/status-label";
import { BatchActionToolbar } from "./batch-action-toolbar";
import { IssueAgentActivityIndicator } from "./issue-agent-activity-indicator";
import { IssueCalendarDate } from "./issue-calendar-date";
import { AssigneePicker } from "./pickers/assignee-picker";
import { CustomPropertyValueDisplay } from "./pickers/custom-property-picker";
import { DueDatePicker } from "./pickers/due-date-picker";
import { StatusPicker } from "./pickers/status-picker";
import { PriorityIcon } from "./priority-icon";
import { ProgressRing } from "./progress-ring";
import { StatusIcon } from "./status-icon";
import { SubIssuesAgentWorkingChip } from "./sub-issues-agent-working-chip";

const EMPTY_ISSUES: Issue[] = [];
const EMPTY_PROPERTIES: IssueProperty[] = [];

// groupSubIssuesByStage orders a parent's children for display: staged groups
// ascending by stage, then the unstaged group (stage === null) last. Callers
// render a per-group stage header only when the set is actually staged.
export function groupSubIssuesByStage(
  children: Issue[],
): { stage: number | null; items: Issue[] }[] {
  const byStage = new Map<number, Issue[]>();
  const unstaged: Issue[] = [];
  for (const c of children) {
    if (c.stage != null) {
      const arr = byStage.get(c.stage);
      if (arr) arr.push(c);
      else byStage.set(c.stage, [c]);
    } else {
      unstaged.push(c);
    }
  }
  const groups: { stage: number | null; items: Issue[] }[] = [...byStage.keys()]
    .sort((a, b) => a - b)
    .map((s) => ({ stage: s, items: byStage.get(s) as Issue[] }));
  if (unstaged.length > 0) groups.push({ stage: null, items: unstaged });
  return groups;
}

// ---------------------------------------------------------------------------
// SubIssueRow — sub-issue list item with inline status & assignee editing
// ---------------------------------------------------------------------------

const SubIssueRow = memo(function SubIssueRow({
  child,
  childProgress,
  rowProps,
  customProperties,
}: {
  child: Issue;
  /** The sub-issue's OWN children progress (it can itself be a parent). */
  childProgress?: { done: number; total: number };
  /** User-level display preference: which built-in fields the row shows. */
  rowProps: SubIssueRowProperties;
  /** Workspace custom properties the user opted into showing on rows. */
  customProperties: IssueProperty[];
}) {
  const { t } = useT("issues");
  const paths = useWorkspacePaths();
  const updateIssue = useUpdateIssue();
  const wsId = useWorkspaceId();
  const { entryOf } = useIssueStatuses(wsId);
  const runCompletionHint = useCompletionHintGate(child.id);
  const selected = useIssueSelectionStore((s) => s.selectedIds.has(child.id));
  const toggleSelected = useIssueSelectionStore((s) => s.toggle);
  // Category, not key: a custom status in the done/cancelled categories is
  // finished work and has to strike through like any other. (MUL-6243)
  const isDone = issueBehavesAsAny(child, ["done", "cancelled"]);
  const statusName = useStatusLabel(wsId);
  const labels = rowProps.labels ? (child.labels ?? []) : [];
  const customPropsWithValue = customProperties.filter(
    (p) => child.properties?.[p.id] !== undefined,
  );
  const dueDateLabel = child.due_date ? (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1 text-caption tabular-nums",
        !isDone && isPastDateOnly(child.due_date)
          ? "text-destructive"
          : "text-muted-foreground",
      )}
    >
      <CalendarDays className="size-3" />
      <IssueCalendarDate value={child.due_date} />
    </span>
  ) : null;

  const handleUpdate = useCallback(
    (updates: Partial<UpdateIssueRequest>) => {
      updates = withObservedIssueFieldRevision(child, updates);
      const applyUpdate = () => {
        return new Promise<void>((resolve) => {
          updateIssue.mutate(
            {
              id: child.id,
              ...updates,
            },
            {
              onError: (err) =>
                toast.error(
                  errorCode(err) === "revision_conflict"
                    ? t(($) => $.revision.conflict)
                    : err instanceof Error && err.message
                      ? err.message
                      : t(($) => $.detail.update_failed),
                ),
              onSettled: () => resolve(),
            },
          );
        });
      };
      if (updates.status && Object.keys(updates).length === 1) {
        runCompletionHint({
          issue: child,
          targetStatus: updates.status,
          targetCategory: entryOf(updates.status)?.category,
          updates,
          continueMutation: applyUpdate,
        });
        return;
      }
      applyUpdate();
    },
    [child, entryOf, runCompletionHint, updateIssue, t],
  );

  // AppLink wraps only the title/identifier area. Pickers and checkbox are
  // siblings, so their clicks never navigate — no stopPropagation acrobatics
  // and no risk of the native checkbox / picker triggers being blocked.
  // Right-click anywhere on the row opens the shared issue actions menu
  // (priority, labels, dates, delete, …) — the same menu as list rows.
  return (
    <IssueActionsContextMenu issue={child}>
      <div
        className={cn(
          "flex items-center gap-2.5 px-3 py-2 hover:bg-surface-hover transition-colors group/row",
          selected &&
            "bg-surface-selected text-surface-selected-foreground hover:bg-surface-selected",
        )}
      >
        {/* Priority ⇄ checkbox slot, mirroring the main list rows: the
            priority icon yields to the selection checkbox on hover/focus.
            Opacity (not display) swap keeps the checkbox keyboard-tabbable. */}
        <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
          {rowProps.priority && (
            <PriorityIcon
              priority={child.priority}
              className={cn(
                "transition-opacity",
                selected
                  ? "opacity-0"
                  : "group-hover/row:opacity-0 group-focus-within/row:opacity-0 [@media(hover:none)]:opacity-0",
              )}
            />
          )}
          <input
            type="checkbox"
            checked={selected}
            onChange={() => toggleSelected(child.id)}
            aria-label={t(($) => $.detail.select_sub_issue_aria, {
              identifier: child.identifier,
            })}
            className={cn(
              "absolute inset-0 cursor-pointer accent-primary transition-opacity",
              selected
                ? "opacity-100"
                : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
            )}
          />
        </div>
        {child.collaboration ? (
          <span
            role="img"
            aria-label={statusName(child.status)}
            className="inline-flex shrink-0"
          >
            <StatusIcon
              status={child.status}
              category={issueStatusCategory(child) ?? undefined}
              className="h-[15px] w-[15px] shrink-0"
            />
          </span>
        ) : (
          <StatusPicker
            status={child.status}
            onUpdate={handleUpdate}
            align="start"
            trigger={
              <StatusIcon
                status={child.status}
                className="h-[15px] w-[15px] shrink-0"
              />
            }
          />
        )}
        <AppLink
          href={
            child.collaboration
              ? accountPath({ view: "participating", issueId: child.id })
              : paths.issueDetail(child.id)
          }
          aria-label={
            child.collaboration
              ? `${child.identifier} ${child.title}`
              : undefined
          }
          className="flex min-w-0 flex-1 items-center gap-2.5"
        >
          <span className="text-micro text-muted-foreground tabular-nums font-medium shrink-0">
            {child.identifier}
          </span>
          {!child.collaboration && (
            <IssueAgentActivityIndicator issueId={child.id} />
          )}
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className={cn(
                "text-body truncate",
                isDone
                  ? "text-muted-foreground"
                  : "group-hover/row:text-foreground",
              )}
            >
              {child.title}
            </span>
            {labels.length > 0 && (
              <span className="hidden max-w-[200px] shrink-0 items-center gap-1 overflow-hidden md:inline-flex">
                {labels.slice(0, 2).map((label) => (
                  <LabelChip key={label.id} label={label} />
                ))}
                {labels.length > 2 && (
                  <span className="text-micro text-muted-foreground">
                    +{labels.length - 2}
                  </span>
                )}
              </span>
            )}
            {customPropsWithValue.length > 0 && (
              <span className="hidden max-w-[260px] shrink-0 items-center gap-1 overflow-hidden md:inline-flex">
                {customPropsWithValue.slice(0, 3).map((property) => (
                  <span
                    key={property.id}
                    className="inline-flex max-w-[120px] items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-micro text-muted-foreground"
                  >
                    <PropertyIcon
                      property={property}
                      className="size-3 text-micro"
                    />
                    <CustomPropertyValueDisplay
                      property={property}
                      value={child.properties?.[property.id]}
                    />
                  </span>
                ))}
              </span>
            )}
            {rowProps.childProgress &&
              childProgress &&
              childProgress.total > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5">
                  <ProgressRing
                    done={childProgress.done}
                    total={childProgress.total}
                    size={11}
                  />
                  <span className="text-micro text-muted-foreground tabular-nums font-medium">
                    {childProgress.done}/{childProgress.total}
                  </span>
                </span>
              )}
          </span>
        </AppLink>
        {rowProps.dueDate &&
          child.due_date &&
          (child.collaboration ? (
            dueDateLabel
          ) : (
            <DueDatePicker
              dueDate={child.due_date}
              onUpdate={handleUpdate}
              align="end"
              trigger={dueDateLabel}
            />
          ))}
        {rowProps.assignee &&
          (child.collaboration ? (
            <SourceCollaborationAccount account={child.collaboration.handler} />
          ) : (
            <AssigneePicker
              assigneeType={child.assignee_type}
              assigneeId={child.assignee_id}
              onUpdate={handleUpdate}
              align="end"
              trigger={
                child.assignee_type && child.assignee_id ? (
                  <ActorAvatar
                    actorType={child.assignee_type}
                    actorId={child.assignee_id}
                    size="sm"
                    className="shrink-0"
                  />
                ) : (
                  <span
                    aria-hidden
                    className="h-5 w-5 rounded-full border border-dashed border-muted-foreground/30 shrink-0"
                  />
                )
              }
            />
          ))}
      </div>
    </IssueActionsContextMenu>
  );
});

// ---------------------------------------------------------------------------
// SubIssueDisplayPopover — per-user "which properties do rows show" control
// ---------------------------------------------------------------------------

// Reuses the main Display panel's `card_*` labels — the property names are
// identical, so the sub-issues control needs no locale keys of its own.
const SUB_ISSUE_ROW_PROPERTY_LABEL_KEY: Record<
  SubIssueRowPropertyKey,
  | "card_priority"
  | "card_labels"
  | "card_child_progress"
  | "card_due_date"
  | "card_assignee"
> = {
  priority: "card_priority",
  labels: "card_labels",
  childProgress: "card_child_progress",
  dueDate: "card_due_date",
  assignee: "card_assignee",
};

function SubIssueDisplayPopover({
  workspaceProperties,
}: {
  workspaceProperties: IssueProperty[];
}) {
  const { t } = useT("issues");
  const rowProperties = useSubIssueDisplayStore((s) => s.rowProperties);
  const rowPropertyIds = useSubIssueDisplayStore((s) => s.rowPropertyIds);
  const toggleRowProperty = useSubIssueDisplayStore((s) => s.toggleRowProperty);
  const toggleRowPropertyId = useSubIssueDisplayStore(
    (s) => s.toggleRowPropertyId,
  );

  return (
    <Popover>
      <Tooltip>
        <PopoverTrigger
          render={
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground transition-colors"
                  aria-label={t(($) => $.display.tooltip)}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
              }
            />
          }
        />
        <TooltipContent side="bottom">
          {t(($) => $.display.tooltip)}
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-56 p-0">
        <div className="px-3 py-2.5">
          <div className="space-y-2">
            {SUB_ISSUE_ROW_PROPERTY_KEYS.map((key) => (
              <label
                key={key}
                className="flex cursor-pointer items-center justify-between"
              >
                <span className="text-body">
                  {t(($) => $.display[SUB_ISSUE_ROW_PROPERTY_LABEL_KEY[key]])}
                </span>
                <Switch
                  size="sm"
                  checked={rowProperties[key]}
                  onCheckedChange={() => toggleRowProperty(key)}
                />
              </label>
            ))}
            {workspaceProperties.map((property) => (
              <label
                key={property.id}
                className="flex cursor-pointer items-center justify-between gap-3"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate text-body">
                  <PropertyIcon
                    property={property}
                    className="size-3.5 text-caption"
                  />
                  <span className="truncate">{property.name}</span>
                </span>
                <Switch
                  size="sm"
                  checked={rowPropertyIds.includes(property.id)}
                  onCheckedChange={() => toggleRowPropertyId(property.id)}
                />
              </label>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// IssueSubIssuesSection
// ---------------------------------------------------------------------------

export interface IssueSubIssuesSectionProps {
  wsId: string;
  issueId: string;
  resolvedIssueId: string;
  executionAllowed: boolean;
  onOpenCreateSubIssue: () => void;
  onOpenTopology?: () => void;
}

/**
 * Isolated sub-issues boundary owning `childIssues`, `subIssueProgress`,
 * `useSubIssueDisplayStore`, `useSubIssuesCollapseStore`, and
 * `useIssueSelectionStore`. Toggling checkboxes, collapse state, or display
 * columns never re-renders `OrdinaryIssueDetail`, its description editor,
 * timeline, or properties sidebar.
 */
export const IssueSubIssuesSection = memo(function IssueSubIssuesSection({
  wsId,
  issueId,
  resolvedIssueId,
  executionAllowed,
  onOpenCreateSubIssue,
  onOpenTopology,
}: IssueSubIssuesSectionProps) {
  const { t } = useT("issues");
  const disclosureId = useId();

  // Selection store is global (workspace-scoped); clear it whenever this
  // issue detail is mounted or switched, so leftover selections from the
  // main list view (or another sub-issue list) don't leak into this one.
  const clearSelection = useIssueSelectionStore((s) => s.clear);
  const selectedIds = useIssueSelectionStore((s) => s.selectedIds);
  const selectIds = useIssueSelectionStore((s) => s.select);
  const deselectIds = useIssueSelectionStore((s) => s.deselect);
  useEffect(() => {
    clearSelection();
    return clearSelection;
  }, [issueId, clearSelection]);

  const { data: childIssues = EMPTY_ISSUES } = useQuery({
    ...childIssuesOptions(wsId, issueId),
    enabled: executionAllowed,
  });

  // Workspace-wide parent→(done/total) map; lets each sub-issue row show its
  // OWN nested progress ring without opening it. Same query the list
  // surfaces use, so it's usually already cached.
  const { data: subIssueProgress } = useQuery({
    ...childIssueProgressOptions(wsId),
    enabled: executionAllowed && childIssues.length > 0,
  });

  // Sub-issue rows only surface live definitions: the display picker offers
  // non-archived properties, and chips render only ids that resolve here.
  const { data: workspaceProperties = EMPTY_PROPERTIES } = useQuery({
    ...propertyListOptions(wsId, true),
    enabled: executionAllowed && childIssues.length > 0,
  });
  const activeWorkspaceProperties = useMemo(
    () => workspaceProperties.filter((p) => p.archived !== true),
    [workspaceProperties],
  );

  // User-level display preference for sub-issue rows (built-in field toggles
  // + opted-in workspace custom properties). `subIssueCustomProps` resolves
  // the persisted ids against this workspace's live, non-archived property
  // definitions — ids from other workspaces or archived properties drop out.
  const subIssueRowProps = useSubIssueDisplayStore((s) => s.rowProperties);
  const subIssueRowPropertyIds = useSubIssueDisplayStore(
    (s) => s.rowPropertyIds,
  );
  const subIssueCustomProps = useMemo(
    () =>
      subIssueRowPropertyIds
        .map((pid) => activeWorkspaceProperties.find((p) => p.id === pid))
        .filter((p): p is IssueProperty => !!p),
    [subIssueRowPropertyIds, activeWorkspaceProperties],
  );

  // Store-backed (not useState) so the collapsed state survives leaving the
  // issue and navigating back within the session.
  const subIssuesCollapsed = useSubIssuesCollapseStore((s) =>
    s.collapsedIssueIds.has(issueId),
  );
  const setSubIssuesCollapsedFor = useSubIssuesCollapseStore(
    (s) => s.setCollapsed,
  );
  const setSubIssuesCollapsed = useCallback(
    (update: boolean | ((prev: boolean) => boolean)) => {
      const prev = useSubIssuesCollapseStore
        .getState()
        .collapsedIssueIds.has(issueId);
      setSubIssuesCollapsedFor(
        issueId,
        typeof update === "function" ? update(prev) : update,
      );
    },
    [issueId, setSubIssuesCollapsedFor],
  );

  const childIssueIds = useMemo(
    () => childIssues.map((c) => c.id),
    [childIssues],
  );
  const childSelectedCount = childIssueIds.filter((cid) =>
    selectedIds.has(cid),
  ).length;
  const allChildrenSelected =
    childIssueIds.length > 0 && childSelectedCount === childIssueIds.length;
  const someChildrenSelected = childSelectedCount > 0;
  const handleToggleSelectAllChildren = useCallback(() => {
    if (allChildrenSelected) deselectIds(childIssueIds);
    else selectIds(childIssueIds);
  }, [allChildrenSelected, childIssueIds, deselectIds, selectIds]);

  if (!executionAllowed) return null;

  if (childIssues.length === 0) {
    return (
      <div className="mt-6">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 text-caption text-muted-foreground hover:text-foreground transition-colors"
          onClick={onOpenCreateSubIssue}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{t(($) => $.detail.add_sub_issues)}</span>
        </button>
      </div>
    );
  }

  const doneCount = childIssues.filter((c) => issueBehavesAs(c, "done")).length;

  return (
    // Provider hosts the shared right-click actions menu the rows
    // delegate to (one singleton menu, not one per row).
    <IssueContextMenuProvider>
      <div className="mt-10 group/sub-issues">
        {/* Header */}
        <div className="flex items-center gap-2 mb-2">
          <button
            type="button"
            onClick={() => setSubIssuesCollapsed((v) => !v)}
            aria-expanded={!subIssuesCollapsed}
            aria-controls={`${disclosureId}-sub-issues`}
            className="flex items-center gap-1.5 text-body font-medium text-foreground hover:text-foreground/80 transition-colors"
          >
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 text-muted-foreground transition-transform",
                subIssuesCollapsed && "-rotate-90",
              )}
            />
            <span>{t(($) => $.detail.sub_issues_label)}</span>
          </button>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-muted/60 px-2 py-0.5">
            <ProgressRing done={doneCount} total={childIssues.length} size={11} />
            <span className="text-micro text-muted-foreground tabular-nums font-medium">
              {doneCount}/{childIssues.length}
            </span>
          </div>
          {/* resolvedIssueId, not the route param — the endpoint takes a
              UUID and the route may carry a human-readable id. */}
          <SubIssuesAgentWorkingChip
            parentIssueId={resolvedIssueId}
            onOpenTopology={onOpenTopology}
          />
          <input
            type="checkbox"
            checked={allChildrenSelected}
            ref={(el) => {
              if (el) {
                el.indeterminate =
                  someChildrenSelected && !allChildrenSelected;
              }
            }}
            onChange={handleToggleSelectAllChildren}
            aria-label={t(($) => $.detail.select_all_sub_issues_aria)}
            className={cn(
              "ml-1 cursor-pointer accent-primary transition-opacity",
              someChildrenSelected
                ? "opacity-100"
                : "opacity-0 group-hover/sub-issues:opacity-100 group-focus-within/sub-issues:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
            )}
          />
          <div className="ml-auto flex items-center gap-0.5">
            <SubIssueDisplayPopover
              workspaceProperties={activeWorkspaceProperties}
            />
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground transition-colors"
                    onClick={onOpenCreateSubIssue}
                    aria-label={t(($) => $.detail.add_sub_issue_aria)}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                }
              />
              <TooltipContent side="bottom">
                {t(($) => $.detail.add_sub_issue_tooltip)}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Inline batch toolbar — appears next to the rows when
            selections exist, instead of as a far-away fixed bar. */}
        <BatchActionToolbar issues={childIssues} placement="inline" />

        {/* List */}
        {!subIssuesCollapsed &&
          (() => {
            const groups = groupSubIssuesByStage(childIssues);
            const staged = childIssues.some((c) => c.stage != null);
            return (
              <div
                id={`${disclosureId}-sub-issues`}
                className="overflow-hidden rounded-lg border bg-card/30 divide-y divide-border/60"
              >
                {groups.map(({ stage: groupStage, items }) => (
                  <Fragment key={groupStage ?? "unstaged"}>
                    {staged && (
                      <div className="bg-muted/40 px-3 py-1 text-micro font-medium uppercase tracking-wider text-muted-foreground">
                        {groupStage == null
                          ? t(($) => $.stage.none)
                          : t(($) => $.stage.value, { n: groupStage })}
                      </div>
                    )}
                    {items.map((child) => (
                      <SubIssueRow
                        key={child.id}
                        child={child}
                        childProgress={subIssueProgress?.get(child.id)}
                        rowProps={subIssueRowProps}
                        customProperties={subIssueCustomProps}
                      />
                    ))}
                  </Fragment>
                ))}
              </div>
            );
          })()}
        {subIssuesCollapsed && (
          <div id={`${disclosureId}-sub-issues`} hidden />
        )}
      </div>
    </IssueContextMenuProvider>
  );
});
