"use client";

import {
  adminDetailHref, adminReturnHref, inboxCategories, inboxProgress,
  useAdminInbox, useAdminObservationScope, type AdminInboxItem,
} from "@multica/core/admin";
import { Badge } from "@multica/ui/components/ui/badge";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { auditActionCodes, auditCodeEntry, auditResultCodes, auditTargetKinds } from "../audit/audit-code-labels";
import { AdminListPagination, formatAdminTime } from "../executions/list-controls";
import { isAdminRefreshFailure, ObservationFilters, ObservationHeader, ObservationState } from "../observability/common";
import { TechnicalDetails } from "../technical-details";
import { AdminControlPanel } from "./control-panel";
import styles from "../admin-visual.module.css";

const list = "/admin/operations";
const link = "inline-flex min-h-11 items-center text-body underline underline-offset-4";
function auditLink(row: AdminInboxItem, timezone: string, history = false) {
  const params = new URLSearchParams(history ? { target_kind: "operation", target_id: row.id, timezone } : { operation_id: row.id, timezone });
  // Anchor older operations to the evidence, not the day someone opens the link.
  const at = Date.parse(history && row.reviewedAt ? row.reviewedAt : row.acceptedAt);
  const day = 86_400_000;
  const start = history ? at - 88 * day : at - 300_000;
  const end = start + 89 * day;
  params.set("time_from", new Date(start).toISOString());
  if (end < Date.now()) params.set("time_to", new Date(end).toISOString());
  return `/admin/audit?${params}`;
}

function InboxRow({ row, detail = false, showNote = false }: { row: AdminInboxItem; detail?: boolean; showNote?: boolean }) {
  const { t } = useT("admin");
  const { searchParams } = useNavigation();
  const timezone = searchParams.get("timezone") || "UTC";
  const time = (at: string) => <time dateTime={at}>{formatAdminTime(at, timezone)}</time>;
  const action = auditCodeEntry(auditActionCodes, row.kind);
  const target = auditCodeEntry(auditTargetKinds, row.targetKind);
  const targetPath = row.targetKind === "task" ? "tasks" : row.targetKind === "user" ? "users"
    : row.targetKind === "alert" ? "alerts" : row.targetKind === "installation" ? "installations" : null;
  const result = auditCodeEntry(auditResultCodes, row.resultCode);
  const tone = row.category === "failed" || row.category === "overdue" ? styles.statusDanger
    : row.category === "confirmed" ? styles.statusSuccess : styles.statusWarning;
  const handover = row.review === "offer" || row.review === "return" || row.review === "accept";
  const reviewer = row.reviewerName || t($ => $.identity.missing);
  const peer = row.handoffPeerName || t($ => $.identity.missing);
  const summary = <>{action ? t($ => $.audit.actionCodes[action]) : t($ => $.identity.unknownAction)} · {row.id.slice(0, 8)}</>;
  const targetLabel = <>{target ? t($ => $.audit.targetKinds[target]) : t($ => $.identity.unknownObject)} · {row.targetId.slice(0, 8)}</>;
  const origin = detail ? adminReturnHref(searchParams, list) : list + (searchParams.size ? `?${searchParams}` : "");
  const originParams = detail ? new URL(origin, "https://admin.invalid").searchParams : searchParams;
  return <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-body font-semibold">{detail ? summary : <AppLink className={link} href={adminDetailHref(`${list}/${row.id}/review`, list, searchParams)}>{summary}</AppLink>}</h2>
        <Badge variant="outline" className={`${styles.statusBadge} ${tone}`}>{t($ => $.operationInbox.categories[row.category])}</Badge>
      </div>
      <p className="text-caption text-muted-foreground">{t($ => $.operations.accepted)} · {time(row.acceptedAt)}</p>
    </div>
    <dl className="grid min-w-0 gap-x-5 gap-y-3 text-body sm:grid-cols-2 xl:grid-cols-4">
      <div>
        <dt className="text-caption text-muted-foreground">{t($ => $.operations.state)}</dt>
        <dd>{t($ => $.operations.states[row.state])}</dd>
        {result && <dd className="text-caption text-muted-foreground">{t($ => $.audit.resultCodes[result.label])}</dd>}
      </div>
      <div>
        <dt className="text-caption text-muted-foreground">{t($ => $.operations.confirmation)}</dt>
        <dd>{t($ => $.operations.confirmations[row.confirmation])}</dd>
        {row.ackDeadline && <dd className="text-caption text-muted-foreground">{t($ => $.operations.deadline)} · {time(row.ackDeadline)}</dd>}
      </div>
      <div>
        <dt className="text-caption text-muted-foreground">{t($ => $.operationInbox.operator)}</dt>
        <dd>{row.actorName || t($ => $.identity.missing)}</dd>
      </div>
      <div>
        <dt className="text-caption text-muted-foreground">{t($ => $.operationInbox.progress)}</dt>
        <dd>{t($ => $.operationInbox.stages[row.review])}{row.reviewId && !handover && <> · {reviewer}</>}</dd>
        {handover && <dd>{t($ => $.operationInbox.owner)} · {row.review === "return" ? peer : reviewer}</dd>}
        {(row.review === "offer" || row.review === "return") && <dd>{t($ => $.operationInbox.recipient)} · {row.review === "offer" ? peer : reviewer}</dd>}
        {row.review === "accept" && <dd>{t($ => $.operationInbox.sender)} · {peer}</dd>}
        {row.reviewedAt && <dd className="text-caption text-muted-foreground">{time(row.reviewedAt)}</dd>}
      </div>
    </dl>
    {detail && showNote && row.handoffNote && <div className="space-y-1">
      <h3 className="text-caption text-muted-foreground">{t($ => $.operationInbox.note)}</h3>
      <p className="whitespace-pre-wrap text-body">{row.handoffNote}</p>
    </div>}
    <div className="flex flex-wrap items-center gap-x-5">
      {targetPath ? <AppLink className={link} href={adminDetailHref(`/admin/${targetPath}/${row.targetId}`, list, originParams)}>{targetLabel}</AppLink> : <span>{targetLabel}</span>}
      {row.installationId && row.installationId !== row.targetId && <AppLink className={link} href={adminDetailHref(`/admin/installations/${row.installationId}`, list, originParams)}>{t($ => $.audit.targetKinds.installation)} · {row.installationId.slice(0, 8)}</AppLink>}
      {row.ownOperation && <AppLink className={link} href={`${list}/${row.id}?${new URLSearchParams({ timezone, return_to: origin })}`}>{t($ => $.audit.openReceipt)}</AppLink>}
      <AppLink className={link} href={auditLink(row, timezone)}>{t($ => $.operationInbox.audit)}</AppLink>
      {row.reviewId && <AppLink className={link} href={auditLink(row, timezone, true)}>{t($ => $.operationInbox.history)}</AppLink>}
    </div>
    {detail && <TechnicalDetails fields={[
      { label: t($ => $.operations.operation), value: row.id }, { label: t($ => $.operations.target), value: row.targetId },
      { label: t($ => $.audit.result), value: row.resultCode }, { label: t($ => $.operations.version), value: row.version },
    ]} />}
  </div>;
}

