"use client";
import { useRef, useState, type ReactNode } from "react";
import { adminApiScope, canCancelExecution, canControlAdmission, canManageAdminExecutions, useAdminAccess, useAdminControlDraft, type AdminCollaborationGate, type AdminExecution, type AdminInstallation, type AdminScope } from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../../i18n";
import { AdminControlForm, type AdminControlTarget } from "./control-form";

function sameTarget(a: AdminControlTarget, b: AdminControlTarget) {
  if (a.id !== b.id) return false;
  switch (a.action) {
    case "cancel": return b.action === "cancel" && a.fence.targetVersion === b.fence.targetVersion &&
      a.fence.dispatchedAt === b.fence.dispatchedAt && a.fence.runtimeId === b.fence.runtimeId;
    case "admission": return b.action === "admission" && a.admission === b.admission && a.version === b.version;
    case "inbox": return b.action === "inbox" && a.reviewAction === b.reviewAction && a.version === b.version && a.reviewId === b.reviewId;
    case "alert_thresholds": return b.action === "alert_thresholds" && a.version === b.version &&
      a.queueMinutes === b.queueMinutes && a.runMinutes === b.runMinutes && a.offlineMinutes === b.offlineMinutes;
    case "alert_silence": return b.action === "alert_silence" && a.rule === b.rule && a.version === b.version && a.end === b.end;
    case "alert": return b.action === "alert" && a.alertAction === b.alertAction && a.version === b.version;
    case "collaboration_gate": return b.action === "collaboration_gate" && a.gateAction === b.gateAction;
  }
}

