"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api, ApiError, DuplicateIssueErrorBodySchema, parseWithFallback,
  WriteResponseUnconfirmedError, CommentWriteUnconfirmedError, type DuplicateIssueErrorBody,
} from "@multica/core/api";
import { issueStatusCategory } from "@multica/core/issues";
import {
  composeSelectionContent, isSelectionScopeCurrent, useSelectionActionStore,
  selectionSourceAccessOptions, type SelectionOperation, type SelectionExecution,
} from "@multica/core/selection-actions";
import { getSelectionIssueDraftStore } from "@multica/core/issues/stores/selection-draft-store";
import { useCreateIssue, useCreateComment } from "@multica/core/issues/mutations";
import {
  selectionIssueCandidatesOptions, selectionIssueTargetOptions, selectionCreatePreviewOptions,
  selectionCommentPreviewOptions, selectionReceiptOptions, selectionWriteWasRejected, selectionReceiptExecution,
  selectionCreatePreviewMatches, selectionCommentPreviewMatches,
} from "@multica/core/issues/queries";
import { contentReferencesAttachment, type CreateIssueRequest } from "@multica/core/types";
import { useWorkspacePaths } from "@multica/core/paths";
import { useActorName } from "@multica/core/workspace/hooks";
import { AlertTriangle, ArrowUpRight, CheckCircle2, ChevronDown } from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { FileUploadButton } from "@multica/ui/components/common/file-upload-button";
import { ManualCreatePanel, manualDialogContentClass } from "../modals/create-issue";
import { IssuePickerPanel } from "../modals/issue-picker-modal";
import { useIssueCreateUploads } from "../modals/use-issue-create-uploads";
import { StatusIcon } from "../issues/components/status-icon";
import { useStatusLabel } from "../issues/utils/status-label";
import { ContentEditor, ReadonlyContent, useUploadGate, type ContentEditorRef } from "../editor";
import { AppLink } from "../navigation";
import { useT } from "../i18n";
import { SelectionExcerptPreview } from "./excerpt-preview";

export interface SelectionTaskActionsProps {
  operation: SelectionOperation;
  onClose: () => void;
  onDiscard?: () => void;
  sourceBlocked?: boolean;
  sourceFeedback?: ReactNode;
}

/** Reuses the manual issue form and comment editor with an operation-owned draft. */
export function SelectionTaskActions(props: SelectionTaskActionsProps) {
  if (props.operation.action === "create_issue") return <SelectionCreateIssue key={props.operation.id} {...props} />;
  if (props.operation.action === "append_issue") return <SelectionAppendIssue key={props.operation.id} {...props} />;
  return null;
}

