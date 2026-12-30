"use client";

import React, { useCallback } from "react";
import { BookOpen, Inbox, Mail, Plus, RefreshCw, UsersRound } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useIntentPrefetch } from "@multica/core/hooks/use-intent-prefetch";
import { issueStatusListOptions } from "@multica/core/issue-statuses/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import {
  collaborationKeys,
  isCollaborationScopeCurrent,
  useCollaborationScope,
  type CollaborationScope,
} from "@multica/core/collaboration";
import { inboxEntryOptions } from "@multica/core/inbox";
import { inboxUnreadSummaryOptions } from "@multica/core/inbox/queries";
import { knowledgeCountsOptions } from "@multica/core/knowledge";
import { useScopeHistoryStore } from "@multica/core/navigation";
import {
  accountPath,
  inboxPath,
  knowledgePath,
  parseAccountPath,
  paths,
} from "@multica/core/paths";
import {
  clearWorkspaceAccessDenial,
  useIsWorkspaceAccessDenied,
} from "@multica/core/projects";
import { useWSEvent, useWSReconnect } from "@multica/core/realtime";
import type { Workspace } from "@multica/core/types";
import { unmarkWorkspaceLeavePending } from "@multica/core/workspace/pending-delete";
import { memberListOptions, workspaceKeys, workspaceListOptions } from "@multica/core/workspace/queries";
import { cn } from "@multica/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { CappedNumberFlow } from "@multica/ui/components/ui/number-flow";
import { SidebarTrigger, useSidebar } from "@multica/ui/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { useT } from "../i18n";
import { AppLink, currentPath, useNavigation } from "../navigation";
import { SidebarChatLauncher } from "../chat/components/sidebar-chat-launcher";
import { WorkspaceAvatar } from "../workspace/workspace-avatar";
import { GlobalRailDispatchPulse } from "./live-dispatch-pulse";
import type { SidebarContextMode } from "./sidebar-navigation-model";

const EMPTY_INBOX_SUMMARY: Awaited<ReturnType<typeof api.getInboxUnreadSummary>> = [];

const railButtonBase =
  "group/rail-btn relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-hidden transition-colors hover:not-data-active:bg-sidebar-accent/70 hover:not-data-active:text-sidebar-accent-foreground data-active:bg-surface data-active:text-sidebar-accent-foreground data-active:shadow-2xs data-active:ring-1 data-active:ring-sidebar-border data-active:hover:bg-surface focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-11 [@media(any-pointer:coarse)]:size-11";

function RailActiveIndicator({ active, tone = "brand" }: { active: boolean; tone?: "brand" | "workspace" }) {
  if (!active) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute -left-1.5 top-2 bottom-2 w-0.75 rounded-r-full",
        tone === "brand" ? "bg-brand" : "bg-sidebar-foreground",
      )}
    />
  );
}

function RailCountBadge({
  value,
  ariaLabel,
  ...props
}: {
  value: number;
  ariaLabel?: string;
} & Omit<React.ComponentPropsWithoutRef<"span">, "children">) {
  return (
    <span
      {...props}
      data-sidebar-count-badge="collapsed"
      className="pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 font-semibold text-brand-foreground text-micro leading-none ring-2 ring-sidebar group-data-active/rail-btn:ring-surface"
    >
      <CappedNumberFlow
        value={value}
        animated={false}
        aria-label={ariaLabel}
        className="text-micro leading-none"
      />
    </span>
  );
}

