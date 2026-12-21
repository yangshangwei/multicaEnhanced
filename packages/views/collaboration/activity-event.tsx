import type { CollaborationActivityEntry } from "@multica/core/collaboration";
import { accountPath, clearAccountTargetAnchors, type AccountDestination } from "@multica/core/paths";
import { Avatar, AvatarFallback, AvatarImage } from "@multica/ui/components/ui/avatar";
import { cn } from "@multica/ui/lib/utils";
import { ArrowRight, ArrowUpRight, ArrowRightLeft, Check, CircleDot, CircleHelp, CornerUpLeft, FilePenLine, GitBranch, History, MessageSquare, MessageSquareCheck, RotateCcw, Send, Smile, UserRound, X, type LucideIcon } from "lucide-react";
import { useT } from "../i18n";
import { StatusIcon } from "../issues/components/status-icon";
import { AppLink } from "../navigation";
import { RichContent } from "../rich-content";
import { useCollaborationLabels } from "./labels";
import { useCollaborationStageLabels } from "./stage-labels";

const eventIcons: Partial<Record<CollaborationActivityEntry["kind"], LucideIcon>> = {
  created: CircleDot, transferred: ArrowRightLeft, information_requested: CircleHelp, information_returned: CornerUpLeft,
  information_repaired: RotateCcw, acceptance_submitted: Send, status_changed: CircleDot, completed: Check, cancelled: X,
  reopened: RotateCcw, issue_edited: FilePenLine, iteration_changed: GitBranch, participant_added: UserRound,
  participant_removed: UserRound, participant_left: UserRound, comment_created: MessageSquare, comment_edited: MessageSquare,
  comment_deleted: MessageSquare, discussion_comment_resolve: MessageSquareCheck, discussion_comment_unresolve: MessageSquare,
  discussion_comment_add_reaction: Smile, discussion_comment_remove_reaction: Smile, discussion_issue_add_reaction: Smile,
  discussion_issue_remove_reaction: Smile,
};

function statusTone(status: string | null): string {
  switch (status) {
    case "done": return "bg-success/10 text-success-foreground";
    case "in_review": return "bg-warning/10 text-warning-foreground";
    case "in_progress": return "bg-info/10 text-info-foreground";
    case "blocked": return "bg-destructive/10 text-destructive-foreground";
    default: return "bg-muted text-muted-foreground";
  }
}

function HandoffAccount({ account }: { account: NonNullable<CollaborationActivityEntry["handoff"]>["from"] }) {
  const { t } = useT("collaboration");
  const name = account?.name || t(($) => $.detail.unknownAuthor);
  return <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
    <Avatar aria-hidden="true" className="size-5 shrink-0"><AvatarImage src={account?.avatar_url || undefined} alt="" /><AvatarFallback>{name.slice(0, 1)}</AvatarFallback></Avatar>
    <span className="[overflow-wrap:anywhere]">{name}</span>
  </span>;
}

