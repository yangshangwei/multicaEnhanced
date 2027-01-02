"use client";

import { adminDeliveryChannels, adminDeliveryStatuses, adminDetailHref, useAdminAlertDeliveries } from "@multica/core/admin";
import { Badge } from "@multica/ui/components/ui/badge";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { AdminListPagination, adminTouchLinkClass, formatAdminTime } from "../executions/list-controls";
import { ObservationFilters, ObservationHeader, ObservationState } from "../observability/common";
import { TechnicalDetails } from "../technical-details";

export function AdminAlertDeliveriesPage() {
  const { t } = useT("admin");
  const nav = useNavigation();
  const query = useAdminAlertDeliveries(nav.searchParams);
  const data = query.data;
  const timezone = data?.window.timezone ?? "UTC";
  const instant = (value: string) => <time dateTime={value}>{formatAdminTime(value, timezone)}</time>;
  const channelName = (name: typeof adminDeliveryChannels[number] | "unknown") => t($ => $.deliveries.channels[name]);

  return <section className="space-y-5">
    <ObservationHeader title={t($ => $.deliveries.title)} description={t($ => $.deliveries.description)}>
      <AppLink href="/admin/alerts" className="inline-flex min-h-11 items-center text-body underline underline-offset-4">{t($ => $.alerts.back)}</AppLink>
    </ObservationHeader>
    {data && !query.isError && <div className="space-y-2 text-body">
      {data.invalidChannels.length > 0 && <p role="alert" className="font-medium text-destructive">{t($ => $.deliveries.invalid)} · {data.invalidChannels.map(channelName).join(" / ")}</p>}
      {data.channels.length === 0
        ? <p role="status">{t($ => $.deliveries.off)}</p>
        : <p>{t($ => $.deliveries.enabled)} · {data.channels.map(channelName).join(" / ")}</p>}
      {data.channels.includes("escalation") && data.escalationMinutes != null &&
        <p className="text-caption text-muted-foreground">{t($ => $.deliveries.escalationDelay, { minutes: data.escalationMinutes })}</p>}
    </div>}
    <ObservationFilters advanced params={nav.searchParams} fields={[
      { name: "status", label: t($ => $.alerts.status), options: adminDeliveryStatuses.map(value => ({ value, label: t($ => $.deliveries.statuses[value]) })) },
      { name: "channel", label: t($ => $.deliveries.channel), options: adminDeliveryChannels.map(value => ({ value, label: channelName(value) })) },
      { name: "alert_id", label: t($ => $.alerts.id) },
    ]} />
    <ObservationState pending={query.isPending} error={query.isError} quality={data?.dataQuality} empty={data?.items.length === 0}
      asOf={data?.asOf} timezone={timezone} retry={() => void query.refetch()}>
      {data && <ul className="divide-y rounded-md border border-surface-border">
        {data.items.map(row => <li key={row.id} className="grid min-w-0 gap-3 p-4 text-body [overflow-wrap:anywhere] md:grid-cols-3">
          <div className="min-w-0">
            <AppLink href={adminDetailHref(`/admin/alerts/${row.alertId}`, nav.pathname, nav.searchParams)} className={`inline-flex items-center font-medium underline underline-offset-4 ${adminTouchLinkClass}`}>
              {t($ => $.alerts.rules[row.rule])} · {t($ => $.deliveries.events[row.event])}
            </AppLink>
            <p className="text-caption text-muted-foreground">{t($ => $.alerts.severities[row.severity])} · {channelName(row.channel)}</p>
            {row.groupId && row.groupSize != null && <p className="text-caption">{t($ => $.deliveries.grouped, { size: row.groupSize })}</p>}
            <TechnicalDetails fields={[
              { label: t($ => $.deliveries.eventId), value: row.id },
              { label: t($ => $.alerts.id), value: row.alertId },
              { label: t($ => $.deliveries.groupId), value: row.groupId },
            ]} />
          </div>
          <div className="min-w-0 space-y-1">
            <Badge variant={row.status === "failed" ? "destructive" : "outline"}>{t($ => $.deliveries.statuses[row.status])}</Badge>
            <p className="text-caption">{t($ => $.deliveries.attempts)} · {row.attempts}</p>
            {row.errorCode && <p className="text-caption text-muted-foreground">{t($ => $.deliveries.errors[row.errorCode!])}</p>}
            {row.status === "queued" && !data.channels.includes(row.channel) && <p className="text-caption">{t($ => $.deliveries.paused)}</p>}
          </div>
          <div className="space-y-1 text-caption text-muted-foreground">
            <p>{t($ => $.deliveries.observed)} · {instant(row.observedAt)}</p>
            {row.finishedAt && <p>{t($ => $.deliveries.finished)} · {instant(row.finishedAt)}</p>}
            {row.status === "queued" && row.silencedUntil && <p>{t($ => $.settings.silences.until)} {instant(row.silencedUntil)}</p>}
            {!row.silencedUntil && row.scheduledAt && data.channels.includes(row.channel) && <p>{t($ => $.deliveries.scheduled)} · {instant(row.scheduledAt)}</p>}
            {!row.silencedUntil && row.retryAt && data.channels.includes(row.channel) && <p>{t($ => $.deliveries.retry)} · {instant(row.retryAt)}</p>}
          </div>
        </li>)}
      </ul>}
    </ObservationState>
    {data && !query.isError && <AdminListPagination cursor={data.nextCursor} asOf={data.asOf} refresh={() => void query.refetch()} />}
  </section>;
}
