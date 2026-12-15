import { PersonalWorkIssueLayout } from "./personal-work-issue";
import { personalWorkDraftRevision, subscribePersonalWorkDrafts, readPersonalWorkTransfers } from "@multica/core/collaboration";
import type { PersonalWorkResult } from "./personal-work-merge";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useInfiniteQuery, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { collaborationCommentsOptions, collaborationCommentOptions, parseCollaborationCommentChangeDraft, parseCollaborationDiscussionDraft, useCollaborationPendingDrafts, collaborationIssueAccessDenied, deriveCollaborationCommentThreads, deriveCollaborationDetailState, isCollaborationDenied, useCollaborationIssue, type CollaborationComment, type CollaborationScope } from "@multica/core/collaboration";
import { accountPath, type AccountDestination } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { copyText } from "@multica/ui/lib/clipboard";
import { Link2 } from "lucide-react";
import { toast } from "sonner";
import { RichContent } from "../rich-content";
import { CollaborationDescriptionSelectionSource } from "../selection-actions";
import { StatusIcon } from "../issues/components/status-icon";
import { useT } from "../i18n";
import { useCollaborationLabels } from "./labels";
import { CollaborationQueryState } from "./query-state";
import { CollaborationDetailSkeleton } from "./workbench-skeleton";
import { PageLoading } from "../common/page-loading";
import { CollaborationWorkflow } from "./workflow";
import { CollaborationCommentComposer } from "./comment-composer";
import { CollaborationCommentList } from "./comment-list";
import { recoverFocus } from "./focus";
import { CollaborationIssueReactions } from "./discussion-actions";
import { CollaborationDetailAuxiliary, type CollaborationDetailAuxiliaryHandle } from "./detail-auxiliary";
import { CollaborationDeliveryPanel } from "./delivery-panel";
import { CollaborationProgress } from "./progress";
import { CollaborationInformationDiscussion } from "./information-discussion";
import { useRestoredScrollRef } from "../platform";
import { useScrollRestorationAdapter } from "../platform/scroll-restoration";
import { useNavigation } from "../navigation";

