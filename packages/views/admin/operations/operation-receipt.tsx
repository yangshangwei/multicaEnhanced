"use client";
import { useId } from "react";
import { adminReturnHref, useAdminOperation, type AdminOperation, type AdminScope } from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { auditActionCodes, auditCodeEntry, auditResultCodes, auditTargetKinds } from "../audit/audit-code-labels";
import { isAdminRefreshFailure } from "../observability/common";
import { TechnicalDetails } from "../technical-details";
import { formatAdminTime } from "../executions/list-controls";

const knownResults = ["cancelled_before_dispatch", "awaiting_daemon_confirmation", "confirmation_unavailable", "already_terminal", "already_cancelled_unverified", "daemon_stopped", "admission_stopped", "admission_accepting", "execution_fence_conflict",
  "collaboration_creation_opened", "collaboration_creation_closed", "collaboration_execution_opened", "collaboration_gate_conflict", "unknown"] as const;
const alertResults = ["alert_acknowledged", "alert_assigned", "alert_closed", "alert_version_conflict", "alert_state_conflict", "alert_assignee_unavailable", "alert_resolution_invalid"] as const;
function resultKey(code: string): typeof knownResults[number] {
  return knownResults.find(value => value === code) ?? "unknown";
}
// Carry the validated origin through the receipt, including a nested alert or filtered directory.
function withOrigin(path: string, directory: string, params: URLSearchParams) {
  return path + "?" + new URLSearchParams({
    timezone: params.get("timezone") || "UTC",
    return_to: adminReturnHref(params, directory),
  });
}

export function operationHref(id: string, directory: string, params: URLSearchParams) {
  return withOrigin(`/admin/operations/${id}`, directory, params);
}

function auditHref(receipt: AdminOperation, params: URLSearchParams) {
  const origin = adminReturnHref(params, "/admin/audit");
  if (origin !== "/admin/audit") return origin;
  const query = new URLSearchParams({ target_id: receipt.targetId, timezone: params.get("timezone") || "UTC" });
  if (receipt.kind === "alert.thresholds" || receipt.kind === "alert.silence") query.set("operation_id", receipt.id);
  const at = receipt.acceptedAt ?? receipt.appliedAt ?? receipt.updatedAt;
  if (at) {
    const start = Date.parse(at);
    query.set("time_from", new Date(start - 300_000).toISOString());
    // Omit the upper bound on recent operations so the landing page fixes it at entry.
    const end = start + 86_400_000;
    if (end < Date.now()) query.set("time_to", new Date(end).toISOString());
  }
  return "/admin/audit?" + query;
}

const linkClass = "inline-flex min-h-11 items-center text-body underline underline-offset-4";

