"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Loader2, Square, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import {
  ContentEditor,
  type ContentEditorRef,
  useFileDropZone,
  FileDropOverlay,
  useUploadGate,
  useComposerSubmit,
} from "../../editor";
import { PASTE_AS_FILE_THRESHOLD } from "../../editor/paste-as-file";
import {
  useCoordinatedUploads,
  type UploadDraftBinding,
} from "../../editor/use-coordinated-uploads";
import { SubmitButton } from "@multica/ui/components/common/submit-button";
import { ChatAddMenu } from "./chat-add-menu";
import { CHAT_COLUMN, CHAT_GUTTER } from "./chat-column";
import { useChatStore, DRAFT_NEW_SESSION } from "@multica/core/chat";
import { useWorkspaceSlug } from "@multica/core/paths";
import { getSelectionChatDraftStore, type ChatComposerDraftState } from "@multica/core/chat/selection-draft";
import { selectionChatSessionOptions } from "@multica/core/chat/selection-queries";
import { useQueryClient } from "@tanstack/react-query";
import { hasSelectionReference, isSelectionScopeCurrent, serializeSelectionReference, selectionSourceAccessOptions, useSelectionActionStore } from "@multica/core/selection-actions";
import { attachmentToDraftUpload, type DraftUpload } from "@multica/core/drafts";
import { createLogger } from "@multica/core/logger";
import { formatShortcut, useShortcut } from "@multica/core/shortcuts";
import type { MentionItem } from "../../editor/extensions/mention-suggestion";
import type { Attachment, Project } from "@multica/core/types";
import { ProjectPicker } from "../../projects/components/project-picker";
import { ClearablePillButton } from "../../common/pill-button";
import { useT } from "../../i18n";

const logger = createLogger("chat.ui");
const EMPTY_UPLOADS: DraftUpload[] = [];
/** Editor identity for the chat composer — see the editorKey note below. */
const CHAT_COMPOSER_EDITOR_KEY = "chat-composer";
type ComposerDraftState = ChatComposerDraftState & { storageError?: boolean };
interface ComposerDraftStore {
  <T>(selector: (state: ComposerDraftState) => T): T;
  getState: () => ComposerDraftState;
}

function attachmentReferenceUrls(attachment: Attachment): string[] {
  const withUploadFields = attachment as Attachment & {
    markdownLink?: string;
    link?: string;
  };
  return [
    withUploadFields.markdownLink,
    attachment.markdown_url,
    attachment.download_url,
    attachment.url,
    withUploadFields.link,
    attachment.id ? `/api/attachments/${attachment.id}/download` : "",
  ].filter((url): url is string => !!url);
}

function isAttachmentReferenced(content: string, attachment: Attachment): boolean {
  return attachmentReferenceUrls(attachment).some((url) => content.includes(url));
}

interface ChatInputProps {
  /** Close transient pickers when the floating window hides, while retaining
   * the editor instance and its pending draft/upload work. */
  isVisible?: boolean;
  /** The focused workbench panel may change while the send is in flight. */
  refocusAfterSend?: boolean;
  /** Arrange actions beside the editor in short workbench panels. */
  compact?: boolean;
  onSend: (
    content: string,
    attachmentIds: string[] | undefined,
    commitInput: (options?: { extraDraftKeys?: string[]; clearEditor?: boolean }) => void,
    draftAttachments: Attachment[],
  ) => void | boolean | Promise<void | boolean>;
  restoreDraftRequest?: {
    id: string;
    content: string;
    attachments?: Attachment[];
    /**
     * Draft slot this restore targets. When set, the restore only fires while
     * the user is viewing that session — a fire-and-forget send that later
     * fails restores into the session it was sent from, not whatever the user
     * navigated to. Omit to restore into the current draft (legacy behavior).
     */
    sessionId?: string;
  } | null;
  /** Explicit replacement requested by a conversation-starter button. Unlike a
   * synchronized draft write, this may intentionally replace dirty editor
   * content, so ChatInput adopts it after cancelling any pending debounce. */
  conversationStarterRequest?: {
    id: number;
    content: string;
  } | null;
  /** Fired after the request has replaced both the stored and live draft. */
  onConversationStarterApplied?: () => void;
  /**
   * Fired when — and only when — the restore's content/attachments were written
   * into the draft. A restore the composer cannot apply yet (the user has work
   * in progress) is NOT reported: it stays pending and lands as soon as the
   * draft is clear. Owners holding a durable server-side restore (#5219) can
   * therefore treat this as the single terminal transition and consume the row.
   */
  onRestoreDraftApplied?: () => void;
  /** True when uploads are available for this composer (an agent is selected).
   *  The transport itself is the coordinated-upload engine (MUL-5181 L2) —
   *  the owner only says whether the affordance exists. When false,
   *  paste/drag/button still type into the editor but no upload fires. */
  uploadEnabled?: boolean;
  onStop?: () => void;
  isRunning?: boolean;
  /** True while a stop request for the active task is in flight. */
  isStopping?: boolean;
  /** Recall the newest queued follow-up back into the composer on ArrowUp when empty. */
  onEditLastQueued?: () => void;
  /** Enabled only after the server explicitly advertises follow-up queues. */
  allowSubmitWhileRunning?: boolean;
  disabled?: boolean;
  /** True when the user has no agent available — disables the editor and
   *  surfaces a distinct placeholder. Kept separate from `disabled` so
   *  archived-session copy stays untouched. */
  noAgent?: boolean;
  /** A selection prompt may have available agents but no choice yet. */
  noAgentPlaceholder?: string;
  /** True when `disabled` is because the bound agent was archived (retired),
   *  as opposed to the session itself being archived — swaps the placeholder
   *  copy so the read-only reason reads accurately. */
  agentArchived?: boolean;
  /** True when `disabled` is because the caller may no longer INVOKE the bound
   *  agent (flipped to personal, ownership moved, dropped from the allow-list).
   *  Distinct from `noAgent`: an agent IS bound and its transcript is readable,
   *  the caller just cannot run it (MUL-6380). Takes precedence over `noAgent`
   *  in the placeholder — when the only agent in the workspace is the revoked
   *  one, both are true and "create an agent" would be the wrong instruction. */
  agentAccessRevoked?: boolean;
  agentRuntimeRequired?: boolean;
  /** Name of the currently selected agent, used in the placeholder. */
  agentName?: string;
  /** Rendered at the bottom-left of the input bar — typically the agent picker. */
  leftAdornment?: ReactNode;
  /** Chat @ suggestions: current/recent issue/project entries. */
  contextItems?: MentionItem[];
  /** Optional project context for the draft or current chat session. */
  projects?: Project[];
  projectId?: string | null;
  onProjectChange?: (projectId: string | null) => void;
  isProjectUpdating?: boolean;
  /** True when the active agent's daemon is too old to inject the project
   *  description into the run brief. Soft signal: selection stays enabled,
   *  the composer only surfaces a warning next to the chip and in the
   *  project submenu. */
  projectContextUnsupported?: boolean;
  /** Monotonic nonce bumped by the owner whenever the compose box should grab
   *  keyboard focus — currently on "new chat" so the user can type right away.
   *  0 (the initial value) is inert, so a plain deep-link open never steals
   *  focus; only an explicit bump does. */
  focusRequest?: number;
  /**
   * Optional storage/identity isolation for embedded chat surfaces that use
   * the shared composer without participating in the global chat selection
   * store (for example Agent Builder).
   */
  draftKeyOverride?: string;
  editorKeyOverride?: string;
  /** Omit outer conversation-column gutter and bottom padding when hosted
   *  inside a padded container such as a dialog. */
  embedded?: boolean;
}