export function AdminOperationInboxPage() {
  const { t } = useT("admin");
  const { searchParams } = useNavigation();
  const query = useAdminInbox(searchParams);
  const data = query.data;
  return <section className="space-y-5">
    <ObservationHeader title={t($ => $.operationInbox.title)} description={t($ => $.operationInbox.description)} />
    <ObservationFilters params={searchParams} advanced fields={[
      { name: "assignment", label: t($ => $.operationInbox.assignment), options: [{ value: "mine", label: t($ => $.operationInbox.mine) }] },
      { name: "category", label: t($ => $.operationInbox.category), options: inboxCategories.map(value => ({ value, label: t($ => $.operationInbox.categories[value]) })) },
      { name: "review", label: t($ => $.operationInbox.progress), options: inboxProgress.map(value => ({ value, label: t($ => $.operationInbox.stages[value]) })) },
      { name: "operation_id", label: t($ => $.operations.operation) },
    ]} />
    <p className="max-w-prose text-caption text-muted-foreground">{t($ => $.operationInbox.evidence)}</p>
    <ObservationState pending={query.isPending} error={query.isError} quality={data?.dataQuality} empty={data?.items.length === 0} retry={() => void query.refetch()}>
      {data && <ol className="divide-y divide-surface-border">
        {data.items.map(row => <li className="py-4 first:pt-0" key={row.id}><InboxRow row={row} /></li>)}
      </ol>}
    </ObservationState>
    {data && !query.isError && <AdminListPagination cursor={data.nextCursor} asOf={data.asOf} refresh={() => void query.refetch()} />}
  </section>;
}

export function AdminOperationReviewPage({ id }: { id: string }) {
  const { t } = useT("admin");
  const { searchParams } = useNavigation();
  const { scope, enabled, identity } = useAdminObservationScope();
  const query = useAdminInbox(new URLSearchParams({ operation_id: id }));
  const row = query.data?.items.find(item => item.id === id);
  const stale = !!row && query.isError && isAdminRefreshFailure(query.error);
  const canReview = enabled && identity?.allowedActions.includes("operations.review") === true;
  return <section className="space-y-5">
    <AppLink className={link} href={adminReturnHref(searchParams, list)}>{t($ => $.operationInbox.back)}</AppLink>
    <ObservationHeader title={t($ => $.operationInbox.detail)} description={t($ => $.operationInbox.evidence)} />
    <ObservationState pending={query.isPending} error={query.isError} stale={stale} quality={query.data?.dataQuality}
      empty={!row} asOf={query.data?.asOf} timezone={searchParams.get("timezone") || "UTC"} retry={() => void query.refetch()}>
      {row && <>
        <InboxRow row={row} detail showNote={canReview && !query.isError} />
        {canReview && <AdminControlPanel
          key={JSON.stringify([scope, row.id])} scope={scope} id={row.id} stale={stale}
          targetName={`${t($ => $.audit.targetKinds.operation)} · ${row.id.slice(0, 8)}`}
          targets={row.allowedActions.map(action => ({
            label: t($ => $.operationInbox.actions[action]),
            target: { id: row.id, action: "inbox", reviewAction: action, version: row.version, reviewId: row.reviewId },
          }))}
          onRefresh={() => query.refetch({ throwOnError: true })} />}
      </>}
    </ObservationState>
  </section>;
}
