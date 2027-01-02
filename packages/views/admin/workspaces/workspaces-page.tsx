"use client";
import { useAdminWorkspaces, adminRelatedHref } from "@multica/core/admin";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@multica/ui/components/ui/table";
import { TechnicalDetails } from "../technical-details";
import { useT } from "../../i18n";
import { AppLink } from "../../navigation";
import { AdminListPagination, formatAdminTime } from "../executions/list-controls";
import { ObservationFilters, ObservationHeader, ObservationState, useObservationParams } from "../observability/common";
export function AdminWorkspacesPage() {
  const { t } = useT("admin");
  const params = useObservationParams();
  const query = useAdminWorkspaces(params);
  const data = query.data;
  const context = new URLSearchParams(params);
  if (data) context.set("timezone", data.window.timezone);
  return <section className="space-y-6"><ObservationHeader title={t($ => $.workspaces.title)} description={t($ => $.workspaces.description)}><AppLink href="/admin/users" className="inline-flex min-h-11 min-w-11 items-center text-body underline underline-offset-4">{t($ => $.workspaces.accounts)}</AppLink></ObservationHeader>
    <ObservationFilters params={params} fields={[{ name: "q", label: t($ => $.observability.search) }]} />
    <ObservationState pending={query.isPending} error={query.isError} quality={data?.dataQuality} asOf={data?.asOf} timezone={data?.window.timezone} empty={data?.items.length === 0} retry={() => void query.refetch()}>
      {data && <Table role="table" aria-label={t($ => $.workspaces.title)} className="block w-full text-body lg:table">
        <TableHeader className="sr-only bg-muted/40 lg:not-sr-only lg:table-header-group">
          <TableRow>{[t($ => $.workspaces.name), t($ => $.workspaces.members), t($ => $.workspaces.executions), t($ => $.workspaces.created)].map(label =>
            <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="block lg:table-row-group">
          {data.items.map(workspace => {
            const technicalSlug = /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i.test(workspace.slug);
            return <TableRow key={workspace.id} role="row" className="grid grid-cols-2 items-start gap-x-2 py-3 lg:table-row lg:py-0">
            <TableCell className="col-span-2 block min-w-0 whitespace-normal [overflow-wrap:anywhere] lg:table-cell lg:max-w-72">
              <p className="font-medium">{workspace.name.trim() || t($ => $.identity.unnamed)}</p>
              {workspace.slug && !technicalSlug && <p className="text-caption text-muted-foreground">{workspace.slug}</p>}
              <TechnicalDetails summary={t($ => $.workspaces.details)} fields={[
                { label: t($ => $.workspaces.id), value: workspace.id },
                { label: t($ => $.identity.workspaceSlug), value: technicalSlug ? workspace.slug : null },
              ]} />
            </TableCell>
            <TableCell className="block min-w-0 tabular-nums lg:table-cell">
              <span className="block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.workspaces.members)}</span>{workspace.memberCount}
            </TableCell>
            <TableCell className="block min-w-0 whitespace-normal tabular-nums lg:table-cell">
              <span className="block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.workspaces.executions)}</span>
              <p>{workspace.executionCount}</p>
              <AppLink href={adminRelatedHref("/admin/tasks", "/admin/workspaces", context, {
                workspace_id: workspace.id, time_basis: "created", time_from: data.window.timeFrom, time_to: data.window.timeTo,
              })} className="inline-flex min-h-11 items-center text-caption underline underline-offset-4">{t($ => $.workspaces.openExecutions)}</AppLink>
            </TableCell>
            <TableCell className="col-span-2 block min-w-0 whitespace-normal lg:table-cell">
              <span className="block text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.workspaces.created)}</span>
              <time dateTime={workspace.createdAt}>{formatAdminTime(workspace.createdAt, data.window.timezone)}</time>
            </TableCell>
            </TableRow>;
          })}
        </TableBody>
      </Table>}
    </ObservationState>
    {data && !query.isError && <AdminListPagination cursor={data.nextCursor} asOf={data.asOf} params={params} refresh={() => void query.refetch()} />}
  </section>;
}
