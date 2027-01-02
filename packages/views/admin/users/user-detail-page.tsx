"use client";

import { useId, useRef, useState } from "react";
import {
  adminApiScope, adminRelatedHref, adminReturnHref, useAdminAccess, useAdminUser,
  type AdminRole, type AdminAccountAction, type AdminUser, type AdminScope,
} from "@multica/core/admin";
import { Button } from "@multica/ui/components/ui/button";
import { AppLink, useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { TechnicalDetails } from "../technical-details";
import { isAdminRefreshFailure } from "../observability/common";
import { AdminUserActionForm } from "./user-action-form";
import { formatAdminTime } from "../executions/list-controls";

export function AdminUserDetailPage({ id }: { id: string }) {
  const { identity } = useAdminAccess();
  if (!identity) return null;
  const scope = { apiScope: adminApiScope(), userId: identity.userId, organizationId: identity.organizationId };
  return <AccountDetail key={JSON.stringify([scope, id, identity.role])} id={id} scope={scope} role={identity.role} />;
}

function AccountDetail({ id, scope, role }: { id: string; scope: AdminScope; role: AdminRole }) {
  const { t } = useT("admin");
  const navigation = useNavigation();
  const backHref = adminReturnHref(navigation.searchParams, "/admin/users");
  const timezone = navigation.searchParams.get("timezone") || "UTC";
  const query = useAdminUser(scope, id);
  const [selected, setSelected] = useState<{ action: AdminAccountAction | "role"; user: AdminUser } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const resetUnavailableId = useId();
  if (query.isPending) return <p role="status">{t(($) => $.state.loading)}</p>;
  const stale = query.isError && !!query.data && isAdminRefreshFailure(query.error);
  if (!query.data || (query.isError && !stale)) return <div role="alert" className="space-y-3"><p>{t(($) => $.users.loadError)}</p><Button variant="outline" onClick={() => void query.refetch()}>{t(($) => $.users.retry)}</Button></div>;
  const { user, memberships } = query.data;
  const platformRole = user.platformRole;
  const statuses = { active: t(($) => $.users.statusActive), disabled: t(($) => $.users.statusDisabled), setup_required: t(($) => $.users.statusSetup), password_change_required: t(($) => $.users.statusChange), unknown: t(($) => $.users.statusUnknown) };
  const actions: { key: AdminAccountAction | "role"; label: string }[] = [
    { key: "disable", label: t(($) => $.users.disable) }, { key: "restore", label: t(($) => $.users.restore) },
    { key: "recover-password", label: t(($) => $.users.recover) }, { key: "role", label: t(($) => $.users.roleAction) },
  ];
  const canWrite = role === "super_admin" || role === "user_admin" && user.platformRole === null;
  const resetUnavailable = !canWrite ? t(($) => $.users.resetReadOnly)
    : scope.userId === user.id ? t(($) => $.users.resetSelf)
    : user.status === "unknown" || user.platformRole === "unknown" ? t(($) => $.users.resetUnknown)
    : !user.allowedActions.includes("recover-password") ? t(($) => $.users.resetUnavailable)
    : null;
  const available = canWrite && user.status !== "unknown" && user.platformRole !== "unknown" ? actions.filter((action) =>
    user.allowedActions.includes(action.key) && (action.key === "role" ? role === "super_admin" : scope.userId !== user.id) &&
    (action.key !== "recover-password" || !resetUnavailable)) : [];
  const changed = !!selected && (selected.user.authVersion !== user.authVersion || selected.user.platformRole !== user.platformRole ||
    selected.user.status !== user.status || selected.user.name !== user.name || selected.user.username !== user.username ||
    !available.some(item => item.key === selected.action));
  const executions = (workspaceId?: string) => adminRelatedHref("/admin/tasks", `/admin/users/${user.id}`, navigation.searchParams,
    { user_id: user.id, ...(workspaceId && { workspace_id: workspaceId }) });
  const backLabel = backHref.split("?")[0] === "/admin/operations" ? t($ => $.operationInbox.back)
    : backHref.startsWith("/admin/installations/") ? t($ => $.users.backInstallation)
    : backHref.split("?")[0] === "/admin/administrators" ? t($ => $.users.backAdministrators) : t($ => $.users.back);
  return (
    <section className="space-y-6">
      <AppLink href={backHref} className="inline-flex min-h-11 items-center text-body text-muted-foreground underline-offset-4 hover:underline">{backLabel}</AppLink>
      {stale && <div role="alert" className="flex flex-wrap items-center gap-3 text-body">
        <p>{t($ => $.identity.stale)}</p>
        <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t($ => $.users.retry)}</Button>
      </div>}
      <div className="space-y-2"><h1 className="break-words text-title font-semibold">{user.name.trim() || user.username || t($ => $.identity.unnamed)}</h1><p className="text-body text-muted-foreground">{user.username || t($ => $.users.noUsername)} · {statuses[user.status]}</p>
        <TechnicalDetails fields={[{ value: user.id, label: t($ => $.users.id) }]} />
      </div>
      <dl className="grid gap-4 sm:grid-cols-3">
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.users.role)}</dt><dd className="text-body">{platformRole === null ? t($ => $.users.noRole) : platformRole === "unknown" ? t($ => $.identity.unknown) : t($ => $.users.roles[platformRole])}</dd></div>
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.users.created)}</dt><dd className="text-body"><time dateTime={user.createdAt}>{formatAdminTime(user.createdAt, timezone)}</time></dd></div>
        <div><dt className="text-caption text-muted-foreground">{t(($) => $.users.workspaces)}</dt><dd className="text-body tabular-nums">{user.workspaceCount}</dd></div>
      </dl>
      <div className="space-y-3">
        <h2 className="text-body-lg font-semibold">{t(($) => $.users.actions)}</h2>
        <div className="flex flex-wrap gap-3">
          {available.map((action) => <Button key={action.key} variant="outline" disabled={stale || selected !== null} onClick={(event) => { trigger.current = event.currentTarget; setSelected({ action: action.key, user }); }}>{action.label}</Button>)}
          {resetUnavailable && <Button variant="outline" disabled aria-describedby={resetUnavailableId}>{t(($) => $.users.recover)}</Button>}
        </div>
        {resetUnavailable && <p id={resetUnavailableId} className="max-w-prose text-body text-muted-foreground">{resetUnavailable}</p>}
      </div>
      {selected && <AdminUserActionForm key={`${selected.user.id}:${selected.action}`} user={selected.user} action={selected.action} scope={scope} stale={stale} changed={changed} onRefresh={() => void query.refetch()} onClose={() => { setSelected(null); requestAnimationFrame(() => trigger.current?.focus()); }} />}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-body-lg font-semibold">{t($ => $.users.memberships)}</h2>
          <AppLink href={executions()} className="inline-flex min-h-11 items-center text-body underline underline-offset-4">{t($ => $.users.responsibleTasks)}</AppLink>
        </div>
        {memberships.length ? <ul className="divide-y divide-surface-border">{memberships.map(membership => <li key={membership.workspaceId} className="flex flex-wrap items-center justify-between gap-2 py-3 text-body">
          <div className="min-w-0">
            <p className="[overflow-wrap:anywhere]">{membership.workspaceName.trim() || t($ => $.identity.unnamed)} · <span className="text-muted-foreground">{
              membership.role === "owner" ? t($ => $.users.ownerRole) : membership.role === "admin" ? t($ => $.users.adminRole)
                : membership.role === "member" ? t($ => $.users.memberRole) : t($ => $.identity.unknown)
            }</span></p>
            <TechnicalDetails fields={[{ value: membership.workspaceId, label: t($ => $.workspaces.id) }]} />
          </div>
          <AppLink href={executions(membership.workspaceId)} className="inline-flex min-h-11 items-center text-body underline underline-offset-4">{t($ => $.workspaces.openExecutions)}</AppLink>
        </li>)}</ul> : <p className="text-body text-muted-foreground">{t($ => $.users.noMemberships)}</p>}
        {query.data.membershipsTruncated && <p className="text-caption text-muted-foreground">{t($ => $.users.truncated)}</p>}
      </section>
    </section>
  );
}
