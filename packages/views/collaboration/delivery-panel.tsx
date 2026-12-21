import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { collaborationAttachmentsOptions, collaborationDeliveryHistoryOptions, deriveCollaborationDetailState,
  type CollaborationIssue, type CollaborationScope, type CollaborationSubmission } from "@multica/core/collaboration";
import { BadgeCheck, ChevronDown, FileCheck2, RotateCcw } from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import { accountPath } from "@multica/core/paths";
import { useConfigStore } from "@multica/core/config";
import { Button } from "@multica/ui/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { useLocale, useT } from "../i18n";
import { AppLink } from "../navigation";
import { RichContent } from "../rich-content";
import { CollaborationDeliverySelectionSource } from "../selection-actions";
import { CollaborationAttachmentList } from "./attachment-panel";
import { CollaborationQueryState } from "./query-state";
import { KnowledgeAutomationStatus } from "./knowledge-automation-status";

export function CollaborationDeliveryPanel({ scope, issue, submissionId, navigationKey = 0, isScopeResume = false, onSubmissionReady, onOpenKnowledge, renderLayout, actions }: {
  scope: CollaborationScope; issue: CollaborationIssue; submissionId?: string | null; navigationKey?: number; isScopeResume?: boolean;
  onSubmissionReady?: (element: HTMLElement) => void; onOpenKnowledge?: (opener: HTMLElement) => void;
  renderLayout?: (slots: { current: ReactNode; history: ReactNode }) => ReactNode;
  actions?: ReactNode;
}) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const locale = useLocale();
  const legacyKnowledgeAutoEnabled = useConfigStore((s) => s.legacyCollabKnowledgeAutomationEnabled);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const historyTarget = useRef<HTMLElement>(null);
  const historyTrigger = useRef<HTMLElement | null>(null);
  const transferHistoryFocus = useRef(false);
  const setHistoryTrigger = useCallback((element: HTMLElement | null) => {
    if (!element && historyTrigger.current === document.activeElement) transferHistoryFocus.current = true;
    historyTrigger.current = element;
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), consumed = useRef<string | null>(null);
  const submission = issue.delivery?.current ?? issue.delivery?.latest;
  const requestedHistory = Boolean(submissionId && submissionId !== submission?.id && !isScopeResume);
  const observation = JSON.stringify([scope.server, scope.userId, scope.apiScope, issue.id, issue.lifecycle_epoch, issue.collaboration_revision, submission?.id]);
  const liveObservation = useRef(observation);
  liveObservation.current = observation;
  const options = collaborationDeliveryHistoryOptions(client, scope, issue.id);
  const historyKey = JSON.stringify(options.queryKey);
  const [confirmedRead, setConfirmedRead] = useState<{ observation: string; updatedAt: number; updateCount: number } | null>(null);
  // Observe the existing Query's complete fetch, including multi-page refetches.
  // Cached success and manual cache writes cannot certify absence at a new revision.
  useEffect(() => {
    let started: string | null = null;
    return client.getQueryCache().subscribe(event => {
      if (event.type !== "updated" || JSON.stringify(event.query.queryKey) !== historyKey) return;
      if (event.action.type === "fetch") started = liveObservation.current;
      else if (event.action.type === "success" && !event.action.manual) {
        setConfirmedRead(started !== null && started === liveObservation.current
          ? { observation: started, updatedAt: event.query.state.dataUpdatedAt, updateCount: event.query.state.dataUpdateCount } : null);
        started = null;
      } else if (event.action.type === "error") { started = null; setConfirmedRead(null); }
      else if (event.action.type === "invalidate") setConfirmedRead(null);
    });
  }, [client, historyKey]);
  const history = useInfiniteQuery({ ...options, enabled: (historyOpen || requestedHistory) && issue.delivery?.has_history === true });
  const { data: historyData, hasNextPage: historyHasNextPage, isFetching: historyFetching, error: historyError, fetchNextPage: fetchMoreHistory } = history;
  const prior = [...new Map((history.data?.pages.flatMap((page) => page.items) ?? []).map((item) => [item.id, item])).values()]
    .filter((item) => item.id !== submission?.id);
  const knownEmpty = issue.delivery?.has_history === true && history.isSuccess && !historyFetching && !historyError && !historyHasNextPage && prior.length === 0
    && confirmedRead?.observation === observation && confirmedRead.updatedAt === history.dataUpdatedAt
    && confirmedRead.updateCount === client.getQueryState(options.queryKey)?.dataUpdateCount;
  useLayoutEffect(() => {
    if (knownEmpty && transferHistoryFocus.current && (document.activeElement === document.body || !document.activeElement?.isConnected)) {
      historyTarget.current?.focus({ preventScroll: true });
    }
    transferHistoryFocus.current = false;
  }, [knownEmpty]);
  useEffect(() => { if (knownEmpty) setHistoryOpen(false); }, [knownEmpty]);
  useEffect(() => {
    if (!submissionId || isScopeResume) return;
    const identity = `${navigationKey}:${submissionId}`;
    if (consumed.current === identity) return;
    if (requestedHistory && !historyOpen && !knownEmpty) { setHistoryOpen(true); return; }
    if (requestedHistory && prior.some(item => item.id === submissionId) && !expanded.has(submissionId)) {
      setExpanded(previous => new Set([...previous, submissionId]));
      return;
    }
    const target = root.current?.querySelector<HTMLElement>(`[id="delivery-${submissionId}"]`);
    if (target) {
      consumed.current = identity;
      if (onSubmissionReady) onSubmissionReady(target);
      else { target.scrollIntoView?.({ block: "start" }); target.focus({ preventScroll: true }); }
    } else if (requestedHistory && historyData && historyHasNextPage && !historyFetching && !historyError && historyData.pages.length < 10) {
      void fetchMoreHistory();
    }
  }, [submissionId, navigationKey, isScopeResume, requestedHistory, historyOpen, historyData, historyHasNextPage, historyFetching, historyError, fetchMoreHistory, onSubmissionReady, expanded, prior, knownEmpty]);
  const title = issue.delivery?.current ? t(($) => $.delivery.currentTitle) : submission ? t(($) => $.delivery.latestTitle) : t(($) => $.delivery.title);
  const stage = deriveCollaborationDetailState(issue, scope.userId).stage;
  const deliveryActions = issue.delivery?.current ? actions : null;
  const currentContent = <section id="delivery" tabIndex={-1} aria-label={title} className="min-w-0 rounded-xl outline-none empty:hidden focus-visible:ring-2 focus-visible:ring-ring [&>section]:mt-4">
    {(submission || issue.delivery === undefined || stage === "completed" || stage === "cancelled") && <div className={`min-w-0 space-y-5 border border-surface-border bg-card p-5 @md/collaboration-detail:p-6 ${deliveryActions ? "rounded-t-xl" : "rounded-xl"}`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <h3 className="flex items-center gap-2 text-title-sm font-semibold">
          {submission && <FileCheck2 aria-hidden className="size-5 shrink-0 text-brand" />}{title}
        </h3>
        {issue.delivery?.current && (stage === "pending_acceptance" || stage === "waiting_information" || stage === "legacy_review") && <span className={cn(
          "max-w-full rounded-md px-2 py-1 text-caption font-medium [overflow-wrap:anywhere]",
          stage === "pending_acceptance" ? "bg-brand/10 text-brand" : "bg-warning/10 text-warning-foreground",
        )}>{t(($) => $.delivery.stages[stage])}</span>}
      </div>
      {submission ? <CollaborationSubmissionRecord scope={scope} issueId={issue.id} issueTitle={issue.title} submission={submission} primary />
        : <p className="text-body text-muted-foreground">{issue.delivery === undefined ? t(($) => $.delivery.unavailable) : t(($) => $.delivery.empty)}</p>}
      {issue.status_category === "done" && submission?.decision === null && <p className="text-body text-muted-foreground">{t(($) => $.delivery.noAcceptanceRecorded)}</p>}
    </div>}
    {deliveryActions}
    {legacyKnowledgeAutoEnabled && <KnowledgeAutomationStatus scope={scope} issue={issue} onOpenKnowledge={onOpenKnowledge} />}
  </section>;
  const historyContent = <section ref={historyTarget} tabIndex={-1} id="delivery-history" hidden={issue.delivery?.has_history !== true} aria-label={t(($) => $.delivery.history)} className="min-w-0 space-y-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <h3 className="sr-only">{t(($) => $.delivery.history)}</h3>
    {knownEmpty ? <p role="status" className="text-caption text-muted-foreground">{t(($) => $.delivery.emptyHistory)}</p> : <Collapsible open={historyOpen} onOpenChange={setHistoryOpen} className="min-w-0 space-y-4">
      <CollapsibleTrigger ref={setHistoryTrigger} render={<Button type="button" variant="ghost" className="h-auto min-h-9 max-w-full whitespace-normal py-2 pointer-coarse:min-h-11" />}>
        <ChevronDown aria-hidden className={`size-4 shrink-0 ${historyOpen ? "rotate-180" : ""}`} />{t(($) => $.delivery.viewHistory)}
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 space-y-5">
        {historyFetching && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.page.loading)}</p>}
        {historyError && <CollaborationQueryState error={historyError} retry={() => void history.refetch()} />}
        {history.isSuccess && !historyFetching && !historyError && !historyHasNextPage && prior.length === 0 && <div className="space-y-2">
          <p className="text-caption text-muted-foreground">{t(($) => $.delivery.historyChanged)}</p>
          <Button type="button" variant="outline" className="pointer-coarse:min-h-11" onClick={() => void history.refetch()}>{t(($) => $.page.refresh)}</Button>
        </div>}
        <ol className="min-w-0 space-y-4">{prior.map(item => { const decisionKind = item.decision?.kind; return <li key={item.id} className="min-w-0">
          <Collapsible open={expanded.has(item.id)} onOpenChange={open => setExpanded(previous => { const next = new Set(previous); if (open) next.add(item.id); else next.delete(item.id); return next; })}>
            <CollapsibleTrigger render={<Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal px-3 py-3 text-left" />}>
              <ChevronDown aria-hidden className={`size-4 shrink-0 ${expanded.has(item.id) ? "rotate-180" : ""}`} />
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-1 text-caption [overflow-wrap:anywhere]">
                <span className="text-body font-medium">{item.author?.name ?? t(($) => $.detail.unknownAuthor)}</span>
                <time className="text-muted-foreground" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString(locale)}</time>
                <span className="text-muted-foreground">{decisionKind ? t(($) => $.delivery.decisions[decisionKind]) : t(($) => $.delivery.noDecision)}</span>
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="min-w-0 px-3 pb-4 pt-3"><CollaborationSubmissionRecord scope={scope} issueId={issue.id} issueTitle={issue.title} submission={item} /></CollapsibleContent>
          </Collapsible>
        </li>; })}</ol>
        {historyHasNextPage && <Button type="button" variant="outline" className="pointer-coarse:min-h-11" disabled={historyFetching} onClick={() => void history.fetchNextPage()}>{t(($) => $.page.more)}</Button>}
      </CollapsibleContent>
    </Collapsible>}
    {requestedHistory && history.data && !prior.some(item => item.id === submissionId) && !historyFetching && <p className="text-caption text-muted-foreground">{t(($) => $.knowledge.deliveryNotLoaded)}</p>}
  </section>;
  const slots = { current: <Fragment key="current">{currentContent}</Fragment>, history: <Fragment key="history">{historyContent}</Fragment> };
  return <div ref={root} className="min-w-0 space-y-8">{renderLayout ? renderLayout(slots) : <>{slots.current}{slots.history}</>}</div>;
}

