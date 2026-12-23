"use client";

import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarClock,
  CalendarDays,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Milestone,
  Plus,
  SlidersHorizontal,
  Tag,
  Unlink,
} from "lucide-react";
import { useGitHubSettings } from "@multica/core/github";
import { issueStatusCategory } from "@multica/core/issues";
import { issueLabelsOptions } from "@multica/core/labels";
import { useWorkspacePaths } from "@multica/core/paths";
import { propertyListOptions } from "@multica/core/properties";
import { useActorName } from "@multica/core/workspace/hooks";
import type { Issue } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import { ActorAvatar } from "../../common/actor-avatar";
import { PropRow } from "../../common/prop-row";
import { PropertyIcon } from "../../common/property-icon";
import { useT } from "../../i18n";
import { IterationAssignment } from "../../iterations/iteration-assignment";
import { IterationParticipation } from "../../iterations/iteration-participation";
import { AppLink } from "../../navigation";
import { PluginPanelSection } from "../../plugins";
import { ProjectPicker } from "../../projects/components/project-picker";
import type { UseIssueActionsResult } from "../actions/use-issue-actions";
import { ExecutionLogSection } from "./execution-log-section";
import { IssueCalendarDate } from "./issue-calendar-date";
import { AssigneePicker } from "./pickers/assignee-picker";
import { CustomPropertyValueEditor } from "./pickers/custom-property-picker";
import { DueDatePicker } from "./pickers/due-date-picker";
import { LabelPicker } from "./pickers/label-picker";
import { PriorityPicker } from "./pickers/priority-picker";
import { StagePicker, maxSiblingStage } from "./pickers/stage-picker";
import { StartDatePicker } from "./pickers/start-date-picker";
import { StatusPicker } from "./pickers/status-picker";
import { PriorityIcon } from "./priority-icon";
import { PullRequestList } from "./pull-request-list";
import { QuickActionsSection } from "./quick-actions-section";
import { StatusIcon } from "./status-icon";

// ---------------------------------------------------------------------------
// Sidebar progressive disclosure
// ---------------------------------------------------------------------------
//
// Properties shown in the sidebar split into two groups:
//   - core: always rendered (status / assignee / project)
//   - optional: rendered only when the issue has a value for that field OR
//     the user explicitly added it via "+ Add property" in this session
//     (priority / due_date / labels)
//
// Parent is not in either group — it has its own standalone section below
// the Properties block, rendered only when the issue actually has a parent.
//
// `OPTIONAL_PROP_KEYS` is the open set — adding a new optional field
// means appending here, wiring its row in the JSX switch below, and
// adding a locale key. The picker, visibility rules, and add-property
// menu all flow from this one list.
// `stage` is only meaningful for a sub-issue (relative to its siblings), so
// its row and add-property entry are gated on `issue.parent_issue_id` at the
// render site below — it stays in this list so seeding/visibility flow through
// the same machinery as the other optional props.
const OPTIONAL_PROP_KEYS = [
  "priority",
  "stage",
  "start_date",
  "due_date",
  "labels",
] as const;
type OptionalPropKey = (typeof OPTIONAL_PROP_KEYS)[number];

function isOptionalPropSet(
  issue: Issue,
  key: OptionalPropKey,
  attachedLabelsCount: number,
): boolean {
  switch (key) {
    case "priority":
      return issue.priority !== "none";
    case "stage":
      return issue.stage !== null && issue.stage !== undefined;
    case "start_date":
      return !!issue.start_date;
    case "due_date":
      return !!issue.due_date;
    case "labels":
      return attachedLabelsCount > 0;
  }
}

export interface IssuePropertiesSidebarProps {
  wsId: string;
  issue: Issue;
  issueId: string;
  executionAllowed: boolean;
  parentIssue: Issue | null;
  parentChildIssues: Issue[];
  iterationHistoryOpen?: boolean;
  onIterationHistoryOpenChange?: (open: boolean) => void;
  onUpdateField: UseIssueActionsResult["updateField"];
  onRemoveParent: () => void;
  widthAction: "widen" | "restore" | "reset" | null;
  onToggleWidth: () => void;
}

/**
 * Isolated properties sidebar boundary owning attached-label queries, custom
 * property catalog queries, GitHub PR sidebar settings, and every sidebar
 * disclosure / progressive-disclosure state.
 */
