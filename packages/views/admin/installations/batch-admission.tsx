"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  AdminControlDraftError, AdminControlStoppedError, adminApiScope, adminDetailHref, canControlAdmission,
  canManageAdminExecutions, hasPendingAdminControl, useAdminAccess, useAdminControlMutation,
  type AdminInstallation, type AdminInstallationList, type AdminOperation, type AdminRole, type AdminScope,
} from "@multica/core/admin";
import { ApiError } from "@multica/core/api";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { auditCodeEntry, auditResultCodes } from "../audit/audit-code-labels";
import { useAdminReasonField } from "../operations/reason-field";
import styles from "../admin-visual.module.css";
import { InstallationName } from "./installation-identity";

const limit = 10;
type Direction = "stopped" | "accepting";
type Page = AdminInstallationList & { requestedAt: number | null };
type Outcome = "waiting" | "sending" | "draft" | "uncertain" | "rejected" | Pick<AdminOperation, "id" | "state" | "resultCode">;
type Attempt = { version: string; outcome: Outcome };
type Row = { item: AdminInstallation; attempts: Attempt[] };
type Props = {
  fallbackFocus: RefObject<HTMLButtonElement | null>;
  page: Page | undefined;
  stale: boolean;
  refresh(): Promise<Page | undefined>;
  children(selector?: (item: AdminInstallation) => ReactNode): ReactNode;
};

function valid(data: Page | undefined, organizationId: string | null): data is Page {
  return !!data && data.requestedAt !== null && data.batchAdmissionSupported === true && data.scope === organizationId;
}

export function BatchAdmission(props: Props) {
  // A replica without batch support cannot authorize new writes. Keep the
  // existing results mounted behind the same identity and permission checks.
  const [hasResults, setHasResults] = useState(false);
  const supported = props.page?.batchAdmissionSupported;
  return supported === true || (hasResults && supported === undefined)
    ? <AuthorizedBatch {...props} setHasResults={setHasResults} /> : props.children();
}

type BatchProps = Props & { setHasResults(value: boolean): void };

function AuthorizedBatch(props: BatchProps) {
  const { identity, status } = useAdminAccess();
  const nav = useNavigation();
  if (status !== "ready" || !identity || !canManageAdminExecutions(identity.role) ||
      !identity.allowedActions.includes("installations.admission") || (props.page && identity.organizationId !== props.page.scope)) {
    return props.children();
  }
  const scope = { apiScope: adminApiScope(), userId: identity.userId, organizationId: identity.organizationId };
  return <Batch key={JSON.stringify([scope, identity.role, nav.pathname, nav.searchParams.toString()])}
    {...props} role={identity.role} scope={scope} />;
}