function SelectionCreateIssue({ operation, onClose, onDiscard, sourceBlocked = false, sourceFeedback }: SelectionTaskActionsProps) {
  const { t } = useT("selection-actions");
  const scope = operation.scope;
  const qc = useQueryClient();
  const draftStore = useMemo(() => getSelectionIssueDraftStore(scope, operation.id), [scope, operation.id]);
  const useDraft = draftStore;
  const draft = useDraft(state => state.draft);
  const defaultIntent = useSelectionActionStore(state => state.defaultCreateIntent);
  const preferenceStatus = useSelectionActionStore(state => state.preferenceStatus);
  const intent = draft.selectionIntent ?? defaultIntent;
  const status = intent === "create_only" ? "backlog" : "todo";
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState(false);
  const [duplicateIssue, setDuplicateIssue] = useState<DuplicateIssueErrorBody["issue"] | null>(null);
  const [savedDefault, setSavedDefault] = useState(false);
  const paths = useWorkspacePaths();
  const sessionScope = useRef(api.getSessionScope()).current;
  const create = useCreateIssue({ workspaceId: scope.workspaceId, sessionScope, requireValidResult: true });
  const preview = useQuery(selectionCreatePreviewOptions(scope, draft.manual.assigneeType, draft.manual.assigneeId, intent === "create_and_start"));
  const { getActorName } = useActorName();
  const previewReady = intent === "create_only" || (!preview.isPending && !preview.isFetching && !preview.isError &&
    !preview.isPlaceholderData && (preview.data?.triggers.length ?? 0) > 0 && !preview.data?.blocked?.length);
  const editable = operation.status === "draft" && isSelectionScopeCurrent(scope);
  const preferencesReady = preferenceStatus !== "loading" && preferenceStatus !== "saving";
  const submit = async (request: CreateIssueRequest) => {
    if (sourceBlocked || !editable || !previewReady || !preferencesReady || !isSelectionScopeCurrent(scope)) return false;
    setError(false);
    setDuplicateIssue(null);
    const store = useSelectionActionStore.getState();
    if (!store.beginSubmission(operation.id, scope)) return false;
    const submittedDraft = draftStore.getState().draft;
    let sent = false;
    try {
      if (await qc.fetchQuery(selectionSourceAccessOptions(operation)) !== true) return false;
      if (intent === "create_and_start") {
        const fresh = await qc.fetchQuery(selectionCreatePreviewOptions(scope, request.assignee_type, request.assignee_id, true));
        if (!fresh.triggers.length || fresh.blocked?.length || !selectionCreatePreviewMatches(preview.data, fresh)) { setError(true); return false; }
      }
      if (!isSelectionScopeCurrent(scope) || draftStore.getState().draft !== submittedDraft) return false;
      sent = true;
      const issue = await create.mutateAsync({
        ...request,
        status,
        description: composeSelectionContent(operation.excerpt, request.description ?? ""),
      });
      useSelectionActionStore.getState().finishSubmission(operation.id, scope, {
        status: "saved", issueId: issue.id, execution: intent === "create_only" ? "none" : "unconfirmed",
      });
    } catch (failure) {
      if (sent) useSelectionActionStore.getState().finishSubmission(operation.id, scope, {
        status: selectionWriteWasRejected(failure) ? "draft" : "unknown",
        issueId: failure instanceof WriteResponseUnconfirmedError ? failure.entityId : undefined,
        execution: intent === "create_only" ? "none" : "unconfirmed",
      });
      if (isSelectionScopeCurrent(scope)) {
        const dup = failure instanceof ApiError && failure.status === 409
          ? parseWithFallback<DuplicateIssueErrorBody | null>(
              failure.body,
              DuplicateIssueErrorBodySchema,
              null,
              { endpoint: "POST /api/workspaces/:wsId/issues (active_duplicate_issue)" },
            )
          : null;
        if (dup) setDuplicateIssue(dup.issue);
        else setError(true);
      }
    } finally {
      if (!sent) useSelectionActionStore.getState().finishSubmission(operation.id, scope, { status: "draft" });
    }
    // The selection owner retains the original draft and controls result UI.
    return false;
  };

  const showingResult = operation.status === "saved" || operation.status === "unknown";
  const defaultProjectData = useMemo(() => {
    if (operation.excerpt.source.kind !== "source_code") return undefined;
    if (draftStore.getState().draft.shared.projectId !== undefined) return undefined;
    return { project_id: operation.excerpt.source.projectId };
  }, [draftStore, operation.excerpt.source]);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent
      showCloseButton={showingResult}
      showMaximizeButton={false}
      closeLabel={t($ => $.task.close)}
      className={showingResult ? "sm:max-w-md" : manualDialogContentClass(expanded, true)}
    >
      {showingResult ? <TaskResult operation={operation} onClose={onClose} standalone /> :
        <div className="contents" inert={operation.status === "submitting"}>
        <ManualCreatePanel onClose={onClose} isExpanded={expanded} setIsExpanded={setExpanded}
          data={defaultProjectData}
          draftStore={draftStore} uploadRegistryKey={`selection:${scope.server}:${scope.viewerId}:${scope.workspaceId}:${operation.id}`}
          submission={{ status, label: intent === "create_only" ? t($ => $.task.create_only) : t($ => $.task.create_and_start),
            blocked: sourceBlocked || !editable || !previewReady || !preferencesReady,
            secondaryAction: editable && onDiscard ? <Button type="button" size="sm" variant="ghost" onClick={onDiscard}>{t($ => $.host.discard_short)}</Button> : undefined,
            onSubmit: submit,
            context: <div className="mb-3 space-y-3">
              {sourceFeedback}
              <SelectionExcerptPreview excerpt={operation.excerpt} sharingWithTask />
              <p className="text-caption text-muted-foreground">{t($ => $.task.workspace_visibility)}</p>
              <div role="group" className="flex flex-wrap items-center gap-2" aria-label={t($ => $.menu.create_issue)}>
                <Button size="sm" variant={intent === "create_only" ? "default" : "outline"} aria-pressed={intent === "create_only"}
                  disabled={!editable} onClick={() => { draftStore.getState().setSelectionIntent("create_only"); setSavedDefault(false); }}>{t($ => $.task.create_only)}</Button>
                <Button size="sm" variant={intent === "create_and_start" ? "default" : "outline"} aria-pressed={intent === "create_and_start"}
                  disabled={!editable} onClick={() => { draftStore.getState().setSelectionIntent("create_and_start"); setSavedDefault(false); }}>{t($ => $.task.create_and_start)}</Button>
                <Button size="sm" variant="ghost" disabled={!editable || !preferencesReady} onClick={async () => {
                  setSavedDefault(await useSelectionActionStore.getState().saveDefault(intent, scope));
                }}>{t($ => $.task.save_default)}</Button>
              </div>
              {savedDefault && <p role="status" className="text-caption">{t($ => $.task.default_saved)}</p>}
              {preferenceStatus === "error" && <p role="alert" className="text-caption text-destructive">{t($ => $.task.preference_failed)}</p>}
              {intent === "create_and_start" && <div className="text-caption" aria-live="polite">
                {preview.isFetching ? <p>{t($ => $.task.preview_loading)}</p> : preview.isError ? <p role="alert">{t($ => $.task.preview_failed)}</p> : !previewReady ? <p>{t($ => $.task.no_target)}</p> :
                  preview.data?.triggers.map(target => <p key={target.agent_id}>{getActorName("agent", target.agent_id)}</p>)}
                {preview.isError && <Button size="sm" variant="outline" onClick={() => void preview.refetch()}>{t($ => $.task.retry)}</Button>}
              </div>}
              {duplicateIssue && (
                <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-foreground">
                  <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
                  <span className="font-medium">{t($ => $.task.duplicate_title)}</span>
                  <span className="min-w-0 truncate text-muted-foreground">
                    {duplicateIssue.identifier} – {duplicateIssue.title}
                  </span>
                  <AppLink
                    href={paths.issueDetail(duplicateIssue.id)}
                    className="ml-auto inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
                    onClick={onClose}
                  >
                    {t($ => $.task.duplicate_view)}
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </AppLink>
                </div>
              )}
              {error && <p role="alert" className="text-caption text-destructive">{t($ => $.task.failed)}</p>}
            </div>,
          }} /></div>}
    </DialogContent>
  </Dialog>;
}

