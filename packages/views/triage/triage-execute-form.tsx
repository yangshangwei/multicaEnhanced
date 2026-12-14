"use client";

import { useEffect, useId, useRef } from "react";
import { ChevronDown } from "lucide-react";
import type {
  SelectionSource,
  TriageAssignee,
  TriageExecutionContext,
  TriageFields,
} from "@multica/core/triage";
import { Button } from "@multica/ui/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ProjectPicker } from "../projects/components/project-picker";
import { IterationCandidate } from "../iterations/iteration-assignment";
import { useStatusLabel } from "../issues/utils/status-label";
import { useT } from "../i18n";
import { TriageField, TriageFieldsEditor } from "./triage-fields";
import { TriageExecutionSummary } from "./triage-execution-preview";
import { TriageExecutorPicker } from "./triage-executor-picker";
import { TRIAGE_CONTROL } from "./triage-ui";

export function TriageExecuteForm({
  wsId,
  fields,
  onChange,
  onProjectChange,
  onSelectAssignee,
  originalAssignee,
  source,
  context,
  disabled = false,
  requirePriority = false,
  iterationAssignment = false,
  arrangementOpen,
  onArrangementOpenChange,
  errors,
  focusField,
}: {
  wsId: string;
  fields: TriageFields;
  onChange: (fields: TriageFields) => void;
  onProjectChange: (projectId: string | null) => void;
  onSelectAssignee: (assignee: TriageAssignee) => void;
  originalAssignee: TriageAssignee;
  source: SelectionSource;
  context: TriageExecutionContext;
  disabled?: boolean;
  requirePriority?: boolean;
  iterationAssignment?: boolean;
  arrangementOpen: boolean;
  onArrangementOpenChange: (open: boolean) => void;
  errors?: { start_date?: string; due_date?: string };
  focusField?: { name: "priority" | "start_date" | "due_date"; requestId: number };
}) {
  const { t } = useT("triage");
  const labelOfStatus = useStatusLabel(wsId);
  const id = useId();
  const formRef = useRef<HTMLDivElement>(null);
  const handledFocusRequest = useRef<number | null>(null);
  const assignee: TriageAssignee = fields.assignee_type && fields.assignee_id
    ? { type: fields.assignee_type, id: fields.assignee_id }
    : { type: null, id: null };
  const hasAI = assignee.type === "agent" || assignee.type === "squad";
  const originalMember = originalAssignee.type === "member" && context.membersState === "ready"
    ? context.members.find((member) => member.user_id === originalAssignee.id)
    : undefined;
  const memberName = originalMember?.name || originalMember?.email || t(($) => $.removed_member);
  const executorName = context.selectedAssignment === "valid"
    ? (assignee.type === "squad" ? context.squad?.name : context.agent?.name) ?? t(($) => $.quick_confirm.unavailable_executor)
    : t(($) => $.quick_confirm.unavailable_executor);
  const invalidAssignment = context.selectedAssignment === "unavailable" || context.selectedAssignment === "invoke_denied";
  const restoresMember = originalMember && (assignee.type !== "member" || assignee.id !== originalAssignee.id);

  useEffect(() => {
    if (!focusField || disabled || handledFocusRequest.current === focusField.requestId) return;
    if (!arrangementOpen) {
      onArrangementOpenChange(true);
      return;
    }
    const frame = requestAnimationFrame(() => {
      const suffix = focusField.name === "priority" ? "priority" : focusField.name === "start_date" ? "start-date" : "due-date";
      const field = formRef.current?.querySelector<HTMLElement>(`[id="${id}-${suffix}-field"]`);
      const control = field?.querySelector<HTMLElement>("input,button");
      if (control) {
        control.focus();
        handledFocusRequest.current = focusField.requestId;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [arrangementOpen, disabled, focusField, id, onArrangementOpenChange]);

  return <div ref={formRef} className="min-w-0 space-y-4">
    <div className="grid min-w-0 gap-2">
      <TriageField label={t(($) => $.project)}>
        <ProjectPicker
          projectId={fields.project_id ?? null}
          onUpdate={(next) => { if (!disabled) onProjectChange(next.project_id ?? null); }}
          disabled={disabled}
          triggerAriaLabel={t(($) => $.project)}
          triggerRender={<Button disabled={disabled} variant="outline" className={`h-auto min-w-0 max-w-full justify-start whitespace-normal py-2 ${TRIAGE_CONTROL}`} />}
        />
      </TriageField>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
        <span>{t(($) => $.priorities[fields.priority ?? "none"])}</span>
        <span>{t(($) => $.quick_confirm.accepted_status, { status: labelOfStatus(fields.status ?? "backlog") })}</span>
      </p>
    </div>

    <TriageExecutorPicker context={context} value={assignee} source={source} onChange={onSelectAssignee} disabled={disabled} />
    {originalAssignee.type === "member" && hasAI && <p role="status" className="text-caption text-muted-foreground">
      {t(($) => $.quick_confirm.reassign, { member: memberName, executor: executorName })}
    </p>}
    {originalMember && assignee.type === "member" && assignee.id === originalAssignee.id && <p className="text-caption text-muted-foreground">
      {t(($) => $.quick_confirm.keep_member, { name: memberName })}
    </p>}
    {context.selectedAssignment !== "valid" && <p role="status" className="text-caption text-destructive">
      {t(($) => $.quick_confirm.assignment[context.selectedAssignment])}
    </p>}
    {(invalidAssignment || restoresMember) && <div className="flex flex-wrap gap-2">
      {invalidAssignment && <Button disabled={disabled} variant="outline" className={TRIAGE_CONTROL} onClick={() => onSelectAssignee({ type: null, id: null })}>
        {t(($) => $.quick_confirm.remove_invalid_assignment)}
      </Button>}
      {restoresMember && <Button disabled={disabled} variant="outline" className={TRIAGE_CONTROL} onClick={() => onSelectAssignee(originalAssignee)}>
        {t(($) => $.quick_confirm.restore_member, { name: memberName })}
      </Button>}
    </div>}
    {source.kind === "initial" && !hasAI && context.proposal && context.proposal.readiness !== "ready" && <p className="text-caption text-muted-foreground">
      {t(($) => $.quick_confirm.default_unavailable)}
    </p>}
    <TriageExecutionSummary prerequisites={context} />

    <Collapsible open={arrangementOpen} onOpenChange={onArrangementOpenChange} className="min-w-0 space-y-3">
      <CollapsibleTrigger className={`flex w-full min-w-0 items-center gap-2 rounded-md py-1 text-left text-body font-medium ${TRIAGE_CONTROL}`}>
        <ChevronDown aria-hidden className={`size-4 shrink-0 transition-transform ${arrangementOpen ? "rotate-180" : ""}`} />
        <span>{t(($) => $.quick_confirm.arrangement)}</span>
        <span className="min-w-0 text-caption font-normal text-muted-foreground [overflow-wrap:anywhere]">{t(($) => $.quick_confirm.arrangement_hint)}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 space-y-4">
        <TriageFieldsEditor
          wsId={wsId}
          fields={fields}
          onChange={onChange}
          showProject={false}
          showAssignee={false}
          requirePriority={requirePriority}
          disabled={disabled}
          pickerAffordance
          idPrefix={id}
          errors={errors}
        />
        {iterationAssignment && <IterationCandidate
          wsId={wsId}
          value={fields.current_iteration_id}
          onChange={(current_iteration_id) => { if (!disabled) onChange({ ...fields, current_iteration_id }); }}
          disabled={disabled}
        />}
        <p className="text-caption text-muted-foreground">{t(($) => $.quick_confirm.dates_hint)}</p>
      </CollapsibleContent>
    </Collapsible>
  </div>;
}
