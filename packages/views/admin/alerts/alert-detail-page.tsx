"use client";
import { adminAlertActions, adminRelatedHref, adminReturnHref, canControlAlert, canManageAdminAlerts, useAdminAlert, useAdminObservationScope, type AdminAlert } from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { formatAdminTime } from "../executions/list-controls";
import { isAdminRefreshFailure, ObservationHeader, ObservationState } from "../observability/common";
import { AdminControlPanel } from "../operations/control-panel";
import { TechnicalDetails } from "../technical-details";
import { AlertSubject } from "./alert-subject";

function AlertControls({ alert, stale, refresh }: { alert: AdminAlert; stale: boolean; refresh(): Promise<unknown> }) {
  const { t } = useT("admin");
  const { scope, identity, enabled } = useAdminObservationScope();
  if (!enabled || !identity || !canManageAdminAlerts(identity.role)) return null;
  const targets = adminAlertActions.filter(action => canControlAlert(identity.role, alert, action)).map(action => ({
    target: { id: alert.id, action: "alert" as const, alertAction: action, version: alert.version, requiresResolution: alert.rule === "execution_failed" },
    label: t($ => $.alerts[action]),
  }));
  const name = [t($ => $.alerts.rules[alert.rule]), alert.subjectName, alert.subjectWorkspaceName].filter(Boolean).join(" · ");
  return <AdminControlPanel key={JSON.stringify([scope, alert.id])} id={alert.id} scope={scope} targets={targets} targetName={name} stale={stale} onRefresh={refresh} />;
}

