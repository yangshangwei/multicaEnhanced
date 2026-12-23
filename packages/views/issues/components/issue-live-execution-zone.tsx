"use client";

import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { issueKeys } from "@multica/core/issues/queries";
import type { AgentTask, Issue, TimelineEntry } from "@multica/core/types";
import { useT } from "../../i18n";
import {
  ExecutionTracePanel,
  IssueExecutionBanner,
  isActiveTaskStatus,
  useLiveExecutionTrace,
  type LiveExecutionTraceState,
} from "./execution-trace";

export interface IssueExecutionPresence {
  hasTasks: boolean;
  hasActiveTask: boolean;
}

const EMPTY_PRESENCE: IssueExecutionPresence = {
  hasTasks: false,
  hasActiveTask: false,
};

function selectExecutionPresence(tasks: AgentTask[]): IssueExecutionPresence {
  return {
    hasTasks: tasks.length > 0,
    hasActiveTask: tasks.some((task) => isActiveTaskStatus(task.status)),
  };
}

/**
 * Lightweight presence observer for the issue detail shell (tab visibility and
 * default sidebar tab/width). Only observes `issueKeys.tasks` through a tiny
 * structurally-shared boolean projection so 1s `nowMs` timer ticks, streaming
 * `task:message` updates, checkpoint updates, and same-state task refetches
 * trigger zero re-renders on `OrdinaryIssueDetail`.
 */
export function useIssueExecutionPresence(
  issueId: string,
  workspaceId: string,
  enabled: boolean,
): IssueExecutionPresence {
  const { data } = useQuery({
    queryKey: issueKeys.tasks(issueId, workspaceId),
    queryFn: () => api.listTasksByIssue(issueId, { workspaceId }),
    enabled: enabled && !!workspaceId && !!issueId,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    select: selectExecutionPresence,
  });
  return data ?? EMPTY_PRESENCE;
}

interface LiveExecutionZoneContextValue {
  trace: LiveExecutionTraceState;
  setSelectedTaskId: (taskId: string | null) => void;
}

const LiveExecutionZoneContext =
  createContext<LiveExecutionZoneContextValue | null>(null);

function useLiveExecutionZoneContext(): LiveExecutionZoneContextValue | null {
  return useContext(LiveExecutionZoneContext);
}

export interface IssueLiveExecutionZoneProps {
  issue: Pick<Issue, "id" | "assignee_type" | "assignee_id">;
  workspaceId: string;
  enabled: boolean;
  comments: readonly TimelineEntry[];
  children: ReactNode;
}

/**
 * Subscription boundary that owns `useLiveExecutionTrace` (7 queries + 1s
 * `nowMs` tick + WS `task:message` stream observer) and `selectedTaskId`.
 * Because `children` is passed from `OrdinaryIssueDetail`, ticks and streaming
 * chunks re-render ONLY this provider and its explicit consumer slots — never
 * `OrdinaryIssueDetail`, the header, `IssueDescriptionEditor`, the Virtuoso
 * timeline, `IssueSubIssuesSection`, or `IssuePropertiesSidebar`.
 */
export function IssueLiveExecutionZone({
  issue,
  workspaceId,
  enabled,
  comments,
  children,
}: IssueLiveExecutionZoneProps) {
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedTaskId(null);
  }, [issue.id]);

  const trace = useLiveExecutionTrace({
    issue,
    workspaceId,
    enabled,
    selectedTaskId,
    comments,
  });

  const value = useMemo<LiveExecutionZoneContextValue>(
    () => ({ trace, setSelectedTaskId }),
    [trace],
  );

  return (
    <LiveExecutionZoneContext.Provider value={value}>
      {children}
    </LiveExecutionZoneContext.Provider>
  );
}

export const IssueLiveExecutionBannerZone = memo(
  function IssueLiveExecutionBannerZone({
    onOpenTrace,
    tracePanelOpen,
  }: {
    onOpenTrace: () => void;
    tracePanelOpen?: boolean;
  }) {
    const ctx = useLiveExecutionZoneContext();
    if (!ctx) return null;
    return (
      <IssueExecutionBanner
        trace={ctx.trace}
        onOpenTrace={onOpenTrace}
        tracePanelOpen={tracePanelOpen}
      />
    );
  },
);

export const IssueLiveExecutionTabLabel = memo(
  function IssueLiveExecutionTabLabel() {
    const { t } = useT("issues");
    const ctx = useLiveExecutionZoneContext();
    if (!ctx) return null;
    return (
      <>
        {ctx.trace.hasActiveTask && (
          <span className="size-1.5 shrink-0 rounded-full bg-info animate-pulse" />
        )}
        <span className="truncate">
          {ctx.trace.squadRelay
            ? t(($) => $.execution_trace.tab_squad_trace)
            : t(($) => $.execution_trace.tab_live_trace)}
        </span>
      </>
    );
  },
);

export const IssueLiveExecutionSidebarPanel = memo(
  function IssueLiveExecutionSidebarPanel({
    issueId,
    workspaceId,
    identifier,
    onJumpToComment,
    onPrefillComment,
    onOpenTopology,
  }: {
    issueId: string;
    workspaceId: string;
    identifier?: string;
    onJumpToComment?: (commentId: string) => void;
    onPrefillComment?: (markdown: string) => void;
    onOpenTopology?: () => void;
  }) {
    const ctx = useLiveExecutionZoneContext();
    if (!ctx) return null;
    return (
      <ExecutionTracePanel
        issueId={issueId}
        workspaceId={workspaceId}
        identifier={identifier}
        trace={ctx.trace}
        onSelectTask={ctx.setSelectedTaskId}
        onJumpToComment={onJumpToComment}
        onPrefillComment={onPrefillComment}
        onOpenTopology={onOpenTopology}
      />
    );
  },
);
