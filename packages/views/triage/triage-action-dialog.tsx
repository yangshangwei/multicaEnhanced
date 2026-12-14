"use client";
import { IterationCandidate } from "../iterations/iteration-assignment";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, errorCode } from "@multica/core/api";
import { useQuery } from "@tanstack/react-query";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import {
  createTriageRequestId,
  createExecutorSelection,
  transitionExecutorSelection,
  useTriageExecutionContext,
  type TriageAssignee,
  type TriageActionInput,
  triageDetailOptions,
  useTriageAction,
  type TriageItem,
  type TriageActionName,
  type TriageFields,
  type TriageActionResult,
  type TriageSettings,
} from "@multica/core/triage";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { TriageDuplicatePicker } from "./triage-duplicate-picker";
import {
  TriageFieldsEditor,
  TriageField,
  ReviewerSelect,
} from "./triage-fields";
import { duplicateReference, isValidTriageDate, snoozePresets, TRIAGE_CONTROL } from "./triage-ui";
import { useT } from "../i18n";
import { TriageExecuteForm } from "./triage-execute-form";
import { AppLink } from "../navigation";

export function SnoozeInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t, i18n } = useT("triage");
  const customTimeId = useId();
  const [presets] = useState(() => snoozePresets());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const format = (d: Date) =>
    new Intl.DateTimeFormat(i18n.language, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: zone,
    }).format(d);
  const localValue = value
    ? new Date(
        new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60000,
      )
        .toISOString()
        .slice(0, 16)
    : "";
  return (
    <div className="space-y-3">
      <p className="text-caption text-muted-foreground">
        {t(($) => $.timezone, { zone })}
      </p>
      <div className="grid gap-2">
        {(["hour", "tomorrow", "week"] as const).map((key) => (
          <Button
            key={key}
            variant={
              value === presets[key].toISOString() ? "secondary" : "outline"
            }
            className={`${TRIAGE_CONTROL} h-auto justify-between gap-4 whitespace-normal py-2 text-left`}
            onClick={() => onChange(presets[key].toISOString())}
          >
            <span>{t(($) => $[key])}</span>
            <span className="text-caption text-muted-foreground">
              {format(presets[key])}
            </span>
          </Button>
        ))}
      </div>
      <TriageField label={t(($) => $.custom_time)} controlId={customTimeId} required>
        <Input
          id={customTimeId}
          type="datetime-local"
          className={TRIAGE_CONTROL}
          aria-label={t(($) => $.custom_time)}
          required
          value={localValue}
          onChange={(e) => {
            const d = new Date(e.target.value);
            onChange(Number.isNaN(d.getTime()) ? "" : d.toISOString());
          }}
        />
      </TriageField>
    </div>
  );
}

interface TriageActionDialogProps {
  wsId: string;
  item: TriageItem;
  action: TriageActionName;
  settings: TriageSettings;
  onClose: () => void;
  onSuccess: (result: TriageActionResult) => void;
}

/** A new identity gets a fresh draft; the inner lifetime also fences async callbacks. */
export function TriageActionDialog(props: TriageActionDialogProps) {
  return <TriageActionSession key={`${props.wsId}:${props.item.issue.id}:${props.action}`} {...props} />;
}

