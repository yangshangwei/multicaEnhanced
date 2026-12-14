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
import { ArrowUpRight, Bot, ChevronDown } from "lucide-react";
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
  const workspaceFields = <>
    {storageFailed && <p role="alert">{t(($) => $.personalWork.storageError)}</p>}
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
    />
  </>;
  return <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-3xl" style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
    <DialogTitle className="shrink-0 pr-24">{t(($) => $.personalWork.title)}</DialogTitle>
    {workspace ? <WorkspaceSlugProvider slug={workspace.slug}><PersonalWorkCreationFields key={workspace.id} scope={scope} issue={issue} inputsSupported={inputsSupported} workspace={workspace} workspaceFields={workspaceFields} locked={locked} onBusyChange={setCreating} navigate={navigate} onConflict={onConflict} onCancel={close} /></WorkspaceSlugProvider>
      : <>
        <div className="-m-1 min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
          {workspaceFields}
          <section className="space-y-1 text-caption" aria-label={t(($) => $.personalWork.previewTitle)}>
            <h3 className="text-body font-medium">{t(($) => $.personalWork.previewTitle)}</h3>
            <p role="status" className="text-muted-foreground">{t(($) => $.personalWork.previewNotReady)}</p>
          </section>
        </div>
        <div className="flex shrink-0 justify-end border-t border-border pt-4"><Button variant="outline" className="min-h-11" onClick={close}>{t(($) => $.personalWork.cancel)}</Button></div>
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
  return <div className="space-y-2"><p role="status">{cleanupFailed ? t(($) => $.personalWork.cleanupFailed) : t(($) => $.personalWork.unknown)}</p><div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => void run(true)}>{t(($) => $.personalWork.recover)}</Button>{!isPersonalWorkCreationSettled(draft) && <Button variant="outline" disabled={busy} onClick={() => void run(false)}>{t(($) => $.personalWork.retry)}</Button>}</div>{failed && <p role="alert">{t(($) => $.personalWork.failed)}</p>}</div>;
}

