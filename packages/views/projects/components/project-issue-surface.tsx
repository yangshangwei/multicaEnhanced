"use client";

import { useCallback, useId, useMemo, useState } from "react";
import { Link2, ListTodo, Plus } from "lucide-react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Issue, Project } from "@multica/core/types";
import type { IssueScope } from "@multica/core/issues/surface/scope";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import { projectIssueCandidatesOptions } from "@multica/core/projects/queries";
import {
  hasIterationReadAccess,
  iterationCapabilitiesOptions,
  iterationChoicesOptions,
  iterationIssuesOptions,
} from "@multica/core/iterations";
import { useWorkspacePaths } from "@multica/core/paths";
import { isFormalAdmission } from "@multica/core/triage";
import { Button } from "@multica/ui/components/ui/button";
import { Progress } from "@multica/ui/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { PAGE_GUTTER } from "../../layout/page-header";
import { AppLink } from "../../navigation";
import { IssueSurface } from "../../issues/surface/issue-surface";
import type { IssueCreateDefaults } from "../../issues/surface/types";
import { IssuePickerModal } from "../../modals/issue-picker-modal";
import { useStatusLabel } from "../../issues/utils/status-label";
import { IterationError, isDefinitiveReadError } from "../../iterations/iteration-error";
import { projectIterationFilters, type ProjectIterationFilter } from "../../iterations/project-iteration-filter";

const NO_EXCLUDED_ISSUES: string[] = [];