function WorkspaceRailButton({
  entry,
  selected,
  entryUnread,
  tooltipText,
  unreadAriaDescription,
  onSelect,
}: {
  entry: Workspace;
  selected: boolean;
  entryUnread: number;
  tooltipText: string;
  unreadAriaDescription?: string;
  onSelect: (slug: string) => void;
}) {
  const queryClient = useQueryClient();
  const prefetchWorkspace = useCallback(() => {
    void queryClient.prefetchQuery(issueStatusListOptions(entry.id));
    void queryClient.prefetchQuery(memberListOptions(entry.id));
    void queryClient.prefetchQuery(projectListOptions(entry.id));
  }, [queryClient, entry.id]);
  const prefetchHandlers = useIntentPrefetch(prefetchWorkspace, {
    delayMs: 100,
    enabled: !selected,
  });

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-sidebar="rail-workspace"
            data-workspace-slug={entry.slug}
            data-active={selected ? "true" : undefined}
            aria-label={entry.name}
            aria-current={selected ? "location" : undefined}
            aria-description={unreadAriaDescription}
            title={tooltipText}
            onClick={() => onSelect(entry.slug)}
            onPointerEnter={prefetchHandlers.onPointerEnter}
            onPointerLeave={prefetchHandlers.onPointerLeave}
            onPointerDown={prefetchHandlers.onPointerDown}
            onFocus={prefetchHandlers.onFocus}
            className={cn(
              "relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg outline-hidden transition-colors hover:not-data-active:bg-sidebar-accent/70 data-active:bg-surface data-active:ring-1 data-active:ring-sidebar-border data-active:shadow-2xs data-active:hover:bg-surface focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-11 [@media(any-pointer:coarse)]:size-11",
            )}
          />
        }
      >
        <RailActiveIndicator active={selected} tone="workspace" />
        <span aria-hidden="true" className="relative inline-flex">
          <WorkspaceAvatar
            name={entry.name}
            avatarUrl={entry.avatar_url}
            size="md"
            className="rounded-lg"
          />
          {entryUnread > 0 && (
            <span
              data-workspace-unread-dot
              className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-brand ring-2 ring-sidebar"
            />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{tooltipText}</TooltipContent>
    </Tooltip>
  );
}

function WorkspaceNotificationRealtime({ scope }: { scope: CollaborationScope }) {
  const client = useQueryClient();
  const refresh = useCallback(() => {
    if (isCollaborationScopeCurrent(scope)) {
      void client.invalidateQueries({ queryKey: collaborationKeys.notifications(scope) }, { cancelRefetch: false });
      void client.invalidateQueries({ queryKey: ["inbox-entry", scope.apiScope, scope.userId] }, { cancelRefetch: false });
      void client.invalidateQueries({ queryKey: ["inbox-actionable", scope.apiScope, scope.userId] }, { cancelRefetch: false });
    }
  }, [client, scope]);
  useWSEvent("collaboration:workbench_changed", refresh);
  useWSReconnect(refresh);
  return null;
}

function ActiveWorkspaceUnreadBridge({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: (unreadCounts: ReadonlyMap<string, number>) => React.ReactNode;
}) {
  const workspaceDenied = useIsWorkspaceAccessDenied(workspaceId);
  const { data: unreadSummary = EMPTY_INBOX_SUMMARY } = useQuery({
    ...inboxUnreadSummaryOptions(workspaceId),
    enabled: !!workspaceId && !workspaceDenied,
  });
  const unreadCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of unreadSummary) {
      if (item.count > 0) counts.set(item.workspace_id, item.count);
    }
    return counts;
  }, [unreadSummary]);
  return <>{children(unreadCounts)}</>;
}

export interface SidebarGlobalRailProps {
  contextMode: SidebarContextMode;
  workspace: Workspace | null;
  activeWorkspace: boolean;
  workspaces: readonly Workspace[];
  invitations: Awaited<ReturnType<typeof api.listMyInvitations>>;
  creationDisabled: boolean;
  selectWorkspace: (slug: string) => void;
  workspaceListUnavailable: boolean;
  onRetryWorkspaces?: () => void;
  showDivider: boolean;
  accountMenu: React.ReactNode;
}