function TriageActionSession({ wsId, item, action, settings, onClose, onSuccess }: TriageActionDialogProps) {
  const { t } = useT("triage");
  const dialogId = useId();
  const workspace = useCurrentWorkspace();
  const paths = useWorkspacePaths();
  const mutation = useTriageAction(wsId);
  const current = useQuery(triageDetailOptions(wsId, item.issue.id));
  const [revision, setRevision] = useState(item.issue.revision);
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState("");
  const [until, setUntil] = useState("");
  const [reviewer, setReviewer] = useState(item.reviewer_id);
  const [originalAssignee] = useState<TriageAssignee>(() => item.candidate_assignee_type && item.candidate_assignee_id
    ? { type: item.candidate_assignee_type, id: item.candidate_assignee_id }
    : { type: null, id: null });
  const [selection, setSelection] = useState(() => createExecutorSelection({
    status: settings.acceptance_status,
    priority: item.issue.priority,
    project_id: item.candidate_project_id,
    assignee_type: item.candidate_assignee_type,
    assignee_id: item.candidate_assignee_id,
    label_ids: item.issue.labels?.map((l) => l.id),
    start_date: item.issue.start_date,
    due_date: item.issue.due_date,
  }));
  const fields = selection.fields;
  const quickConfirm = action === "accept_and_execute";
  const execution = useTriageExecutionContext(wsId, fields, quickConfirm);
  const [error, setError] = useState("");
  const [revisionConflict, setRevisionConflict] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [processed, setProcessed] = useState(false);
  const [arrangementOpen, setArrangementOpen] = useState(
    () => quickConfirm && settings.require_priority && (!item.issue.priority || item.issue.priority === "none"),
  );
  const [fieldErrors, setFieldErrors] = useState<{ start_date?: string; due_date?: string }>({});
  const [focusField, setFocusField] = useState<{ name: "priority" | "start_date" | "due_date"; requestId: number }>();
  const reasonInput = useRef<HTMLTextAreaElement>(null);
  const intention = useRef<{ signature: string; input: TriageActionInput } | null>(null);
  const inFlight = useRef(false);
  const session = useRef({ generation: 0 });
  useEffect(() => {
    const lifetime = session.current;
    const token = ++lifetime.generation;
    return () => { if (lifetime.generation === token) lifetime.generation++; };
  }, []);
  const accepts = action === "accept" || quickConfirm;
  const needsReason = action === "reject" || action === "reopen";
  const reviewed = processed || (accepts && (item.issue.admission_status !== "pending" ||
    (current.data?.issue.id === item.issue.id && current.data.issue.workspace_id === wsId && current.data.issue.admission_status !== "pending")));
  const locked = submitting || uncertain || reviewed;
  const assignmentValid = !quickConfirm || (execution.selectedAssignment === "valid" && execution.projectAssignment === "valid");
  const proposal = execution.proposal;
  useEffect(() => {
    if (!quickConfirm || locked || inFlight.current || proposal?.readiness !== "ready") return;
    const token = session.current.generation;
    const event = { type: "default-ready" as const, projectId: proposal.projectId, squadId: proposal.squadId, projectEpoch: selection.projectEpoch };
    setSelection(state => session.current.generation === token && !inFlight.current
      ? transitionExecutorSelection(state, event, originalAssignee) : state);
  }, [quickConfirm, locked, proposal?.projectId, proposal?.squadId, proposal?.readiness, selection.projectEpoch, originalAssignee]);

  const changeFields = (next: TriageFields) => {
    if (locked || inFlight.current) return;
    setSelection(state => ({ ...state, fields: next }));
    setFieldErrors({});
  };
  const changeArrangement = (next: TriageFields) => {
    if (locked || inFlight.current) return;
    const { assignee_type: _type, assignee_id: _id, project_id: _project, ...arrangement } = next;
    setSelection(state => transitionExecutorSelection(state, { type: "fields-change", fields: arrangement }, originalAssignee));
    setFieldErrors({});
  };
  const close = () => {
    if (inFlight.current || uncertain) return;
    session.current.generation++;
    onClose();
  };
  const focusArrangement = (name: "priority" | "start_date" | "due_date") => {
    if (quickConfirm) {
      setArrangementOpen(true);
      setFocusField(previous => ({ name, requestId: (previous?.requestId ?? 0) + 1 }));
    } else {
      document.getElementById(`triage-${name.replaceAll("_", "-")}-field`)
        ?.querySelector<HTMLElement>("button,input")?.focus();
    }
  };
  const transmit = async (input: TriageActionInput) => {
    if (inFlight.current) return;
    const token = session.current.generation;
    const reconciling = uncertain;
    inFlight.current = true;
    setSubmitting(true);
    setError("");
    setRevisionConflict(false);
    try {
      const result = await mutation.mutateAsync({ id: item.issue.id, input });
      if (session.current.generation !== token) return;
      if ((input.action === "accept" || input.action === "accept_and_execute") &&
        (result.item.issue.id !== item.issue.id || result.action.action !== input.action || result.item.issue.admission_status !== "accepted" ||
          (input.action === "accept" ? result.action.execution_status !== "not_requested" :
            !["pending", "failed", "queued"].includes(result.action.execution_status) ||
              (result.action.execution_status === "queued" && !result.action.task_id)))) {
        setUncertain(true);
        setError(t(($) => $.uncertain_result));
        return;
      }
      setUncertain(false);
      onSuccess(result);
      if (session.current.generation === token) { session.current.generation++; onClose(); }
    } catch (e) {
      if (session.current.generation !== token) return;
      const conflict = errorCode(e) === "revision_conflict" || (e instanceof ApiError && e.status === 409 &&
        /triage item changed|resource changed concurrently|item is no longer awaiting triage/i.test(e.message));
      setRevisionConflict(conflict);
      // An explicit preacceptance rejection resolves the request; transport/5xx/parse failures do not.
      setUncertain(reconciling || !(e instanceof ApiError && e.status >= 400 && e.status < 500 && ![408, 499].includes(e.status)));
      setError(e instanceof Error ? e.message : t(($) => $.failed));
      if (e instanceof ApiError && /start_date|due_date/.test(e.message)) {
        if (/start_date must not be after due_date/.test(e.message)) {
          setFieldErrors({ start_date: t(($) => $.start_date_after_due_date), due_date: t(($) => $.due_date_before_start_date) });
          focusArrangement("start_date");
        } else {
          const field = e.message.includes("start_date") ? "start_date" : "due_date";
          setFieldErrors({ [field]: e.message });
          focusArrangement(field);
        }
      } else if (e instanceof ApiError && /priority/.test(e.message)) focusArrangement("priority");
    } finally {
      if (session.current.generation === token) { inFlight.current = false; setSubmitting(false); }
    }
  };
  const submitDecision = async (decision: TriageActionName) => {
    if (inFlight.current || reviewed) return;
    if (uncertain) {
      if (!quickConfirm && intention.current) await transmit(intention.current.input);
      return;
    }
    const accepting = decision === "accept" || decision === "accept_and_execute";
    if (accepting && (!assignmentValid || (decision === "accept_and_execute" && !execution.canExecute))) return;
    setError("");
    setRevisionConflict(false);
    if ((needsReason && !reason.trim()) || reason.trim().length > 2000) {
      setError(t(($) => $.reason_required));
      reasonInput.current?.focus();
      return;
    }
    if (accepting && settings.require_priority && (!fields.priority || fields.priority === "none")) {
      setError(t(($) => $.priority_required));
      focusArrangement("priority");
      return;
    }
    if (accepting) {
      const errors: typeof fieldErrors = {};
      if (fields.start_date && !isValidTriageDate(fields.start_date)) errors.start_date = t(($) => $.invalid_start_date);
      if (fields.due_date && !isValidTriageDate(fields.due_date)) errors.due_date = t(($) => $.invalid_due_date);
      if (!errors.start_date && !errors.due_date && fields.start_date && fields.due_date && fields.start_date > fields.due_date) {
        errors.start_date = t(($) => $.start_date_after_due_date);
        errors.due_date = t(($) => $.due_date_before_start_date);
      }
      setFieldErrors(errors);
      if (errors.start_date || errors.due_date) {
        setError(errors.start_date ?? errors.due_date ?? "");
        focusArrangement(errors.start_date ? "start_date" : "due_date");
        return;
      }
    }
    if (decision === "snooze" && (!until || new Date(until).getTime() <= Date.now() || new Date(until).getTime() > Date.now() + 90 * 86400000)) {
      setError(t(($) => $.invalid_snooze));
      return;
    }
    let duplicateId: string | undefined;
    if (decision === "duplicate") {
      try {
        duplicateId = duplicateReference(target, workspace?.slug ?? "");
        if (!duplicateId || duplicateId === item.issue.id || duplicateId === item.issue.identifier) throw new Error();
      } catch { setError(t(($) => $.invalid_duplicate_link)); return; }
    }
    const payload = {
      expected_revision: revision, action: decision, reason: reason.trim() || undefined,
      fields: accepting ? fields : undefined, duplicate_issue_id: duplicateId,
      snoozed_until: decision === "snooze" ? until : undefined,
      reviewer_id: decision === "assign_reviewer" ? reviewer : undefined,
    };
    const signature = JSON.stringify(payload);
    if (intention.current?.signature !== signature)
      intention.current = { signature, input: { ...payload, request_id: createTriageRequestId() } };
    await transmit(intention.current.input);
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent showCloseButton={!submitting && !uncertain} className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0 pr-24">
          <DialogTitle>{t(($) => $[action])}</DialogTitle>
          <DialogDescription className="break-words">{item.issue.identifier} · {item.issue.title}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain pr-1">
          {quickConfirm ? (
            <TriageExecuteForm wsId={wsId} fields={fields} source={selection.source} context={execution}
              originalAssignee={originalAssignee} disabled={locked} requirePriority={settings.require_priority}
              iterationAssignment={settings.iteration_assignment}
              onChange={changeArrangement}
              onProjectChange={projectId => { if (!locked && !inFlight.current) setSelection(state => transitionExecutorSelection(state, { type: "project-change", projectId }, originalAssignee)); }}
              onSelectAssignee={assignee => { if (!locked && !inFlight.current) setSelection(state => transitionExecutorSelection(state, { type: "user-select", assignee }, originalAssignee)); }}
              arrangementOpen={arrangementOpen} onArrangementOpenChange={setArrangementOpen} errors={fieldErrors} focusField={focusField} />
          ) : accepts && <>
            <p className="text-body text-muted-foreground">{t(($) => $.accept_hint)}</p>
            <TriageFieldsEditor wsId={wsId} fields={fields} onChange={changeFields} requirePriority={settings.require_priority} disabled={locked} errors={fieldErrors} />
            {settings.iteration_assignment === true && <IterationCandidate wsId={wsId} value={fields.current_iteration_id} disabled={locked} onChange={id => changeFields({ ...fields, current_iteration_id: id })} />}
          </>}
          {action === "duplicate" && <>
            <p className="text-body text-muted-foreground">{t(($) => $.duplicate_hint)}</p>
            <TriageField label={t(($) => $.duplicate_target)} required>
              <fieldset disabled={locked} className="min-w-0"><TriageDuplicatePicker wsId={wsId} workspaceSlug={workspace?.slug ?? ""} excludeId={item.issue.id} value={target} onChange={value => { if (!locked) setTarget(value); }} /></fieldset>
            </TriageField>
          </>}
          {(needsReason || accepts || action === "duplicate") && <TriageField
            controlId={`${dialogId}-reason`}
            label={quickConfirm ? t(($) => $.triage_note_optional) : t(($) => $.reason)}
            required={needsReason}
          >
            <Textarea id={`${dialogId}-reason`} ref={reasonInput} aria-label={quickConfirm ? t(($) => $.triage_note_optional) : t(($) => $.reason)}
              required={needsReason} aria-required={needsReason || undefined}
              aria-invalid={needsReason && error === t(($) => $.reason_required) ? true : undefined}
              value={reason} maxLength={2000} rows={quickConfirm ? 2 : undefined} disabled={locked}
              className={quickConfirm ? "min-h-16 resize-y leading-6" : "min-h-64 resize-y leading-6 group-data-[maximized=true]/popup:min-h-[50dvh]"}
              onChange={e => setReason(e.target.value)} autoFocus={needsReason} />
            {quickConfirm && <p className="text-caption text-muted-foreground">{t(($) => $.triage_note_hint)}</p>}
          </TriageField>}
          {action === "snooze" && <fieldset disabled={locked}><SnoozeInput value={until} onChange={setUntil} /></fieldset>}
          {action === "assign_reviewer" && <ReviewerSelect wsId={wsId} value={reviewer} onChange={setReviewer} disabled={locked} />}
          {reviewed && <div role="status" className="space-y-2 text-body"><p>{t(($) => $.already_processed)}</p><AppLink className="underline" href={paths.issueDetail(item.issue.id)}>{t(($) => $.open_task)}</AppLink></div>}
          {uncertain && <div role="status" className="space-y-2 text-body"><p>{t(($) => $.uncertain_result)}</p>
            <Button variant="outline" className={TRIAGE_CONTROL} disabled={submitting} onClick={() => { if (intention.current) void transmit(intention.current.input); }}>{t(($) => $.retry_original_request)}</Button>
          </div>}
          {error && <div role="alert" className="space-y-2 text-body"><p className="text-destructive">{error}</p>
            {revisionConflict && !uncertain && <><p>{t(($) => $.refresh_conflict)}</p>
              <Button variant="outline" className={TRIAGE_CONTROL} disabled={submitting} onClick={async () => {
                if (inFlight.current || uncertain) return;
                const token = session.current.generation;
                inFlight.current = true;
                setSubmitting(true);
                try {
                  const result = await current.refetch();
                  if (session.current.generation !== token) return;
                  if (result.isError) { setError(result.error.message); return; }
                  if (!result.isSuccess || result.isPlaceholderData || result.fetchStatus === "paused" || !result.data || result.data.issue.id !== item.issue.id || result.data.issue.workspace_id !== wsId) return;
                  if (result.data.issue.admission_status !== "pending" && accepts) setProcessed(true);
                  setRevision(result.data.issue.revision); intention.current = null; setRevisionConflict(false); setError("");
                } catch (e) {
                  if (session.current.generation === token) setError(e instanceof Error ? e.message : t(($) => $.failed));
                } finally {
                  if (session.current.generation === token) { inFlight.current = false; setSubmitting(false); }
                }
              }}>{t(($) => $.refresh)}</Button></>}
          </div>}
        </div>
        <DialogFooter className="shrink-0 flex-wrap">
          {quickConfirm && <p className="w-full text-caption text-muted-foreground">{t(($) => $.immediate_submit_hint)}</p>}
          {quickConfirm && <Button variant="outline" className={`${TRIAGE_CONTROL} h-auto whitespace-normal sm:mr-auto`} disabled={locked || !assignmentValid} onClick={() => void submitDecision("accept")}>{t(($) => $.accept_only)}</Button>}
          <Button variant="outline" className={TRIAGE_CONTROL} disabled={submitting || uncertain} onClick={close}>{t(($) => $.cancel)}</Button>
          <Button className={`${TRIAGE_CONTROL} h-auto whitespace-normal`} disabled={submitting || reviewed || (quickConfirm && (uncertain || !assignmentValid || !execution.canExecute))} onClick={() => void submitDecision(action)}>
            {submitting ? t(($) => $.submitting) : t(($) => $[action])}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
