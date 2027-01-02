"use client";

import { adminRelatedHref, useAdminAgent, useAdminAgents, type AdminAgent, type AdminAgentDetail } from "@multica/core/admin";
import { paths } from "@multica/core/paths";
import { providerDisplayName, runtimeDisplayLabel } from "@multica/core/runtimes";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@multica/ui/components/ui/table";
import { FAILURE_REASON_I18N_KEYS, failureReasonLabel } from "../../agents/components/tabs/task-failure";
import { useT } from "../../i18n";
import { AppLink } from "../../navigation";
import { AdminListPagination, RelatedObjectBackLink, adminTouchLinkClass, formatAdminTime } from "../executions/list-controls";
import { MetricRows, ObservationFilters, ObservationHeader, ObservationState, useObservationParams } from "../observability/common";
import { reportedUSD } from "../overview/workbench";
import { TechnicalDetails } from "../technical-details";
import styles from "../admin-visual.module.css";

const linkClass = `inline-block text-body underline underline-offset-4 ${adminTouchLinkClass}`;
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const seconds = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 });

function AgentIdentity({ agent, href }: { agent: AdminAgent; href?: string }) {
  const { t } = useT("admin");
  const name = agent.name || t($ => $.agents.restricted, { id: agent.id.slice(0, 8) });
  return <div className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {href ? <AppLink href={href} className={`${linkClass} min-w-0 font-medium`}>{name}</AppLink>
        : <h2 className="min-w-0 text-title font-semibold">{name}</h2>}
      {agent.archived === true && <Badge variant="outline">{t($ => $.agents.archived)}</Badge>}
    </div>
    <p className="text-caption text-muted-foreground">
      {agent.workspaceName || t($ => $.agents.restrictedWorkspace, { id: agent.workspaceId.slice(0, 8) })}
    </p>
    <TechnicalDetails fields={[
      { label: t($ => $.executions.agent), value: agent.id },
      { label: t($ => $.workspaces.id), value: agent.workspaceId },
      { label: t($ => $.executions.runtime), value: href ? null : agent.runtimeId },
      { label: t($ => $.installations.id), value: href ? null : agent.installationId },
    ]} />
  </div>;
}

export function AdminAgentsPage() {
  const { t } = useT("admin");
  const params = useObservationParams();
  const query = useAdminAgents(params);
  const data = query.data;
  const context = new URLSearchParams(params);
  if (data) context.set("timezone", data.window.timezone);
  const headings = [
    t($ => $.executions.agent_name), t($ => $.executions.executions), t($ => $.observability.successRate),
    t($ => $.agents.latestFailure), t($ => $.observability.totalTokens),
  ];
  return <section className="space-y-6">
    <ObservationHeader title={t($ => $.workbench.agents)} description={t($ => $.agents.description)} />
    <ObservationFilters advanced="window" params={params} fields={[
      { name: "q", label: t($ => $.agents.search) },
      { name: "workspace_id", label: t($ => $.workspaces.id) },
      { name: "include_archived", label: t($ => $.agents.directory), emptyLabel: t($ => $.agents.current),
        options: [{ value: "true", label: t($ => $.agents.includeArchived) }] },
    ]} />
    <ObservationState pending={query.isPending} error={query.isError} quality={data?.dataQuality}
      empty={data?.items.length === 0} retry={() => void query.refetch()}>
      {data && <Table role="table" aria-label={t($ => $.workbench.agents)} className="block w-full lg:table lg:table-fixed">
        <TableHeader className="sr-only lg:not-sr-only lg:table-header-group">
          <TableRow>{headings.map(label => <TableHead key={label} scope="col" className="whitespace-normal py-2 text-label first:w-1/4">{label}</TableHead>)}</TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="block lg:table-row-group">
          {data.items.map(agent => <TableRow role="row" key={agent.id} className="grid grid-cols-2 items-start gap-x-2 py-3 lg:table-row lg:py-0">
            <TableCell className="col-span-2 block min-w-0 lg:table-cell">
              <AgentIdentity agent={agent} href={adminRelatedHref(`/admin/agents/${agent.id}`, "/admin/agents", context, {
                time_from: data.window.timeFrom, time_to: data.window.timeTo,
              })} />
            </TableCell>
            <TableCell className="block min-w-0 whitespace-normal tabular-nums [overflow-wrap:anywhere] lg:table-cell">
              <span className="block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{headings[1]}</span>
              {t($ => $.agents.outcomes, { completed: agent.completed, failed: agent.failed, cancelled: agent.cancelled })}
            </TableCell>
            <TableCell className="block min-w-0 whitespace-normal tabular-nums lg:table-cell">
              <span className="block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{headings[2]}</span>
              {agent.successRate == null ? t($ => $.observability.noSamples) : percent.format(agent.successRate)}
            </TableCell>
            <TableCell className="block min-w-0 whitespace-normal [overflow-wrap:anywhere] lg:table-cell">
              <span className="block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{headings[3]}</span>
              {agent.lastFailure ? <time dateTime={agent.lastFailure.completedAt}>{formatAdminTime(agent.lastFailure.completedAt, data.window.timezone)}</time>
                : t($ => $.agents.noFailures)}
            </TableCell>
            <TableCell className="block min-w-0 whitespace-normal tabular-nums [overflow-wrap:anywhere] lg:table-cell">
              <span className="block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{headings[4]}</span>
              {agent.usage.totalTokens ?? t($ => $.executions.unknown)}
            </TableCell>
          </TableRow>)}
        </TableBody>
      </Table>}
    </ObservationState>
    {data && !query.isError && <AdminListPagination cursor={data.nextCursor} asOf={data.asOf} params={params} refresh={() => void query.refetch()} />}
  </section>;
}

