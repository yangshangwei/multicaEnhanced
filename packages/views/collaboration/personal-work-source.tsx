"use client";

import { useId, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { personalWorkSourceOptions, personalWorkPlainText, preparePersonalWorkTransfer, useCollaborationScope, type CollaborationScope, type PersonalWorkSource } from "@multica/core/collaboration";
import { issueTimelineOptions } from "@multica/core/issues/queries";
import { issuePullRequestsOptions } from "@multica/core/github/queries";
import { accountPath } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Dialog, DialogContent, DialogTitle } from "@multica/ui/components/ui/dialog";
import { AppLink, useNavigation } from "../navigation";
import { useT } from "../i18n";

export function PersonalWorkSource({ workspaceId, issueId }: { workspaceId: string; issueId: string }) {
  const scope = useCollaborationScope();
  const client = useQueryClient();
  const query = useQuery(personalWorkSourceOptions(client, scope, workspaceId, issueId));
  if (!query.data || query.error) return null;
  return <PersonalWorkSourceContent key={`${scope.apiScope}:${scope.userId}:${issueId}`} scope={scope} source={query.data} workspaceId={workspaceId} issueId={issueId} />;
}

function PersonalWorkSourceContent({ scope, source, workspaceId, issueId }: { scope: CollaborationScope; source: PersonalWorkSource; workspaceId: string; issueId: string }) {
  const { t } = useT("collaboration");
  const navigation = useNavigation();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const href = accountPath({ view: "participating", issueId: source.collaboration_issue_id, commentId: null });
  return <div className="mt-4 flex flex-wrap items-center gap-3 text-caption">
    <AppLink href={href} className="underline underline-offset-4">{t(($) => $.personalWork.source, { identifier: source.identifier })}</AppLink>
    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>{t(($) => $.personalWork.prepare)}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      {open && <PersonalWorkSelection workspaceId={workspaceId} issueId={issueId} close={() => setOpen(false)} onTransfer={async (result, basis) => {
        const current = await client.fetchQuery(personalWorkSourceOptions(client, scope, workspaceId, issueId));
        if (!current || current.collaboration_issue_id !== source.collaboration_issue_id) throw new Error("Personal work access changed");
        preparePersonalWorkTransfer({ ...scope, issueId: source.collaboration_issue_id }, { kind: "delivery", target: { workspaceId, issueId }, result, basis });
        navigation.push(href);
        setOpen(false);
      }} />}
    </Dialog>
  </div>;
}

function PersonalWorkSelection({ workspaceId, issueId, close, onTransfer }: { workspaceId: string; issueId: string; close: () => void; onTransfer: (result: string, basis: string) => Promise<void> }) {
  const { t } = useT("collaboration");
  const hintId = useId();
  const comments = useQuery(issueTimelineOptions(issueId, workspaceId));
  const pullRequests = useQuery(issuePullRequestsOptions(issueId, workspaceId));
  const [selectedText, setSelectedText] = useState("");
  const [result, setResult] = useState("");
  const [basis, setBasis] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const append = (old: string, next: string) => old ? `${old}\n\n${next}` : next;
  return <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-2xl" style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
    <DialogTitle className="shrink-0 pr-24">{t(($) => $.personalWork.selection)}</DialogTitle>
    <div className="-m-1 min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-1">
    <p className="text-body text-muted-foreground">{t(($) => $.personalWork.comments)}</p>
    <div className="max-h-48 space-y-2 overflow-y-auto">
      {comments.data?.filter((entry) => entry.type === "comment" && entry.content).map((entry) => <Button key={entry.id} variant="outline" className="h-auto w-full justify-start whitespace-pre-wrap text-left" onClick={() => setSelectedText(personalWorkPlainText(entry.content ?? ""))}>{personalWorkPlainText(entry.content ?? "").slice(0, 240)}</Button>)}
    </div>
    <Textarea aria-label={t(($) => $.personalWork.incoming)} value={selectedText} onChange={(event) => setSelectedText(event.target.value)} className="min-h-40" />
    <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={!selectedText.trim()} onClick={() => { setResult(append(result, personalWorkPlainText(selectedText))); setSelectedText(""); }}>{t(($) => $.personalWork.addResult)}</Button><Button variant="secondary" disabled={!selectedText.trim()} onClick={() => { setBasis(append(basis, personalWorkPlainText(selectedText))); setSelectedText(""); }}>{t(($) => $.personalWork.addBasis)}</Button></div>
    {pullRequests.data && pullRequests.data.pull_requests.length > 0 && <fieldset className="space-y-2"><legend className="text-body">{t(($) => $.personalWork.pullRequests)}</legend>{pullRequests.data.pull_requests.map((pr) => <Button key={pr.id} variant="outline" className="h-auto max-w-full whitespace-normal" onClick={() => setBasis(append(basis, `${pr.title}\n${pr.html_url}`))}>{pr.title} #{pr.number}</Button>)}</fieldset>}
    <label className="block space-y-2 text-body">{t(($) => $.personalWork.result)}<Textarea aria-label={t(($) => $.personalWork.result)} value={result} onChange={(event) => setResult(event.target.value)} className="min-h-60 group-data-[maximized=true]/popup:min-h-[45dvh]" /></label>
    <label className="block space-y-2 text-body">{t(($) => $.personalWork.basis)}<Textarea aria-label={t(($) => $.personalWork.basis)} value={basis} onChange={(event) => setBasis(event.target.value)} className="min-h-40 group-data-[maximized=true]/popup:min-h-60" /></label>
    <p className="text-caption text-muted-foreground">{t(($) => $.personalWork.deliveryAudience)}</p>
    {!result.trim() && !basis.trim() && <p id={hintId} className="text-caption text-muted-foreground">{t(($) => $.personalWork.contentRequired)}</p>}
    {(failed || comments.error || pullRequests.error) && <p role="alert">{t(($) => $.personalWork.failed)}</p>}
    </div>
    <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border pt-4"><Button variant="outline" disabled={busy} onClick={close}>{t(($) => $.personalWork.cancel)}</Button><Button aria-describedby={!result.trim() && !basis.trim() ? hintId : undefined} disabled={busy || (!result.trim() && !basis.trim())} onClick={async () => { setBusy(true); setFailed(false); try { await onTransfer(result, basis); } catch { setFailed(true); } finally { setBusy(false); } }}>{t(($) => $.personalWork.bringBack)}</Button></div>
  </DialogContent>;
}
