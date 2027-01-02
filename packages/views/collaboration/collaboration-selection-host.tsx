"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  collaborationIssueOptions,
  personalWorkIssueOptions,
  type CollaborationScope,
} from "@multica/core/collaboration";
import { useWorkspaceInboxRealtime } from "@multica/core/inbox";
import { navigationScope, useScopeHistoryStore } from "@multica/core/navigation";
import { WorkspaceScopeProvider } from "@multica/core/paths";
import type { Workspace } from "@multica/core/types";
import { workspaceListOptions } from "@multica/core/workspace/queries";
import { usePopupVisibility } from "@multica/ui/components/ui/popup-visibility";
import { FloatingChat } from "../chat/floating-chat";
import { SelectionActionHost } from "../selection-actions/selection-action-host";

const EMPTY_WORKSPACES: Workspace[] = [];

/**
 * Resolves a target workspace for selection actions on account-scoped
 * collaboration pages using already-discovered workspace cache (never issuing
 * eager /api/workspaces requests from account routes) and mounts SelectionActionHost.
 */
export function CollaborationSelectionHost({
  scope,
  issueId,
  chatContainer,
  children,
}: {
  scope: CollaborationScope;
  issueId?: string | null;
  chatContainer?: HTMLElement | null;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const workspaceQuery = useQuery({
    ...workspaceListOptions(),
    enabled: false,
  });
  const workspacePath = useScopeHistoryStore((state) => state.workspacePath);
  const rememberedSlug = workspacePath ? navigationScope(workspacePath)?.slug : undefined;

  // Subscribe to already-fetched collaboration issue / personal work caches without triggering extra reads.
  const cachedIssue = useQuery({
    ...collaborationIssueOptions(client, scope, issueId ?? ""),
    enabled: false,
  });
  const cachedPersonalWork = useQuery({
    ...personalWorkIssueOptions(client, scope, issueId ?? ""),
    enabled: false,
  });

  const [manualWorkspaceId, setManualWorkspaceId] = useState<string | null>(null);

  const workspaces = Array.isArray(workspaceQuery.data) ? workspaceQuery.data : EMPTY_WORKSPACES;
  const personalWorkWorkspaceId =
    cachedPersonalWork.data?.state === "available"
      ? cachedPersonalWork.data.work_issue.workspace_id
      : undefined;
  const sourceWorkspaceId = cachedIssue.data?.source_workspace.id;

  const defaultWorkspace = useMemo(() => {
    if (workspaces.length === 0) return null;
    if (personalWorkWorkspaceId) {
      const match = workspaces.find((item) => item.id === personalWorkWorkspaceId);
      if (match) return match;
    }
    if (sourceWorkspaceId) {
      const match = workspaces.find((item) => item.id === sourceWorkspaceId);
      if (match) return match;
    }
    if (rememberedSlug) {
      const match = workspaces.find((item) => item.slug === rememberedSlug);
      if (match) return match;
    }
    return workspaces[0] ?? null;
  }, [workspaces, personalWorkWorkspaceId, sourceWorkspaceId, rememberedSlug]);

  const activeWorkspace = useMemo(() => {
    if (manualWorkspaceId) {
      const selected = workspaces.find((item) => item.id === manualWorkspaceId);
      if (selected) return selected;
    }
    return defaultWorkspace;
  }, [workspaces, manualWorkspaceId, defaultWorkspace]);

  // The collaboration issue subscription does not deliver private chat replies.
  const visible = usePopupVisibility();
  useWorkspaceInboxRealtime(visible && activeWorkspace ? activeWorkspace.id : null);

  if (!activeWorkspace) {
    return <>{children}</>;
  }

  return (
    <WorkspaceScopeProvider scope={{ id: activeWorkspace.id, slug: activeWorkspace.slug }}>
      {children}
      <SelectionActionHost
        workspaceSwitcher={{
          workspaces,
          currentWorkspaceId: activeWorkspace.id,
          onSelectWorkspace: setManualWorkspaceId,
        }}
      />
      <FloatingChat container={chatContainer} />
    </WorkspaceScopeProvider>
  );
}