export function AdminAgentDetailPage({ id }: { id: string }) {
  const { t } = useT("admin");
  const params = useObservationParams();
  const query = useAdminAgent(id, params);
  const data = query.data;
  return <section className="space-y-5">
    <RelatedObjectBackLink directory="/admin/agents" />
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-title-lg font-semibold">{t($ => $.agents.detail)}</h1>
      {data && !query.isError && <Button variant="outline" disabled={query.isFetching}
        onClick={() => void query.refetch()}>{t($ => $.observability.refresh)}</Button>}
    </div>
    <ObservationState pending={query.isPending} error={query.isError} quality={data?.dataQuality}
      asOf={data?.asOf} timezone={data?.window.timezone} retry={() => void query.refetch()}>
      {data && <AgentDetails data={data} params={params} />}
    </ObservationState>
  </section>;
}

function AgentDetails({ data, params }: { data: AdminAgentDetail; params: URLSearchParams }) {
  const { t } = useT("admin");
  const { t: agents } = useT("agents");
  const { agent, window } = data;
  const { lastFailure, usage, runSeconds } = agent;
  const context = new URLSearchParams(params);
  context.set("timezone", window.timezone);
  const related = (path: string, filters?: Record<string, string>) => adminRelatedHref(path, `/admin/agents/${agent.id}`, context, filters);
  const executions = (status?: string) => related("/admin/tasks", {
    agent_id: agent.id, time_basis: "finished", time_from: window.timeFrom, time_to: window.timeTo, ...(status && { status }),
  });
  const time = (instant: string) => <time dateTime={instant}>{formatAdminTime(instant, window.timezone)}</time>;
  const noSamples = t($ => $.observability.noSamples);
  const missing = t($ => $.executions.unknown);
  const runtime = agent.runtimeId && runtimeDisplayLabel({
    name: agent.provider ? providerDisplayName(agent.provider) : t($ => $.identity.unnamed),
    custom_name: agent.runtimeLabel, provider: agent.provider ?? "",
  });
  return <>
    <AgentIdentity agent={agent} />
    <div className="flex flex-wrap gap-x-6 gap-y-2">
      <AppLink className={linkClass} href={executions()}>{t($ => $.workspaces.openExecutions)}</AppLink>
      <AppLink className={linkClass} href={related("/admin/alerts", { subject_kind: "agent", subject_id: agent.id })}>{t($ => $.agents.activeAlerts)}</AppLink>
      {agent.workspaceSlug && <AppLink className={linkClass} href={paths.workspace(agent.workspaceSlug).root()}>{t($ => $.agents.openWorkspace)}</AppLink>}
    </div>
    <section className={`${styles.detailSection} space-y-3`}>
      <h3 className="text-body-lg font-semibold">{t($ => $.observability.finished)}</h3>
      <p className="text-body [overflow-wrap:anywhere]">{time(window.timeFrom)} – {time(window.timeTo)}</p>
      <p className="text-caption text-muted-foreground">{t($ => $.agents.successHint)}</p>
      <MetricRows rows={[
        { label: t($ => $.observability.completed), value: agent.completed, href: executions("completed") },
        { label: t($ => $.observability.failed), value: agent.failed, href: executions("failed") },
        { label: t($ => $.observability.cancelled), value: agent.cancelled, href: executions("cancelled") },
        { label: t($ => $.observability.successRate), value: agent.successRate == null ? noSamples : percent.format(agent.successRate) },
      ]} />
      {lastFailure && <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-body">
        <AppLink className={linkClass} href={related(`/admin/tasks/${lastFailure.id}`)}>{t($ => $.agents.viewFailure)}</AppLink>
        {time(lastFailure.completedAt)}
        <span>{Object.hasOwn(FAILURE_REASON_I18N_KEYS, lastFailure.code)
          ? failureReasonLabel(lastFailure.code, agents) : t($ => $.executions.unknown_failure)}</span>
      </div>}
    </section>
    <section className={`${styles.detailSection} space-y-3`}>
      <h3 className="text-body-lg font-semibold">{t($ => $.observability.runTime)}</h3>
      <MetricRows rows={[
        { label: t($ => $.observability.p50), value: runSeconds.p50 == null ? noSamples : seconds.format(runSeconds.p50) },
        { label: t($ => $.observability.p95), value: runSeconds.p95 == null ? noSamples : seconds.format(runSeconds.p95) },
        { label: t($ => $.observability.samples), value: runSeconds.samples },
      ]} />
    </section>
    <section className={`${styles.detailSection} space-y-3`}>
      <h3 className="text-body-lg font-semibold">{t($ => $.observability.usage)}</h3>
      <MetricRows layout="settings" rows={[
        { label: t($ => $.observability.totalTokens), value: usage.totalTokens ?? missing },
        { label: t($ => $.workbench.cost), value: reportedUSD(usage.reportedCostUsdTicks) ?? missing },
        { label: t($ => $.observability.inputTokens), value: usage.inputTokens ?? missing },
        { label: t($ => $.observability.outputTokens), value: usage.outputTokens ?? missing },
        { label: t($ => $.observability.cacheReadTokens), value: usage.cacheReadTokens ?? missing },
        { label: t($ => $.observability.cacheWriteTokens), value: usage.cacheWriteTokens ?? missing },
        { label: t($ => $.agents.reported), value: usage.reportedTasks },
        { label: t($ => $.observability.missingUsage), value: usage.missingTasks },
        { label: t($ => $.observability.unpriced), value: usage.unpricedTasks },
      ]} />
      <p className="max-w-prose text-caption text-muted-foreground">{t($ => $.workbench.costHint)}</p>
    </section>
    <section className={`${styles.detailSection} space-y-3`}>
      <h3 className="text-body-lg font-semibold">{t($ => $.agents.environment)}</h3>
      <MetricRows layout="settings" rows={[
        { label: t($ => $.executions.model), value: agent.model },
        { label: t($ => $.executions.runtime_name), value: runtime },
      ]} />
      {agent.installationId && <AppLink className={linkClass} href={related(`/admin/installations/${agent.installationId}`)}>{t($ => $.agents.installation)}</AppLink>}
      <p className="max-w-prose text-caption text-muted-foreground">{t($ => $.agents.environmentHint)}</p>
    </section>
  </>;
}
