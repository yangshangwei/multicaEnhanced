"use client";
import type { ReactNode } from "react";
import type { AdminInstallationAxis } from "@multica/core/admin";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { adminTabClass, formatAdminTime } from "../executions/list-controls";
import styles from "../admin-visual.module.css";
export function InstallationAxis({ axis }: {
  axis: AdminInstallationAxis;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  let tone = styles.statusNeutral;
  if (axis.freshness === "fresh") {
    switch (axis.state) {
      case "active":
      case "reachable":
      case "ready": tone = styles.statusSuccess; break;
      case "unreachable":
      case "environment_unavailable":
      case "no_permission": tone = styles.statusDanger; break;
      case "inactive":
      case "stopped": tone = styles.statusWarning; break;
      default: break;
    }
  }
  return <div className="space-y-1">
    <span className="sr-only">{t($ => $.installations.reportedState)}</span>
    <Badge variant="outline" className={`${styles.statusBadge} ${tone} h-auto min-h-5 max-w-full whitespace-normal`}>{t($ => $.installations.states[axis.state])}</Badge>
    <p className="text-caption text-muted-foreground">{t($ => $.installations.freshness[axis.freshness])}{axis.observedAt && <> · <time dateTime={axis.observedAt}>{formatAdminTime(axis.observedAt, nav.searchParams.get("timezone") ?? "UTC")}</time>
    </>}</p>
  </div>;
}
export function InstallationRuntimeStatus({ status }: { status: string }) {
  const { t } = useT("admin");
  switch (status) {
    case "online": return t($ => $.installations.runtimeStates.online);
    case "offline": return t($ => $.installations.runtimeStates.offline);
    default: return t($ => $.installations.states.unknown);
  }
}
export function InstallationTabs() {
  const { t } = useT("admin");
  const nav = useNavigation();
  const zone = nav.searchParams.get("timezone");
  const suffix = zone ? `?${new URLSearchParams({ timezone: zone })}` : "";
  return <nav aria-label={t($ => $.installations.title)} className="flex flex-wrap gap-5 border-b border-surface-border pb-3">
    <AppLink href={`/admin/installations${suffix}`} aria-current={nav.pathname === "/admin/installations" ? "page" : undefined} className={adminTabClass}>{t($ => $.installations.title)}</AppLink>
    <AppLink href={`/admin/installations/unassociated${suffix}`} aria-current={nav.pathname.endsWith("/unassociated") ? "page" : undefined} className={adminTabClass}>{t($ => $.installations.legacy)}</AppLink>
  </nav>;
}
export function InstallationReadState({ pending, error, empty, more = false, legacy = false, retry, children }: {
  pending: boolean;
  error: boolean;
  empty: boolean;
  more?: boolean;
  legacy?: boolean;
  retry: () => void;
  children: ReactNode;
}) {
  const { t } = useT("admin");
  if (error)
    return <div role="alert" className="space-y-3 py-8">
      <p className="text-body">{t($ => $.installations.unavailable)}</p>
      <Button variant="outline" onClick={retry}>{t($ => $.installations.retry)}</Button>
    </div>;
  if (pending)
    return <p role="status" className="py-8 text-body text-muted-foreground">{t($ => $.installations.loading)}</p>;
  if (empty && more) return <p role="status" className="py-8 text-body">{t($ => $.workbench.sparse)}</p>;
  if (empty)
    return <p className="py-8 text-body text-muted-foreground">{legacy ? t($ => $.installations.legacy_empty) : t($ => $.installations.empty)}</p>;
  return children;
}
export function InstallationPagination({ cursor, asOf, refresh }: {
  cursor: string | null;
  asOf: string;
  refresh: () => void;
}) {
  const { t } = useT("admin");
  const nav = useNavigation();
  function move(next: string | null) {
    const p = new URLSearchParams(nav.searchParams);
    p.delete("cursor");
    if (next)
      p.set("cursor", next);
    nav.push(`${nav.pathname}${p.size ? `?${p}` : ""}`);
  }
  return <div className="flex flex-wrap items-center justify-between gap-3">
    <p className="text-caption text-muted-foreground">{t($ => $.installations.updated)} <time dateTime={asOf}>{formatAdminTime(asOf, nav.searchParams.get("timezone") ?? "UTC")}</time>
    </p>
    <div className="flex flex-wrap gap-2">
      <Button variant="ghost" onClick={() => nav.searchParams.has("cursor") ? move(null) : refresh()}>{t($ => $.installations.refresh)}</Button>
      <Button variant="outline" disabled={!nav.searchParams.has("cursor")} onClick={() => move(null)}>{t($ => $.installations.first)}</Button>
      <Button variant="outline" disabled={!cursor} onClick={() => move(cursor)}>{t($ => $.installations.next)}</Button>
    </div>
  </div>;
}