export function CollaborationDetail({ scope, destination, returnRestorationKey }: {
  scope: CollaborationScope; destination: AccountDestination;
  /** Notifications only: undefined opens normally, null waits for the target, a key restores its memento. */
  returnRestorationKey?: string | null;
}) {
  const { t } = useT("collaboration");
  const { t: tIssues } = useT("issues");
  const navigation = useNavigation();
  // Scope resumes and Back/Forward restore position instead of replaying anchors.
  const restoringPosition = navigation.isScopeResume || navigation.isHistoryTraversal;
  const labels = useCollaborationLabels();
  const client = useQueryClient();
  const issueId = destination.issueId!;
  const identity = JSON.stringify([scope.server, scope.apiScope, scope.userId, issueId]);
  const discussionIntent = `${identity}:${navigation.navigationKey ?? 0}`;
  const [discussionFilter, setDiscussionFilter] = useState<{ intent: string; value: string; pendingId?: string }>({ intent: discussionIntent, value: "all" });
  const visibleDiscussion = discussionFilter.intent === discussionIntent ? discussionFilter.value : "all";
  const query = useCollaborationIssue(scope, issueId);
  const comments = useInfiniteQuery({ ...collaborationCommentsOptions(client, scope, issueId), enabled: query.data?.capabilities.read === true });
  const linkedComment = useQuery({ ...collaborationCommentOptions(client, scope, issueId, destination.commentId ?? ""),
    enabled: query.data?.capabilities.read === true && destination.commentId !== null && !comments.data?.pages.some((page) => page.items.some((comment) => comment.id === destination.commentId)) });
  const pendingComments = useCollaborationPendingDrafts({ ...scope, issueId });
  const pendingCommentIds = [...new Set([...pendingComments.commentChanges.map(draft => parseCollaborationCommentChangeDraft(draft).commentId),
    ...pendingComments.discussion.flatMap(draft => { const id = parseCollaborationDiscussionDraft(draft).commentId; return id ? [id] : []; })])];
  const [restoredComments, setRestoredComments] = useState({ identity, ids: pendingCommentIds });
  if (restoredComments.identity !== identity) setRestoredComments({ identity, ids: pendingCommentIds });
  else if (pendingCommentIds.some(id => !restoredComments.ids.includes(id))) setRestoredComments({ identity, ids: [...new Set([...restoredComments.ids, ...pendingCommentIds])] });
  const restoredCommentQueries = useQueries({ queries: (restoredComments.identity === identity ? restoredComments.ids : pendingCommentIds).map(id => ({
    ...collaborationCommentOptions(client, scope, issueId, id), enabled: query.data?.capabilities.read === true && !comments.data?.pages.some(page => page.items.some(comment => comment.id === id)),
  })), combine: results => ({ rows: results.flatMap(result => result.error || !result.data ? [] : [result.data]), errors: results.flatMap(result => result.error ? [result] : []) }) });
  const root = useRef<HTMLDivElement>(null);
  const auxiliary = useRef<CollaborationDetailAuxiliaryHandle>(null);
  const [informationTarget, setInformationTarget] = useState<HTMLDivElement | null>(null);
  const [replyTo, setReplyTo] = useState<{ identity: string; comment: CollaborationComment } | null>(null);
  const [resultComment, setResultComment] = useState<{ identity: string; comment: CollaborationComment } | null>(null);
  const [workResult, setWorkResult] = useState<PersonalWorkResult | null>(null);
  useSyncExternalStore(subscribePersonalWorkDrafts, personalWorkDraftRevision, () => 0);
  let workTransfers: PersonalWorkResult[] = [];
  try { workTransfers = readPersonalWorkTransfers({ ...scope, issueId }); } catch { /* The entry reports storage errors without replacing human actions. */ }
  const consumedAnchor = useRef<string | null>(null);
  const restored = useRef(false);
  const restoreScroll = useRestoredScrollRef("account-detail");
  const restoration = useScrollRestorationAdapter();
  const consumedReturn = useRef<string | null>(null);
  const latestReturn = useRef(returnRestorationKey);
  latestReturn.current = returnRestorationKey;
  const returning = returnRestorationKey !== undefined;
  const informationIntent = `${identity}:${navigation.navigationKey ?? 0}:${destination.informationHandoffId ?? "current"}`;
  const linkedInformationId = linkedComment.data?.information_request_id ?? comments.data?.pages.flatMap(page => page.items).find(comment => comment.id === destination.commentId)?.information_request_id;
  const informationObservation = `${informationIntent}:${query.data?.collaboration_revision}:${query.data?.lifecycle_epoch}:${linkedInformationId ?? ""}`;
  const [informationReady, setInformationReady] = useState<string | null>(null);
  const consumedInformation = useRef<string | null>(null);
  const latestInformation = useRef({ intent: informationIntent, observation: informationObservation, restore: restoringPosition || returning });
  latestInformation.current = { intent: informationIntent, observation: informationObservation, restore: restoringPosition || returning };
  const onInformationReady = useCallback((element: HTMLElement | null) => {
    if (latestInformation.current.observation !== informationObservation) return;
    setInformationReady(informationObservation);
    if (!element || !destination.informationHandoffId || latestInformation.current.restore || consumedInformation.current === informationIntent) return;
    consumedInformation.current = informationIntent;
    const reveal = () => {
      if (!element.isConnected || latestInformation.current.intent !== informationIntent || latestInformation.current.restore) return;
      const container = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
      if (container) container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top;
      else element.scrollIntoView?.({ block: "start" });
      element.focus({ preventScroll: true });
    };
    if (auxiliary.current) auxiliary.current.closeForNavigation(reveal); else reveal();
  }, [informationIntent, informationObservation, destination.informationHandoffId]);
  useEffect(() => {
    if (!query.data || !comments.data) return;
    if (informationReady !== informationObservation) return;
    if (returning) {
      if (returnRestorationKey === null || consumedReturn.current === returnRestorationKey) return;
      if (destination.commentId && !comments.data.pages.some((page) => page.items.some((comment) => comment.id === destination.commentId)) && !linkedComment.data && !linkedComment.error) return;
      const container = root.current?.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
      if (!container) return;
      const restore = () => {
        if (!container.isConnected || latestReturn.current !== returnRestorationKey) return;
        container.scrollTop = restoration?.get("account-detail")?.top ?? 0;
        consumedReturn.current = returnRestorationKey;
        restored.current = true;
      };
      if (auxiliary.current) auxiliary.current.closeForNavigation(restore);
      else restore();
      return;
    }
    if (restored.current) return;
    if (!restoringPosition && (destination.commentId || destination.runId || destination.submissionId || destination.informationHandoffId || destination.anchor)) {
      // An initial notification anchor intentionally skips its offset. It
      // must not apply another route's offset on a later ordinary row click.
      if (destination.view === "notifications" || destination.view === "inbox") restored.current = true;
      return;
    }
    restoreScroll(root.current?.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]') ?? null);
    restored.current = true;
  }, [query.data, comments.data, linkedComment.data, linkedComment.error, restoreScroll, restoration, returning, returnRestorationKey, destination.view, destination.commentId, destination.runId, destination.submissionId, destination.informationHandoffId, destination.anchor, restoringPosition, informationReady, informationObservation]);
  useEffect(() => {
    const anchor = destination.runId ? "description" : destination.commentId ? `comment-${destination.commentId}` : destination.anchor;
    if (!anchor || restoringPosition || returning) { consumedAnchor.current = null; return; }
    if (informationReady !== informationObservation) return;
    const intent = `${navigation.navigationKey ?? 0}:${anchor}`;
    if (consumedAnchor.current === intent) return;
    const element = root.current?.querySelector<HTMLElement>(`[id="${anchor}"]`);
    const container = element?.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
    if (!element || !container) return;
    for (let ancestor = element.parentElement; ancestor && ancestor !== root.current; ancestor = ancestor.parentElement) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
    }
    consumedAnchor.current = intent;
    const focusTarget = () => {
      if (!element.isConnected || latestReturn.current !== undefined) return;
      container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top;
      element.focus({ preventScroll: true });
    };
    if (auxiliary.current) auxiliary.current.closeForNavigation(focusTarget);
    else focusTarget();
  }, [destination.commentId, destination.runId, destination.anchor, query.data, comments.data, linkedComment.data, returning, restoringPosition, navigation.navigationKey, informationReady, informationObservation]);
  const pages = comments.data?.pages;
  const linked = linkedComment.data;
  const rows = useMemo(() => [...new Map([...restoredCommentQueries.rows, ...(linked ? [linked] : []), ...(pages?.flatMap((page) => page.items) ?? [])].map((comment) => [comment.id, comment])).values()]
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime() || a.id.localeCompare(b.id)), [pages, linked, restoredCommentQueries.rows]);
  // One derivation feeds both the header count and the list's thread layout.
  const ordinaryRows = useMemo(() => rows.filter(comment => !comment.information_request_id), [rows]);
  const threads = useMemo(() => deriveCollaborationCommentThreads(ordinaryRows), [ordinaryRows]);
  const pendingThreads = useMemo(() => deriveCollaborationCommentThreads(rows).filter((thread) => thread.pending), [rows]);
  const denied = collaborationIssueAccessDenied(client, scope, issueId);
  const [readingOrder, setReadingOrder] = useState<{ identity: string; deliveryFirst: boolean } | null>(null);
  const readable = query.data !== undefined && !denied && !isCollaborationDenied(query.error);
  if (!readable && readingOrder !== null) setReadingOrder(null);
  else if (readable && !query.error && !query.isPending && readingOrder?.identity !== identity) {
    const initial = deriveCollaborationDetailState(query.data!, scope.userId);
    setReadingOrder({ identity, deliveryFirst: initial.stage === "pending_acceptance" ||
      (initial.stage === "completed" && initial.latestSubmission?.decision?.kind === "accepted") });
  }
  if (!query.data || denied || isCollaborationDenied(query.error)) return <>
    {query.isPending ? <PageLoading label={t(($) => $.page.loading)}><CollaborationDetailSkeleton /></PageLoading>
      : <CollaborationQueryState error={query.error} denied={denied} retry={() => void query.refetch()} />}
  </>;
  const issue = query.data;
  const state = deriveCollaborationDetailState(issue, scope.userId);
  const deliveryFirst = readingOrder?.identity === identity && readingOrder.deliveryFirst;
  const canPrepareResult = state.canSelfComplete || state.primary === "submit_acceptance" || state.secondary.includes("submit_acceptance");
  const total = pages?.[0]?.total;
  // Without every page, an older comment may still carry a thread's resolution.
  const allLoaded = comments.isSuccess && comments.hasNextPage !== true;
  const reply = replyTo?.identity === identity ? replyTo.comment : null;
  function finishReply() {
    setReplyTo(null);
    if (reply) recoverFocus(() => root.current?.querySelector<HTMLElement>(`[id="comment-${reply.id}"]`));
  }
  const firstPending = pendingThreads[0]?.items[0]?.comment.id;
  function focusFirstPending() {
    setDiscussionFilter({ intent: discussionIntent, value: "all", pendingId: firstPending });
    // Open an existing information card now. Older ordinary threads mount on the next render.
    const findTarget = () => root.current?.querySelector<HTMLElement>(`[id="comment-${firstPending}"]`);
    findTarget()?.closest<HTMLElement>("[data-information-thread]")?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click();
    requestAnimationFrame(() => {
      const element = findTarget();
      if (!element) return;
      const container = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
      if (container) container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top;
      else element.scrollIntoView?.({ block: "start" });
      element.focus({ preventScroll: true });
    });
  }
  const requirements = <section key="requirements" id="description" tabIndex={-1} className="min-w-0 space-y-3"><h3 className="text-title-sm font-semibold">{t(($) => $.detail.description)}</h3>
      <div className="max-w-[75ch]">
        <CollaborationDescriptionSelectionSource issueId={issue.id} issueTitle={issue.title}>
          <RichContent resourcePolicy="restricted" content={issue.description} />
        </CollaborationDescriptionSelectionSource>
      </div>
      <Button variant="link" size="sm" className="h-auto max-w-full whitespace-normal px-0 py-1 text-caption text-muted-foreground underline-offset-4 pointer-coarse:min-h-11" onClick={(event) => auxiliary.current?.open("files", event.currentTarget)}>{t(($) => $.detail.referenceFiles)}</Button>
    </section>;
  return <div ref={root} className="@container/collaboration-detail mx-auto w-full min-w-0 max-w-4xl space-y-8">
    {query.error && <CollaborationQueryState error={query.error} retry={() => void query.refetch()} />}
    <PersonalWorkIssueLayout scope={scope} issue={issue}>
      {({ toolbarAction, statusPanel }) => {
        const workDrafts = canPrepareResult && workTransfers.length > 0 ? workTransfers.map((proposal, index) => <div key={proposal.transferId} className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-48">
            <p id={`work-draft-${proposal.transferId}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body">
              <span>{workTransfers.length > 1 ? t(($) => $.personalWork.deliveryDraftNumber, { number: index + 1 }) : t(($) => $.personalWork.deliveryDraft)}</span>{" "}
              <span className="text-caption text-muted-foreground">{t(($) => $.personalWork.pendingReview)}</span>
            </p>
            <p className="mt-1 text-caption text-muted-foreground">{t(($) => $.personalWork.draftSource)}</p>
            {workTransfers.length > 1 && <p className="mt-1 line-clamp-2 text-caption text-muted-foreground [overflow-wrap:anywhere]">{proposal.result || proposal.basis}</p>}
          </div>
          <Button variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 pointer-coarse:min-h-11" aria-describedby={`work-draft-${proposal.transferId}`} onClick={() => setWorkResult(proposal)}>{t(($) => $.personalWork.reviewDelivery)}</Button>
        </div>) : null;
        const personalWorkPanel = statusPanel || workDrafts ? <>{statusPanel}{workDrafts}</> : null;
        return <CollaborationWorkflow renderHeader={(participants, headerActions) => <header className="space-y-3">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h2 className="min-w-0 basis-full text-title-lg font-semibold tracking-tight [overflow-wrap:anywhere] @xl/collaboration-detail:flex-1 @xl/collaboration-detail:text-display-sm">{issue.title}</h2>
        <div className="flex max-w-full flex-wrap items-center gap-1">
          {query.isRefetching && <PageLoading compact />}
          <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground pointer-coarse:min-h-11" onClick={() => {
            void copyText(navigation.getShareableUrl(accountPath({ ...destination, view: "participating", ...(destination.runId ? { runId: null, anchor: "description" as const } : {}) }))).then((copied) => {
              if (copied) toast.success(tIssues(($) => $.detail.link_copied));
              else toast.error(tIssues(($) => $.detail.link_copy_failed));
            });
          }}><Link2 className="size-3.5" />{tIssues(($) => $.actions.copy_link)}</Button>
          {headerActions}
        </div>
      </div>
      <dl className="flex flex-wrap items-center gap-x-5 gap-y-2 text-caption [&_dd]:[overflow-wrap:anywhere]">
        <div className="inline-flex min-w-0 items-center">
          <dt className="sr-only">{t(($) => $.detail.status)}</dt>
          <dd className="inline-flex items-center gap-1.5 rounded-full bg-muted/70 px-2.5 py-0.5 font-medium text-foreground">
            <StatusIcon status={issue.status} category={issue.status_category} className="size-3.5 shrink-0" />
            <span>{labels.status(issue.status)}</span>
          </dd>
        </div>
        <div className="inline-flex min-w-0 items-center gap-1.5">
          <dt className="text-muted-foreground">{t(($) => $.detail.handler)}</dt>
          <dd className="font-medium text-foreground">{issue.handler.name}{issue.handler.external === true && <span className="ml-1.5 font-normal text-muted-foreground">{t(($) => $.detail.external)}</span>}</dd>
        </div>
        {participants && <div className="inline-flex min-w-0 max-w-full items-center max-md:basis-full">
          <dt className="sr-only">{t(($) => $.participants.title)}</dt>
          <dd className="min-w-0 max-w-full">{participants}</dd>
        </div>}
        {issue.due_date && <div className="inline-flex min-w-0 items-center gap-1.5">
          <dt className="text-muted-foreground">{t(($) => $.workflow.dueDate)}</dt>
          <dd className="tabular-nums text-foreground">{issue.due_date}</dd>
        </div>}
      </dl>
      {issue.human_delivery_version !== 1 && <p role="status" className="text-body text-muted-foreground">{t(($) => $.page.upgradeRequired)}</p>}
    </header>} resultFromWork={workResult?.scope.userId === scope.userId && workResult.scope.server === scope.server && workResult.scope.issueId === issue.id ? workResult : null} key={`workflow:${identity}`} scope={scope} issue={issue} resultFromComment={resultComment?.identity === identity ? resultComment.comment : null}
        information={actions => <CollaborationInformationDiscussion scope={scope} issue={issue} destination={destination}
          target={informationTarget} comments={rows} allCommentsLoaded={allLoaded} navigationKey={navigation.navigationKey}
          revealCommentId={restoringPosition || returning ? null : destination.commentId}
          actions={actions} onReveal={() => setDiscussionFilter({ intent: discussionIntent, value: "all" })} onReady={onInformationReady} onPrepareResult={canPrepareResult ? comment => setResultComment({ identity, comment }) : undefined} />}
        progress={<CollaborationProgress issue={issue} state={state}
          onViewActivity={opener => auxiliary.current?.open("activity", opener)}
          onViewDelivery={deliveryFirst ? undefined : () => {
            const delivery = root.current?.querySelector<HTMLElement>("#delivery");
            delivery?.scrollIntoView?.({ block: "start" });
            delivery?.focus({ preventScroll: true });
          }} />}
        toolbarAction={toolbarAction}
        personalWork={personalWorkPanel}
        discussion={{ count: pendingThreads.length, coverage: comments.isSuccess ? allLoaded ? "complete" : "partial" : "unavailable", onView: () => {
          if (firstPending) focusFirstPending();
          else {
            const discussion = root.current?.querySelector<HTMLElement>("#discussion");
            discussion?.scrollIntoView?.({ block: "nearest" }); discussion?.focus({ preventScroll: true });
          }
        } }}
        onResultPrepared={() => { setResultComment(null); setWorkResult(null); }} onDiscuss={() => {
          if (visibleDiscussion === "information") setDiscussionFilter({ intent: discussionIntent, value: "all" });
          requestAnimationFrame(() => {
            const textarea = root.current?.querySelector<HTMLTextAreaElement>("#discussion [data-general-composer] textarea");
            textarea?.focus({ preventScroll: true });
            textarea?.scrollIntoView?.({ block: "nearest" });
          });
        }} renderLayout={({ workflow, deliveryActions }) => {
          const coordination = <div key="coordination" className="flex min-w-0 flex-col gap-4">
            {workflow}
            <CollaborationDetailAuxiliary key={`auxiliary:${identity}`} ref={auxiliary} scope={scope} issue={issue}
              destination={returning && (destination.anchor === "memory" || destination.memoryVersion) ? { ...destination, anchor: undefined, memoryVersion: null } : destination}
              isScopeResume={restoringPosition} navigationKey={navigation.navigationKey} />
          </div>;
          return <div className="min-w-0 space-y-8">
    <CollaborationDeliveryPanel key={`delivery:${identity}`} scope={scope} issue={issue} actions={deliveryActions}
      renderLayout={({ current, history }) => deliveryFirst ? [current, coordination, requirements, history] : [coordination, requirements, current, history]} submissionId={returning ? null : destination.submissionId}
      navigationKey={navigation.navigationKey} isScopeResume={restoringPosition || informationReady !== informationObservation}
      onOpenKnowledge={(opener) => auxiliary.current?.open("knowledge", opener)} onSubmissionReady={(element) => {
        if (restoringPosition || latestReturn.current !== undefined) return;
        const focus = () => {
          const container = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
          if (container) container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top;
          else element.scrollIntoView?.({ block: "start" });
          element.focus({ preventScroll: true });
        };
        if (auxiliary.current) auxiliary.current.closeForNavigation(focus); else focus();
      }} />
    <CollaborationIssueReactions scope={scope} issue={issue} />
    <section id="discussion" tabIndex={-1} className="min-w-0"><div className="min-w-0 space-y-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-title-sm font-semibold">{t(($) => $.detail.comments)}</h3>
        {comments.isSuccess && total !== undefined && <><span data-comment-total aria-hidden className="text-body tabular-nums text-muted-foreground">{total}</span>
          <span className="sr-only">{t(($) => $.detail.threadComments, { count: total })}</span></>}
        {comments.isSuccess && pendingThreads.length > 0 && <Button type="button" variant="link" size="sm" className="h-auto max-w-full whitespace-normal px-0 py-1 text-left text-caption text-foreground underline underline-offset-4 pointer-coarse:min-h-11" onClick={focusFirstPending}>
          {allLoaded ? t(($) => $.detail.pendingThreads, { count: pendingThreads.length }) : t(($) => $.detail.pendingThreadsLoaded, { count: pendingThreads.length })}
        </Button>}
      </div>
      <div role="group" aria-label={t(($) => $.detail.comments)} className="flex min-w-0 gap-5 border-b border-border">
        {(["all", "information", "ordinary"] as const).map(value => <button key={value} type="button" aria-pressed={visibleDiscussion === value}
          className={`min-h-9 border-b-2 pb-2 text-label outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 ${visibleDiscussion === value ? "border-brand font-semibold text-foreground hover:text-brand" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          onClick={() => setDiscussionFilter({ intent: discussionIntent, value })}>{value === "all" ? t(($) => $.information.threads.all) : value === "information" ? t(($) => $.information.threads.filter) : t(($) => $.information.threads.ordinary)}</button>)}
      </div>
      <div ref={setInformationTarget} hidden={visibleDiscussion === "ordinary"} className="min-w-0" />
      <div hidden={visibleDiscussion === "information"} className="min-w-0 space-y-4">
      <h4 className="text-body font-medium">{t(($) => $.information.threads.ordinary)}</h4>
      {comments.isPending && <PageLoading compact><p role="status" className="text-body text-muted-foreground">{t(($) => $.page.loading)}</p></PageLoading>}
      {comments.error && <CollaborationQueryState error={comments.error} retry={() => void comments.refetch()} />}
      {restoredCommentQueries.errors.map((result, index) => <CollaborationQueryState key={index} error={result.error} retry={() => void result.refetch()} />)}
      {linkedComment.error && <CollaborationQueryState error={linkedComment.error} retry={() => void linkedComment.refetch()} />}
      {comments.isSuccess && ordinaryRows.length === 0 && <p className="text-body text-muted-foreground">{t(($) => $.detail.noComments)}</p>}
      {comments.isSuccess && total === undefined && <p className="text-caption text-muted-foreground">{t(($) => $.recall.coverageUnknown)}</p>}
      <CollaborationCommentList key={`comments:${identity}`} scope={scope} issue={issue} comments={ordinaryRows} threads={threads} allLoaded={allLoaded} restorePending={false}
        revealCommentId={(discussionFilter.intent === discussionIntent ? discussionFilter.pendingId : undefined) ?? (restoringPosition || returning ? null : destination.commentId)}
        revealKey={navigation.navigationKey} onReply={(comment) => setReplyTo({ identity, comment })}
        replyToId={reply?.id} composer={<CollaborationCommentComposer scope={scope} issue={issue} replyTo={reply} onCancelReply={finishReply} onSent={finishReply} />}
        onPrepareResult={canPrepareResult ? (comment) => setResultComment({ identity, comment }) : undefined}
        renderPagination={(showNextBatch) => comments.hasNextPage && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="outline" className="pointer-coarse:min-h-11" disabled={comments.isFetchingNextPage} onClick={() => { showNextBatch(); void comments.fetchNextPage(); }}>{t(($) => $.page.more)}</Button>
          {total !== undefined && <p className="text-caption text-muted-foreground">{t(($) => $.recall.loaded, { loaded: new Set((pages ?? []).flatMap((page) => page.items.map((item) => item.id))).size, total })}</p>}
        </div>} />
    </div></div></section>
    </div>;
    }} />;
      }}
    </PersonalWorkIssueLayout>
  </div>;
}
