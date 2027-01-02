"use client";

import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { onlineManager } from "@tanstack/react-query";
import { ApiError } from "@multica/core/api";
import {
  AdminControlDraftError, adminApiScope, adminDetailHref, canCancelExecution, canManageAdminExecutions,
  useAdminAccess, useAdminControlMutation, type AdminExecution, type AdminExecutionFence, type AdminExecutionList,
  type AdminOperation, type AdminRole, type AdminScope,
} from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { useAdminReasonField } from "../operations/reason-field";

const limit = 10;
type Target = Pick<AdminExecution, "id" | "status" | "attempt" | "agentId" | "workspaceId"> & { fence: AdminExecutionFence };
type Result = "sending" | "uncertain" | "draft" | "rejected" | AdminOperation;
type Props = {
  page: AdminExecutionList | undefined;
  stale: boolean;
  refresh(): Promise<AdminExecutionList | undefined>;
  children(selector?: (item: AdminExecution) => ReactNode): ReactNode;
};

function eligible(role: AdminRole, item: AdminExecution): item is AdminExecution & { executionFence: AdminExecutionFence } {
  const fence = item.executionFence;
  return canCancelExecution(role, item) && !!fence && fence.targetVersion === item.stateVersion &&
    fence.runtimeId === item.runtimeId && (!fence.dispatchedAt || !!fence.runtimeId);
}

function matches(role: AdminRole, target: Target, page: AdminExecutionList | undefined) {
  const item = page?.items.find(row => row.id === target.id);
  return !!item && eligible(role, item) && target.status === item.status && target.attempt === item.attempt &&
    target.workspaceId === item.workspaceId && target.agentId === item.agentId &&
    target.fence.targetVersion === item.executionFence.targetVersion && target.fence.runtimeId === item.executionFence.runtimeId &&
    target.fence.dispatchedAt === item.executionFence.dispatchedAt;
}

export function BatchCancellation(props: Props) {
  const access = useAdminAccess();
  const nav = useNavigation();
  const actor = access.identity;
  if (access.status !== "ready" || !actor || !canManageAdminExecutions(actor.role) || !actor.allowedActions.includes("tasks.cancel") ||
      actor.organizationId !== props.page?.scope) return props.children();
  const scope = { apiScope: adminApiScope(), userId: actor.userId, organizationId: actor.organizationId };
  return <Batch key={JSON.stringify([scope, actor.role, nav.pathname, nav.searchParams.toString()])}
    {...props} role={actor.role} scope={scope} />;
}

