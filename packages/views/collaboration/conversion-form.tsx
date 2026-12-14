import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  collaborationConversionOptions, collaborationConversionMaterialsOptions, collaborationConversionPreparationOptions,
  ConversionAcceptanceValuesSchema, conversionOperationRevision, subscribeConversionOperations,
  readConversionOperation, readConversionCheckpoint, readConversionForm, saveConversionForm, prepareConversionOperation, executeConversionOperation,
  readConversionFile, isCollaborationScopeCurrent, conversionContentAccessDenied, type CollaborationScope, type CollaborationRecipientAccount,
  type ConversionAcceptanceValues, type ConversionOptions, type ConversionRequest, type ConversionResult, type ConversionSection,
} from "@multica/core/collaboration";
import { AlertCircle, AlertTriangle, ArrowUpRight, CheckCircle2, ChevronDown, FileText, FolderKanban, GitBranch, Lightbulb, Loader2, LockKeyhole, MessageSquare, Paperclip, RefreshCw } from "lucide-react";
import { ApiError } from "@multica/core/api";
import { accountPath } from "@multica/core/paths";
import { PRIORITY_CONFIG, PRIORITY_DISPLAY_ORDER } from "@multica/core/issues/config";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@multica/ui/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { useNavigation } from "../navigation";
import { PriorityIcon } from "../issues/components/priority-icon";
import { ProjectIcon } from "../projects/components/project-icon";
import { CollaborationAccountPicker } from "./account-picker";
import { useCollaborationLabels } from "./labels";
import { CollaborationIterationInput, CollaborationLabelInput, collaborationSelectClass } from "./field-inputs";
import { classifyConversionOptionsError, resolveConversionBlockers, resolvePreparationBlockedKey } from "./conversion-blockers";

const CONVERSION_SECTIONS: readonly ConversionSection[] = ["description", "comments", "files", "child_summaries"];
const SECTION_ICONS = {
  description: FileText,
  comments: MessageSquare,
  files: Paperclip,
  child_summaries: GitBranch,
} as const;

function formatMaterialTimestamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function ConversionNotice({
  tone,
  role,
  title,
  children,
}: {
  tone: "destructive" | "warning" | "success" | "info";
  role?: "alert" | "status";
  title?: string;
  children: ReactNode;
}) {
  const styles = {
    destructive: "border-destructive/35 bg-destructive/10 text-destructive-foreground",
    warning: "border-warning/35 bg-warning/10 text-warning-foreground",
    success: "border-success/35 bg-success/10 text-success-foreground",
    info: "border-info/35 bg-info/10 text-info-foreground",
  }[tone];
  const Icon = tone === "success" ? CheckCircle2 : tone === "warning" ? AlertTriangle : AlertCircle;
  return (
    <div role={role} className={cn("flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-body", styles)}>
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1.5">
        {title && <p className="text-body font-semibold text-foreground">{title}</p>}
        <div className="space-y-2 text-body text-foreground">{children}</div>
      </div>
    </div>
  );
}

export function CollaborationConversionEntry({ scope, sourceId, issueId, open, onOpenChange, hideTrigger = true, renderTrigger }: {
  scope: CollaborationScope; sourceId: string; issueId: string; open: boolean; onOpenChange: (open: boolean) => void;
  hideTrigger?: boolean; renderTrigger?: (label: string) => ReactElement;
}) {
  const { t } = useT("collaboration");
  const [visited, setVisited] = useState(open);
  useEffect(() => { if (open) setVisited(true); }, [open]);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    {!hideTrigger && <DialogTrigger render={renderTrigger?.(t(($) => $.conversion.entry)) ?? <Button variant="outline">{t(($) => $.conversion.entry)}</Button>} />}
    <DialogContent keepMounted showCloseButton={false} showMaximizeButton={false}
      style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
      className="flex max-h-[min(48rem,90dvh)] w-[calc(100vw-1.5rem)] max-w-[calc(100vw-1.5rem)] flex-col gap-0 overflow-hidden bg-background p-0 sm:max-w-[60rem]">
      <header className="shrink-0 bg-surface-raised px-6 pb-3 pt-5"><DialogTitle className="text-title font-semibold text-foreground">{t(($) => $.conversion.title)}</DialogTitle><DialogDescription className="mt-1.5 text-caption text-muted-foreground">{t(($) => $.conversion.help)}</DialogDescription></header>
      {(open || visited) && <CollaborationConversionPanel key={`${scope.userId}:${scope.apiScope}:${sourceId}:${issueId}`} scope={scope} sourceId={sourceId} issueId={issueId} open={open} onOpenChange={onOpenChange} />}
    </DialogContent>
  </Dialog>;
}

