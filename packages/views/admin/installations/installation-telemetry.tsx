"use client";

import { useId } from "react";
import { useAdminInstallationTelemetry, type AdminInstallation, type AdminInstallationTelemetry } from "@multica/core/admin";
import { ApiError } from "@multica/core/api";
import { Button } from "@multica/ui/components/ui/button";
import { RefreshCw } from "lucide-react";
import { useT } from "../../i18n";
import { useNavigation } from "../../navigation";
import { formatAdminTime } from "../executions/list-controls";
import { ObservationFilters } from "../observability/common";

type Target = Pick<AdminInstallation, "id" | "deploymentId" | "createdAt">;
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 2 });
function percentage(value: number) {
  // Rounding at the extremes could turn real usage into zero or conceal a gap.
  if (value > 0 && value < 0.0001) return "<" + percent.format(0.0001);
  if (value < 1 && value > 0.9999) return ">" + percent.format(0.9999);
  return percent.format(value);
}
const size = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

function bytes(value: number) {
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${size.format(value)} ${units[unit]}`;
}

const metrics = ["cpu_busy_ratio", "memory_used_ratio", "disk_available_bytes",
  "network_rx_bytes_per_second", "network_tx_bytes_per_second"] as const;

function ResourceSamples({ data }: { data: AdminInstallationTelemetry }) {
  const { t } = useT("admin");
  const { resources, effectiveWindow, intervalSeconds } = data;
  if (!resources || !effectiveWindow) return null;
  const cutoff = Date.parse(effectiveWindow.timeTo) - 2 * intervalSeconds * 1000;
  return <div className="space-y-2">
    <h3 className="text-body font-semibold">{t($ => $.telemetry.resources)}</h3>
    <p className="text-caption text-muted-foreground">{t($ => $.telemetry.resourcesHint)}</p>
    <dl className="divide-y divide-surface-border text-body">
      {metrics.map(key => {
        const { value, coverage, samples, received_at: receivedAt } = resources[key];
        const display = value === null ? t($ => $.installations.unknown)
          : key === "cpu_busy_ratio" || key === "memory_used_ratio" ? percentage(value)
          : key === "disk_available_bytes" ? bytes(value) : bytes(value) + "/s";
        return <div key={key} className="grid grid-cols-2 items-baseline gap-x-3 gap-y-1 py-2 lg:grid-cols-[1fr_1fr_1.2fr_2fr]">
          <dt>{t($ => $.telemetry[key])}</dt>
          <dd className="text-right font-medium tabular-nums lg:text-left">{display}</dd>
          <dd className="col-span-2 text-caption text-muted-foreground tabular-nums lg:col-span-1">
            {samples} / {data.expected}{coverage !== null && <> · {percentage(coverage)}</>}
          </dd>
          {receivedAt && <dd className="col-span-2 flex flex-wrap items-baseline gap-x-2 text-caption text-muted-foreground lg:col-span-1">
            <time dateTime={receivedAt}>{formatAdminTime(receivedAt, effectiveWindow.timezone)}</time>
            {Date.parse(receivedAt) < cutoff && <span className="font-medium text-foreground">{t($ => $.telemetry.historical)}</span>}
          </dd>}
        </div>;
      })}
    </dl>
    <p className="text-caption text-muted-foreground">{t($ => $.telemetry.resourceScope)}</p>
  </div>;
}

function Observations({ data, createdAt }: { data: AdminInstallationTelemetry; createdAt: string }) {
  const { t } = useT("admin");
  const { window, effectiveWindow, monitoringStartedAt, retiredAt, reachable, unreachable, expected } = data;
  const valid = reachable + unreachable;
  const time = (value: string) => <time dateTime={value}>{formatAdminTime(value, window.timezone)}</time>;
  const selectedStart = Date.parse(window.timeFrom);
  const cropped = effectiveWindow && (Date.parse(effectiveWindow.timeFrom) !== selectedStart ||
    Date.parse(effectiveWindow.timeTo) !== Date.parse(window.timeTo));
  const rate = (value: number | null) => value === null ? t($ => $.observability.noSamples) : percentage(value);
  return <>
    <div className="space-y-1 text-caption text-muted-foreground">
      <p>{t($ => $.telemetry.range)} · {time(window.timeFrom)} – {time(window.timeTo)}</p>
      {cropped && <p>{t($ => $.telemetry.effective)} · {time(effectiveWindow.timeFrom)} – {time(effectiveWindow.timeTo)}</p>}
      {Date.parse(createdAt) > selectedStart && <p>{t($ => $.telemetry.registered)} · {time(createdAt)}</p>}
      {monitoringStartedAt && Date.parse(monitoringStartedAt) > selectedStart &&
        <p>{t($ => $.telemetry.started)} · {time(monitoringStartedAt)}</p>}
      {retiredAt && Date.parse(retiredAt) < Date.parse(window.timeTo) &&
        <p>{t($ => $.telemetry.retired)} · {time(retiredAt)}</p>}
      <p>{t($ => $.telemetry.sampling)}</p>
    </div>
    {!effectiveWindow ? <p role="status" className="text-body">
      {monitoringStartedAt ? t($ => $.telemetry.none) : t($ => $.telemetry.disabled)}
    </p> : null}
    <div className="space-y-4 rounded-lg bg-muted/50 p-4">
      <dl className="grid gap-4 sm:grid-cols-2">
        {[
          { label: t($ => $.telemetry.online), value: rate(data.onlineRate), hint: t($ => $.telemetry.onlineCount, { reachable, valid }) },
          { label: t($ => $.telemetry.coverage), value: rate(data.coverage), hint: t($ => $.telemetry.coverageCount, { valid, expected }) },
        ].map(item => <div key={item.label} className="space-y-1">
          <dt className="text-body font-medium">{item.label}</dt>
          <dd className="text-title-lg font-semibold tabular-nums">{item.value}</dd>
          {expected > 0 && <dd className="text-caption text-muted-foreground">{item.hint}</dd>}
        </div>)}
      </dl>
      {expected > 0 && <dl className="flex flex-wrap gap-x-5 gap-y-1 text-body">
        {(["unreachable", "unknown", "missing"] as const).map(key =>
          <div key={key} className="flex gap-2">
            <dt className="text-muted-foreground">{t($ => $.telemetry[key])}</dt>
            <dd className="font-medium tabular-nums">{data[key]}</dd>
          </div>)}
      </dl>}
    </div>
    {data.gapCount > 0 && <details>
      <summary className="w-fit cursor-pointer text-body font-medium">{t($ => $.telemetry.gaps, { total: data.gapCount })}</summary>
      {data.gapsTruncated && <p className="mt-2 text-caption text-muted-foreground">
        {t($ => $.telemetry.truncated, { total: data.gaps.length })}
      </p>}
      <ul className="mt-1 divide-y divide-surface-border">
        {data.gaps.map(gap => <li key={gap.timeFrom} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
          <span className="text-body">{t($ => $.telemetry.reasons[gap.reasonCode])}</span>
          <span className="text-caption text-muted-foreground">{time(gap.timeFrom)} – {time(gap.timeTo)}</span>
        </li>)}
      </ul>
    </details>}
    <ResourceSamples data={data} />
  </>;
}

export function InstallationTelemetry({ installation }: { installation: Target }) {
  const { t } = useT("admin");
  const heading = useId();
  const nav = useNavigation();
  const params = new URLSearchParams();
  for (const key of ["range", "time_from", "time_to", "timezone"]) {
    for (const value of nav.searchParams.getAll(key)) params.append(key, value);
  }
  if (!params.has("timezone")) params.set("timezone", "UTC");
  const query = useAdminInstallationTelemetry(installation, params);
  const unavailable = query.isError || query.isPaused;
  const unsupported = query.error instanceof ApiError && query.error.status === 404;
  return <section aria-labelledby={heading} className="min-w-0 space-y-4 rounded-lg border border-surface-border p-4 [overflow-wrap:anywhere]
    [&_button]:min-h-11 [&_input]:min-h-11 [&_summary]:min-h-11 [&_summary]:py-3
    md:pointer-fine:[&_button]:min-h-10 md:pointer-fine:[&_input]:min-h-10 md:pointer-fine:[&_summary]:min-h-10 md:pointer-fine:[&_summary]:py-2.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={heading} className="text-body-lg font-semibold">{t($ => $.telemetry.title)}</h2>
      <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
        <RefreshCw className="size-4" aria-hidden="true" />{t($ => $.telemetry.refresh)}
      </Button>
    </div>
    <ObservationFilters params={params} rolling detailWindow={{ directory: "/admin/installations", label: t($ => $.telemetry.custom) }} />
    {unavailable ? <p role={unsupported ? "status" : "alert"} className="text-body text-muted-foreground">
      {unsupported ? t($ => $.telemetry.unsupported) : t($ => $.telemetry.unavailable)}
    </p> : query.isPending ? <p role="status" className="text-body text-muted-foreground">{t($ => $.observability.loading)}</p>
      : query.data && <Observations data={query.data} createdAt={installation.createdAt} />}
  </section>;
}
