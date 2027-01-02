"use client";

import { adminRelatedHref, type AdminInstallation } from "@multica/core/admin";
import { useT } from "../../i18n";
import { AppLink, useNavigation } from "../../navigation";
import { adminTouchLinkClass } from "../executions/list-controls";
import { TechnicalDetails } from "../technical-details";

export function InstallationName({ item, duplicate }: { item: AdminInstallation; duplicate?: boolean }) {
  const { t } = useT("admin");
  const name = item.displayName.trim();
  return <>{name || t($ => $.installations.unnamed)}{(!name || duplicate) && <span className="text-caption text-muted-foreground"> · {item.id.slice(0, 8)}…{item.id.slice(-4)}</span>}</>;
}

export function InstallationIdentifier({ item, detail = false }: { item: AdminInstallation; detail?: boolean }) {
  const { t } = useT("admin");
  return <TechnicalDetails summary={detail ? undefined : t($ => $.installations.id)} fields={[
    { label: t($ => $.installations.id), value: item.id, copyLabel: t($ => $.installations.copyId), copiedLabel: t($ => $.installations.copiedId), failedLabel: t($ => $.installations.copyFailed) },
    { label: t($ => $.installations.deployment), value: detail ? item.deploymentId : null },
    { label: t($ => $.installations.owner), value: item.responsibleUserId },
  ]} />;
}

type RuntimeIdentityProps = {
  runtime: { id: string; runtimeName: string | null; provider: string; status: string; workspaceId: string; bindingId?: string | null };
  userId: string | null;
  installationId?: string;
};

export function RuntimeIdentity({ runtime, userId, installationId }: RuntimeIdentityProps) {
  const { t } = useT("admin");
  const nav = useNavigation();
  const filters = { workspace_id: runtime.workspaceId, runtime_id: runtime.id, ...(installationId && { installation_id: installationId }) };
  return <div className="min-w-0 space-y-1">
    <p className="break-words text-body font-medium">{runtime.runtimeName?.trim() || <>{runtime.provider || t($ => $.executions.runtime_name)} · {runtime.id.slice(0, 8)}</>}</p>
    <AppLink href={adminRelatedHref("/admin/tasks", nav.pathname, nav.searchParams, filters)} className={`inline-block text-caption underline underline-offset-4 ${adminTouchLinkClass}`}>{t($ => $.installations.runtime_executions)}</AppLink>
    <TechnicalDetails fields={[
      { label: t($ => $.executions.runtime), value: runtime.id },
      { label: t($ => $.installations.workspace), value: runtime.workspaceId },
      { label: t($ => $.installations.principal), value: userId },
      { label: t($ => $.installations.binding_id), value: runtime.bindingId },
      { label: t($ => $.installations.source_status), value: runtime.status },
    ]} />
  </div>;
}
