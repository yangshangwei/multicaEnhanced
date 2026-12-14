"use client";

import { useId, useState } from "react";
import { Bot, ChevronDown, UserRoundX } from "lucide-react";
import type {
  SelectionSource,
  TriageAssignee,
  TriageExecutionContext,
  TriageExecutorCandidate,
  TriageCandidateGroupState,
} from "@multica/core/triage";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { Button } from "@multica/ui/components/ui/button";
import { matchesPinyin } from "../editor/extensions/pinyin-match";
import { PropertyPicker, PickerItem, PickerSection } from "../issues/components/pickers/property-picker";
import { useT } from "../i18n";
import { TRIAGE_CONTROL } from "./triage-ui";

export function TriageExecutorPicker({
  context,
  value,
  source,
  onChange,
  disabled = false,
}: {
  context: TriageExecutionContext;
  value: TriageAssignee;
  source: SelectionSource;
  onChange: (assignee: TriageAssignee) => void;
  disabled?: boolean;
}) {
  const { t } = useT("triage");
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const hasAI = value.type === "agent" || value.type === "squad";
  const candidates = [...context.projectCandidates, ...context.workspaceCandidates];
  const selected = context.selectedAssignment === "valid"
    ? candidates.find((candidate) => candidate.type === value.type && candidate.id === value.id)
    : undefined;
  const selectedName = hasAI
    ? selected?.name ?? t(($) => $.quick_confirm.unavailable_executor)
    : t(($) => $.quick_confirm.choose_executor);
  const filtered = (rows: TriageExecutorCandidate[]) => rows.filter((row) =>
    !query || !!row.name && (row.name.toLowerCase().includes(query) || matchesPinyin(row.name, query)),
  );
  const projectRows = filtered(context.projectCandidates);
  const workspaceRows = filtered(context.workspaceCandidates);
  const choose = (assignee: TriageAssignee) => {
    if (disabled) return;
    onChange(assignee);
    setOpen(false);
  };
  const candidateStatus = (candidate: TriageExecutorCandidate) => candidate.assignment === "valid"
    ? t(($) => $.quick_confirm.runtime[candidate.runtimeReadiness])
    : t(($) => $.quick_confirm.assignment[candidate.assignment]);

  function group(rows: TriageExecutorCandidate[], state: TriageCandidateGroupState, projectGroup: boolean) {
    return <PickerSection label={t(($) => projectGroup ? $.quick_confirm.project_candidates : $.quick_confirm.workspace_candidates)}>
      {state !== "ready" && <div className="space-y-1 px-2 py-2 text-caption text-muted-foreground">
        <p role="status">{t(($) => state === "checking" ? $.quick_confirm.group_checking : $.quick_confirm.group_failed)}</p>
        {state === "check_failed" && <Button
          variant="outline"
          size="sm"
          className={TRIAGE_CONTROL}
          disabled={disabled}
          onClick={projectGroup ? context.retryProjectCandidates : context.retryWorkspaceCandidates}
        >{t(($) => projectGroup ? $.quick_confirm.retry_project : $.quick_confirm.retry_workspace)}</Button>}
      </div>}
      {rows.map((candidate) => {
        const name = candidate.name ?? t(($) => $.quick_confirm.unavailable_executor);
        return <PickerItem
          key={`${candidate.type}:${candidate.id}`}
          optionId={`${listboxId}-${candidate.type}-${candidate.id}`}
          selected={candidate.type === value.type && candidate.id === value.id}
          disabled={disabled || candidate.assignment !== "valid"}
          onClick={() => choose({ type: candidate.type, id: candidate.id })}
          className="items-start"
        >
          <span aria-hidden className="mt-0.5 shrink-0"><ActorAvatar
            name={name}
            initials={name.slice(0, 1)}
            avatarUrl={candidate.avatarUrl}
            isAgent={candidate.type === "agent"}
            isSquad={candidate.type === "squad"}
            size="sm"
          /></span>
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="block break-words font-medium [overflow-wrap:anywhere]">{name}</span>
            <span className="block text-caption text-muted-foreground [overflow-wrap:anywhere]">
              {candidate.isProjectDefault && <>{t(($) => $.quick_confirm.project_default)} · </>}
              {candidateStatus(candidate)}
            </span>
          </span>
        </PickerItem>;
      })}
      {rows.length === 0 && state === "ready" && <p className="px-2 py-2 text-caption text-muted-foreground">
        {t(($) => query ? $.quick_confirm.no_matches : projectGroup ? $.quick_confirm.empty_project : $.quick_confirm.empty_workspace)}
      </p>}
    </PickerSection>;
  }

  return <div className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
      <span className="font-medium" data-required="true">{t(($) => $.quick_confirm.executor)}</span>
      <span className="text-muted-foreground">{t(($) => $.quick_confirm.executor_types)}</span>
    </div>
    <PropertyPicker
      open={!disabled && open}
      onOpenChange={(next) => setOpen(!disabled && next)}
      triggerAriaLabel={t(($) => $.quick_confirm.executor)}
      triggerAriaDescription={selectedName}
      triggerRender={<Button disabled={disabled} aria-required="true" variant="outline" className={`h-auto min-h-12 w-full min-w-0 justify-start gap-3 whitespace-normal px-3 py-3 text-left ${TRIAGE_CONTROL}`} />}
      trigger={<>
        <Bot aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block font-medium [overflow-wrap:anywhere]">{selectedName}</span>
          {hasAI && source.kind === "project-default" && <span className="block text-caption text-muted-foreground">{t(($) => $.quick_confirm.default_source)}</span>}
        </span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </>}
      width="w-[var(--anchor-width)] min-w-0 max-w-[calc(100vw-2rem)]"
      align="start"
      searchable
      searchPlaceholder={t(($) => $.quick_confirm.search_executor)}
      onSearchChange={setSearch}
      listboxId={listboxId}
      listboxLabel={t(($) => $.quick_confirm.choose_executor)}
      navigationResetKey={JSON.stringify([context.projectGroupState, context.workspaceGroupState, candidates.map(({ type, id, assignment, runtimeReadiness }) => [type, id, assignment, runtimeReadiness])])}
    >
      <PickerItem optionId={`${listboxId}-clear`} selected={value.type === null} emptyValue disabled={disabled} onClick={() => choose({ type: null, id: null })}>
        <UserRoundX aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span>{t(($) => $.quick_confirm.clear_assignment)}</span>
      </PickerItem>
      {group(projectRows, context.projectGroupState, true)}
      {group(workspaceRows, context.workspaceGroupState, false)}
    </PropertyPicker>
  </div>;
}