type ControlOption = { target: AdminControlTarget; label: string; ariaLabel?: string };
export function AdminControlPanel({ id, scope, target = null, label = "", targets, stale, targetName, renderTargets, onRefresh }: {
  id: string; scope: AdminScope; stale?: boolean; targetName?: string; target?: AdminControlTarget | null; label?: string;
  targets?: ControlOption[]; renderTargets?: (buttons: ReadonlyMap<string, ReactNode>) => ReactNode;
  onRefresh(): Promise<unknown> | void;
}) {
  const { t } = useT("admin");
  const trigger = useRef<HTMLButtonElement>(null);
  const triggerLabel = useRef("");
  const [snapshot, setSnapshot] = useState<AdminControlTarget | null>(null);
  const options: ControlOption[] = targets ?? (target ? [{ target, label }] : []);
  const action = options[0]?.target.action;
  const saved = useAdminControlDraft(scope, id, action === "alert_thresholds" || action === "alert_silence" ? action : undefined);
  if (saved.loading || saved.error) return <>
    {renderTargets?.(new Map())}
    {saved.error ? <p role="alert" className="text-body">{t($ => $.operations.storageFailed)}</p>
      : <p role="status" className="text-caption text-muted-foreground">{t($ => $.operations.restoring)}</p>}
  </>;
  const input = saved.draft?.input;
  const restored: AdminControlTarget | null = input ? input.action === "inbox"
    ? { id: input.id, action: "inbox", reviewAction: input.body.action, version: input.body.expectedVersion, reviewId: input.body.expectedReviewId }
    : input.action === "alert" ? { id: input.id, action: "alert", alertAction: input.body.action, version: input.body.expectedVersion, requiresResolution: input.body.action === "close" && !!input.body.resolutionCode } : input.action === "cancel" ? { id: input.id, action: "cancel", fence: input.body.expectedExecutionFence }
    : input.action === "alert_thresholds" ? { id: input.id, action: "alert_thresholds", version: input.body.expectedVersion, queueMinutes: input.body.queueMinutes, runMinutes: input.body.runMinutes, offlineMinutes: input.body.offlineMinutes }
    : input.action === "alert_silence" ? { id: input.id, action: "alert_silence", version: input.body.expectedVersion, rule: input.body.rule, end: input.body.durationMinutes === 0 }
    : input.action === "collaboration_gate" ? { id: input.id, action: "collaboration_gate", gateAction: input.body.action, epoch: "" } : { id: input.id, action: "admission", admission: input.body.admission, version: input.body.expectedAdmissionVersion } : null;
  const selected = snapshot ?? restored;
  const changed = !!selected && !options.some(item => sameTarget(selected, item.target));
  // An uncertain request can be looked up after the rule loses write access.
  const cannotRetry = selected?.action === "alert_silence" &&
    !options.some(({ target }) => target.action === "alert_silence" && target.rule === selected.rule);
  const name = selected?.action === "alert_silence" ? [targetName, t($ => $.alerts.rules[selected.rule])].filter(Boolean).join(" · ") : targetName;
  if (selected) return <>
    {renderTargets?.(new Map())}
    <AdminControlForm stale={stale || cannotRetry} changed={changed} targetName={name} key={input?.key ?? "new"} scope={scope} target={selected} restoredInput={input} onRefresh={onRefresh} onClose={() => { setSnapshot(null); saved.reload(); requestAnimationFrame(() => trigger.current?.focus()); }} />
  </>;
  const buttons = new Map<string, ReactNode>();
  for (const item of options) {
    const key = item.target.action === "alert_silence" ? item.target.rule : item.label;
    buttons.set(key, <Button key={key} disabled={stale} variant="outline" aria-label={item.ariaLabel}
      ref={node => { if (triggerLabel.current === key) trigger.current = node; }}
      onClick={event => { triggerLabel.current = key; trigger.current = event.currentTarget; setSnapshot(item.target); }}>
      {item.label}
    </Button>);
  }
  return renderTargets ? renderTargets(buttons) : <div className="flex flex-wrap gap-3">{Array.from(buttons.values())}</div>;
}
export function AdminInstallationControls({ installation, stale, onRefresh }: { stale?: boolean; installation: AdminInstallation; onRefresh(): Promise<unknown> | void }) {
  const { t } = useT("admin");
  const access = useAdminAccess();
  if (access.status !== "ready" || !access.identity || !canManageAdminExecutions(access.identity.role)) return null;
  const scope = { apiScope: adminApiScope(), userId: access.identity.userId, organizationId: access.identity.organizationId };
  const admission = canControlAdmission(access.identity?.role, installation);
  const target: AdminControlTarget | null = admission ? { id: installation.id, action: "admission", admission, version: installation.admissionVersion } : null;
  return <AdminControlPanel key={JSON.stringify([scope, installation.id])} stale={stale} targetName={installation.displayName?.trim() || t($ => $.identity.unnamed)} id={installation.id} scope={scope} target={target} label={admission === "accepting" ? t($ => $.operations.resume) : t($ => $.operations.stop)} onRefresh={onRefresh} />;
}
export function AdminExecutionControls({ execution, stale, onRefresh }: { stale?: boolean; execution: AdminExecution; onRefresh(): Promise<unknown> | void }) {
  const { t } = useT("admin");
  const access = useAdminAccess();
  if (access.status !== "ready" || !access.identity || !canManageAdminExecutions(access.identity.role)) return null;
  const scope = { apiScope: adminApiScope(), userId: access.identity.userId, organizationId: access.identity.organizationId };
  const target: AdminControlTarget | null = canCancelExecution(access.identity?.role, execution) && execution.executionFence ? { id: execution.id, action: "cancel", fence: execution.executionFence } : null;
  return <AdminControlPanel key={JSON.stringify([scope, execution.id])} stale={stale} targetName={[execution.issueIdentifier, execution.agentName, execution.workspaceName, t($ => $.executions.sources[execution.source]), `${t($ => $.executions.attempt)} ${execution.attempt}`].filter(Boolean).join(" · ")} id={execution.id} scope={scope} target={target} label={t($ => $.operations.cancel)} onRefresh={onRefresh} />;
}
// The server lists only actions the current role and gate state permit, so a
// stale page cannot offer closing execution or a second open.
export function AdminCollaborationGateControls({ gate, stale, onRefresh }: { stale?: boolean; gate: AdminCollaborationGate; onRefresh(): Promise<unknown> | void }) {
  const { t } = useT("admin");
  const access = useAdminAccess();
  if (access.status !== "ready" || access.identity?.role !== "super_admin" || access.identity.organizationId !== gate.scope) return null;
  const scope = { apiScope: adminApiScope(), userId: access.identity.userId, organizationId: access.identity.organizationId };
  const targets = gate.allowedActions.map(gateAction => ({ target: { id: gate.scope, action: "collaboration_gate", gateAction, epoch: "" } satisfies AdminControlTarget, label: t($ => $.settings.gate.actions[gateAction]) }));
  return <AdminControlPanel key={JSON.stringify([scope, gate.scope])} stale={stale} targetName={t($ => $.settings.gate.target)} id={gate.scope} scope={scope} targets={targets} onRefresh={onRefresh} />;
}
