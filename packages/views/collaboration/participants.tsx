import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, MoreHorizontal, RefreshCw, ShieldCheck, UserRoundPlus, Users, X } from "lucide-react";
import { collaborationKeys, collaborationParticipantsOptions, deriveCollaborationDetailState, isCollaborationDenied, isCollaborationScopeCurrent, prepareCollaborationParticipantRemoval,
  type CollaborationDraft, type CollaborationIssue, type CollaborationScope } from "@multica/core/collaboration";
import { Avatar, AvatarFallback, AvatarImage } from "@multica/ui/components/ui/avatar";
import { Button } from "@multica/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTitle } from "@multica/ui/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@multica/ui/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@multica/ui/components/ui/dropdown-menu";
import { usePopupVisibility } from "@multica/ui/components/ui/popup-visibility";
import { useIsMobile } from "@multica/ui/hooks/use-mobile";
import { useT } from "../i18n";
import { CollaborationQueryState } from "./query-state";

export interface ParticipantRemovalSelection {
  name: string;
  handler: boolean;
  draft: CollaborationDraft;
  opener: HTMLElement | null;
}

type Handoff = { kind: "invite" } | { kind: "remove"; selection: ParticipantRemovalSelection };

export function CollaborationParticipants({ scope, issue, locked, embedded = false, onInvite, onRemove }: {
  scope: CollaborationScope; issue: CollaborationIssue; locked: boolean; embedded?: boolean;
  onInvite?: (opener: HTMLElement | null) => void;
  onRemove?: (selection: ParticipantRemovalSelection) => void;
}) {
  const { t } = useT("collaboration");
  const client = useQueryClient();
  const contentId = useId();
  const snapshotId = useId();
  const permissionsId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const visible = usePopupVisibility();
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [openedMobile, setOpenedMobile] = useState(mobile);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const handoff = useRef<Handoff | null>(null);
  const suppressReturn = useRef(false);
  const canRead = issue.capabilities.read === true && isCollaborationScopeCurrent(scope);
  const query = useQuery({ ...collaborationParticipantsOptions(client, scope, issue.id), enabled: open && visible && canRead });
  const readable = canRead && !isCollaborationDenied(query.error);
  const expanded = open && readable && visible && openedMobile === mobile;
  const current = query.data?.collaboration_revision === issue.collaboration_revision;
  const snapshot = readable && query.isSuccess && !query.isFetching && current ? query.data : undefined;
  const canRemove = onRemove !== undefined && issue.capabilities.remove_participants === true && issue.write_context != null && issue.creator.user_id.toLowerCase() === scope.userId.toLowerCase();
  const manageable = snapshot !== undefined && !locked;
  const state = deriveCollaborationDetailState(issue, scope.userId);
  const available = new Set([state.primary, ...state.secondary]);
  const permissions = [
    issue.capabilities.read === true && t(($) => $.participants.view),
    issue.capabilities.comment === true && t(($) => $.participants.discuss),
    available.has("edit") && t(($) => $.workflow.edit),
    available.has("return_information") && t(($) => $.workflow.returnInformation),
    available.has("submit_acceptance") && t(($) => $.delivery.submit),
    state.canAccept && t(($) => $.delivery.accept),
    state.canSelfComplete && t(($) => $.delivery.selfComplete),
  ].filter(Boolean).join(" · ");

  useLayoutEffect(() => {
    if (!readable || !visible || openedMobile !== mobile) {
      handoff.current = null;
      suppressReturn.current = false;
      if (open && readable && visible) trigger.current?.focus({ preventScroll: true });
      setOpen(false);
    }
  }, [readable, visible, openedMobile, mobile, open]);

  function completeHandoff() {
    const pending = handoff.current;
    handoff.current = null;
    const allowed = pending && readable && visible && !locked && openedMobile === mobile &&
      (pending.kind === "invite" ? onInvite !== undefined : canRemove);
    if (!allowed) { suppressReturn.current = false; return; }
    if (pending.kind === "invite") onInvite?.(trigger.current);
    else onRemove?.(pending.selection);
  }
  function closeRoster() {
    setOpen(false);
    if (embedded) completeHandoff();
  }
  function closed(value: boolean) {
    if (!value) completeHandoff();
  }
  const finalFocus = () => suppressReturn.current || !readable || !visible ? false : trigger.current;
  const refresh = () => { void client.invalidateQueries({ queryKey: collaborationKeys.issue(scope, issue.id) }); };
  const rows = readable ? [...(query.data?.participants ?? [])].sort((a, b) => {
    const rank = (userId: string) => userId.toLowerCase() === issue.handler.user_id.toLowerCase() ? 0 : userId.toLowerCase() === issue.creator.user_id.toLowerCase() ? 1 : 2;
    return rank(a.user_id) - rank(b.user_id);
  }) : [];
  const title = t(($) => $.participants.title);
  const titleContent = <>{title}{snapshot && <span aria-hidden className="ml-2 font-normal text-muted-foreground">{snapshot.participants.length}</span>}</>;
  const controls = <div className="flex shrink-0 items-center gap-1">
    <Button type="button" size="icon-sm" variant="ghost" aria-label={t(($) => $.page.refresh)} className="pointer-coarse:size-11" disabled={query.isFetching || locked} onClick={refresh}><RefreshCw aria-hidden className="size-4" /></Button>
    <Button type="button" size="icon-sm" variant="ghost" aria-label={t(($) => $.participants.close)} className="pointer-coarse:size-11" onClick={() => { suppressReturn.current = false; handoff.current = null; setOpen(false); }}><X aria-hidden className="size-4" /></Button>
  </div>;
  const body = <>
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-2" data-participants-scroll>
      {query.isPending && <p role="status" className="text-body text-muted-foreground">{t(($) => $.page.loading)}</p>}
      {query.isFetching && query.data && <p role="status" className="text-body text-muted-foreground">{t(($) => $.participants.refreshing)}</p>}
      {query.error && <CollaborationQueryState error={query.error} retry={refresh} />}
      {query.data && !query.isFetching && (query.error || !current) && <p role="status" className="text-body text-muted-foreground">{t(($) => $.participants.previous)}</p>}
      {query.isSuccess && rows.length === 0 && <p className="text-body text-muted-foreground">{t(($) => $.participants.empty)}</p>}
      <ul aria-label={title} className="space-y-1">{rows.map((participant) => {
        const creator = participant.user_id.toLowerCase() === issue.creator.user_id.toLowerCase();
        const handler = participant.user_id.toLowerCase() === issue.handler.user_id.toLowerCase();
        const self = participant.user_id.toLowerCase() === scope.userId.toLowerCase();
        return <li key={participant.user_id} data-participant-id={participant.user_id} className="flex min-w-0 items-start gap-3 py-3">
          <Avatar aria-hidden className="size-9 shrink-0"><AvatarImage src={participant.avatar_url || undefined} /><AvatarFallback>{participant.name.slice(0, 1)}</AvatarFallback></Avatar>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-body font-medium [overflow-wrap:anywhere]">{participant.name}{self && <span className="ml-2 text-caption font-normal text-muted-foreground">{t(($) => $.participants.you)}</span>}</p>
            <div className="flex flex-wrap gap-x-2 gap-y-1 text-caption text-muted-foreground">
              {creator && <span>{t(($) => $.participants.creator)}</span>}{handler && <span>{t(($) => $.participants.handler)}</span>}
              {!creator && !handler && <span>{t(($) => $.participants.participant)}</span>}
              {participant.external && <span>{t(($) => $.detail.external)}</span>}
              {participant.account_active !== true && <span>{t(($) => $.participants.accountUnavailable)}</span>}
            </div>
          </div>
          {canRemove && !self && !creator && <DropdownMenu onOpenChangeComplete={(value) => { if (!value && handoff.current?.kind === "remove") closeRoster(); }}>
            <DropdownMenuTrigger disabled={!manageable} render={<Button type="button" variant="ghost" size="icon-sm" className="shrink-0 pointer-coarse:size-11" aria-label={t(($) => $.participants.actions, { name: participant.name })} />}><MoreHorizontal aria-hidden className="size-4" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" style={{ WebkitAppRegion: "no-drag" } as CSSProperties} finalFocus={() => suppressReturn.current ? false : undefined} className="max-w-[calc(100vw-2rem)] motion-reduce:animate-none! motion-reduce:transition-none!">
              <DropdownMenuItem variant="destructive" disabled={!manageable} className="whitespace-normal pointer-coarse:min-h-11 [overflow-wrap:anywhere]" onClick={() => {
                if (!manageable || !query.data) return;
                suppressReturn.current = true;
                handoff.current = { kind: "remove", selection: { name: participant.name, handler, opener: trigger.current,
                  draft: prepareCollaborationParticipantRemoval(scope, issue, crypto.randomUUID(), query.data, participant.user_id) } };
              }}>{t(($) => $.participants.remove, { name: participant.name })}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>}
        </li>;
      })}</ul>
    </div>
    <div className="shrink-0 space-y-3 border-t border-surface-border px-4 py-3">
      <Button type="button" variant="ghost" className="w-full justify-start whitespace-normal pointer-coarse:min-h-11" aria-expanded={permissionsOpen} aria-controls={permissionsId} onClick={() => setPermissionsOpen(!permissionsOpen)}>
        <ShieldCheck aria-hidden className="size-4 shrink-0" />{t(($) => $.participants.keyPermissions)}<ChevronDown aria-hidden className={`ml-auto size-4 shrink-0 ${permissionsOpen ? "rotate-180" : ""}`} />
      </Button>
      <p id={permissionsId} role="region" aria-label={t(($) => $.participants.keyPermissions)} hidden={!permissionsOpen} className="text-caption text-muted-foreground [overflow-wrap:anywhere]">{permissions}</p>
      {onInvite && <Button type="button" variant="outline" className="h-auto min-h-9 w-full whitespace-normal py-2 pointer-coarse:min-h-11" disabled={!manageable} onClick={() => { suppressReturn.current = true; handoff.current = { kind: "invite" }; closeRoster(); }}><UserRoundPlus aria-hidden className="size-4" />{t(($) => $.workflow.invite)}</Button>}
    </div>
  </>;
  if (!readable) return null;
  return <>
    <Button ref={trigger} type="button" variant="ghost" style={{ WebkitAppRegion: "no-drag" } as CSSProperties} aria-label={title} aria-haspopup={embedded ? undefined : "dialog"} aria-expanded={expanded} aria-controls={expanded ? contentId : undefined} aria-describedby={snapshot ? snapshotId : undefined}
      className={`h-auto min-h-7 max-w-full gap-1.5 whitespace-normal px-2 py-0.5 text-caption text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 ${expanded ? "bg-accent font-medium text-foreground ring-1 ring-surface-border" : ""}`} disabled={locked}
      onClick={() => { suppressReturn.current = false; handoff.current = null; setOpenedMobile(mobile); setOpen(!expanded); }}>
      <span aria-hidden className="flex w-9 shrink-0 items-center justify-center">
        {snapshot && snapshot.participants.length > 0
          ? <span className="flex -space-x-1.5">{snapshot.participants.slice(0, 2).map(participant => <Avatar key={participant.user_id} className="size-5 ring-2 ring-background"><AvatarImage src={participant.avatar_url || undefined} /><AvatarFallback>{participant.name.slice(0, 1)}</AvatarFallback></Avatar>)}</span>
          : <Users className="size-3.5 shrink-0" />}
      </span>
      <span>{title}</span><span aria-hidden className="w-9 shrink-0 text-center text-caption tabular-nums text-muted-foreground">{snapshot?.participants.length ?? ""}</span><ChevronDown aria-hidden className={`size-3.5 shrink-0 ${expanded ? "rotate-180" : ""}`} />
    </Button>
    {snapshot && <span id={snapshotId} className="sr-only">{t(($) => $.participants.snapshot, { count: snapshot.participants.length })}</span>}
    {embedded ? expanded && <div id={contentId} className="flex max-h-[min(32.5rem,65dvh)] min-h-0 flex-col overflow-hidden rounded-lg border border-surface-border" style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3"><h3 className="text-body font-medium">{titleContent}</h3>{controls}</div>{body}
    </div> : mobile ? <Sheet open={expanded} onOpenChange={setOpen} onOpenChangeComplete={closed}>
      <SheetContent id={contentId} side="bottom" showCloseButton={false} showMaximizeButton={false} aria-describedby={undefined} initialFocus={() => heading.current} finalFocus={finalFocus} style={{ WebkitAppRegion: "no-drag" } as CSSProperties} className="max-h-[80dvh] gap-0 overflow-hidden rounded-t-xl pb-[env(safe-area-inset-bottom)] motion-reduce:animate-none! motion-reduce:transition-none!">
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3"><SheetTitle ref={heading} tabIndex={-1} className="outline-none">{titleContent}</SheetTitle>{controls}</div>{body}
      </SheetContent>
    </Sheet> : <Popover open={expanded} onOpenChange={(value, details) => {
      // This external anchor owns its toggle. Let its click close the roster
      // once instead of outside-press closing first and the click reopening it.
      if (!value && details.reason === "outside-press" && details.event.target instanceof Node && trigger.current?.contains(details.event.target)) {
        details.cancel();
        return;
      }
      setOpen(value);
    }} onOpenChangeComplete={closed}>
      <PopoverContent id={contentId} anchor={trigger} align="end" sideOffset={8} aria-describedby={undefined} initialFocus={() => heading.current} finalFocus={finalFocus} style={{ WebkitAppRegion: "no-drag" } as CSSProperties} className="max-h-[min(32.5rem,var(--available-height))] w-[25rem] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0 motion-reduce:animate-none! motion-reduce:transition-none!">
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3"><PopoverTitle ref={heading} tabIndex={-1} className="outline-none">{titleContent}</PopoverTitle>{controls}</div>{body}
      </PopoverContent>
    </Popover>}
  </>;
}