function Batch({ page, stale, refresh, children, role, scope }: Props & { role: AdminRole; scope: AdminScope }) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const mutation = useAdminControlMutation(scope);
  const [step, setStep] = useState<"idle" | "select" | "review" | "sending" | "done">("idle");
  const [selected, setSelected] = useState<Target[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [changed, setChanged] = useState(false);
  const [results, setResults] = useState<Record<string, Result>>({});
  const reason = useAdminReasonField(t($ => $.operations.reason), step !== "review");
  const sending = useRef(false);
  const stop = useRef(false);
  const latest = useRef<AdminExecutionList | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);

  // Route, session, organization and role switches unmount this batch. A request
  // already sent may finish, but its result must never launch the next one.
  useLayoutEffect(() => {
    latest.current = stale ? undefined : page;
    if (stale && sending.current) stop.current = true;
    return () => { latest.current = undefined; };
  }, [stale, page]);
  useLayoutEffect(() => () => { stop.current = true; }, []);

  const invalid = stale || selected.some(target => !matches(role, target, page));
  const count = selected.length;
  function close() {
    if (sending.current) return;
    setStep("idle");
    setSelected([]);
    setReviewed(false);
    setChanged(false);
    setResults({});
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function selector(item: AdminExecution) {
    if (!eligible(role, item)) return null;
    const checked = selected.some(target => target.id === item.id);
    return <Checkbox checked={checked} aria-label={t($ => $.batchCancel.select, { id: item.id })}
      disabled={stale || (!checked && count >= limit)}
      onCheckedChange={value => {
        const { id, status, attempt, workspaceId, agentId, executionFence: fence } = item;
        setSelected(rows => !value ? rows.filter(row => row.id !== id)
          : rows.length >= limit || rows.some(row => row.id === id) ? rows
          : [...rows, { id, status, attempt, workspaceId, agentId, fence }]);
      }} />;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step !== "review" || sending.current || !reviewed || invalid || !count || count > limit) return;
    const text = reason.read();
    if (!text) return;
    sending.current = true;
    stop.current = false;
    setStep("sending");
    let started = false;
    try {
      const fresh = await refresh();
      if (!fresh || fresh.scope !== scope.organizationId || selected.some(target => !matches(role, target, fresh))) {
        setChanged(true);
        return;
      }
      for (const target of selected) {
        if (stop.current) break;
        if (!onlineManager.isOnline() || !matches(role, target, latest.current)) {
          setChanged(true);
          break;
        }
        const { id, fence } = target;
        let result: Result;
        setResults(prev => ({ ...prev, [id]: "sending" }));
        try {
          started = true;
          // The single-target mutation persists the exact request before
          // sending and resolves lost responses by the original key.
          result = await mutation.mutateAsync({ action: "cancel", id, key: crypto.randomUUID(),
            body: { expectedExecutionFence: fence, reason: text } });
        } catch (error) {
          result = error instanceof AdminControlDraftError ? "draft"
            : error instanceof ApiError && error.status >= 400 && error.status < 500 ? "rejected" : "uncertain";
        }
        const outcome = result;
        setResults(prev => ({ ...prev, [id]: outcome }));
        if (typeof result === "string" || result.state === "unknown" || result.state === "failed") break;
      }
    } catch {
      setChanged(true);
    } finally {
      sending.current = false;
      mutation.reset();
      setStep("done");
      if (started && latest.current) void refresh().catch(() => {});
    }
  }

  const reviewing = step === "review";
  return <>
    {step === "idle" && !stale && page?.items.some(row => eligible(role, row)) &&
      <Button ref={trigger} variant="outline" onClick={() => setStep("select")}>{t($ => $.batchCancel.start)}</Button>}
    {step === "select" && <div className="flex flex-wrap items-center gap-3">
      <p className="text-body">{t($ => $.batchCancel.choose)}</p>
      <Button disabled={!count || invalid} onClick={() => setStep("review")}>{t($ => $.batchCancel.preview, { total: count })}</Button>
      <Button variant="ghost" onClick={close}>{t($ => $.operations.dismiss)}</Button>
    </div>}
    {(changed || ((step === "select" || reviewing) && invalid)) && <p role="alert">{t($ => $.batchCancel.changed)}</p>}
    {step !== "idle" && step !== "select" && <section className="space-y-4 rounded-lg border border-surface-border p-4">
      <h2 className="text-title-sm font-semibold">{reviewing ? t($ => $.batchCancel.review) : t($ => $.batchCancel.results)}</h2>
      <p className="max-w-prose text-body text-muted-foreground">{reviewing ? t($ => $.batchCancel.notice) : t($ => $.batchCancel.receiptHint)}</p>
      <ol className="divide-y divide-surface-border">
        {selected.map(target => {
          const { id, fence, status, attempt } = target;
          const item = !stale && page?.items.find(row => row.id === id);
          const result = results[id];
          return <li key={id} className="space-y-1 py-3 text-body [overflow-wrap:anywhere]">
            <p className="font-medium">{[item && item.workspaceName, item && item.issueIdentifier, item && item.agentName,
              t($ => $.executions.attempt) + " " + attempt, id].filter(Boolean).join(" · ")}</p>
            {reviewing ? <div className="text-caption text-muted-foreground">
              <p>{t($ => $.executions.statuses[status])} · {t($ => $.operations.version)} {fence.targetVersion}</p>
              <p>{t($ => $.operations.runtime)} · {fence.runtimeId ?? t($ => $.operations.unknown)}</p>
              <p>{t($ => $.operations.dispatch)} · {fence.dispatchedAt ? <time dateTime={fence.dispatchedAt}>{fence.dispatchedAt}</time> : t($ => $.operations.notDispatched)}</p>
            </div> : result && typeof result === "object" ? <>
              <p>{t($ => $.operations.states[result.state])} · {t($ => $.operations.confirmations[result.confirmation])}</p>
              {result.resultCode === "already_terminal" && <p>{t($ => $.operations.results.already_terminal)}</p>}
              {result.resultCode === "already_cancelled_unverified" && <p>{t($ => $.operations.results.already_cancelled_unverified)}</p>}
              {result.resultCode === "execution_fence_conflict" && <p>{t($ => $.operations.results.execution_fence_conflict)}</p>}
              <AppLink className="inline-flex min-h-11 items-center underline" href={adminDetailHref(`/admin/operations/${result.id}`, "/admin/tasks", nav.searchParams)}>{t($ => $.operations.openReceipt)}</AppLink>
            </> : !result || result === "sending" ? <p role="status">{result ? t($ => $.operations.working) : step === "done" ? t($ => $.batchCancel.notSent) : t($ => $.batchCancel.waiting)}</p>
              : <>
                <p role="alert">{result === "draft" ? t($ => $.batchCancel.draft) : result === "uncertain" ? t($ => $.operations.uncertain) : t($ => $.operations.failed)}</p>
                <AppLink className="inline-flex min-h-11 items-center underline" href={adminDetailHref(`/admin/tasks/${id}`, "/admin/tasks", nav.searchParams)}>{t($ => $.batchCancel.check)}</AppLink>
              </>}
          </li>;
        })}
      </ol>
      {reviewing && <form className="grid max-w-xl gap-4" onSubmit={submit}>
        {reason.field}
        <label className="flex min-h-11 items-center gap-3 text-body">
          <Checkbox checked={reviewed} onCheckedChange={setReviewed} />{t($ => $.batchCancel.ack)}
        </label>
        <Button type="submit" className="w-fit" disabled={!reviewed || invalid} variant="destructive">{t($ => $.batchCancel.confirm, { total: count })}</Button>
      </form>}
      {step === "sending"
        ? <Button variant="outline" onClick={() => { stop.current = true; }}>{t($ => $.batchCancel.stop)}</Button>
        : <Button variant="ghost" onClick={close}>{t($ => $.operations.dismiss)}</Button>}
    </section>}
    {children(step === "select" ? selector : undefined)}
  </>;
}