function Batch({ page, stale, refresh, children, role, scope, setHasResults, fallbackFocus }: BatchProps & { role: AdminRole; scope: AdminScope }) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const group = nav.searchParams.get("group") ?? "";
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const triggers = useRef<Record<Direction, HTMLButtonElement | null>>({ stopped: null, accepting: null });
  const [step, setStep] = useState<"idle" | "select" | "review" | "sending" | "done" | "refreshing">("idle");
  const [direction, setDirection] = useState<Direction>("stopped");
  const [selected, setSelected] = useState<AdminInstallation[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [changed, setChanged] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [blocked, setBlocked] = useState<string[]>([]);
  const reason = useAdminReasonField(t($ => $.operations.reason), step !== "review");
  const busy = useRef(false);
  const interrupted = useRef(false);
  const latest = useRef<Page | undefined>(undefined);
  const current = useRef<AdminInstallation | null>(null);

  function eligible(item: AdminInstallation, action: Direction) {
    return item.organizationId === scope.organizationId && (!group || item.groups.includes(group)) &&
      item.admissionVersion !== "9223372036854775807" && canControlAdmission(role, item) === action;
  }
  function match(item: AdminInstallation, data: Page | undefined) {
    const fresh = data?.items.find(row => row.id === item.id);
    return fresh && fresh.deploymentId === item.deploymentId && eligible(fresh, direction) ? fresh : null;
  }
  function unchanged(item: AdminInstallation, data: Page | undefined) {
    const fresh = match(item, data);
    return fresh && fresh.admissionVersion === item.admissionVersion && fresh.displayName === item.displayName;
  }
  function available() {
    return !interrupted.current && !!latest.current && onlineManager.isOnline() && focusManager.isFocused();
  }
  const mutation = useAdminControlMutation(scope, {
    batch: true, canSend: () => available() && !!current.current && !!unchanged(current.current, latest.current),
  });

  // A late GET or a reconnect must never resume an interrupted sequence.
  useLayoutEffect(() => {
    latest.current = stale || !valid(page, scope.organizationId) ? undefined : page;
    if (!latest.current) interrupted.current = true;
  }, [page, stale, scope.organizationId]);
  useLayoutEffect(() => {
    const interrupt = (active: boolean) => { if (!active) interrupted.current = true; };
    const online = onlineManager.subscribe(interrupt);
    const focus = focusManager.subscribe(interrupt);
    return () => {
      interrupted.current = true;
      latest.current = undefined;
      online();
      focus();
    };
  }, []);
  useLayoutEffect(() => { heading.current?.focus(); }, [step]);

  const invalid = stale || !valid(page, scope.organizationId) || selected.some(item => !unchanged(item, page));
  function close() {
    if (busy.current) return;
    setChanged(false);
    setReviewed(false);
    setSelected([]);
    if (step === "review" && rows.length) {
      setStep("done");
      return;
    }
    setRows([]);
    setBlocked([]);
    setStep("idle");
    setHasResults(false);
    requestAnimationFrame(() => {
      const buttons = triggers.current;
      (buttons[direction] ?? buttons.stopped ?? buttons.accepting ?? fallbackFocus.current)?.focus();
    });
  }
  function selector(item: AdminInstallation) {
    if (!eligible(item, direction)) return null;
    const checked = selected.some(target => target.id === item.id);
    return <Checkbox aria-label={t($ => $.batchAdmission.select, { id: item.id })} checked={checked}
      disabled={stale || (!checked && selected.length >= limit)}
      onCheckedChange={value => setSelected(prev => !value ? prev.filter(row => row.id !== item.id)
        : prev.length >= limit || prev.some(row => row.id === item.id) ? prev : [...prev, item])} />;
  }

  function retryTarget(row: Row, data: Page | undefined) {
    const last = row.attempts.at(-1)!;
    if (typeof last.outcome === "string" || last.outcome.state !== "failed" || last.outcome.resultCode !== "admission_version_conflict") return null;
    const fresh = match(row.item, data);
    return fresh && BigInt(fresh.admissionVersion) > BigInt(last.version) ? fresh : null;
  }
  async function reviewFailures() {
    if (busy.current || stale || !valid(page, scope.organizationId) || !onlineManager.isOnline() || !focusManager.isFocused()) return;
    busy.current = true;
    interrupted.current = false;
    setChanged(false);
    setStep("refreshing");
    try {
      const fresh = await refresh();
      if (!available() || !valid(fresh, scope.organizationId)) throw new Error("Interrupted installation read");
      const candidates = rows.map(row => retryTarget(row, fresh)).filter(item => item !== null);
      const pending = candidates.filter(item => hasPendingAdminControl(scope, item.id)).map(item => item.id);
      setBlocked(pending);
      const eligible = candidates.filter(item => !pending.includes(item.id));
      if (!eligible.length) { setStep("done"); return; }
      setSelected(eligible);
      setReviewed(false);
      setStep("review");
    } catch {
      setChanged(true);
      setStep("done");
    } finally { busy.current = false; }
  }

  function update(id: string, outcome: Outcome) {
    setRows(previous => previous.map(row => row.item.id !== id ? row : {
      ...row, attempts: [...row.attempts.slice(0, -1), { version: row.item.admissionVersion, outcome }],
    }));
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step !== "review" || busy.current || invalid || !reviewed || !selected.length || selected.length > limit) return;
    if (!onlineManager.isOnline() || !focusManager.isFocused()) { setChanged(true); return; }
    const text = reason.read();
    if (!text) return;
    busy.current = true;
    interrupted.current = false;
    setStopping(false);
    setChanged(false);
    setHasResults(true);
    setStep("sending");
    const next = new Map(rows.map(row => [row.item.id, row]));
    for (const item of selected) {
      const history = next.get(item.id)?.attempts ?? [];
      next.set(item.id, { item, attempts: [...history, { version: item.admissionVersion, outcome: "waiting" }] });
    }
    setRows([...next.values()]);
    let started = false;
    try {
      const fresh = await refresh();
      if (!available() || !valid(fresh, scope.organizationId) || selected.some(item => !unchanged(item, fresh))) {
        setChanged(true);
        return;
      }
      for (const item of selected) {
        if (!available() || !unchanged(item, latest.current)) {
          if (!interrupted.current) setChanged(true);
          break;
        }
        current.current = item;
        update(item.id, "sending");
        try {
          started = true;
          const result = await mutation.mutateAsync({
            action: "batch_admission", id: item.id, key: crypto.randomUUID(),
            body: { admission: direction, expectedAdmissionVersion: item.admissionVersion, reason: text, batchItem: { actorId: scope.userId, group } },
          });
          // Core only resolves matching, terminal receipts, including confirmed business conflicts.
          update(item.id, { id: result.id, state: result.state, resultCode: result.resultCode });
        } catch (error) {
          update(item.id, error instanceof AdminControlStoppedError ? "waiting" : error instanceof AdminControlDraftError ? "draft"
            : error instanceof ApiError && error.status >= 400 && error.status < 500 ? "rejected" : "uncertain");
          break;
        }
      }
    } catch { setChanged(true); }
    finally {
      current.current = null;
      busy.current = false;
      mutation.reset();
      setStep("done");
      if (started && latest.current) void refresh().catch(() => {});
    }
  }

  const reviewing = step === "review";
  const sending = step === "sending";
  const outcomes = rows.map(row => row.attempts.at(-1)!.outcome);
  const retryable = rows.map(row => !blocked.includes(row.item.id) && !!retryTarget(row, page));
  const canRetry = !stale && valid(page, scope.organizationId) && retryable.some(Boolean);
  const totals = {
    succeeded: outcomes.filter(outcome => typeof outcome === "object" && outcome.state === "succeeded").length,
    failed: outcomes.filter(outcome => typeof outcome === "object" && outcome.state === "failed").length,
    uncertain: outcomes.filter(outcome => outcome === "uncertain").length,
    rejected: outcomes.filter(outcome => outcome === "rejected").length,
    unsent: outcomes.filter(outcome => outcome === "draft" || outcome === "waiting").length,
  };
  const count = selected.length;
  return <>
    {step === "idle" && !stale && valid(page, scope.organizationId) && page.items.length > 0 &&
      <div className="flex flex-wrap gap-3">
        {(["stopped", "accepting"] as const).map(action => page.items.some(item => eligible(item, action)) &&
          <Button key={action} ref={node => { triggers.current[action] = node; }} variant="outline"
            onClick={() => { setDirection(action); setStep("select"); }}>
            {action === "stopped" ? t($ => $.batchAdmission.stop) : t($ => $.batchAdmission.resume)}
          </Button>)}
      </div>}
    {step === "select" && <div className="flex flex-wrap items-center gap-3">
      <p className="text-body"><strong>{direction === "stopped" ? t($ => $.operations.stop) : t($ => $.operations.resume)}</strong>
        {" · "}{t($ => $.batchAdmission.choose)}</p>
      <Button disabled={!count || invalid} onClick={() => setStep("review")}>{t($ => $.batchAdmission.preview, { total: count })}</Button>
      <Button variant="ghost" onClick={close}>{t($ => $.operations.dismiss)}</Button>
    </div>}
    {(changed || (invalid && (step === "select" || reviewing))) && <p role="alert" className="text-body">{t($ => $.batchAdmission.changed)}</p>}
    {step !== "idle" && step !== "select" && <section aria-labelledby={title} className="min-w-0 space-y-4 rounded-lg border border-surface-border p-4">
      <h2 id={title} tabIndex={-1} ref={heading} className="text-title-sm font-semibold">{reviewing ? t($ => $.batchAdmission.review) : t($ => $.batchAdmission.results)}</h2>
      {reviewing ? <>
        <p className="max-w-prose text-body">{direction === "stopped" ? t($ => $.batchAdmission.stopNotice) : t($ => $.batchAdmission.resumeNotice)}</p>
        <p className="max-w-prose text-body text-muted-foreground">{t($ => $.batchAdmission.notice)}</p>
        <ol className="divide-y divide-surface-border">{selected.map(item =>
          <li key={item.id} className="grid gap-1 py-3 text-body [overflow-wrap:anywhere]">
            <p className="font-medium"><InstallationName item={item} /> · {item.id}</p>
            <p>{t($ => $.installations.group)} · {item.groups.join(", ") || t($ => $.batchAdmission.ungrouped)}</p>
            <p>{direction === "stopped" ? t($ => $.batchAdmission.accepting) : t($ => $.batchAdmission.stopped)}
              {" → "}{direction === "stopped" ? t($ => $.batchAdmission.stopped) : t($ => $.batchAdmission.accepting)}</p>
            <p className="text-caption text-muted-foreground">{t($ => $.batchAdmission.version)} {item.admissionVersion} · {t($ => $.installations.version)} {item.desktopVersion ?? t($ => $.installations.unknown)}</p>
          </li>)}
        </ol>
        <form className="grid max-w-xl gap-4" onSubmit={submit}>
          {reason.field}
          <label className="flex min-h-11 items-center gap-3 text-body">
            <Checkbox checked={reviewed} onCheckedChange={setReviewed} />{t($ => $.batchAdmission.ack)}
          </label>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={!reviewed || invalid} variant={direction === "stopped" ? "destructive" : "default"}>
              {direction === "stopped" ? t($ => $.batchAdmission.confirmStop, { total: count }) : t($ => $.batchAdmission.confirmResume, { total: count })}
            </Button>
            <Button type="button" variant="ghost" onClick={close}>{rows.length ? t($ => $.batchAdmission.back) : t($ => $.operations.dismiss)}</Button>
          </div>
        </form>
      </> : <>
        <p className="max-w-prose text-body text-muted-foreground">
          {direction === "stopped" ? t($ => $.batchAdmission.receipts) : t($ => $.batchAdmission.resumeReceipts)}
        </p>
        {!sending && <p role="status" className="flex flex-wrap gap-x-4 gap-y-1 text-body tabular-nums">
          {(["succeeded", "failed", "uncertain", "rejected", "unsent"] as const).map(key =>
            <span key={key} className="whitespace-nowrap">{t($ => $.batchAdmission.status[key], { total: totals[key] })}</span>)}
        </p>}
        <ol className="divide-y divide-surface-border">{rows.map((row, index) =>
          <li key={row.item.id} className="space-y-1 py-3 text-body [overflow-wrap:anywhere]">
            <p className="font-medium"><InstallationName item={row.item} /> · {row.item.id}</p>
            {row.attempts.map(({ outcome, version }, i) => {
              const code = typeof outcome === "object" && auditCodeEntry(auditResultCodes, outcome.resultCode);
              return <div key={i} className="flex flex-wrap items-center gap-x-3">
                <span className="text-caption text-muted-foreground">{t($ => $.batchAdmission.version)} {version}</span>
                {typeof outcome === "object" ? <>
                  <Badge variant="outline" className={`${styles.statusBadge} ${outcome.state === "succeeded" ? styles.statusSuccess : styles.statusDanger}`}>
                    {t($ => $.operations.states[outcome.state])}
                  </Badge>
                  {code && <span>{t($ => $.audit.resultCodes[code.label])}</span>}
                  <AppLink className="inline-flex min-h-11 items-center underline" href={adminDetailHref("/admin/operations/" + outcome.id, nav.pathname, nav.searchParams)}>{t($ => $.operations.openReceipt)}</AppLink>
                </> : outcome === "waiting" || outcome === "sending" ? <span role="status">
                  {outcome === "sending" ? t($ => $.operations.working) : sending && i === row.attempts.length - 1 ? t($ => $.batchAdmission.waiting) : t($ => $.batchAdmission.notSent)}
                </span> : <>
                  <span role="alert">{outcome === "draft" ? t($ => $.batchAdmission.draft) : outcome === "uncertain" ? t($ => $.operations.uncertain) : t($ => $.operations.failed)}</span>
                  <AppLink className="inline-flex min-h-11 items-center underline" href={adminDetailHref("/admin/installations/" + row.item.id, nav.pathname, nav.searchParams)}>{t($ => $.batchAdmission.check)}</AppLink>
                </>}
              </div>;
            })}
            {!sending && typeof outcomes[index] === "object" && outcomes[index].state === "failed" && !retryable[index] &&
              <p className="text-caption text-muted-foreground">{t($ => $.batchAdmission.excluded)}</p>}
          </li>)}
        </ol>
        <div className="flex flex-wrap gap-3">
          {sending ? <Button variant="outline" disabled={stopping} onClick={() => { interrupted.current = true; setStopping(true); }}>
            {stopping ? t($ => $.batchAdmission.stopping) : t($ => $.batchAdmission.stopRemaining)}
          </Button> : <>
            {canRetry && <Button variant="outline" disabled={stale || step === "refreshing"} onClick={reviewFailures}>{t($ => $.batchAdmission.retry)}</Button>}
            <Button variant="ghost" disabled={step === "refreshing"} onClick={close}>{t($ => $.operations.dismiss)}</Button>
          </>}
        </div>
      </>}
    </section>}
    {children(step === "select" ? selector : undefined)}
  </>;
}
