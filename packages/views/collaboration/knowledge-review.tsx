import { useEffect, useId, useRef, useState } from "react";
import { BookmarkPlus, Check } from "lucide-react";
import { toast } from "sonner";
import { clearReviewDraft, collaborationTextByteLength, hydrateReviewDraft, KNOWLEDGE_REASON_MAX_BYTES, isCollaborationDenied, isKnowledgeProtocolUnsupported, prepareKnowledgeDecision, reviewDraftKey, setReviewDraft, useCollaborationKnowledgeCandidate, useCollaborationKnowledgeDraftStore, type CollaborationIssue, type CollaborationKnowledgeCandidate,
  type CollaborationScope, type KnowledgeIntent } from "@multica/core/collaboration";
import { useCreateKnowledgeDocument } from "@multica/core/knowledge";
import { accountPath, knowledgePath } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useLocale, useT } from "../i18n";
import { AppLink } from "../navigation";
import { RichContent } from "../rich-content";
import { KnowledgeByteLimit, KnowledgeSourceLabel, KnowledgeState } from "./knowledge-controls";
import type { KnowledgeProposalMode } from "./knowledge-proposal";

export function KnowledgeReview({ scope, candidateId, issue, active = true, canPropose, locked, onSubmit, onProposal, onSelect, onClose }: {
  scope: CollaborationScope; candidateId: string; issue?: CollaborationIssue; canPropose: boolean; locked: boolean;
  active?: boolean;
  onSubmit: (intent: KnowledgeIntent) => Promise<void>; onProposal: (mode: KnowledgeProposalMode) => void;
  onSelect: (id: string) => void; onClose: () => void;
}) {
  const { t } = useT("collaboration"); const locale = useLocale();
  const root = useRef<HTMLElement>(null);
  const consumedSelection = useRef<string | null>(null);
  useEffect(() => {
    if (consumedSelection.current === candidateId) return;
    consumedSelection.current = candidateId;
    if (active) root.current?.focus();
  }, [candidateId, active]);
  const query = useCollaborationKnowledgeCandidate(scope, candidateId, active);
  const denied = isCollaborationDenied(query.error);
  useEffect(() => {
    if (denied) clearReviewDraft({ server: scope.server, userId: scope.userId }, candidateId);
  }, [denied, scope.server, scope.userId, candidateId]);
  const candidate = query.data?.value.candidate;
  const loadFailed = query.error !== null || !query.isFetching;
  const actorLabel = (userId: string | null) => userId === null ? t(($) => $.knowledge.system) : issue?.creator.user_id === userId && issue.creator.name.trim() ? issue.creator.name
    : issue?.handler.user_id === userId && issue.handler.name.trim() ? issue.handler.name : userId;
  const decisionRepeatsApproval = candidate?.availability !== "restricted" && candidate?.decision !== null && candidate?.decision !== undefined &&
    candidate.decision.actor_user_id === candidate.approved_by_user_id && candidate.decision.at === candidate.approved_at;
  const protocolVersion = query.data?.value.protocol_version ?? 1;
  const identity = candidate ? JSON.stringify([protocolVersion, candidate.candidate_id, candidate.state_revision, candidate.availability,
    candidate.availability === "available" ? candidate.content_sha256 : null, candidate.availability !== "restricted" ? candidate.version : null]) : null;
  // Mount decision controls once this candidate has returned an authorized tuple; tuple changes reset confirmation in place while retaining the human draft.
  const [lastTuple, setLastTuple] = useState<string | null>(identity);
  if (identity !== null && identity !== lastTuple) setLastTuple(identity);
  const createPersonalKnowledge = useCreateKnowledgeDocument();
  const [savedPersonalDocId, setSavedPersonalDocId] = useState<string | null>(null);
  const [savePersonalFailed, setSavePersonalFailed] = useState(false);

  const handleSaveToPersonalKnowledge = async () => {
    if (!candidate || candidate.availability !== "available" || createPersonalKnowledge.isPending) return;
    setSavePersonalFailed(false);
    const trimmedSummary = candidate.summary.trim();
    const sourceLabel = issue?.title?.trim() || trimmedSummary || candidate.source_issue_id;
    const provenanceLines = [
      "---",
      "",
      `> ${t(($) => $.knowledge.personalProvenance, { source: sourceLabel, version: candidate.version })}`,
    ];
    const body = candidate.content.trim();
    const fullContent = body ? `${body}\n\n${provenanceLines.join("\n")}` : provenanceLines.join("\n");
    try {
      const created = await createPersonalKnowledge.mutateAsync({
        title: (trimmedSummary || sourceLabel).slice(0, 240),
        summary: trimmedSummary.slice(0, 1000),
        content: fullContent,
        tags: ["collaboration"],
        status: "active",
        origin: "manual",
        source_type: "issue",
        source_workspace_id: candidate.source_workspace_id ?? candidate.target.workspace_id,
        source_ref_id: candidate.source_issue_id,
        source_title: sourceLabel.slice(0, 240),
      });
      setSavedPersonalDocId(created.id);
      toast.success(t(($) => $.knowledge.savedToPersonalToast));
    } catch {
      setSavePersonalFailed(true);
      toast.error(t(($) => $.knowledge.saveToPersonalFailed));
    }
  };
  return <section ref={root} tabIndex={-1} aria-label={t(($) => $.knowledge.review)} className="min-w-0 space-y-4 border-t border-border pt-5 outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <div className="flex flex-wrap items-center justify-between gap-3"><h4 className="text-body font-semibold">{t(($) => $.knowledge.review)}</h4><Button type="button" variant="ghost" size="sm" disabled={locked} onClick={onClose}>{t(($) => $.knowledge.close)}</Button></div>
    {!candidate && <div role={loadFailed ? "alert" : "status"} className="space-y-2 text-body"><p>{isKnowledgeProtocolUnsupported(query.error) ? t(($) => $.knowledge.protocolUnsupported) : loadFailed ? t(($) => $.knowledge.loadError) : t(($) => $.knowledge.loading)}</p>
      {loadFailed && <Button type="button" variant="outline" onClick={() => void query.refetch()}>{t(($) => $.knowledge.refresh)}</Button>}</div>}
    {candidate && <>
      <KnowledgeState candidate={candidate} />
      {candidate.availability === "restricted" ? <p className="text-body">{t(($) => $.knowledge.restricted)}</p> : <>
        <dl className="flex flex-wrap gap-x-6 gap-y-3 text-caption [&_dt]:text-muted-foreground [&_dd]:mt-1 [&_dd]:[overflow-wrap:anywhere]">
          <div><dt>{t(($) => $.knowledge.versionLabel)}</dt><dd>{candidate.version}</dd></div>
          <div><dt>{t(($) => $.knowledge.target)}</dt><dd>{t(($) => $.knowledge[candidate.target.kind])} · {candidate.target.kind === "project"
            ? issue?.source_structure?.project?.id === candidate.target.project_id ? issue.source_structure.project.name : candidate.target.project_id
            : issue?.source_workspace.id === candidate.target.workspace_id ? issue.source_workspace.name : candidate.target.workspace_id}</dd></div>
          <div><dt>{t(($) => $.knowledge.proposedBy)}</dt><dd>{"proposal_origin" in candidate && candidate.proposal_origin === "automation" ? t(($) => $.knowledge.automatedProposal) : actorLabel(candidate.proposed_by_user_id)}</dd></div>
          <div><dt>{t(($) => $.knowledge.proposedAt)}</dt><dd><time dateTime={candidate.proposed_at}>{new Date(candidate.proposed_at).toLocaleString(locale)}</time></dd></div>
          {candidate.approved_at && (candidate.approved_by_user_id !== null || "automation" in candidate && candidate.automation !== null) && <div><dt>{t(($) => $.knowledge.approvedBy)}</dt><dd>{actorLabel(candidate.approved_by_user_id)}</dd></div>}
          {"automation" in candidate && candidate.automation && <div><dt>{t(($) => $.knowledge.ruleVersion)}</dt><dd>{candidate.automation.rule_version}</dd></div>}
          {candidate.approved_at && <div><dt>{t(($) => $.knowledge.approvedAt)}</dt><dd><time dateTime={candidate.approved_at}>{new Date(candidate.approved_at).toLocaleString(locale)}</time></dd></div>}
          {candidate.decision && !decisionRepeatsApproval && <>
            <div><dt>{t(($) => $.knowledge.decisionBy)}</dt><dd>{actorLabel(candidate.decision.actor_user_id)}</dd></div>
            <div><dt>{t(($) => $.knowledge.decisionAt)}</dt><dd><time dateTime={candidate.decision.at}>{new Date(candidate.decision.at).toLocaleString(locale)}</time></dd></div>
          </>}
          <div><dt>{t(($) => $.knowledge.expires)}</dt><dd>{candidate.expires_at ? <time dateTime={candidate.expires_at}>{new Date(candidate.expires_at).toLocaleString(locale)}</time> : t(($) => $.knowledge.noExpiry)}</dd></div>
        </dl>
        {candidate.availability === "available" && candidate.decision?.reason && <dl className="space-y-1 text-caption">
          <dt className="text-muted-foreground">{t(($) => $.knowledge.reason)}</dt><dd className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{candidate.decision.reason}</dd>
        </dl>}
        {!issue && <AppLink className="inline-block text-caption underline underline-offset-4" href={accountPath({ view: "participating", issueId: candidate.source_issue_id, knowledgeCandidateId: candidate.candidate_id })}>{t(($) => $.knowledge.openSource)}</AppLink>}
      </>}
      {candidate.availability === "source_unavailable" && <p className="text-body text-muted-foreground">{t(($) => $.knowledge.sourceUnavailable)}</p>}
      {candidate.availability === "available" && <>
        <p className="text-body font-medium [overflow-wrap:anywhere]">{candidate.summary}</p>
        <RichContent resourcePolicy="restricted" content={candidate.content} />
        <div className="space-y-2"><h5 className="text-caption font-medium">{t(($) => $.knowledge.sources)}</h5><ul className="space-y-2 text-caption">{candidate.sources.map((source, index) => <li key={index}>
          <AppLink className="inline-block underline underline-offset-4 pointer-coarse:min-h-11 pointer-coarse:py-3" href={accountPath({ view: "participating", issueId: source.issue_id,
            ...(source.kind === "memory" ? { memoryVersion: source.version } : source.kind === "comment" ? { commentId: source.comment_id }
              : source.kind === "delivery" ? { submissionId: source.submission_id } : { runId: source.run_id }) })}><KnowledgeSourceLabel source={source} /></AppLink>
        </li>)}</ul></div>
        <div className="flex flex-wrap gap-2 text-caption text-muted-foreground">{candidate.applicability.surfaces.map((surface) => <span key={surface}>{t(($) => $.knowledge.surfaces[surface])}</span>)}</div>
        {candidate.evidence.length > 0 && <div className="space-y-2"><h5 className="text-caption font-medium">{t(($) => $.knowledge.verification)}</h5><ul className="space-y-2 text-body">{candidate.evidence.map((evidence, index) => <li key={index} className="[overflow-wrap:anywhere]">
          <span className="text-caption text-muted-foreground">{t(($) => $.knowledge.evidenceKinds[evidence.kind])} · {t(($) => $.knowledge[evidence.verification])}</span> · {evidence.kind === "run_record" ? evidence.record_id : evidence.reference}
        </li>)}</ul></div>}
        <details className="text-caption"><summary className="cursor-pointer text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:py-3">{t(($) => $.knowledge.digest)}</summary><code className="mt-2 block break-all">{candidate.content_sha256}</code></details>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={createPersonalKnowledge.isPending}
            onClick={() => void handleSaveToPersonalKnowledge()}
          >
            {savedPersonalDocId ? <Check className="size-3.5" aria-hidden="true" /> : <BookmarkPlus className="size-3.5" aria-hidden="true" />}
            <span>{createPersonalKnowledge.isPending ? t(($) => $.knowledge.savingToPersonal) : savedPersonalDocId ? t(($) => $.knowledge.savedToPersonal) : t(($) => $.knowledge.saveToPersonal)}</span>
          </Button>
          {savedPersonalDocId && (
            <AppLink className="text-caption font-medium underline underline-offset-4" href={knowledgePath({ knowledgeDocId: savedPersonalDocId })}>
              {t(($) => $.knowledge.openInPersonalKnowledge)}
            </AppLink>
          )}
          {canPropose && issue?.id === candidate.source_issue_id && <>
            <Button type="button" variant="outline" disabled={locked} onClick={() => onProposal({ target: candidate.target, supersedesId: candidate.candidate_id, surfaces: candidate.applicability.surfaces,
              deliveryCandidateId: candidate.sources.some((source) => source.kind === "delivery") ? candidate.candidate_id : undefined })}>{t(($) => $.knowledge.correct)}</Button>
            {candidate.state === "approved" && candidate.target.kind === "project" && <Button type="button" variant="outline" disabled={locked} onClick={() => onProposal({ target: { kind: "workspace", workspace_id: candidate.target.workspace_id }, derivedId: candidate.candidate_id, surfaces: candidate.applicability.surfaces,
              deliveryCandidateId: candidate.sources.some((source) => source.kind === "delivery") ? candidate.candidate_id : undefined })}>{t(($) => $.knowledge.derive)}</Button>}
          </>}
        </div>
        {savePersonalFailed && <p role="alert" className="text-caption text-destructive">{t(($) => $.knowledge.saveToPersonalFailed)}</p>}
      </>}
    </>}
    {lastTuple !== null && !denied && <KnowledgeDecision scope={scope} candidateId={candidateId} protocolVersion={protocolVersion} candidate={candidate} decisionTuple={identity} isFetching={query.isFetching} active={active} locked={locked} onSubmit={onSubmit} />}
    {candidate && candidate.availability !== "restricted" && <details className="space-y-3"><summary className="cursor-pointer text-body font-medium pointer-coarse:min-h-11 pointer-coarse:py-3">{t(($) => $.knowledge.history)}</summary>
      <ul className="space-y-2">{query.data?.value.history.map((version) => <li key={version.candidate_id}><Button type="button" variant="ghost" size="sm" onClick={() => onSelect(version.candidate_id)}>{version.availability === "restricted" ? t(($) => $.knowledge.restricted) : t(($) => $.knowledge.version, { version: version.version })} · {t(($) => $.knowledge.states[version.state])}</Button></li>)}</ul>
      {query.data?.value.history_truncated === true && <p className="text-caption text-muted-foreground">{t(($) => $.knowledge.historyTruncated)}</p>}
    </details>}
  </section>;
}

