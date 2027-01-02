"use client";
import { adminRelatedHref, useAdminInstallation, type AdminInstallationAxis } from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { Table, TableHeader, TableBody, TableHead, TableCell, TableRow } from "@multica/ui/components/ui/table";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { RelatedObjectBackLink, adminTouchLinkClass, formatAdminTime } from "../executions/list-controls";
import { InstallationTelemetry } from "./installation-telemetry";
import { InstallationMaintenance } from "./installation-maintenance";
import { InstallationAxis, InstallationReadState, InstallationRuntimeStatus } from "./installation-common";
import { AdminInstallationControls } from "../operations/control-panel";
import { TechnicalDetails, TechnicalId } from "../technical-details";
import { isAdminRefreshFailure } from "../observability/common";
import { InstallationIdentifier, InstallationName, RuntimeIdentity } from "./installation-identity";
export function AdminInstallationDetailPage({ id }: {
  id: string;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const timezone = nav.searchParams.get("timezone") ?? "UTC";
  const query = useAdminInstallation(id);
  const data = query.data;
  const item = data?.installation;
  const stale = !!item && query.isError && isAdminRefreshFailure(query.error);
  const bindings = new Map(data?.bindings.map(binding => [binding.id, binding]));
  const axes: [
    string,
    AdminInstallationAxis
  ][] = item ? [[t($ => $.installations.client), item.clientActivity], [t($ => $.installations.daemon), item.daemonReachability], [t($ => $.installations.readiness), item.executionReadiness]] : [];
  return <section className="space-y-7">
    <RelatedObjectBackLink directory="/admin/installations" />
    <InstallationReadState pending={query.isPending} error={query.isError && !stale} empty={false} retry={() => void query.refetch()}>{data && item && <>
      {stale && <p role="alert" className="text-body">{t($ => $.identity.stale)}</p>}
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="min-w-0 break-words text-title font-semibold"><InstallationName item={item} /></h1>
          <Button variant="outline" onClick={() => void query.refetch()}>{t($ => $.installations.refresh)}</Button>
        </div>
        <p className="break-words text-body text-muted-foreground">
          {item.responsibleUserId ? <AppLink className={`inline-block underline underline-offset-4 ${adminTouchLinkClass}`} href={adminRelatedHref(`/admin/users/${item.responsibleUserId}`, nav.pathname, nav.searchParams)}>
            {item.responsibleUserName || t($ => $.installations.owner)}
          </AppLink> : t($ => $.installations.unassigned)}
          {item.os && <> · {item.os}</>}{item.desktopVersion && <> · {t($ => $.installations.version)} {item.desktopVersion}</>}
        </p>
        <AppLink href={adminRelatedHref("/admin/tasks", nav.pathname, nav.searchParams, { installation_id: item.id })} className="inline-flex min-h-11 items-center text-body underline underline-offset-4">{t($ => $.installations.view_executions)}</AppLink>
        <InstallationIdentifier item={item} detail />
      </header>
      {!stale && item.maintenance && <InstallationMaintenance detail maintenance={item.maintenance} requestedAt={data.requestedAt} paused={query.isPaused} />}
      <AdminInstallationControls key={item.id} installation={item} stale={stale} onRefresh={() => query.refetch({ throwOnError: true })} />
      {!stale && <>
      <dl className="grid gap-5 md:grid-cols-3">{axes.map(([label, axis]) => <div key={String(label)} className="space-y-2">
        <dt className="text-caption text-muted-foreground">{String(label)}</dt>
        <dd>
          <InstallationAxis axis={axis} />
        </dd>
      </div>)}</dl>
      <p className="max-w-3xl text-body text-muted-foreground">{t($ => $.installations.readiness_notice)}</p>
      <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{[[t($ => $.installations.group), item.groups.join(", ")], [t($ => $.installations.lifecycle), item.lifecycle === "active" ? t($ => $.installations.active) : item.lifecycle === "retired" ? t($ => $.installations.retired) : t($ => $.installations.unknown_lifecycle)]].map(([label, value]) => <div key={label} className="min-w-0 space-y-1">
        <dt className="text-caption text-muted-foreground">{label}</dt>
        <dd className="break-all text-body">{value || t($ => $.installations.unknown)}</dd>
      </div>)}</dl>
      <InstallationTelemetry installation={item} />
      {data.detailsTruncated && <p role="status" className="text-body text-muted-foreground">{t($ => $.installations.truncated)}</p>}
      <section className="space-y-3">
        <h2 className="text-body-lg font-semibold">{t($ => $.installations.runtimes)} ({item.runtimeCount})</h2>{data.runtimes.length ? <div className="overflow-x-auto">
          <Table role="table" className="block w-full lg:table">
            <TableHeader className="sr-only lg:not-sr-only lg:table-header-group">
              <TableRow>
                <TableHead>{t($ => $.executions.runtime_name)}</TableHead>
                <TableHead>{t($ => $.installations.metadata)}</TableHead>
                <TableHead>{t($ => $.installations.provider)}</TableHead>
                <TableHead>{t($ => $.installations.runtime_status)}</TableHead>
                <TableHead>{t($ => $.installations.running)}</TableHead>
                <TableHead>{t($ => $.installations.last_seen)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody role="rowgroup" className="block lg:table-row-group">{data.runtimes.map(runtime => {
              const binding = runtime.bindingId ? bindings.get(runtime.bindingId) : undefined;
              const match = binding?.workspaceId === runtime.workspaceId && binding.principalUserId === runtime.principalUserId ? binding : null;
              return <TableRow role="row" key={runtime.id} className="grid grid-cols-2 gap-x-4 gap-y-3 py-4 lg:table-row lg:py-0">
              <TableCell className="col-span-2 block min-w-0 whitespace-normal lg:table-cell"><RuntimeIdentity runtime={runtime} userId={runtime.principalUserId} installationId={item.id} /></TableCell>
              <TableCell className="col-span-2 block min-w-0 break-words whitespace-normal lg:table-cell">
                <span className="mb-1 block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.installations.metadata)}</span>
                {match?.workspaceName || t($ => $.installations.no_name)}
                <p className="text-caption text-muted-foreground">{runtime.principalUserId ? match?.principalUserName || t($ => $.installations.no_name) : t($ => $.installations.no_owner)}</p>
              </TableCell>
              <TableCell className="block min-w-0 break-words whitespace-normal font-medium lg:table-cell">{runtime.provider || t($ => $.installations.unknown)}</TableCell>
              <TableCell className="block min-w-0 whitespace-normal lg:table-cell"><span className="mb-1 block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.installations.runtime_status)}</span><InstallationRuntimeStatus status={runtime.status} /></TableCell>
              <TableCell className="block min-w-0 whitespace-normal lg:table-cell"><span className="mb-1 block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.installations.running)}</span>{runtime.runningTasks ?? t($ => $.installations.unknown)}</TableCell>
              <TableCell className="block min-w-0 whitespace-normal lg:table-cell"><span className="mb-1 block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.installations.last_seen)}</span>{runtime.lastSeenAt ? <time dateTime={runtime.lastSeenAt}>{formatAdminTime(runtime.lastSeenAt, timezone)}</time> : t($ => $.installations.unknown)}</TableCell>
            </TableRow>;
            })}</TableBody>
          </Table>
        </div> : <p className="text-body text-muted-foreground">{item.runtimeCount ? t($ => $.installations.truncated) : t($ => $.installations.no_runtimes)}</p>}</section>
      <section className="space-y-3">
        <h2 className="text-body-lg font-semibold">{t($ => $.installations.bindings)}</h2>{data.bindings.length ? <ul className="divide-y divide-surface-border">{data.bindings.map(binding => <li key={binding.id} className="grid gap-2 py-3 text-body sm:grid-cols-2">
          <div className="min-w-0 break-words">{binding.workspaceName || t($ => $.installations.no_name)}
            <p className="text-caption text-muted-foreground">{binding.principalUserName || t($ => $.installations.no_name)}</p>
            <TechnicalDetails fields={[
              { label: t($ => $.installations.binding_id), value: binding.id },
              { label: t($ => $.installations.workspace), value: binding.workspaceId },
              { label: t($ => $.installations.principal), value: binding.principalUserId },
            ]} />
          </div>
          <div>{binding.state === "active" ? t($ => $.installations.active) : binding.state === "revoked" ? t($ => $.installations.revoked) : t($ => $.installations.states.unknown)}
            <p className="text-caption text-muted-foreground">{t($ => $.installations.authenticated)} <time dateTime={binding.authenticatedAt}>{formatAdminTime(binding.authenticatedAt, timezone)}</time></p>
          </div>
        </li>)}</ul> : <p className="text-body text-muted-foreground">{t($ => $.installations.no_bindings)}</p>}</section>
      <section className="space-y-3">
        <h2 className="text-body-lg font-semibold">{t($ => $.installations.users)}</h2>{data.users.length ? <ul className="space-y-3">{data.users.map(user => <li key={user.userId} className="flex flex-wrap justify-between gap-3 text-body">
          <div className="min-w-0">
            <AppLink href={adminRelatedHref(`/admin/users/${user.userId}`, nav.pathname, nav.searchParams)} className={`inline-block break-words underline underline-offset-4 ${adminTouchLinkClass}`}>{user.userName || t($ => $.installations.no_name)}</AppLink>
            <TechnicalId value={user.userId} label={t($ => $.installations.principal)} />
          </div>
          <time className="text-muted-foreground" dateTime={user.lastSeenAt}>{formatAdminTime(user.lastSeenAt, timezone)}</time>
        </li>)}</ul> : <p className="text-body text-muted-foreground">{t($ => $.installations.no_users)}</p>}</section>
      </>}
    </>}</InstallationReadState>{query.isError && data && <p className="text-caption text-muted-foreground">{t($ => $.installations.last_seen)}: <time dateTime={data.asOf}>{formatAdminTime(data.asOf, timezone)}</time>
    </p>}</section>;
}
