import { lazy, memo, Suspense, useState, type ComponentProps, type RefObject } from "react";
import { api, errorCode } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import {
  getIssueDescriptionDraft, saveIssueDescriptionDraft, setIssueDescriptionDraft,
  descriptionDraftSession, isIssueDescriptionDraftVolatile, useIssueDescriptionDraft,
} from "@multica/core/issues/stores/description-draft-store";
import { attachmentDownloadPath, contentReferencesAttachment, type Attachment } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { ContentEditor, type ContentEditorRef } from "../../editor";
import { useT } from "../../i18n";
import { IssueDescriptionSelectionSource } from "../../selection-actions";

const RevisionConflictCompare = lazy(() =>
  import("./revision-conflict-compare").then((m) => ({ default: m.RevisionConflictCompare })),
);

type Props = Pick<ComponentProps<typeof ContentEditor>, "attachments" | "onUploadFile" | "currentIssueId"> & {
  draftKey: string;
  server: string;
  userId: string;
  issueId: string;
  issueIdentifier?: string;
  description: string;
  editorRef: RefObject<ContentEditorRef | null>;
  pendingAttachments: RefObject<Attachment[]>;
};

export const IssueDescriptionEditor = memo(function IssueDescriptionEditor({
  draftKey, server, userId, issueId, issueIdentifier, description, editorRef, pendingAttachments, ...editorProps
}: Props) {
  const { t } = useT("issues");
  const draft = useIssueDescriptionDraft(draftKey);
  const [status, setStatus] = useState<"idle" | "saving" | "unsaved" | "conflict" | "saved">("idle");
  // An offline save must return an error so a later identity cannot inherit a
  // paused mutation. The durable draft owns retries.
  const { mutateAsync } = useUpdateIssue("always");
  const [session] = useState(descriptionDraftSession);
  const sameIdentity = () => session === descriptionDraftSession() && !!userId && useAuthStore.getState().user?.id === userId && api.getBaseUrl() === server;
  const save = async () => {
    if (!getIssueDescriptionDraft(draftKey) || !sameIdentity()) return;
    setStatus("saving");
    try {
      await saveIssueDescriptionDraft(draftKey, async (next) => {
        if (!sameIdentity()) throw new Error("Session changed");
        await mutateAsync({
          id: issueId,
          description: next.markdown,
          description_base: next.baseMarkdown,
          attachment_ids: next.attachments.length ? next.attachments.map(({ id }) => id) : undefined,
        });
      });
      setStatus("saved");
    } catch (err) {
      setStatus(errorCode(err) === "revision_conflict" ? "conflict" : "unsaved");
    }
  };

  function record(markdown: string, baseMarkdown: string) {
    const previous = getIssueDescriptionDraft(draftKey);
    const referenced = new Map((previous?.attachments ?? [])
      .filter((attachment) => contentReferencesAttachment(markdown, attachment))
      .map((attachment) => [attachment.id, attachment]));
    for (const attachment of pendingAttachments.current) {
      if (contentReferencesAttachment(markdown, attachment)) {
        referenced.set(attachment.id, {
          id: attachment.id,
          url: attachment.markdown_url || attachmentDownloadPath(attachment.id),
        });
      }
    }
    setIssueDescriptionDraft(draftKey, {
      markdown,
      baseMarkdown: previous?.baseMarkdown ?? baseMarkdown,
      attachments: [...referenced.values()],
    });
  }

  function retry(base?: string) {
    if (!sameIdentity() || !draft) return;
    const pending = editorRef.current?.flushPendingUpdate();
    if (pending != null) record(pending, draft.baseMarkdown);
    const latest = getIssueDescriptionDraft(draftKey);
    if (base !== undefined && latest) setIssueDescriptionDraft(draftKey, { ...latest, baseMarkdown: base });
    void save();
  }

  return <>
    <IssueDescriptionSelectionSource issueId={issueId} issueIdentifier={issueIdentifier} canCapture={() => {
      const editor = editorRef.current;
      return sameIdentity() && !!editor?.isReady() && !editor.hasActiveUploads()
        && !editor.isContentDirty() && !getIssueDescriptionDraft(draftKey)
        && status !== "saving" && status !== "conflict" && status !== "unsaved"
        // Compare the authoritative loaded value, since the editor can
        // serialize unchanged Markdown differently (for example _em_ as *em*).
        // A skipped external sync must still make the old document ineligible.
        && editor.getDocumentBaseMarkdown() === description.trim();
    }}>
      {(selectionActions) => <ContentEditor
        {...editorProps}
        selectionActions={selectionActions}
        ref={editorRef}
        value={draft?.markdown ?? description}
        placeholder={t(($) => $.detail.desc_placeholder)}
        aria-label={t(($) => $.detail.description_label)}
        onUpdate={(markdown, baseMarkdown) => {
          if (!sameIdentity()) return;
          record(markdown, baseMarkdown);
          if (status !== "conflict") void save();
        }}
        debounceMs={1500}
        flushPendingOnUnmount
      />}
    </IssueDescriptionSelectionSource>
    {draft && isIssueDescriptionDraftVolatile(draftKey) && (
      <p role="alert" className="mt-2 text-caption text-destructive">
        {t(($) => $.detail.description_only_in_window)}
      </p>
    )}
    {draft && status === "conflict" ? (
      <Suspense fallback={null}>
        <RevisionConflictCompare
          className="mt-3"
          title={t(($) => $.revision.compare_description)}
          serverLabel={t(($) => $.revision.server_version)}
          localLabel={t(($) => $.revision.local_version)}
          serverValue={description}
          localValue={draft.markdown}
          serverAction={<Button type="button" size="sm" variant="outline" onClick={() => {
            editorRef.current?.flushPendingUpdate();
            editorRef.current?.adoptContent(description);
            setIssueDescriptionDraft(draftKey, null);
            setStatus("idle");
          }}>{t(($) => $.revision.use_server)}</Button>}
          localAction={<Button type="button" size="sm" variant="outline" onClick={() => retry(description)}>
            {t(($) => $.revision.keep_local)}
          </Button>}
        />
      </Suspense>
    ) : (draft || status === "saved") ? (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
        <span role="status">{draft
          ? status === "saving" ? t(($) => $.detail.description_saving) : t(($) => $.detail.description_unsaved)
          : t(($) => $.detail.description_saved)}</span>
        {draft && status !== "saving" && <Button type="button" size="sm" variant="outline" onClick={() => retry()}>
          {t(($) => $.detail.retry)}
        </Button>}
      </div>
    ) : null}
  </>;
});