function SelectionAppendIssue({ operation, onClose, onDiscard, sourceBlocked = false, sourceFeedback }: SelectionTaskActionsProps) {
  const { t } = useT("selection-actions");
  const scope = operation.scope;
  const qc = useQueryClient();
  const draftStore = useMemo(() => getSelectionIssueDraftStore(scope, operation.id), [scope, operation.id]);
  const useDraft = draftStore;
  const draft = useDraft(state => state.draft);
  const processing = draft.selectionRequestProcessing === true;
  const targetId = operation.targetId ?? "";
  const target = useQuery(selectionIssueTargetOptions(scope, targetId));
  const getStatusLabel = useStatusLabel(scope.workspaceId);
  const editable = operation.status === "draft" && isSelectionScopeCurrent(scope);
  const [picker, setPicker] = useState(false);
  const pickerSelectingRef = useRef(false);
  const handlePickerSelectingChange = useCallback((selecting: boolean) => {
    pickerSelectingRef.current = selecting;
  }, []);
  const [error, setError] = useState(false);
  const [suppressed, setSuppressed] = useState<Set<string>>(() => new Set());
  const editor = useRef<ContentEditorRef>(null);
  const uploadGate = useUploadGate(editor);
  const uploads = useIssueCreateUploads("manual", uploadGate, editor, draftStore, `selection:${scope.server}:${scope.viewerId}:${scope.workspaceId}:${operation.id}`);
  const sessionScope = useRef(api.getSessionScope()).current;
  const create = useCreateComment(targetId, { workspaceId: scope.workspaceId, sessionScope, requireValidResult: true });
  const payload = composeSelectionContent(operation.excerpt, draft.manual.description, { note: !processing });
  const preview = useQuery(selectionCommentPreviewOptions(scope, targetId, payload, processing && operation.status === "draft" && !!target.data && !target.isError));
  const receipt = useQuery(selectionReceiptOptions(scope, targetId, operation.requestKey, operation.commentId));
  const allowed = !!target.data && target.data.workspace_id === scope.workspaceId && !target.data.collaboration;
  const previewReady = !processing || (!preview.isError && !preview.isFetching && !preview.isPending && !preview.isPlaceholderData &&
    !!preview.data?.agents.some(agent => !suppressed.has(agent.id)));
  const submitting = useRef(false);

  const submit = async () => {
    if (sourceBlocked || !editable || !allowed || target.isError || target.isFetching || !previewReady || uploads.gate.isBlocked() || submitting.current) return;
    submitting.current = true;
    setError(false);
    const live = editor.current?.flushPendingUpdate?.() ?? editor.current?.getMarkdown() ?? draft.manual.description;
    draftStore.getState().setManual({ description: live });
    const content = composeSelectionContent(operation.excerpt, live, { note: !processing });
    // A debounce must not submit a different request than the visible trigger preview.
    if (processing && content !== payload) { submitting.current = false; return; }
    const submittedDraft = draftStore.getState().draft;
    if (!useSelectionActionStore.getState().beginSubmission(operation.id, scope)) { submitting.current = false; return; }
    let sent = false;
    try {
      if (await qc.fetchQuery(selectionSourceAccessOptions(operation)) !== true) return;
      await qc.fetchQuery(selectionIssueTargetOptions(scope, targetId));
      if (processing) {
        const fresh = await qc.fetchQuery(selectionCommentPreviewOptions(scope, targetId, content, true));
        if (!selectionCommentPreviewMatches(preview.data, fresh)) { setError(true); return; }
      }
      if (!isSelectionScopeCurrent(scope) || draftStore.getState().draft !== submittedDraft) return;
      const attachmentIds = uploads.attachments.filter(attachment => contentReferencesAttachment(live, attachment)).map(attachment => attachment.id);
      const requestKey = attachmentIds.length ? undefined : operation.requestKey ?? crypto.randomUUID();
      const store = useSelectionActionStore.getState();
      if (requestKey) store.update(operation.id, scope, { requestKey });
      const suppressAgentIds = processing ? preview.data?.agents.filter(agent => suppressed.has(agent.id)).map(agent => agent.id) ?? [] : [];
      draftStore.getState().setSelectionSubmission({ content, targetId, requestKey, requestProcessing: processing, attachmentIds, suppressAgentIds });
      sent = true;
      const comment = await create.mutateAsync({
        content, type: "comment", attachmentIds: attachmentIds.length ? attachmentIds : undefined,
        suppressAgentIds,
        requestOptions: { idempotencyKey: requestKey },
      });
      useSelectionActionStore.getState().finishSubmission(operation.id, scope, {
        status: "saved", commentId: comment.id, issueId: targetId,
        execution: processing ? selectionReceiptExecution(comment.delegation_receipt) : "none",
      });
    } catch (failure) {
      if (sent && selectionWriteWasRejected(failure)) {
        useSelectionActionStore.getState().update(operation.id, scope, { requestKey: undefined });
        draftStore.getState().setSelectionSubmission(undefined);
      }
      if (sent) useSelectionActionStore.getState().finishSubmission(operation.id, scope, {
        status: selectionWriteWasRejected(failure) ? "draft" : "unknown", issueId: targetId,
        commentId: failure instanceof CommentWriteUnconfirmedError ? failure.commentId : undefined,
        execution: processing ? "unconfirmed" : "none",
      });
      if (isSelectionScopeCurrent(scope)) setError(true);
    } finally {
      if (!sent) useSelectionActionStore.getState().finishSubmission(operation.id, scope, { status: "draft" });
      submitting.current = false;
    }
  };

  const checkReceipt = async () => {
    const result = await receipt.refetch();
    if (!result.error && result.data && isSelectionScopeCurrent(scope)) useSelectionActionStore.getState().finishSubmission(operation.id, scope, {
      status: "saved", issueId: targetId, commentId: result.data.comment_id,
      execution: draft.selectionSubmission?.requestProcessing === true ? selectionReceiptExecution(result.data) : draft.selectionSubmission?.requestProcessing === false ? "none" : "unconfirmed",
    });
  };

  const pickerOpen = picker && editable;
  const targetLabel = allowed && target.data ? `${target.data.identifier} ${target.data.title}` : "";

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent
      className="max-h-[85dvh] overflow-y-auto group-data-[maximized=true]/popup:overflow-hidden sm:max-w-xl"
      closeLabel={t($ => $.task.close)}
    >
      <DialogTitle>{t($ => $.menu.append_issue)}</DialogTitle>
      {sourceFeedback}
      {editable ? (
        <Popover
          open={pickerOpen}
          onOpenChange={(nextOpen, eventDetails) => {
            if (pickerSelectingRef.current) {
              eventDetails.cancel();
              return;
            }
            setPicker(nextOpen);
          }}
        >
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="outline"
                disabled={uploads.gate.uploading}
                className="w-full justify-between gap-2 font-normal"
                aria-label={targetId ? `${t($ => $.task.change_target)}${targetLabel ? `: ${targetLabel}` : ""}` : t($ => $.task.choose_target)}
              />
            }
          >
            {allowed && target.data ? (
              <span className="flex min-w-0 items-center gap-2">
                <StatusIcon
                  status={target.data.status}
                  category={issueStatusCategory(target.data) ?? undefined}
                  className="h-3.5 w-3.5 shrink-0"
                />
                <span className="shrink-0 text-muted-foreground">{target.data.identifier}</span>
                <span className="truncate">{target.data.title}</span>
              </span>
            ) : (
              <span className="truncate text-muted-foreground">{t($ => $.task.choose_target)}</span>
            )}
            <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", pickerOpen && "rotate-180")} aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={4} className="w-[var(--anchor-width)] p-0">
            <IssuePickerPanel
              open={pickerOpen}
              onOpenChange={setPicker}
              title={t($ => $.task.choose_target)}
              excludeIds={[]}
              browseOptions={search => selectionIssueCandidatesOptions(scope, search)}
              filterIssue={issue => issue.workspace_id === scope.workspaceId && !issue.collaboration}
              getStatusLabel={getStatusLabel}
              onSelectingChange={handlePickerSelectingChange}
              autoFocus
              onSelect={issue => {
                if (!isSelectionScopeCurrent(scope) || uploads.gate.isBlocked() || operation.status !== "draft") return false;
                editor.current?.flushPendingUpdate?.();
                setSuppressed(new Set());
                return useSelectionActionStore.getState().update(operation.id, scope, { targetId: issue.id });
              }}
            />
          </PopoverContent>
        </Popover>
      ) : (
        allowed && target.data && (
          <div className="flex items-center gap-2 text-body">
            <StatusIcon
              status={target.data.status}
              category={issueStatusCategory(target.data) ?? undefined}
              className="h-3.5 w-3.5 shrink-0"
            />
            <span className="shrink-0 text-muted-foreground">{target.data.identifier}</span>
            <span className="min-w-0 break-words">{target.data.title}</span>
          </div>
        )
      )}
      {targetId && (!allowed || target.isError) && <div role="alert">
        <p>{t($ => $.task.scope_unavailable)}</p>
        <Button size="sm" variant="outline" disabled={target.isFetching} onClick={() => void target.refetch()}>{t($ => $.task.retry)}</Button>
      </div>}
      {!targetId && (
        <>
          <SelectionExcerptPreview excerpt={operation.excerpt} sharingWithTask />
          <p className="text-caption text-muted-foreground">{t($ => $.task.workspace_visibility)}</p>
          {editable && onDiscard && (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-surface-border pt-3">
              <Button type="button" variant="destructive" onClick={onDiscard}>{t($ => $.host.discard_short)}</Button>
            </div>
          )}
        </>
      )}
      {allowed && (operation.status === "saved" || operation.status === "unknown" ? <TaskResult
        operation={operation}
        onClose={onClose}
        extraAction={operation.status === "unknown" && operation.requestKey ? (
          <Button variant="outline" disabled={receipt.isFetching} onClick={() => void checkReceipt()}>
            {t($ => $.task.check_result)}
          </Button>
        ) : undefined}
        alert={receipt.isError ? t($ => $.task.result_unknown) : undefined}
      /> : <div className="contents" inert={operation.status === "submitting"}>
        <div
          data-selection-append-body
          className="flex flex-col gap-4 group-data-[maximized=true]/popup:min-h-0 group-data-[maximized=true]/popup:flex-1 group-data-[maximized=true]/popup:overflow-y-auto group-data-[maximized=true]/popup:overscroll-contain"
        >
          <SelectionExcerptPreview excerpt={operation.excerpt} sharingWithTask />
          <p className="text-caption text-muted-foreground">{t($ => $.task.workspace_visibility)}</p>
          <ContentEditor ref={editor} defaultValue={draft.manual.description} aria-label={t($ => $.task.instructions)}
            placeholder={t($ => $.task.instructions)} onUpdate={value => draftStore.getState().setManual({ description: value })}
            onSubmit={() => void submit()} onUploadFile={uploads.handleUpload} onUploadingChange={uploadGate.onUploadingChange}
            attachments={uploads.attachments} flushPendingOnUnmount debounceMs={100} />
          <div className="flex items-center gap-2">
            <FileUploadButton multiple onSelect={file => editor.current?.uploadFile(file)} />
            <label className="flex items-center gap-2 text-body">
              <Checkbox checked={processing} disabled={!editable} onCheckedChange={checked => { draftStore.getState().setSelectionRequestProcessing(checked === true); setSuppressed(new Set()); }} />
              {t($ => $.task.request_processing)}
            </label>
          </div>
          {processing && <div className="space-y-2 text-caption" aria-live="polite">
            {preview.isFetching || preview.isPending ? <p>{t($ => $.task.preview_loading)}</p> : preview.isError ? <>
              <p role="alert">{t($ => $.task.preview_failed)}</p>
              <Button size="sm" variant="outline" onClick={() => void preview.refetch()}>{t($ => $.task.retry)}</Button>
            </> : <>
              {preview.data?.agents.map(agent => <label key={agent.id} className="flex items-center gap-2">
                <Checkbox checked={!suppressed.has(agent.id)} disabled={!editable} onCheckedChange={() => setSuppressed(previous => { const next = new Set(previous); if (next.has(agent.id)) next.delete(agent.id); else next.add(agent.id); return next; })} />{agent.name}
              </label>)}
              {(!preview.data?.agents.length || !!preview.data?.blocked?.length) && <p>{t($ => $.task.blocked)}</p>}
            </>}
          </div>}
          {draft.manual.description.trim() && <div className="max-h-40 overflow-y-auto rounded-md bg-muted p-3"><ReadonlyContent content={draft.manual.description} attachments={uploads.attachments} /></div>}
          {error && <p role="alert" className="text-destructive">{t($ => $.task.failed)}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-surface-border pt-3">
          {editable && onDiscard && (
            <Button type="button" variant="destructive" onClick={onDiscard}>
              {t($ => $.host.discard_short)}
            </Button>
          )}
          <Button
            variant={processing ? "brand" : "default"}
            disabled={sourceBlocked || !editable || !previewReady || target.isError || target.isFetching || uploads.gate.uploading}
            onClick={() => void submit()}
          >
            {processing ? t($ => $.task.request_processing) : t($ => $.task.save_note)}
          </Button>
        </div>
      </div>)}
    </DialogContent>
  </Dialog>;
}