export function AdminAlertDetailPage({ id }: { id: string }) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const query = useAdminAlert(id);
  const alert = query.data;
  const stale = !!alert && query.isError && isAdminRefreshFailure(query.error);
  const resolution = alert?.resolutionCode;
  const timezone = nav.searchParams.get("timezone") ?? "UTC";
  const back = adminReturnHref(nav.searchParams, "/admin/alerts");
  const related = (path: string, filters?: Record<string, string>) => adminRelatedHref(path, `/admin/alerts/${id}`, nav.searchParams, filters);
  const subjectHref = !alert || alert.subjectKind === "unknown" || resolution === "task_removed" ? null
    : alert.subjectKind === "agent" ? related("/admin/tasks", { agent_id: alert.subjectId, time_basis: "finished" })
    : related(`/admin/${alert.subjectKind === "installation" ? "installations" : "tasks"}/${alert.subjectId}`);
  const consecutive = alert?.rule === "consecutive_failures";
  const instant = (value: string | null) => value ? <time dateTime={value}>{formatAdminTime(value, timezone)}</time> : t($ => $.observability.unknown);
  const review = alert?.rule === "execution_failed" ? t($ => $.alerts.reviewFailure) : alert?.rule === "installation_unreachable"
    ? t($ => $.alerts.reviewDevice) : alert?.rule === "queue_timeout" ? t($ => $.alerts.reviewQueue)
    : alert?.rule === "run_timeout" ? t($ => $.alerts.reviewRun) : null;
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center gap-x-5">
      <AppLink href={back} className="inline-flex min-h-11 items-center text-body underline underline-offset-4">
        {back.split("?")[0] === "/admin/operations" ? t($ => $.operationInbox.back)
          : back.split("?")[0] === "/admin/alert-deliveries" ? t($ => $.deliveries.back) : t($ => $.alerts.back)}
      </AppLink>
      {alert && back.split("?")[0] !== "/admin/alert-deliveries" && <AppLink href={`/admin/alert-deliveries?${new URLSearchParams({ alert_id: alert.id, timezone })}`} className="inline-flex min-h-11 items-center text-body underline underline-offset-4">{t($ => $.deliveries.title)}</AppLink>}
    </div>
    <ObservationHeader title={t($ => $.alerts.detail)} description={t($ => $.alerts.description)} />
    <ObservationState pending={query.isPending} error={query.isError} stale={stale} retry={() => void query.refetch()}>{alert && <>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-body-lg font-semibold">{t($ => $.alerts.rules[alert.rule])}</h2>
          {!stale && <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t($ => $.observability.refresh)}</Button>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 text-body [overflow-wrap:anywhere]">
          <span className="text-caption text-muted-foreground">{t($ => $.alerts.subject)}</span>
          {subjectHref ? <AppLink href={subjectHref} className="inline-flex min-h-11 min-w-0 items-center underline underline-offset-4"><AlertSubject alert={alert} /></AppLink>
            : <AlertSubject alert={alert} />}
          {alert.relatedTaskId && <AppLink href={related(`/admin/tasks/${alert.relatedTaskId}`)} className="inline-flex min-h-11 items-center underline underline-offset-4">
            {consecutive ? t($ => $.alerts.linkedSuccess) : t($ => $.alerts.linkedRetry)}
          </AppLink>}
        </div>
        {consecutive && <>
          <p className="max-w-prose text-body text-muted-foreground">{t($ => $.alerts.reviewConsecutive)}</p>
          {alert.failureTaskIds && <div className="flex flex-wrap items-center gap-x-4 text-body">
            <span className="text-caption text-muted-foreground">{t($ => $.alerts.triggeringFailures)}</span>
            {alert.failureTaskIds.map((taskId, index) => <AppLink key={taskId} href={related(`/admin/tasks/${taskId}`)} className="inline-flex min-h-11 items-center underline underline-offset-4">
              {t($ => $.alerts.failedExecution, { number: index + 1 })}
            </AppLink>)}
          </div>}
        </>}
        {review && (alert.status === "open" || alert.status === "acknowledged") && <p className="max-w-prose text-body text-muted-foreground">{review}</p>}
      </div>
      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-3">{[
        [t($ => $.alerts.status), t($ => $.alerts.statuses[alert.status])], [t($ => $.alerts.severity), t($ => $.alerts.severities[alert.severity])],
        [t($ => $.alerts.condition), alert.rule === "execution_failed" ? t($ => $.alerts.failureRecord) : alert.conditionActive === null ? t($ => $.observability.unknown) : alert.conditionActive ? t($ => $.alerts.active) : t($ => $.alerts.recovered)],
        [t($ => $.alerts.assignee), alert.assigneeId ? alert.assigneeName || t($ => $.identity.missing) : t($ => $.alerts.unassigned)],
        [t($ => $.alerts.occurrences), alert.occurrenceCount], [t($ => $.alerts.lastSeen), instant(alert.lastSeenAt)],
      ].map(([label, value]) => <div key={String(label)} className="min-w-0 space-y-1"><dt className="text-caption text-muted-foreground">{label}</dt><dd className="text-body [overflow-wrap:anywhere]">{value}</dd></div>)}</dl>
      <AlertControls alert={alert} stale={stale} refresh={() => query.refetch({ throwOnError: true })} />
      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-3">{[
        [t($ => $.alerts.firstSeen), instant(alert.firstSeenAt)], [t($ => $.alerts.acknowledgedAt), instant(alert.acknowledgedAt)],
        [t($ => $.alerts.resolvedAt), instant(alert.resolvedAt)], [t($ => $.alerts.closedAt), instant(alert.closedAt)],
        [t($ => $.alerts.resolution), resolution ? t($ => $.alerts.resolutions[resolution]) : t($ => $.observability.unknown)],
      ].map(([label, value]) => <div key={String(label)} className="min-w-0 space-y-1"><dt className="text-caption text-muted-foreground">{label}</dt><dd className="text-body [overflow-wrap:anywhere]">{value}</dd></div>)}</dl>
      {alert.rule === "execution_failed" && <p className="max-w-prose text-caption text-muted-foreground">{t($ => $.alerts.failureRecordHint)}</p>}
      <TechnicalDetails fields={[
        { label: t($ => $.alerts.id), value: alert.id }, { label: t($ => $.alerts.subjectId), value: alert.subjectId },
        { label: t($ => $.alerts.assigneeId), value: alert.assigneeId },
        { label: consecutive ? t($ => $.alerts.successfulExecutionId) : t($ => $.alerts.relatedTask), value: alert.relatedTaskId },
        { label: t($ => $.alerts.version), value: alert.version },
      ]} />
    </>}</ObservationState>
  </section>;
}
