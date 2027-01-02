"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "@multica/core/api";
import {
  AdminControlUncertainError, AdminControlDraftError, AdminControlStoppedError, useAdminControlMutation, useAdminControlLookup, inboxReviewChangeSchema,
  alertSilenceChangeSchema, alertThresholdChangeSchema, adminAlertChangeSchema, type AdminAlertSilenceRule, type InboxReviewChange, type AdminAlertAction, type AdminCollaborationGateAction, type AdminControlInput, type AdminExecutionFence, type AdminOperation, type AdminScope,
} from "@multica/core/admin";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Button } from "@multica/ui/components/ui/button";
import { useAdminReasonField } from "./reason-field";
import { TechnicalDetails } from "../technical-details";
import { useT } from "../../i18n";
import { useNavigation } from "../../navigation";
import { formatAdminTime } from "../executions/list-controls";
import { AdminOperationReceipt } from "./operation-receipt";
import { AdminAlertFields, AssigneePicker } from "../alerts/alert-fields";

export type AdminControlTarget = { id: string } & (
  { action: "cancel"; fence: AdminExecutionFence } |
  { action: "admission"; admission: "accepting" | "stopped"; version: string } |
  { action: "inbox"; reviewAction: InboxReviewChange["action"]; version: string; reviewId: string | null } |
  { action: "alert"; alertAction: AdminAlertAction; version: string; requiresResolution?: boolean } |
  { action: "alert_thresholds"; version: string; queueMinutes: number; runMinutes: number; offlineMinutes?: number } |
  { action: "alert_silence"; version: string; rule: AdminAlertSilenceRule; end: boolean } |
  { action: "collaboration_gate"; gateAction: AdminCollaborationGateAction; epoch: string }
);
export function AdminControlForm({ scope, target, restoredInput, targetName, stale = false, changed = false, onClose, onRefresh }: {
  targetName?: string; stale?: boolean; changed?: boolean;
  scope: AdminScope; target: AdminControlTarget; restoredInput?: AdminControlInput; onClose(): void; onRefresh(): Promise<unknown> | void;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const titleId = useId();
  const [key] = useState(() => restoredInput?.key ?? crypto.randomUUID());
  const snapshot = useRef<AdminControlInput | null>(restoredInput ?? null);
  const restoreAttempted = useRef(false);
  const [restoring, setRestoring] = useState(!!restoredInput);
  const [refreshing, setRefreshing] = useState(false);
  const batch = restoredInput?.action === "batch_admission" ? restoredInput.body.batchItem : null;
  const canReplay = useRef(false);
  useLayoutEffect(() => {
    canReplay.current = !stale;
    return () => { canReplay.current = false; };
  }, [stale]);
  const mutation = useAdminControlMutation(scope, batch ? { batch: true, canSend: () => canReplay.current } : undefined);
  const lookup = useAdminControlLookup(scope);
  const [uncertain, setUncertain] = useState(!!restoredInput);
  const [conflict, setConflict] = useState(false);
  const [feedback, setFeedback] = useState("");
  const sending = useRef(false);
  const [receipt, setReceipt] = useState<AdminOperation | null>(null);
  const working = restoring || refreshing || mutation.isPending || lookup.isPending;
  const mustReview = conflict || (changed && !uncertain);
  const reasonField = useAdminReasonField(t($ => $.operations.reason), working || !!snapshot.current, restoredInput?.body.reason);
  const kind = target.action === "alert_silence" ? "alertSilence" : target.action === "alert_thresholds" ? "alertThresholds" : target.action === "inbox" ? "operation" : target.action === "alert" ? "alert" : target.action === "admission" ? "installation" : target.action === "cancel" ? "task" : "collaborationGate";
  const action = target.action === "cancel" ? "cancel" : target.action === "admission" && target.admission === "stopped" ? "stop" : "resume";
  const notice = target.action === "cancel" ? "cancelNotice" : target.action === "admission" && target.admission === "stopped" ? "stopNotice" : "resumeNotice";
  const alertNotice = target.action === "alert" ? target.alertAction === "acknowledge" ? "acknowledgeNotice" : target.alertAction === "assign" ? "assignNotice" : target.requiresResolution ? "closeNotice" : "closeRecoveredNotice" : null;
  const title = target.action === "alert_silence" ? t($ => $.settings.silences[target.end ? "end" : "start"])
    : target.action === "alert_thresholds" ? t($ => $.settings.thresholds.edit) : target.action === "inbox" ? t($ => $.operationInbox.actions[target.reviewAction]) : target.action === "alert" ? t($ => $.alerts[target.alertAction]) : target.action === "collaboration_gate" ? t($ => $.settings.gate.actions[target.gateAction]) : t($ => $.operations[action]);
  const description = target.action === "alert_silence" ? t($ => $.settings.silences[target.end ? "endNotice" : "notice"])
    : target.action === "alert_thresholds" ? t($ => $.settings.thresholds.notice) : target.action === "inbox" ? t($ => $.operationInbox.notices[target.reviewAction]) : alertNotice ? t($ => $.alerts[alertNotice]) : target.action === "collaboration_gate" ? t($ => $.settings.gate.notices[target.gateAction]) : t($ => $.operations[notice]);

  const restoreLookup = lookup.mutateAsync;
  useEffect(() => {
    if (!restoredInput || restoreAttempted.current) return;
    restoreAttempted.current = true;
    void restoreLookup(restoredInput).then(result => {
      if (result) { setReceipt(result); setUncertain(false); void Promise.resolve().then(onRefresh).catch(() => {}); }
      else setFeedback(t($ => $.operations.notRecorded));
    }).catch(() => setFeedback(t($ => $.operations.uncertain))).finally(() => setRestoring(false));
  }, [restoredInput, restoreLookup, onRefresh, t]);

  function accept(result: AdminOperation) {
    setReceipt(result); setUncertain(false);
    // A failed metadata refresh does not invalidate the durable receipt.
    void Promise.resolve().then(onRefresh).catch(() => {});
  }
  async function refreshTarget() {
    setRefreshing(true);
    try { await onRefresh(); onClose(); }
    catch { setFeedback(t($ => $.operations.failed)); }
    finally { setRefreshing(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || working || stale || mustReview) return;
    const values = new FormData(event.currentTarget);
    const reason = reasonField.read();
    if (!reason) return;
    let alertInput: AdminControlInput | null = null;
    if (!snapshot.current && target.action === "inbox") {
      const parsed = inboxReviewChangeSchema.safeParse({
        action: target.reviewAction, expectedVersion: target.version, expectedReviewId: target.reviewId, reason,
        ...(target.reviewAction === "offer" && { recipientId: values.get("assignee"), handoffNote: values.get("handoffNote") }),
      });
      if (!parsed.success) {
        setFeedback(t($ => $.operationInbox.invalid));
        return;
      }
      alertInput = { id: target.id, key, action: "inbox", body: parsed.data };
    }
    if (!snapshot.current && target.action === "alert_silence") {
      const durationMinutes = target.end ? 0 : Number(values.get("durationMinutes"));
      const parsed = alertSilenceChangeSchema.safeParse({
        rule: target.rule, expectedVersion: target.version, durationMinutes, reason,
      });
      if (!parsed.success || (!target.end && durationMinutes === 0)) {
        setFeedback(t($ => $.settings.silences.range));
        return;
      }
      alertInput = { id: target.id, key, action: "alert_silence", body: parsed.data };
    }
    if (!snapshot.current && target.action === "alert_thresholds") {
      const parsed = alertThresholdChangeSchema.safeParse({
        expectedVersion: target.version, queueMinutes: Number(values.get("queueMinutes")),
        runMinutes: Number(values.get("runMinutes")), reason,
        ...(target.offlineMinutes === undefined ? {} : { offlineMinutes: Number(values.get("offlineMinutes")) }),
      });
      if (!parsed.success) {
        setFeedback(t($ => $.settings.thresholds[target.offlineMinutes === undefined ? "range" : "withOfflineRange"]));
        return;
      }
      alertInput = { id: target.id, key, action: "alert_thresholds", body: parsed.data };
    }
    if (!snapshot.current && target.action === "alert") {
      const parsed = adminAlertChangeSchema.safeParse({ action: target.alertAction, expectedVersion: target.version, reason,
        assigneeId: String(values.get("assignee") ?? "") || null,
        resolutionCode: values.get("resolution") ?? undefined, relatedTaskId: String(values.get("relatedTask") ?? "") || null });
      if (!parsed.success) {
        setFeedback(values.get("resolution") === "retry_succeeded" ? t($ => $.alerts.invalidRetry) : t($ => $.operations.failed));
        return;
      }
      alertInput = { id: target.id, key, action: "alert", body: parsed.data };
    }
    const input: AdminControlInput | null = snapshot.current ?? alertInput ?? (target.action === "cancel"
      ? { id: target.id, key, action: "cancel", body: { expectedExecutionFence: target.fence, reason } }
      : target.action === "admission" ? { id: target.id, key, action: "admission", body: { admission: target.admission, expectedAdmissionVersion: target.version, reason } }
      : target.action === "collaboration_gate" ? { id: target.id, key, action: "collaboration_gate", body: { action: target.gateAction, reason } } : null);
    if (!input) return;
    sending.current = true;
    snapshot.current = input;
    setFeedback("");
    try { accept(await mutation.mutateAsync(input)); }
    catch (error) {
      if (error instanceof AdminControlUncertainError || error instanceof AdminControlStoppedError) { setUncertain(true); setFeedback(t($ => $.operations.uncertain)); }
      else if (error instanceof ApiError && error.status === 409) { setConflict(true); setUncertain(false); setFeedback(t($ => $.operations.conflict)); }
      else {
        // A rejected first request is editable. Never loosen a previously uncertain request.
        if (!uncertain && (error instanceof AdminControlDraftError || error instanceof ApiError && error.status === 400)) snapshot.current = null;
        setFeedback(error instanceof AdminControlDraftError ? t($ => $.operations.storageFailed) : t($ => $.operations.failed));
      }
    } finally { sending.current = false; mutation.reset(); }
  }
  async function check() {
    if (!snapshot.current || working || sending.current) return;
    try {
      const result = await lookup.mutateAsync(snapshot.current);
      if (result) accept(result);
      else setFeedback(t($ => $.operations.notRecorded));
    } catch { setFeedback(t($ => $.operations.uncertain)); }
    finally { lookup.reset(); }
  }
  if (receipt) return <div className="space-y-3"><AdminOperationReceipt key={receipt.id} scope={scope} id={receipt.id} initialData={receipt} requestKey={key} targetName={targetName} /><Button variant="ghost" onClick={onClose}>{t($ => $.operations.dismiss)}</Button></div>;
  return <section aria-labelledby={titleId} className="space-y-4 rounded-md border border-surface-border p-5">
    <h2 id={titleId} className="text-body-lg font-semibold">{title}</h2>
    <p className="max-w-prose text-body text-muted-foreground">{description}</p>
    <dl className="grid gap-3 text-body sm:grid-cols-2">
      <div className="min-w-0"><dt className="text-caption text-muted-foreground">{t($ => $.operations.currentTarget)}</dt>
        <dd className="[overflow-wrap:anywhere]">{targetName || t($ => $.audit.targetKinds[kind])}</dd>
      </div>
      {batch?.group && <div className="min-w-0"><dt className="text-caption text-muted-foreground">{t($ => $.installations.group)}</dt>
        <dd className="[overflow-wrap:anywhere]">{batch.group}</dd>
      </div>}
      {target.action === "cancel" && <div><dt className="text-caption text-muted-foreground">{t($ => $.operations.dispatch)}</dt>
        <dd>{target.fence.dispatchedAt ? formatAdminTime(target.fence.dispatchedAt, nav.searchParams.get("timezone") ?? "UTC") : t($ => $.operations.notDispatched)}</dd>
      </div>}
    </dl>
    <TechnicalDetails fields={[
      { label: t($ => $.operations.target), value: target.id },
      { label: t($ => $.operations.version), value: target.action === "cancel" ? target.fence.targetVersion : target.action === "collaboration_gate" ? null : target.version },
      { label: t($ => $.operations.runtime), value: target.action === "cancel" ? target.fence.runtimeId : null },
      { label: t($ => $.operations.key), value: uncertain ? key : null },
    ]} />
    <form className="grid max-w-xl gap-4" onSubmit={submit}>
      {target.action === "inbox" && target.reviewAction === "offer" && <>
        {restoredInput?.action === "inbox"
          ? <TechnicalDetails fields={[{ label: t($ => $.operationInbox.recipient), value: restoredInput.body.recipientId }]} />
          : <AssigneePicker scope={scope} locked={working || !!snapshot.current} handover />}
        <label className="grid gap-1.5 text-caption">
          {t($ => $.operationInbox.note)}
          <Textarea name="handoffNote" required readOnly={working || !!snapshot.current}
            defaultValue={restoredInput?.action === "inbox" ? restoredInput.body.handoffNote : undefined} />
        </label>
      </>}
      {target.action === "alert_silence" && !target.end && <div className="max-w-xs space-y-1.5">
        <label className="grid gap-1.5 text-caption">
          {t($ => $.settings.silences.duration)}
          <Input name="durationMinutes" type="number" inputMode="numeric" required min={1} max={1440} step={1}
            className="min-h-11" readOnly={working || !!snapshot.current}
            defaultValue={restoredInput?.action === "alert_silence" ? restoredInput.body.durationMinutes : 30} />
        </label>
        <p className="text-caption text-muted-foreground">{t($ => $.settings.silences.range)}</p>
      </div>}
      {target.action === "alert" && <AdminAlertFields scope={scope} action={target.alertAction} requiresResolution={target.requiresResolution === true} locked={working || !!snapshot.current} restored={restoredInput?.action === "alert" ? restoredInput.body : undefined} />}
      {target.action === "alert_thresholds" && <div className="space-y-2">
        <div className="grid gap-3 sm:grid-cols-2">
          {([["queueMinutes", "queue", 1, 43200], ["runMinutes", "run", 1, 43200],
            ["offlineMinutes", "offline", 3, 1439]] as const).map(([field, label, min, max]) => target[field] !== undefined &&
            <label key={field} className="grid min-w-0 gap-1.5 text-caption">
              {t($ => $.settings.thresholds[label])}
              <Input name={field} type="number" inputMode="numeric" required min={min} max={max} step={1}
                className="min-h-11" defaultValue={target[field]} readOnly={working || !!snapshot.current} />
            </label>)}
        </div>
        <p className="text-caption text-muted-foreground">{t($ => $.settings.thresholds[target.offlineMinutes === undefined ? "range" : "withOfflineRange"])}</p>
      </div>}
      {reasonField.field}
      {changed && !conflict && !uncertain && <p role="alert" className="text-body">{t($ => $.operations.conflict)}</p>}
      {feedback && <p role="alert" className="text-body">{feedback}</p>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={working || stale || mustReview}>{working ? t($ => $.operations.working) : uncertain ? t($ => $.operations.retryOriginal) : t($ => $.operations.confirm)}</Button>
        {uncertain && <Button type="button" variant="outline" disabled={working} onClick={() => void check()}>{t($ => $.operations.check)}</Button>}
        {mustReview && <Button type="button" variant="outline" disabled={working} onClick={() => void refreshTarget()}>{t($ => $.operations.refreshTarget)}</Button>}
        <Button type="button" variant="ghost" disabled={working || (uncertain && !conflict)} onClick={onClose}>{t($ => $.operations.dismiss)}</Button>
      </div>
    </form>
  </section>;
}