export const IssuePropertiesSidebar = memo(function IssuePropertiesSidebar({
  wsId,
  issue,
  issueId,
  executionAllowed,
  parentIssue,
  parentChildIssues,
  iterationHistoryOpen,
  onIterationHistoryOpenChange,
  onUpdateField,
  onRemoveParent,
  widthAction,
  onToggleWidth,
}: IssuePropertiesSidebarProps) {
  const { t } = useT("issues");
  const { t: triageT } = useT("triage");
  const paths = useWorkspacePaths();
  const { getActorName } = useActorName();
  const disclosureId = useId();
  const githubSettings = useGitHubSettings();

  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [parentIssueOpen, setParentIssueOpen] = useState(true);
  const [pullRequestsOpen, setPullRequestsOpen] = useState(true);
  const [metadataOpen, setMetadataOpen] = useState(false);

  // Per-issue, per-session set of optional properties currently visible in
  // the sidebar Properties section. Seeded on issue switch with whichever
  // fields are already set; "+ Add property" adds an entry, clearing a
  // value does *not* remove one (avoids row-flicker on edit → clear).
  // Resets when the user navigates to a different issue.
  const [visibleOptionalProps, setVisibleOptionalProps] = useState<
    Set<OptionalPropKey>
  >(() => new Set());
  // Same progressive-disclosure machinery for custom properties, keyed by
  // property definition id instead of a static key union.
  const [visibleCustomProps, setVisibleCustomProps] = useState<Set<string>>(
    () => new Set(),
  );
  const [autoOpenCustomProp, setAutoOpenCustomProp] = useState<string | null>(
    null,
  );
  // Optional property to auto-open as soon as it's mounted (the user just
  // picked it from "+ Add property" and we want them dropped straight into
  // edit state). Consumed by the row that matches this key, cleared after.
  const [autoOpenProp, setAutoOpenProp] = useState<OptionalPropKey | null>(
    null,
  );
  // Controlled state for the "+ Add property" popover. Base UI's Popover
  // doesn't auto-dismiss on item click (it's not a Menu primitive), so the
  // popover would stay open behind the newly auto-opened picker — two
  // popovers stacked. We close it explicitly in `addOptionalProp`.
  const [addPropPopoverOpen, setAddPropPopoverOpen] = useState(false);

  // Labels live in their own query (not on the issue body) — fetch the count
  // here so seeding can decide whether the "Labels" optional row should be
  // shown for an issue that already has labels attached.
  const { data: attachedLabels = [] } = useQuery(
    issueLabelsOptions(wsId, issueId),
  );
  const attachedLabelsCount = attachedLabels.length;

  // Custom property catalog. Includes archived definitions: an issue can
  // still carry a value written before the archive, and that row must stay
  // renderable (read-only) until someone clears it.
  const { data: workspaceProperties = [] } = useQuery(
    propertyListOptions(wsId, true),
  );

  // Seed the visible-optional-props set:
  //   - on issue switch, reset to whichever fields are currently set
  //   - on the SAME issue, additively pick up fields the user just set
  //     (so the row stays visible after they edit + clear in one session)
  // Removal happens only on issue switch — never on clear.
  const seededIssueIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (seededIssueIdRef.current !== issue.id) {
      seededIssueIdRef.current = issue.id;
      setAutoOpenProp(null);
      setAutoOpenCustomProp(null);
      const seed = new Set<OptionalPropKey>();
      for (const k of OPTIONAL_PROP_KEYS) {
        if (isOptionalPropSet(issue, k, attachedLabelsCount)) seed.add(k);
      }
      setVisibleOptionalProps(seed);
      setVisibleCustomProps(new Set(Object.keys(issue.properties ?? {})));
      return;
    }
    setVisibleOptionalProps((prev) => {
      let next = prev;
      for (const k of OPTIONAL_PROP_KEYS) {
        if (isOptionalPropSet(issue, k, attachedLabelsCount) && !next.has(k)) {
          if (next === prev) next = new Set(prev);
          next.add(k);
        }
      }
      return next;
    });
    setVisibleCustomProps((prev) => {
      let next = prev;
      for (const propertyId of Object.keys(issue.properties ?? {})) {
        if (!next.has(propertyId)) {
          if (next === prev) next = new Set(prev);
          next.add(propertyId);
        }
      }
      return next;
    });
  }, [issue, attachedLabelsCount]);

  const addOptionalProp = useCallback((key: OptionalPropKey) => {
    setVisibleOptionalProps((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setAutoOpenProp(key);
    // Dismiss the "+ Add property" popover so it doesn't sit stacked
    // behind the picker we're about to auto-open.
    setAddPropPopoverOpen(false);
  }, []);

  const addCustomProp = useCallback((propertyId: string) => {
    setVisibleCustomProps((prev) => {
      if (prev.has(propertyId)) return prev;
      const next = new Set(prev);
      next.add(propertyId);
      return next;
    });
    setAutoOpenCustomProp(propertyId);
    setAddPropPopoverOpen(false);
  }, []);

  // Clear the auto-open flag after the next render so pickers (which read
  // `defaultOpen` once via a useState initializer) keep the open state they
  // captured on mount, but later interactions don't re-trigger it.
  useEffect(() => {
    if (autoOpenProp === null) return;
    setAutoOpenProp(null);
  }, [autoOpenProp]);

  useEffect(() => {
    if (autoOpenCustomProp === null) return;
    setAutoOpenCustomProp(null);
  }, [autoOpenCustomProp]);

  const widthLabel =
    widthAction === "widen"
      ? t(($) => $.detail.sidebar_widen)
      : widthAction === "restore"
        ? t(($) => $.detail.sidebar_restore)
        : t(($) => $.detail.sidebar_reset);

  return (
    <div className="space-y-5">
      {/* Properties */}
      <div>
        <div className="@container mb-2 flex items-center gap-2">
          <button
            type="button"
            className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-label font-medium transition-colors hover:bg-surface-hover ${propertiesOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
            onClick={() => setPropertiesOpen(!propertiesOpen)}
            aria-expanded={propertiesOpen}
            aria-controls={`${disclosureId}-properties`}
          >
            {t(($) => $.detail.section_properties)}
            <ChevronRight
              className={`!size-3 shrink-0 stroke-[2.5] text-muted-foreground transition-transform ${propertiesOpen ? "rotate-90" : ""}`}
            />
          </button>
          {widthAction !== null && (
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 gap-1 px-2 text-caption"
              aria-label={widthLabel}
              title={widthLabel}
              onClick={onToggleWidth}
            >
              {widthAction === "widen" ? <ChevronsLeft /> : <ChevronsRight />}
              <span className="hidden @min-[340px]:inline">{widthLabel}</span>
            </Button>
          )}
        </div>
        {propertiesOpen && (
          <div
            id={`${disclosureId}-properties`}
            className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 pl-2 [&>div>span:first-child]:text-label"
          >
            {/* Core props — always rendered. */}
            <PropRow label={t(($) => $.detail.prop_status)}>
              {executionAllowed ? (
                <StatusPicker
                  status={issue.status}
                  onUpdate={onUpdateField}
                  align="start"
                />
              ) : (
                <span className="text-caption text-muted-foreground">
                  {issue.admission_status === "rejected"
                    ? triageT(($) => $.rejected)
                    : issue.admission_status === "duplicate"
                      ? triageT(($) => $.duplicate)
                      : triageT(($) => $.pending)}
                </span>
              )}
            </PropRow>
            <PropRow label={t(($) => $.detail.prop_assignee)}>
              {executionAllowed ? (
                <AssigneePicker
                  assigneeType={issue.assignee_type}
                  assigneeId={issue.assignee_id}
                  onUpdate={onUpdateField}
                  align="start"
                />
              ) : (
                <span className="text-caption text-muted-foreground">
                  {triageT(($) => $.unassigned)}
                </span>
              )}
            </PropRow>
            <PropRow label={t(($) => $.detail.prop_project)}>
              <ProjectPicker
                projectId={issue.project_id}
                disabled={!executionAllowed}
                onUpdate={onUpdateField}
              />
            </PropRow>

            {executionAllowed && (
              <div className="col-span-2 grid min-w-0 grid-cols-subgrid gap-y-0.5 [&>div>span:first-child]:text-label">
                <IterationAssignment
                  wsId={wsId}
                  issueId={issue.id}
                  currentIterationId={issue.current_iteration_id}
                  rolloverCount={issue.iteration_rollover_count}
                />
                <IterationParticipation
                  key={`${wsId}:${issue.id}`}
                  wsId={wsId}
                  issueId={issue.id}
                  open={iterationHistoryOpen}
                  onOpenChange={onIterationHistoryOpenChange}
                />
              </div>
            )}

            {/* Optional props — rendered only when set on the issue OR added
                via "+ Add property" in this session. Row order follows the
                order of `OPTIONAL_PROP_KEYS`. */}
            {visibleOptionalProps.has("priority") && (
              <PropRow label={t(($) => $.detail.prop_priority)}>
                <PriorityPicker
                  priority={issue.priority}
                  onUpdate={onUpdateField}
                  align="start"
                  defaultOpen={autoOpenProp === "priority"}
                />
              </PropRow>
            )}
            {issue.parent_issue_id != null &&
              visibleOptionalProps.has("stage") && (
                <PropRow label={t(($) => $.detail.prop_stage)}>
                  <StagePicker
                    stage={issue.stage}
                    onUpdate={onUpdateField}
                    maxStage={maxSiblingStage(parentChildIssues)}
                    align="start"
                    defaultOpen={autoOpenProp === "stage"}
                  />
                </PropRow>
              )}
            {visibleOptionalProps.has("start_date") && (
              <PropRow label={t(($) => $.detail.prop_start_date)}>
                <StartDatePicker
                  startDate={issue.start_date}
                  onUpdate={onUpdateField}
                  defaultOpen={autoOpenProp === "start_date"}
                />
              </PropRow>
            )}
            {visibleOptionalProps.has("due_date") && (
              <PropRow label={t(($) => $.detail.prop_due_date)}>
                <DueDatePicker
                  dueDate={issue.due_date}
                  onUpdate={onUpdateField}
                  defaultOpen={autoOpenProp === "due_date"}
                />
              </PropRow>
            )}
            {visibleOptionalProps.has("labels") && (
              <PropRow label={t(($) => $.detail.prop_labels)}>
                <LabelPicker
                  issueId={issue.id}
                  align="start"
                  defaultOpen={autoOpenProp === "labels"}
                />
              </PropRow>
            )}

            {/* Custom properties — same progressive disclosure as the
                built-in optional props: a row renders when the issue has a
                value OR the user added the property this session. Archived
                definitions render read-only until their value is cleared. */}
            {workspaceProperties
              .filter(
                (p) =>
                  issue.properties?.[p.id] !== undefined ||
                  (!p.archived && visibleCustomProps.has(p.id)),
              )
              .map((p) => (
                <PropRow
                  key={p.id}
                  label={
                    <>
                      <PropertyIcon
                        property={p}
                        className="size-3.5 text-caption"
                      />
                      <span className="truncate">{p.name}</span>
                    </>
                  }
                >
                  <CustomPropertyValueEditor
                    issue={issue}
                    property={p}
                    defaultOpen={autoOpenCustomProp === p.id}
                  />
                </PropRow>
              ))}

            {/* "+ Add property" — opens a Popover listing optional fields
                not yet displayed. Hidden once every optional field is on
                screen. Sits inside the same grid as a full-row, with its
                own padding so the visual rhythm follows the rows above. */}
            {(OPTIONAL_PROP_KEYS.some(
              (k) =>
                !visibleOptionalProps.has(k) &&
                (k !== "stage" || issue.parent_issue_id != null),
            ) ||
              workspaceProperties.some(
                (p) =>
                  !p.archived &&
                  !visibleCustomProps.has(p.id) &&
                  issue.properties?.[p.id] === undefined,
              )) && (
              <div className="col-span-2 mt-1">
                <Popover
                  open={addPropPopoverOpen}
                  onOpenChange={setAddPropPopoverOpen}
                >
                  <PopoverTrigger className="flex items-center gap-1.5 rounded-md px-2 py-1 -mx-2 text-label text-muted-foreground hover:bg-surface-hover hover:text-foreground transition-colors">
                    <Plus className="h-3 w-3 shrink-0" />
                    <span>{t(($) => $.detail.add_property_action)}</span>
                  </PopoverTrigger>
                  {/* Item visuals mirror the inspector rows' typography
                      (text-label, muted icons) and each option leads with the
                      icon the resulting picker uses, so the dropdown reads
                      as a preview of what will show up below. */}
                  <PopoverContent align="start" className="w-44 p-1">
                    {OPTIONAL_PROP_KEYS.filter(
                      (k) =>
                        !visibleOptionalProps.has(k) &&
                        (k !== "stage" || issue.parent_issue_id != null),
                    ).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => addOptionalProp(k)}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-label text-foreground transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
                      >
                        {k === "priority" && (
                          <PriorityIcon
                            priority="medium"
                            inheritColor
                            className="text-muted-foreground"
                          />
                        )}
                        {k === "stage" && (
                          <Milestone className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        {k === "start_date" && (
                          <CalendarClock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        {k === "due_date" && (
                          <CalendarDays className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        {k === "labels" && (
                          <Tag className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate">
                          {k === "priority" && t(($) => $.detail.prop_priority)}
                          {k === "stage" && t(($) => $.detail.prop_stage)}
                          {k === "start_date" &&
                            t(($) => $.detail.prop_start_date)}
                          {k === "due_date" && t(($) => $.detail.prop_due_date)}
                          {k === "labels" && t(($) => $.detail.prop_labels)}
                        </span>
                      </button>
                    ))}
                    {(() => {
                      const addable = workspaceProperties.filter(
                        (p) =>
                          !p.archived &&
                          !visibleCustomProps.has(p.id) &&
                          issue.properties?.[p.id] === undefined,
                      );
                      if (addable.length === 0) return null;
                      return (
                        <>
                          <div className="my-1 h-px bg-border" />
                          {addable.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => addCustomProp(p.id)}
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-label text-foreground transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
                            >
                              {p.icon ? (
                                <PropertyIcon
                                  property={p}
                                  className="size-3.5 text-caption"
                                />
                              ) : (
                                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <span className="truncate">{p.name}</span>
                            </button>
                          ))}
                        </>
                      );
                    })()}
                  </PopoverContent>
                </Popover>
              </div>
            )}
          </div>
        )}
        {!propertiesOpen && <div id={`${disclosureId}-properties`} hidden />}
      </div>

      {/* Quick actions — the sidebar's only "do something" block, so it sits
          directly under Properties and above every read-only section. Renders
          nothing when the workspace has no active action visible to this
          member. It is NOT filtered by invoke permission: a member can see and
          click an action they cannot run, and the refusal is explained at run
          time rather than by a silently shorter list. */}
      {executionAllowed && <QuickActionsSection issueId={issue.id} />}
      {executionAllowed && <PluginPanelSection issueId={issue.id} />}

      {/* Parent issue — standalone section, only when the issue has a
          parent. Setting a parent is reachable via the issue actions menu;
          this card surfaces an existing parent without occupying sidebar
          space for issues that don't have one. */}
      {parentIssue && (
        <div>
          <button
            type="button"
            className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-label font-medium transition-colors mb-2 hover:bg-surface-hover ${parentIssueOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
            onClick={() => setParentIssueOpen(!parentIssueOpen)}
            aria-expanded={parentIssueOpen}
            aria-controls={`${disclosureId}-parent`}
          >
            {t(($) => $.detail.section_parent_issue)}
            <ChevronRight
              className={`!size-3 shrink-0 stroke-[2.5] text-muted-foreground transition-transform ${parentIssueOpen ? "rotate-90" : ""}`}
            />
          </button>
          {parentIssueOpen && (
            <div id={`${disclosureId}-parent`} className="pl-2">
              <div className="flex items-center gap-0.5 rounded-md px-2 -mx-2 hover:bg-surface-hover transition-colors group">
                <AppLink
                  href={paths.issueDetail(parentIssue.id)}
                  className="flex flex-1 min-w-0 items-center gap-1.5 py-1.5 text-label"
                >
                  <StatusIcon
                    status={parentIssue.status}
                    category={issueStatusCategory(parentIssue) ?? undefined}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  <span className="text-muted-foreground shrink-0">
                    {parentIssue.identifier}
                  </span>
                  <span className="truncate group-hover:text-foreground">
                    {parentIssue.title}
                  </span>
                </AppLink>
                <button
                  type="button"
                  title={t(($) => $.actions.remove_parent_issue)}
                  aria-label={t(($) => $.actions.remove_parent_issue)}
                  onClick={onRemoveParent}
                  className="shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-surface-hover hover:text-foreground group-focus-within:opacity-100 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  <Unlink className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {!parentIssueOpen && <div id={`${disclosureId}-parent`} hidden />}
        </div>
      )}

      {/* Pull requests — hidden when the workspace disables the PR sidebar
          (or the GitHub master switch is off). Backend data is kept either
          way so re-enabling restores the section instantly. */}
      {githubSettings.prSidebar && (
        <div>
          <button
            type="button"
            className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-label font-medium transition-colors mb-2 hover:bg-surface-hover ${pullRequestsOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
            onClick={() => setPullRequestsOpen(!pullRequestsOpen)}
            aria-expanded={pullRequestsOpen}
            aria-controls={`${disclosureId}-pull-requests`}
          >
            {t(($) => $.detail.section_pull_requests)}
            <ChevronRight
              className={`!size-3 shrink-0 stroke-[2.5] text-muted-foreground transition-transform ${pullRequestsOpen ? "rotate-90" : ""}`}
            />
          </button>
          {pullRequestsOpen && (
            <div id={`${disclosureId}-pull-requests`} className="pl-2">
              <PullRequestList issueId={issueId} />
            </div>
          )}
          {!pullRequestsOpen && (
            <div id={`${disclosureId}-pull-requests`} hidden />
          )}
        </div>
      )}

      {/* Execution log — active runs + collapsed past runs, each carrying its
          own token spend, with the issue total on the section header.
          Self-contained; owns its own collapse state and WS subscriptions.
          Hides itself when there are no runs to show. */}
      {executionAllowed && (
        <ExecutionLogSection
          issueId={issueId}
          workspaceId={wsId}
          identifier={issue.identifier}
        />
      )}

      {/* Details — creator and timestamps. Sits below the execution log
          because it is the least-read block in the sidebar: the values
          never change once the issue exists, while the log above it is
          what people actually come here to check. */}
      <div>
        <button
          type="button"
          className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-label font-medium transition-colors mb-2 hover:bg-surface-hover ${detailsOpen ? "" : "text-muted-foreground hover:text-foreground"}`}
          onClick={() => setDetailsOpen(!detailsOpen)}
          aria-expanded={detailsOpen}
          aria-controls={`${disclosureId}-details`}
        >
          {t(($) => $.detail.section_details)}
          <ChevronRight
            className={`!size-3 shrink-0 stroke-[2.5] text-muted-foreground transition-transform ${detailsOpen ? "rotate-90" : ""}`}
          />
        </button>
        {detailsOpen && (
          <div
            id={`${disclosureId}-details`}
            className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 pl-2 [&>div>span:first-child]:text-label"
          >
            <PropRow label={t(($) => $.detail.prop_created_by)}>
              <ActorAvatar
                actorType={issue.creator_type}
                actorId={issue.creator_id}
                size="sm"
                enableHoverCard
              />
              <span className="cursor-pointer truncate">
                {getActorName(issue.creator_type, issue.creator_id)}
              </span>
            </PropRow>
            <PropRow label={t(($) => $.detail.prop_created)}>
              <span className="text-muted-foreground">
                <IssueCalendarDate value={issue.created_at} />
              </span>
            </PropRow>
            <PropRow label={t(($) => $.detail.prop_updated)}>
              <span className="text-muted-foreground">
                <IssueCalendarDate value={issue.updated_at} />
              </span>
            </PropRow>
          </div>
        )}
        {!detailsOpen && <div id={`${disclosureId}-details`} hidden />}
      </div>

      {/* The standalone "Token usage" section that used to sit here is gone:
          it showed the same issue totals the execution-log header now carries,
          minus the cost and minus any way to tell which run spent them. Its
          every field (input / output / cache / run count) lives in the usage
          dialog that header opens. The `/api/issues/:id/usage` endpoint it
          read stays — the CLI's `issue usage` command still uses it. */}

      {/* Metadata — agent-facing free-form KV bag. The values almost
          never mean anything to humans, so the trigger row matches the
          sibling section headers (Pull requests / Details / Parent issue)
          but clicking opens a dialog with the raw JSON instead of expanding
          inline — the payload can be large and pushing the rest of the
          sidebar down was noisy. */}
      {Object.keys(issue.metadata ?? {}).length > 0 && (
        <>
          <button
            type="button"
            className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-label font-medium text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
            onClick={() => setMetadataOpen(true)}
          >
            {t(($) => $.detail.section_metadata)}
            <span className="tabular-nums">
              · {Object.keys(issue.metadata ?? {}).length}
            </span>
          </button>
          <Dialog open={metadataOpen} onOpenChange={setMetadataOpen}>
            <DialogContent className="sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>{t(($) => $.detail.section_metadata)}</DialogTitle>
              </DialogHeader>
              <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 font-mono text-caption">
                {JSON.stringify(issue.metadata ?? {}, null, 2)}
              </pre>
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
});