function KnowledgeDecision({ scope, candidateId, candidate, decisionTuple, isFetching, protocolVersion, active, locked, onSubmit }: {
  scope: CollaborationScope; candidateId: string; protocolVersion: 1 | 2; candidate: CollaborationKnowledgeCandidate | undefined;
  decisionTuple: string | null; isFetching: boolean; active: boolean; locked: boolean; onSubmit: (intent: KnowledgeIntent) => Promise<void>;
}) {
  const { t } = useT("collaboration"); const id = useId();
  const draftKey = reviewDraftKey(scope, candidateId);
  const storedDraft = useCollaborationKnowledgeDraftStore((state) => state.reviewDrafts[draftKey]);
  const reason = storedDraft?.reason ?? "";
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState(false);
  const [trackedTuple, setTrackedTuple] = useState<string | null>(decisionTuple);
  const [conflictRetained, setConflictRetained] = useState(false);
  const [restoredNotice, setRestoredNotice] = useState(() => {
    const initial = useCollaborationKnowledgeDraftStore.getState().reviewDrafts[draftKey];
    return Boolean(initial && initial.reason.trim().length > 0);
  });
  const [copied, setCopied] = useState(false);
  const reasonFocused = useRef(false);

  useEffect(() => {
    const hydrated = hydrateReviewDraft({ server: scope.server, userId: scope.userId }, candidateId);
    if (hydrated && hydrated.reason.trim().length > 0) setRestoredNotice(true);
  }, [scope.server, scope.userId, candidateId]);

  // Reset exact-version confirmation whenever the reviewed tuple changes, while keeping the human-authored reason draft.
  if (decisionTuple !== null && trackedTuple !== null && decisionTuple !== trackedTuple) {
    setTrackedTuple(decisionTuple);
    setReviewed(false);
    setError(false);
    if (reason.trim().length > 0) setConflictRetained(true);
  } else if (decisionTuple !== null && trackedTuple === null) {
    setTrackedTuple(decisionTuple);
  }

  const canApprove = candidate?.availability === "available" && candidate.state === "pending" && candidate.capabilities.can_approve === true;
  const canReject = candidate !== undefined && candidate.availability !== "restricted" && candidate.state === "pending" && candidate.capabilities.can_reject === true;
  const canWithdraw = candidate !== undefined && ["pending", "approved"].includes(candidate.state) && candidate.capabilities.can_withdraw === true;
  const hasReasonDraft = reason.trim().length > 0;
  // Only human input or its editing target survives an erased projection; grants always come from the current candidate.
  const showReasonEditor = canReject || canWithdraw || !candidate && (reason.length > 0 || reasonFocused.current);
  const showReadOnlyDraft = candidate !== undefined && !canReject && !canWithdraw && hasReasonDraft;
  if (!canApprove && !showReasonEditor && !showReadOnlyDraft) return null;
  // UTF-8 bytes, as the schema and server count them. Approval sends no reason, so only reject/withdraw are blocked.
  const reasonOver = collaborationTextByteLength(reason) > KNOWLEDGE_REASON_MAX_BYTES;
  const submit = (action: "approve" | "reject" | "withdraw") => {
    if (!active || !candidate || locked || action === "approve" && !reviewed || action !== "approve" && reasonOver) return;
    try { const intent = prepareKnowledgeDecision(scope, candidate, action, reason, protocolVersion); setError(false); void onSubmit(intent); }
    catch { setError(true); }
  };
  const handleDiscardDraft = () => {
    clearReviewDraft(scope, candidateId);
    setConflictRetained(false);
    setRestoredNotice(false);
    setCopied(false);
  };
  const handleCopyReason = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(reason).then(() => setCopied(true)).catch(() => {});
    }
  };
  return <div className="space-y-3">
    {canApprove && <div key="approval" className="space-y-3"><p className="max-w-prose text-caption text-muted-foreground">{t(($) => $.knowledge.approvalHint)}</p>
      <label className="flex cursor-pointer items-start gap-3 text-body pointer-coarse:min-h-11"><Checkbox checked={reviewed} aria-required="true" onCheckedChange={setReviewed} disabled={locked} />{t(($) => $.knowledge.reviewed)}</label>
      <Button type="button" disabled={!reviewed || locked} onClick={() => submit("approve")}>{t(($) => $.knowledge.approve)}</Button></div>}
    {showReasonEditor && <div key="reason" className="space-y-3">
      {conflictRetained && hasReasonDraft && <div key="conflict-banner" role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-caption text-foreground">
        <span>{t(($) => $.knowledge.conflictRetained)}</span>
        <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={handleDiscardDraft}>{t(($) => $.knowledge.discardDraft)}</Button>
      </div>}
      {!conflictRetained && restoredNotice && hasReasonDraft && (canReject || canWithdraw) && <div key="restored-banner" role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-caption text-muted-foreground">
        <span>{t(($) => $.knowledge.draftRestored)}</span>
        <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={handleDiscardDraft}>{t(($) => $.knowledge.discardDraft)}</Button>
      </div>}
      <label key="reason-label" htmlFor={id} data-required="true" className="block text-body font-medium">{t(($) => $.knowledge.reason)}</label>
      <Textarea key="reason-input" id={id} required value={reason} onChange={(event) => setReviewDraft(scope, candidateId, event.target.value)} onFocus={() => { reasonFocused.current = true; }} onBlur={() => { reasonFocused.current = false; }} disabled={locked} rows={2}
        aria-invalid={reasonOver || undefined} aria-describedby={reasonOver ? `${id}-limit` : undefined} />
      <KnowledgeByteLimit key="reason-limit" id={`${id}-limit`} value={reason} max={KNOWLEDGE_REASON_MAX_BYTES} />
      {!candidate && isFetching && <p key="re-verifying" role="status" className="text-caption text-muted-foreground">{t(($) => $.knowledge.reVerifying)}</p>}
      {(canReject || canWithdraw) && <div key="reason-actions" className="flex flex-wrap gap-2">{canReject && <Button type="button" variant="outline" disabled={locked || reasonOver || !reason.trim()} onClick={() => submit("reject")}>{t(($) => $.knowledge.reject)}</Button>}
        {canWithdraw && <Button type="button" variant="outline" disabled={locked || reasonOver || !reason.trim()} onClick={() => submit("withdraw")}>{t(($) => $.knowledge.withdraw)}</Button>}</div>}</div>}
    {showReadOnlyDraft && <div key="readonly-draft" role="status" className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-caption">
      <p className="text-foreground">{t(($) => $.knowledge.conflictReadOnly)}</p>
      <p className="whitespace-pre-wrap rounded border border-border bg-background p-2 text-body [overflow-wrap:anywhere]">{reason}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={handleCopyReason}>{copied ? t(($) => $.knowledge.copied) : t(($) => $.knowledge.copyReason)}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={handleDiscardDraft}>{t(($) => $.knowledge.discardDraft)}</Button>
      </div>
    </div>}
    {error && <p role="alert" className="text-body text-destructive">{t(($) => $.knowledge.invalid)}</p>}
  </div>;
}
