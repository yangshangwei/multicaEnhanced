"use client";

import { useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { ArrowUpRight, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { isCollaborationDenied, useCollaborationIssue, useCollaborationScope } from "@multica/core/collaboration";
import type { SourceCollaborationAction } from "@multica/core/issues";
import { useCollaborationRealtime } from "@multica/core/realtime";
import { accountPath, type AccountDestination } from "@multica/core/paths";
import type { Issue } from "@multica/core/types";
import { Avatar, AvatarFallback, AvatarImage } from "@multica/ui/components/ui/avatar";
import { buttonVariants } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../navigation";
import { useT } from "../i18n";
import { CollaborationCreationEntry } from "./creation-form";
import { CollaborationDetail } from "./collaboration-detail";
import { CollaborationQueryState } from "./query-state";
import { CollaborationWorkflow } from "./workflow";

export function SourceCollaborationCreation({ workspaceId, renderTrigger }: {
  workspaceId: string; renderTrigger?: (label: string) => ReactElement;
}) {
  const scope = useCollaborationScope();
  return scope ? <CollaborationCreationEntry scope={scope} sourceWorkspaceId={workspaceId} renderTrigger={renderTrigger} /> : null;
}

export function SourceCollaborationAccount({ account, showName = true }: {
  account: NonNullable<Issue["collaboration"]>["handler"];
  showName?: boolean;
}) {
  const { t } = useT("collaboration");
  return <span className="inline-flex min-w-0 max-w-full items-center gap-1.5" title={account.name}>
    <Avatar className="size-5 shrink-0" aria-hidden><AvatarImage src={account.avatar_url || undefined} /><AvatarFallback>{account.name.slice(0, 1)}</AvatarFallback></Avatar>
    <span className={showName ? "truncate text-caption" : "sr-only"}>{account.name}</span>
    {account.external === true && <span className="shrink-0 text-micro text-muted-foreground">{t(($) => $.detail.external)}</span>}
  </span>;
}

export function SourceCollaborationDetail({ issueId, commentId, runId, leading, actions }: { issueId: string; commentId?: string; runId?: string; leading?: ReactNode; actions?: ReactNode }) {
  const scope = useCollaborationScope();
  const { t } = useT("collaboration");
  useCollaborationRealtime(scope, issueId);
  const destination: AccountDestination = { view: "participating", issueId, commentId: runId ? null : commentId ?? null, runId };
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="shrink-0 px-4 py-3">
      <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center gap-x-3 gap-y-1">
        {leading}
        <AppLink
          href={accountPath(destination)}
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "max-w-full gap-1.5 px-2 text-muted-foreground first:-ml-2 pointer-coarse:min-h-11",
          )}
        >
          <UsersRound aria-hidden="true" className="size-4" />
          {t(($) => $.source.open)}
          <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </AppLink>
        {actions && <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
    </header>
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-8" data-tab-scroll-root="account-detail">
      {scope ? <CollaborationDetail key={`${scope.apiScope}:${scope.userId}:${issueId}`} scope={scope} destination={destination} /> : <CollaborationQueryState denied error={null} />}
    </div>
  </section>;
}

export function SourceCollaborationActionDialog({ action, close }: { action: SourceCollaborationAction | null; close: () => void }) {
  const scope = useCollaborationScope();
  const { t } = useT("collaboration");
  const [busy, setBusy] = useState(false);
  const dismissWorkflow = useRef<(() => void) | null>(null);
  return <Dialog open={action !== null} onOpenChange={(open) => { if (!open && !busy) { if (dismissWorkflow.current) dismissWorkflow.current(); else close(); } }}>
    <DialogContent showCloseButton={!busy} className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl pointer-coarse:[&_[data-slot=dialog-close]]:min-h-11 pointer-coarse:[&_[data-slot=dialog-close]]:min-w-11" closeLabel={t(($) => $.creation.close)}>
      <div className="shrink-0 space-y-2 pr-24"><DialogTitle>{t(($) => $.workflow.title)}</DialogTitle>
        <DialogDescription>{action?.action === "lifecycle" ? t(($) => $.source.lifecycle) : t(($) => $.source.workflow)}</DialogDescription></div>
      {scope && action && <SourceAction key={`${scope.apiScope}:${scope.userId}:${action.issueId}:${action.action}:${action.status ?? ""}`} scope={scope} action={action} close={close} onBusyChange={setBusy} dismissRef={dismissWorkflow} />}
    </DialogContent>
  </Dialog>;
}

function SourceAction({ scope, action, close, onBusyChange, dismissRef }: { scope: NonNullable<ReturnType<typeof useCollaborationScope>>; action: SourceCollaborationAction; close: () => void; onBusyChange: (busy: boolean) => void; dismissRef: Ref<() => void> }) {
  const { t } = useT("collaboration");
  const query = useCollaborationIssue(scope, action.issueId);
  useCollaborationRealtime(scope, action.issueId);
  if (query.isPending) return <p role="status">{t(($) => $.page.loading)}</p>;
  if (!query.data || isCollaborationDenied(query.error)) return <CollaborationQueryState error={query.error} retry={() => void query.refetch()} />;
  const issue = query.data;
  const allowed = action.action === "lifecycle" ? issue.capabilities.complete || issue.capabilities.cancel || issue.capabilities.reopen : issue.capabilities[action.action === "transfer" ? "transfer" : action.action === "change_status" ? "change_status" : "edit"];
  if (allowed !== true || !issue.write_context) return <p role="alert" className="text-body">{t(($) => $.source.notAllowed)}</p>;
  return <>
    {query.error && <CollaborationQueryState error={query.error} retry={() => void query.refetch()} />}
    <CollaborationWorkflow scope={scope} issue={issue} embedded constrained dismissRef={dismissRef} onDismiss={close} onApplied={() => toast.success(t(($) => $.workflow.success))} onBusyChange={onBusyChange} initialAction={action.action === "lifecycle" ? undefined : action.action} initialStatus={action.status} />
  </>;
}