export function SidebarGlobalRail({
  contextMode,
  workspace,
  activeWorkspace,
  workspaces,
  invitations,
  creationDisabled,
  selectWorkspace,
  workspaceListUnavailable,
  onRetryWorkspaces,
  showDivider,
  accountMenu,
}: SidebarGlobalRailProps) {
  const { t } = useT("layout");
  const { t: ui } = useT("ui");
  const { t: inboxT } = useT("inbox");
  const { t: collaborationT } = useT("collaboration");
  const navigation = useNavigation();
  const scope = useCollaborationScope();
  const client = useQueryClient();
  const { isCompact, hasExternalTrigger, railOnly, setOpenMobile } = useSidebar();
  const destination = parseAccountPath(currentPath(navigation));
  const owner = JSON.stringify([scope.apiScope, scope.userId]);
  const rememberedWorkspace = useScopeHistoryStore((state) =>
    state.inboxOwner === owner ? state.inboxWorkspaceId : null,
  );
  const inboxWorkspaceId =
    destination?.view === "inbox" && destination.workspaceId
      ? destination.workspaceId
      : destination?.view === "inbox"
        ? rememberedWorkspace ?? workspace?.id ?? null
        : workspace?.id ?? null;

  const inboxEntry = useQuery({
    ...inboxEntryOptions(client, scope, inboxWorkspaceId),
    enabled: scope.userId !== "",
  });
  const actionRequiredCount = !inboxEntry.isError && inboxEntry.data
    ? (inboxEntry.data.account?.action_required_count ?? 0)
    : 0;
  const unreadCount = !inboxEntry.isError && inboxEntry.data
    ? (inboxEntry.data.account?.unread_count ??
        inboxEntry.data.workspace.unread_count + inboxEntry.data.collaboration.unread_count)
    : 0;
  const inboxBadgeLabel =
    actionRequiredCount > 0
      ? inboxT(($) => $.unified.action_required_count, { count: actionRequiredCount })
      : unreadCount > 0
        ? inboxT(($) => $.unified.unread_count, { count: unreadCount })
        : undefined;

  const { data: knowledgeCounts } = useQuery({
    ...knowledgeCountsOptions(),
    enabled: scope.userId !== "",
  });
  const draftCount = knowledgeCounts?.draft ?? 0;
  const knowledgeLabel = t(($) => $.nav.knowledge);
  const knowledgeDraftLabel =
    draftCount > 0 ? t(($) => $.sidebar.knowledge_drafts, { count: draftCount }) : undefined;

  const acceptInvitation = useMutation({
    mutationFn: (id: string) => api.acceptInvitation(id),
    onSuccess: async (member, id) => {
      const invitation = invitations.find((entry) => entry.id === id);
      const joinedWsId = member?.workspace_id || invitation?.workspace_id;
      if (joinedWsId) {
        unmarkWorkspaceLeavePending(joinedWsId);
        clearWorkspaceAccessDenial(joinedWsId);
      }
      void client.invalidateQueries({ queryKey: workspaceKeys.myInvitations() });
      const loaded = await client.fetchQuery({ ...workspaceListOptions(), staleTime: 0 });
      const joined = loaded.find((entry) => entry.id === joinedWsId);
      if (joined) selectWorkspace(joined.slug);
    },
  });
  const declineInvitation = useMutation({
    mutationFn: (id: string) => api.declineInvitation(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: workspaceKeys.myInvitations() });
    },
  });

  const inboxSelected = contextMode === "inbox";
  const collaborationSelected = contextMode === "collaboration";
  const knowledgeSelected = contextMode === "knowledge";
  const inboxTitle = inboxT(($) => $.page.title);
  const collaborationTitle = collaborationT(($) => $.page.title);

  const renderWorkspaceList = (unreadCounts?: ReadonlyMap<string, number>) => (
    <div
      role="group"
      aria-label={t(($) => $.sidebar.workspaces_label)}
      data-sidebar-scope="workspace-rail"
      className="no-scrollbar flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-y-auto py-1"
    >
      {workspaces.map((entry) => {
        const selected = contextMode === "workspace" && workspace?.id === entry.id;
        const entryUnread = entry.id === workspace?.id ? 0 : (unreadCounts?.get(entry.id) ?? 0);
        const tooltipText =
          entryUnread > 0
            ? `${entry.name} · ${inboxT(($) => $.unified.unread_count, { count: entryUnread })}`
            : entry.name;
        return (
          <WorkspaceRailButton
            key={entry.id}
            entry={entry}
            selected={selected}
            entryUnread={entryUnread}
            tooltipText={tooltipText}
            unreadAriaDescription={
              entryUnread > 0
                ? inboxT(($) => $.unified.unread_count, { count: entryUnread })
                : undefined
            }
            onSelect={selectWorkspace}
          />
        );
      })}

      {invitations.length > 0 && (
        <DropdownMenu>
          <Tooltip>
            <DropdownMenuTrigger
              render={
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-sidebar="rail-invitations"
                      aria-label={t(($) => $.sidebar.pending_invitations_label)}
                      title={t(($) => $.sidebar.pending_invitations_label)}
                      className={railButtonBase}
                    />
                  }
                />
              }
            >
              <Mail aria-hidden className="size-4" />
              <RailCountBadge
                value={invitations.length}
                ariaLabel={t(($) => $.sidebar.pending_invitations_label)}
              />
            </DropdownMenuTrigger>
            <TooltipContent side="right">{t(($) => $.sidebar.pending_invitations_label)}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            side="right"
            align="start"
            sideOffset={8}
            className="min-w-60 max-w-[calc(100vw-2rem)]"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t(($) => $.sidebar.pending_invitations_label)}</DropdownMenuLabel>
              {invitations.map((invitation) => (
                <div key={invitation.id} className="flex min-w-0 items-center gap-2 px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-body">
                    {invitation.workspace_name ?? t(($) => $.sidebar.invitation_workspace_fallback)}
                  </span>
                  <button
                    type="button"
                    disabled={acceptInvitation.isPending}
                    className="min-h-8 rounded px-2 text-caption hover:bg-surface-hover max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11"
                    onClick={() => acceptInvitation.mutate(invitation.id)}
                  >
                    {t(($) => $.sidebar.invitation_join)}
                  </button>
                  <button
                    type="button"
                    disabled={declineInvitation.isPending}
                    className="min-h-8 rounded px-2 text-caption text-muted-foreground hover:bg-surface-hover max-lg:min-h-11 [@media(any-pointer:coarse)]:min-h-11"
                    onClick={() => declineInvitation.mutate(invitation.id)}
                  >
                    {t(($) => $.sidebar.invitation_decline)}
                  </button>
                </div>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {workspaceListUnavailable && onRetryWorkspaces && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t(($) => $.sidebar.retry_workspaces)}
                title={t(($) => $.sidebar.retry_workspaces)}
                onClick={onRetryWorkspaces}
                className={railButtonBase}
              />
            }
          >
            <RefreshCw aria-hidden className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="right">{t(($) => $.sidebar.retry_workspaces)}</TooltipContent>
        </Tooltip>
      )}

      {!creationDisabled && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-sidebar="rail-create-workspace"
                aria-label={t(($) => $.sidebar.create_workspace)}
                title={t(($) => $.sidebar.create_workspace)}
                onClick={() => navigation.push(paths.newWorkspace())}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-dashed border-sidebar-border text-muted-foreground outline-hidden transition-colors hover:border-sidebar-foreground/30 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring max-lg:size-11 [@media(any-pointer:coarse)]:size-11"
              />
            }
          >
            <Plus aria-hidden className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="right">{t(($) => $.sidebar.create_workspace)}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );

  return (
    <div
      data-sidebar="global-rail"
      data-sidebar-scope="global"
      className={cn(
        "flex w-12 max-lg:w-13 shrink-0 flex-col items-center py-2",
        showDivider && "border-r border-sidebar-border/80",
      )}
    >
      {activeWorkspace && <WorkspaceNotificationRealtime scope={scope} />}

      {!hasExternalTrigger && !isCompact && !railOnly && (
        <div className="mb-2 flex h-8 shrink-0 items-center justify-center [@media(any-pointer:coarse)]:h-11">
          <Tooltip>
            <TooltipTrigger
              data-slot="sidebar-trigger"
              render={
                <SidebarTrigger className="hidden size-8 lg:inline-flex [@media(any-pointer:coarse)]:size-11" />
              }
            />
            <TooltipContent side="right">{ui(($) => $.toggle_sidebar)}</TooltipContent>
          </Tooltip>
        </div>
      )}

      <div
        role="group"
        aria-label={t(($) => $.sidebar.cross_workspace)}
        className="flex shrink-0 flex-col items-center gap-1.5"
      >
        {/* Unified Inbox */}
        <Tooltip>
          <TooltipTrigger
            render={
              <AppLink
                href={inboxPath({ workspaceId: inboxWorkspaceId })}
                data-sidebar="rail-item"
                data-rail-item="inbox"
                data-active={inboxSelected ? "true" : undefined}
                aria-label={inboxTitle}
                aria-current={inboxSelected ? "page" : undefined}
                aria-description={inboxBadgeLabel}
                className={railButtonBase}
              />
            }
          >
            <RailActiveIndicator active={inboxSelected} />
            <Inbox aria-hidden className="size-4" />
            {actionRequiredCount > 0 ? (
              <RailCountBadge
                data-inbox-badge="action-required"
                value={actionRequiredCount}
                ariaLabel={inboxBadgeLabel}
              />
            ) : unreadCount > 0 ? (
              <span
                data-inbox-badge="unread-dot"
                aria-hidden="true"
                className="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-muted-foreground/70"
              />
            ) : null}
          </TooltipTrigger>
          <TooltipContent side="right">
            {inboxBadgeLabel ? `${inboxTitle} · ${inboxBadgeLabel}` : inboxTitle}
          </TooltipContent>
        </Tooltip>

        {/* Cross-workspace Collaboration */}
        <Tooltip>
          <TooltipTrigger
            render={
              <AppLink
                href={accountPath({ view: "current" })}
                data-sidebar="rail-item"
                data-rail-item="collaboration"
                data-active={collaborationSelected ? "true" : undefined}
                aria-label={collaborationTitle}
                aria-current={collaborationSelected ? "location" : undefined}
                aria-description={collaborationT(($) => $.beta.description)}
                title={`${collaborationTitle} · ${t(($) => $.sidebar.cross_workspace)}`}
                className={railButtonBase}
              />
            }
          >
            <RailActiveIndicator active={collaborationSelected} />
            <UsersRound aria-hidden className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="right">
            {collaborationTitle} · {collaborationT(($) => $.beta.label)}
          </TooltipContent>
        </Tooltip>

        {/* Global Knowledge Base */}
        <Tooltip>
          <TooltipTrigger
            render={
              <AppLink
                href={knowledgePath()}
                data-sidebar="rail-item"
                data-rail-item="knowledge"
                data-active={knowledgeSelected ? "true" : undefined}
                aria-label={knowledgeLabel}
                aria-current={knowledgeSelected ? "page" : undefined}
                aria-description={knowledgeDraftLabel}
                title={
                  knowledgeDraftLabel
                    ? `${knowledgeLabel} · ${knowledgeDraftLabel}`
                    : knowledgeLabel
                }
                className={railButtonBase}
              />
            }
          >
            <RailActiveIndicator active={knowledgeSelected} />
            <BookOpen aria-hidden className="size-4" />
            {draftCount > 0 && (
              <RailCountBadge
                data-knowledge-badge="pending-drafts"
                value={draftCount}
                ariaLabel={knowledgeDraftLabel}
              />
            )}
          </TooltipTrigger>
          <TooltipContent side="right">
            {knowledgeDraftLabel ? `${knowledgeLabel} · ${knowledgeDraftLabel}` : knowledgeLabel}
          </TooltipContent>
        </Tooltip>
      </div>

      <div aria-hidden="true" className="my-2 h-px w-6 shrink-0 bg-sidebar-border" />

      {activeWorkspace && workspace ? (
        <ActiveWorkspaceUnreadBridge workspaceId={workspace.id}>
          {renderWorkspaceList}
        </ActiveWorkspaceUnreadBridge>
      ) : (
        renderWorkspaceList()
      )}

      <div className="mt-auto flex shrink-0 flex-col items-center gap-1.5 pt-2">
        <SidebarChatLauncher
          workspace={workspace}
          activeWorkspace={activeWorkspace}
          onBeforeOpen={() => {
            if (isCompact) setOpenMobile(false);
          }}
        />
        <GlobalRailDispatchPulse workspace={workspace} activeWorkspace={activeWorkspace} />
        {accountMenu}
      </div>
    </div>
  );
}