export function CollaborationActivityEvent({ item, time, fullTime, destination }: {
  item: CollaborationActivityEntry; time: string | null; fullTime: string | null; destination: AccountDestination;
}) {
  const { t } = useT("collaboration");
  const labels = useCollaborationLabels();
  const stageLabels = useCollaborationStageLabels();
  const Icon = eventIcons[item.kind] ?? History;
  const tone = item.kind === "completed" ? "bg-success/10 text-success-foreground"
    : item.kind === "information_requested" ? "bg-warning/10 text-warning-foreground"
      : item.handoff ? "bg-info/10 text-info-foreground" : "bg-muted text-muted-foreground";

  return <li data-activity-id={item.id} className="group/activity-event relative min-w-0 pb-6 pl-9 last:pb-0 @md/activity:pl-28">
    <div aria-hidden="true" className="absolute inset-y-0 left-0 w-6 @md/activity:left-20">
      <span className="absolute bottom-0 left-3 top-7 border-l border-surface-border group-last/activity-event:hidden" />
      <span className={cn("relative flex size-6 items-center justify-center rounded-full", tone)}><Icon className="size-3.5" /></span>
    </div>
    <article className="min-w-0 space-y-2 text-body [overflow-wrap:anywhere]">
      {time && fullTime ? <time dateTime={item.created_at} title={fullTime} className="block text-caption tabular-nums text-muted-foreground @md/activity:absolute @md/activity:left-0 @md/activity:top-1 @md/activity:w-16 @md/activity:text-right">
        <span aria-hidden="true">{time}</span><span className="sr-only">{fullTime}</span>
      </time> : <span className="text-caption text-muted-foreground">{t(($) => $.activity.unknownTime)}</span>}
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">{item.actor?.name || t(($) => $.detail.unknownAuthor)}</span>
        <span className={cn("text-muted-foreground", item.kind === "completed" && "font-medium text-success-foreground")}>{t(($) => $.activity.kinds[item.kind])}</span>
        {item.details_available && item.emoji && <span>{item.emoji}</span>}
        {item.comment_id && <AppLink className="inline-flex min-h-6 max-w-full items-center gap-1 rounded-sm text-caption text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11 @md/activity:ml-auto" href={accountPath({ ...clearAccountTargetAnchors(destination), commentId: item.comment_id })}>
          {t(($) => $.activity.openComment)}<ArrowUpRight aria-hidden="true" className="size-3 shrink-0" />
        </AppLink>}
      </div>
      {!item.details_available && <p className="text-caption text-muted-foreground">{t(($) => $.activity.detailsUnavailable)}</p>}
      {item.details_available && item.stage && <dl className="space-y-2 text-caption">{Object.entries(item.stage).map(([field, value]) => value !== null && <div key={field}>
        <dt className="text-muted-foreground">{t(($) => $.activity.stageFields[field as keyof typeof $.activity.stageFields])}</dt>
        <dd>{field === "current" ? stageLabels.stage(value) : field === "step" ? stageLabels.codeStep(value) : value}</dd>
      </div>)}</dl>}
      {item.details_available && item.kind === "iteration_changed" && item.note && <p className="whitespace-pre-wrap">{item.note}</p>}
      {item.details_available && item.information_repair && <dl className="space-y-2 text-label">
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.information.history.previousStatus)}</dt><dd>{labels.status(item.information_repair.previous_status)}</dd></div>
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.information.history.restoredStatus)}</dt><dd>{labels.status(item.information_repair.restored_status)}</dd></div>
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.information.history.to)}</dt><dd className="select-text">{item.information_repair.target_user_id}</dd></div>
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.information.history.recordId)}</dt><dd className="select-text">{item.information_repair.handoff_id}</dd></div>
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.information.repair.basis)}</dt><dd>{item.information_repair.basis.kind === "human_selected" ? t(($) => $.information.repair.humanBasis)
          : item.information_repair.basis.kind === "historical_information" ? t(($) => $.information.repair.historicalBasis, { status: labels.status(item.information_repair.restored_status) }) : t(($) => $.information.repair.pendingBasis)}</dd></div>
      </dl>}
      {item.handoff ? <div className="space-y-2 text-label">
        <p className="flex min-w-0 flex-wrap items-center gap-2"><HandoffAccount account={item.handoff.from} /><ArrowRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /><span className="sr-only">{t(($) => $.activity.handoffTo)}</span><HandoffAccount account={item.handoff.to} /></p>
        {item.handoff.note && <div className="min-w-0 rounded-md bg-muted px-3 py-2 text-body [&_p]:my-0"><RichContent resourcePolicy="restricted" content={item.handoff.note} /></div>}
      </div> : item.target && <p className="text-label">{item.target.name}</p>}
      {item.changes.length > 0 && <dl className="space-y-3">{item.changes.map((change) => <div key={change.field} className="min-w-0 space-y-1.5">
        <dt className={change.field === "status" ? "sr-only" : "text-caption font-medium"}>{t(($) => $.activity.fields[change.field])}</dt>
        <dd className={change.field === "status" ? "flex min-w-0 flex-wrap items-center gap-2" : "grid min-w-0 gap-3 text-body @lg/activity:grid-cols-2"}>
          {(["before", "after"] as const).map((side) => change.field === "status" ? <span key={side} className="contents">
            {side === "after" && <ArrowRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
            <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5 rounded px-2 py-1 text-caption", statusTone(change[side]))}>
              <span className="sr-only">{t(($) => $.activity[side])}{": "}</span>
              {change[side] && <span aria-hidden="true"><StatusIcon status={change[side]} inheritColor className="size-3" /></span>}
              <span className="[overflow-wrap:anywhere]">{change[side] ? labels.status(change[side]) : t(($) => $.activity.cleared)}</span>
            </span>
          </span> : <div key={side} className="min-w-0 space-y-1">
            <p className="text-caption text-muted-foreground">{t(($) => $.activity[side])}</p>
            {change[side] === null || change[side] === "" ? <p className="text-muted-foreground">{t(($) => $.activity.cleared)}</p>
              : change.field === "description" ? <RichContent resourcePolicy="restricted" content={change[side]} /> : <p className="whitespace-pre-wrap">{change[side]}</p>}
          </div>)}
        </dd>
      </div>)}</dl>}
    </article>
  </li>;
}