export function AdminOperationReceipt({ scope, id, initialData, requestKey, targetName, detail = false }: {
  targetName?: string;
  scope: AdminScope; id: string; initialData?: AdminOperation; requestKey?: string; detail?: boolean;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const titleId = useId();
  const query = useAdminOperation(scope, id, initialData);
  const receipt = query.isError && query.error && !isAdminRefreshFailure(query.error) ? undefined : query.data;
  const action = receipt && auditCodeEntry(auditActionCodes, receipt.kind);
  const targetKind = receipt?.targetKind && auditCodeEntry(auditTargetKinds, receipt.targetKind);
  const result = receipt && auditCodeEntry(auditResultCodes, receipt.resultCode);
  const resultLabel = receipt && resultKey(receipt.resultCode);
  const alertResult = alertResults.find(code => code === receipt?.resultCode);
  const alertOperation = receipt && ["alert.acknowledge", "alert.assign", "alert.close"].includes(receipt.kind);
  const reviewOperation = receipt?.targetKind === "operation" && receipt.kind.startsWith("operation.");
  const gateOperation = receipt?.kind === "collaboration.gate";
  const settingsOperation = gateOperation || receipt?.kind === "alert.thresholds" || receipt?.kind === "alert.silence";
  const targetListPath = reviewOperation ? "/admin/operations" : alertOperation ? "/admin/alerts" : receipt?.kind === "task.cancel" ? "/admin/tasks"
    : settingsOperation ? "/admin/settings" : receipt?.kind === "installation.admission" ? "/admin/installations"
    : receipt?.kind.startsWith("user.") && action ? "/admin/users" : null;
  return <section aria-labelledby={titleId} className="space-y-4 rounded-md border border-surface-border p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      {detail ? <h1 id={titleId} className="text-title font-semibold">{t($ => $.operations.receipt)}</h1> : <h2 id={titleId} className="text-body-lg font-semibold">{t($ => $.operations.receipt)}</h2>}
      <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t($ => $.operations.refresh)}</Button>
    </div>
    {!receipt && query.isPending && <p role="status" className="text-body text-muted-foreground">{t($ => $.operations.loading)}</p>}
    {query.isError && <p role="alert" className="text-body">{receipt ? t($ => $.operations.readFailed) : t($ => $.operations.initialReadFailed)}</p>}
    {receipt && <>
      <div className="space-y-1">
        <p className="font-medium">{action ? t($ => $.audit.actionCodes[action]) : t($ => $.identity.unknownAction)}</p>
        <p className="text-body text-muted-foreground [overflow-wrap:anywhere]">{targetName ? <>{t($ => $.operations.currentTarget)} · {targetName}</>
          : gateOperation ? t($ => $.settings.gate.target)
          : <>{targetKind ? t($ => $.audit.targetKinds[targetKind]) : t($ => $.identity.unknownObject)} · {receipt.targetId.slice(0, 8)}</>}</p>
      </div>
      <div role="status" aria-live="polite" className="space-y-3">
        <dl className="grid gap-4 md:grid-cols-3">
          <div><dt className="text-caption text-muted-foreground">{t($ => $.operations.state)}</dt><dd className="text-body font-medium">{t($ => $.operations.states[receipt.state])}</dd></div>
          <div><dt className="text-caption text-muted-foreground">{t($ => $.operations.confirmation)}</dt><dd className="text-body">{t($ => $.operations.confirmations[receipt.confirmation])}</dd></div>
          <div><dt className="text-caption text-muted-foreground">{t($ => $.operations.reconciliation)}</dt><dd className="text-body">{t($ => $.operations.reconciliations[receipt.reconciliationState])}</dd></div>
        </dl>
        <p className="max-w-prose text-body">{receipt.state === "unknown" ? t($ => $.operations.results.unknown)
          : alertResult ? t($ => $.alerts.results[alertResult])
          : resultLabel && resultLabel !== "unknown" ? t($ => $.operations.results[resultLabel])
          : result ? t($ => $.audit.resultCodes[result.label]) : t($ => $.operations.results.unknown)}</p>
      </div>
      <dl className="grid gap-3 text-caption sm:grid-cols-2">
        {[[t($ => $.operations.accepted), receipt.acceptedAt], [t($ => $.operations.appliedAt), receipt.appliedAt], [t($ => $.operations.confirmedAt), receipt.confirmedAt], [t($ => $.operations.deadline), receipt.ackDeadline], [t($ => $.operations.updated), receipt.updatedAt]].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd>{value ? <time dateTime={value}>{formatAdminTime(value, nav.searchParams.get("timezone") ?? "UTC")}</time> : t($ => $.operations.unknown)}</dd></div>)}
      </dl>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {!detail && targetListPath && <AppLink className={linkClass} href={operationHref(receipt.id, targetListPath, nav.searchParams)}>{t($ => $.operations.openReceipt)}</AppLink>}
        {detail && nav.searchParams.get("return_to")?.split("?")[0] === "/admin/operations" && <AppLink className={linkClass} href={adminReturnHref(nav.searchParams, "/admin/operations")}>{t($ => $.operationInbox.back)}</AppLink>}
        {detail && targetListPath && <AppLink className={linkClass} href={settingsOperation ? targetListPath :
          withOrigin(`${targetListPath}/${receipt.targetId}${reviewOperation ? "/review" : ""}`, targetListPath, nav.searchParams)}>{t($ => $.operations.back)}</AppLink>}
        <AppLink className={linkClass} href={auditHref(receipt, nav.searchParams)}>{t($ => $.operations.viewAudit)}</AppLink>
      </div>
      <TechnicalDetails fields={[
        { label: t($ => $.operations.operation), value: receipt.id }, { label: t($ => $.operations.target), value: receipt.targetId },
        { label: t($ => $.operations.root), value: receipt.rootOperationId }, { label: t($ => $.operations.key), value: requestKey },
        { label: t($ => $.audit.action), value: receipt.kind }, { label: t($ => $.audit.result), value: receipt.resultCode },
      ]} />
    </>}
    <p className="max-w-prose text-caption text-muted-foreground">{t($ => $.operations.manual)}</p>
  </section>;
}
