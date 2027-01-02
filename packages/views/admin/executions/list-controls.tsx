"use client";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { adminInstantInput, adminReturnHref, executionSources, executionStatuses, normalizeAdminFilters } from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import { AdminFilterSummary } from "../filter-summary";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { AdminTimezoneOptions, adminFilterInputProps, adminSelectClass, useAdminFilterFeedback } from "../filter-feedback";
/** Section tabs reach the 44px touch target on narrow and coarse-pointer layouts. */
export const adminTabClass = "inline-flex items-center text-body aria-[current=page]:font-semibold max-md:min-h-11 pointer-coarse:min-h-11";
/**
 * Row and metric links keep their text layout for fine pointers and reach 44px on narrow or
 * coarse-pointer layouts. Padding rather than flex keeps long names wrapping; inline links also
 * need `inline-block` so the size applies.
 */
export const adminTouchLinkClass = "max-md:min-h-11 max-md:min-w-11 max-md:py-3 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:py-3";
export function RelatedObjectBackLink({ directory }: { directory: "/admin/tasks" | "/admin/issues" | "/admin/installations" | "/admin/agents" | "/admin/alerts" }) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const href = adminReturnHref(nav.searchParams, directory);
  const path = href.split("?")[0]!;
  if (nav.pathname === directory && path === directory) return null;
  const label = path === "/admin/operations" ? t($ => $.operationInbox.back)
    : path === "/admin/agents" ? t($ => $.agents.back)
    : path.startsWith("/admin/agents/") ? t($ => $.agents.backDetail)
    : path === "/admin/alert-deliveries" ? t($ => $.deliveries.back)
    : path.startsWith("/admin/alerts/") ? t($ => $.executions.back_alert)
    : path === "/admin/installations/unassociated" ? t($ => $.executions.back_legacy)
    : path.startsWith("/admin/installations/") ? t($ => $.executions.back_installation)
    : path === "/admin/installations" ? t($ => $.installations.back)
    : path.startsWith("/admin/users/") ? t($ => $.executions.back_user)
    : path === "/admin/workspaces" ? t($ => $.executions.back_workspace)
    : path === "/admin/issues" ? t($ => $.executions.back_issues)
    : path.startsWith("/admin/tasks/") ? t($ => $.executions.back_execution)
    : t($ => $.executions.back);
  return <AppLink className="inline-flex min-h-11 items-center text-body text-muted-foreground underline underline-offset-4" href={href}>{label}</AppLink>;
}

type IssueStatusOption = { value: string; label: string };
function IssueStatusFilter({ initial, options, feedback }: { initial: string; options: IssueStatusOption[]; feedback: ReturnType<typeof useAdminFilterFeedback> }) {
  const { t } = useT("admin");
  const custom = !!initial && !options.some(status => status.value === initial);
  const [other, setOther] = useState(custom);
  return <>
    <select id="admin-status" name={other ? undefined : "status"} defaultValue={custom ? "other" : initial}
      onChange={event => setOther(event.target.value === "other")} className={adminSelectClass}>
      <option value="">{t($ => $.executions.all)}</option>
      {options.map(status => <option key={status.value} value={status.value}>{status.label}</option>)}
      <option value="other">{t($ => $.executions.custom_status)}</option>
    </select>
    {other && <><Input name="status" aria-label={t($ => $.executions.custom_status)} defaultValue={custom ? initial : ""} {...feedback.fieldProps("status")} />{feedback.message("status")}</>}
  </>;
}

