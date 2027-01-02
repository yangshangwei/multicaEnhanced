"use client";

import { adminHealthSources, observationDrilldown, type AdminHealth, type AdminOverview } from "@multica/core/admin";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@multica/ui/components/ui/table";
import { useT } from "../../i18n";
import { AppLink } from "../../navigation";
import { formatAdminTime } from "../executions/list-controls";
import { MetricRows } from "../observability/common";

// USD ticks are exact decimal strings. Converting through Number would lose
// precision for large aggregates, and a missing report is never a zero price.
export function reportedUSD(ticks: string | null | undefined) {
  if (!ticks) return null;
  const digits = ticks.padStart(11, "0");
  return digits.slice(0, -10) + "." + digits.slice(-10).replace(/0+$/, "").padEnd(2, "0");
}

export function WaitDuration({ seconds }: { seconds: number }) {
  const { t } = useT("admin");
  if (seconds >= 86400) return t($ => $.workbench.days, { days: Math.floor(seconds / 86400), hours: Math.floor(seconds / 3600) % 24 });
  if (seconds >= 3600) return t($ => $.workbench.hours, { hours: Math.floor(seconds / 3600), minutes: Math.floor(seconds / 60) % 60 });
  if (seconds >= 60) return t($ => $.workbench.minutes, { minutes: Math.floor(seconds / 60) });
  return t($ => $.workbench.seconds, { seconds: Math.floor(seconds) });
}

export function HealthSummary({ health, overview }: { health?: AdminHealth; overview: AdminOverview }) {
  const { t } = useT("admin");
  const sources = health?.sources ?? [];
  const states = sources.map(source => source.state);
  const detector = health?.detectorState ?? "unknown";
  const incomplete = !health || health.dataQuality !== "complete" || detector !== "healthy" ||
    adminHealthSources.some(name => name !== "unknown" && !sources.some(source => source.name === name && source.state === "healthy"));
  const incident = [overview.alerts.critical, overview.alerts.open, overview.inbox?.overdue, overview.executions.longQueue,
    overview.executions.longRun, overview.installations.unreachable, overview.installations.blocked].some(count => count != null && count > 0);
  const state = states.includes("unavailable") || detector === "unavailable" ? "unavailable"
    : states.includes("stale") || detector === "stale" ? "stale"
    : states.includes("degraded") || incident ? "degraded"
    : incomplete || overview.dataQuality !== "complete" || overview.alerts.critical == null || !overview.inbox ? "unknown" : "healthy";
  return <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-body">
    <AppLink className="inline-flex min-h-11 items-center gap-2 font-semibold underline underline-offset-4" href="/admin/health">
      <span aria-hidden className={`size-2 rounded-full ${state === "healthy" ? "bg-success" : state === "unknown" ? "bg-muted-foreground" : "bg-destructive"}`} />
      {t($ => $.workbench.system)} · {t($ => $.health.states[state])}
    </AppLink>
    <span>{t($ => $.health.detector)} · {t($ => $.health.states[detector])}</span>
    {health && <time className="text-caption text-muted-foreground" dateTime={health.asOf}>{formatAdminTime(health.asOf, overview.window.timezone)}</time>}
    {incomplete && <p role="status" className="basis-full text-caption text-muted-foreground">{t($ => $.workbench.healthUnknown)}</p>}
  </div>;
}

export function SubjectCounts({ data, href }: { data: AdminOverview["activity"]; href: string }) {
  const { t } = useT("admin");
  return <MetricRows rows={[
    { label: t($ => $.workbench.users), value: data?.users, href },
    { label: t($ => $.workbench.spaces), value: data?.workspaces, href },
    { label: t($ => $.workbench.agents), value: data?.agents, href },
    { label: t($ => $.workbench.missing), value: data?.unattributed },
  ]} />;
}

export function SuccessTrend({ data }: { data: AdminOverview }) {
  const { t } = useT("admin");
  if (!data.trend?.length) return <p>{t($ => $.observability.unknown)}</p>;
  const zone = data.window.timezone;
  const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
  const buckets = data.trend.map(row => {
    const total = row.completed + row.failed;
    const rate = total ? row.completed / total : null;
    const label = rate === null ? t($ => $.observability.noSamples) : percent.format(rate);
    const time = formatAdminTime(row.timeFrom, zone);
    return { ...row, time, label, rate, window: { timeFrom: row.timeFrom, timeTo: row.timeTo, timezone: zone } };
  });
  return <div className="space-y-2">
    <div aria-hidden className="flex h-24 items-end gap-1 border-b border-surface-border">
      {buckets.map(row => <div key={row.timeFrom} title={row.time + " · " + row.label} className="flex h-full min-w-0 flex-1 items-end">
        {row.rate !== null && <div className={`w-full rounded-t-sm ${row.rate === 0 ? "bg-destructive" : "bg-success"}`} style={{ height: Math.max(2, row.rate * 100) + "%" }} />}
      </div>)}
    </div>
    <div className="flex flex-wrap justify-between gap-2 text-caption text-muted-foreground">
      <span>{buckets[0]?.time}</span>
      <span>{Date.parse(data.window.timeTo) - Date.parse(data.window.timeFrom) <= 86400000 ? t($ => $.workbench.hourly) : t($ => $.workbench.daily)}</span>
      <span>{formatAdminTime(data.window.timeTo, zone)}</span>
    </div>
    <details>
      <summary className="min-h-11 w-fit cursor-pointer py-3 text-body">{t($ => $.workbench.segments)}</summary>
      <div className="overflow-x-auto"><Table>
        <TableHeader><TableRow>
          <TableHead>{t($ => $.workbench.interval)}</TableHead><TableHead>{t($ => $.observability.successRate)}</TableHead>
          <TableHead>{t($ => $.observability.completed)}</TableHead><TableHead>{t($ => $.observability.failed)}</TableHead>
        </TableRow></TableHeader>
        <TableBody>{buckets.map(row => <TableRow key={row.timeFrom}>
          <TableCell>{row.time}</TableCell><TableCell>{row.label}</TableCell>
          {(["completed", "failed"] as const).map(status => <TableCell key={status}>
            {row[status] ? <AppLink className="inline-flex min-h-11 min-w-11 items-center underline" href={observationDrilldown("/admin/tasks", row.window, { status, time_basis: "finished" })}>{row[status]}</AppLink> : 0}
          </TableCell>)}
        </TableRow>)}</TableBody>
      </Table></div>
    </details>
  </div>;
}