export function CollaborationConversionPanel({ scope, sourceId, issueId, open, onOpenChange }: {
  scope: CollaborationScope; sourceId: string; issueId: string; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT("collaboration"); const client = useQueryClient(); const navigation = useNavigation();
  const live = useRef(open); live.current = open;
  useSyncExternalStore(subscribeConversionOperations, conversionOperationRevision, () => 0);
  let storageError = false;
  let pending: ReturnType<typeof readConversionOperation> = null;
  let checkpoint: ReturnType<typeof readConversionCheckpoint> = null;
  let savedForm: ReturnType<typeof readConversionForm> = null;
  try { pending = readConversionOperation(scope, sourceId, issueId); checkpoint = readConversionCheckpoint(scope, sourceId, issueId); savedForm = readConversionForm(scope, sourceId, issueId); } catch { storageError = true; }
  const [formStorageError, setFormStorageError] = useState(false);
  const [restored] = useState(savedForm);
  const [recipient, setRecipient] = useState<CollaborationRecipientAccount | null>(() => restored?.recipientId ? { user_id: restored.recipientId, name: restored.recipientId, avatar_url: "", external: null } : null);
  const [fields, setFields] = useState<ConversionAcceptanceValues | null>(restored?.fields ?? null);
  const saveForm = (nextRecipient: CollaborationRecipientAccount | null, nextFields: ConversionAcceptanceValues | null) => {
    try { saveConversionForm(scope, sourceId, issueId, { recipientId: nextRecipient?.user_id ?? null, fields: nextFields }); setFormStorageError(false); }
    catch { setFormStorageError(true); }
  };
  const changeRecipient = (value: CollaborationRecipientAccount | null) => { setRecipient(value); saveForm(value, fields); };
  const changeFields = (value: ConversionAcceptanceValues) => { setFields(value); if (ConversionAcceptanceValuesSchema.safeParse(value).success) saveForm(recipient, value); };
  const [preparedId, setPreparedId] = useState<string | null>(() => checkpoint && "preparation_id" in checkpoint.result && "outcome" in checkpoint.result && !["converted", "preparation_cancelled"].includes(checkpoint.result.outcome) ? checkpoint.result.preparation_id : null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ConversionResult | null>(() => checkpoint?.result ?? null);
  const [manualReview, setManualReview] = useState(false);
  const options = useQuery({ ...collaborationConversionOptions(client, scope, sourceId, issueId), enabled: open, refetchOnWindowFocus: true });
  const preparation = useQuery({ ...collaborationConversionPreparationOptions(client, scope, sourceId, issueId, preparedId ?? ""), enabled: open && preparedId !== null });
  const available = options.data;
  const finished = lastResult && "outcome" in lastResult && lastResult.outcome === "converted";
  const contentDenied = conversionContentAccessDenied(client, scope, sourceId, issueId);
  const accessReady = !contentDenied && !options.isError && Boolean(available);
  useEffect(() => { if (options.isError || contentDenied) setConfirmed(null); }, [options.isError, contentDenied]);
  useEffect(() => { if (contentDenied) { setFields(null); setRecipient(null); } }, [contentDenied]);
  const changed = manualReview || Boolean(preparation.data && available && preparation.data.expected_issue_revision !== available.expected_issue_revision) || preparation.data?.state === "stale";
  const ready = accessReady && !changed && preparation.data?.state === "ready" && preparation.data.confirmed_snapshot_token !== null;
  const snapshotToken = (ready ? preparation.data?.confirmed_snapshot_token : available?.snapshot_token) ?? "";
  const description = useInfiniteQuery({ ...collaborationConversionMaterialsOptions(client, scope, sourceId, issueId, snapshotToken, "description"), enabled: open && accessReady && Boolean(available?.eligible && snapshotToken) });
  const taskDescription = description.data?.pages.find(page => page.section === "description")?.items[0];
  const taskTitle = accessReady && !changed && !description.isError && taskDescription && "title" in taskDescription ? taskDescription.title : null;
  const markStale = useCallback(() => { setManualReview(true); setConfirmed(null); }, []);
  const [materialCompletion, setMaterialCompletion] = useState<Record<string, boolean>>({});
  const allMaterials = CONVERSION_SECTIONS.every(section => materialCompletion[`${snapshotToken}:${section}`] === true);
  useEffect(() => { if (!options.isError && !fields && available?.acceptance_context) setFields(available.acceptance_context.defaults); }, [fields, available, options.isError]);
  const mutate = useMutation({ mutationKey: ["collaboration", scope.apiScope, scope.userId, "issue", issueId, "conversion-write"], retry: false,
    mutationFn: ({ request, action }: { request?: ConversionRequest; action: "send" | "recover" | "continue" }) => {
      const record = action === "send" && request ? prepareConversionOperation(scope, sourceId, issueId, crypto.randomUUID(), request) : readConversionOperation(scope, sourceId, issueId);
      if (!record) throw new Error("Missing original conversion request");
      return executeConversionOperation(client, scope, record, action);
    },
    onSuccess: result => {
      if (!isCollaborationScopeCurrent(scope)) return;
      setLastResult(result);
      if ("outcome" in result) {
        setConfirmed(null);
        if (result.outcome === "preparation_created" || result.outcome === "preparation_advanced") { setPreparedId(result.preparation_id); if (preparedId === result.preparation_id) void preparation.refetch(); }
        if (result.outcome === "preparation_cancelled") setPreparedId(null);
        if (result.outcome === "rejected" && ["preparation_stale", "revision_conflict"].includes(result.code)) setManualReview(true);
        void options.refetch();
      }
    },
  });
  const locked = storageError || formStorageError || Boolean(pending) || mutate.isPending;
  const valuesValid = available?.mode !== "accept_and_convert" || Boolean(fields && ConversionAcceptanceValuesSchema.safeParse(fields).success &&
    (!available.acceptance_context?.settings.require_priority || fields.priority !== "none") &&
    available.acceptance_context?.fields.statuses.some(item => item.key === fields.status) &&
    (!fields.project_id || available.acceptance_context?.fields.source_options.projects.some(item => item.id === fields.project_id)) &&
    fields.label_ids.every(id => available.acceptance_context?.fields.labels.some(item => item.id === id)) &&
    (!fields.current_iteration_id || available.acceptance_context?.fields.source_options.iterations.some(item => item.id === fields.current_iteration_id && item.revision === fields.expected_iteration_revision)));
  const send = (request: ConversionRequest) => mutate.mutate({ request, action: "send" });
  const refresh = () => { setConfirmed(null); setPreparedId(null); setManualReview(false); setMaterialCompletion({}); setLastResult(null); void options.refetch(); };
  const decision = lastResult && "outcome" in lastResult ? lastResult.outcome : lastResult?.code;
  const selectedTriageIterationName = available?.mode === "accept_and_convert" && fields?.current_iteration_id
    ? available.acceptance_context?.fields.source_options.iterations.find(item => item.id === fields.current_iteration_id)?.name ?? null
    : null;
  const committedAcceptanceIterationId = checkpoint?.record.request.kind === "conversion_commit"
    ? checkpoint.record.request.input.acceptance_fields?.current_iteration_id ?? null
    : null;
  const committedIterationName = available?.source_structure.iteration?.name
    ?? (finished && lastResult.mode === "accept_and_convert" && committedAcceptanceIterationId
      ? available?.acceptance_context?.fields.source_options.iterations.find(item => item.id === committedAcceptanceIterationId)?.name ?? null
      : null);
  const rejectedFields = lastResult && "outcome" in lastResult && lastResult.outcome === "rejected" ? lastResult.field_errors.map(error => error.field) : [];
  const optionsErrorKind = (options.isError || contentDenied) ? classifyConversionOptionsError(options.error, contentDenied) : null;
  const preparationBlockedKey = preparation.data?.state === "blocked" ? resolvePreparationBlockedKey(preparation.data.reason_code) : null;
  return <>
    {accessReady && available && <div className="shrink-0 bg-surface-raised px-6 pb-4 [overflow-wrap:anywhere]">
      {taskTitle && <h2 className="line-clamp-2 text-body font-semibold text-foreground" title={taskTitle}>{taskTitle}</h2>}
      <p className="mt-1 text-caption text-muted-foreground">{available.source.name} · {t(($) => $.conversion.originalAuthor, { name: available.original_creator.name ?? available.original_creator.id })}</p>
    </div>}
    <div className="min-h-0 flex-1 overflow-y-auto border-t border-surface-border md:flex md:flex-col md:overflow-hidden [overflow-wrap:anywhere]">
      {(storageError || formStorageError || options.isPending || options.isError || contentDenied || mutate.error || pending || finished) && <div className="space-y-4 px-6 py-5 md:overflow-y-auto">
      {(storageError || formStorageError) && <ConversionNotice tone="destructive" role="alert"><p>{t(($) => $.workflow.storageError)}</p></ConversionNotice>}
      {options.isPending && !contentDenied && <div role="status" className="flex items-center gap-2.5 py-2 text-body text-muted-foreground"><Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin motion-reduce:animate-none" /><span>{t(($) => $.page.loading)}</span></div>}
      {optionsErrorKind && <ConversionNotice tone="destructive" role="alert">
        <p className="font-medium text-foreground">{contentDenied ? t(($) => $.conversion.denied) : t(($) => $.conversion.unavailable)}</p>
        <p className="text-caption text-muted-foreground">{t(($) => $.conversion.errorDetails[optionsErrorKind])}</p>
        <div className="pt-1">
          <Button variant="outline" className="pointer-coarse:min-h-11" disabled={options.isFetching} onClick={() => void options.refetch()}>
            <RefreshCw aria-hidden="true" className={cn("size-3.5", options.isFetching && "animate-spin motion-reduce:animate-none")} />
            {t(($) => $.conversion.refresh)}
          </Button>
        </div>
      </ConversionNotice>}
      {mutate.error && <ConversionNotice tone="destructive" role="alert"><p>{t(($) => $.conversion.unknown)}</p></ConversionNotice>}
      {pending && <section className="space-y-3 rounded-xl border border-warning/35 bg-warning/10 p-4" aria-label={t(($) => $.conversion.oldRequest)}>
        <p role="status" className="text-body text-foreground">{decision === "operation_incomplete" ? t(($) => $.conversion.incomplete) : decision === "operation_not_found" ? t(($) => $.conversion.absent) : t(($) => $.conversion.unknown)}</p>
        <div className="flex flex-wrap gap-2"><Button variant="outline" className="pointer-coarse:min-h-11" disabled={mutate.isPending} onClick={() => mutate.mutate({ action: "recover" })}>{t(($) => $.conversion.recover)}</Button>
          {decision === "operation_not_found" && accessReady && available?.eligible && <Button className="pointer-coarse:min-h-11" disabled={mutate.isPending} onClick={() => mutate.mutate({ action: "continue" })}>{t(($) => $.conversion.continueOriginal)}</Button>}</div>
      </section>}
      {finished && <section className="space-y-3 rounded-xl border border-success/35 bg-success/10 p-5" role="status">
        <div className="flex items-center gap-2 text-success-foreground"><CheckCircle2 aria-hidden="true" className="size-5 shrink-0" /><h2 className="text-title font-semibold text-foreground">{t(($) => $.conversion.success)}</h2></div>
        <p className="text-body text-foreground">{lastResult.mode === "convert"
          ? (committedIterationName ? t(($) => $.conversion.preservedWithIteration, { name: committedIterationName }) : t(($) => $.conversion.preservedNoIteration))
          : (committedIterationName ? t(($) => $.conversion.acceptedWithIteration, { name: committedIterationName }) : t(($) => $.conversion.acceptedNoIteration))}</p>
        <p className="text-caption text-muted-foreground">{(checkpoint?.record.request.kind === "conversion_commit" ? checkpoint.record.request.input.handler_user_id : recipient?.user_id ?? scope.userId) === scope.userId ? t(($) => $.conversion.self) : t(($) => $.conversion.other)}</p>
        <div className="pt-1"><Button className="pointer-coarse:min-h-11" disabled={!accessReady} onClick={() => { if (live.current && accessReady && isCollaborationScopeCurrent(scope)) { onOpenChange(false); navigation.push(accountPath({ view: "participating", issueId })); } }}>{t(($) => $.conversion.open)}</Button></div>
      </section>}
      </div>}
      {!finished && accessReady && available && <>
        {!available.eligible && <ConversionBlockedPanel
          available={available}
          rechecking={options.isFetching}
          onRecheck={() => void options.refetch()}
          onOpenTransfer={() => { if (live.current && isCollaborationScopeCurrent(scope)) { onOpenChange(false); navigation.push(accountPath({ view: "participating", issueId })); } }}
        />}
        {available.eligible && <div className="min-h-0 md:grid md:h-[min(36rem,calc(90dvh-11rem))] md:flex-1 md:grid-cols-2">
          <section aria-label={t(($) => $.conversion.settings)} className="min-w-0 space-y-6 px-6 py-5 md:overflow-y-auto">
            <div className="space-y-3">
              <h2 className="text-body font-semibold text-foreground">{t(($) => $.conversion.handling)}</h2>
              <CollaborationAccountPicker scope={scope} context={{ kind: "creation", sourceWorkspaceId: sourceId }} selected={recipient} onSelect={changeRecipient} label={t(($) => $.conversion.recipient)} disabled={locked} allowSelf />
              <p className="text-caption text-muted-foreground">{t(($) => $.conversion.responsibility)}</p>
              <p role="status" className="text-caption text-muted-foreground">{!recipient || recipient.user_id === scope.userId ? t(($) => $.conversion.self) : t(($) => $.conversion.other)}</p>
            </div>
            {available.mode === "accept_and_convert" && available.acceptance_context && fields && <AcceptanceFields options={available} value={fields} onChange={changeFields} active={open} disabled={locked} rejectedFields={rejectedFields} />}
            <p className="text-caption text-muted-foreground">{available.mode === "accept_and_convert"
              ? (selectedTriageIterationName ? t(($) => $.conversion.willJoinIteration, { name: selectedTriageIterationName }) : t(($) => $.conversion.noIteration))
              : (available.source_structure.iteration ? t(($) => $.conversion.inIteration, { name: available.source_structure.iteration.name }) : t(($) => $.conversion.noIteration))}</p>
            {!valuesValid && <p role="alert" className="text-caption text-destructive-foreground">{t(($) => $.conversion.invalid)}</p>}
            {decision === "rejected" && lastResult && "outcome" in lastResult && lastResult.outcome === "rejected" && <ConversionRejection result={lastResult} />}
          </section>
          <section aria-label={t(($) => $.conversion.materials)} className="min-w-0 space-y-4 border-t border-surface-border bg-muted/30 px-6 py-5 md:overflow-y-auto md:border-l md:border-t-0">
            <div className="flex items-center justify-between gap-3"><h2 className="text-body font-semibold text-foreground">{t(($) => $.conversion.materials)}</h2><span className="shrink-0 rounded-4xl border border-border bg-muted px-2 py-0.5 text-caption font-medium text-muted-foreground">{t(($) => $.conversion.wholeTask)}</span></div>
            <p className="text-caption text-muted-foreground">{t(($) => $.conversion.sharedScope)}</p>
            {changed && <ConversionNotice tone="warning" role="alert">
              <p>{t(($) => $.conversion.changed)}</p>
              <div><Button variant="outline" className="pointer-coarse:min-h-11" disabled={locked} onClick={refresh}>{t(($) => $.conversion.refresh)}</Button></div>
            </ConversionNotice>}
            <div className="divide-y divide-border">
              {snapshotToken && CONVERSION_SECTIONS.map(section => <MaterialSection key={`${snapshotToken}:${section}`} scope={scope} sourceId={sourceId} issueId={issueId} preparationId={ready ? preparedId : null} token={snapshotToken} section={section} enabled={open}
                onStale={markStale} onComplete={complete => setMaterialCompletion(previous => previous[`${snapshotToken}:${section}`] === complete ? previous : { ...previous, [`${snapshotToken}:${section}`]: complete })} />)}
            </div>
            <div className="flex items-start gap-2 text-caption text-muted-foreground"><LockKeyhole className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><div className="space-y-1"><p className="font-medium text-foreground">{t(($) => $.conversion.privateTitle)}</p><p>{t(($) => $.conversion.privateScope)}</p></div></div>
            {(preparation.isError || preparation.data?.state === "blocked") && <ConversionNotice tone="destructive" role="alert">
              <p className="font-medium text-foreground">{t(($) => $.conversion.loadError)}</p>
              {preparationBlockedKey && <p className="text-caption text-muted-foreground">{t(($) => $.conversion.preparationBlocked[preparationBlockedKey])}</p>}
              <div><Button disabled={locked} variant="outline" className="pointer-coarse:min-h-11" onClick={refresh}>{t(($) => $.conversion.refresh)}</Button></div>
            </ConversionNotice>}
            {decision === "preparation_cancelled" && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.conversion.cancelled)}</p>}
            {preparation.data && <p role="status" className="text-caption tabular-nums text-muted-foreground">{t(($) => $.conversion.prepared, { ready: preparation.data.prepared_files, total: preparation.data.material_totals.files })}</p>}
            {!pending && preparedId && preparation.data && !["consumed", "cancelled"].includes(preparation.data.state) && !preparation.data.active_operation_request_id && <Button variant="ghost" className="pointer-coarse:min-h-11" disabled={locked} onClick={() => send({ kind: "preparation_cancel", preparationId: preparedId, input: { expected_preparation_revision: preparation.data!.preparation_revision } })}>{t(($) => $.conversion.cancelPreparation)}</Button>}
            {!preparedId && !changed && <p role="status" className="text-caption text-muted-foreground">{allMaterials ? t(($) => $.conversion.materialsLoaded) : t(($) => $.conversion.reviewMaterials)}</p>}
            {ready && <div className="space-y-3 rounded-lg border border-surface-border bg-card p-3.5">
              <p className="text-caption text-muted-foreground">{t(($) => $.conversion.recipient)}: <span className="font-medium text-foreground">{recipient?.name ?? t(($) => $.creation.self)}</span></p>
              <label className="flex cursor-pointer items-start gap-3 text-body pointer-coarse:min-h-11"><input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" checked={confirmed === snapshotToken && allMaterials} disabled={locked || !allMaterials} onChange={event => setConfirmed(event.target.checked ? snapshotToken : null)} /><span>{t(($) => $.conversion.confirm)}</span></label>
            </div>}
          </section>
        </div>}
      </>}
    </div>
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-surface-border bg-surface-hover/50 px-6 py-3.5 [&_button]:pointer-coarse:min-h-11">
      {!finished && accessReady && available?.eligible && !pending && <p className="mr-auto w-full text-caption text-muted-foreground sm:w-auto sm:flex-1">{ready ? t(($) => $.conversion.confirmHint) : t(($) => $.conversion.prepareHint)}</p>}
      <DialogClose render={<Button variant="outline" className="pointer-coarse:min-h-11" />}>{t(($) => $.conversion.close)}</DialogClose>
      {!finished && accessReady && available?.eligible && !pending && <>
        {!preparedId && <Button disabled={locked || !allMaterials || changed} onClick={() => send({ kind: "preparation_create", input: { expected_issue_revision: available.expected_issue_revision, snapshot_token: available.snapshot_token! } })}>{t(($) => $.conversion.prepare)}</Button>}
        {preparedId && preparation.data?.state === "preparing" && !preparation.data.active_operation_request_id && <Button disabled={locked || changed} onClick={() => send({ kind: "preparation_advance", preparationId: preparedId, input: { expected_preparation_revision: preparation.data!.preparation_revision } })}>{t(($) => $.conversion.advance)}</Button>}
        {ready && preparedId && <Button disabled={locked || confirmed !== snapshotToken || !allMaterials || !valuesValid} onClick={() => send({ kind: "conversion_commit", preparationId: preparedId, input: { protocol_version: 1, mode: available.mode!, expected_issue_revision: available.expected_issue_revision, preparation_id: preparedId, expected_preparation_revision: preparation.data!.preparation_revision, confirmed_snapshot_token: snapshotToken, share_scope: "whole_task", sharing_confirmed: true, handler_user_id: recipient?.user_id ?? scope.userId, ...(available.mode === "accept_and_convert" ? { acceptance_fields: fields! } : {}) } })}>{t(($) => $.conversion.dispatch)}</Button>}
      </>}
    </footer>
  </>;
}

function ConversionBlockedPanel({
  available,
  rechecking,
  onRecheck,
  onOpenTransfer,
}: {
  available: ConversionOptions;
  rechecking: boolean;
  onRecheck: () => void;
  onOpenTransfer: () => void;
}) {
  const { t } = useT("collaboration");
  const blockers = resolveConversionBlockers(available);
  const canOpenTransfer = blockers.some((item) => item.action === "open_transfer");
  return (
    <div role="status" className="space-y-4 px-6 py-5 md:overflow-y-auto">
      <div className="flex items-start gap-3 rounded-xl border border-warning/35 bg-warning/10 p-4">
        <span aria-hidden="true" className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-warning/35 bg-background text-warning-foreground">
          <AlertTriangle className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-title-sm font-semibold text-foreground">{t(($) => $.conversion.blockedTitle)}</h2>
          <p className="text-caption text-muted-foreground">{t(($) => $.conversion.unavailable)}</p>
        </div>
      </div>
      {blockers.length > 0 && (
        <ul className="space-y-3" aria-label={t(($) => $.conversion.reasonLabel)}>
          {blockers.map((item) => (
            <li key={item.code} className="rounded-xl border border-surface-border bg-card p-4 space-y-2.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="inline-flex shrink-0 items-center rounded-4xl border border-warning/35 bg-warning/10 px-2 py-0.5 text-micro font-medium text-warning-foreground">
                    {t(($) => $.conversion.reasonLabel)}
                  </span>
                  <p className="text-body font-medium text-foreground">{t(($) => $.conversion.reasons[item.reasonKey])}</p>
                </div>
                {item.detailKey && (
                  <p className="text-caption text-muted-foreground">{t(($) => $.conversion.blockerDetails[item.detailKey!])}</p>
                )}
              </div>
              <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                <Lightbulb aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <span className="text-micro font-medium text-muted-foreground">{t(($) => $.conversion.suggestionLabel)}</span>
                  <p className="text-caption text-foreground">{t(($) => $.conversion.blockerSuggestions[item.suggestionKey])}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {canOpenTransfer && (
          <Button className="pointer-coarse:min-h-11" onClick={onOpenTransfer}>
            <ArrowUpRight aria-hidden="true" className="size-4" />
            {t(($) => $.conversion.openTransfer)}
          </Button>
        )}
        <Button variant="outline" className="pointer-coarse:min-h-11" disabled={rechecking} onClick={onRecheck}>
          <RefreshCw aria-hidden="true" className={cn("size-3.5", rechecking && "animate-spin motion-reduce:animate-none")} />
          {rechecking ? t(($) => $.conversion.rechecking) : t(($) => $.conversion.recheck)}
        </Button>
      </div>
    </div>
  );
}

function ConversionRejection({ result }: { result: Extract<ConversionResult, { outcome: "rejected" }> }) {
  const { t } = useT("collaboration");
  const fields = {
    "handler_user_id": t(($) => $.conversion.recipient),
    "acceptance_fields.status": t(($) => $.conversion.status),
    "acceptance_fields.priority": t(($) => $.conversion.priority),
    "acceptance_fields.project_id": t(($) => $.conversion.project),
    "acceptance_fields.label_ids": t(($) => $.fields.labels),
    "acceptance_fields.start_date": t(($) => $.conversion.startDate),
    "acceptance_fields.due_date": t(($) => $.conversion.dueDate),
    "acceptance_fields.current_iteration_id": t(($) => $.fields.iteration),
    "acceptance_fields.expected_iteration_revision": t(($) => $.fields.iteration),
  };
  return <ConversionNotice tone="destructive" role="alert">
    <p>{t(($) => $.conversion.rejected)} {t(($) => $.conversion.reasons[result.code])}</p>
    {result.field_errors.length > 0 && <ul className="list-disc space-y-1 pl-5 text-caption">{result.field_errors.map(error => <li key={`${error.field}:${error.code}`}>
      {fields[error.field]}: {error.code === "date_order" ? t(($) => $.conversion.dateOrder) : error.code === "revision_conflict" ? t(($) => $.conversion.reasons.revision_conflict) : error.code === "invalid" ? t(($) => $.conversion.reasons.invalid_request) : t(($) => $.conversion.missingRequired)}
    </li>)}</ul>}
  </ConversionNotice>;
}

function AcceptanceFields({ options, value, onChange, active, disabled, rejectedFields }: { options: ConversionOptions; value: ConversionAcceptanceValues; onChange: (value: ConversionAcceptanceValues) => void; active: boolean; disabled: boolean; rejectedFields: string[] }) {
  const { t } = useT("collaboration"); const id = useId(); const context = options.acceptance_context!;
  const labels = useCollaborationLabels();
  const priorityItems = PRIORITY_DISPLAY_ORDER.map(priority => ({
    value: priority,
    label: <span className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-caption font-medium ${PRIORITY_CONFIG[priority].badgeBg} ${priority === "urgent" ? "text-destructive-foreground" : priority === "high" || priority === "medium" ? "text-warning-foreground" : priority === "low" ? "text-info-foreground" : PRIORITY_CONFIG[priority].badgeText}`}>
      <span aria-hidden="true"><PriorityIcon priority={priority} className="size-3" inheritColor /></span><span className="truncate">{t(($) => $.conversion.priorities[priority])}</span>
    </span>,
  }));
  const [priorityOpen, setPriorityOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  useEffect(() => { if (!active || disabled) { setPriorityOpen(false); setProjectOpen(false); } }, [active, disabled]);
  const projectItems = [
    { value: "", label: <><FolderKanban className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="truncate">{t(($) => $.conversion.none)}</span></> },
    ...context.fields.source_options.projects.map(project => ({
      value: project.id,
      label: <><ProjectIcon project={{ icon: project.icon ?? null }} size="sm" /><span className="truncate">{project.name}</span></>,
    })),
  ];
  const dateInvalid = Boolean(value.start_date && value.due_date && value.start_date > value.due_date);
  const priorityMissing = context.settings.require_priority && value.priority === "none";
  const optionalRejected = rejectedFields.some(field => ["acceptance_fields.start_date", "acceptance_fields.due_date", "acceptance_fields.label_ids"].includes(field));
  const hasOptionalValues = Boolean(value.start_date || value.due_date || value.label_ids.length);
  const [optionalOpen, setOptionalOpen] = useState(hasOptionalValues);
  useEffect(() => { if (dateInvalid || optionalRejected || hasOptionalValues) setOptionalOpen(true); }, [dateInvalid, optionalRejected, hasOptionalValues]);
  return <fieldset disabled={disabled} className="space-y-4"><legend className="mb-3 text-body font-semibold text-foreground">{t(($) => $.conversion.fields)}</legend>
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <label htmlFor={`${id}-status`} className="min-w-0 space-y-2"><span className="text-caption text-muted-foreground">{t(($) => $.conversion.status)}</span><select id={`${id}-status`} className={collaborationSelectClass} value={value.status} onChange={e => onChange({ ...value, status: e.target.value })}>{context.fields.statuses.map(status => <option key={status.key} value={status.key}>{labels.status(status.key, status.name)}</option>)}</select></label>
      <div className="min-w-0 space-y-2">
        <label htmlFor={`${id}-priority`} className="text-caption text-muted-foreground">{t(($) => $.conversion.priority)}{context.settings.require_priority && <span aria-hidden="true" className="text-destructive-foreground"> *</span>}</label>
        <Select items={priorityItems} value={value.priority} disabled={disabled} required={context.settings.require_priority}
          open={active && !disabled && priorityOpen} onOpenChange={setPriorityOpen}
          onValueChange={priority => { if (priority !== null && active && !disabled) onChange({ ...value, priority }); }}>
          <SelectTrigger id={`${id}-priority`} className="min-h-11 w-full min-w-0 rounded-md bg-background px-2 sm:px-3" aria-required={context.settings.require_priority} aria-invalid={priorityMissing} aria-describedby={priorityMissing ? `${id}-priority-error` : undefined}>
            <SelectValue className="min-w-0" />
          </SelectTrigger>
          <SelectContent align="start" alignItemWithTrigger={false}>
            {priorityItems.map(item => <SelectItem key={item.value} value={item.value} className="pointer-coarse:min-h-11">{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="min-w-0 space-y-2">
        <label htmlFor={`${id}-project`} className="text-caption text-muted-foreground">{t(($) => $.conversion.project)}</label>
        <Select items={projectItems} value={value.project_id ?? ""} disabled={disabled}
          open={active && !disabled && projectOpen} onOpenChange={setProjectOpen}
          onValueChange={projectId => { if (projectId !== null && active && !disabled) onChange({ ...value, project_id: projectId || null }); }}>
          <SelectTrigger id={`${id}-project`} className="min-h-11 w-full min-w-0 rounded-md bg-background px-2 sm:px-3">
            <SelectValue className="min-w-0">
              {projectItems.find(item => item.value === (value.project_id ?? ""))?.label}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start" alignItemWithTrigger={false}>
            {projectItems.map(item => <SelectItem key={item.value || "none"} value={item.value} className="pointer-coarse:min-h-11">{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <CollaborationIterationInput options={context.fields.source_options} selectedId={value.current_iteration_id} disabled={disabled} allowClearWhenDisabled onChange={selected => { const period = context.fields.source_options.iterations.find(item => item.id === selected); const { expected_iteration_revision: _revision, ...rest } = value; onChange({ ...rest, current_iteration_id: selected, ...(period ? { expected_iteration_revision: period.revision } : {}) }); }} />
    </div>
    {priorityMissing && <p id={`${id}-priority-error`} role="alert" className="text-caption text-destructive-foreground">{t(($) => $.conversion.priorityRequired)}</p>}
    <details open={optionalOpen} onToggle={event => setOptionalOpen(event.currentTarget.open)} className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-caption font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"><span>{t(($) => $.conversion.optionalFields)} <span className="font-normal text-muted-foreground">{hasOptionalValues ? t(($) => $.conversion.optionalSet) : t(($) => $.conversion.optionalUnset)}</span></span><ChevronDown className="size-4 shrink-0 text-faint-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" /></summary>
      <div className="space-y-4 pt-2">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label htmlFor={`${id}-start`} className="min-w-0 space-y-2"><span className="text-caption text-muted-foreground">{t(($) => $.conversion.startDate)}</span><Input id={`${id}-start`} className="min-w-0 pointer-coarse:min-h-11" type="date" aria-invalid={dateInvalid} aria-describedby={dateInvalid ? `${id}-date-error` : undefined} value={value.start_date ?? ""} onChange={e => onChange({ ...value, start_date: e.target.value || null })} /></label>
          <label htmlFor={`${id}-due`} className="min-w-0 space-y-2"><span className="text-caption text-muted-foreground">{t(($) => $.conversion.dueDate)}</span><Input id={`${id}-due`} className="min-w-0 pointer-coarse:min-h-11" type="date" aria-invalid={dateInvalid} aria-describedby={dateInvalid ? `${id}-date-error` : undefined} value={value.due_date ?? ""} onChange={e => onChange({ ...value, due_date: e.target.value || null })} /></label>
        </div>
        {dateInvalid && <p id={`${id}-date-error`} role="alert" className="text-caption text-destructive-foreground">{t(($) => $.conversion.dateOrder)}</p>}
        <CollaborationLabelInput labels={context.fields.labels} selectedIds={value.label_ids} onChange={label_ids => onChange({ ...value, label_ids })} disabled={disabled} />
      </div>
    </details>
  </fieldset>;
}

function MaterialSection({ scope, sourceId, issueId, preparationId, token, section, enabled, onComplete, onStale }: { scope: CollaborationScope; sourceId: string; issueId: string; preparationId: string | null; token: string; section: ConversionSection; enabled: boolean; onComplete: (complete: boolean) => void; onStale: () => void }) {
  const { t } = useT("collaboration"); const client = useQueryClient(); const [fileError, setFileError] = useState(false);
  const fileRequests = useRef(new Set<AbortController>());
  useEffect(() => () => { for (const controller of fileRequests.current) controller.abort(); }, []);
  useEffect(() => { if (!enabled) for (const controller of fileRequests.current) controller.abort(); }, [enabled]);
  const query = useInfiniteQuery({ ...collaborationConversionMaterialsOptions(client, scope, sourceId, issueId, token, section), enabled });
  const complete = Boolean(query.data?.pages.at(-1)?.complete && !query.isError);
  useEffect(() => { onComplete(complete); }, [complete, onComplete]);
  useEffect(() => { if (query.error instanceof ApiError && query.error.status === 409) onStale(); }, [query.error, onStale]);
  const total = query.data?.pages[0]?.total;
  const empty = query.isSuccess && complete && total === 0;
  const Icon = SECTION_ICONS[section];
  const heading = <><span className="flex min-w-0 items-center gap-2"><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{t(($) => $.conversion[section])}</span><span className="ml-auto shrink-0 text-caption font-normal tabular-nums text-muted-foreground">{query.isPending ? t(($) => $.page.loading) : query.isError ? t(($) => $.conversion.materialLoadFailed) : total}</span></>;
  if (empty) return <div className="flex min-h-11 items-center justify-between gap-3 py-3 text-body">{heading}</div>;
  return <details open={section === "description" || query.isError} className="group min-w-0"><summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 py-3 text-body font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">{heading}<ChevronDown className="size-4 shrink-0 text-faint-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" /></summary>
    {query.isPending && <p role="status" className="py-1 text-caption text-muted-foreground">{t(($) => $.page.loading)}</p>}
    {query.isError && <ConversionNotice tone="destructive" role="alert"><p>{t(($) => $.conversion.loadError)}</p><div><Button variant="outline" className="pointer-coarse:min-h-11" onClick={() => void query.refetch()}>{t(($) => $.conversion.refresh)}</Button></div></ConversionNotice>}
    {query.data?.pages.map((page, pageIndex) => <div key={pageIndex} className="space-y-3 py-2">{page.items.map(item => {
      if ("description" in item) return <div key={item.issue_id}><p className="whitespace-pre-wrap text-body">{item.description}</p></div>;
      if ("content" in item) return <article key={item.id} className="space-y-1"><p className="text-caption tabular-nums text-muted-foreground">{item.author.name ?? item.author.id} · <time dateTime={item.created_at}>{formatMaterialTimestamp(item.created_at)}</time></p><p className="whitespace-pre-wrap text-body">{item.content}</p></article>;
      if ("filename" in item) return <div key={item.source_attachment_id} className="flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><p>{item.filename}</p><p className="text-caption tabular-nums text-muted-foreground">{item.original_uploader.name ?? item.original_uploader.id} · <time dateTime={item.original_created_at}>{formatMaterialTimestamp(item.original_created_at)}</time></p></div>{preparationId && item.prepared?.state === "prepared" && <Button variant="outline" className="pointer-coarse:min-h-11" onClick={async () => { const controller = new AbortController(); fileRequests.current.add(controller); try { const bytes = await readConversionFile(client, scope, sourceId, issueId, preparationId, item.source_attachment_id, controller.signal); controller.signal.throwIfAborted(); if (!isCollaborationScopeCurrent(scope)) return; const url = URL.createObjectURL(bytes); const link = document.createElement("a"); link.href = url; link.download = item.filename; link.click(); URL.revokeObjectURL(url); } catch { if (!controller.signal.aborted) setFileError(true); } finally { fileRequests.current.delete(controller); } }}>{t(($) => $.conversion.viewFile)}</Button>}</div>;
      return <p key={item.id} className="text-body">{item.identifier} · {item.title}</p>;
    })}</div>)}
    {fileError && <p role="alert" className="py-1 text-caption text-destructive-foreground">{t(($) => $.conversion.fileError)}</p>}
    {query.hasNextPage && <Button variant="outline" className="pointer-coarse:min-h-11" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t(($) => $.conversion.more)}</Button>}
  </details>;
}
