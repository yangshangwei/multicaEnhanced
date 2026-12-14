import { retireAppliedPersonalWorkTransfers } from "@multica/core/collaboration";
import { PersonalWorkResultMerge, type PersonalWorkResult } from "./personal-work-merge";
import { CollaborationHandoffPreview } from "./memory-panel";
import { HandoffResultPicker } from "./handoff-result-picker";
import { Fragment, useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, ChevronDown, CircleDot, CornerUpRight, FolderTree, LogOut, MessageSquare, Pencil, Reply, RotateCcw, Send, Undo2, UserRoundPlus, Wrench, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { collaborationFieldOptions, collaborationPropertyValueMatchesDefinition, collaborationKeys, executeCollaborationAction, isCollaborationDenied, parseCollaborationActionDraft, prepareCollaborationAction, useCollaborationPendingDrafts, useCollaborationStatusOptions,
  deriveCollaborationDetailState, collaborationCompletionTarget, useCollaborationDeliveryForm, collaborationCommentWithinByteLimit, collaborationDraftAttachmentsOptions, collaborationAttachmentsOptions,
  CollaborationInformationEstimateSchema, collaborationInformationTextValid,
  type CollaborationInformationRepairBasis, type CollaborationInformationRepairContext,
  type CollaborationAction, type CollaborationActionIntent, type CollaborationAttachment, type CollaborationComment, type CollaborationDraft, type CollaborationIssue, type CollaborationRecipientAccount, type CollaborationScope, type CollaborationStatusAction } from "@multica/core/collaboration";
import { usePopupVisibility } from "@multica/ui/components/ui/popup-visibility";
import { Button } from "@multica/ui/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@multica/ui/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@multica/ui/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { Input } from "@multica/ui/components/ui/input";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { useLocale, useT } from "../i18n";
import { StatusIcon } from "../issues/components/status-icon";
import { RichContent } from "../rich-content";
import { useCollaborationLabels } from "./labels";
import { CollaborationQueryState } from "./query-state";
import { CollaborationAccountPicker } from "./account-picker";
import { CollaborationParticipants, type ParticipantRemovalSelection } from "./participants";
import { CollaborationNextStep } from "./next-step";
import { CollaborationDiscussionNotice, type CollaborationDiscussionSummary } from "./discussion-notice";
import { CollaborationAttachmentPicker } from "./attachment-picker";
import { CollaborationSubmissionRecord } from "./delivery-panel";
import type { IssuePropertyValue } from "@multica/core/types";
import { CollaborationStageRefusalNotice } from "./stage-refusal-notice";
import { recoverFocus } from "./focus";
import { CollaborationIterationInput, CollaborationLabelInput, CollaborationPropertyInputs, CollaborationSourceInputs, type CollaborationSourceSelection } from "./field-inputs";

import { deliveryCompletionScope } from "@multica/core/issues";
import { CollaborationCompletionAuthorization, type CompletionAuthorizationSelection } from "./completion-authorization";
import { CollaborationInformationBlock, CollaborationInformationFields, CollaborationInformationRepairBasis as InformationRepairBasisFields } from "./information-block";

type ActionName = CollaborationAction["action"];
type SecondaryAction = Exclude<ActionName, "remove" | "cancel">;
const secondaryIcons: Record<SecondaryAction, LucideIcon> = {
  request_information: MessageSquare, transfer: CornerUpRight, invite: UserRoundPlus,
  return_information: Reply, repair_information: Wrench, submit_acceptance: Send, return_acceptance: Undo2,
  change_status: CircleDot, complete: Check, reopen: RotateCcw, leave: LogOut,
  edit: Pencil, edit_source_structure: FolderTree, change_iteration: CalendarDays,
};
type RepairObservation = Pick<CollaborationInformationRepairContext, "context_version" | "active_request_id"> & { status_options_version: string };
const successful = new Set(["participant_added", "already_participant", "transferred", "already_handler", "participant_left", "participant_removed", "information_requested", "information_returned", "information_repaired", "acceptance_submitted", "acceptance_returned", "status_changed", "status_unchanged", "completed", "cancelled", "reopened", "issue_edited", "iteration_changed", "unchanged"]);
const statusOnlyActions = new Set<ActionName>(["change_status", "cancel", "reopen"]);

export interface CollaborationInformationActions {
  disabled: boolean;
  returnBlocked?: boolean;
  requestInformation?: (opener: HTMLElement) => void;
  returnInformation?: (opener: HTMLElement) => void;
}

export function CollaborationWorkflow({ scope, issue, initialAction, initialStatus, resultFromComment, resultFromWork, onResultPrepared, onDiscuss, discussion, progress, personalWork, toolbarAction, information, embedded = false, constrained = false, onDismiss, onApplied, onBusyChange, dismissRef, renderHeader, renderLayout }: {
  scope: CollaborationScope; issue: CollaborationIssue; initialAction?: "transfer" | "change_status" | "edit"; initialStatus?: string;
  resultFromComment?: CollaborationComment | null; resultFromWork?: PersonalWorkResult | null; onResultPrepared?: () => void; onDiscuss?: () => void; discussion?: CollaborationDiscussionSummary;
  progress?: ReactNode;
  personalWork?: ReactNode;
  toolbarAction?: ReactNode;
  renderHeader?: (participants: ReactNode, headerActions?: ReactNode) => ReactNode;
  renderLayout?: (slots: { workflow: ReactNode; deliveryActions: ReactNode }) => ReactNode;
  information?: (actions: CollaborationInformationActions) => ReactNode;
  embedded?: boolean; constrained?: boolean; onDismiss?: () => void; onApplied?: () => void; onBusyChange?: (busy: boolean) => void; dismissRef?: Ref<() => void>;
}) {
  const { t } = useT("collaboration");
  const labels = useCollaborationLabels();
  const client = useQueryClient();
  const state = deriveCollaborationDetailState(issue, scope.userId);
  const informationOwner = JSON.stringify([scope.server, scope.userId, scope.apiScope, issue.id]);
  const [informationDirty, setInformationDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const continueEditing = useRef<HTMLButtonElement>(null);
  const dismissalTrigger = useRef<HTMLElement | null>(null);
  const [selection, setSelection] = useState<{ action: ActionName; informationOwner?: string } | null>(() => initialAction ? { action: initialAction } : null);
  const selected = selection?.action;
  const visible = usePopupVisibility();
  const [removalSelection, setRemovalSelection] = useState<(ParticipantRemovalSelection & { owner: string; dispatched: boolean }) | null>(null);
  const removalOpener = useRef<HTMLElement | null>(null);
  const removalCancel = useRef<HTMLButtonElement>(null);
  const removalAllowed = issue.human_delivery_version === 1 && issue.capabilities.read === true && issue.capabilities.remove_participants === true && issue.write_context != null && issue.creator.user_id.toLowerCase() === scope.userId.toLowerCase();
  const removalOpen = removalSelection !== null && removalSelection.owner === informationOwner && removalAllowed && visible;
  useEffect(() => { if (removalSelection && !removalOpen) setRemovalSelection(null); }, [removalSelection, removalOpen]);
  const [restored, setRestored] = useState<CollaborationAction | null>(null);
  const submitting = useRef(false);
  const trigger = useRef<HTMLElement | null>(null);
  const section = useRef<HTMLElement>(null);
  const actionRoot = useRef<HTMLDivElement>(null);
  const recoveryControl = useRef<HTMLButtonElement | null>(null);
  const recoveryOwner = useRef({ identity: informationOwner, visible });
  recoveryOwner.current = { identity: informationOwner, visible };
  const attachRecoveryControl = useCallback((element: HTMLButtonElement | null) => {
    const previous = recoveryControl.current;
    const owner = recoveryOwner.current.identity;
    // Refreshed facts can move exterior feedback after the dialog has returned
    // focus. Preserve only focus held by that exact removed recovery control.
    const preserveFocus = element === null && previous === document.activeElement;
    recoveryControl.current = element;
    if (preserveFocus) recoverFocus(() => {
      const next = recoveryControl.current;
      return recoveryOwner.current.visible && recoveryOwner.current.identity === owner && next?.isConnected
        && !next.closest("[hidden], [inert]") && !next.disabled ? next : null;
    });
  }, []);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [reviewingDiscussion, setReviewingDiscussion] = useState(false);
  const discussionNavigation = useRef<(() => void) | null>(null);
  const dismiss = () => {
    setConfirmDiscard(false); setInformationDirty(false);
    setRemovalSelection(null); setSelection(null); setReviewingDiscussion(false); discussionNavigation.current = null;
    onDismiss?.();
    if (embedded) recoverFocus(() => trigger.current, () => section.current);
  };
  const drafts = useCollaborationPendingDrafts({ ...scope, issueId: issue.id });
  const apply = useMutation({ mutationKey: [...collaborationKeys.issue(scope, issue.id), "human-action"], retry: false, networkMode: "always",
    mutationFn: ({ draft, recovery }: { draft: CollaborationDraft; recovery: boolean }) => executeCollaborationAction(client, scope, draft, recovery),
    onSuccess: (result, { draft, recovery }) => {
      if (removalSelection?.draft.requestId === draft.requestId && result.code !== "participant_removed") return;
      if (successful.has(result.code) && (result.status === undefined || result.status < 400)) {
        const restoreRemovalFocus = result.code === "participant_removed" && removalSelection?.owner === informationOwner
          ? removalOpener.current : null;
        onApplied?.();
        dismiss();
        if (restoreRemovalFocus) recoverFocus(() => visible && restoreRemovalFocus.isConnected &&
          !restoreRemovalFocus.matches(':disabled, [aria-disabled="true"]') && !restoreRemovalFocus.closest("[hidden], [inert]")
          ? restoreRemovalFocus : null);
        return;
      }
      if (recovery) {
        const original = parseCollaborationActionDraft(draft);
        if (original.action !== "remove") {
          setRestored(original); setInformationDirty(original.action === "request_information");
          setSelection({ action: original.action, informationOwner });
        }
      }
    } });
  const busy = apply.isPending || formBusy;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const actionGroups: [ActionName, boolean][][] = [
    [
      ["invite", issue.capabilities.invite],
      ["transfer", issue.capabilities.transfer],
      ["request_information", issue.capabilities.request_information],
      ["return_information", issue.capabilities.return_information],
      ["submit_acceptance", issue.capabilities.submit_acceptance],
      ["repair_information", state.primary === "repair_information" || state.secondary.includes("repair_information")],
      ["return_acceptance", issue.capabilities.return_acceptance === true],
      ["complete", issue.capabilities.complete && (state.canAccept || state.canSelfComplete)],
      ["leave", issue.capabilities.leave],
    ],
    [
      ["edit", issue.capabilities.edit],
      ["edit_source_structure", issue.capabilities.edit_source_structure && issue.source_structure !== undefined],
      ["change_iteration", issue.capabilities.edit_source_structure && issue.source_structure !== undefined],
      ["change_status", issue.capabilities.change_status],
      ["reopen", issue.capabilities.reopen],
    ],
    [["cancel", issue.capabilities.cancel]],
  ];
  const allowed = new Set([state.primary, ...state.secondary]);
  const availableGroups = actionGroups.map((group) => group
    .filter(([action, permitted]) => permitted === true && issue.write_context && allowed.has(action))
    .map(([action]) => action));
  const available = availableGroups.flat();
  const primary = state.primary !== "discuss" && state.primary !== null && available.includes(state.primary) ? state.primary : null;
  const deliveryLayout = renderLayout !== undefined && !embedded && state.stage === "pending_acceptance" && state.currentSubmission !== null;
  const deliveryPrimary = deliveryLayout && primary === "complete" && state.canAccept ? primary : null;
  const deliverySecondary = deliveryLayout ? available.filter(action => action === "return_acceptance" || action === "request_information") : [];
  const secondary = deliveryLayout ? [] : state.secondary.filter((action): action is SecondaryAction =>
    action !== "discuss" && action !== "remove" && action !== "cancel" && available.includes(action)).slice(0, 2);
  const inlineActions = new Set<ActionName | null>([primary, ...secondary, ...deliverySecondary]);
  const moreGroups = availableGroups.map((group) => group.filter((action) => !inlineActions.has(action))).filter((group) => group.length > 0);
  const formLocked = apply.isPending || drafts.actions.length > 0 || drafts.error;
  const locked = formLocked || formBusy || removalOpen;
  const isPrimaryStartWork = primary === "change_status" && ["backlog", "todo"].includes(issue.status_category) && !embedded && initialAction === undefined;
  const startOptions = useCollaborationStatusOptions(scope, issue.id, "change_status", isPrimaryStartWork && !locked);
  const inProgressStartOptions = startOptions.isSuccess && !startOptions.isFetching ? startOptions.data.options.filter((option) => option.category === "in_progress") : [];
  const quickStartTarget = inProgressStartOptions.length === 1 && startOptions.data ? { status: inProgressStartOptions[0]!.key, statusOptionsVersion: startOptions.data.status_options_version } : null;
  const startingWork = selected === "change_status" && state.primary === "change_status" && ["backlog", "todo"].includes(issue.status_category) && initialAction === undefined;
  const preparedSelection = useRef<CollaborationComment | null>(null);
  const resetApply = apply.reset;
  useEffect(() => {
    if (preparedSelection.current === resultFromComment) return;
    preparedSelection.current = resultFromComment ?? null;
    if (!resultFromComment || resultFromComment.issue_id !== issue.id || locked) return;
    const action = state.canSelfComplete ? "complete" : "submit_acceptance";
    if (available.includes(action)) {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      resetApply(); setRestored(null); setSelection({ action });
    }
  }, [resultFromComment, issue.id, locked, state.canSelfComplete, available, resetApply]);
  const preparedWorkSelection = useRef<string | null>(null);
  useEffect(() => {
    if (!resultFromWork) { preparedWorkSelection.current = null; return; }
    if (preparedWorkSelection.current === resultFromWork.transferId || locked) return;
    const action = state.canSelfComplete ? "complete" : "submit_acceptance";
    if (available.includes(action)) {
      preparedWorkSelection.current = resultFromWork.transferId;
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      resetApply(); setRestored(null); setSelection({ action });
    }
  }, [resultFromWork, locked, state.canSelfComplete, available, resetApply]);
  const actionLabel = (action: ActionName, isPrimary = false) => action === "complete" ? state.canAccept ? t(($) => $.delivery.accept) : t(($) => $.delivery.selfComplete)
    : action === "change_status" && isPrimary && ["backlog", "todo"].includes(issue.status_category) ? t(($) => $.delivery.start) : labels.action(action);
  function select(action: ActionName, button: HTMLElement | null) {
    trigger.current = button; discussionNavigation.current = null;
    if (reviewingDiscussion && selected === action) { setReviewingDiscussion(false); return; }
    setReviewingDiscussion(false);
    apply.reset(); setRestored(null); setInformationDirty(false); setConfirmDiscard(false); setSelection({ action, informationOwner }); }
  async function handlePrimaryClick(action: ActionName, button: HTMLElement | null) {
    if (action === "change_status" && isPrimaryStartWork && quickStartTarget && !locked) {
      if (submitting.current) return;
      submitting.current = true;
      trigger.current = button;
      discussionNavigation.current = null;
      setReviewingDiscussion(false);
      apply.reset();
      try {
        const draft = prepareCollaborationAction(scope, issue, crypto.randomUUID(), {
          action: "change_status",
          status: quickStartTarget.status,
          statusOptionsVersion: quickStartTarget.statusOptionsVersion,
        });
        const result = await apply.mutateAsync({ draft, recovery: false });
        if (successful.has(result.code) && (result.status === undefined || result.status < 400)) {
          toast.success(t(($) => $.delivery.started));
        }
      } catch { /* Saved intent remains recoverable via exteriorFeedback. */ }
      finally { submitting.current = false; }
      return;
    }
    select(action, button);
  }
  const formOpen = selected !== undefined && issue.write_context != null && (available.includes(selected) || selected === "repair_information" && restored?.action === selected) &&
    (selected !== "request_information" || selection?.informationOwner === informationOwner);
  // A private unsent request belongs to this exact viewer/issue and live access.
  // Hide it synchronously above, then forget it so restored access cannot revive it.
  useEffect(() => {
    if (selected === "request_information" && !formOpen) {
      setSelection(null); setRestored(null); setInformationDirty(false); setConfirmDiscard(false);
    }
  }, [selected, formOpen]);
  const requestDismiss = () => {
    if (busy || confirmDiscard || removalOpen) return;
    if (formOpen && selected === "request_information" && informationDirty && drafts.actions.length === 0) {
      dismissalTrigger.current = document.activeElement instanceof HTMLElement && (dialog.current ?? section.current)?.contains(document.activeElement) ? document.activeElement : null;
      setConfirmDiscard(true);
    } else dismiss();
  };
  useImperativeHandle(dismissRef, () => requestDismiss);
  const feedback = <>
    {drafts.error && <p role="alert" className="text-body">{t(($) => $.workflow.storageError)}</p>}
    {apply.isPending && <p role="status" className="text-body">{t(($) => $.workflow.pending)}</p>}
    {apply.error && <CollaborationQueryState error={apply.error} />}
    {apply.data && (apply.data.code === "stage_incomplete" || apply.data.code === "stage_policy_exit_required") ? <CollaborationStageRefusalNotice refusal={apply.data} /> : apply.data && <p role="status" className="text-body">{successful.has(apply.data.code) && (apply.data.status === undefined || apply.data.status < 400) ? t(($) => $.workflow.success) : t(($) => $.workflow.refused)}</p>}
    {apply.data && !successful.has(apply.data.code) && apply.data.code.startsWith("information_") && <p className="text-body text-muted-foreground">{labels.reason(apply.data.code)}</p>}
    {!apply.isPending && drafts.actions.length > 0 && <div className="space-y-3"><p role="status" className="text-body">{t(($) => $.workflow.unknown)}</p>{drafts.actions.map((draft, index) =>
      <Button ref={index === 0 ? attachRecoveryControl : undefined} key={draft.requestId} data-workflow-recovery type="button" variant="outline" disabled={apply.isPending} className="pointer-coarse:min-h-11" onClick={(event) => {
        if (!selection && !removalSelection) trigger.current = event.currentTarget;
        discussionNavigation.current = null;
        setReviewingDiscussion(false);
        apply.mutate({ draft, recovery: true });
      }}>{t(($) => $.workflow.recover)}</Button>)}</div>}
  </>;
  const form = formOpen ? <WorkflowForm key={`${selected}:${restored?.requestId ?? "new"}`} opening={selection} scope={scope} issue={issue} action={selected} restoredAction={restored?.action === selected ? restored : undefined} initialStatus={selected === "change_status" ? initialStatus : undefined} startWork={startingWork} resultFromComment={resultFromComment} resultFromWork={resultFromWork} onResultPrepared={onResultPrepared} locked={formLocked || removalOpen} busy={busy || removalOpen} modal={!embedded} constrained={!embedded || constrained} feedback={removalOpen || reviewingDiscussion ? null : feedback}
    discussion={discussion} onViewDiscussion={!embedded && discussion ? () => {
      if (busy) return;
      discussionNavigation.current = discussion.onView;
      setReviewingDiscussion(true);
    } : undefined}
    authorizationRequired={apply.data?.code === "delivery_completion_authorization_required"} onBusyChange={setFormBusy} onInput={() => setInformationDirty(true)} close={requestDismiss} submit={async (intent, baseline) => {
      if (submitting.current) return;
      submitting.current = true;
      try {
        const draft = prepareCollaborationAction(scope, baseline, intent.action === "complete" && intent.completion ? intent.completion.operation_id : crypto.randomUUID(), intent);
        await apply.mutateAsync({ draft, recovery: false });
      } catch { /* The original saved intent is the recovery boundary. */ }
      finally { submitting.current = false; }
    }} /> : null;
  const discardConfirmation = <AlertDialog open={formOpen && selected === "request_information" && confirmDiscard} onOpenChange={setConfirmDiscard}>
          <AlertDialogContent initialFocus={() => continueEditing.current}
            finalFocus={() => formOpen ? dismissalTrigger.current?.isConnected ? dismissalTrigger.current : (dialog.current ?? section.current)?.querySelector<HTMLElement>("[data-workflow-heading]") ?? false : false}>
            <AlertDialogTitle>{t(($) => $.information.discard.title)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.information.discard.description)}</AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel ref={continueEditing} className="min-h-11">{t(($) => $.information.discard.continue)}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" className="min-h-11" onClick={dismiss}>{t(($) => $.information.discard.confirm)}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>;
  const participants = <CollaborationParticipants key={informationOwner} scope={scope} issue={issue} embedded={embedded} locked={locked || (!embedded && formOpen)}
    onInvite={!embedded && available.includes("invite") ? opener => { if (!locked && !formOpen) select("invite", opener); } : undefined}
    onRemove={removalAllowed ? value => {
      if (locked || (!embedded && formOpen)) return;
      removalOpener.current = value.opener;
      apply.reset();
      setRemovalSelection({ ...value, owner: informationOwner, dispatched: false });
    } : undefined} />;
  function finalActionFocus(opener: HTMLElement | null) {
    if (!visible) return false;
    const root = actionRoot.current ?? section.current;
    if (opener?.isConnected && (!actionRoot.current || actionRoot.current.contains(opener)) && !opener.matches(':disabled, [aria-disabled="true"]') && !opener.closest("[hidden], [inert]")) return opener;
    return recoveryControl.current ?? root;
  }
  const removalConfirmation = <AlertDialog open={removalOpen} onOpenChange={(value) => { if (!value && !busy) setRemovalSelection(null); }}>
    {removalSelection && <AlertDialogContent showMaximizeButton={false} style={{ WebkitAppRegion: "no-drag" } as CSSProperties} initialFocus={() => removalCancel.current}
      finalFocus={() => !visible || !removalAllowed || removalSelection.owner !== informationOwner ? false :
        finalActionFocus(removalOpener.current)}
      className="[overflow-wrap:anywhere] motion-reduce:animate-none! motion-reduce:transition-none!">
      <AlertDialogTitle>{t(($) => $.participants.removeTitle, { name: removalSelection.name })}</AlertDialogTitle>
      <AlertDialogDescription>{t(($) => $.participants.effect)}{removalSelection.handler && <> {t(($) => $.participants.handlerEffect)}</>}</AlertDialogDescription>
      {feedback}
      <AlertDialogFooter>
        <AlertDialogCancel ref={removalCancel} disabled={busy} className="pointer-coarse:min-h-11">{t(($) => $.participants.cancel)}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" className="pointer-coarse:min-h-11" disabled={busy || formLocked || removalSelection.dispatched} onClick={() => {
          if (submitting.current || removalSelection.dispatched || formLocked) return;
          submitting.current = true;
          const draft = removalSelection.draft;
          setRemovalSelection({ ...removalSelection, dispatched: true });
          void apply.mutateAsync({ draft, recovery: false }).catch(() => { /* Keep the confirmation and original-key recovery. */ }).finally(() => { submitting.current = false; });
        }}>{t(($) => $.participants.confirm)}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>}
  </AlertDialog>;
  const exteriorFeedback = !removalOpen && (!formOpen || reviewingDiscussion) ? feedback : null;
  const moveMoreToHeader = deliveryLayout && renderHeader !== undefined;
  const moreMenu = moreGroups.length > 0 ? <DropdownMenu>
    <DropdownMenuTrigger ref={menuTrigger} disabled={locked} render={moveMoreToHeader
      ? <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground pointer-coarse:min-h-11" />
      : <Button variant="ghost" className="ms-auto pointer-coarse:min-h-11" />}>
      {t(($) => $.delivery.more)}<ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" finalFocus={() => selection ? false : menuTrigger.current}>
      {moreGroups.map((group, index) => <Fragment key={group[0]}>
        {index > 0 && <DropdownMenuSeparator />}
        {group.map((action) => <DropdownMenuItem key={action} disabled={locked} variant={action === "cancel" ? "destructive" : "default"} className="max-w-80 whitespace-normal pointer-coarse:min-h-11" onClick={() => select(action, menuTrigger.current)}>{actionLabel(action)}</DropdownMenuItem>)}
      </Fragment>)}
    </DropdownMenuContent>
  </DropdownMenu> : null;
  const headerActions = moveMoreToHeader ? moreMenu : null;
  const hasInlineToolbar = secondary.length > 0 || Boolean(toolbarAction) || (!moveMoreToHeader && moreMenu !== null);
  const hasWorkflowCard = Boolean(progress || information || personalWork) || !deliveryLayout || hasInlineToolbar;
  const closed = Boolean(progress) && (state.stage === "completed" || state.stage === "cancelled");
  const discuss = state.primary === "discuss" && onDiscuss && <Button className="pointer-coarse:min-h-11" onClick={onDiscuss}>
    <MessageSquare aria-hidden className="size-3.5" />{progress && !closed ? t(($) => $.progress.followUp) : t(($) => $.detail.comments)}
  </Button>;
  const workflow = <section ref={section} tabIndex={-1} aria-label={t(($) => $.workflow.title)} className={`${constrained ? "flex min-h-0 flex-1 flex-col gap-4" : "space-y-4"} rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring empty:hidden`}>
    {hasWorkflowCard && <div className="@container/workflow min-w-0 shrink-0 overflow-hidden rounded-xl border border-surface-border bg-card">
      {progress}
      {information?.({ disabled: locked, returnBlocked: state.informationReturnBlocked,
        requestInformation: available.includes("request_information") ? opener => { if (!locked) select("request_information", opener); } : undefined,
        returnInformation: available.includes("return_information") ? opener => { if (!locked) select("return_information", opener); } : undefined })}
      {!deliveryLayout && !closed && <div className={`flex flex-col items-start gap-3 p-4 @md/workflow:flex-row @md/workflow:items-center @md/workflow:justify-between ${progress ? "border-t border-surface-border bg-brand/5 @md/workflow:px-5" : ""}`}>
        <CollaborationNextStep issue={issue} viewerId={scope.userId} state={state} />
        {primary && <Button className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" disabled={locked} onClick={(event) => void handlePrimaryClick(primary, event.currentTarget)}>{actionLabel(primary, true)}</Button>}
        {discuss}
      </div>}
      {personalWork && <div className="space-y-3 border-t border-surface-border bg-muted/20 px-4 py-3 empty:hidden">{personalWork}</div>}
      {(hasInlineToolbar || (closed && discuss)) && <div className="flex min-w-0 flex-wrap items-center gap-1 border-t border-surface-border px-2 py-1.5">
        {closed && discuss}
        {secondary.map((action) => {
          const Icon = secondaryIcons[action];
          return <Button key={action} variant="ghost" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" disabled={locked} onClick={(event) => select(action, event.currentTarget)}>
            <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />{actionLabel(action)}
          </Button>;
        })}
        {secondary.length > 0 && toolbarAction && <span aria-hidden="true" className="mx-1 h-4 w-px bg-surface-border" />}
        {toolbarAction}
        {!moveMoreToHeader && moreMenu}
      </div>}
    </div>}
    {!deliveryLayout && discussion && <CollaborationDiscussionNotice summary={discussion} />}
    {!renderHeader && participants}
    {!deliveryLayout && exteriorFeedback}
    {embedded ? <>{form}{discardConfirmation}</> : <Dialog open={formOpen && !reviewingDiscussion} onOpenChangeComplete={(open) => {
      if (!open && discussionNavigation.current) {
        const navigate = discussionNavigation.current; discussionNavigation.current = null; navigate();
      }
    }} onOpenChange={(open) => { if (!open && !confirmDiscard) requestDismiss(); }}>
      <DialogContent ref={dialog} keepMounted={formOpen} hidden={reviewingDiscussion} inert={reviewingDiscussion} showCloseButton={!busy} closeLabel={t(($) => $.creation.close)}
        initialFocus={() => dialog.current?.querySelector<HTMLElement>("[data-workflow-heading]") ?? false}
        finalFocus={() => reviewingDiscussion ? false : finalActionFocus(trigger.current)}
        className={`flex max-h-[90dvh] flex-col overflow-hidden ${selected && statusOnlyActions.has(selected) ? "sm:max-w-md" : "sm:max-w-2xl"} pointer-coarse:[&_[data-slot=dialog-close]]:min-h-11 pointer-coarse:[&_[data-slot=dialog-close]]:min-w-11`}>
        {form}
        {discardConfirmation}
      </DialogContent>
    </Dialog>}
  </section>;
  const deliveryActions = deliveryLayout ? <>
    <div className="@container/delivery-actions min-w-0 space-y-4 rounded-b-xl border border-t-0 border-surface-border bg-brand/5 p-5">
      <div className="flex min-w-0 flex-col gap-4 @xl/delivery-actions:flex-row @xl/delivery-actions:items-center @xl/delivery-actions:justify-between">
        <CollaborationNextStep issue={issue} viewerId={scope.userId} state={state} />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {deliveryPrimary && <Button className="h-auto min-h-9 max-w-full whitespace-normal py-2 pointer-coarse:min-h-11" disabled={locked} onClick={event => select(deliveryPrimary, event.currentTarget)}>{actionLabel(deliveryPrimary, true)}</Button>}
          {deliverySecondary.map(action => <Button key={action} variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal py-2 pointer-coarse:min-h-11" disabled={locked} onClick={event => select(action, event.currentTarget)}>{actionLabel(action)}</Button>)}
          {state.primary === "discuss" && onDiscuss && <Button variant="outline" className="pointer-coarse:min-h-11" onClick={onDiscuss}>{t(($) => $.detail.comments)}</Button>}
        </div>
      </div>
      {exteriorFeedback}
    </div>
    {discussion && <div className="mt-4"><CollaborationDiscussionNotice summary={discussion} /></div>}
  </> : null;
  return renderLayout ? <div ref={actionRoot} tabIndex={-1} className="min-w-0 space-y-4 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">{renderHeader?.(participants, headerActions)}{renderLayout({ workflow, deliveryActions })}{removalConfirmation}</div> : <>{renderHeader?.(participants, headerActions)}{workflow}{removalConfirmation}</>;
}

function WorkflowForm({ scope, issue, action, opening, initialStatus, restoredAction, locked, busy, modal, constrained, feedback, onBusyChange, onInput, submit, close, startWork = false, resultFromComment, resultFromWork, onResultPrepared, discussion, onViewDiscussion, authorizationRequired }: {
  scope: CollaborationScope; issue: CollaborationIssue; action: ActionName; initialStatus?: string; restoredAction?: CollaborationAction; locked: boolean;
  opening: unknown; busy: boolean; modal: boolean; constrained: boolean; feedback: ReactNode; onBusyChange: (busy: boolean) => void; onInput: () => void;
  submit: (intent: CollaborationActionIntent, baseline: CollaborationIssue) => Promise<void>; close: () => void;
  startWork?: boolean; resultFromComment?: CollaborationComment | null; resultFromWork?: PersonalWorkResult | null; onResultPrepared?: () => void;
  discussion?: CollaborationDiscussionSummary; onViewDiscussion?: () => void; authorizationRequired: boolean;
}) {
  const { t } = useT("collaboration");
  const labels = useCollaborationLabels();
  const locale = useLocale();
  const client = useQueryClient();
  const fieldId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [opening]);
  // A recovered rejection retains the original observations. Accepting a new
  // baseline is a separate, explicit action and never submits automatically.
  const [baseline, setBaseline] = useState<CollaborationIssue>(() => restoredAction ? { ...issue,
    collaboration_revision: restoredAction.expectedCollaborationRevision, lifecycle_epoch: restoredAction.expectedLifecycleEpoch,
    write_context: { participant_epoch: restoredAction.expectedParticipantEpoch, account_epoch: restoredAction.expectedAccountEpoch },
    source_structure: issue.source_structure && restoredAction.action === "change_iteration" ? { ...issue.source_structure, issue_revision: restoredAction.expectedIssueRevision } : issue.source_structure,
  } : issue);
  const restoredEdit = restoredAction?.action === "edit" ? restoredAction : null;
  const restoredStructure = restoredAction?.action === "edit_source_structure" ? restoredAction : null;
  const restoredIteration = restoredAction?.action === "change_iteration" ? restoredAction : null;
  const restoredRepair = restoredAction?.action === "repair_information" ? restoredAction : null;
  const [submissionId, setSubmissionId] = useState(() => restoredAction?.action === "return_acceptance" ? restoredAction.submissionId
    : restoredAction?.action === "complete" ? restoredAction.submissionId ?? null : baseline.delivery?.current?.id ?? null);
  const [informationRequestId, setInformationRequestId] = useState(() => restoredAction?.action === "return_information" ? restoredAction.informationRequestId : baseline.current_information_request?.id ?? null);
  const [recipient, setRecipient] = useState<CollaborationRecipientAccount | null>(() => {
    if (restoredAction && "targetUserId" in restoredAction) return [baseline.handler, baseline.creator, baseline.delivery?.current?.author, baseline.current_information_request?.requester]
      .find((person) => person?.user_id.toLowerCase() === restoredAction.targetUserId.toLowerCase()) ?? (restoredAction.action === "repair_information"
        ? { user_id: restoredAction.targetUserId, name: restoredAction.targetUserId, avatar_url: "", external: null } : null);
    return action === "return_acceptance" ? baseline.delivery?.current?.author ?? null : null;
  });
  const recipientWasChosen = useRef(restoredAction !== undefined && "targetUserId" in restoredAction);
  const [note, setNote] = useState(restoredAction && "note" in restoredAction ? restoredAction.note ?? "" : "");
  const [status, setStatus] = useState(initialStatus ?? (restoredAction?.action === "complete" && !restoredAction.submissionId ? restoredAction.status : restoredAction && "expectedStatus" in restoredAction && ["request_information", "return_information", "repair_information"].includes(restoredAction.action) ? restoredAction.expectedStatus : ""));
  const [unblockCondition, setUnblockCondition] = useState(restoredAction?.action === "request_information" ? restoredAction.unblockCondition ?? "" : "");
  const [estimatedResolutionAt, setEstimatedResolutionAt] = useState(restoredAction?.action === "request_information" ? restoredAction.estimatedResolutionAt ?? "" : "");
  const [estimateIncomplete, setEstimateIncomplete] = useState(false);
  const [repairBasis, setRepairBasis] = useState<CollaborationInformationRepairBasis | null>(restoredRepair?.informationRepair.basis ?? null);
  const [repairContext, setRepairContext] = useState<CollaborationInformationRepairContext | null>(null);
  const [repairObservation, setRepairObservation] = useState<RepairObservation | null>(() => restoredRepair ? {
    context_version: restoredRepair.informationRepair.context_version, active_request_id: restoredRepair.informationRepair.active_request_id,
    status_options_version: restoredRepair.statusOptionsVersion,
  } : null);
  const result = useCollaborationDeliveryForm({ server: scope.server, userId: scope.userId,
    context: { kind: "issue", issueId: issue.id, sourceWorkspaceId: issue.source_workspace.id } }, "result");
  const [uploading, setUploading] = useState(false);
  const [authorizationBusy, setAuthorizationBusy] = useState(false);
  const [completion, setCompletion] = useState<CompletionAuthorizationSelection>({ active: false, binding: null });
  useEffect(() => { onBusyChange(uploading || authorizationBusy); }, [uploading, authorizationBusy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  const resultInput = useRef<HTMLTextAreaElement>(null);
  const [hasRestoredBasis] = useState(() => Boolean(result.form.basis));
  const [attemptedCompletion, setAttemptedCompletion] = useState(false);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [preparationBlocked, setPreparationBlocked] = useState(false);
  const [retirementFailed, setRetirementFailed] = useState(false);
  const preparedComment = useRef<CollaborationComment | null>(null);
  const baselineState = deriveCollaborationDetailState(baseline, scope.userId);
  const deciding = action === "return_acceptance" || action === "complete" && submissionId !== null;
  const submitted = [baseline.delivery?.current, baseline.delivery?.latest].find((value) => value?.id === submissionId) ?? null;
  const selfComplete = action === "complete" && submissionId === null && baselineState.canSelfComplete;
  const needsResult = action === "submit_acceptance" || selfComplete;
  const draftFiles = useQuery({ ...collaborationDraftAttachmentsOptions(client, scope, result.form), enabled: needsResult && result.form.selectedAttachmentIds.length > 0 });
  const references = useQuery({ ...collaborationAttachmentsOptions(client, scope, issue.id), enabled: needsResult && (referencesOpen || result.form.selectedAttachmentIds.length > 0) });
  const selectedFilesKnown = result.form.selectedAttachmentIds.every((id) => [...(draftFiles.data?.attachments ?? []), ...(references.data?.attachments ?? [])].some((file) => file.id === id));
  const resultLocked = locked || uploading || result.uploads.length > 0 || Boolean(result.error);
  useEffect(() => {
    if (preparedComment.current === resultFromComment) return;
    preparedComment.current = resultFromComment ?? null;
    if (!needsResult || !resultFromComment || resultFromComment.issue_id !== issue.id) return;
    setPreparationBlocked(resultLocked);
    if (!resultLocked) result.update({ content: resultFromComment.content, basis: "", sourceCommentId: resultFromComment.id, selectedAttachmentIds: resultFromComment.attachment_ids });
    onResultPrepared?.();
  }, [needsResult, resultFromComment, issue.id, resultLocked, result, onResultPrepared]);
  const [title, setTitle] = useState(restoredEdit?.title ?? issue.title);
  const [description, setDescription] = useState(restoredEdit?.description ?? issue.description);
  const [startDate, setStartDate] = useState((restoredEdit ? restoredEdit.startDate : issue.start_date) ?? "");
  const [dueDate, setDueDate] = useState((restoredEdit ? restoredEdit.dueDate : issue.due_date) ?? "");
  const [priority, setPriority] = useState(restoredEdit?.priority ?? issue.priority);
  const [labelIds, setLabelIds] = useState(restoredEdit?.labelIds ?? issue.labels?.map((label) => label.id));
  const [properties, setProperties] = useState<Record<string, IssuePropertyValue | null>>(restoredEdit?.properties ?? {});
  const [parentSearch, setParentSearch] = useState("");
  const [sourceSelection, setSourceSelection] = useState<CollaborationSourceSelection>(restoredStructure ? { projectId: restoredStructure.projectId, parentIssueId: restoredStructure.parentIssueId, stage: restoredStructure.stage }
    : { projectId: issue.source_structure?.project?.id ?? null, parentIssueId: issue.source_structure?.parent_issue?.id ?? null, stage: issue.source_structure?.stage ?? null });
  const [iterationId, setIterationId] = useState(restoredIteration ? restoredIteration.iterationId : issue.source_structure?.iteration?.id ?? null);
  const [iterationRevision, setIterationRevision] = useState(restoredIteration ? restoredIteration.expectedIterationRevision : issue.source_structure?.iteration?.revision);
  const [iterationReason, setIterationReason] = useState(restoredIteration?.iterationReason ?? "");
  const [allowCompleted, setAllowCompleted] = useState(restoredIteration?.allowCompleted ?? false);
  const needsSource = action === "edit_source_structure" || action === "change_iteration";
  const needsFields = needsSource || action === "edit" && baseline.labels !== undefined && baseline.properties !== undefined;
  const fields = useQuery({ ...collaborationFieldOptions(client, scope, issue, parentSearch), enabled: needsFields && issue.capabilities.edit === true, placeholderData: keepPreviousData });
  const sourceOptions = issue.capabilities.edit_source_structure === true ? fields.data?.source_options
    ?? (fields.error && !isCollaborationDenied(fields.error) ? client.getQueryData(collaborationFieldOptions(client, scope, issue).queryKey)?.source_options : undefined) : undefined;
  const propertyDefinitions = [...(fields.data?.properties ?? []), ...(baseline.property_definitions ?? []).filter((item) => !fields.data?.properties.some((option) => option.id === item.id)).map((item) => ({ ...item, archived: true }))];
  const propertyValues: Record<string, IssuePropertyValue> = { ...baseline.properties };
  for (const [id, value] of Object.entries(properties)) { if (value === null) delete propertyValues[id]; else propertyValues[id] = value; }
  const invalidProperties = Object.entries(properties).some(([id, value]) => value !== null && !fields.data?.properties.some((definition) => definition.id === id && collaborationPropertyValueMatchesDefinition(value, definition)));
  const invalidLabels = labelIds !== undefined && fields.data !== undefined && labelIds.some((id) => !fields.data!.labels.some((label) => label.id === id));
  const needsRecipient = action === "invite" || action === "transfer" || action === "request_information" || action === "return_acceptance" || action === "repair_information";
  const needsStatus = ["change_status", "complete", "cancel", "reopen", "request_information", "return_information", "repair_information", "submit_acceptance", "return_acceptance"].includes(action);
  const options = useCollaborationStatusOptions(scope, issue.id, (needsStatus ? action : "change_status") as CollaborationStatusAction, needsStatus);
  const repairOptions = options.data?.action === "repair_information" ? options.data : null;
  useEffect(() => {
    if (action !== "repair_information" || !repairOptions) return;
    const context = repairOptions.information_repair_context;
    if (repairObservation === null) {
      setRepairObservation({ context_version: context.context_version, active_request_id: context.active_request_id, status_options_version: repairOptions.status_options_version });
      setRepairContext(context);
    } else if (repairContext === null && context.context_version === repairObservation.context_version && context.active_request_id === repairObservation.active_request_id && repairOptions.status_options_version === repairObservation.status_options_version) {
      setRepairContext(context);
    }
  }, [action, repairOptions, repairObservation, repairContext]);
  const repairChanged = action === "repair_information" && repairObservation !== null && (
    issue.information_workflow?.context_version !== repairObservation.context_version || issue.information_workflow.active_request_id !== repairObservation.active_request_id ||
    repairOptions !== null && (repairOptions.status_options_version !== repairObservation.status_options_version ||
      repairOptions.information_repair_context.context_version !== repairObservation.context_version || repairOptions.information_repair_context.active_request_id !== repairObservation.active_request_id));
  const staleBaseline = repairChanged || baseline.collaboration_revision !== issue.collaboration_revision || baseline.lifecycle_epoch !== issue.lifecycle_epoch ||
    baseline.write_context?.participant_epoch !== issue.write_context?.participant_epoch || baseline.write_context?.account_epoch !== issue.write_context?.account_epoch ||
    needsSource && baseline.source_structure?.issue_revision !== issue.source_structure?.issue_revision ||
    action === "change_iteration" && sourceOptions?.iterations.some((item) => item.id === iterationId && item.revision !== iterationRevision) === true;
  const chosenStatus = action === "repair_information" ? status : status || (startWork ? options.data?.options.find((option) => option.category === "in_progress")?.key : options.data?.default_status) || "";
  const statusLabel = (key: string) => labels.status(key, options.data?.options.find((option) => option.key === key)?.name);
  const selectedStatus = options.data?.options.find((option) => option.key === chosenStatus);
  const unavailableStatus = Boolean(chosenStatus && options.data && !selectedStatus);
  const statusItems = (options.data?.options ?? []).map((option) => ({ value: option.key, label: labels.status(option.key, option.name) }));
  if (unavailableStatus) statusItems.unshift({ value: chosenStatus, label: t(($) => $.fields.unavailableSelection, { value: statusLabel(chosenStatus) }) });
  const useOnlyCompletionStatus = selfComplete && options.isSuccess && !options.isFetching && selectedStatus && statusItems.length === 1;
  const compactStatusForm = statusOnlyActions.has(action);
  const editReady = action !== "edit" || (title.trim() !== "" && ["none", "low", "medium", "high", "urgent"].includes(priority) && baseline.start_date !== undefined && baseline.due_date !== undefined && !invalidProperties && !invalidLabels);
  const sourceReady = !needsSource || sourceOptions !== undefined && !fields.error && !fields.isFetching && !fields.isPlaceholderData && (sourceSelection.stage === null || Number.isInteger(sourceSelection.stage) && sourceSelection.stage >= 1 && sourceSelection.stage <= 2147483647);
  // The answer goes to the open request the form observed, so show that one.
  const informationRequest = action === "return_information" && baseline.current_information_request?.id === informationRequestId ? baseline.current_information_request : null;
  const needsIterationReason = action === "change_iteration" && Boolean(baseline.source_structure?.iteration && baseline.source_structure.iteration.id !== iterationId);
  const needsCompletedConfirmation = baseline.status_category === "done" && iterationId !== null && iterationId !== baseline.source_structure?.iteration?.id;
  const iterationReady = action !== "change_iteration" || sourceOptions?.iterations_enabled === true && (!iterationId || iterationRevision !== undefined && sourceOptions.iterations.some((item) => item.id === iterationId)) && (!needsIterationReason || iterationReason.trim() !== "") && (!needsCompletedConfirmation || allowCompleted);
  const resultTooLong = needsResult && !collaborationCommentWithinByteLimit(result.form.content);
  const basisTooLong = needsResult && !collaborationCommentWithinByteLimit(result.form.basis ?? "");
  const reasonTooLong = action === "return_acceptance" && !collaborationCommentWithinByteLimit(note);
  const missingNote = selfComplete && !result.form.content.trim();
  const showMissingNote = attemptedCompletion && missingNote;
  const resultReady = !needsResult || !resultLocked && selectedFilesKnown && !resultTooLong && !basisTooLong &&
    (selfComplete || Boolean(result.form.content.trim() && result.form.basis?.trim()));
  const decisionReady = !deciding || submitted !== null && submissionId === issue.delivery?.current?.id && !staleBaseline &&
    (action === "return_acceptance" ? note.trim() !== "" && !reasonTooLong : baselineState.canAccept);
  const completionReady = action !== "complete" || (deciding ? baselineState.canAccept : baselineState.canSelfComplete);
  const informationReady = action !== "return_information" || informationRequest !== null && informationRequestId === issue.current_information_request?.id;
  const fullInformationFields = action === "request_information" && (baseline.information_workflow?.managed === true ||
    restoredAction?.action === "request_information" && (restoredAction.unblockCondition !== undefined || restoredAction.estimatedResolutionAt !== undefined));
  const simpleInformation = action === "request_information" && !fullInformationFields;
  const needsInformationMetadata = action === "request_information" && (fullInformationFields || estimatedResolutionAt !== "" || estimateIncomplete);
  const informationReasonRequired = action === "request_information" || action === "repair_information";
  const informationReasonInvalid = informationReasonRequired && note !== "" && !collaborationInformationTextValid(note);
  const metadataReady = action !== "request_information" || collaborationInformationTextValid(note) && (!needsInformationMetadata ||
    (!fullInformationFields || collaborationInformationTextValid(unblockCondition)) && !estimateIncomplete && CollaborationInformationEstimateSchema.safeParse(estimatedResolutionAt).success);
  const useDefaultInformationStatus = simpleInformation && restoredAction === undefined && options.isSuccess && !options.isFetching && !options.error &&
    chosenStatus === options.data.default_status && options.data.options.some((option) => option.key === options.data.default_status);
  const pendingRepair = repairContext?.pending_submission;
  const historicalRepair = repairContext?.historical_origin;
  const currentState = deriveCollaborationDetailState(issue, scope.userId);
  const repairBasisReady = repairBasis?.kind === "pending_submission" ? pendingRepair != null && repairBasis.submission_id === pendingRepair.submission_id && repairBasis.submission_event_id === pendingRepair.submission_event_id && recipient?.user_id.toLowerCase() === pendingRepair.creator_user_id
    : repairBasis?.kind === "historical_information" ? pendingRepair == null && historicalRepair != null && repairBasis.origin_request_id === historicalRepair.origin_request_id && repairBasis.origin_event_id === historicalRepair.origin_event_id && chosenStatus === historicalRepair.status
    : repairBasis?.kind === "human_selected" && repairContext?.human_selection_allowed === true && pendingRepair == null && options.data?.options.some((item) => item.key === chosenStatus && ["backlog", "todo", "in_progress"].includes(item.category)) === true;
  const repairReady = action !== "repair_information" || repairObservation !== null && repairContext !== null && repairOptions !== null && repairBasisReady && collaborationInformationTextValid(note) && !staleBaseline &&
    (currentState.primary === "repair_information" || currentState.secondary.includes("repair_information"));
  const needsAuthorization = completion.active || (selfComplete && authorizationRequired);
  const ready = !locked && (!needsRecipient || recipient !== null) && (!needsStatus || (options.isSuccess && !options.isFetching && options.data.options.some((item) => item.key === chosenStatus))) &&
    editReady && sourceReady && iterationReady && resultReady && decisionReady && completionReady && informationReady && metadataReady && repairReady && (!needsResult || !staleBaseline) && (action !== "complete" || !needsAuthorization || completion.binding !== null);
  const informationMissing = action === "request_information" ? [
    ...(!recipient ? [t(($) => $.workflow.recipient)] : []),
    ...(needsStatus && !options.data?.options.some((item) => item.key === chosenStatus) ? [t(($) => $.detail.status)] : []),
    ...(!collaborationInformationTextValid(note) ? [simpleInformation ? t(($) => $.information.metadata.requestNote) : t(($) => $.information.metadata.reason)] : []),
    ...(fullInformationFields && !collaborationInformationTextValid(unblockCondition) ? [t(($) => $.information.metadata.condition)] : []),
    ...(needsInformationMetadata && (estimateIncomplete || !CollaborationInformationEstimateSchema.safeParse(estimatedResolutionAt).success) ? [simpleInformation ? t(($) => $.information.metadata.replyTime) : t(($) => $.information.metadata.estimate)] : []),
  ] : [];
  const requiredMark = <span aria-hidden="true" className="ml-0.5 text-destructive">*</span>;
  const formLabel = action === "complete" ? deciding ? t(($) => $.delivery.accept) : t(($) => $.delivery.selfComplete)
    : startWork ? t(($) => $.delivery.start) : labels.action(action);
  const evidence = () => ({ deliveryDraftId: result.form.draftId, attachmentIds: [...result.form.selectedAttachmentIds],
    ...(draftFiles.data?.attachments.some((file) => file.delivered_at === null && result.form.selectedAttachmentIds.includes(file.id)) ? { draftId: result.form.draftId } : {}),
    ...(result.form.sourceCommentId ? { sourceCommentId: result.form.sourceCommentId } : {}) });
  function intent(): CollaborationActionIntent {
    switch (action) {
      case "invite": return { action, targetUserId: recipient!.user_id };
      case "transfer": return { action, targetUserId: recipient!.user_id, note };
      // Ordinary timed requests use the exact user-authored information request
      // as the condition; managed and restored metadata retain their own field.
      case "request_information": return { action, targetUserId: recipient!.user_id, note, expectedStatus: chosenStatus, statusOptionsVersion: options.data!.status_options_version,
        ...(needsInformationMetadata ? { unblockCondition: simpleInformation ? note : unblockCondition, estimatedResolutionAt } : {}) };
      case "repair_information": return { action, targetUserId: recipient!.user_id, note, expectedStatus: chosenStatus, statusOptionsVersion: repairObservation!.status_options_version,
        informationRepair: { context_version: repairObservation!.context_version, active_request_id: repairObservation!.active_request_id, basis: repairBasis! } };
      case "return_information": return { action, informationRequestId: informationRequestId!, note, expectedStatus: chosenStatus, statusOptionsVersion: options.data!.status_options_version };
      case "submit_acceptance": return { action, note: result.form.content, basis: result.form.basis ?? "", ...evidence(), expectedStatus: chosenStatus, statusOptionsVersion: options.data!.status_options_version };
      case "return_acceptance": return { action, submissionId: submissionId!, targetUserId: recipient!.user_id, note, expectedStatus: chosenStatus, statusOptionsVersion: options.data!.status_options_version };
      case "complete": return deciding ? { action, submissionId: submissionId!, note, status: chosenStatus, statusOptionsVersion: options.data!.status_options_version, ...(completion.binding ? { completion: completion.binding } : {}) }
        : { action, note: result.form.content, ...(result.form.basis?.trim() ? { basis: result.form.basis } : {}), ...evidence(), status: chosenStatus, statusOptionsVersion: options.data!.status_options_version, ...(completion.binding ? { completion: completion.binding } : {}) };
      case "change_status": case "cancel": case "reopen": return { action, status: chosenStatus, statusOptionsVersion: options.data!.status_options_version };
      case "leave": return { action };
      case "edit": return { action, title, description, startDate: startDate || null, dueDate: dueDate || null, priority: priority as "none" | "low" | "medium" | "high" | "urgent", ...(fields.data && labelIds ? { labelIds, properties } : {}) };
      case "edit_source_structure": return { action, ...sourceSelection };
      case "change_iteration": return { action, iterationId, expectedIssueRevision: baseline.source_structure!.issue_revision, ...(iterationId ? { expectedIterationRevision: iterationRevision } : {}), iterationReason, ...(needsCompletedConfirmation ? { allowCompleted } : {}) };
      default: throw new Error("Unsupported collaboration action");
    }
  }
  const resultField = needsResult && <div className="space-y-2"><label htmlFor={`${fieldId}-result`} className="text-body">{selfComplete ? t(($) => $.delivery.completionNote) : t(($) => $.delivery.result)}</label>{requiredMark}
    <Textarea ref={resultInput} id={`${fieldId}-result`} value={result.form.content} required disabled={resultLocked} aria-invalid={showMissingNote || resultTooLong || undefined}
      aria-describedby={[!selfComplete && `${fieldId}-result-hint`, showMissingNote && `${fieldId}-result-required`, resultTooLong && `${fieldId}-result-limit`].filter(Boolean).join(" ") || undefined}
      onChange={(event) => result.update({ content: event.target.value })} className="min-h-60 group-data-[maximized=true]/popup:min-h-[45dvh]" />
    {showMissingNote && <p id={`${fieldId}-result-required`} role="alert" className="text-caption text-destructive">{t(($) => $.delivery.enterCompletionNote)}</p>}
    {resultTooLong && <p id={`${fieldId}-result-limit`} role="alert" className="text-caption text-destructive">{selfComplete ? t(($) => $.delivery.noteTooLong) : t(($) => $.delivery.tooLong)}</p>}
  </div>;
  const sharedFiles = needsResult && <details className="min-w-0 space-y-3"
    open={selfComplete && references.data?.attachments.some((file) => result.form.selectedAttachmentIds.includes(file.id)) || undefined}
    onToggle={(event) => setReferencesOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer py-2 text-body font-medium pointer-coarse:min-h-11">{t(($) => $.delivery.reuseFiles)}</summary>
    {references.isPending && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.attachments.loading)}</p>}
    {references.error && <CollaborationQueryState error={references.error} retry={() => void references.refetch()} />}
    <ResultReferenceFiles files={references.data?.attachments ?? []} selected={result.form.selectedAttachmentIds} disabled={resultLocked}
      onChange={(selectedAttachmentIds) => result.update({ selectedAttachmentIds })} />
  </details>;
  return <form aria-label={formLabel} noValidate={selfComplete} onInputCapture={action === "request_information" ? (event) => { if (event.currentTarget.contains(event.target as Node)) onInput(); } : undefined} onChangeCapture={action === "request_information" ? (event) => { if (event.currentTarget.contains(event.target as Node)) onInput(); } : undefined} onSubmit={(event) => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    if (!ready) return;
    if (missingNote) {
      setAttemptedCompletion(true);
      resultInput.current?.focus();
      return;
    }
    if (needsResult) {
      try { retireAppliedPersonalWorkTransfers(scope, result.form.personalWorkTransferIds ?? []); setRetirementFailed(false); }
      catch { setRetirementFailed(true); return; }
    }
    void submit(intent(), baseline);
  }} className={`min-w-0 ${constrained ? "flex min-h-0 flex-1 flex-col gap-4" : "space-y-4"}`}>
    <div className="shrink-0 space-y-2">
    {modal ? <>
      <DialogTitle ref={heading} tabIndex={-1} data-workflow-heading className="pr-24 outline-none focus-visible:ring-2 focus-visible:ring-ring">{formLabel}</DialogTitle>
      <DialogDescription className="[overflow-wrap:anywhere]">{issue.title}</DialogDescription>
    </> : <h3 ref={heading} tabIndex={-1} data-workflow-heading className="rounded-sm text-body font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">{formLabel}</h3>}
    </div>
    <div className={`min-w-0 space-y-4 ${constrained ? "-m-1 min-h-0 flex-1 overflow-y-auto overscroll-contain p-1" : ""}`}>
    {action === "submit_acceptance" && <p className="text-body text-muted-foreground">{t(($) => $.workflow.submitPurpose, { name: issue.creator.name })}</p>}
    {action === "return_acceptance" && <p className="text-body text-muted-foreground">{t(($) => $.workflow.returnPurpose)}</p>}
    {action === "request_information" && <p className="text-body text-muted-foreground">{t(($) => $.workflow.informationPurpose)}</p>}
    {informationRequest && <p className="text-body text-muted-foreground">{t(($) => $.workflow.returnInformationPurpose, { name: informationRequest.requester.name })}</p>}
    {deciding && discussion && onViewDiscussion && <CollaborationDiscussionNotice summary={discussion} onView={onViewDiscussion} disabled={busy} />}
    {feedback}
    <fieldset disabled={locked} className="min-w-0 space-y-4">
      {deciding && (submitted ? <CollaborationSubmissionRecord scope={scope} issueId={issue.id} submission={submitted} /> : <p className="text-body text-muted-foreground">{t(($) => $.delivery.unavailable)}</p>)}
      {informationRequest && <div id={`${fieldId}-request`} className="min-w-0 space-y-2 rounded-md bg-muted/30 p-3 [overflow-wrap:anywhere]">
        <p className="text-caption text-muted-foreground">{t(($) => $.workflow.requestedBy, { name: informationRequest.requester.name })}</p>
        {informationRequest.note.trim() ? <RichContent resourcePolicy="restricted" content={informationRequest.note} /> : <p className="text-body text-muted-foreground">{t(($) => $.workflow.requestNoNote)}</p>}
        <CollaborationInformationBlock block={informationRequest.block} />
        {informationRequest.return_status_fallback === true && informationRequest.return_status && <p className="text-caption text-muted-foreground">{t(($) => $.workflow.returnStatusFallback,
          { status: statusLabel(informationRequest.return_status) })}</p>}
      </div>}
      {action === "transfer" && <CollaborationHandoffPreview scope={scope} issue={issue} />}
      {needsRecipient && <div className="space-y-2"><label className="text-body">{t(($) => $.workflow.recipient)}</label>{requiredMark}
        <CollaborationAccountPicker scope={scope} context={{ kind: "issue", issueId: issue.id }} selected={recipient} label={t(($) => $.workflow.recipient)} disabled={locked}
          onSelect={(person) => { if (action === "request_information") onInput(); recipientWasChosen.current = true; setRecipient(person); }} />
        {recipient && <p role="status" className="text-body [overflow-wrap:anywhere]">{action === "request_information" ? t(($) => $.workflow.informationRecipient, { name: recipient.name }) : t(($) => $.workflow.confirmRecipient, { name: recipient.name })}</p>}
      </div>}
      {action === "repair_information" && <>
        <InformationRepairBasisFields context={repairContext ?? undefined} selected={repairBasis} onSelect={setRepairBasis} />
        {repairContext === null && repairBasis && repairObservation && <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
          <p className="text-body text-muted-foreground">{t(($) => $.information.repair.retainedBasis)}</p>
          <dl className="space-y-3 text-body [&_dt]:mb-1 [&_dt]:text-caption [&_dt]:text-muted-foreground">
            <div><dt>{t(($) => $.information.repair.basis)}</dt><dd>{repairBasis.kind === "human_selected" ? t(($) => $.information.repair.humanBasis)
              : repairBasis.kind === "historical_information" ? t(($) => $.information.repair.historicalBasis, { status: labels.status(chosenStatus) }) : t(($) => $.information.repair.pendingBasis)}</dd></div>
            <div><dt>{t(($) => $.information.repair.capturedContext)}</dt><dd className="select-text">{repairObservation.context_version}</dd></div>
            <div><dt>{t(($) => $.information.history.priorRequest)}</dt><dd className="select-text">{repairObservation.active_request_id ?? t(($) => $.information.repair.noActiveRequest)}</dd></div>
            {repairBasis.kind !== "human_selected" && <>
              <div><dt>{repairBasis.kind === "historical_information" ? t(($) => $.information.history.basisRequest) : t(($) => $.information.history.basisSubmission)}</dt><dd className="select-text">{repairBasis.kind === "historical_information" ? repairBasis.origin_request_id : repairBasis.submission_id}</dd></div>
              <div><dt>{t(($) => $.information.history.basisEvent)}</dt><dd className="select-text">{repairBasis.kind === "historical_information" ? repairBasis.origin_event_id : repairBasis.submission_event_id}</dd></div>
            </>}
          </dl>
        </div>}
        {pendingRepair && <div className="space-y-2"><p className="text-caption text-muted-foreground">{t(($) => $.information.repair.creatorRequired)}</p>
          <Button type="button" variant="outline" className="pointer-coarse:min-h-11" onClick={() => {
            recipientWasChosen.current = true; setRecipient(issue.creator.user_id === pendingRepair.creator_user_id ? issue.creator
              : { user_id: pendingRepair.creator_user_id, name: pendingRepair.creator_user_id, avatar_url: "", external: null });
          }}>{t(($) => $.information.repair.useCreator)}</Button></div>}
        {!pendingRepair && <Button type="button" variant="outline" className="pointer-coarse:min-h-11" onClick={() => {
          recipientWasChosen.current = true; setRecipient([issue.handler, issue.creator].find((person) => person.user_id.toLowerCase() === scope.userId.toLowerCase())
            ?? { user_id: scope.userId, name: t(($) => $.creation.self), avatar_url: "", external: null });
        }}>{t(($) => $.information.repair.useSelf)}</Button>}
      </>}
      {selfComplete && resultField}
      {useDefaultInformationStatus && <p className="text-caption text-muted-foreground">{t(($) => $.workflow.statusAfter)}: {statusLabel(chosenStatus)}</p>}
      {needsStatus && !useDefaultInformationStatus && !useOnlyCompletionStatus && <div className="space-y-2"><label htmlFor={`${fieldId}-status`} className="text-body font-medium">{["submit_acceptance", "return_acceptance", "request_information", "return_information", "complete"].includes(action) ? t(($) => $.workflow.statusAfter) : t(($) => $.detail.status)}</label>
        <Select items={statusItems} value={chosenStatus || null} onValueChange={(value) => { if (value !== null) setStatus(value); }} disabled={locked || options.isFetching || !options.data?.options.length}>
          <SelectTrigger id={`${fieldId}-status`} className="min-h-11 w-full min-w-0 gap-2 px-3 whitespace-normal data-[size=default]:h-auto" aria-invalid={unavailableStatus || undefined}>
            <SelectValue className="min-w-0 gap-2" placeholder={action === "repair_information" ? t(($) => $.information.repair.chooseStatus) : t(($) => $.detail.status)}>
              {chosenStatus ? <><span aria-hidden="true"><StatusIcon status={chosenStatus} category={selectedStatus?.category} /></span><span className="min-w-0 [overflow-wrap:anywhere]">{unavailableStatus ? t(($) => $.fields.unavailableSelection, { value: statusLabel(chosenStatus) }) : statusLabel(chosenStatus)}</span></> : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start" alignItemWithTrigger={false}>
            {statusItems.map((item) => <SelectItem key={item.value} value={item.value} disabled={unavailableStatus && item.value === chosenStatus} className="min-h-9 py-2 pr-9 pl-3 pointer-coarse:min-h-11 [&>span]:min-w-0 [&>span]:shrink [&>span]:whitespace-normal">
              <span aria-hidden="true"><StatusIcon status={item.value} category={options.data?.options.find((option) => option.key === item.value)?.category} /></span><span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
            </SelectItem>)}
          </SelectContent>
        </Select>
        {options.isFetching ? <p role="status" className="text-body text-muted-foreground">{t(($) => $.page.loading)}</p>
          : options.error && <CollaborationQueryState error={options.error} retry={() => void options.refetch()} />}
      </div>}
      {["transfer", "request_information", "return_information", "repair_information", "return_acceptance"].includes(action) && <div className="space-y-2"><label htmlFor={`${fieldId}-note`} className="text-body">{action === "return_acceptance" ? t(($) => $.delivery.revisionReason) : action === "repair_information" ? t(($) => $.information.repair.reason) : simpleInformation ? t(($) => $.information.metadata.requestNote) : informationReasonRequired ? t(($) => $.information.metadata.reason) : t(($) => $.workflow.note)}</label>{(action === "return_acceptance" || informationReasonRequired) && requiredMark}
        <Textarea id={`${fieldId}-note`} required={action === "return_acceptance" || informationReasonRequired} aria-invalid={reasonTooLong || informationReasonInvalid || undefined}
          aria-describedby={[simpleInformation ? `${fieldId}-information-note-hint` : "", informationRequest ? `${fieldId}-request` : "", reasonTooLong ? `${fieldId}-note-limit` : "", informationReasonInvalid ? `${fieldId}-note-invalid` : ""].filter(Boolean).join(" ") || undefined} value={note} onChange={(event) => setNote(event.target.value)} className="min-h-60 group-data-[maximized=true]/popup:min-h-[45dvh]" />
        {simpleInformation && <p id={`${fieldId}-information-note-hint`} className="text-caption text-muted-foreground">{t(($) => $.information.metadata.requestNoteHint)}</p>}
        {reasonTooLong && <p id={`${fieldId}-note-limit`} role="alert" className="text-caption text-destructive">{t(($) => $.memory.tooLong, { max: 65_536 })}</p>}
        {informationReasonInvalid && <p id={`${fieldId}-note-invalid`} role="alert" className="text-caption text-destructive">{t(($) => $.information.metadata.invalidText)}</p>}
      </div>}
      {action === "request_information" && <CollaborationInformationFields condition={unblockCondition} estimate={estimatedResolutionAt} required={fullInformationFields} replyTimeOnly={simpleInformation} onCondition={setUnblockCondition} onEstimate={setEstimatedResolutionAt} onIncomplete={setEstimateIncomplete} />}
      {needsResult && <>
        <HandoffResultPicker scope={scope} issue={issue} form={result.form} disabled={resultLocked} />
        {retirementFailed && <p role="alert">{t(($) => $.personalWork.storageError)}</p>}
        {resultFromWork && resultFromWork.scope.issueId === issue.id && <PersonalWorkResultMerge proposal={resultFromWork} form={result.form} locked={resultLocked} done={() => onResultPrepared?.()} />}
        {!selfComplete && <p id={`${fieldId}-result-hint`} className="text-caption text-muted-foreground">{t(($) => $.delivery.hint)}</p>}
        {!selfComplete && resultField}
        {(!selfComplete || hasRestoredBasis || result.form.basis) && <div className="space-y-2"><label htmlFor={`${fieldId}-basis`} className="text-body">{t(($) => $.delivery.basis)}</label>{!selfComplete && requiredMark}
          <Textarea id={`${fieldId}-basis`} value={result.form.basis ?? ""} required={!selfComplete} disabled={resultLocked} aria-invalid={basisTooLong || undefined} aria-describedby={basisTooLong ? `${fieldId}-basis-limit` : undefined}
            onChange={(event) => result.update({ basis: event.target.value })} className="min-h-40 group-data-[maximized=true]/popup:min-h-60" />
          {basisTooLong && <p id={`${fieldId}-basis-limit`} role="alert" className="text-caption text-destructive">{t(($) => $.delivery.tooLong)}</p>}
        </div>}
        {preparationBlocked && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.delivery.preparationBlocked)}</p>}
        <CollaborationAttachmentPicker scope={scope} form={result.form} update={result.update} uploads={result.uploads} onBusyChange={setUploading}
          disabled={locked || Boolean(result.error)} triggerLabel={selfComplete ? t(($) => $.delivery.uploadFromComputer) : undefined}
          renderComposer={selfComplete ? ({ trigger, details, hasActivity }) => <details className="min-w-0 space-y-2" open={hasActivity || undefined}>
            <summary className="cursor-pointer py-2 text-body pointer-coarse:min-h-11">{t(($) => $.delivery.optionalAttachments)}</summary>
            {trigger}{details}{sharedFiles}
          </details> : undefined} />
        {!selfComplete && sharedFiles}
        {!selectedFilesKnown && <div className="space-y-2"><p role="status" className="text-caption text-muted-foreground">{t(($) => $.delivery.filesUnavailable)}</p>
          <Button type="button" variant="outline" disabled={resultLocked} className="pointer-coarse:min-h-11" onClick={() => result.update({ selectedAttachmentIds: [] })}>{t(($) => $.delivery.clearFiles)}</Button></div>}
        {draftFiles.error && <CollaborationQueryState error={draftFiles.error} retry={() => void draftFiles.refetch()} />}
        {Boolean(result.error) && <p role="alert" className="text-body">{t(($) => $.workflow.storageError)}</p>}
      </>}
      {action === "edit" && <>
        <div className="space-y-2"><label htmlFor={`${fieldId}-title`} className="text-body">{t(($) => $.workflow.titleLabel)}</label>{requiredMark}<Input id={`${fieldId}-title`} required value={title} aria-invalid={!title.trim() || undefined} onChange={(event) => setTitle(event.target.value)} className="pointer-coarse:min-h-11" /></div>
        <div className="space-y-2"><label htmlFor={`${fieldId}-body`} className="text-body">{t(($) => $.workflow.descriptionLabel)}</label><Textarea id={`${fieldId}-body`} value={description} onChange={(event) => setDescription(event.target.value)} className="min-h-60 group-data-[maximized=true]/popup:min-h-[45dvh]" /></div>
        <div className="flex flex-wrap gap-4"><div className="space-y-2"><label htmlFor={`${fieldId}-start`} className="text-body">{t(($) => $.workflow.startDate)}</label><Input type="date" id={`${fieldId}-start`} value={startDate} onChange={(event) => setStartDate(event.target.value)} className="pointer-coarse:min-h-11" /></div><div className="space-y-2"><label htmlFor={`${fieldId}-due`} className="text-body">{t(($) => $.workflow.dueDate)}</label><Input type="date" id={`${fieldId}-due`} value={dueDate} onChange={(event) => setDueDate(event.target.value)} className="pointer-coarse:min-h-11" /></div></div>
        <div className="space-y-2"><label htmlFor={`${fieldId}-priority`} className="text-body">{t(($) => $.workflow.priority)}</label><select id={`${fieldId}-priority`} value={priority} onChange={(event) => setPriority(event.target.value)} className="block min-h-11 max-w-full rounded-md border border-input bg-background px-3 text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {(["none", "low", "medium", "high", "urgent"] as const).map((value) => <option key={value} value={value}>{t(($) => $.priorities[value])}</option>)}
        </select></div>
        {fields.data && labelIds !== undefined && <>
          <CollaborationLabelInput labels={fields.data.labels} selectedIds={labelIds} onChange={setLabelIds} disabled={locked} />
          <CollaborationPropertyInputs scope={scope} issueId={issue.id} sourceId={issue.source_workspace.id} definitions={propertyDefinitions} values={propertyValues} disabled={locked}
            onChange={(id, value) => setProperties((current) => ({ ...current, [id]: value ?? null }))} />
        </>}
        {(invalidProperties || invalidLabels) && <p role="alert" className="text-body">{t(($) => $.fields.invalidSelection)}</p>}
      </>}
      {action === "edit_source_structure" && sourceOptions && <CollaborationSourceInputs options={sourceOptions} current={baseline.source_structure} value={sourceSelection} onChange={setSourceSelection} parentSearch={parentSearch} onParentSearch={setParentSearch}
        parentsPending={fields.isFetching || fields.isPlaceholderData} parentsError={fields.error} onRetryParents={() => void fields.refetch()} disabled={locked} />}
      {action === "change_iteration" && sourceOptions && <>
        <CollaborationIterationInput options={sourceOptions} selectedId={iterationId} current={baseline.source_structure?.iteration} disabled={locked || fields.isFetching} statusCategory={baseline.status_category}
          onChange={(id) => { setIterationId(id); setIterationRevision(sourceOptions.iterations.find((item) => item.id === id)?.revision); setAllowCompleted(false); }} />
        <div className="space-y-2"><label htmlFor={`${fieldId}-iteration-reason`} className="text-body">{t(($) => $.fields.iterationReason)}</label>{needsIterationReason && requiredMark}
          <Textarea id={`${fieldId}-iteration-reason`} required={needsIterationReason} aria-required={needsIterationReason || undefined} aria-describedby={needsIterationReason && !iterationReason.trim() ? `${fieldId}-iteration-reason-hint` : undefined} maxLength={2000} value={iterationReason} onChange={(event) => setIterationReason(event.target.value)} />
          {needsIterationReason && !iterationReason.trim() && <p id={`${fieldId}-iteration-reason-hint`} className="text-caption text-muted-foreground">{t(($) => $.fields.iterationReasonRequired)}</p>}
        </div>
        {needsCompletedConfirmation && <label htmlFor={`${fieldId}-allow-completed`} className="flex min-h-11 items-center gap-2 text-body"><Checkbox id={`${fieldId}-allow-completed`} aria-required="true" checked={allowCompleted} onCheckedChange={(checked) => setAllowCompleted(checked === true)} /><span>{t(($) => $.fields.allowCompleted)}{requiredMark}</span></label>}
      </>}
      {needsFields && fields.error && <CollaborationQueryState error={fields.error} retry={() => void fields.refetch()} />}
      {needsSource && !fields.isPending && !fields.error && !sourceOptions && <p role="status">{t(($) => $.fields.optionsUnavailable)}</p>}
    </fieldset>
    {action === "complete" && <CollaborationCompletionAuthorization scope={{ ...deliveryCompletionScope(scope.userId, issue.source_workspace.id, issue.id), adminOrganizationId: null }}
      sourceChildren={issue.ordinary_children?.items} targetStatus={chosenStatus} collapsible hideUntilRequired={selfComplete} required={authorizationRequired} disabled={locked || staleBaseline || missingNote || !resultReady || !decisionReady} onChange={setCompletion} onBusyChange={setAuthorizationBusy}
      makeTarget={(revision) => { try { const value = intent(); return value.action === "complete" ? collaborationCompletionTarget(baseline, value, revision) : null; } catch { return null; } }} />}
    {staleBaseline && <div className="space-y-2"><p role="status" className="text-body">{t(($) => $.fields.changed)}</p>
      <Button type="button" variant="outline" disabled={locked} className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" onClick={() => {
        setBaseline(issue); setSubmissionId(issue.delivery?.current?.id ?? null); setInformationRequestId(issue.current_information_request?.id ?? null);
        if (action === "repair_information" && repairOptions) {
          const context = repairOptions.information_repair_context;
          setRepairContext(context); setRepairObservation({ context_version: context.context_version, active_request_id: context.active_request_id, status_options_version: repairOptions.status_options_version });
        }
        if (action === "return_acceptance" && !recipientWasChosen.current) setRecipient(issue.delivery?.current?.author ?? null);
        if (iterationId) setIterationRevision(sourceOptions?.iterations.find((item) => item.id === iterationId)?.revision);
      }}>{t(($) => $.fields.useCurrentVersion)}</Button></div>}
    {informationMissing.length > 0 && <p id={`${fieldId}-information-missing`} role="status" className="text-caption text-muted-foreground">{t(($) => $.information.metadata.completeFields, { fields: new Intl.ListFormat(locale).format(informationMissing) })}</p>}
    </div>
    <div className={`flex shrink-0 flex-wrap gap-2 ${constrained ? "border-t border-border pt-4" : ""} ${compactStatusForm ? "justify-end pt-2" : ""}`}>
      {compactStatusForm && <Button disabled={busy} type="button" variant="ghost" onClick={close} className="min-h-9 pointer-coarse:min-h-11">{t(($) => $.workflow.dismiss)}</Button>}
      <Button disabled={!ready} type="submit" aria-describedby={informationMissing.length > 0 ? `${fieldId}-information-missing` : undefined} className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11">{selfComplete ? t(($) => $.delivery.completeTask) : action === "request_information" ? t(($) => $.workflow.sendInformationRequest) : action === "return_information" ? t(($) => $.workflow.submitInformation) : needsResult || deciding || startWork ? formLabel : t(($) => $.workflow.confirm)}</Button>
      {!compactStatusForm && <Button disabled={busy} type="button" variant="ghost" onClick={close} className="pointer-coarse:min-h-11">{t(($) => $.workflow.dismiss)}</Button>}
    </div>
  </form>;
}

function ResultReferenceFiles({ files, selected, disabled, onChange }: { files: CollaborationAttachment[]; selected: string[]; disabled: boolean; onChange: (ids: string[]) => void }) {
  return <div className="min-w-0 space-y-2">{files.map((file) => <label key={file.id} className="flex min-h-11 min-w-0 items-start gap-3 py-1 text-body [overflow-wrap:anywhere]">
    <Checkbox disabled={disabled || !selected.includes(file.id) && selected.length >= 32} checked={selected.includes(file.id)} onCheckedChange={(checked) => onChange(checked === true ? [...new Set([...selected, file.id])] : selected.filter((id) => id !== file.id))} />{file.name}
  </label>)}</div>;
}
