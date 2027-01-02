"use client";
import type { ReactNode } from "react";
import { adminApiScope, useAdminAccess, useAdminCollaborationGate, useAdminSettings, type AdminSettings } from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../../i18n";
import { formatAdminTime } from "../executions/list-controls";
import { isAdminRefreshFailure, ObservationHeader, ObservationState, MetricRows } from "../observability/common";
import { AdminCollaborationGateControls, AdminControlPanel } from "../operations/control-panel";
export function AdminSettingsPage() {
  const { t } = useT("admin");
  const query = useAdminSettings();
  const data = query.data;
  const stale = query.isError && !!data && isAdminRefreshFailure(query.error);
  const flag = (value: boolean | null) => value === null ? t($ => $.observability.unknown) : value ? t($ => $.settings.enabled) : t($ => $.settings.disabled);
  const policy = data?.configuration.registrationPolicy;
  const policyLabel = policy === "self_service" ? t($ => $.users.registrationOpen) : policy === "disabled" ? t($ => $.users.registrationClosed) : t($ => $.observability.unknown);
  return <section className="max-w-4xl space-y-6"><ObservationHeader title={t($ => $.settings.title)} description={t($ => $.settings.description)} />
    <ObservationState stale={stale} pending={query.isPending} error={query.isError} quality={data?.dataQuality} asOf={data?.asOf} retry={() => void query.refetch()}>{data && <>
      <section className="space-y-5"><h2 className="text-body-lg font-semibold">{t($ => $.settings.configuration)}</h2><MetricRows layout="settings" rows={[
        { label: t($ => $.settings.authMode), value: data.configuration.authMode === "password" ? t($ => $.identity.password) : t($ => $.identity.unknown) }, { label: t($ => $.settings.registration), value: flag(data.configuration.registrationEnabled) }, { label: t($ => $.settings.registrationPolicy), value: policyLabel },
        { label: t($ => $.settings.managed), value: flag(data.configuration.managedInstallationsEnabled) }, { label: t($ => $.settings.workspaceCreation), value: flag(data.configuration.workspaceCreationEnabled) },
        { label: t($ => $.settings.collaborationMemory), value: data.configuration.collaborationMemoryMaxBytes ?? t($ => $.observability.unknown) }, { label: t($ => $.settings.source), value: data.configuration.source === "deployment" ? t($ => $.settings.deployment) : t($ => $.observability.unknown) },
      ]} /></section>
      <section className="space-y-5 border-t border-surface-border pt-6" aria-labelledby="alert-thresholds-title">
        <div className="space-y-1.5">
          <h2 id="alert-thresholds-title" className="text-body-lg font-semibold">{t($ => $.settings.timeouts)}</h2>
          {data.alertThresholds && <p className="text-caption text-muted-foreground">
            {t($ => $.settings.thresholds[data.alertThresholds!.source])}
          </p>}
        </div>
        <MetricRows layout="settings" rows={[
          { label: t($ => $.alerts.rules.queue_timeout), value: data.alertThresholds?.queueMinutes ?? data.configuration.queueTimeout?.minutes },
          { label: t($ => $.alerts.rules.run_timeout), value: data.alertThresholds?.runMinutes ?? data.configuration.runTimeout?.minutes },
          ...(data.alertThresholds?.offlineMinutes == null ? [] : [
            { label: t($ => $.alerts.rules.installation_offline), value: data.alertThresholds.offlineMinutes },
          ]),
        ]} />
        {data.aggregateNotificationsEnabled !== undefined && <p className="max-w-prose text-body text-muted-foreground">
          {data.aggregateNotificationsEnabled === true ? t($ => $.settings.thresholds.external) : t($ => $.settings.thresholds.monitorOnly)}
        </p>}
        {(data.configuration.queueTimeout?.invalid || data.configuration.runTimeout?.invalid) &&
          <p role="status" className="text-body">{t($ => $.settings.invalidTimeout)}</p>}
        {data.alertThresholds && <AlertThresholdControls organizationId={data.scope} thresholds={data.alertThresholds}
          stale={stale || data.dataQuality === "stale" || data.dataQuality === "unknown"} onRefresh={() => query.refetch()} />}
      </section>
      {data.alertSilences && <AlertSilences organizationId={data.scope} silences={data.alertSilences}
        stale={stale || data.dataQuality === "stale" || data.dataQuality === "unknown"} onRefresh={() => query.refetch()} />}
      <section className="space-y-5 border-t border-surface-border pt-6"><div className="space-y-1.5"><h2 className="text-body-lg font-semibold">{t($ => $.settings.retention)}</h2><p className="max-w-prose text-caption text-muted-foreground">{t($ => $.settings.retentionHint)}</p></div><MetricRows layout="settings" rows={[
        { label: t($ => $.settings.operationsDays), value: data.retention.confirmedOperationsDays }, { label: t($ => $.settings.alertsDays), value: data.retention.alertsDays }, { label: t($ => $.settings.auditDays), value: data.retention.auditDays },
      ]} /><p className="text-caption text-muted-foreground">{t($ => $.settings.deletionDisabled)}</p></section>
      <section className="space-y-5 border-t border-surface-border pt-6"><h2 className="text-body-lg font-semibold">{t($ => $.settings.refresh)}</h2><MetricRows layout="settings" rows={[{ label: t($ => $.settings.listSeconds), value: data.refreshIntervalsSeconds.list }, { label: t($ => $.settings.detailSeconds), value: data.refreshIntervalsSeconds.detail }]} /></section>
    </>}</ObservationState>
    <AdminCollaborationGateSection /></section>;
}

