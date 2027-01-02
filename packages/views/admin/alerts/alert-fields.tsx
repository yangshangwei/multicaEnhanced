"use client";
import { useState } from "react";
import { adminAlertResolutions, useAdminUsers, type AdminAlertAction, type AdminAlertChange, type AdminScope } from "@multica/core/admin";
import { Input } from "@multica/ui/components/ui/input";
import { Button } from "@multica/ui/components/ui/button";
import { useDebouncedValue } from "../../common/use-debounced-value";
import { TechnicalDetails } from "../technical-details";
import { useT } from "../../i18n";

const utf8 = new TextEncoder();

export function AssigneePicker({ scope, locked, handover = false }: { scope: AdminScope; locked: boolean; handover?: boolean }) {
  const { t } = useT("admin");
  const [text, setText] = useState("");
  const [composing, setComposing] = useState(false);
  const [committed, setCommitted] = useState("");
  const search = useDebouncedValue(committed, 250);
  const [page, setPage] = useState<{ search: string; cursor: string }>();
  const cursor = page?.search === search ? page.cursor : undefined;
  const [selected, setSelected] = useState({ id: handover ? "" : scope.userId, name: t($ => $.alerts.myself) });
  const invalid = text.includes("\0") || utf8.encode(text.trim()).length > 128;
  const waiting = composing || text.trim() !== search;
  const query = useAdminUsers(scope, { role: "responders", status: "active", q: search || undefined, cursor, limit: 50 }, !locked && !invalid && !waiting);
  const pending = waiting || query.isPending;
  const users = invalid || pending || query.isError ? [] : (query.data?.items ?? []).filter(user => !handover || user.id !== scope.userId);
  const next = query.data?.nextCursor;
  return <div className="space-y-3">
    <label className="block space-y-1 text-caption">{t($ => $.alerts.ownerSearch)}
      <Input disabled={locked} value={text} aria-invalid={invalid || undefined}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={event => { setComposing(false); setText(event.currentTarget.value); setPage(undefined); setCommitted(event.currentTarget.value.trim()); }}
        onChange={event => { setPage(undefined); setText(event.target.value); if (!composing) setCommitted(event.target.value.trim()); }} />
    </label>
    <label className="block space-y-1 text-caption">{handover ? t($ => $.operationInbox.recipient) : t($ => $.alerts.assignee)}
      <select name="assignee" disabled={locked} value={selected.id} required={handover} onChange={event => setSelected({ id: event.target.value, name: event.target.selectedOptions[0]!.text })}
        className="h-10 w-full rounded-md border border-input bg-background px-3 text-body">
        <option value="">{handover ? t($ => $.operationInbox.choose) : t($ => $.alerts.unassigned)}</option>
        {selected.id && !users.some(user => user.id === selected.id) && <option value={selected.id}>{selected.name}</option>}
        {users.map(user => <option key={user.id} value={user.id}>{user.name.trim() || t($ => $.identity.unnamed)} · {user.username || user.id.slice(0, 8)}</option>)}
      </select>
    </label>
    {!handover && <p className="text-caption text-muted-foreground">{t($ => $.alerts.ownerHint)}</p>}
    {invalid ? <p role="alert">{t($ => $.filters.errors.tooLong)}</p>
      : pending ? <p role="status">{t($ => $.alerts.searching)}</p>
      : query.isError ? <div role="alert">{t($ => $.observability.error)} <Button type="button" variant="outline" disabled={locked} onClick={() => void query.refetch()}>{t($ => $.state.retry)}</Button></div>
      : query.data?.dataQuality === "partial" ? <p role="status">{t($ => $.observability.quality.partial)}</p>
      : !users.length && <p role="status">{t($ => $.alerts.noMatches)}</p>}
    <div className="flex gap-2">
      <Button type="button" variant="ghost" disabled={locked || !cursor || pending} onClick={() => setPage(undefined)}>{t($ => $.observability.first)}</Button>
      <Button type="button" variant="outline" disabled={locked || pending || invalid || query.isError || !next} onClick={() => { if (next) setPage({ search, cursor: next }); }}>{t($ => $.observability.next)}</Button>
    </div>
  </div>;
}
export function AdminAlertFields({ scope, action, requiresResolution, locked, restored }: { scope: AdminScope; action: AdminAlertAction; requiresResolution: boolean; locked: boolean; restored?: AdminAlertChange }) {
  const { t } = useT("admin");
  const [resolution, setResolution] = useState(restored?.resolutionCode ?? "handled");
  if (action === "acknowledge") return null;
  if (action === "assign") return restored ? <div className="space-y-1 text-body">
    {t($ => $.alerts.assignee)} · {restored?.assigneeId ? restored.assigneeId === scope.userId ? t($ => $.alerts.myself) : t($ => $.identity.missing) : t($ => $.alerts.unassigned)}
    {restored?.assigneeId && <TechnicalDetails fields={[{ label: t($ => $.alerts.assigneeId), value: restored.assigneeId }]} />}
  </div> : <AssigneePicker scope={scope} locked={locked} />;
  if (!requiresResolution) return null;
  return <><label className="space-y-1 text-caption">{t($ => $.alerts.resolution)}<select name="resolution" value={resolution} disabled={locked} onChange={event => { const value = adminAlertResolutions.find(value => value === event.target.value); if (value) setResolution(value); }} className="h-10 w-full rounded-md border border-input bg-background px-3 text-body">{adminAlertResolutions.map(value => <option key={value} value={value}>{t($ => $.alerts.resolutions[value])}</option>)}</select></label>{resolution === "retry_succeeded" && <label className="space-y-1 text-caption">{t($ => $.alerts.relatedTask)}<Input name="relatedTask" required readOnly={locked} defaultValue={restored?.relatedTaskId ?? ""} /></label>}</>;
}
