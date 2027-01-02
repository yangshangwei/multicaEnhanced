"use client";
import { adminRelatedHref, adminReturnHref, useAdminExecution } from "@multica/core/admin";
import type { AdminExecution } from "@multica/core/admin";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { TechnicalDetails } from "../technical-details";
import { failureReasonLabel, FAILURE_REASON_I18N_KEYS } from "../../agents/components/tabs/task-failure";
import { isAdminRefreshFailure } from "../observability/common";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { AdminListState, RelatedObjectBackLink, adminTouchLinkClass, formatAdminTime } from "./list-controls";
import { AdminExecutionControls } from "../operations/control-panel";
import styles from "../admin-visual.module.css";

function executionStatusClass(status: AdminExecution["status"]) {
  switch (status) {
    case "completed": return styles.statusSuccess;
    case "failed": return styles.statusDanger;
    case "deferred":
    case "waiting_local_directory": return styles.statusWarning;
    case "preparing":
    case "dispatched":
    case "running": return styles.statusInfo;
    default: return styles.statusNeutral;
  }
}

export function AdminExecutionDetailPage({ id }: {
  id: string;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const query = useAdminExecution(id);
  const task = query.data;
  const { t: agents } = useT("agents");
  const stale = !!task && query.isError && isAdminRefreshFailure(query.error);
  const returnHref = adminReturnHref(nav.searchParams, "/admin/tasks");
  const listParams = new URL(returnHref, "https://admin.invalid").searchParams;
  const timezone = nav.searchParams.get("timezone") ?? listParams.get("timezone") ?? "UTC";
  const lineageParams = new URLSearchParams({ timezone, return_to: returnHref });
  const failure = task?.failureCode && Object.hasOwn(FAILURE_REASON_I18N_KEYS, task.failureCode)
    ? failureReasonLabel(task.failureCode, agents) : t($ => $.executions.unknown_failure);
  // Issues are indexed by creation. A much later attempt may lie outside
  // their creation window, so use the observed issue date for this lookup.
  const issueParams: Record<string, string> = {};
  if (task?.issueId) {
    issueParams.issue_id = task.issueId;
    issueParams.workspace_id = task.workspaceId;
    if (task.issueCreatedAt) {
      issueParams.time_from = task.issueCreatedAt;
      const end = Date.parse(task.issueCreatedAt) + 31 * 86_400_000;
      if (end <= Date.now()) issueParams.time_to = new Date(end).toISOString();
    }
  }
  const title = !stale && task?.contentAccess && task.contentUrl && task.title?.trim();
  const timeline = task ? [[t($ => $.executions.created), task.createdAt], [t($ => $.executions.dispatched), task.dispatchedAt], [t($ => $.executions.started), task.startedAt], [t($ => $.executions.completed), task.completedAt]] : [];
  const relations = task ? [
    { label: t($ => $.executions.parent), link: t($ => $.executions.open_parent), id: task.parentTaskId },
    { label: t($ => $.executions.retry_of), link: t($ => $.executions.open_retry), id: task.retryOfTaskId },
    { label: t($ => $.executions.rerun_of), link: t($ => $.executions.open_rerun), id: task.rerunOfTaskId },
  ] : [];
  return <section className="space-y-7">
    <RelatedObjectBackLink directory="/admin/tasks" />
    <AdminListState loading={query.isPending} error={query.isError && !stale} empty={false} retry={() => void query.refetch()}>{task && <>
      {stale && <p role="alert" className="text-body">{t($ => $.identity.stale)}</p>}
      <header className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-title font-semibold">{t($ => $.executions.details)}</h1>
          <Button variant="outline" onClick={() => void query.refetch()}>{t($ => $.executions.refresh)}</Button>
        </div>
        <div className="space-y-4">
          {title && <p className="max-w-3xl break-words text-title font-semibold">{title}</p>}
          {task.issueId && <AppLink className={`inline-block break-words text-body font-medium underline underline-offset-4 ${adminTouchLinkClass}`} href={adminRelatedHref("/admin/issues", nav.pathname, nav.searchParams, issueParams)}>
            {task.issueIdentifier || t($ => $.executions.open_issue)}
          </AppLink>}
          {!task.contentAccess && (task.issueId || task.chatSessionId || task.source === "chat") && <p className="text-caption text-muted-foreground">{t($ => $.executions.restricted)}</p>}
          {task.status === "failed" && <p className="text-body">{t($ => $.executions.failure_reason)} · {failure}</p>}
          {!stale && task.followup && <AppLink className={`inline-block text-body underline underline-offset-4 ${adminTouchLinkClass}`}
            href={`/admin/tasks/${task.followup.id}?${lineageParams}`}>
            {task.followup.kind === "retry" ? t($ => $.executions.latestRetry) : t($ => $.executions.latestRerun)} · {t($ => $.executions.statuses[task.followup!.status])}
          </AppLink>}
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            <div className="space-y-1">
              <dt className="text-caption text-muted-foreground">{t($ => $.executions.status)}</dt>
              <dd><Badge variant="outline" className={`${styles.statusBadge} ${executionStatusClass(task.status)}`}>{t($ => $.executions.statuses[task.status])}</Badge></dd>
            </div>
            <div className="space-y-1">
              <dt className="text-caption text-muted-foreground">{t($ => $.executions.source)}</dt>
              <dd className="text-body font-medium">{t($ => $.executions.sources[task.source])}</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-caption text-muted-foreground">{t($ => $.executions.attempt)}</dt>
              <dd className="text-body font-medium tabular-nums">{task.attempt}</dd>
            </div>
            {[
              [t($ => $.executions.workspace_name), task.workspaceName],
              [t($ => $.executions.agent_name), !stale && task.agentName],
              [t($ => $.executions.operator), task.accountableUserName],
              [t($ => $.executions.runtime_name), [!stale && task.runtimeName, task.provider].filter(Boolean).join(" · ")],
            ].map(([label, value]) => value && <div key={String(label)} className="min-w-0 space-y-1">
              <dt className="text-caption text-muted-foreground">{label}</dt>
              <dd className="break-words text-body font-medium">{value}</dd>
            </div>)}
            {task.executionInstallationId && <div className="min-w-0 space-y-1">
              <dt className="text-caption text-muted-foreground">{t($ => $.executions.target)}</dt>
              <dd><AppLink className={`inline-block break-words text-body underline underline-offset-4 ${adminTouchLinkClass}`}
                href={adminRelatedHref(`/admin/installations/${task.executionInstallationId}`, nav.pathname, nav.searchParams)}>
                {task.executionInstallationName || t($ => $.installations.details)}
              </AppLink></dd>
            </div>}
          </dl>
        </div>
      </header>
      <AdminExecutionControls key={task.id} execution={task} stale={stale} onRefresh={() => query.refetch({ throwOnError: true })} />
      <div className="grid gap-7 lg:grid-cols-2">
        <section className={`${styles.detailSection} space-y-4`}>
          <h2 className="text-body-lg font-semibold">{t($ => $.executions.time_records)}</h2>
          <dl className="grid gap-4 sm:grid-cols-2">{timeline.map(([label, value]) => <div key={label} className="min-w-0 space-y-1">
            <dt className="text-caption text-muted-foreground">{label}</dt>
            <dd className="break-words text-body">{value ? <time dateTime={value}>{formatAdminTime(value, timezone)}</time> : t($ => $.executions.unknown)}</dd>
          </div>)}</dl>
        </section>
        <section className={`${styles.detailSection} space-y-4`}>
          <h2 className="text-body-lg font-semibold">{t($ => $.executions.usage)}</h2>{task.usage ? <dl className="grid grid-cols-2 gap-4">{[[t($ => $.executions.input_tokens), task.usage.inputTokens], [t($ => $.executions.output_tokens), task.usage.outputTokens], [t($ => $.executions.cache_read), task.usage.cacheReadTokens], [t($ => $.executions.cache_write), task.usage.cacheWriteTokens]].map(([label, value]) => <div key={label} className="min-w-0 space-y-1">
            <dt className="text-caption text-muted-foreground">{label}</dt>
            <dd className="break-words text-body-lg font-semibold tabular-nums">{value?.toLocaleString()}</dd>
          </div>)}</dl> : <p className="text-body text-muted-foreground">{t($ => $.executions.usage_missing)}</p>}</section>
      </div>
      {relations.some(relation => relation.id) && <section className={`${styles.detailSection} space-y-4`}>
        <h2 className="text-body-lg font-semibold">{t($ => $.executions.lineage)}</h2>
        <div className="flex flex-wrap gap-x-6 gap-y-2">{relations.map(relation => relation.id &&
          <AppLink key={relation.label} href={`/admin/tasks/${relation.id}?${lineageParams}`} className={`inline-block underline underline-offset-4 ${adminTouchLinkClass}`}>{relation.link}</AppLink>
        )}</div>
      </section>}
      <TechnicalDetails summary={t($ => $.executions.technical_details)} fields={[
        { label: t($ => $.executions.id), value: task.id, copyLabel: t($ => $.executions.copy_id), copiedLabel: t($ => $.executions.copied_id), failedLabel: t($ => $.executions.copy_failed) },
        { label: t($ => $.executions.workspace), value: task.workspaceId },
        { label: t($ => $.executions.issue), value: task.issueId },
        { label: t($ => $.executions.agent), value: task.agentId },
        { label: t($ => $.executions.runtime), value: task.runtimeId },
        { label: t($ => $.executions.user), value: task.accountableUserId },
        { label: t($ => $.executions.submitted), value: task.submittedInstallationId },
        { label: t($ => $.executions.target), value: task.executionInstallationId },
        ...relations.map(({ label, id }) => ({ label, value: id })),
        { label: t($ => $.executions.provider), value: task.provider },
        { label: t($ => $.executions.model), value: task.model },
        { label: t($ => $.executions.failure), value: task.failureCode },
      ]} />
      <section className={`${styles.detailSection} space-y-3`}>
        <h2 className="text-body-lg font-semibold">{t($ => $.executions.original_content)}</h2>
        <p className="max-w-3xl text-body text-muted-foreground">{t($ => $.executions.content_restricted)}</p>{!stale && task.contentAccess && task.contentUrl && <AppLink className="inline-flex min-h-11 items-center text-body underline underline-offset-4" href={task.contentUrl}>{t($ => $.executions.open_content)}</AppLink>}</section>
    </>}</AdminListState>
  </section>;
}