/** Render only the exact immutable submission projected by the Server. */
export function CollaborationSubmissionRecord({ scope, issueId, issueTitle, submission, primary = false }: { scope: CollaborationScope; issueId: string; issueTitle?: string; submission: CollaborationSubmission; primary?: boolean }) {
  const { t } = useT("collaboration");
  const locale = useLocale();
  const decision = submission.decision;
  return <div id={`delivery-${submission.id}`} tabIndex={-1} data-submission-id={submission.id} className="min-w-0 space-y-5 outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <dl className={`flex min-w-0 flex-wrap gap-x-6 gap-y-2 text-caption [&_dt]:text-muted-foreground [&_dd]:[overflow-wrap:anywhere] ${primary ? "[&>div]:flex [&>div]:min-w-0 [&>div]:flex-wrap [&>div]:gap-x-2" : "[&_dd]:mt-1"}`}>
      <div><dt>{t(($) => $.delivery.author)}</dt><dd>{submission.author?.name ?? t(($) => $.detail.unknownAuthor)}</dd></div>
      <div><dt>{t(($) => $.delivery.submittedAt)}</dt><dd><time dateTime={submission.created_at}>{new Date(submission.created_at).toLocaleString(locale)}</time></dd></div>
    </dl>
    {submission.evidence_state !== "available" && <p className="text-body text-muted-foreground">{t(($) => $.delivery.legacy)}</p>}
    <div className="min-w-0 max-w-[75ch] space-y-2"><h4 className={primary ? "text-caption font-medium text-muted-foreground" : "text-body font-medium"}>{t(($) => $.delivery.result)}</h4>
      {submission.result !== null ? (
        <CollaborationDeliverySelectionSource issueId={issueId} issueTitle={issueTitle} submissionId={submission.id}>
          <RichContent content={submission.result} resourcePolicy="restricted" />
        </CollaborationDeliverySelectionSource>
      ) : <p className="text-body text-muted-foreground">{t(($) => $.delivery.resultUnavailable)}</p>}
    </div>
    {submission.basis !== "" && <div className="min-w-0 max-w-[75ch] space-y-2"><h4 className="text-body font-medium">{primary ? t(($) => $.delivery.judgmentBasis) : t(($) => $.delivery.basis)}</h4>
      {submission.basis !== null ? (
        <CollaborationDeliverySelectionSource issueId={issueId} issueTitle={issueTitle} submissionId={submission.id}>
          <RichContent content={submission.basis} resourcePolicy="restricted" />
        </CollaborationDeliverySelectionSource>
      ) : <p className="text-body text-muted-foreground">{t(($) => $.delivery.basisUnavailable)}</p>}
    </div>}
    <SubmissionFiles scope={scope} issueId={issueId} attachmentIds={submission.attachment_ids} />
    {submission.source_comment_id && <AppLink href={accountPath({ view: "participating", issueId, commentId: submission.source_comment_id })} className="inline-flex min-h-9 items-center text-caption text-muted-foreground underline underline-offset-4 pointer-coarse:min-h-11">{t(($) => $.delivery.sourceComment)}</AppLink>}
    {decision && <div className={cn("min-w-0 space-y-3 rounded-md p-4",
      decision.kind === "accepted" ? "bg-success/5" : decision.kind === "returned" ? "bg-warning/5" : "bg-muted/30")}>
      <p className="flex items-center gap-1.5 text-body font-semibold">
        {decision.kind === "accepted" && <BadgeCheck aria-hidden className="size-4 text-success-foreground" />}
        {decision.kind === "returned" && <RotateCcw aria-hidden className="size-4 text-warning-foreground" />}
        {t(($) => $.delivery.decisions[decision.kind])}
      </p>
      <dl className="flex min-w-0 flex-wrap gap-x-6 gap-y-2 text-caption [&_dt]:text-muted-foreground [&_dd]:mt-1 [&_dd]:[overflow-wrap:anywhere]">
        <div><dt>{t(($) => $.delivery.decidedBy)}</dt><dd>{decision.actor?.name ?? t(($) => $.detail.unknownAuthor)}</dd></div>
        <div><dt>{t(($) => $.delivery.decisionAt)}</dt><dd><time dateTime={decision.created_at}>{new Date(decision.created_at).toLocaleString(locale)}</time></dd></div>
      </dl>
      {decision.reason !== null && (
        <CollaborationDeliverySelectionSource issueId={issueId} issueTitle={issueTitle} submissionId={submission.id}>
          <RichContent content={decision.reason} resourcePolicy="restricted" />
        </CollaborationDeliverySelectionSource>
      )}
      {decision.target_user_id && <details className="text-caption text-muted-foreground"><summary className="cursor-pointer py-1 pointer-coarse:min-h-11">{t(($) => $.delivery.revisionRecipient)}</summary><p className="py-2 [overflow-wrap:anywhere]">{decision.target_user_id}</p></details>}
    </div>}
  </div>;
}

function SubmissionFiles({ scope, issueId, attachmentIds }: { scope: CollaborationScope; issueId: string; attachmentIds: string[] }) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const query = useQuery({ ...collaborationAttachmentsOptions(client, scope, issueId), enabled: attachmentIds.length > 0 });
  if (attachmentIds.length === 0) return null;
  const files = query.data?.attachments.filter((file) => attachmentIds.includes(file.id)) ?? [];
  return <section aria-label={t(($) => $.delivery.evidence)} className="min-w-0 space-y-3">
    <h4 className="text-body font-medium">{t(($) => $.delivery.evidence)}</h4>
    {query.isPending && <p role="status" className="text-caption text-muted-foreground">{t(($) => $.attachments.loading)}</p>}
    {query.error && <CollaborationQueryState error={query.error} retry={() => void query.refetch()} />}
    {query.data && files.length !== attachmentIds.length && <p className="text-caption text-muted-foreground">{t(($) => $.delivery.filesUnavailable)}</p>}
    <CollaborationAttachmentList scope={scope} issueId={issueId} files={files} />
  </section>;
}