export function ProjectIssueSurface({ project, scope, fallbackCreateDefaults }: {
  project: Project;
  scope: Extract<IssueScope, { type: "project" }>;
  fallbackCreateDefaults?: IssueCreateDefaults;
}) {
  const { t } = useT("projects");
  const getStatusLabel = useStatusLabel(project.workspace_id);
  const paths = useWorkspacePaths();
  const queryClient = useQueryClient();
  const [linkOpen, setLinkOpen] = useState(false);
  const [iterationFilter, setIterationFilter] = useState<ProjectIterationFilter>("all");
  const { mutateAsync: updateIssue } = useUpdateIssue();
  const hasIterationAccess = hasIterationReadAccess(queryClient, project.workspace_id);
  const iterationCapability = useQuery(iterationCapabilitiesOptions(project.workspace_id));
  const iterationsEnabled = hasIterationAccess && iterationCapability.data?.enabled === true;
  const iterationChoices = useQuery({
    ...iterationChoicesOptions(project.workspace_id, project.id),
    enabled: iterationsEnabled,
  });
  const availableIterations = useMemo(
    () => iterationChoices.data ?? [],
    [iterationChoices.data],
  );
  const currentIteration = availableIterations.find((iteration) => iteration.status === "active");
  const currentIterationId = currentIteration?.id ?? "";
  const plannedIterationIds = useMemo(
    () =>
      availableIterations
        .filter((iteration) => iteration.status === "planned")
        .map((iteration) => iteration.id),
    [availableIterations],
  );
  const queryFilters = useMemo(
    () =>
      iterationsEnabled
        ? projectIterationFilters(iterationFilter, currentIterationId || null, plannedIterationIds)
        : undefined,
    [iterationsEnabled, iterationFilter, currentIterationId, plannedIterationIds],
  );
  const iterationSummaryParams = { project_id: project.id, limit: "1" };
  const iterationSummary = useQuery({
    ...iterationIssuesOptions(project.workspace_id, currentIterationId, iterationSummaryParams),
    enabled: iterationsEnabled && !!currentIterationId,
  });
  const completedIterationSummary = useQuery({
    ...iterationIssuesOptions(project.workspace_id, currentIterationId, {
      ...iterationSummaryParams,
      status_category: "done",
    }),
    enabled: iterationsEnabled && !!currentIterationId,
  });
  const filterId = useId();
  const iterationFilterItems = [
    { value: "all" as const, label: t(($) => $.detail.iteration_filter_all) },
    {
      value: "current" as const,
      label: currentIteration
        ? t(($) => $.detail.iteration_filter_current, { name: currentIteration.name })
        : t(($) => $.detail.iteration_filter_current_unavailable),
    },
    { value: "unplanned" as const, label: t(($) => $.detail.iteration_filter_unplanned) },
    { value: "planned" as const, label: t(($) => $.detail.iteration_filter_planned) },
  ];
  const summaryReadError = iterationSummary.error ?? completedIterationSummary.error;
  const summaryIsDefinitivelyUnavailable =
    isDefinitiveReadError(iterationSummary.error) ||
    isDefinitiveReadError(completedIterationSummary.error) ||
    !hasIterationAccess;
  const summaryMatches =
    iterationSummary.data !== undefined &&
    completedIterationSummary.data !== undefined &&
    iterationSummary.data.scope_revision === completedIterationSummary.data.scope_revision;
  const summaryHasRevisionMismatch =
    iterationSummary.data !== undefined &&
    completedIterationSummary.data !== undefined &&
    !summaryMatches;
  const hasSummaryProgress = summaryMatches && !summaryIsDefinitivelyUnavailable;
  const summaryTotal = hasSummaryProgress ? iterationSummary.data?.total ?? 0 : 0;
  const summaryCompleted = hasSummaryProgress
    ? Math.min(completedIterationSummary.data?.total ?? 0, summaryTotal)
    : 0;
  const progressPercent = summaryTotal > 0 ? (summaryCompleted / summaryTotal) * 100 : 0;
  const retryIterationSummary = () => {
    void iterationSummary.refetch();
    void completedIterationSummary.refetch();
  };
  const isEmptyProject = project.issue_count === 0;
  const canLinkIssue = useCallback((issue: Issue) =>
    issue.workspace_id === project.workspace_id && issue.project_id === null && isFormalAdmission(issue.admission_status),
  [project.workspace_id]);
  const linkIssue = async (issue: Issue) => {
    if (!canLinkIssue(issue)) {
      toast.error(t(($) => $.detail.link_failed));
      return false;
    }
    try {
      await updateIssue({ id: issue.id, project_id: project.id });
      toast.success(t(($) => $.detail.link_success, { identifier: issue.identifier }));
      return true;
    } catch {
      toast.error(t(($) => $.detail.link_failed));
      return false;
    }
  };

  return <>
    <IssueSurface
      scope={scope}
      modes={["board", "list", "table", "swimlane", "gantt"]}
      fallbackCreateDefaults={fallbackCreateDefaults}
      queryFilters={queryFilters}
      onClearScopeFilter={() => setIterationFilter("all")}
      scopeSummary={iterationsEnabled && currentIteration ? (
        <div className={cn("shrink-0 pt-2.5", PAGE_GUTTER)}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border border-border/60 bg-muted/40 px-3.5 py-2">
            <p className="min-w-0 text-caption text-foreground">
              <span className="text-muted-foreground">{t(($) => $.detail.current_iteration)} </span>
              <span className="font-medium [overflow-wrap:anywhere]">{currentIteration.name}</span>
            </p>
            {hasSummaryProgress ? (
              <>
                <span aria-hidden="true" className="text-caption text-muted-foreground/60">·</span>
                <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
                  {t(($) => $.detail.iteration_progress_value, {
                    completed: summaryCompleted,
                    total: summaryTotal,
                  })}
                </span>
                <Progress
                  aria-label={t(($) => $.detail.iteration_progress_label, { name: currentIteration.name })}
                  value={progressPercent}
                  className="w-32 gap-0 sm:w-40 [&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:bg-border/70 [&_[data-slot=progress-indicator]]:rounded-full [&_[data-slot=progress-indicator]]:bg-info"
                />
              </>
            ) : summaryReadError ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-muted-foreground">
                <IterationError error={summaryReadError} context="read" />
                {!isDefinitiveReadError(summaryReadError) && hasIterationAccess && (
                  <Button size="sm" variant="ghost" className="h-6 px-2 text-caption" disabled={iterationSummary.isFetching || completedIterationSummary.isFetching} onClick={retryIterationSummary}>
                    {t(($) => $.detail.iteration_retry)}
                  </Button>
                )}
              </div>
            ) : summaryHasRevisionMismatch ? (
              <div role="status" className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-muted-foreground">
                <span>{t(($) => $.detail.iteration_progress_changed)}</span>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-caption" disabled={iterationSummary.isFetching || completedIterationSummary.isFetching} onClick={retryIterationSummary}>
                  {t(($) => $.detail.iteration_retry)}
                </Button>
              </div>
            ) : (
              <Skeleton role="status" aria-label={t(($) => $.iterations.loading)} className="h-1.5 w-32 rounded-full sm:w-40" />
            )}
            <AppLink
              href={paths.iterationDetail(currentIteration.id)}
              className="ml-auto inline-flex shrink-0 items-center text-caption font-medium text-info underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
            >
              {t(($) => $.detail.view_iteration)}
            </AppLink>
          </div>
        </div>
      ) : null}
      scopeFilter={iterationsEnabled ? (
        <div className="flex min-w-0 items-center">
          <label htmlFor={filterId} className="sr-only">{t(($) => $.detail.iteration_filter_label)}</label>
          <Select
            items={iterationFilterItems}
            value={iterationFilter}
            onValueChange={(value) => {
              if (value !== null) setIterationFilter(value);
            }}
          >
            <SelectTrigger
              id={filterId}
              size="sm"
              aria-label={t(($) => $.detail.iteration_filter_label)}
              className="h-8 w-auto min-w-0 max-w-60 gap-1.5 border-border bg-background px-2.5 text-caption font-medium text-muted-foreground shadow-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 data-popup-open:bg-muted data-popup-open:text-foreground md:h-7 [&_svg]:size-3.5 [&_svg]:text-muted-foreground pointer-coarse:min-h-11"
            >
              <span className="shrink-0">{t(($) => $.detail.iteration_filter_label)}:</span>
              <SelectValue className="truncate text-foreground" />
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false} className="w-auto min-w-44 p-1">
              {iterationFilterItems.map((item) => (
                <SelectItem
                  key={item.value}
                  value={item.value}
                  disabled={
                    (item.value === "current" && !currentIteration) ||
                    (item.value === "planned" && (iterationChoices.isPending || !!iterationChoices.error || plannedIterationIds.length === 0))
                  }
                  className="rounded-md py-1.5 pl-2 pr-7 text-caption data-selected:bg-accent/70 data-selected:font-medium data-selected:text-foreground [&_svg]:size-3.5 [&_svg]:text-foreground pointer-coarse:min-h-11"
                >
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      isScopeEmpty={isEmptyProject}
      headerActions={({ controller }) => !isEmptyProject && <>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t(($) => $.detail.link_existing)}
          title={t(($) => $.detail.link_existing)}
          onClick={() => setLinkOpen(true)}
        >
          <Link2 className="size-3.5" aria-hidden="true" />
          <span className="hidden lg:inline">{t(($) => $.detail.link_existing)}</span>
        </Button>
        <Button size="sm" onClick={() => controller.openCreateIssue()}>
          <Plus className="size-3.5" aria-hidden="true" />
          {t(($) => $.detail.empty_issues_new_button)}
        </Button>
      </>}
      renderEmpty={({ controller }) => <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-6 py-8 text-center">
        <ListTodo className="size-10 shrink-0 text-faint-foreground" aria-hidden="true" />
        <h2 className="text-title font-medium">
          {isEmptyProject ? t(($) => $.detail.first_issue_title) : t(($) => $.detail.empty_view_title)}
        </h2>
        <p className="max-w-prose text-body text-muted-foreground">
          {isEmptyProject ? t(($) => $.detail.first_issue_hint) : t(($) => $.detail.empty_view_hint)}
        </p>
        {isEmptyProject && <div className="mt-2 flex flex-col items-center gap-2">
          <Button onClick={() => controller.openCreateIssue()}>
            <Plus className="size-4" aria-hidden="true" />
            {t(($) => $.detail.empty_issues_new_button)}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setLinkOpen(true)}>
            <Link2 className="size-3.5" aria-hidden="true" />
            {t(($) => $.detail.link_existing)}
          </Button>
        </div>}
      </div>}
    />
    <IssuePickerModal
      key={`${project.workspace_id}:${project.id}`}
      open={linkOpen}
      onOpenChange={setLinkOpen}
      title={t(($) => $.detail.link_existing_title)}
      description={t(($) => $.detail.link_existing_hint)}
      excludeIds={NO_EXCLUDED_ISSUES}
      filterIssue={canLinkIssue}
      browseOptions={(search) => projectIssueCandidatesOptions(project.workspace_id, search)}
      getStatusLabel={getStatusLabel}
      onSelect={linkIssue}
    />
  </>;
}
