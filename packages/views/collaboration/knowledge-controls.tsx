import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { collaborationTextByteLength, type CollaborationKnowledgeCandidateSummary, type CollaborationKnowledgeSource, type KnowledgeSourceSelection } from "@multica/core/collaboration";

export function KnowledgeSelect({ label, value, items, onChange, disabled = false, required = false, invalid = false, triggerClassName }: {
  label: string; value: string; items: { value: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean; required?: boolean; invalid?: boolean; triggerClassName?: string;
}) {
  return <Select items={items} value={value} onValueChange={(next) => { if (next !== null) onChange(next); }} disabled={disabled}>
    <SelectTrigger aria-label={label} aria-required={required || undefined} aria-invalid={invalid || undefined} className={cn("w-full min-w-0 pointer-coarse:min-h-11", triggerClassName)}><SelectValue /></SelectTrigger>
    <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
  </Select>;
}

export function KnowledgeState({ candidate }: { candidate: CollaborationKnowledgeCandidateSummary }) {
  const { t } = useT("collaboration");
  return <span className="text-caption text-muted-foreground">{t(($) => $.knowledge.states[candidate.state])}
    {"usage_status" in candidate && candidate.usage_status === "paused_review" && <> · {t(($) => $.knowledge.pausedReview)}</>}
    {"usage_status" in candidate && candidate.usage_status === "inactive" && candidate.state === "approved" && <> · {t(($) => $.knowledge.inactive)}</>}
    {candidate.availability !== "restricted" && candidate.expires_at && Date.parse(candidate.expires_at) <= Date.now() && <> · {t(($) => $.knowledge.expired)}</>}
  </span>;
}

export function KnowledgeSourceLabel({ source }: { source: KnowledgeSourceSelection | CollaborationKnowledgeSource }) {
  const { t } = useT("collaboration");
  if (source.kind === "delivery") return <span className="[overflow-wrap:anywhere]">{t(($) => $.knowledge.deliverySource, { submission: source.submission_id.slice(0, 8), event: source.accepted_event_seq })}</span>;
  return <span className="[overflow-wrap:anywhere]">{t(($) => $.knowledge[source.kind])} · {source.kind === "run_record" ? source.record_id
    : `${source.kind === "comment" ? `${source.comment_id.slice(0, 8)} · ` : ""}${t(($) => $.knowledge.version, { version: source.version })}`}</span>;
}

/** Inline UTF-8 byte-limit error, shown only on overflow; the field points at `id` through aria-describedby. */
export function KnowledgeByteLimit({ id, value, max }: { id: string; value: string; max: number }) {
  const { t } = useT("collaboration");
  const used = collaborationTextByteLength(value);
  if (used <= max) return null;
  return <p id={id} role="alert" className="text-caption text-destructive">{t(($) => $.knowledge.tooLong, { max, used })}</p>;
}
