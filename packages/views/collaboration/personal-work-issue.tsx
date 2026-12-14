"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "@multica/core/api";
import { collaborationKeys, collaborationWriteContext, deriveCollaborationDetailState, personalWorkIssueOptions, preparePersonalWorkCreation, executePersonalWorkCreation, personalWorkPlainText, preparePersonalWorkTransfer, readPersonalWorkCreations, readPersonalWorkForm, savePersonalWorkForm, personalWorkDraftRevision, subscribePersonalWorkDrafts, isCollaborationScopeCurrent, personalWorkMaterialsOptions, personalWorkMaterialSelection, PersonalWorkReceiptCleanupError, isPersonalWorkCreationSettled, sendCollaborationAction, useCollaborationStatusOptions, type PersonalWorkCreationDraft, type PersonalWorkIssue, type PersonalWorkForm, type CollaborationIssue, type CollaborationScope } from "@multica/core/collaboration";
import { projectListOptions } from "@multica/core/projects/queries";
import { workspaceListOptions, agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { useIssueDraftStore } from "@multica/core/issues/stores/draft-store";
import { isAgentRuntimeBound } from "@multica/core/agents";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { WorkspaceSlugProvider, paths } from "@multica/core/paths";
import type { Workspace } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Dialog, DialogContent, DialogTitle } from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { AlertCircle, ArrowUpRight, Bot, Check, ChevronDown, Cpu, FileText, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { StatusIcon } from "../issues/components/status-icon";
import { useStatusLabel } from "../issues/utils/status-label";
import { useStatusOptions, type StatusOption } from "../issues/utils/status-options";
import { PersonalWorkWorkspacePicker } from "./personal-work-workspace-picker";
import { StatusPicker } from "../issues/components/pickers/status-picker";
import { QuickCreateActorPicker } from "../modals/quick-create-actor-picker";
import { ActorAvatar } from "../common/actor-avatar";
import { useNavigation } from "../navigation";
import { useT } from "../i18n";
import { useCollaborationLabels } from "./labels";
import { KnowledgeSelect } from "./knowledge-controls";
import { PersonalWorkMaterials } from "./personal-work-materials";

export interface PersonalWorkIssueSlots {
  toolbarAction: ReactNode;
  statusPanel: ReactNode;
}

export function PersonalWorkIssueLayout({ scope, issue, children }: { scope: CollaborationScope; issue: CollaborationIssue; children: (slots: PersonalWorkIssueSlots) => ReactNode }) {
  return <PersonalWorkIssueContent key={`${scope.apiScope}:${scope.userId}:${issue.id}`} scope={scope} issue={issue}>{children}</PersonalWorkIssueContent>;
}

export function PersonalWorkIssueEntry({ scope, issue }: { scope: CollaborationScope; issue: CollaborationIssue }) {
  return <PersonalWorkIssueLayout scope={scope} issue={issue}>
    {({ toolbarAction, statusPanel }) => (toolbarAction || statusPanel) ? <div className="space-y-2">{statusPanel}{toolbarAction}</div> : null}
  </PersonalWorkIssueLayout>;
}

function PersonalWorkIssueContent({ scope, issue, children }: { scope: CollaborationScope; issue: CollaborationIssue; children: (slots: PersonalWorkIssueSlots) => ReactNode }) {
  const { t } = useT("collaboration");
  const navigation = useNavigation();
  const client = useQueryClient();
  const eligible = issue.personal_work_issue_version === 1 && issue.human_delivery_version === 1 && issue.handler.user_id === scope.userId;
  const options = personalWorkIssueOptions(client, scope, issue.id);
  const query = useQuery({ ...options, enabled: eligible && options.enabled });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [refused, setRefused] = useState(false);
  useSyncExternalStore(subscribePersonalWorkDrafts, personalWorkDraftRevision, () => 0);
  useEffect(() => {
    if (eligible) return;
    setOpen(false);
    setFailed(false);
    setConflict(false);
    setRefused(false);
  }, [eligible]);
  if (!eligible) return <>{children({ toolbarAction: null, statusPanel: null })}</>;
  let retained: PersonalWorkCreationDraft[] = [];
  try { retained = readPersonalWorkCreations({ ...scope, issueId: issue.id }); } catch { /* The creation dialog shows storage failure. */ }
  const decision = issue.delivery?.latest?.decision;
  function navigate(result: PersonalWorkIssue) {
    if (result.inputs_receipt?.outcome === "refused") setRefused(true);
    if (isCollaborationScopeCurrent(scope) && result.state === "available") navigation.push(paths.workspace(result.work_issue.workspace_slug).issueDetail(result.work_issue.id));
  }
  async function continueWork(withRevision: boolean) {
    setBusy(true); setFailed(false);
    try {
      const fresh = await query.refetch();
      if (fresh.error || !fresh.data || fresh.data.state !== "available" || !isCollaborationScopeCurrent(scope)) throw new Error("Work issue unavailable");
      if (withRevision && decision?.kind === "returned" && decision.target_user_id === scope.userId && decision.reason) {
        preparePersonalWorkTransfer({ ...scope, issueId: issue.id }, { kind: "revision", target: { workspaceId: fresh.data.work_issue.workspace_id, issueId: fresh.data.work_issue.id }, decisionId: `${decision.submission_id}:${decision.event_seq}`, content: decision.reason });
      }
      navigate(fresh.data);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  const data = !query.error ? query.data ?? null : null;
  const isClosed = issue.status_category === "done" || issue.status_category === "cancelled";
  const toolbarAction = data !== null && data.state === "create" && !isClosed
    ? <Button variant="ghost" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" onClick={() => setOpen(true)}>
        <Bot aria-hidden="true" className="size-3.5 text-muted-foreground" />
        {t(($) => $.personalWork.useAgent)}
      </Button>
    : null;
  const hasStatusContent = Boolean(
    query.error ||
    (data !== null && (
      (retained.length > 0 && !open) ||
      conflict ||
      refused ||
      failed ||
      data.state === "unavailable" ||
      data.state === "available"
    )),
  );
  const statusPanel = hasStatusContent ? <div role="region" aria-label={t(($) => $.personalWork.sectionTitle)} className="space-y-2">
    {query.error && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.personalWork.failed)} <Button variant="link" onClick={() => void query.refetch()}>{t(($) => $.personalWork.refresh)}</Button></p>}
    {!query.error && retained.length > 0 && !open && retained.map((draft) => <PersonalWorkRecovery key={draft.input.request_id} scope={scope} draft={draft} navigate={navigate} />)}
    {!query.error && conflict && <p role="status">{t(($) => $.personalWork.existing)}</p>}
    {!query.error && refused && <p role="status">{t(($) => $.personalWork.sealedRefused)}</p>}
    {!query.error && query.data?.state === "unavailable" && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.personalWork.unavailable)}</p>}
    {!query.error && query.data?.state === "available" && <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <span className="inline-flex min-w-0 items-center gap-2 text-body [overflow-wrap:anywhere]"><Bot aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /><span>{t(($) => $.personalWork.linked, { identifier: query.data.work_issue.identifier })}</span></span>
      <div className="flex min-w-0 flex-wrap items-center gap-2"><Button variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" disabled={busy} onClick={() => void continueWork(false)}>{t(($) => $.personalWork.continue)}<ArrowUpRight aria-hidden="true" className="size-3.5" /></Button>
        {decision?.kind === "returned" && decision.target_user_id === scope.userId && decision.reason && <Button variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" disabled={busy} onClick={() => void continueWork(true)}>{t(($) => $.personalWork.revision)}</Button>}
      </div>
    </div>}
    {!query.error && query.data?.state === "available" && query.data.work_issue.project_id && <Button type="button" variant="link" onClick={() => {
      if (query.data?.state === "available" && query.data.work_issue.project_id) navigation.push(paths.workspace(query.data.work_issue.workspace_slug).projectDetail(query.data.work_issue.project_id));
    }}>{t(($) => $.personalWork.project)}</Button>}
    {!query.error && query.data?.input_summary?.sources.length ? <p className="text-caption text-muted-foreground">{t(($) => $.personalWork.selectedSources)}: {query.data.input_summary.sources.map((source) =>
      `${source.kind === "memory" ? t(($) => $.memory.title) : t(($) => $.knowledge.comment)} · ${t(($) => $.knowledge.version, { version: source.version })}`).join(" / ")}</p> : null}
    {!query.error && failed && <p role="alert">{t(($) => $.personalWork.failed)}</p>}
  </div> : null;
  return <>
    {children({ toolbarAction, statusPanel })}
    {query.data && <Dialog open={open} onOpenChange={setOpen}>{open && <PersonalWorkCreation scope={scope} issue={issue} inputsSupported={query.data.personal_work_inputs_version === 1} close={() => setOpen(false)} navigate={navigate} onConflict={() => { setConflict(true); setOpen(false); }} />}</Dialog>}
  </>;
}