function PersonalWorkCreationFields({ scope, issue, inputsSupported, workspace, workspaceFields, locked, onBusyChange, navigate, onConflict, onCancel }: { scope: CollaborationScope; issue: CollaborationIssue; inputsSupported: boolean; workspace: Workspace; workspaceFields: ReactNode; locked: boolean; onBusyChange: (busy: boolean) => void; navigate: (result: PersonalWorkIssue) => void; onConflict: () => void; onCancel: () => void }) {
  const { t } = useT("collaboration");
  const collabLabels = useCollaborationLabels();
  const agentValueId = useId();
  const statusValueId = useId();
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
  const disabled = frozen || storageError || !ready || !projectReady || inputUnsupported || materialsOpen || inputsSupported && reviewed !== inputIdentity || !form.title.trim() || !preview.data || Boolean(preview.error) || preview.isFetching;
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
  const willTrigger = ready && !preview.isFetching && !preview.error && (preview.data?.total_count ?? 0) > 0;
  return <div className="flex min-h-0 flex-1 flex-col gap-4">
    <div className={`-m-1 min-h-0 flex-1 overflow-y-auto overscroll-contain p-1 ${inputsSupported ? "grid gap-5 md:grid-cols-2" : "space-y-4"}`}>
      <div className="min-w-0 space-y-4">
      {workspaceFields}
      {(inputsSupported || hasAdvanced) && <div className="space-y-2">
        <KnowledgeSelect label={t(($) => $.personalWork.project)} value={form.projectId === null ? "none" : form.projectId ?? ""} disabled={frozen || !inputsSupported || !projects.isSuccess}
          items={[{ value: "", label: t(($) => $.personalWork.chooseProject) }, { value: "none", label: t(($) => $.personalWork.noProject) },
            ...(form.projectId && !projects.data?.some((project) => project.id === form.projectId) ? [{ value: form.projectId, label: t(($) => $.personalWork.projectUnavailable) }] : []),
            ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.title }))]}
          onChange={(value) => { if (value) update({ projectId: value === "none" ? null : value }); }} />
        {inputsSupported && projects.isPending && <p role="status">{t(($) => $.personalWork.projectLoading)}</p>}
        {inputsSupported && (projects.isError || projects.isSuccess && form.projectId !== undefined && !projectReady) && <div role="alert"><p>{t(($) => $.personalWork.projectUnavailable)}</p><Button variant="outline" disabled={frozen} onClick={() => void projects.refetch()}>{t(($) => $.personalWork.refresh)}</Button></div>}
        {inputUnsupported && <p role="alert">{t(($) => $.personalWork.inputsUnavailable)}</p>}
      </div>}
      <div className="space-y-2">
        <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-2 text-body">
            <span className="block">{t(($) => $.personalWork.agent)}</span>
            <QuickCreateActorPicker
              actor={selectedAgent ? { type: "agent", id: selectedAgent.id } : null}
              visibleAgents={callable}
              visibleSquads={(squads.data ?? []).filter((squad) => !squad.archived_at)}
              agentsOnly hint={null} favoriteActors={[]} recentActors={[]} preferencesReady={false}
              open={actorOpen && !frozen}
              onOpenChange={(open) => { if (!frozen) setActorOpen(open); }}
              onPick={(actor) => { if (!frozen && actor.type === "agent" && callable.some((agent) => agent.id === actor.id)) update({ agentId: actor.id }); }}
              triggerRender={<Button variant="outline" disabled={frozen} aria-label={t(($) => $.personalWork.agent)} aria-describedby={agentValueId} className="min-h-11 w-full min-w-0 justify-start" />}
              trigger={<>
                {selectedAgent && <ActorAvatar actorType="agent" actorId={selectedAgent.id} size="sm" profileLink={false} />}
                <span id={agentValueId} className="min-w-0 flex-1 truncate text-left">{selectedAgent?.name ?? t(($) => $.personalWork.chooseAgent)}</span>
                <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              </>}
              agentState={{ pending: agents.isPending || members.isPending, error: agents.isError || members.isError, hasData: agents.data !== undefined && members.data !== undefined, onRetry: () => { void agents.refetch(); void members.refetch(); } }}
              squadState={{ pending: squads.isPending, error: squads.isError, hasData: squads.data !== undefined, onRetry: () => { void squads.refetch(); } }}
            />
          </div>
          <div className="min-w-0 space-y-2 text-body">
            <span className="block">{t(($) => $.personalWork.initialStatus)}</span>
            <StatusPicker status={form.status} open={statusOpen && !frozen} onOpenChange={(open) => { if (!frozen) setStatusOpen(open); }} align="start"
              onUpdate={(patch) => { if (!frozen && patch.status) update({ status: patch.status }); }}
              getOptionDescription={describeStatus}
              triggerRender={<Button variant="outline" disabled={frozen} aria-label={t(($) => $.personalWork.initialStatus)} aria-describedby={statusValueId} className="min-h-11 w-full min-w-0 justify-start" />}
              trigger={<>
                <StatusIcon status={form.status} category={statuses.categoryOf(form.status)} color={statuses.colorOf(form.status)} className="size-4 shrink-0" />
                <span id={statusValueId} className="min-w-0 flex-1 truncate text-left">{statusLabel(form.status)}</span>
                <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              </>}
            />
          </div>
        </div>
        <p className="text-caption text-muted-foreground">{t(($) => $.personalWork.statusHint)}</p>
        {statusMessage && <div className="space-y-1 text-caption">
          <p role={statuses.isError || statusArchived || (statuses.isLoaded && !statusReady) ? "alert" : "status"} className="text-muted-foreground">{statusMessage}</p>
          {statuses.isLoaded || statuses.isError ? <Button variant="outline" className="min-h-11" disabled={frozen} onClick={statuses.retry}>{t(($) => $.personalWork.retryStatuses)}</Button> : null}
        </div>}
      </div>
      {agents.isSuccess && members.isSuccess && callable.length === 0 && <p role="status">{t(($) => $.personalWork.noAgent)}</p>}
      <label className="block space-y-2 text-body">{t(($) => $.personalWork.issueTitle)}<Input aria-label={t(($) => $.personalWork.issueTitle)} disabled={frozen} value={form.title} onChange={(event) => update({ title: event.target.value })} /></label>
      <label className="block space-y-2 text-body">{t(($) => $.personalWork.requirements)}<Textarea aria-label={t(($) => $.personalWork.requirements)} disabled={frozen} value={form.description} onChange={(event) => update({ description: event.target.value })} className="min-h-36 group-data-[maximized=true]/popup:min-h-[45dvh]" /></label>
      {inputsSupported && <Button type="button" variant="outline" disabled={frozen} onClick={() => { setMaterialsOpen(!materialsOpen); setReviewed(null); }}>{t(($) => $.personalWork.materials)}</Button>}
      {inputsSupported && materialsOpen && <PersonalWorkMaterials scope={scope} issue={issue} description={form.description} sources={form.sourceRefs ?? []} observedVersions={form.sourceObservedVersions ?? []} disabled={frozen}
        onConfirm={(description, sourceRefs, sourceObservedVersions) => { update({ description, sourceRefs, sourceObservedVersions }); setMaterialsOpen(false); }} onCancel={() => setMaterialsOpen(false)} />}
      {form.sourceRefs?.length ? <div className="space-y-1 text-caption"><p>{t(($) => $.personalWork.selectedSources)}</p>{form.sourceRefs.map((source) => <p key={JSON.stringify(source)}>{source.kind === "memory" ? t(($) => $.memory.title) : t(($) => $.knowledge.comment)} · {t(($) => $.knowledge.version, { version: source.version })}</p>)}</div> : null}
      </div>
      <div className="min-w-0 space-y-4">
      {inputsSupported && <section aria-label={t(($) => $.personalWork.finalText)} className="min-w-0 space-y-3 rounded-md border border-border p-3">
        <h3 className="text-body font-medium">{t(($) => $.personalWork.finalText)}</h3>
        <p className="text-caption text-muted-foreground">{workspace.name} · {form.projectId === null ? t(($) => $.personalWork.noProject) : projects.data?.find((project) => project.id === form.projectId)?.title ?? t(($) => $.personalWork.chooseProject)}</p>
        <p className="text-body font-medium [overflow-wrap:anywhere]">{form.title}</p>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-sans text-body [overflow-wrap:anywhere]">{form.description}</pre>
        <label className="flex items-start gap-2 text-body"><Checkbox checked={reviewed === inputIdentity} disabled={frozen || !projectReady || materialsOpen} onCheckedChange={(checked) => setReviewed(checked ? inputIdentity : null)} />{t(($) => $.personalWork.reviewFinal)}</label>
      </section>}
      <section className="space-y-2 rounded-lg bg-muted/40 p-3 text-caption" aria-label={t(($) => $.personalWork.previewTitle)}>
        <h3 className="text-body font-medium">{t(($) => $.personalWork.previewTitle)}</h3>
        <p role={previewFailed ? "alert" : "status"} className={previewFailed ? "text-destructive" : "text-muted-foreground"}>{previewMessage}</p>
        {willTrigger && <p className="text-muted-foreground">{t(($) => $.personalWork.previewTiming)}</p>}
        {previewFailed && <Button variant="outline" className="min-h-11" disabled={frozen} onClick={() => void preview.refetch()}>{t(($) => $.personalWork.retryPreview)}</Button>}
      </section>
      {showSyncStatus && syncTargetLabel && <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-body">
        <Checkbox className="mt-0.5" checked={syncStatus} disabled={frozen} onCheckedChange={(checked) => setSyncStatus(checked === true)} />
        <span className="min-w-0 space-y-0.5">
          <span className="block font-medium text-foreground">{t(($) => $.personalWork.syncStatusLabel, { status: syncTargetLabel })}</span>
          <span className="block text-caption text-muted-foreground">{t(($) => $.personalWork.syncStatusHint)}</span>
        </span>
      </label>}
      {storageError && <p role="alert">{t(($) => $.personalWork.storageError)}</p>}
      {errorCode && <p role="alert">{errorCode === "source_changed" ? t(($) => $.personalWork.sourceChanged) : errorCode === "cleanup_failed" ? t(($) => $.personalWork.cleanupFailed) : errorCode === "active_duplicate_issue" ? t(($) => $.personalWork.duplicate) : errorCode === "work_issue_exists" ? t(($) => $.personalWork.existing) : t(($) => $.personalWork.failed)}</p>}
      </div>
    </div>
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
      <p className="min-w-0 basis-full text-caption text-muted-foreground [overflow-wrap:anywhere] sm:flex-1 sm:basis-0">{t(($) => $.personalWork.audience, { workspace: workspace.name })}</p>
      <Button variant="outline" className="min-h-11" onClick={onCancel}>{t(($) => $.personalWork.cancel)}</Button>
      <Button className="min-h-11" disabled={disabled} onClick={() => void create(errorCode === "active_duplicate_issue")}>{errorCode === "active_duplicate_issue" ? t(($) => $.personalWork.confirmDuplicate) : t(($) => $.personalWork.create)}</Button>
    </div>
  </div>;
}
