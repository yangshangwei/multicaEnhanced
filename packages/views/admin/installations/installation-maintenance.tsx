"use client";
import { useEffect, useState } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import type { AdminInstallation } from "@multica/core/admin";
import { Badge } from "@multica/ui/components/ui/badge";
import { useT } from "../../i18n";
import { useNavigation } from "../../navigation";
import { formatAdminTime } from "../executions/list-controls";
import styles from "../admin-visual.module.css";

// Losing the connection or leaving the page invalidates this read. Only a
// subsequent successful GET may restore the server's positive conclusion.
function useExpiredObservation(requestedAt: number | null, validForMs: number) {
  const [invalidatedAt, setInvalidatedAt] = useState(0);
  const deadline = requestedAt === null ? 0 : requestedAt + validForMs;
  useEffect(() => {
    if (!validForMs || requestedAt === null) return;
    const onChange = (available: boolean) => {
      if (!available) setInvalidatedAt(Date.now());
    };
    const timeout = setTimeout(() => setInvalidatedAt(previous => Math.max(previous, requestedAt)), Math.max(0, deadline - Date.now()));
    const online = onlineManager.subscribe(onChange);
    const focus = focusManager.subscribe(onChange);
    return () => {
      clearTimeout(timeout);
      online();
      focus();
    };
  }, [requestedAt, validForMs, deadline]);
  return requestedAt === null || requestedAt <= invalidatedAt || Date.now() >= deadline || !onlineManager.isOnline() || !focusManager.isFocused();
}

export function InstallationMaintenance({ maintenance, requestedAt, paused, detail = false }: {
  maintenance: NonNullable<AdminInstallation["maintenance"]>;
  requestedAt: number | null;
  paused: boolean;
  detail?: boolean;
}) {
  const { t } = useT("admin");
  const zone = useNavigation().searchParams.get("timezone") ?? "UTC";
  const expired = useExpiredObservation(requestedAt, maintenance.validForMs);
  const stale = paused || (maintenance.state !== "unknown" && expired);
  const state = stale ? "unknown" : maintenance.state;
  const reason = stale ? "expired" : maintenance.reasonCode;
  const stage = t($ => $.installations.maintenance.states[state]);
  const { inflightCount, unconfirmedCount, observedAt, heartbeatAt } = maintenance;
  if (!detail) return <p className="mt-1.5 flex flex-wrap gap-x-2 whitespace-normal text-caption">
    <span className="font-medium">{stage}</span>
    {inflightCount !== null && <span className="whitespace-nowrap text-muted-foreground">{t($ => $.installations.maintenance.inflight, { total: inflightCount })}</span>}
  </p>;

  const unknown = t($ => $.installations.states.unknown);
  const tone = state === "ready" ? styles.statusSuccess : state === "waiting" ? styles.statusInfo : styles.statusWarning;
  return <section aria-labelledby="installation-maintenance" className="space-y-3 rounded-lg border border-surface-border p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h2 id="installation-maintenance" className="text-body-lg font-semibold">{t($ => $.installations.maintenance.title)}</h2>
      <Badge role="status" variant="outline" className={`${styles.statusBadge} ${tone} h-auto max-w-full whitespace-normal`}>{stage}</Badge>
    </div>
    <p className="text-body">{t($ => $.installations.maintenance.reasons[reason])}</p>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-body tabular-nums lg:grid-cols-4">
      <div className="flex flex-col justify-between"><dt className="text-caption text-muted-foreground">{t($ => $.installations.running)}</dt>
        <dd>{inflightCount ?? unknown}</dd></div>
      <div className="flex flex-col justify-between"><dt className="text-caption text-muted-foreground">{t($ => $.installations.maintenance.unconfirmed)}</dt>
        <dd>{unconfirmedCount ?? unknown}</dd></div>
      <div><dt className="text-caption text-muted-foreground">{t($ => $.installations.maintenance.observed)}</dt>
        <dd className="break-words">{observedAt ? <time dateTime={observedAt}>{formatAdminTime(observedAt, zone)}</time> : unknown}</dd></div>
      <div><dt className="text-caption text-muted-foreground">{t($ => $.installations.maintenance.heartbeat)}</dt>
        <dd className="break-words">{heartbeatAt ? <time dateTime={heartbeatAt}>{formatAdminTime(heartbeatAt, zone)}</time> : unknown}</dd></div>
    </dl>
    <p className="text-caption text-muted-foreground">{t($ => $.installations.maintenance.scope)}</p>
  </section>;
}