function PersonalWorkDialogHeader({
  title,
  sourceWorkspaceName,
  doneCount,
  totalCount,
  readyLabel,
  progressLabel,
}: {
  title: string;
  sourceWorkspaceName?: string;
  doneCount: number;
  totalCount: number;
  readyLabel: string;
  progressLabel: string;
}) {
  const allDone = totalCount > 0 && doneCount >= totalCount;
  return <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-surface-border bg-surface-raised px-5 py-3.5 pr-20">
    <div className="flex min-w-0 items-center gap-2.5">
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-brand/25 bg-brand/8 text-brand dark:border-brand/40 dark:bg-brand/14">
        <Bot className="size-4" />
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <DialogTitle className="truncate text-title-sm font-semibold text-foreground">{title}</DialogTitle>
        {sourceWorkspaceName && <span className="inline-flex max-w-44 shrink-0 items-center truncate rounded-md border border-border bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">{sourceWorkspaceName}</span>}
      </div>
    </div>
    <div className={cn("inline-flex shrink-0 items-center gap-2 rounded-4xl border px-2.5 py-1 text-caption transition-colors motion-reduce:transition-none", allDone ? "border-success/35 bg-success/10 text-success-foreground" : "border-border bg-muted/60 text-muted-foreground")}>
      <span aria-hidden="true" className="flex items-center gap-1">
        {Array.from({ length: totalCount }, (_, index) => (
          <span key={index} className={cn("h-1.5 w-2.5 rounded-full transition-colors motion-reduce:transition-none", index < doneCount ? (allDone ? "bg-success" : "bg-brand") : "bg-border")} />
        ))}
      </span>
      <span className="font-mono text-micro font-medium tabular-nums">{allDone ? readyLabel : progressLabel}</span>
    </div>
  </div>;
}

function FieldHeader({
  label,
  htmlFor,
  required = false,
  done = false,
  requiredText,
  optionalText,
  trailing,
}: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  done?: boolean;
  requiredText?: string;
  optionalText?: string;
  trailing?: ReactNode;
}) {
  return <div className="flex items-center justify-between gap-2">
    <div className="flex min-w-0 items-center gap-1">
      {htmlFor
        ? <label htmlFor={htmlFor} className="text-label font-medium text-foreground">{label}</label>
        : <span className="text-label font-medium text-foreground">{label}</span>}
      {required && <span aria-hidden="true" className="text-label font-semibold text-destructive">*</span>}
    </div>
    <div className="flex shrink-0 items-center gap-2">
      {trailing}
      {required && (
        done
          ? <span aria-hidden="true" className="inline-flex items-center text-success-foreground"><Check className="size-3.5" /></span>
          : requiredText && <span aria-hidden="true" className="inline-flex items-center rounded-4xl border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-micro font-medium text-warning-foreground">{requiredText}</span>
      )}
      {!required && optionalText && <span aria-hidden="true" className="text-micro text-muted-foreground">{optionalText}</span>}
    </div>
  </div>;
}

function AlertBanner({ children }: { children: ReactNode }) {
  return <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-caption text-destructive-foreground">
    <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
    <div className="min-w-0 flex-1 space-y-1.5">{children}</div>
  </div>;
}