export function AdminExecutionFilters({ issueStatuses }: { issueStatuses?: IssueStatusOption[] }) {
  const issues = !!issueStatuses;
  const { t } = useT("admin");
  const nav = useNavigation();
  const feedback = useAdminFilterFeedback(nav.searchParams);
  const zones = useId();
  const params = nav.searchParams;
  const triage = (["long_queue", "long_run", "consecutive"] as const).map(value => ({ value, label: t($ => $.workbench[value]) }));
  const finished = !issues && params.get("time_basis") === "finished";
  const back = adminReturnHref(params, nav.pathname);
  function push(next: URLSearchParams) {
    if (back !== nav.pathname) next.set("return_to", back);
    nav.push(`${nav.pathname}${next.size ? `?${next}` : ""}`);
  }
  const textFields: [string, string][] = [
    ["workspace_id", t($ => $.executions.workspace)],
    ["issue_id", t($ => $.executions.issue)],
    ["time_from", finished ? t($ => $.executions.finished_from) : t($ => $.executions.from)],
    ["time_to", finished ? t($ => $.executions.finished_to) : t($ => $.executions.to)],
    ["timezone", t($ => $.executions.timezone)],
  ];
  if (!issues) textFields.push(
    ["task_id", t($ => $.executions.id)],
    ["agent_id", t($ => $.workbench.agent)],
    ["runtime_id", t($ => $.executions.runtime)],
    ["user_id", t($ => $.executions.user)],
    ["installation_id", t($ => $.executions.installation)],
    ["model", t($ => $.executions.model)],
  );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = normalizeAdminFilters(new FormData(event.currentTarget));
    // The native controls show whole seconds. Keep the server's full bounds
    // when a drilldown is refined without changing the displayed times.
    for (const name of ["time_from", "time_to"]) {
      const prior = params.get(name);
      if (prior && next.get(name) === `${adminInstantInput(prior)}Z`) next.set(name, prior);
    }
    const problem = next.get("problem");
    if (problem === "long_queue" || problem === "long_run") {
      next.delete("time_from");
      next.delete("time_to");
      next.set("status", problem === "long_queue" ? "queued" : "running");
      next.set("state_scope", "current");
      next.set("time_basis", "created");
    } else if (problem === "consecutive") {
      next.set("time_basis", "finished");
      next.set("status", "failed");
    }
    const code = params.get("failure_code");
    if (!issues && code && next.get("status") === "failed") next.set("failure_code", code);
    if (!feedback.validate(next, event.currentTarget)) return;
    if (!issues && !problem) {
      const basis = params.get("time_basis");
      if (basis === "created" || basis === "finished") next.set("time_basis", basis);
      if (params.get("state_scope") === "current" && basis !== "finished" &&
          ["queued", "preparing", "deferred", "dispatched", "running", "waiting_local_directory"].includes(next.get("status") ?? "") &&
          !next.has("time_from") && !next.has("time_to")) next.set("state_scope", "current");
    }
    push(next);
  }
  return <form key={params.toString()} noValidate onSubmit={submit} onReset={() => { feedback.reset(); push(new URLSearchParams()); }} className="space-y-4">
    {!issues && (params.get("time_basis") === "finished" || params.get("state_scope") === "current") && <p className="text-caption text-muted-foreground">{params.get("time_basis") === "finished" ? t($ => $.observability.finished) : t($ => $.observability.live)}</p>}
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-48 flex-1 space-y-1.5">
        <Label htmlFor="admin-search">{issues ? t($ => $.executions.issue_search) : t($ => $.executions.search)}</Label>
        <Input id="admin-search" name="q" maxLength={128} defaultValue={params.get("q") ?? ""} {...feedback.fieldProps("q")} />
        {feedback.message("q")}
      </div>
      <div className="min-w-36 space-y-1.5">
        <Label htmlFor="admin-status">{t($ => $.executions.status)}</Label>{issues ? <IssueStatusFilter options={issueStatuses} initial={params.get("status") ?? ""} feedback={feedback} /> : <select id="admin-status" name="status" defaultValue={params.get("status") ?? ""} className={adminSelectClass}>
          <option value="">{t($ => $.executions.all)}</option>{executionStatuses.filter(s => s !== "unknown").map(s => <option key={s} value={s}>{t($ => $.executions.statuses[s])}</option>)}</select>}</div>
      {!issues && <div className="min-w-40 space-y-1.5">
        <Label htmlFor="admin-source">{t($ => $.executions.source)}</Label>
        <select id="admin-source" name="source" defaultValue={params.get("source") ?? ""} className={adminSelectClass}>
          <option value="">{t($ => $.executions.all)}</option>{executionSources.map(s => <option key={s} value={s}>{t($ => $.executions.sources[s])}</option>)}</select>
      </div>}
      {!issues && <div className="min-w-40 space-y-1.5">
        <Label htmlFor="admin-triage">{t($ => $.workbench.triage)}</Label>
        <select id="admin-triage" name="problem" defaultValue={params.get("problem") ?? ""} className={adminSelectClass}>
          <option value="">{t($ => $.executions.all)}</option>
          {triage.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </div>}
      <Button type="submit">{t($ => $.executions.apply)}</Button>
      <Button type="reset" variant="ghost">{t($ => $.executions.reset)}</Button>
    </div>
    <details className="text-body">
      <summary className="w-fit cursor-pointer text-muted-foreground">{t($ => $.executions.filters)}</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{textFields.map(([name, label]) => <div key={name} className="min-w-0 space-y-1.5">
        <Label htmlFor={`filter-${name}`}>{label}</Label>
        <Input id={`filter-${name}`} name={name} {...adminFilterInputProps(name, params, zones)} {...feedback.fieldProps(name)} />
        {feedback.message(name)}
      </div>)}</div>
      <p className="mt-2 max-w-prose text-caption text-muted-foreground">{t($ => $.filters.rangeHint, { days: 31 })}</p>
      {feedback.showZones && <AdminTimezoneOptions id={zones} />}
    </details>
    <AdminFilterSummary params={params} fields={[
      { name: "q", label: issues ? t($ => $.executions.issue_search) : t($ => $.executions.search) },
      { name: "status", label: t($ => $.executions.status), options: issueStatuses ?? executionStatuses.map(value => ({ value, label: t($ => $.executions.statuses[value]) })) },
      ...(!issues ? [{ name: "problem", label: t($ => $.workbench.triage), options: triage },
        { name: "failure_code", label: t($ => $.executions.failure_reason) }, { name: "source", label: t($ => $.executions.source), options: executionSources.map(value => ({ value, label: t($ => $.executions.sources[value]) })) }] : []),
      ...textFields.map(([name, label]) => ({ name, label })),
    ]} />
  </form>;
}
export function AdminExecutionTabs() {
  const { t } = useT("admin");
  const nav = useNavigation();
  const shared = new URLSearchParams();
  for (const key of ["timezone", "workspace_id", "issue_id", "time_from", "time_to"]) {
    const value = nav.searchParams.get(key);
    if (value) shared.set(key, value);
  }
  const suffix = shared.size ? `?${shared}` : "";
  return <nav aria-label={t($ => $.executions.title)} className="flex gap-5 border-b border-surface-border pb-3">
    <AppLink href={`/admin/tasks${suffix}`} aria-current={nav.pathname.startsWith("/admin/tasks") ? "page" : undefined} className={adminTabClass}>{t($ => $.executions.executions)}</AppLink>
    <AppLink href={`/admin/issues${suffix}`} aria-current={nav.pathname === "/admin/issues" ? "page" : undefined} className={adminTabClass}>{t($ => $.executions.issues)}</AppLink>
  </nav>;
}
export function AdminListState({ loading, error, empty, issues = false, retry, children }: {
  loading: boolean;
  error: boolean;
  empty: boolean;
  issues?: boolean;
  retry: () => void;
  children: ReactNode;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  if (error)
    return <section role="alert" className="space-y-3 py-8">
      <h2 className="text-title font-semibold">{t($ => $.executions.unavailable)}</h2>
      <p className="text-body text-muted-foreground">{t($ => $.executions.unavailable_hint)}</p>
      <Button variant="outline" onClick={retry}>{t($ => $.executions.retry)}</Button>
    </section>;
  if (loading)
    return <p role="status" className="py-8 text-body text-muted-foreground">{t($ => $.executions.loading)}</p>;
  if (empty)
    return <div className="space-y-2 py-10">
      <p className="text-body font-medium">{nav.searchParams.size ? t($ => $.executions.filtered_empty) : issues ? t($ => $.executions.issue_empty) : t($ => $.executions.empty)}</p>
      <p className="text-body text-muted-foreground">{t($ => $.executions.empty_hint)}</p>
    </div>;
  return children;
}
/** Pagination only; a dataset-specific caveat comes from the caller. */
export function AdminListPagination({ cursor, asOf, refresh, params: suppliedParams, notice }: {
  cursor: string | null;
  asOf: string;
  refresh: () => void;
  params?: URLSearchParams;
  notice?: ReactNode;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const activeParams = suppliedParams ?? nav.searchParams;
  function move(next: string | null) {
    const params = new URLSearchParams(activeParams);
    params.delete("cursor");
    if (next)
      params.set("cursor", next);
    nav.push(`${nav.pathname}${params.size ? `?${params}` : ""}`);
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-caption text-muted-foreground">{t($ => $.executions.as_of)} <time dateTime={asOf}>{formatAdminTime(asOf, activeParams.get("timezone") ?? "UTC")}</time>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => {
          if (activeParams.has("cursor"))
            move(null);
          else
            refresh();
        }}>{t($ => $.executions.refresh)}</Button>
        <Button variant="outline" disabled={!activeParams.has("cursor")} onClick={() => move(null)}>{t($ => $.executions.first)}</Button>
        <Button variant="outline" disabled={!cursor} onClick={() => move(cursor)}>{t($ => $.executions.next)}</Button>
      </div>
    </div>
    {notice && <p className="max-w-3xl text-caption text-muted-foreground">{notice}</p>}
  </div>;
}
// A list typically formats every row in one zone. Keep only that formatter,
// never an unbounded cache of user-provided time zones.
let lastFormat: { zone: string; formatter: Intl.DateTimeFormat } | undefined;

/** Every administrative timestamp names its display zone, so list and detail values stay comparable. */
export function formatAdminTime(value: string, timezone = "UTC") {
  try {
    if (lastFormat?.zone !== timezone) {
      lastFormat = { zone: timezone, formatter: new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium", timeStyle: "short", timeZone: timezone
      }) };
    }
    const text = lastFormat.formatter.format(new Date(value));
    return `${text} ${timezone}`;
  }
  catch {
    return value;
  }
}
