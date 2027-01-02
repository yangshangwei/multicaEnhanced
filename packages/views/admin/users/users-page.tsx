"use client";

import type { FormEvent } from "react";
import { adminApiScope, adminDetailHref, adminRoles, normalizeAdminFilters, useAdminAccess, useAdminUsers, type AdminUserFilters } from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@multica/ui/components/ui/table";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { adminTouchLinkClass, formatAdminTime } from "../executions/list-controls";
import { AdminFilterSummary } from "../filter-summary";
import { TechnicalDetails } from "../technical-details";
import { adminSelectClass, useAdminFilterFeedback } from "../filter-feedback";

export function AdminUsersPage({ administrators = false }: { administrators?: boolean }) {
  const { t } = useT("admin");
  const navigation = useNavigation();
  const feedback = useAdminFilterFeedback(navigation.searchParams);
  const { identity } = useAdminAccess();
  const params = navigation.searchParams;
  const filters: AdminUserFilters = {
    q: params.get("q") || undefined,
    status: params.get("status") || undefined,
    role: params.get("role") || (administrators ? "administrators" : undefined),
    timeFrom: params.get("time_from") || undefined,
    timeTo: params.get("time_to") || undefined,
    cursor: params.get("cursor") || undefined,
    limit: 50,
    timezone: params.get("timezone") || undefined,
  };
  const query = useAdminUsers({ apiScope: adminApiScope(), userId: identity?.userId ?? "", organizationId: identity?.organizationId ?? null }, filters);
  const statuses = {
    active: t(($) => $.users.statusActive), disabled: t(($) => $.users.statusDisabled),
    setup_required: t(($) => $.users.statusSetup), password_change_required: t(($) => $.users.statusChange),
    unknown: t(($) => $.users.statusUnknown),
  };
  const roleOptions = adminRoles.map(value => ({ value, label: t($ => $.users.roles[value]) }));
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = normalizeAdminFilters(new FormData(event.currentTarget), { dateOnly: true });
    if (!feedback.validate(next, event.currentTarget, { maxWindowDays: null })) return;
    navigation.replace(`${navigation.pathname}${next.size ? `?${next}` : ""}`);
  }
  function page(cursor?: string) {
    const next = new URLSearchParams(params);
    if (cursor) next.set("cursor", cursor); else next.delete("cursor");
    navigation.push(`${navigation.pathname}?${next}`);
  }
  const timezone = filters.timezone || "UTC";
  const endDate = filters.timeTo ? new Date(new Date(filters.timeTo).getTime() - 1) : null;
  const inclusiveEnd = endDate && Number.isFinite(endDate.getTime()) ? endDate.toISOString().slice(0, 10) : "";
  const detailHref = (id: string) => adminDetailHref(`/admin/users/${id}`, navigation.pathname, params);
  const title = administrators ? t(($) => $.users.adminTitle) : t(($) => $.users.title);
  return (
    <section className="space-y-6" aria-labelledby="admin-users-title">
      <div className="space-y-2">
        <h1 id="admin-users-title" className="text-title font-semibold">{title}</h1>
        <p className="max-w-prose text-body text-muted-foreground">{t(($) => $.users.description)}</p>
      </div>
      <form key={params.toString()} onSubmit={filter} onReset={() => { feedback.reset(); navigation.replace(navigation.pathname); }} noValidate className="space-y-3">
        <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
          <label className="min-w-0 space-y-1 text-caption">{t(($) => $.users.search)}<Input name="q" defaultValue={filters.q} maxLength={128} {...feedback.fieldProps("q")} />{feedback.message("q")}</label>
          <label className="min-w-0 space-y-1 text-caption">{t(($) => $.users.status)}<select name="status" defaultValue={filters.status ?? ""} className={adminSelectClass}><option value="">{t(($) => $.users.allStates)}</option>{Object.entries(statuses).filter(([value]) => value !== "unknown").map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <div className="flex gap-2 self-end"><Button type="submit">{t(($) => $.users.filter)}</Button><Button type="reset" variant="ghost">{t(($) => $.executions.reset)}</Button></div>
        </div>
        <details open={["role", "time_from", "time_to", "timezone"].some(name => params.has(name)) || undefined}>
          <summary className="cursor-pointer text-body text-muted-foreground">{t(($) => $.executions.filters)}</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="min-w-0 space-y-1 text-caption">{t(($) => $.users.role)}<select name="role" defaultValue={filters.role ?? ""} className={adminSelectClass}><option value={administrators ? "administrators" : ""}>{t(($) => $.users.allRoles)}</option>{roleOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="min-w-0 space-y-1 text-caption">{t(($) => $.users.timeFrom)}<Input type="date" name="time_from" defaultValue={filters.timeFrom?.slice(0, 10)} {...feedback.fieldProps("time_from")} />{feedback.message("time_from")}</label>
            <label className="min-w-0 space-y-1 text-caption">{t(($) => $.users.timeTo)}<Input type="date" name="time_to" defaultValue={inclusiveEnd} {...feedback.fieldProps("time_to")} />{feedback.message("time_to")}</label>
            <label className="min-w-0 space-y-1 text-caption">{t(($) => $.executions.timezone)}<Input name="timezone" defaultValue={timezone} {...feedback.fieldProps("timezone")} />{feedback.message("timezone")}</label>
          </div>
          <p className="mt-2 text-caption text-muted-foreground">{t(($) => $.users.dateRangeHint)}</p>
        </details>
        <AdminFilterSummary params={params} fields={[
          { name: "q", label: t($ => $.users.search) },
          { name: "status", label: t($ => $.users.status), options: Object.entries(statuses).map(([value, label]) => ({ value, label })) },
          { name: "role", label: t($ => $.users.role), options: [...roleOptions, { value: "administrators", label: t($ => $.users.adminTitle) }] },
          { name: "time_from", label: t($ => $.users.timeFrom), displayValue: filters.timeFrom?.slice(0, 10) },
          { name: "time_to", label: t($ => $.users.timeTo), displayValue: inclusiveEnd },
          { name: "timezone", label: t($ => $.executions.timezone) },
        ]} />
      </form>
      {query.isPending ? <p role="status">{t(($) => $.state.loading)}</p> : query.isError ? (
        <div role="alert" className="space-y-3"><p>{t(($) => $.users.loadError)}</p><Button variant="outline" onClick={() => void query.refetch()}>{t(($) => $.users.retry)}</Button></div>
      ) : query.data ? <>
        <p className="text-caption text-muted-foreground">{t(($) => $.users.updated)}: <time dateTime={query.data.asOf}>{formatAdminTime(query.data.asOf, timezone)}</time></p>
        {query.data.items.length === 0 ? <p className="py-8 text-body text-muted-foreground">{query.data.dataQuality === "partial" ? t(($) => $.users.partial) : filters.q || filters.status || filters.role || filters.timeFrom || filters.timeTo ? t(($) => $.users.filteredEmpty) : t(($) => $.users.empty)}</p> : <>
          <div className="overflow-x-auto rounded-md border border-surface-border">
            <Table role="table" aria-label={title} className="block w-full text-left text-body lg:table">
              <TableHeader className="sr-only bg-muted/40 text-caption text-muted-foreground lg:not-sr-only lg:table-header-group">
                <TableRow>{[t($ => $.users.name), t($ => $.users.status), t($ => $.users.role), t($ => $.users.workspaces), t($ => $.users.created)].map(label => <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow>
              </TableHeader>
              <TableBody role="rowgroup" className="block lg:table-row-group">{query.data.items.map(user => {
                const platformRole = user.platformRole;
                const name = user.name.trim() || user.username || t($ => $.identity.unnamed);
                return <TableRow key={user.id} role="row" className="grid grid-cols-2 items-start gap-x-3 gap-y-1 py-3 lg:table-row lg:py-0">
                  <TableCell className="col-span-2 block min-w-0 whitespace-normal [overflow-wrap:anywhere] lg:table-cell lg:max-w-72">
                    <AppLink href={detailHref(user.id)} aria-describedby={`username-${user.id}`} className={`inline-flex min-w-11 items-center font-medium underline-offset-4 hover:underline focus-visible:outline-ring ${adminTouchLinkClass}`}>{name}</AppLink>
                    <p id={`username-${user.id}`} className="text-caption text-muted-foreground">{user.username || t($ => $.users.noUsername)}</p>
                    <TechnicalDetails summary={t($ => $.users.moreDetails)} fields={[{ label: t($ => $.users.id), value: user.id }]} />
                  </TableCell>
                  <TableCell className="block min-w-0 whitespace-normal lg:table-cell"><span aria-hidden="true" className="block text-caption text-muted-foreground lg:hidden">{t($ => $.users.status)}</span>{statuses[user.status]}</TableCell>
                  <TableCell className="block min-w-0 whitespace-normal lg:table-cell"><span aria-hidden="true" className="block text-caption text-muted-foreground lg:hidden">{t($ => $.users.role)}</span>{platformRole === null ? t($ => $.users.noRole) : platformRole === "unknown" ? t($ => $.identity.unknown) : t($ => $.users.roles[platformRole])}</TableCell>
                  <TableCell className="block min-w-0 tabular-nums lg:table-cell"><span aria-hidden="true" className="block text-caption text-muted-foreground lg:hidden">{t($ => $.users.workspaces)}</span>{user.workspaceCount}</TableCell>
                  <TableCell className="block min-w-0 whitespace-normal lg:table-cell"><span aria-hidden="true" className="block text-caption text-muted-foreground lg:hidden">{t($ => $.users.created)}</span><time dateTime={user.createdAt}>{formatAdminTime(user.createdAt, timezone)}</time></TableCell>
                </TableRow>;
              })}</TableBody>
            </Table>
          </div>
        </>}
        {query.data.dataQuality === "partial" && query.data.items.length > 0 && <p role="status" className="text-body text-muted-foreground">{t(($) => $.users.partial)}</p>}
        <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" disabled={query.isFetching} onClick={() => filters.cursor ? page() : void query.refetch()}>{t(($) => $.executions.refresh)}</Button><Button variant="outline" disabled={!filters.cursor} onClick={() => page()}>{t(($) => $.users.first)}</Button><Button variant="outline" disabled={!query.data.nextCursor} onClick={() => page(query.data.nextCursor ?? undefined)}>{t(($) => $.users.next)}</Button></div>
        <p className="text-caption text-muted-foreground">{query.data.registration.enabled ? t(($) => $.users.registrationOpen) : t(($) => $.users.registrationClosed)} {t(($) => $.users.noApproval)}</p>
      </> : null}
    </section>
  );
}
