"use client";
import { adminRelatedHref, useAdminIssues } from "@multica/core/admin";
import { STATUS_ORDER } from "@multica/core/issues/config/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@multica/ui/components/ui/table";
import { useT } from "../../i18n";
import { useStatusCategoryLabel } from "../../issues/utils/status-label";
import { AppLink, useNavigation } from "../../navigation";
import { TechnicalDetails } from "../technical-details";
import { AdminExecutionFilters, AdminExecutionTabs, AdminListPagination, AdminListState, RelatedObjectBackLink, adminTouchLinkClass, formatAdminTime } from "../executions/list-controls";

export function AdminIssueListPage() {
  const { t } = useT("admin");
  const categoryLabel = useStatusCategoryLabel("");
  const nav = useNavigation();
  const query = useAdminIssues(nav.searchParams);
  const data = query.data;
  return <section className="space-y-6">
    <RelatedObjectBackLink directory="/admin/issues" />
    <header className="space-y-2">
      <h1 className="text-title font-semibold">{t($ => $.executions.issues)}</h1>
      <p className="text-body text-muted-foreground">{t($ => $.executions.business_description)}</p>
    </header>
    <AdminExecutionTabs />
    <AdminExecutionFilters issueStatuses={STATUS_ORDER.map(value => ({ value, label: categoryLabel(value) }))} />
    <AdminListState loading={query.isPending} error={query.isError} empty={!data?.items.length} issues retry={() => void query.refetch()}>
      <Table role="table" className="block w-full md:table">
        <TableHeader className="sr-only md:not-sr-only md:table-header-group">
          <TableRow>
            <TableHead>{t($ => $.executions.title_column)}</TableHead>
            <TableHead>{t($ => $.executions.status)}</TableHead>
            <TableHead>{t($ => $.executions.count)}</TableHead>
            <TableHead>{t($ => $.executions.created)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="block md:table-row-group">{data?.items.map(item => {
          const permitted = item.contentAccess && item.contentUrl;
          const title = permitted && item.title?.trim();
          const filters = { issue_id: item.id, workspace_id: item.workspaceId, ...(data.timeFrom && { time_from: data.timeFrom }), ...(data.timeTo && { time_to: data.timeTo }) };
          return <TableRow role="row" key={item.id} className="grid grid-cols-2 gap-x-4 gap-y-1 py-3 md:table-row md:py-0">
            <TableCell className="col-span-2 block min-w-0 space-y-1 align-top whitespace-normal md:table-cell">
              <p className="break-words text-body font-medium">{permitted ? <AppLink href={permitted} className={`inline-block underline decoration-foreground/30 underline-offset-4 ${adminTouchLinkClass}`}>{title || item.identifier}</AppLink> : item.identifier}</p>
              <p className="break-words text-caption text-muted-foreground">{[title && item.identifier, item.workspaceName, !permitted && t($ => $.executions.restricted)].filter(Boolean).join(" · ")}</p>
              <TechnicalDetails fields={[
                { label: t($ => $.executions.issue), value: item.id },
                { label: t($ => $.executions.workspace), value: item.workspaceId },
                { label: t($ => $.executions.status), value: item.status },
              ]} />
            </TableCell>
            <TableCell className="block break-words align-top whitespace-normal md:table-cell">{categoryLabel(item.status) || item.statusName || t($ => $.executions.unknown_status)}</TableCell>
            <TableCell className="block align-top whitespace-normal md:table-cell">
              <span className="mr-1 text-caption text-muted-foreground md:hidden" aria-hidden="true">{t($ => $.executions.count)}</span>
              <AppLink className={`inline-block underline underline-offset-4 ${adminTouchLinkClass}`} href={adminRelatedHref("/admin/tasks", "/admin/issues", nav.searchParams, filters)}>{item.executionCount}</AppLink>
            </TableCell>
            <TableCell className="col-span-2 block whitespace-normal md:table-cell">
              <span className="mr-1 text-caption text-muted-foreground md:hidden" aria-hidden="true">{t($ => $.executions.created)}</span>
              <time dateTime={item.createdAt}>{formatAdminTime(item.createdAt, nav.searchParams.get("timezone") ?? "UTC")}</time>
            </TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    </AdminListState>
    {data && !query.isError && <AdminListPagination cursor={data.nextCursor} asOf={data.asOf} refresh={() => void query.refetch()} />}
  </section>;
}