export function ChatInput({
  isVisible = true,
  refocusAfterSend = true,
  compact = false,
  onSend,
  restoreDraftRequest,
  conversationStarterRequest,
  onConversationStarterApplied,
  onRestoreDraftApplied,
  uploadEnabled: uploadAllowed,
  onStop,
  isRunning,
  isStopping = false,
  onEditLastQueued,
  allowSubmitWhileRunning,
  disabled,
  noAgent,
  noAgentPlaceholder,
  agentArchived,
  agentAccessRevoked,
  agentRuntimeRequired,
  agentName,
  leftAdornment,
  contextItems,
  projects = [],
  projectId,
  onProjectChange,
  isProjectUpdating,
  projectContextUnsupported,
  focusRequest,
  draftKeyOverride,
  editorKeyOverride,
  embedded = false,
}: ChatInputProps) {
  const { t } = useT("chat");
  const { t: tEditor } = useT("editor");
  const { t: tSelection } = useT("selection-actions");
  const sendShortcut = useShortcut("send");
  const editorRef = useRef<ContentEditorRef>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const selectionOperation = useSelectionActionStore((s) => {
    const list = s.operations ?? (s.operation ? [s.operation] : []);
    return draftKeyOverride ? list.find((op) => op.draftKey === draftKeyOverride) ?? s.operation : s.operation;
  });
  const queryClient = useQueryClient();
  // Pin the store for this mount, including its unmount debounce and upload callbacks.
  const [selectionDraftStore] = useState(() => selectionOperation?.action === "ask" &&
    selectionOperation.draftKey === draftKeyOverride
    ? getSelectionChatDraftStore(selectionOperation.scope, selectionOperation.id) : null);
  const [selectionDraftScope] = useState(() => selectionDraftStore ? selectionOperation!.scope : null);
  const [selectionRegistryPrefix] = useState(() => selectionDraftStore && selectionOperation
    ? `selection-chat:${JSON.stringify([selectionOperation.scope.server, selectionOperation.scope.viewerId, selectionOperation.scope.workspaceId])}` : "chat");
  const useDraftStore: ComposerDraftStore = selectionDraftStore ?? useChatStore;
  // Two keys with deliberately different concerns:
  //
  // `draftKey` — zustand storage key. Scopes the in-progress draft per session
  // so different sessions don't bleed text into each other. An uncreated chat
  // uses ONE slot per workspace, deliberately NOT keyed by agent: the composer
  // is "the chat I have not created yet", and `selectedAgentId` only decides
  // where the first send goes (MUL-4864). This is a STORAGE key, not a React
  // identity.
  //
  // `editorKey` — React `key` on the ContentEditor, i.e. editor identity. It is
  // constant for the chat composer, because nothing about switching what you
  // are composing to should throw away the instance you are typing in:
  //   - Agent switch: same draft slot now, so a remount would only serve to
  //     drop the last <100ms of typing the draft debounce has not persisted.
  //   - Placeholder: ContentEditor's placeholder-sync effect refreshes it live,
  //     so it never needed a remount.
  //   - Draft restore (a cancelled run, a failed send): writes into
  //     `inputDraft`, and the editor's synchronized-value effect pushes it into
  //     the live instance. There is no second copy to drift or resurface.
  //   - Session switch / lazy create: sending from a brand-new chat flips
  //     `activeSessionId` from null → uuid while an upload's blob preview may
  //     still be in the document. A session-keyed editor would unmount right
  //     then, dropping the image node before file-upload.ts could swap in the
  //     CDN URL — the user would watch the image flash on and vanish. Stable
  //     identity is what makes first-upload-creates-session behave like every
  //     later upload.
  // Embedded surfaces (Agent Builder) still pass `editorKeyOverride` to isolate
  // their own composer.
  const draftKey = draftKeyOverride ?? activeSessionId ?? DRAFT_NEW_SESSION;
  const pendingQuoteOperation = useSelectionActionStore((s) => {
    const list = s.operations ?? (s.operation ? [s.operation] : []);
    return list.find((op) => op.action === "quote" && op.handoff === "pending" && op.status === "draft" && op.targetId === draftKey) ?? null;
  });
  // Select a primitive — empty-string fallback keeps referential stability.
  const inputDraft = useDraftStore((s) => s.inputDrafts[draftKey] ?? "");
  const selectionStorageError = useDraftStore((s) => "storageError" in s && s.storageError);
  const storeUploads = useDraftStore(
    (s) => s.inputDraftAttachments[draftKey] ?? EMPTY_UPLOADS,
  );
  const setInputDraft = useDraftStore((s) => s.setInputDraft);
  const setInputDraftAttachments = useDraftStore((s) => s.setInputDraftAttachments);
  const clearInputDraft = useDraftStore((s) => s.clearInputDraft);
  const [isEmpty, setIsEmpty] = useState(!inputDraft.trim());
  // `isEmpty` tracks the LIVE editor, which the persisted draft lags by a
  // debounce, so the send affordance cannot be derived from `inputDraft` alone.
  // But `isEmpty` is never re-derived when the composer switches draft slots
  // either: ChatInput does not remount on a session switch, and ContentEditor's
  // synchronized-value effect pushes the incoming draft in with `emitUpdate: false`, so
  // no onUpdate fires. Read BOTH signals — a draft `isEmpty` has not seen yet (a
  // restored or parked one, or any persisted draft the user typed in another
  // session) still enables the button. A false enable costs nothing: handleSend
  // reads the live editor and bails when it is empty.
  const hasNothingToSend = isEmpty && !inputDraft.trim();
  const appliedRestoreIdRef = useRef<string | null>(null);
  const appliedConversationStarterIdRef = useRef<number | null>(null);
  const editorKey = editorKeyOverride ?? CHAT_COMPOSER_EDITOR_KEY;

  // The draft whose document the editor instance is currently HOLDING.
  //
  // Normally identical to `draftKey`. The two diverge only while an in-flight
  // upload pins the instance to the source document: ContentEditor's Guard 0
  // refuses to `setContent` over an `uploading` node, because wiping that node
  // strands the upload's finalize and the file silently disappears. Until the
  // upload settles the composer still shows — and still edits — the source
  // draft, so every byte the instance produces belongs to THIS key, not to
  // wherever the user has since navigated.
  //
  // `draftKey` answers "what is selected"; this answers "what is loaded". Every
  // write the editor drives must use the latter.
  const editorDraftKeyRef = useRef(draftKey);

  // Parent layout cleanup runs while the editor handle is still readable.
  // Capture its persistence owner before route teardown changes the global
  // workspace mirror; logout cleanup invalidates the captured writer.
  const workspaceSlug = useWorkspaceSlug();
  const captureInputDraftWriter = useChatStore((s) => s.captureInputDraftWriter);
  const writeClosingDraft = useMemo(() => selectionDraftStore
    ? null : captureInputDraftWriter(workspaceSlug), [captureInputDraftWriter, selectionDraftStore, workspaceSlug]);
  useLayoutEffect(() => {
    const flushClosingDraft = () => {
      if (!writeClosingDraft) return;
      const pending = editorRef.current?.flushPendingUpdate();
      if (pending !== null && pending !== undefined) {
        writeClosingDraft(editorDraftKeyRef.current, pending);
      }
    };
    window.addEventListener("pagehide", flushClosingDraft);
    return () => {
      window.removeEventListener("pagehide", flushClosingDraft);
      flushClosingDraft();
    };
  }, [writeClosingDraft]);

  // Write a document into a draft slot: text, plus a prune of the attachments
  // its body no longer references (deleting an image's markdown drops the
  // staged upload with it). Shared by the live `onUpdate` and the draft-switch
  // flush below, so a document can never be filed under one rule by one path
  // and a different rule by the other. Attachments are read live for `key`
  // rather than passed in — during a divergence the rendered `draftAttachments`
  // belongs to the selected draft, not the loaded one.
  const commitDraft = useCallback(
    (key: string, markdown: string) => {
      setInputDraft(key, markdown);
      // Ask flushes its pending editor on close. A completed upload may still
      // be waiting for its inline replacement or coordinator writeback then,
      // so this snapshot cannot prove that the user deleted the attachment.
      // Submit filters attachments against the live body; discard clears them.
      if (selectionDraftStore) return;
      const uploads =
        useDraftStore.getState().inputDraftAttachments[key] ?? EMPTY_UPLOADS;
      if (uploads.length === 0) return;
      // Prune only COMPLETED uploads the body no longer references — deleting
      // an image's markdown drops the staged upload with it. Placeholders
      // (uploading / failed / interrupted) have no body reference yet; the
      // status chips are their only UI, so they must survive every keystroke.
      const referenced = uploads.filter(
        (u) => u.status !== "uploaded" || isAttachmentReferenced(markdown, u.attachment),
      );
      if (referenced.length !== uploads.length) {
        setInputDraftAttachments(key, referenced);
      }
    },
    [setInputDraft, setInputDraftAttachments, useDraftStore, selectionDraftStore],
  );
  // Submit gate. `uploading` disables the SubmitButton the instant an upload
  // starts; `isBlocked()` is re-read inside handleSend for the paths that skip
  // the button entirely (Mod+Enter mid-paste, drag-drop racing the keyboard).
  // Both read the editor document, which is the actual upload queue — this
  // used to be a local in-flight counter that a manual delete of the pending
  // image would leave stuck (MUL-4808).
  const uploadGate = useUploadGate(editorRef);

  // Reactive mirror of `editorDraftKeyRef` for the live-editor registry: a
  // write-back may insert into this editor only while its DOCUMENT belongs to
  // the settling draft, and a ref advance alone re-runs no effect. Updated by
  // the adopt layout effect below, alongside the ref.
  const [loadedDraftKey, setLoadedDraftKey] = useState(draftKey);

  // Store-backed accessors for one draft slot, buildable for ANY key: the
  // engine snapshots `resolveUploadTarget()` at pick time so an upload lands
  // in — and settles against — the draft the editor was HOLDING, even if the
  // user has since switched sessions.
  const registryPrefix = selectionRegistryPrefix;
  const makeUploadBinding = useCallback((key: string): UploadDraftBinding => ({
    registryKey: `${registryPrefix}:${key}`,
    getUploads: () => selectionDraftStore && !selectionDraftStore.getState().isCurrent() ? EMPTY_UPLOADS : useDraftStore.getState().inputDraftAttachments[key] ?? EMPTY_UPLOADS,
    addUpload: (u) => useDraftStore.getState().addInputDraftUpload(key, u),
    settleUpload: (id, att) => useDraftStore.getState().settleInputDraftUpload(key, id, att),
    failUpload: (id, err) => useDraftStore.getState().failInputDraftUpload(key, id, err),
    removeUpload: (id) => useDraftStore.getState().removeInputDraftUpload(key, id),
    getBody: () => useDraftStore.getState().inputDrafts[key] ?? "",
    appendToBody: (md) => useDraftStore.getState().appendToInputDraft(key, md),
  }), [useDraftStore, selectionDraftStore, registryPrefix]);
  const uploadBinding = useMemo(
    () => makeUploadBinding(draftKey),
    [makeUploadBinding, draftKey],
  );
  // Coordinator-owned uploads (MUL-5181 L2): survive window close, abort on
  // logout, are dropped after a reload. `gate` widens the editor gate
  // with the draft's placeholders so a REOPENED composer over a still-running
  // upload cannot send past it.
  const {
    uploads: draftUploads,
    attachments: draftAttachments,
    handleUpload,
    gate,
  } = useCoordinatedUploads(uploadBinding, storeUploads, {}, uploadGate, editorRef, {
    resolveUploadTarget: () => makeUploadBinding(editorDraftKeyRef.current),
    liveRegistryKey: `${registryPrefix}:${loadedDraftKey}`,
  });
  const currentGateRef = useRef(gate);
  currentGateRef.current = gate;
  const handleScopedUpload = useCallback(async (file: File, uploadId?: string) => {
    if (selectionDraftStore && (!selectionDraftStore.getState().isCurrent() ||
      !selectionDraftScope || !isSelectionScopeCurrent(selectionDraftScope))) return null;
    const result = await handleUpload(file, uploadId);
    // Workspace navigation may keep the original upload alive; an account or
    // server change must never insert its result into a still-mounted editor.
    return selectionDraftStore && !selectionDraftStore.getState().isCurrent() ? null : result;
  }, [handleUpload, selectionDraftStore, selectionDraftScope]);

  // Move the editor from the draft it holds to the draft that is selected.
  //
  // Two hazards make this more than "let the value sync handle it":
  //
  // 1. Unflushed keystrokes. `onUpdate` is debounced, and by the time a
  //    debounce armed under draft A fires, `onUpdate` resolves to the latest
  //    render's closure — it would file A's document under B. Flushing takes
  //    those bytes back and commits them to the key they were typed in.
  // 2. An in-flight upload. Guard 0 pins the document (see editorDraftKeyRef),
  //    so the switch cannot happen yet at all: we leave BOTH the document and
  //    its writes on the source key and retry when the gate clears
  //    (`uploadGate.uploading` is a dep). Blocking navigation instead would be
  //    a worse trade — the user waits on a network round-trip to change tabs.
  //
  // Case 2 also has to force the adopt afterwards: ContentEditor's sync effect
  // CONSUMED the value change while Guard 0 was up (lastSyncedValueRef
  // advances before the guard), so it will never re-run for that value and the
  // target draft would never load on its own.
  //
  // useLayoutEffect, not useEffect, for two ordering reasons: passive effects
  // run child-first, so a passive flush here would land AFTER ContentEditor's
  // sync effect had already skipped on a dirty editor; and a layout effect is
  // part of the commit, so no pending debounce timer can fire ahead of it.
  const deferredAdoptRef = useRef(false);
  useLayoutEffect(() => {
    const loadedKey = editorDraftKeyRef.current;
    if (loadedKey === draftKey) return;
    if (editorRef.current?.hasActiveUploads() === true) {
      // Pinned. Stay bound to the source draft until the upload settles.
      deferredAdoptRef.current = true;
      logger.debug("input.draft switch deferred by in-flight upload", {
        from: loadedKey,
        to: draftKey,
      });
      return;
    }
    const pending = editorRef.current?.flushPendingUpdate() ?? null;
    if (pending !== null) {
      logger.debug("input.draft flush on key change", { from: loadedKey, to: draftKey });
      commitDraft(loadedKey, pending);
    }
    editorDraftKeyRef.current = draftKey;
    setLoadedDraftKey(draftKey);
    if (!deferredAdoptRef.current) return;
    deferredAdoptRef.current = false;
    const incoming = useDraftStore.getState().inputDrafts[draftKey] ?? "";
    logger.debug("input.draft adopting after upload settled", { key: draftKey });
    editorRef.current?.adoptContent(incoming);
    setIsEmpty(!incoming.trim());
  }, [draftKey, uploadGate.uploading, commitDraft, useDraftStore]);

  // Quote is a single-use append to the actual loaded document, never a replacement
  // of the persisted (possibly debounced) value. A pinned upload delays delivery.
  useEffect(() => {
    const op = pendingQuoteOperation;
    if (draftKeyOverride || !isVisible || !op || op.action !== "quote" || op.handoff !== "pending" ||
      op.status !== "draft" || op.targetId !== draftKey || !isSelectionScopeCurrent(op.scope)) return;
    let frame = 0;
    let cancelled = false;
    const stillPending = () => {
      const state = useSelectionActionStore.getState();
      const live = state.operations?.find((item) => item.id === op.id)
        ?? (state.operation?.id === op.id ? state.operation : null);
      return !cancelled && live?.id === op.id && live.revision === op.revision && live.targetId === op.targetId &&
        live.handoff === "pending" && live.status === "draft" && isSelectionScopeCurrent(op.scope) && editorDraftKeyRef.current === op.targetId;
    };
    const deliver = async () => {
      if (!stillPending() ||
        editorRef.current?.hasActiveUploads() || currentGateRef.current.isBlocked()) return;
      if (!editorRef.current?.isReady()) { frame = requestAnimationFrame(() => { void deliver(); }); return; }
      try {
        const [sourceAllowed, target] = await Promise.all([
          queryClient.fetchQuery(selectionSourceAccessOptions(op)),
          queryClient.fetchQuery(selectionChatSessionOptions(op.scope, op.targetId!)),
        ]);
        if (!sourceAllowed || !target || !stillPending() || target.id !== op.targetId ||
          target.workspace_id !== op.scope.workspaceId || target.creator_id !== op.scope.viewerId || target.channel_source || target.status === "archived") return;
      } catch { return; }
      if (!stillPending() || currentGateRef.current.isBlocked()) return;
      const consumed = useSelectionActionStore.getState().consumeHandoff(op.id, op.scope, editorDraftKeyRef.current, () => {
        const editor = editorRef.current;
        if (!editor || !editor.isReady() || editor.hasActiveUploads()) return false;
        editor.flushPendingUpdate();
        if (!hasSelectionReference(editor.getMarkdown(), op.id) &&
          !editor.insertMarkdownAtEnd(serializeSelectionReference({
            ...op.excerpt,
            id: op.id,
            ...(op.excerpt.source.kind === "source_code" ? { kind: "source_code" as const } : {}),
          }))) return false;
        // Existing attachments are preserved; this handoff only appends material.
        setInputDraft(editorDraftKeyRef.current, editor.getMarkdown());
        setIsEmpty(false);
        return true;
      });
      // A moved chat can end up under the confirmation while resizing.
      if (consumed) toast.success(tSelection(($) => $.chat.draft_saved), {
        position: "top-center", duration: 1800, style: { pointerEvents: "none" },
      });
    };
    void deliver();
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [pendingQuoteOperation, draftKey, draftKeyOverride, isVisible, loadedDraftKey, gate.uploading, setInputDraft, queryClient, tSelection]);

  // Grab keyboard focus when the owner bumps `focusRequest` (a new chat was
  // started) so the user can type immediately. The editor's `focus()` latches
  // through to `onCreate` when it isn't mounted yet, so this works even on the
  // first render of a freshly-mounted compose box. `0` is inert on purpose.
  useEffect(() => {
    if (!focusRequest) return;
    editorRef.current?.focus();
  }, [focusRequest]);

  // A conversation-starter click is an explicit replacement, not an ordinary
  // external store sync. ContentEditor deliberately rejects external values
  // while it has dirty local text, so adopting here prevents the old text's
  // pending debounce from winning the race and overwriting the chosen prompt.
  // Wait out active uploads: adopting content while an upload node is present
  // would strand its completion callback.
  useLayoutEffect(() => {
    if (!conversationStarterRequest) return;
    if (appliedConversationStarterIdRef.current === conversationStarterRequest.id) return;
    if (editorDraftKeyRef.current !== draftKey) return;
    if (editorRef.current?.hasActiveUploads() === true) return;

    editorRef.current?.flushPendingUpdate();
    appliedConversationStarterIdRef.current = conversationStarterRequest.id;
    commitDraft(draftKey, conversationStarterRequest.content);
    editorRef.current?.adoptContent(conversationStarterRequest.content);
    setIsEmpty(!conversationStarterRequest.content.trim());
    onConversationStarterApplied?.();
  }, [
    commitDraft,
    draftKey,
    onConversationStarterApplied,
    conversationStarterRequest,
    uploadGate.uploading,
  ]);

  useEffect(() => {
    if (!restoreDraftRequest) {
      appliedRestoreIdRef.current = null;
      return;
    }
    if (appliedRestoreIdRef.current === restoreDraftRequest.id) return;
    // Session-scoped restore: if this draft belongs to a specific session,
    // wait until the user is actually viewing it. A fire-and-forget send that
    // failed after the user navigated away must not dump its content into the
    // session they're now looking at — the request stays pending until they
    // return to the source session (draftKey then matches).
    if (restoreDraftRequest.sessionId && restoreDraftRequest.sessionId !== draftKey) {
      return;
    }
    // A draft with text OR staged attachments is user work in progress — never
    // overwrite either with a restore (the attachment write below replaces the
    // whole staged list). This is a WAIT, not a decision: the request stays
    // pending and this effect re-runs on every draft change, so the restore
    // lands as soon as the user sends or clears what they were typing. Marking
    // it done here would strand it for the rest of this composer's life.
    if (inputDraft.trim() || draftUploads.length > 0) {
      logger.debug("input.restore waiting: draft has content", {
        draftKey,
        restoreId: restoreDraftRequest.id,
      });
      return;
    }
    appliedRestoreIdRef.current = restoreDraftRequest.id;
    setInputDraft(draftKey, restoreDraftRequest.content);
    editorRef.current?.adoptContent(restoreDraftRequest.content);
    // Restores carry completed server rows — stage them as uploaded entries.
    setInputDraftAttachments(
      draftKey,
      (restoreDraftRequest.attachments ?? []).map(attachmentToDraftUpload),
    );
    setIsEmpty(!restoreDraftRequest.content.trim());
    onRestoreDraftApplied?.();
  }, [
    draftKey,
    inputDraft,
    draftUploads,
    onRestoreDraftApplied,
    restoreDraftRequest,
    setInputDraft,
    setInputDraftAttachments,
  ]);

  // Drop zone wraps the rounded card so a drop anywhere on the input
  // surface routes the file through the editor's upload extension (same
  // handler as the in-editor paste path).
  const { isDragOver, dropZoneProps } = useFileDropZone({
    onDrop: (files) => files.forEach((f) => editorRef.current?.uploadFile(f)),
  });

  // The unified await-then-render send contract (MUL-5181). `useComposerSubmit`
  // owns the six-step pessimistic submit — empty-guard, synchronous single-flight
  // (a ref, so a double Mod+Enter in one tick cannot slip past a render-behind
  // state boolean and double-send), the submit-time upload re-check, and the
  // `submitting` lock/spinner. The chat-specific work — the loaded-draft guard,
  // attachment-id resolution, and the owner-driven `commitInput` handoff — stays
  // here in `onSubmit`, which receives the already-normalized content.
  // Set by `commitInput` when it actually scrubbed the visible document; read
  // back by `afterAccepted` a moment later to decide whether the caret may
  // return. Reset at the top of every submit so a rejected send cannot leave a
  // stale `true` behind for the next one.
  const editorScrubbedRef = useRef(false);

  const { submitting, submit } = useComposerSubmit({
    editorRef,
    uploadGate: gate,
    containerRef: composerRef,
    // Chat keeps the caret in the box after a send (the next turn is typed in
    // the same place), except when the commit left the editor alone — see
    // `editorScrubbedRef`.
    afterAccepted: () =>
      editorScrubbedRef.current && isVisible && refocusAfterSend ? "refocus" : "none",
    onSubmit: async (content: string): Promise<boolean> => {
      editorScrubbedRef.current = false;
      // These states disable the SubmitButton, but Mod+Enter bypasses it — so a
      // read-only or busy composer must still refuse the keyboard path.
      if (disabled || noAgent || (isRunning && !allowSubmitWhileRunning)) {
        logger.debug("input.send skipped", {
          disabled,
          noAgent,
          runningWithoutQueueSupport: !!isRunning && !allowSubmitWhileRunning,
        });
        return false;
      }
      // The editor is still holding a DIFFERENT draft's document than the one
      // selected — an upload pinned it and the adopt below has not run yet. The
      // upload gate (re-checked inside useComposerSubmit) covers most of that
      // window, but not the sliver between the upload's final dispatch (node
      // gone) and the re-render that adopts: React flushes that state update on a
      // scheduler task, so a submit can land first. Sending here would post the
      // source draft's text into the selected session and then clear the wrong
      // draft.
      if (editorDraftKeyRef.current !== draftKey) {
        logger.debug("input.send skipped: composer still holds another draft", {
          loaded: editorDraftKeyRef.current,
          selected: draftKey,
        });
        return false;
      }
      // Only send attachment IDs for uploads still present in the content.
      // Edits / deletions that remove the markdown URL also drop the binding.
      const activeIds: string[] = [];
      for (const attachment of draftAttachments) {
        if (isAttachmentReferenced(content, attachment)) activeIds.push(attachment.id);
      }
      const uniqueActiveIds = Array.from(new Set(activeIds));
      // Capture draft key BEFORE onSend — creating a new session mutates
      // activeSessionId synchronously, so reading it after onSend would point
      // at the new session and leave the old draft orphaned.
      const keyAtSend = draftKey;
      // Stale-submit guard (MUL-5181 P0): snapshot the sent draft's persisted
      // value, flushing the editor's pending debounce first so pre-submit
      // typing is inside the snapshot. A late success may only clear what it
      // actually sent — text typed DURING the send (or by a reopened composer
      // after this one unmounted) survives in both the editor and the store.
      const pendingFlush = editorRef.current?.flushPendingUpdate?.();
      if (pendingFlush != null) commitDraft(editorDraftKeyRef.current, pendingFlush);
      const draftValueAtSend = useDraftStore.getState().inputDrafts[keyAtSend];
      let committed = false;
      const commitInput = (options?: { extraDraftKeys?: string[]; clearEditor?: boolean }) => {
        if (committed) return;
        committed = true;
        // `clearEditor === false` means the owner sent fire-and-forget while the
        // user had already navigated to another session. The editor instance is
        // shared across sessions, so it now shows (and the user may be typing
        // into) a DIFFERENT draft — clearing it or blurring would wipe that
        // visible input. Only scrub the editor when the user is still on the
        // session they sent from.
        // Flush typing still inside the debounce window before judging: it
        // belongs to the LOADED document and must count as a mid-flight edit.
        const lateMd = editorRef.current?.flushPendingUpdate?.();
        if (lateMd != null) commitDraft(editorDraftKeyRef.current, lateMd);
        const liveDraft = useDraftStore.getState().inputDrafts[keyAtSend];
        const untouched = liveDraft === undefined || liveDraft === draftValueAtSend;
        if (options?.clearEditor !== false && untouched) {
          editorRef.current?.clearContent();
          // Scrubbed the document the user was looking at, so the caret belongs
          // back here: chat is a conversation and the next turn is typed in the
          // same box. `useComposerSubmit` reads this flag to decide, because the
          // other branches must NOT grab focus — a fire-and-forget send from
          // another session (`clearEditor: false`) leaves this shared editor
          // showing a DIFFERENT draft the user may be typing into.
          editorScrubbedRef.current = true;
          setIsEmpty(true);
        }
        // The sent draft's data is cleared only when untouched — the message
        // is on its way, but a draft replaced since the snapshot is NEWER work
        // and must not resurface as collateral.
        if (untouched) clearInputDraft(keyAtSend);
        for (const key of options?.extraDraftKeys ?? []) {
          if (key !== keyAtSend) clearInputDraft(key);
        }
      };
      logger.info("input.send", {
        contentLength: content.length,
        draftKey: keyAtSend,
        attachmentCount: uniqueActiveIds.length,
      });
      const accepted = await onSend(
        content,
        uniqueActiveIds.length > 0 ? uniqueActiveIds : undefined,
        commitInput,
        draftAttachments.filter((attachment) => uniqueActiveIds.includes(attachment.id)),
      );
      // Owner rejected the send (or threw, which useComposerSubmit also treats
      // as a rejection): the draft was never committed, so it stays put for
      // retry. Only a commit — here or by the owner — clears it.
      if (accepted === false) return false;
      if (!committed) commitInput();
      return true;
    },
  });

  const placeholder = agentAccessRevoked
    ? t(($) => $.input.placeholder_access_revoked)
    : noAgent
    ? noAgentPlaceholder ?? t(($) => $.input.placeholder_no_agent)
    : disabled
      ? agentArchived
        ? t(($) => $.input.placeholder_archived_agent)
        : agentRuntimeRequired
          ? t(($) => $.input.placeholder_runtime_required)
        : t(($) => $.input.placeholder_archived)
      : agentName
        ? t(($) => $.input.placeholder_named, { name: agentName })
        : t(($) => $.input.placeholder_default);

  const uploadEnabled = !!uploadAllowed && !disabled && !noAgent;
  const visualPromptEnabled = !disabled && !noAgent;
  const handleRequestVisualDiagrams = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const prompt = tEditor(($) => $.slash_command.diagram_prompt);
    const current = editor.getMarkdown();
    if (!current.includes(prompt)) {
      if (editor.insertMarkdownAtEnd(prompt)) {
        const merged = editor.getMarkdown();
        commitDraft(editorDraftKeyRef.current, merged);
        setIsEmpty(!merged.trim());
      }
    }
    editor.focus();
  }, [commitDraft, tEditor]);
  // Lock only while the send request itself is creating/resolving the target
  // session. Once accepted, its project can still be detached while agent work
  // continues: changing session metadata does not cancel or move that task.
  const projectSelectionEnabled =
    !!onProjectChange &&
    !disabled &&
    !noAgent &&
    !submitting &&
    !isProjectUpdating;
  const selectedProject = projects.find((project) => project.id === projectId);
  const inlineActions = compact && !selectedProject && !leftAdornment;

  return (
    <div
      ref={composerRef}
      className={cn(
        // The composer grows with the draft up to half the surface it sits on
        // — a fixed 160px cap made long drafts unreadable in a five-line
        // porthole (MUL-5196). `max-h-[50%]` resolves against the chat
        // surface (floating window, chat tab, agent builder), all of which
        // give this wrapper a definite height, so the cap scales when the
        // user resizes or expands the window. The wrapper must be a flex
        // column for the card below to shrink into that cap instead of
        // spilling out of it.
        embedded ? "flex min-h-0 flex-col group-data-[maximized=true]/popup:flex-1" : "flex max-h-[50%] min-h-0 flex-col pb-3 pt-0",
        !embedded && CHAT_GUTTER,
        // Static elevation, NOT queue-conditional: ChatQueue tucks its bottom
        // edge under this surface (z-0 + negative margin on its side), and the
        // composer simply always paints on top. Its own chrome never varies.
        "relative z-10",
        // Outer wrapper carries the disabled cursor. Inner card sets
        // pointer-events-none, which suppresses hover (and therefore
        // any cursor of its own) — splitting the two layers lets hover
        // bubble back here so the browser actually reads cursor.
        noAgent && "cursor-not-allowed",
      )}
    >
      {selectionStorageError && <p role="status" className="mb-2 text-body text-destructive">{tSelection(($) => $.host.storage_error)}</p>}
      <div
        data-slot="chat-input-surface"
        {...(uploadEnabled ? dropZoneProps : {})}
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.nativeEvent.isComposing) return;
          if (isRunning && onStop && !isStopping) {
            const isModDot =
              (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === ".";
            const isEmptyEscape =
              e.key === "Escape" &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.shiftKey &&
              !e.altKey &&
              hasNothingToSend;
            if (isModDot || isEmptyEscape) {
              e.preventDefault();
              onStop();
              return;
            }
          }
          if (
            e.key === "ArrowUp" &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.shiftKey &&
            !e.altKey &&
            hasNothingToSend &&
            onEditLastQueued
          ) {
            e.preventDefault();
            onEditLastQueued();
          }
        }}
        className={cn(
          // max-h-96 is the absolute ceiling on top of the wrapper's 50%: on a
          // tall surface half the height is more composer than anyone reads at
          // once, and it keeps the cap finite if a future host ever mounts the
          // composer without a definite height (percentage max-height would
          // then resolve to none).
          embedded ? "w-full" : CHAT_COLUMN,
          "relative max-h-96 rounded-lg border border-surface-border bg-surface transition-[border-color,box-shadow] focus-within:border-brand focus-within:ring-2 focus-within:ring-ring/20 group-data-[maximized=true]/popup:max-h-none group-data-[maximized=true]/popup:flex-1",
          inlineActions
            ? "grid min-h-11 grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[minmax(0,1fr)] items-end gap-1 p-1.5 pointer-coarse:min-h-15"
            : "flex min-h-16 flex-col pb-9 pointer-coarse:pb-13",
          // Visual + interaction lock when there's no agent. We don't
          // toggle ContentEditor's editable mode (Tiptap can't switch
          // cleanly post-mount, and the prop has been removed); instead
          // we drop pointer events at the wrapper level so clicks miss
          // the editor entirely, and dim the surface so it reads as
          // "disabled" rather than "broken".
          noAgent && "pointer-events-none opacity-60",
        )}
        aria-disabled={noAgent || undefined}
      >
        {isVisible && selectedProject && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2">
            <div
              className={cn(
                "inline-flex max-w-full",
                !projectSelectionEnabled && "pointer-events-none opacity-60",
              )}
            >
              <ProjectPicker
                projectId={selectedProject.id}
                onUpdate={(updates) => onProjectChange?.(updates.project_id ?? null)}
                disabled={!projectSelectionEnabled}
                triggerRender={
                  <ClearablePillButton
                    disabled={!projectSelectionEnabled}
                    aria-label={t(($) => $.input.change_project_context)}
                    title={t(($) => $.input.change_project_context)}
                    onClear={() => onProjectChange?.(null)}
                    clearLabel={t(($) => $.input.remove_project_context)}
                    className="h-6 border-surface-border bg-surface-raised font-medium text-foreground"
                  />
                }
              />
            </div>
            {projectContextUnsupported && (
              <span className="inline-flex min-w-0 items-center gap-1 text-caption text-warning">
                <TriangleAlert className="size-3 shrink-0" />
                {t(($) => $.input.project_context_unsupported)}
              </span>
            )}
          </div>
        )}
        <div className={cn(
          "min-h-0 overflow-y-auto",
          inlineActions ? "col-start-2 row-start-1 self-stretch p-1" : "flex-1 px-3 py-2",
        )}>
          <ContentEditor
            isVisible={isVisible}
            // See the editorKey / draftKey split note above — editor identity
            // intentionally tracks neither the session nor the agent.
            key={editorKey}
            ref={editorRef}
            value={inputDraft}
            placeholder={placeholder}
            onUpdate={(md) => {
              setIsEmpty(!md.trim());
              // The LOADED key, not the selected one: while an upload pins the
              // document this fires for the source draft's body — including the
              // upload's own completion dispatch.
              commitDraft(editorDraftKeyRef.current, md);
            }}
            onSubmit={submit}
            onUploadFile={uploadEnabled ? handleScopedUpload : undefined}
            pasteAsFileThreshold={PASTE_AS_FILE_THRESHOLD}
            onUploadingChange={uploadGate.onUploadingChange}
            attachments={draftAttachments}
            debounceMs={100}
            flushPendingOnUnmount={!!selectionDraftStore}
            mentionMode={contextItems ? "context" : "default"}
            mentionContextItems={contextItems}
            enableSlashCommands
            // The bubble menu carries the only affordance that can strip
            // formatting — "Normal text" (setParagraph) plus the mark/list
            // toggles. Once a `# ` input rule or a Markdown/HTML paste turns a
            // line into a heading, chat has no other way to remove it, so
            // without the bubble menu formatting can be created but never
            // undone (MUL-5106).
            showBubbleMenu
          />
        </div>
        {isVisible && (uploadEnabled || projectSelectionEnabled || leftAdornment) && (
          <div className={cn("flex items-center gap-1", inlineActions ? "col-start-1 row-start-1" : "absolute bottom-1.5 left-1.5")}>
            {(uploadEnabled || projectSelectionEnabled) && (
              <ChatAddMenu
                onSelectFile={uploadEnabled
                  ? (file) => editorRef.current?.uploadFile(file)
                  : undefined}
                projects={projects}
                projectId={projectId}
                onSelectProject={projectSelectionEnabled ? onProjectChange : undefined}
                projectContextUnsupported={projectContextUnsupported}
                onRequestVisualDiagrams={visualPromptEnabled ? handleRequestVisualDiagrams : undefined}
              />
            )}
            {leftAdornment}
          </div>
        )}
        {isVisible && <div className={cn("flex items-center gap-1", inlineActions ? "col-start-3 row-start-1" : "absolute bottom-1 right-1.5")}>
          {isRunning && allowSubmitWhileRunning && !hasNothingToSend && !gate.uploading && onStop && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="rounded-full text-muted-foreground hover:text-foreground"
                    disabled={isStopping}
                    aria-label={isStopping
                      ? t(($) => $.input.stopping_tooltip)
                      : t(($) => $.input.stop_tooltip)}
                    onClick={onStop}
                  />
                }
              >
                {isStopping ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Square className="size-3 fill-current" aria-hidden="true" />
                )}
              </TooltipTrigger>
              <TooltipContent side="top">
                {isStopping
                  ? t(($) => $.input.stopping_tooltip)
                  : t(($) => $.input.stop_tooltip)}
              </TooltipContent>
            </Tooltip>
          )}
          <SubmitButton
            onClick={submit}
            disabled={hasNothingToSend || submitting || !!disabled || !!noAgent}
            loading={submitting || (!!isStopping && (!allowSubmitWhileRunning || hasNothingToSend || gate.uploading))}
            busy={gate.uploading}
            running={
              !!isRunning &&
              (!allowSubmitWhileRunning || hasNothingToSend || gate.uploading)
            }
            onStop={isStopping ? undefined : onStop}
            tooltip={gate.uploading
              ? tEditor(($) => $.upload.in_progress)
              : isRunning
                ? t(($) => $.input.queue_send_tooltip)
                : sendShortcut
                  ? `${t(($) => $.input.send_tooltip)} · ${formatShortcut(sendShortcut)}`
                  : t(($) => $.input.send_tooltip)}
            ariaLabel={gate.uploading
              ? tEditor(($) => $.upload.in_progress)
              : isRunning
                ? t(($) => $.input.queue_send_tooltip)
              : t(($) => $.input.send_tooltip)}
            stopTooltip={isStopping
              ? t(($) => $.input.stopping_tooltip)
              : t(($) => $.input.stop_tooltip)}
            stopAriaLabel={isStopping
              ? t(($) => $.input.stopping_tooltip)
              : t(($) => $.input.stop_tooltip)}
          />
        </div>}
        {uploadEnabled && isDragOver && <FileDropOverlay />}
      </div>
    </div>
  );
}