function AlertSilences({ organizationId, silences, stale, onRefresh }: {
  organizationId: string; silences: NonNullable<AdminSettings["alertSilences"]>; stale: boolean; onRefresh(): Promise<unknown>;
}) {
  const { t } = useT("admin");
  const { status, identity } = useAdminAccess();
  const scope = status === "ready" && identity?.organizationId === organizationId &&
    (identity.role === "super_admin" || identity.role === "ops_admin") && identity.allowedActions.includes("alerts.configure")
    ? { apiScope: adminApiScope(), userId: identity.userId, organizationId } : null;
  const targets = silences.filter(item => item.allowedActions.includes("alerts.configure")).map(item => {
    const end = item.silencedUntil !== null;
    const rule = t($ => $.alerts.rules[item.rule]);
    return {
      target: { action: "alert_silence" as const, id: organizationId, rule: item.rule, version: item.version, end },
      label: end ? t($ => $.settings.silences.end) : t($ => $.settings.silences.start),
      ariaLabel: end ? t($ => $.settings.silences.endRule, { rule }) : t($ => $.settings.silences.startRule, { rule }),
    };
  });
  const rows = (buttons?: ReadonlyMap<string, ReactNode>) => <ul className="divide-y divide-surface-border">
    {silences.map(item => <li key={item.rule} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-44 space-y-1 [overflow-wrap:anywhere]">
        <p className="text-body font-medium">{t($ => $.alerts.rules[item.rule])}</p>
        <p className="text-caption text-muted-foreground">{item.silencedUntil
          ? <>{t($ => $.settings.silences.until)} <time dateTime={item.silencedUntil}>{formatAdminTime(item.silencedUntil)}</time></>
          : t($ => $.settings.silences.inactive)}</p>
      </div>
      {buttons?.get(item.rule)}
    </li>)}
  </ul>;
  return <section className="space-y-3 border-t border-surface-border pt-6" aria-labelledby="alert-silences-title">
    <div className="space-y-1.5">
      <h2 id="alert-silences-title" className="text-body-lg font-semibold">{t($ => $.settings.silences.title)}</h2>
      <p className="max-w-prose text-caption text-muted-foreground">{t($ => $.settings.silences.hint)}</p>
    </div>
    {scope && targets.length > 0 ? <AdminControlPanel key={JSON.stringify(scope)} id={organizationId} scope={scope}
      targetName={identity?.organizationName ?? undefined} stale={stale} targets={targets} renderTargets={rows} onRefresh={onRefresh} /> : rows()}
  </section>;
}
function AlertThresholdControls({ organizationId, thresholds, stale, onRefresh }: {
  organizationId: string; thresholds: NonNullable<AdminSettings["alertThresholds"]>; stale: boolean; onRefresh(): Promise<unknown>;
}) {
  const { t } = useT("admin");
  const { status, identity } = useAdminAccess();
  if (status !== "ready" || !identity || identity.organizationId !== organizationId ||
      (identity.role !== "super_admin" && identity.role !== "ops_admin") ||
      !identity.allowedActions.includes("alerts.configure") || !thresholds.allowedActions.includes("alerts.configure")) return null;
  const scope = { apiScope: adminApiScope(), userId: identity.userId, organizationId };
  return <AdminControlPanel key={JSON.stringify(scope)} scope={scope} id={organizationId} stale={stale}
    targetName={identity.organizationName ?? t($ => $.audit.targetKinds.alertThresholds)}
    label={t($ => $.settings.thresholds.edit)} onRefresh={onRefresh}
    target={{ id: organizationId, action: "alert_thresholds", version: thresholds.version,
      queueMinutes: thresholds.queueMinutes, runMinutes: thresholds.runMinutes, offlineMinutes: thresholds.offlineMinutes }} />;
}

// Kept outside the deployment read so its refresh failures cannot unmount an
// open confirmation; a failed gate refresh keeps the last state and controls.
function AdminCollaborationGateSection() {
  const { t } = useT("admin");
  const query = useAdminCollaborationGate();
  const gate = query.data;
  // An older server has no gate route.
  if (gate === null) return null;
  const state = (open: boolean) => open ? t($ => $.settings.gate.open) : t($ => $.settings.gate.closed);
  return <section aria-labelledby="collaboration-gate-title" className="space-y-5 border-t border-surface-border pt-6">
    <div className="space-y-1.5"><h2 id="collaboration-gate-title" className="text-body-lg font-semibold">{t($ => $.settings.gate.title)}</h2><p className="max-w-prose text-caption text-muted-foreground">{t($ => $.settings.gate.hint)}</p></div>
    {!gate ? query.isError
      ? <div className="space-y-3"><p role="alert" className="text-body">{t($ => $.settings.gate.error)}</p><Button variant="outline" onClick={() => void query.refetch()}>{t($ => $.observability.refresh)}</Button></div>
      : <p role="status" className="text-body text-muted-foreground">{t($ => $.settings.gate.loading)}</p>
      : <>
        <MetricRows layout="settings" rows={[
          { label: t($ => $.settings.gate.creation), value: state(gate.creationEnabled) },
        ]} />
        {query.isError && <p role="alert" className="text-caption">{t($ => $.settings.gate.error)}</p>}
        <AdminCollaborationGateControls gate={gate} stale={query.isError} onRefresh={() => query.refetch()} />
      </>}
  </section>;
}