function PersonalWorkCreation({ scope, issue, inputsSupported, close, navigate, onConflict }: { scope: CollaborationScope; issue: CollaborationIssue; inputsSupported: boolean; close: () => void; navigate: (result: PersonalWorkIssue) => void; onConflict: () => void }) {
  const { t } = useT("collaboration");
  const workspaces = useQuery(workspaceListOptions());
  const [workspaceId, setWorkspaceId] = useState("");
  const [creating, setCreating] = useState(false);
  const restoreWorkspaceFocus = useRef(false);
  const workspaceTriggerRef = useCallback((node: HTMLButtonElement | null) => {
    if (node && restoreWorkspaceFocus.current) {
      restoreWorkspaceFocus.current = false;
      node.focus();
    }
  }, []);
  const accessDenied = workspaces.error instanceof ApiError && (workspaces.error.status === 401 || workspaces.error.status === 403);
  const workspace = accessDenied ? undefined : workspaces.data?.find((item) => item.id === workspaceId);
  useSyncExternalStore(subscribePersonalWorkDrafts, personalWorkDraftRevision, () => 0);
  const draftScope = { server: scope.server, userId: scope.userId, issueId: issue.id };
  let pending: PersonalWorkCreationDraft[] = [];
  let storageFailed = false;
  try { pending = readPersonalWorkCreations(draftScope); } catch { storageFailed = true; }
  const locked = creating || pending.length > 0 || storageFailed;
  const totalRequired = inputsSupported ? 6 : 4;
  const workspaceFields = <>
    {storageFailed && <AlertBanner><p>{t(($) => $.personalWork.storageError)}</p></AlertBanner>}
    {pending.map((draft) => <PersonalWorkRecovery key={draft.input.request_id} scope={scope} draft={draft} navigate={navigate} />)}
    <PersonalWorkWorkspacePicker
      workspaces={accessDenied ? [] : workspaces.data ?? []}
      selectedId={workspaceId}
      triggerRef={workspaceTriggerRef}
      onSelect={(value) => {
        if (locked) return;
        restoreWorkspaceFocus.current = value !== workspaceId;
        setWorkspaceId(value);
      }}
      disabled={locked}
      pending={workspaces.isPending}
      error={workspaces.isError}
      hasData={!accessDenied && workspaces.data !== undefined}
      onRetry={() => { void workspaces.refetch(); }}
      required
    />
  </>;
  return <DialogContent className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl lg:max-w-5xl" style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
    {workspace ? <WorkspaceSlugProvider slug={workspace.slug}><PersonalWorkCreationFields key={workspace.id} scope={scope} issue={issue} inputsSupported={inputsSupported} workspace={workspace} workspaceFields={workspaceFields} locked={locked} onBusyChange={setCreating} navigate={navigate} onConflict={onConflict} onCancel={close} /></WorkspaceSlugProvider>
      : <>
        <PersonalWorkDialogHeader
          title={t(($) => $.personalWork.title)}
          sourceWorkspaceName={issue.source_workspace?.name}
          doneCount={0}
          totalCount={totalRequired}
          readyLabel={t(($) => $.personalWork.readinessComplete)}
          progressLabel={t(($) => $.personalWork.readinessProgress, { done: 0, total: totalRequired })}
        />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background px-5 py-4">
          <div className="grid gap-4 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <section className="min-w-0 space-y-3 rounded-xl border border-surface-border bg-card p-4">
              <div className="flex items-center gap-2">
                <Cpu aria-hidden="true" className="size-4 text-muted-foreground" />
                <h3 className="text-label font-semibold text-foreground">{t(($) => $.personalWork.sectionRouting)}</h3>
              </div>
              {workspaceFields}
              <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-caption text-muted-foreground">{t(($) => $.personalWork.workspaceUnselectedHint)}</p>
            </section>
            <section className="min-w-0 space-y-2.5 rounded-xl border border-surface-border bg-card p-4 text-caption" aria-label={t(($) => $.personalWork.previewTitle)}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="size-2 rounded-full bg-faint-foreground" />
                  <h3 className="text-label font-semibold text-foreground">{t(($) => $.personalWork.previewTitle)}</h3>
                </div>
                <span className="inline-flex items-center rounded-4xl border border-border bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground">{t(($) => $.personalWork.previewBadgeWaiting)}</span>
              </div>
              <p role="status" className="text-caption text-muted-foreground">{t(($) => $.personalWork.previewNotReady)}</p>
            </section>
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-surface-border bg-surface-hover/60 px-5 py-3.5">
          <p className="text-caption text-muted-foreground">{t(($) => $.personalWork.missingRequiredPrefix)} {t(($) => $.personalWork.workspace)}</p>
          <Button variant="outline" className="min-h-10 pointer-coarse:min-h-11" onClick={close}>{t(($) => $.personalWork.cancel)}</Button>
        </div>
      </>}
  </DialogContent>;
}

function PersonalWorkRecovery({ scope, draft, navigate }: { scope: CollaborationScope; draft: PersonalWorkCreationDraft; navigate: (result: PersonalWorkIssue) => void }) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cleanupFailed, setCleanupFailed] = useState(false);
  async function run(recovery: boolean) {
    setBusy(true); setFailed(false);
    try { navigate(await executePersonalWorkCreation(client, scope, draft, recovery)); } catch (error) {
      if (error instanceof PersonalWorkReceiptCleanupError) { setCleanupFailed(true); navigate(error.result); }
      else setFailed(true);
    } finally { setBusy(false); }
  }
  return <div className="space-y-2 rounded-lg border border-warning/35 bg-warning/10 p-3 text-caption text-foreground"><p role="status">{cleanupFailed ? t(($) => $.personalWork.cleanupFailed) : t(($) => $.personalWork.unknown)}</p><div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => void run(true)}>{t(($) => $.personalWork.recover)}</Button>{!isPersonalWorkCreationSettled(draft) && <Button variant="outline" disabled={busy} onClick={() => void run(false)}>{t(($) => $.personalWork.retry)}</Button>}</div>{failed && <AlertBanner><p>{t(($) => $.personalWork.failed)}</p></AlertBanner>}</div>;
}

