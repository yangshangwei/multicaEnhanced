"use client";
import { adminDetailHref, useAdminExecutions } from "@multica/core/admin";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@multica/ui/components/ui/table";
import { Badge } from "@multica/ui/components/ui/badge";
import { FAILURE_REASON_I18N_KEYS, failureReasonLabel } from "../../agents/components/tabs/task-failure";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { TechnicalId } from "../technical-details";
import { BatchCancellation } from "./batch-cancellation";
import { AdminExecutionFilters, AdminExecutionTabs, AdminListPagination, AdminListState, RelatedObjectBackLink, adminTouchLinkClass, formatAdminTime } from "./list-controls";
export function AdminExecutionListPage() {
  const { t } = useT("admin");
  const { t: agents } = useT("agents");
  const nav = useNavigation();
  function failureGroup(code: string) {
    const params = new URLSearchParams(nav.searchParams);
    params.delete("cursor");
    params.set("status", "failed");
    params.set("failure_code", code);
    return "/admin/tasks?" + params;
  }
  const query = useAdminExecutions(nav.searchParams);
  const data = query.data;
  return <section className="space-y-6">
    <RelatedObjectBackLink directory="/admin/tasks" />
    <header className="space-y-2">
      <h1 className="text-title font-semibold">{t($ => $.executions.title)}</h1>
      <p className="max-w-3xl text-body text-muted-foreground">{t($ => $.executions.description)}</p>
    </header>
    <AdminExecutionTabs />
    <AdminExecutionFilters />
    <BatchCancellation page={data} stale={query.isError} refresh={async () => (await query.refetch({ throwOnError: true })).data}>
    {selector =>
    <AdminListState loading={query.isPending} error={query.isError} empty={!data?.items.length} retry={() => void query.refetch()}>
      <Table role="table" className="block w-full lg:table">
        <TableHeader className="sr-only lg:not-sr-only lg:table-header-group">
          <TableRow>
            <TableHead>{t($ => $.executions.title_column)}</TableHead>
            <TableHead>{t($ => $.executions.status)}</TableHead>
            <TableHead>{t($ => $.executions.source)}</TableHead>
            <TableHead>{t($ => $.executions.attempt)}</TableHead>
            <TableHead>{t($ => $.executions.created)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="block lg:table-row-group">{data?.items.map(item => {
          const title = item.contentAccess && item.contentUrl && item.title?.trim();
          const source = item.source === "unknown"
            ? item.workspaceName ? t($ => $.identity.executionIn, { workspace: item.workspaceName }) : t($ => $.audit.targetKinds.task)
            : t($ => $.executions.sources[item.source]);
          const subject = title || item.issueIdentifier || item.agentName || item.runtimeName || source;
          const context = [title && item.issueIdentifier, subject === source && item.source === "unknown" ? null : item.workspaceName, item.agentName || item.runtimeName || item.provider, item.accountableUserName, item.executionInstallationName].filter(value => value && value !== subject);
          return <TableRow role="row" key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-3 lg:table-row lg:py-0">
            <TableCell className="block min-w-0 space-y-1 align-top whitespace-normal lg:table-cell">
              <div className="flex min-w-0 items-center gap-3">
                {selector?.(item)}
                <AppLink className={`block min-w-0 break-words text-body font-medium underline decoration-foreground/30 underline-offset-4 ${adminTouchLinkClass}`} href={adminDetailHref(`/admin/tasks/${item.id}`, nav.pathname, nav.searchParams)}>
                  {subject}
                </AppLink>
              </div>
              {context.length > 0 && <p className="break-words text-caption text-muted-foreground">{context.join(" · ")}</p>}
              {!item.contentAccess && (item.issueId || item.chatSessionId || item.source === "issue") && <p className="text-caption text-muted-foreground">{t($ => $.executions.restricted)}</p>}
              {item.status === "failed" && (item.failureCode && Object.hasOwn(FAILURE_REASON_I18N_KEYS, item.failureCode)
                ? <AppLink className={`inline-block text-caption underline ${adminTouchLinkClass}`} href={failureGroup(item.failureCode)}>{failureReasonLabel(item.failureCode, agents)}</AppLink>
                : <span className="text-caption text-muted-foreground">{t($ => $.executions.unknown_failure)}</span>)}
              <TechnicalId value={item.id} label={t($ => $.executions.id)} />
            </TableCell>
            <TableCell className="block max-w-32 align-top whitespace-normal lg:table-cell">
              <Badge variant="outline" className="h-auto max-w-full whitespace-normal">{t($ => $.executions.statuses[item.status])}</Badge>
            </TableCell>
            <TableCell className="block whitespace-normal lg:table-cell">{item.source === "unknown" ? t($ => $.identity.sourceMissing) : t($ => $.executions.sources[item.source])}</TableCell>
            <TableCell className="block whitespace-normal lg:table-cell"><span className="mr-1 text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.executions.attempt)}</span>{item.attempt}</TableCell>
            <TableCell className="col-span-2 block whitespace-normal lg:table-cell">
              <span className="mr-1 text-caption text-muted-foreground lg:hidden" aria-hidden="true">{t($ => $.executions.created)}</span>
              <time dateTime={item.createdAt}>{formatAdminTime(item.createdAt, nav.searchParams.get("timezone") ?? "UTC")}</time>
            </TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    </AdminListState>}
    </BatchCancellation>
    {data && !query.isError && <AdminListPagination cursor={data.nextCursor} asOf={data.asOf} refresh={() => void query.refetch()} notice={t($ => $.executions.live_notice)} />}
  </section>;
}
