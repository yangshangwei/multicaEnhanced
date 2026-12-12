"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelsTopLeft, Sparkles } from "lucide-react";
import { api, canSwitchAIAssistService, classifyAIAssistError } from "@multica/core/api";
import { usePrepareIssueDraft } from "@multica/core/issues/mutations";
import type { CreateMode } from "@multica/core/issues/stores/create-mode-store";
import { useIssueDraftStore, type IssueCreateDraft, type IssueCreateManual } from "@multica/core/issues/stores/draft-store";
import {
  captureQuickCreateScope, isQuickCreateScopeCurrent, type QuickCreateActorRef, type QuickCreateScope,
} from "@multica/core/issues/stores/quick-create-store";
import type { PrepareIssueDraftRequest, PrepareIssueDraftResponse } from "@multica/core/types";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../i18n";
import { IssueDraftReview } from "./issue-draft-review";

type Source = Omit<PrepareIssueDraftRequest, "mode"> & { actor?: QuickCreateActorRef | null };
type Draft = PrepareIssueDraftResponse;
interface Snapshot {
  input: PrepareIssueDraftRequest;
  actor?: QuickCreateActorRef | null;
  scope: QuickCreateScope;
  endpoint: string;
  context: string;
}
interface Review {
  snapshot: Snapshot;
  mode: CreateMode;
  draft: Draft | null;
  streamingDraft?: Draft | null;
  interruptedPreview?: Draft | null;
  providerLabel?: string | null;
  dirty: boolean;
  manual?: IssueCreateManual;
  pending: boolean;
  error?: string;
}
export interface IssueDraftWorkspace {
  active: boolean;
  ready: boolean;
  title: string;
  description: string;
  prompt: string;
  start: (source: Source) => void;
  valid: () => boolean;
  action: (onClick: () => void) => ReactNode;
  body: (options: { disabled: boolean; actor?: ReactNode; children?: ReactNode }) => ReactNode;
  back: () => void;
  accepted: () => void;
  beforeSubmit?: (submit: () => void) => void;
  takeover?: { fields: IssueCreateManual; update: (fields: Partial<IssueCreateManual>) => void };
}