function PersonalWorkCreationFields({ scope, issue, inputsSupported, workspace, workspaceFields, locked, onBusyChange, navigate, onConflict, onCancel }: { scope: CollaborationScope; issue: CollaborationIssue; inputsSupported: boolean; workspace: Workspace; workspaceFields: ReactNode; locked: boolean; onBusyChange: (busy: boolean) => void; navigate: (result: PersonalWorkIssue) => void; onConflict: () => void; onCancel: () => void }) {
  const { t } = useT("collaboration");
  const collabLabels = useCollaborationLabels();
  const agentValueId = useId();
  const statusValueId = useId();
  const titleInputId = useId();
  const requirementsInputId = useId();
  const client = useQueryClient();
  const detailState = deriveCollaborationDetailState(issue, scope.userId);
  const canSyncStatus = detailState.primary === "change_status" && ["backlog", "todo"].includes(issue.status_category) && issue.capabilities.change_status === true && issue.write_context != null;
  const collabStatusOptions = useCollaborationStatusOptions(scope, issue.id, "change_status", canSyncStatus);
  const syncTargetStatus = collabStatusOptions.data?.options.find((option) => option.category === "in_progress") ?? null;
  const syncTargetLabel = syncTargetStatus ? collabLabels.status(syncTargetStatus.key, syncTargetStatus.name) : null;
  const showSyncStatus = canSyncStatus && syncTargetStatus !== null && collabStatusOptions.data !== undefined;
  const [syncStatus, setSyncStatus] = useState(true);
  const agents = useQuery(agentListOptions(workspace.id));
  const members = useQuery(memberListOptions(workspace.id));
  const squads = useQuery(squadListOptions(workspace.id));
  const projects = useQuery({ ...projectListOptions(workspace.id), enabled: inputsSupported });
  const statuses = useIssueStatuses(workspace.id);
  const statusOptions = useStatusOptions(workspace.id);
  const statusLabel = useStatusLabel(workspace.id);
  const role = members.data?.find((member) => member.user_id === scope.userId)?.role ?? null;
  const callable = (agents.data ?? []).filter((agent) => !agent.archived_at && isAgentRuntimeBound(agent) && canAssignAgentToIssue(agent, { userId: scope.userId, role }).allowed);
  const [storageError, setStorageError] = useState(false);
  const [form, setForm] = useState<PersonalWorkForm>(() => {
    const draftScope = { server: scope.server, userId: scope.userId, issueId: issue.id };
    const initial: PersonalWorkForm = { kind: "form", scope: draftScope, targetWorkspaceId: workspace.id, agentId: "", title: personalWorkPlainText(issue.title), description: personalWorkPlainText(issue.description), status: "todo", priority: "none" };
    try { return readPersonalWorkForm(draftScope, workspace.id) ?? initial; }
    catch { setStorageError(true); return initial; }
  });
  useEffect(() => { useIssueDraftStore.getState().beginIsolatedDraft(); return () => useIssueDraftStore.getState().endIsolatedDraft(); }, []);
  const [busy, setBusy] = useState(false);
  const [actorOpen, setActorOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const sending = useRef(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [reviewed, setReviewed] = useState<string | null>(null);
  const inputIdentity = JSON.stringify(form);
  const hasAdvanced = form.projectId !== undefined || Boolean(form.sourceRefs?.length);
  const inputUnsupported = !inputsSupported && hasAdvanced;
  const projectReady = !inputsSupported || projects.isSuccess && form.projectId !== undefined && (form.projectId === null || projects.data.some((project) => project.id === form.projectId));
  useEffect(() => {
    if (!inputsSupported || form.projectId !== undefined || workspace.id !== issue.source_workspace.id || !projects.isSuccess) return;
    const sourceProject = issue.source_structure?.project;
    if (!sourceProject || !projects.data.some((project) => project.id === sourceProject.id)) return;
    const next = { ...form, projectId: sourceProject.id }; setForm(next);
    try { savePersonalWorkForm(next); setStorageError(false); } catch { setStorageError(true); }
  }, [inputsSupported, form, workspace.id, issue.source_workspace.id, issue.source_structure?.project, projects.isSuccess, projects.data]);
  const frozen = locked || busy;
  if (frozen && actorOpen) setActorOpen(false);
  if (frozen && statusOpen) setStatusOpen(false);
  const selectedAgent = callable.find((agent) => agent.id === form.agentId);
  const selectedStatus = statuses.entryOf(form.status);
  const statusArchived = Boolean(selectedStatus?.archived_at);
  const statusReady = statuses.isLoaded && !statuses.isError && !statusArchived && statusOptions.some((option) => option.key === form.status);
  const ready = Boolean(selectedAgent) && members.data !== undefined && statusReady;
  const preview = useQuery({
    queryKey: ["personal-work-preview", scope.apiScope, scope.userId, workspace.id, form.agentId, form.status],
    queryFn: ({ signal }) => api.previewIssueTrigger({ isCreate: true, assigneeType: "agent", assigneeId: form.agentId, status: form.status }, { workspaceId: workspace.id, signal, requireValidResult: true }),
    enabled: ready,
    retry: false,
  });
  const titleReady = Boolean(form.title.trim());
  const reviewReady = !inputsSupported || reviewed === inputIdentity;
  const disabled = frozen || storageError || !ready || !projectReady || inputUnsupported || materialsOpen || !reviewReady || !titleReady || !preview.data || Boolean(preview.error) || preview.isFetching;
  function update(patch: Partial<PersonalWorkForm>) {
    if (frozen) return;
    const next = { ...form, ...patch }; setForm(next); setErrorCode(null); setReviewed(null);
    try { savePersonalWorkForm(next); setStorageError(false); } catch { setStorageError(true); }
  }
  async function create(allowDuplicate = false) {
    if (sending.current || disabled || !selectedAgent || !isCollaborationScopeCurrent(scope)) return;
    sending.current = true; setBusy(true); onBusyChange(true); setErrorCode(null);
    try {
      if (inputsSupported && form.sourceRefs?.length) {
        const current = await client.fetchQuery(personalWorkMaterialsOptions(client, scope, issue.id, personalWorkMaterialSelection(issue.id, form.sourceRefs)));
        if (JSON.stringify(current.map((item) => item.reference)) !== JSON.stringify(form.sourceRefs) || JSON.stringify(current.map((item) => item.latestVersion)) !== JSON.stringify(form.sourceObservedVersions)) {
          setReviewed(null); setErrorCode("source_changed"); return;
        }
      }
      const currentIssue = inputsSupported ? await api.getCollaborationIssue(issue.id) : issue;
      if (!currentIssue || !isCollaborationScopeCurrent(scope)) throw new Error("Personal work authority unavailable");
      const selection = { target_workspace_id: workspace.id, agent_id: selectedAgent.id, title: form.title, description: form.description, status: form.status, priority: form.priority, allow_duplicate: allowDuplicate };
      const draft = preparePersonalWorkCreation(scope, currentIssue, inputsSupported ? { ...selection, inputsVersion: 1, project_id: form.projectId ?? null, source_refs: form.sourceRefs ?? [] } : selection);
      const result = await executePersonalWorkCreation(client, scope, draft);
      if (result.state === "available" && showSyncStatus && syncStatus && syncTargetStatus && collabStatusOptions.data && currentIssue.write_context) {
        try {
          const statusResult = await sendCollaborationAction(scope, currentIssue.id, {
            ...collaborationWriteContext(currentIssue, crypto.randomUUID()),
            action: "change_status",
            status: syncTargetStatus.key,
            statusOptionsVersion: collabStatusOptions.data.status_options_version,
          });
          if (statusResult.code === "status_changed" || statusResult.code === "status_unchanged") {
            void client.invalidateQueries({ queryKey: collaborationKeys.scope(scope) });
          } else {
            toast.warning(t(($) => $.personalWork.syncStatusFailed));
          }
        } catch {
          toast.warning(t(($) => $.personalWork.syncStatusFailed));
        }
      }
      navigate(result);
    } catch (error) {
      setReviewed(null);
      if (error instanceof PersonalWorkReceiptCleanupError) { setErrorCode("cleanup_failed"); navigate(error.result); return; }
      const code = error instanceof ApiError && error.body && typeof error.body === "object" && "code" in error.body ? String(error.body.code) : "unknown";
      setErrorCode(code);
      if (code === "work_issue_exists") { onConflict(); void client.invalidateQueries({ queryKey: personalWorkIssueOptions(client, scope, issue.id).queryKey }); }
    } finally { sending.current = false; setBusy(false); onBusyChange(false); }
  }
  function describeStatus(option: StatusOption): string {
    switch (option.category) {
      case "backlog": return t(($) => $.personalWork.statusDescriptions.backlog);
      case "todo": return t(($) => $.personalWork.statusDescriptions.todo);
      case "in_progress": return t(($) => $.personalWork.statusDescriptions.in_progress);
      case "in_review": return t(($) => $.personalWork.statusDescriptions.in_review);
      case "done": return t(($) => $.personalWork.statusDescriptions.done);
      case "blocked": return t(($) => $.personalWork.statusDescriptions.blocked);
      case "cancelled": return t(($) => $.personalWork.statusDescriptions.cancelled);
      default: return t(($) => $.personalWork.statusDescriptions.other);
    }
  }
  const statusMessage = statuses.isError ? t(($) => $.personalWork.statusFailed)
    : !statuses.isLoaded ? t(($) => $.personalWork.statusLoading)
      : statusArchived ? t(($) => $.personalWork.statusUnavailable)
        : !statusReady ? t(($) => $.personalWork.statusUnconfirmed)
          : statuses.statuses.length === 0 ? t(($) => $.personalWork.statusFallback) : null;
  const previewMessage = !selectedAgent || members.data === undefined ? t(($) => $.personalWork.previewNotReady)
    : !statusReady ? t(($) => $.personalWork.previewNotReadyStatus)
      : preview.isFetching || preview.isPending ? t(($) => $.personalWork.previewLoading)
        : preview.error || !preview.data ? t(($) => $.personalWork.previewFailed)
          : preview.data.blocked?.length ? t(($) => $.personalWork.previewBlocked)
            : preview.data.total_count > 0 ? t(($) => $.personalWork.willRun) : t(($) => $.personalWork.parked);
  const previewFailed = ready && !preview.isFetching && Boolean(preview.error);
  const previewLoading = ready && (preview.isFetching || preview.isPending);
  const previewBlocked = ready && !preview.isFetching && !preview.error && Boolean(preview.data?.blocked?.length);
  const willTrigger = ready && !preview.isFetching && !preview.error && !previewBlocked && (preview.data?.total_count ?? 0) > 0;
  const previewTone = previewFailed ? "error"
    : previewLoading ? "loading"
      : previewBlocked ? "blocked"
        : willTrigger ? "auto"
          : ready && preview.data ? "manual" : "waiting";
  const previewBadgeText = previewTone === "error" ? t(($) => $.personalWork.previewBadgeError)
    : previewTone === "loading" ? t(($) => $.personalWork.previewBadgeChecking)
      : previewTone === "blocked" ? t(($) => $.personalWork.previewBadgeBlocked)
        : previewTone === "auto" ? t(($) => $.personalWork.previewBadgeAuto)
          : previewTone === "manual" ? t(($) => $.personalWork.previewBadgeManual)
            : t(($) => $.personalWork.previewBadgeWaiting);
  const projectDisplay = form.projectId === null
    ? t(($) => $.personalWork.noProject)
    : projects.data?.find((project) => project.id === form.projectId)?.title ?? t(($) => $.personalWork.chooseProject);
  const requiredChecklist = [
    { key: "workspace", label: t(($) => $.personalWork.workspace), done: true },
    ...(inputsSupported ? [{ key: "project", label: t(($) => $.personalWork.project), done: projectReady }] : []),
    { key: "agent", label: t(($) => $.personalWork.agent), done: Boolean(selectedAgent) },
    { key: "status", label: t(($) => $.personalWork.initialStatus), done: statusReady },
    { key: "title", label: t(($) => $.personalWork.issueTitle), done: titleReady },
    ...(inputsSupported ? [{ key: "review", label: t(($) => $.personalWork.finalText), done: reviewReady }] : []),
  ];
  const doneRequiredCount = requiredChecklist.filter((item) => item.done).length;
  const missingRequiredLabels = requiredChecklist.filter((item) => !item.done).map((item) => item.label);
  const projectError = inputsSupported && (projects.isError || (projects.isSuccess && form.projectId !== undefined && !projectReady));
  const projectNeedsChoice = inputsSupported && projects.isSuccess && !projectReady && !projectError;
  const requiredText = t(($) => $.personalWork.requiredBadge);
  const optionalText = t(($) => $.personalWork.optionalBadge);

  return <div className="flex min-h-0 flex-1 flex-col">
    <PersonalWorkDialogHeader
      title={t(($) => $.personalWork.title)}
      sourceWorkspaceName={issue.source_workspace?.name}
      doneCount={doneRequiredCount}
      totalCount={requiredChecklist.length}
      readyLabel={t(($) => $.personalWork.readinessComplete)}
      progressLabel={t(($) => $.personalWork.readinessProgress, { done: doneRequiredCount, total: requiredChecklist.length })}
    />
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-background px-5 py-4">
      <div className="grid gap-4 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <section className="min-w-0 space-y-4 rounded-xl border border-surface-border bg-card p-4">
            <div className="flex items-center gap-2">
              <Cpu aria-hidden="true" className="size-4 text-muted-foreground" />
              <h3 className="text-label font-semibold text-foreground">{t(($) => $.personalWork.sectionRouting)}</h3>
            </div>
            {workspaceFields}
            {(inputsSupported || hasAdvanced) && <div className="space-y-1.5">
              <FieldHeader
                label={t(($) => $.personalWork.project)}
                required={inputsSupported}
                done={projectReady}
                requiredText={requiredText}
              />
              <KnowledgeSelect
                label={t(($) => $.personalWork.project)}
                value={form.projectId === null ? "none" : form.projectId ?? ""}
                disabled={frozen || !inputsSupported || !projects.isSuccess}
                required={inputsSupported}
                invalid={projectError}
                triggerClassName={cn("min-h-11 bg-background transition-colors motion-reduce:transition-none", projectNeedsChoice && "border-warning/50 hover:border-warning/70", !projectReady && "text-muted-foreground")}
                items={[{ value: "", label: t(($) => $.personalWork.chooseProject) }, { value: "none", label: t(($) => $.personalWork.noProject) },
                  ...(form.projectId && !projects.data?.some((project) => project.id === form.projectId) ? [{ value: form.projectId, label: t(($) => $.personalWork.projectUnavailable) }] : []),
                  ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.title }))]}
                onChange={(value) => { if (value) update({ projectId: value === "none" ? null : value }); }}
              />
              {inputsSupported && projects.isPending && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.personalWork.projectLoading)}</p>}
              {projectError && <AlertBanner><p>{t(($) => $.personalWork.projectUnavailable)}</p><Button variant="outline" size="sm" disabled={frozen} onClick={() => void projects.refetch()}>{t(($) => $.personalWork.refresh)}</Button></AlertBanner>}
              {inputUnsupported && <AlertBanner><p>{t(($) => $.personalWork.inputsUnavailable)}</p></AlertBanner>}
            </div>}
            <div className="space-y-2">
              <div className="grid min-w-0 gap-3.5 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
                <div className="min-w-0 space-y-1.5 text-body">
                  <FieldHeader
                    label={t(($) => $.personalWork.agent)}
                    required
                    done={Boolean(selectedAgent)}
                    requiredText={requiredText}
                  />
                  <QuickCreateActorPicker
                    actor={selectedAgent ? { type: "agent", id: selectedAgent.id } : null}
                    visibleAgents={callable}
                    visibleSquads={(squads.data ?? []).filter((squad) => !squad.archived_at)}
                    agentsOnly hint={null} favoriteActors={[]} recentActors={[]} preferencesReady={false}
                    open={actorOpen && !frozen}
                    onOpenChange={(open) => { if (!frozen) setActorOpen(open); }}
                    onPick={(actor) => { if (!frozen && actor.type === "agent" && callable.some((agent) => agent.id === actor.id)) update({ agentId: actor.id }); }}
                    triggerRender={<Button variant="outline" disabled={frozen} aria-label={t(($) => $.personalWork.agent)} aria-describedby={agentValueId} aria-required="true" className={cn("min-h-11 w-full min-w-0 justify-start transition-colors motion-reduce:transition-none", !selectedAgent && "border-warning/50 hover:border-warning/70")} />}
                    trigger={<>
                      {selectedAgent && <ActorAvatar actorType="agent" actorId={selectedAgent.id} size="sm" profileLink={false} />}
                      <span id={agentValueId} className={cn("min-w-0 flex-1 truncate text-left", selectedAgent ? "font-medium text-foreground" : "font-normal text-muted-foreground")}>{selectedAgent?.name ?? t(($) => $.personalWork.chooseAgent)}</span>
                      <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-faint-foreground" />
                    </>}
                    agentState={{ pending: agents.isPending || members.isPending, error: agents.isError || members.isError, hasData: agents.data !== undefined && members.data !== undefined, onRetry: () => { void agents.refetch(); void members.refetch(); } }}
                    squadState={{ pending: squads.isPending, error: squads.isError, hasData: squads.data !== undefined, onRetry: () => { void squads.refetch(); } }}
                  />
                </div>
                <div className="min-w-0 space-y-1.5 text-body">
                  <FieldHeader
                    label={t(($) => $.personalWork.initialStatus)}
                    required
                    done={statusReady}
                    requiredText={requiredText}
                  />
                  <StatusPicker status={form.status} open={statusOpen && !frozen} onOpenChange={(open) => { if (!frozen) setStatusOpen(open); }} align="start"
                    onUpdate={(patch) => { if (!frozen && patch.status) update({ status: patch.status }); }}
                    getOptionDescription={describeStatus}
                    triggerRender={<Button variant="outline" disabled={frozen} aria-label={t(($) => $.personalWork.initialStatus)} aria-describedby={statusValueId} aria-required="true" aria-invalid={!statusReady && statuses.isLoaded || undefined} className={cn("min-h-11 w-full min-w-0 justify-start transition-colors motion-reduce:transition-none", !statusReady && statuses.isLoaded && "border-destructive/60")} />}
                    trigger={<>
                      <StatusIcon status={form.status} category={statuses.categoryOf(form.status)} color={statuses.colorOf(form.status)} className="size-4 shrink-0" />
                      <span id={statusValueId} className="min-w-0 flex-1 truncate text-left font-medium text-foreground">{statusLabel(form.status)}</span>
                      <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-faint-foreground" />
                    </>}
                  />
                </div>
              </div>
              <p className="text-caption text-muted-foreground">{t(($) => $.personalWork.statusHint)}</p>
              {statusMessage && <div className="space-y-1.5 text-caption">
                <p role={statuses.isError || statusArchived || (statuses.isLoaded && !statusReady) ? "alert" : "status"} className={statuses.isError || statusArchived || (statuses.isLoaded && !statusReady) ? "text-destructive-foreground" : "text-muted-foreground"}>{statusMessage}</p>
                {statuses.isLoaded || statuses.isError ? <Button variant="outline" size="sm" className="pointer-coarse:min-h-11" disabled={frozen} onClick={statuses.retry}>{t(($) => $.personalWork.retryStatuses)}</Button> : null}
              </div>}
            </div>
            {agents.isSuccess && members.isSuccess && callable.length === 0 && <div role="status" className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-caption text-warning-foreground">{t(($) => $.personalWork.noAgent)}</div>}
          </section>

          <section className="min-w-0 space-y-4 rounded-xl border border-surface-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
                <h3 className="text-label font-semibold text-foreground">{t(($) => $.personalWork.sectionContent)}</h3>
              </div>
              {inputsSupported && <Button type="button" variant={materialsOpen ? "brandSubtle" : "outline"} size="sm" className="pointer-coarse:min-h-11" disabled={frozen} onClick={() => { setMaterialsOpen(!materialsOpen); setReviewed(null); }}>
                {t(($) => $.personalWork.materials)}
              </Button>}
            </div>
            <div className="space-y-1.5">
              <FieldHeader
                label={t(($) => $.personalWork.issueTitle)}
                htmlFor={titleInputId}
                required
                done={titleReady}
                requiredText={requiredText}
              />
              <Input
                id={titleInputId}
                aria-label={t(($) => $.personalWork.issueTitle)}
                aria-required="true"
                aria-invalid={!titleReady || undefined}
                aria-describedby={!titleReady ? `${titleInputId}-error` : undefined}
                disabled={frozen}
                value={form.title}
                onChange={(event) => update({ title: event.target.value })}
                className="h-10 bg-background"
              />
              {!titleReady && <p id={`${titleInputId}-error`} aria-live="polite" className="text-caption text-destructive">{t(($) => $.personalWork.titleRequiredHint)}</p>}
            </div>
            <div className="space-y-1.5">
              <FieldHeader
                label={t(($) => $.personalWork.requirements)}
                htmlFor={requirementsInputId}
                optionalText={optionalText}
                trailing={<span className="font-mono text-micro text-muted-foreground tabular-nums">{t(($) => $.personalWork.charCount, { count: form.description.length })}</span>}
              />
              <Textarea
                id={requirementsInputId}
                aria-label={t(($) => $.personalWork.requirements)}
                disabled={frozen}
                value={form.description}
                onChange={(event) => update({ description: event.target.value })}
                className="min-h-40 bg-background leading-relaxed group-data-[maximized=true]/popup:min-h-[42dvh]"
              />
            </div>
            {inputsSupported && materialsOpen && <PersonalWorkMaterials scope={scope} issue={issue} description={form.description} sources={form.sourceRefs ?? []} observedVersions={form.sourceObservedVersions ?? []} disabled={frozen}
              onConfirm={(description, sourceRefs, sourceObservedVersions) => { update({ description, sourceRefs, sourceObservedVersions }); setMaterialsOpen(false); }} onCancel={() => setMaterialsOpen(false)} />}
            {form.sourceRefs?.length ? <div className="space-y-1.5 rounded-lg border border-border bg-muted/35 p-3 text-caption">
              <p className="font-medium text-foreground">{t(($) => $.personalWork.selectedSources)}</p>
              <div className="flex flex-wrap gap-1.5">
                {form.sourceRefs.map((source) => (
                  <span key={JSON.stringify(source)} className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-caption text-muted-foreground">
                    <span>{source.kind === "memory" ? t(($) => $.memory.title) : t(($) => $.knowledge.comment)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-micro tabular-nums">{t(($) => $.knowledge.version, { version: source.version })}</span>
                  </span>
                ))}
              </div>
            </div> : null}
          </section>
        </div>

        <div className="min-w-0 space-y-4">
          <section
            aria-label={t(($) => $.personalWork.previewTitle)}
            className={cn(
              "space-y-3 rounded-xl border p-4 text-caption transition-colors motion-reduce:transition-none",
              previewTone === "auto" && "border-brand/30 bg-brand/6 dark:border-brand/40 dark:bg-brand/10",
              previewTone === "blocked" && "border-warning/35 bg-warning/8",
              previewTone === "error" && "border-destructive/35 bg-destructive/8",
              (previewTone === "waiting" || previewTone === "loading" || previewTone === "manual") && "border-surface-border bg-card",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    previewTone === "auto" && "bg-success",
                    previewTone === "loading" && "animate-pulse bg-brand motion-reduce:animate-none",
                    previewTone === "blocked" && "bg-warning",
                    previewTone === "error" && "bg-destructive",
                    previewTone === "manual" && "bg-muted-foreground",
                    previewTone === "waiting" && "bg-faint-foreground",
                  )}
                />
                <h3 className="text-label font-semibold text-foreground">{t(($) => $.personalWork.previewTitle)}</h3>
              </div>
              <span className={cn(
                "inline-flex shrink-0 items-center rounded-4xl border px-2 py-0.5 text-micro font-medium",
                previewTone === "auto" && "border-brand/30 bg-brand/10 text-brand",
                previewTone === "loading" && "border-brand/25 bg-brand/8 text-brand",
                previewTone === "blocked" && "border-warning/35 bg-warning/12 text-warning-foreground",
                previewTone === "error" && "border-destructive/35 bg-destructive/12 text-destructive-foreground",
                (previewTone === "manual" || previewTone === "waiting") && "border-border bg-muted text-muted-foreground",
              )}>{previewBadgeText}</span>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-background/85 p-2.5">
              <div className="min-w-0 space-y-0.5">
                <span className="block text-micro text-muted-foreground">{t(($) => $.personalWork.workspace)}</span>
                <span className="block truncate font-medium text-foreground">{workspace.name}</span>
                <span className="block truncate font-mono text-micro text-muted-foreground">{workspace.slug}</span>
              </div>
              {inputsSupported && <div className="min-w-0 space-y-0.5">
                <span className="block text-micro text-muted-foreground">{t(($) => $.personalWork.project)}</span>
                <span className={cn("block truncate font-medium", projectReady ? "text-foreground" : "text-warning-foreground")}>{projectDisplay}</span>
              </div>}
              <div className="min-w-0 space-y-0.5">
                <span className="block text-micro text-muted-foreground">{t(($) => $.personalWork.agent)}</span>
                <span className={cn("block truncate font-medium", selectedAgent ? "text-foreground" : "text-warning-foreground")}>{selectedAgent?.name ?? t(($) => $.personalWork.chooseAgent)}</span>
              </div>
              <div className="min-w-0 space-y-0.5">
                <span className="block text-micro text-muted-foreground">{t(($) => $.personalWork.initialStatus)}</span>
                <span className={cn("block truncate font-medium", statusReady ? "text-foreground" : "text-destructive-foreground")}>{statusLabel(form.status)}</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <p role={previewFailed ? "alert" : "status"} className={cn("text-caption", previewFailed ? "text-destructive-foreground" : previewTone === "auto" ? "font-medium text-foreground" : "text-muted-foreground")}>{previewMessage}</p>
              {willTrigger && <p className="text-caption text-muted-foreground">{t(($) => $.personalWork.previewTiming)}</p>}
              {previewFailed && <Button variant="outline" size="sm" className="pointer-coarse:min-h-11" disabled={frozen} onClick={() => void preview.refetch()}>{t(($) => $.personalWork.retryPreview)}</Button>}
            </div>
          </section>

          {inputsSupported && <section aria-label={t(($) => $.personalWork.finalText)} className="min-w-0 space-y-3 rounded-xl border border-surface-border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <ShieldCheck aria-hidden="true" className={cn("size-4 shrink-0", reviewReady ? "text-success-foreground" : "text-muted-foreground")} />
                <h3 className="truncate text-label font-semibold text-foreground">{t(($) => $.personalWork.finalText)}</h3>
                <span aria-hidden="true" className="text-label font-semibold text-destructive">*</span>
              </div>
              <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-4xl border px-2 py-0.5 text-micro font-medium", reviewReady ? "border-success/35 bg-success/10 text-success-foreground" : "border-warning/35 bg-warning/10 text-warning-foreground")}>
                {reviewReady && <Check aria-hidden="true" className="size-3" />}
                {reviewReady ? t(($) => $.personalWork.reviewDone) : t(($) => $.personalWork.reviewPending)}
              </span>
            </div>
            <p className="text-caption text-muted-foreground">{workspace.name} · {projectDisplay}</p>
            <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-3">
              <p className={cn("text-body font-medium [overflow-wrap:anywhere]", titleReady ? "text-foreground" : "text-muted-foreground")}>{titleReady ? form.title : t(($) => $.personalWork.titleRequiredHint)}</p>
              {form.description
                ? <pre className="max-h-56 overflow-auto whitespace-pre-wrap font-sans text-body text-foreground [overflow-wrap:anywhere]">{form.description}</pre>
                : <p className="text-caption text-muted-foreground">{t(($) => $.personalWork.emptyDescription)}</p>}
            </div>
            <div className={cn(
              "space-y-1.5 rounded-lg border p-3 transition-colors motion-reduce:transition-none",
              reviewReady
                ? "border-brand/35 bg-brand/6 dark:border-brand/45 dark:bg-brand/12"
                : !projectReady || materialsOpen
                  ? "border-border bg-muted/30"
                  : "border-warning/40 bg-warning/8",
            )}>
              <label className={cn("flex items-start gap-2.5 text-body text-foreground", (frozen || !projectReady || materialsOpen) ? "cursor-not-allowed" : "cursor-pointer")}>
                <Checkbox className="mt-0.5" aria-required="true" checked={reviewed === inputIdentity} disabled={frozen || !projectReady || materialsOpen} onCheckedChange={(checked) => setReviewed(checked ? inputIdentity : null)} />
                <span>{t(($) => $.personalWork.reviewFinal)}</span>
              </label>
              {!projectReady && <p className="pl-6 text-caption text-warning-foreground">{t(($) => $.personalWork.reviewNeedProject)}</p>}
              {projectReady && materialsOpen && <p className="pl-6 text-caption text-warning-foreground">{t(($) => $.personalWork.reviewNeedMaterials)}</p>}
            </div>
          </section>}

          {showSyncStatus && syncTargetLabel && <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-surface-border bg-card p-3.5 text-body transition-colors hover:bg-surface-hover/50 motion-reduce:transition-none">
            <Checkbox className="mt-0.5" checked={syncStatus} disabled={frozen} onCheckedChange={(checked) => setSyncStatus(checked === true)} />
            <span className="min-w-0 space-y-0.5">
              <span className="block font-medium text-foreground">{t(($) => $.personalWork.syncStatusLabel, { status: syncTargetLabel })}</span>
              <span className="block text-caption text-muted-foreground">{t(($) => $.personalWork.syncStatusHint)}</span>
            </span>
          </label>}

          {storageError && <AlertBanner><p>{t(($) => $.personalWork.storageError)}</p></AlertBanner>}
          {errorCode && <AlertBanner><p>{errorCode === "source_changed" ? t(($) => $.personalWork.sourceChanged) : errorCode === "cleanup_failed" ? t(($) => $.personalWork.cleanupFailed) : errorCode === "active_duplicate_issue" ? t(($) => $.personalWork.duplicate) : errorCode === "work_issue_exists" ? t(($) => $.personalWork.existing) : t(($) => $.personalWork.failed)}</p></AlertBanner>}
        </div>
      </div>
    </div>
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-surface-border bg-surface-hover/60 px-5 py-3.5">
      <div className="min-w-0 basis-full space-y-1 sm:flex-1 sm:basis-0">
        {missingRequiredLabels.length > 0 && <p className="text-caption font-medium text-warning-foreground [overflow-wrap:anywhere]">
          {t(($) => $.personalWork.missingRequiredPrefix)} {missingRequiredLabels.join(" · ")}
        </p>}
        <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">{t(($) => $.personalWork.audience, { workspace: workspace.name })}</p>
      </div>
      <Button variant="outline" className="min-h-10 pointer-coarse:min-h-11" onClick={onCancel}>{t(($) => $.personalWork.cancel)}</Button>
      <Button className="min-h-10 gap-1.5 pointer-coarse:min-h-11" disabled={disabled} onClick={() => void create(errorCode === "active_duplicate_issue")}>
        {busy
          ? <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
          : willTrigger && !disabled ? <Sparkles aria-hidden="true" className="size-3.5" /> : null}
        {errorCode === "active_duplicate_issue" ? t(($) => $.personalWork.confirmDuplicate) : t(($) => $.personalWork.create)}
      </Button>
    </div>
  </div>;
}