interface TaskResultProps extends SelectionTaskActionsProps {
  standalone?: boolean;
  extraAction?: ReactNode;
  alert?: string;
}

function TaskResult({ operation, onClose, standalone = false, extraAction, alert }: TaskResultProps) {
  const { t } = useT("selection-actions");
  const paths = useWorkspacePaths();
  const executionLabels: Record<SelectionExecution, string> = {
    none: "", unconfirmed: t($ => $.task.execution_unknown), queued: t($ => $.task.queued),
    accepted: t($ => $.task.accepted), running: t($ => $.task.running), blocked: t($ => $.task.blocked),
  };
  const isUnknown = operation.status === "unknown";
  const executionLabel = operation.execution !== "none" ? executionLabels[operation.execution] : "";
  const icon = isUnknown
    ? <AlertTriangle className="size-5" aria-hidden="true" />
    : <CheckCircle2 className="size-5" aria-hidden="true" />;
  const iconClassName = cn(
    "flex size-10 shrink-0 items-center justify-center rounded-full",
    isUnknown ? "bg-warning/10 text-warning" : "bg-success/10 text-success",
  );
  const actions = <>
    <Button variant="outline" onClick={onClose}>{t($ => $.task.close)}</Button>
    {extraAction}
    {operation.issueId && (
      <AppLink
        href={paths.issueDetail(operation.issueId)}
        className={buttonVariants({ variant: "default" })}
        onClick={onClose}
      >
        {t($ => $.task.open_task)}
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </AppLink>
    )}
  </>;

  if (standalone) {
    const hasSubtext = isUnknown || Boolean(executionLabel);
    return <>
      <div className={cn("flex gap-3.5 pr-7", hasSubtext ? "items-start" : "items-center")} role="status">
        <div className={cn(iconClassName, hasSubtext && "mt-0.5")}>{icon}</div>
        <DialogHeader className="min-w-0 flex-1 gap-1.5 text-left">
          <DialogTitle className="leading-snug">
            {isUnknown ? t($ => $.menu.create_issue) : t($ => $.task.created)}
          </DialogTitle>
          {isUnknown && (
            <DialogDescription className="leading-relaxed">
              {t($ => $.task.result_unknown)}
            </DialogDescription>
          )}
          {executionLabel && (
            <p className="inline-flex w-fit items-center rounded-md bg-muted px-2 py-0.5 text-caption text-muted-foreground">
              {executionLabel}
            </p>
          )}
        </DialogHeader>
      </div>
      {alert && <p role="alert" className="text-caption text-destructive">{alert}</p>}
      <DialogFooter>{actions}</DialogFooter>
    </>;
  }

  return <div className="space-y-4">
    <div className={cn("flex gap-3 rounded-lg border border-surface-border bg-surface-hover/50 p-3.5", executionLabel ? "items-start" : "items-center")} role="status">
      <div className={cn(iconClassName, "size-9", executionLabel && "mt-0.5")}>{icon}</div>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-body font-medium text-foreground">
          {isUnknown ? t($ => $.task.result_unknown) : t($ => $.task.saved)}
        </p>
        {executionLabel && (
          <p className="inline-flex w-fit items-center rounded-md bg-muted px-2 py-0.5 text-caption text-muted-foreground">
            {executionLabel}
          </p>
        )}
      </div>
    </div>
    {alert && <p role="alert" className="text-caption text-destructive">{alert}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-surface-border pt-3">
      {actions}
    </div>
  </div>;
}