// Only user-authored Markdown belongs in the description. Model-supplied
// checklist labels and the agent's title are plain text, even after editing.
function escapeLine(text: string) {
  return text.trim().replace(/[\r\n\u2028\u2029]+/g, " ").replace(/[!-/:-@[-`{-~]/g, "\\$&");
}

function sameDocument(input: PrepareIssueDraftRequest, draft: IssueCreateDraft) {
  return input.mode === "agent"
    ? input.text === draft.agent.prompt.trim()
    : input.text === draft.manual.description.trim() && (input.title ?? "") === draft.manual.title.trim();
}

function sameOwner(snapshot: Snapshot) {
  return snapshot.endpoint === api.getSessionScope() && isQuickCreateScopeCurrent(snapshot.scope);
}

export function useIssueDraftWorkspace(wsId: string, origin: CreateMode, context: string, onClose: () => void) {
  const { t } = useT("modals");
  const { mutateAsync, reset } = usePrepareIssueDraft(wsId);
  const [review, setReview] = useState<Review | null>(null);
  const [open, setOpen] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [confirm, setConfirm] = useState<{ kind: "close" | "replace" | "submit"; proceed: () => void } | null>(null);
  const request = useRef<AbortController | null>(null);
  const consumed = useRef(false);
  // A replacement can have a different source. Do not discard the last
  // edited copy until a fully validated replacement arrives.
  const backup = useRef<Review | null>(null);
  const sourceDraft = useIssueDraftStore((state) => state.draft);
  const owned = review && review.snapshot.context === context && review.snapshot.scope.workspaceId === wsId && sameOwner(review.snapshot);
  const active = !!owned && open;
  const current = active ? review : null;
  const stale = !!current && !sameDocument(current.snapshot.input, sourceDraft);
  const draft = current?.draft;
  const title = draft?.title.trim() ?? "";
  const criteria = draft?.criteria.filter((item) => item.text.trim()).map((item) => `- [ ] ${escapeLine(item.text)}`);
  const description = [draft?.description.trim(), criteria?.join("\n")].filter(Boolean).join("\n\n");
  const prompt = [escapeLine(title), description].filter(Boolean).join("\n\n");
  const ready = !!current && !current.pending && !stale && !!draft && !!title && !confirm;

  function abort() {
    request.current?.abort();
    request.current = null;
  }

  useLayoutEffect(() => abort, [wsId, context]);
  useLayoutEffect(() => {
    if (review && !owned) {
      backup.current = null;
      abort();
      setOpen(false);
      setReview(null);
      setConfirm(null);
    }
  }, [review, owned]);

  function back() {
    abort();
    setOpen(false);
    const previous = backup.current;
    backup.current = null;
    setReview((last) => previous ?? (last?.draft ? { ...last, pending: false } : null));
  }

  async function prepare(next: Review, preferAlternate = false) {
    const { snapshot } = next;
    if (!sameOwner(snapshot)) return;
    abort();
    consumed.current = false;
    const controller = new AbortController();
    request.current = controller;
    setOpen(true);
    setReview({ ...next, streamingDraft: null, interruptedPreview: null, pending: true, error: undefined });
    const { input } = snapshot;
    const live = () => request.current === controller && sameOwner(snapshot);
    let latestStreaming: Draft | null = null;
    const updateStream = (patch: (prev: Draft) => Draft) => {
      if (!live()) return;
      setReview((currentReview) => {
        if (!currentReview || !currentReview.pending) return currentReview;
        const base: Draft = currentReview.streamingDraft ?? { title: "", description: "", criteria: [] };
        const updated = patch(base);
        latestStreaming = updated;
        return { ...currentReview, streamingDraft: updated };
      });
    };
    try {
      if (Array.from(input.text).length > 20000 || Array.from(input.title ?? "").length > 500) {
        setReview({ ...next, streamingDraft: null, pending: false, error: t(($) => $.create_issue.draft_review.limit) });
        return;
      }
      const result = await mutateAsync({
        ...input,
        signal: controller.signal,
        ...(preferAlternate ? { preferAlternate: true } : {}),
        onStart: (start) => {
          if (!live()) return;
          const sourceName = start.source === "server" ? t(($) => $.create_issue.ai_wait.server_source) : start.provider_name;
          const label = start.model ? `${sourceName} · ${start.model}` : sourceName;
          setReview((currentReview) => currentReview && currentReview.pending ? { ...currentReview, providerLabel: label } : currentReview);
        },
        onTitle: (nextTitle) => updateStream((prev) => ({ ...prev, title: nextTitle })),
        onDescription: (nextDescription) => updateStream((prev) => ({ ...prev, description: nextDescription })),
        onCriterion: (item) => updateStream((prev) => {
          if (prev.criteria.some((existing) => existing.text === item.text && existing.source === item.source)) {
            return prev;
          }
          return { ...prev, criteria: [...prev.criteria, { text: item.text, source: item.source }] };
        }),
      });
      if (!live()) return;
      backup.current = null;
      setReview({ ...next, draft: result, streamingDraft: null, interruptedPreview: null, providerLabel: null, dirty: false, pending: false, error: undefined });
    } catch (error) {
      if (!live()) return;
      const classified = classifyAIAssistError(error);
      if (classified.kind === "aborted") return;
      const interrupted = classified.stage === "after_output" ? latestStreaming : null;
      const message = interrupted ? t(($) => $.create_issue.ai_wait.stream_interrupted)
        : classified.kind === "unavailable" ? t(($) => $.create_issue.draft_review.unavailable)
        : classified.kind === "busy" ? t(($) => $.create_issue.draft_review.busy)
        : classified.kind === "timeout" ? t(($) => $.create_issue.draft_review.timeout)
        : t(($) => $.create_issue.draft_review.failed);
      setReview({ ...next, streamingDraft: null, interruptedPreview: interrupted, providerLabel: null, pending: false, error: message });
    } finally {
      if (request.current === controller) {
        request.current = null;
        reset();
        if (!sameOwner(snapshot)) {
          setReview(null);
          setOpen(false);
        }
      }
    }
  }

  function replace(next: Review) {
    const proceed = () => {
      if (review?.dirty) backup.current = review;
      void prepare(next);
    };
    if (review?.dirty) setConfirm({ kind: "replace", proceed });
    else proceed();
  }

  function start({ actor, text, title: sourceTitle }: Source) {
    const scope = captureQuickCreateScope(wsId);
    if (!scope || !text.trim()) return;
    const input = { mode: origin, text: text.trim(), title: sourceTitle?.trim() || undefined };
    if (owned && review.draft && origin === review.snapshot.input.mode
      && input.text === review.snapshot.input.text && input.title === review.snapshot.input.title) {
      setOpen(true);
      return;
    }
    const snapshot = { scope, input, actor, endpoint: api.getSessionScope(), context };
    replace({ snapshot, mode: origin, draft: null, dirty: false, pending: false });
  }

  function valid() {
    if (!ready || !current || consumed.current || request.current || !sameOwner(current.snapshot)) return false;
    const live = useIssueDraftStore.getState().draft;
    return sameDocument(current.snapshot.input, live) && !live.shared.attachments.some((a) => a.status === "uploading");
  }

  function accepted() {
    if (!current || consumed.current || !sameOwner(current.snapshot)) return;
    consumed.current = true;
    backup.current = null;
    useIssueDraftStore.getState().clearDraft(current.snapshot.input.mode);
    setReview(null);
    setOpen(false);
    setGeneration((n) => n + 1);
  }

  function close() {
    if (!consumed.current && (review?.dirty || backup.current) && owned) {
      setConfirm({ kind: "close", proceed: onClose });
      return;
    }
    abort();
    onClose();
  }

  function switchDestination() {
    if (!current) return;
    if (current.mode === "manual") {
      setReview({ ...current, mode: "agent" });
      return;
    }
    // Initialize once. A user who explicitly chose Unassigned must never
    // silently regain an agent on a round trip through the preview.
    const { agent, manual } = sourceDraft;
    const actor = agent.actorId && agent.actorType
      ? { id: agent.actorId, type: agent.actorType } : current.snapshot.actor;
    const fields = current.manual ?? {
      title: "", description: "", status: "todo", startDate: null, labelIds: [], propertyValues: {},
      assigneeType: manual.assigneeId ? manual.assigneeType : actor?.type,
      assigneeId: manual.assigneeId ?? actor?.id,
    };
    setReview({ ...current, mode: "manual", manual: fields });
  }

  const workspace: IssueDraftWorkspace = {
    takeover: current?.mode === "manual" && current.manual ? {
      fields: current.manual,
      update: (fields) => setReview((previous) => previous?.manual
        ? { ...previous, manual: { ...previous.manual, ...fields }, dirty: true } : previous),
    } : undefined,
    beforeSubmit: !active && review ? (submit) => {
      const proceed = () => {
        consumed.current = true;
        setReview(null);
        backup.current = null;
        submit();
      };
      if (review.dirty) setConfirm({ kind: "submit", proceed });
      else proceed();
    } : undefined,
    active, ready, title, description, prompt, start, valid, accepted, back,
    action: (onClick) => (
      <Button type="button" size="sm" variant="brandSubtle" className="max-sm:min-h-11 pointer-coarse:min-h-11" onClick={onClick}>
        <Sparkles aria-hidden className="size-3.5" />
        {t(($) => $.create_issue.draft_review.prepare)}
        <PanelsTopLeft aria-hidden className="size-3.5 max-sm:hidden" />
      </Button>
    ),
    body: ({ disabled, actor, children }) => current && (
      <IssueDraftReview
        source={current.snapshot.input}
        mode={current.mode}
        draft={current.draft}
        streamingDraft={current.streamingDraft ?? null}
        interruptedPreview={current.interruptedPreview ?? null}
        providerLabel={current.providerLabel ?? null}
        pending={current.pending}
        error={stale ? t(($) => $.create_issue.draft_review.stale) : current.error ?? null}
        disabled={disabled || stale}
        actor={actor}
        onCancel={back}
        onRetry={() => replace(current)}
        onSwitchService={canSwitchAIAssistService() ? () => void prepare(current, true) : undefined}
        onSwitchMode={current.snapshot.input.mode === "agent" ? switchDestination : undefined}
        onChange={(next) => setReview({ ...current, draft: next, dirty: true, error: undefined })}
      >
        {draft && !title && <p role="alert" className="text-caption text-destructive-foreground">{t(($) => $.create_issue.draft_review.empty_title)}</p>}
        {children}
      </IssueDraftReview>
    ),
  };

  const confirmation = confirm && (
    <AlertDialog open onOpenChange={(value) => { if (!value) setConfirm(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm.kind !== "replace" ? t(($) => $.create_issue.draft_review.discard_title) : t(($) => $.create_issue.draft_review.replace_title)}</AlertDialogTitle>
          <AlertDialogDescription>
            {confirm.kind === "submit" ? t(($) => $.create_issue.draft_review.submit_original_info)
              : confirm.kind === "close" ? t(($) => $.create_issue.draft_review.discard_info)
              : t(($) => $.create_issue.draft_review.replace_info)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t(($) => $.create_issue.draft_review.keep_editing)}</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setConfirm(null); confirm.proceed(); }}>
            {confirm.kind === "submit" ? t(($) => $.create_issue.draft_review.submit_original)
              : confirm.kind === "close" ? t(($) => $.create_issue.draft_review.disregard)
              : t(($) => $.create_issue.draft_review.replace)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { ...workspace, mode: current?.mode ?? origin, generation, close, confirmation };
}
