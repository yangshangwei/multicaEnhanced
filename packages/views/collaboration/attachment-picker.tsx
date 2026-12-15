import { useEffect, useId, useRef, type ReactNode } from "react";
import { Paperclip, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { collaborationDeliveryKey, collaborationDraftAttachmentsOptions, CollaborationAttachmentError, deleteCollaborationDraftAttachment, executeCollaborationUpload,
  stageCollaborationUpload, type CollaborationDeliveryForm, type CollaborationScope, type CollaborationUploadDraft } from "@multica/core/collaboration";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { useT } from "../i18n";
import { CollaborationQueryState } from "./query-state";
import { recoverFocus } from "./focus";

export function CollaborationAttachmentFailure({ error }: { error: unknown }) {
  const { t } = useT("collaboration");
  if (!(error instanceof CollaborationAttachmentError)) return <CollaborationQueryState error={error} />;
  const message = error.code === "attachment_too_large" ? t(($) => $.attachments.tooLarge)
    : error.code === "attachment_file_changed" ? t(($) => $.attachments.changed)
    : error.code === "attachment_limit" ? t(($) => $.attachments.limit)
    : error.code === "preview_too_large" ? t(($) => $.attachments.previewTooLarge) : t(($) => $.attachments.error);
  return <p role="alert" className="text-body text-muted-foreground">{message}</p>;
}

export function CollaborationAttachmentPicker({ scope, form, update, uploads, disabled = false, onBusyChange, onChange, renderComposer, triggerLabel, compact = false }: {
  scope: CollaborationScope; form: CollaborationDeliveryForm;
  update: (fields: Partial<Pick<CollaborationDeliveryForm, "selectedAttachmentIds">>) => void;
  uploads: CollaborationUploadDraft[]; disabled?: boolean; onBusyChange?: (busy: boolean) => void; onChange?: () => void;
  triggerLabel?: string;
  compact?: boolean;
  renderComposer?: (parts: { trigger: ReactNode; details: ReactNode; hasActivity: boolean }) => ReactNode;
}) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const triggerButton = useRef<HTMLButtonElement>(null);
  const originals = useRef(new Map<string, File>());
  const controller = useRef<AbortController | null>(null);
  const query = useQuery({ ...collaborationDraftAttachmentsOptions(client, scope, form), enabled: form.selectedAttachmentIds.length > 0 || uploads.length > 0 });
  const upload = useMutation({ mutationKey: [...collaborationDeliveryKey(scope, form.scope.context), "upload", form.draftId], retry: false, networkMode: "always",
    mutationFn: async (selection: { files: File[] } | { draft: CollaborationUploadDraft; file?: File }) => {
      const attempt = new AbortController();
      controller.current = attempt;
      try {
        if ("draft" in selection) {
          await executeCollaborationUpload(client, scope, selection.draft, selection.file, undefined, attempt.signal);
          originals.current.delete(selection.draft.requestId);
          return;
        }
        if (selection.files.length + Math.max(form.selectedAttachmentIds.length, query.data?.attachments.length ?? 0) + uploads.length > 32) throw new CollaborationAttachmentError("attachment_limit");
        const prepared: CollaborationUploadDraft[] = [];
        for (const file of selection.files) {
          const draft = await stageCollaborationUpload(client, scope, form, crypto.randomUUID(), file, undefined, attempt.signal);
          attempt.signal.throwIfAborted();
          originals.current.set(draft.requestId, file);
          prepared.push(draft);
        }
        for (const draft of prepared) {
          await executeCollaborationUpload(client, scope, draft, originals.current.get(draft.requestId), undefined, attempt.signal);
          originals.current.delete(draft.requestId);
        }
      } finally {
        if (controller.current === attempt) controller.current = null;
      }
    },
    onSuccess: () => { onChange?.(); },
    // Cancel and the recovery buttons disappear when the attempt ends.
    onSettled: () => { recoverFocus(() => renderComposer ? triggerButton.current : input.current); },
  });
  const remove = useMutation({ mutationKey: [...collaborationDeliveryKey(scope, form.scope.context), "delete-attachment", form.draftId], retry: false, networkMode: "always",
    mutationFn: (file: { id: string; name: string }) => deleteCollaborationDraftAttachment(client, scope, form, file.id),
    onSuccess: () => { onChange?.(); },
    onSettled: () => { recoverFocus(() => renderComposer ? triggerButton.current : input.current); },
  });
  const busy = upload.isPending || remove.isPending;
  const pendingDeletions = form.pendingAttachmentDeletions ?? [];
  const submissionBlocked = busy || pendingDeletions.length > 0;
  useEffect(() => { onBusyChange?.(submissionBlocked); return () => { onBusyChange?.(false); }; }, [onBusyChange, submissionBlocked]);
  useEffect(() => { const files = originals.current; return () => { controller.current?.abort(); files.clear(); }; }, []);
  const locked = disabled || busy;
  const addDisabled = locked || uploads.length > 0 || pendingDeletions.length > 0;
  const deletionNotices = remove.error && remove.variables && !pendingDeletions.some((file) => file.id === remove.variables.id)
    ? [...pendingDeletions, remove.variables] : pendingDeletions;
  const fileInput = <Input ref={input} id={inputId} type="file" multiple disabled={addDisabled}
    aria-label={renderComposer ? triggerLabel ?? t(($) => $.attachments.add) : undefined} hidden={Boolean(renderComposer)}
    className={renderComposer ? "hidden" : "h-auto min-h-11 min-w-0 py-2 text-caption"}
    onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) upload.mutate({ files }); }} />;
  const trigger = <>
    <Button ref={triggerButton} type="button" size="sm" variant="ghost" aria-disabled={addDisabled} aria-busy={upload.isPending || undefined}
      title={compact ? t(($) => $.attachments.multipleHint) : undefined} aria-describedby={compact ? `${inputId}-help` : undefined}
      className="shrink-0 max-sm:min-h-11 pointer-coarse:min-h-11 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
      onClick={() => { if (!addDisabled) input.current?.click(); }}>
      <Paperclip aria-hidden className="size-4" />{triggerLabel ?? t(($) => $.attachments.add)}
    </Button>
    {fileInput}
  </>;
  const emptyComposer = Boolean(renderComposer) && form.selectedAttachmentIds.length === 0 && uploads.length === 0
    && !query.data?.attachments.length && !query.isFetching && !query.error && !submissionBlocked && !upload.error && !remove.error;
  const details = <fieldset className={compact && emptyComposer ? "sr-only" : emptyComposer ? "min-w-0" : "min-w-0 space-y-3"}>
    <legend className={emptyComposer || compact ? "sr-only" : "mb-2 text-body font-medium"}>{t(($) => $.attachments.title)}</legend>
    <div id={`${inputId}-help`} className={compact ? "sr-only" : "text-caption text-muted-foreground"}>
      <p>{t(($) => $.attachments.help)}</p>
      <p>{t(($) => $.attachments.multipleHint)}</p>
    </div>
    {!renderComposer && <>
      <label htmlFor={inputId} className="block text-caption font-medium">{t(($) => $.attachments.add)}</label>
      {fileInput}
    </>}
    {query.isFetching && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.attachments.loading)}</p>}
    {query.error && <CollaborationQueryState error={query.error} retry={() => void query.refetch()} />}
    {query.data && <ul className="space-y-2">{query.data.attachments.map((file) => <li key={file.id} className="flex min-w-0 items-start gap-2">
      <label className="flex min-h-11 min-w-0 flex-1 items-start gap-3 py-1"><Checkbox disabled={locked || pendingDeletions.some((pending) => pending.id === file.id)}
        checked={form.selectedAttachmentIds.includes(file.id)} onCheckedChange={(checked) => {
          update({ selectedAttachmentIds: checked === true ? [...new Set([...form.selectedAttachmentIds, file.id])] : form.selectedAttachmentIds.filter((id) => id !== file.id) }); onChange?.();
        }} /><span className="sr-only">{t(($) => $.attachments.selected, { name: file.name })}</span><span aria-hidden="true" className="min-w-0 text-body [overflow-wrap:anywhere]">{file.name}<span className="block text-caption text-muted-foreground">{t(($) => $.attachments.size, { size: file.size_bytes.toLocaleString() })}</span></span></label>
      {file.issue_id === null && <Button type="button" size="icon" variant="ghost" disabled={locked || uploads.length > 0 || pendingDeletions.some((pending) => pending.id === file.id)}
        className="shrink-0 text-muted-foreground hover:text-destructive max-sm:size-11 pointer-coarse:size-11"
        aria-label={t(($) => $.attachments.delete, { name: file.name })} title={t(($) => $.attachments.delete, { name: file.name })}
        aria-busy={remove.isPending && remove.variables?.id === file.id || undefined} onClick={() => remove.mutate({ id: file.id, name: file.name })}>
        <Trash2 aria-hidden className="size-4" />
      </Button>}
    </li>)}</ul>}
    {remove.isPending && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.attachments.deleting)}</p>}
    {deletionNotices.filter((file) => !remove.isPending || remove.variables?.id !== file.id).map((file) => <div key={file.id} className="space-y-2">
      <p role="alert" className="text-caption text-muted-foreground [overflow-wrap:anywhere]">{t(($) => $.attachments.deleteFailed, { name: file.name })}</p>
      <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={locked || uploads.length > 0}
        onClick={() => remove.mutate(file)}>{t(($) => $.attachments.retryDelete)}</Button>
    </div>)}
    {uploads.map((draft) => <div key={draft.requestId} className="min-w-0 space-y-2 text-caption">
      <p role="status" className="[overflow-wrap:anywhere]">{t(($) => $.attachments.unknown, { name: draft.file.name })}</p>
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={locked} onClick={() => upload.mutate({ draft })}>{t(($) => $.attachments.recover)}</Button>
        {originals.current.has(draft.requestId) && <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={locked} onClick={() => upload.mutate({ draft, file: originals.current.get(draft.requestId) })}>{t(($) => $.attachments.retry)}</Button>}</div>
      {!originals.current.has(draft.requestId) && <label className="block space-y-2">{t(($) => $.attachments.reselect)}
        <Input type="file" disabled={locked} aria-label={t(($) => $.attachments.reselect)} className="h-auto min-h-11 py-2 text-caption" onChange={(event) => {
          const file = event.target.files?.[0]; event.target.value = ""; if (file) { originals.current.set(draft.requestId, file); upload.mutate({ draft, file }); }
        }} />
      </label>}
    </div>)}
    {upload.isPending && <div className="flex flex-wrap items-center gap-3"><p role="status" className="text-caption text-muted-foreground">{t(($) => $.attachments.uploading)}</p>
      <Button type="button" variant="outline" className="pointer-coarse:min-h-11" onClick={(event) => {
        // Hand off before abort removes Cancel; otherwise the modal's later
        // popup-focus restoration races settlement recovery back to the trigger.
        if (renderComposer && document.activeElement === event.currentTarget) triggerButton.current?.focus({ preventScroll: true });
        controller.current?.abort();
      }}>{t(($) => $.attachments.cancelUpload)}</Button></div>}
    {upload.error?.name === "AbortError" ? <p role="status" className="text-caption text-muted-foreground">{t(($) => $.attachments.uploadCancelled)}</p>
      : upload.error && <CollaborationAttachmentFailure error={upload.error} />}
  </fieldset>;
  return renderComposer ? renderComposer({ trigger, details, hasActivity: !emptyComposer }) : details;
}
