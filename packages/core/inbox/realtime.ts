import { useEffect } from "react";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { agentApprovalKeys } from "../agent-approvals/queries";
import {
  agentTaskSnapshotKeys,
  agentTasksKeys,
  issueExecutionSummaryKeys,
} from "../agents/queries";
import { ApiError } from "../api";
import { useAuthStore } from "../auth";
import { promotePendingChatTask, removePendingChatTask } from "../chat/pending";
import { chatKeys, isTaskMessageTimelineHeld, mergeTaskMessagesBySeq } from "../chat/queries";
import { codeReviewKeys } from "../code-review/queries";
import { propertyKeys } from "../properties/queries";
import { inboxKeys } from "./queries";
import { useOptionalWS } from "../realtime/provider";
import {
  applyChatCancelFinalizedToCache,
  applyChatDoneToCache,
  applyChatMessageToCache,
  applyChatQuickActionsToCache,
  applyChatSessionUpdatedToCache,
  invalidateChatMessageQueries,
  refetchPendingChatAggregate,
} from "../realtime/use-realtime-sync";
import { workspaceKeys } from "../workspace/queries";
import type {
  ChatCancelFinalizedPayload,
  ChatDonePayload,
  ChatMessageEventPayload,
  ChatPendingTask,
  ChatQuickActionsPayload,
  ChatSessionCreatedPayload,
  IssueUpdatedPayload,
  TaskCancelledPayload,
  TaskCodeReviewUpdatedPayload,
  TaskCompletedPayload,
  TaskDispatchPayload,
  TaskFailedPayload,
  TaskMessagePayload,
  TaskQueuedPayload,
  TaskRunningPayload,
  TaskWaitingLocalDirectoryPayload,
  WSEventType,
} from "../types";

const TASK_MESSAGE_FLUSH_MS = 100;
const WORKSPACE_REFRESH_DEBOUNCE_MS = 120;

const DIRECTORY_QUERY_ROOTS = new Set(["properties", "chat"]);
const DIRECTORY_WORKSPACE_SUBKEYS = new Set(["members", "agents", "squads", "skills", "mcp-servers"]);
const TASK_QUERY_ROOTS = new Set(["issues", "tasks", "triage"]);
const TASK_WORKSPACE_SUBKEYS = new Set([
  "agent-task-snapshot",
  "issue-execution-summaries",
  "agent-tasks",
  "working-agents",
]);

function isWorkspaceDirectoryQuery(key: QueryKey, workspaceId: string): boolean {
  if (!belongsToWorkspace(key, workspaceId)) return false;
  if (key[0] === "workspaces" && key[1] === workspaceId) {
    return typeof key[2] === "string" && DIRECTORY_WORKSPACE_SUBKEYS.has(key[2]);
  }
  return typeof key[0] === "string" && DIRECTORY_QUERY_ROOTS.has(key[0]);
}

function isWorkspaceTaskQuery(key: QueryKey, workspaceId: string): boolean {
  if (!belongsToWorkspace(key, workspaceId)) return false;
  if (key[0] === "workspaces" && key[1] === workspaceId) {
    return typeof key[2] === "string" && TASK_WORKSPACE_SUBKEYS.has(key[2]);
  }
  return typeof key[0] === "string" && TASK_QUERY_ROOTS.has(key[0]);
}

function belongsToWorkspace(key: QueryKey, workspaceId: string): boolean {
  return key[1] === workspaceId || key.length > 2 && key.at(-1) === workspaceId;
}

/** Revoke held private snapshots before asking the directory to remove the panel. */
export function denyInboxWorkspace(client: QueryClient, workspaceId: string): void {
  const predicate = (query: { queryKey: QueryKey }) => belongsToWorkspace(query.queryKey, workspaceId);
  void client.cancelQueries({ predicate }, { revert: false });
  const error = new ApiError("Workspace access denied", 403, "Forbidden");
  for (const query of client.getQueryCache().findAll({ predicate })) {
    query.setData(undefined, { manual: true, updatedAt: 0 });
    query.setState({ data: undefined, dataUpdatedAt: 0, error, status: "error" });
  }
  void client.invalidateQueries({ queryKey: workspaceKeys.list() });
  void client.invalidateQueries({ queryKey: ["inbox-entry"] });
  void client.invalidateQueries({ queryKey: ["inbox-actionable"] });
}

/** Reuses the account socket's existing, membership-checked workspace room. */
export function useWorkspaceInboxRealtime(workspaceId: string | null): void {
  const client = useQueryClient();
  const transport = useOptionalWS();
  const subscribe = transport?.subscribe;
  const subscribeScope = transport?.subscribeScope;
  const authenticated = transport?.onAuthenticated;
  useEffect(() => {
    if (!workspaceId || !subscribe || !subscribeScope || !authenticated) return;
    const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const scheduleDebounced = (bucket: string, fn: () => void) => {
      const existing = debounceTimers.get(bucket);
      if (existing) clearTimeout(existing);
      debounceTimers.set(
        bucket,
        setTimeout(() => {
          debounceTimers.delete(bucket);
          fn();
        }, WORKSPACE_REFRESH_DEBOUNCE_MS),
      );
    };

    const invalidateInboxProjections = () => {
      void client.invalidateQueries({ queryKey: inboxKeys.all(workspaceId) });
      void client.invalidateQueries({ queryKey: inboxKeys.unreadSummary() });
      void client.invalidateQueries({ queryKey: ["inbox-entry"] });
      void client.invalidateQueries({ queryKey: ["inbox-actionable"] });
    };

    const refreshAll = () => {
      scheduleDebounced("all", () => {
        void client.invalidateQueries({ predicate: (query) => belongsToWorkspace(query.queryKey, workspaceId) });
        void client.invalidateQueries({ queryKey: ["inbox-entry"] });
        void client.invalidateQueries({ queryKey: ["inbox-actionable"] });
      });
    };

    const invalidateIssueDomain = (includeInbox: boolean) => {
      scheduleDebounced("issues", () => {
        void client.invalidateQueries({
          predicate: (query) => {
            if (!belongsToWorkspace(query.queryKey, workspaceId)) return false;
            return !isWorkspaceDirectoryQuery(query.queryKey, workspaceId);
          },
        });
      });
      if (includeInbox) {
        scheduleDebounced("inbox", invalidateInboxProjections);
      }
    };

    const invalidateTaskDomain = (includeInbox: boolean) => {
      scheduleDebounced("tasks", () => {
        void client.invalidateQueries({ queryKey: agentTaskSnapshotKeys.all(workspaceId) });
        void client.invalidateQueries({ queryKey: issueExecutionSummaryKeys.all(workspaceId) });
        void client.invalidateQueries({ queryKey: agentTasksKeys.all(workspaceId) });
        void client.invalidateQueries({
          predicate: (query) => isWorkspaceTaskQuery(query.queryKey, workspaceId),
        });
      });
      if (includeInbox) {
        scheduleDebounced("inbox", invalidateInboxProjections);
      }
    };

    const invalidateDirectoryDomain = (root: "members" | "agents" | "properties") => {
      scheduleDebounced(`dir:${root}`, () => {
        if (root === "members") {
          void client.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) });
        } else if (root === "agents") {
          void client.invalidateQueries({ queryKey: workspaceKeys.agents(workspaceId) });
        } else {
          void client.invalidateQueries({ queryKey: propertyKeys.all(workspaceId) });
        }
      });
    };

    const unsubscribe = [subscribeScope("workspace", workspaceId), authenticated(refreshAll)];

    // Issue domain events
    unsubscribe.push(subscribe("issue:updated", (p) => {
      const payload = p as IssueUpdatedPayload | undefined;
      invalidateIssueDomain(Boolean(payload?.status_changed));
    }));
    unsubscribe.push(subscribe("issue:deleted", () => invalidateIssueDomain(true)));
    const issueMetaEvents: WSEventType[] = [
      "issue_attachments:changed",
      "issue_labels:changed",
      "issue_metadata:changed",
      "issue_properties:changed",
    ];
    for (const event of issueMetaEvents) {
      unsubscribe.push(subscribe(event, () => invalidateIssueDomain(false)));
    }

    // Task lifecycle events (non-terminal updates do not churn actionable inbox)
    const nonTerminalTaskEvents: WSEventType[] = [
      "task:queued",
      "task:dispatch",
      "task:running",
      "task:waiting_local_directory",
    ];
    for (const event of nonTerminalTaskEvents) {
      unsubscribe.push(subscribe(event, () => invalidateTaskDomain(false)));
    }
    const terminalTaskEvents: WSEventType[] = [
      "task:completed",
      "task:failed",
      "task:cancelled",
    ];
    for (const event of terminalTaskEvents) {
      unsubscribe.push(subscribe(event, () => invalidateTaskDomain(true)));
    }

    // HITL gate events
    unsubscribe.push(subscribe("task:code_review_updated", (p) => {
      const payload = p as Partial<TaskCodeReviewUpdatedPayload> | undefined;
      if (payload?.task_id) {
        void client.invalidateQueries({ queryKey: codeReviewKeys.taskRoot(workspaceId, payload.task_id) });
      }
      if (payload?.issue_id) {
        void client.invalidateQueries({ queryKey: codeReviewKeys.issueRounds(workspaceId, payload.issue_id) });
      }
      if (payload?.is_final || payload?.review_status !== undefined) {
        scheduleDebounced("inbox", invalidateInboxProjections);
      }
    }));
    unsubscribe.push(subscribe("task:branch_adopted", () => {
      invalidateTaskDomain(true);
    }));
    unsubscribe.push(subscribe("approval:updated", () => {
      scheduleDebounced("approvals", () => {
        void client.invalidateQueries({ queryKey: agentApprovalKeys.all(workspaceId) });
      });
      scheduleDebounced("inbox", invalidateInboxProjections);
    }));

    // Directory metadata events — never churn inbox projections
    for (const event of ["member:added", "member:updated", "member:removed"] as WSEventType[]) {
      unsubscribe.push(subscribe(event, () => invalidateDirectoryDomain("members")));
    }
    for (const event of ["agent:status", "agent:created", "agent:archived", "agent:restored"] as WSEventType[]) {
      unsubscribe.push(subscribe(event, () => invalidateDirectoryDomain("agents")));
    }
    for (const event of ["property:created", "property:updated"] as WSEventType[]) {
      unsubscribe.push(subscribe(event, () => invalidateDirectoryDomain("properties")));
    }

    // Floating chat realtime sync scoped explicitly to this workspace panel.
    const taskMessageBatches = new Map<string, TaskMessagePayload[]>();
    let taskMessageFlushTimer: ReturnType<typeof setTimeout> | null = null;
    let aggregateRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    const flushTaskMessages = () => {
      taskMessageFlushTimer = null;
      for (const [taskId, batch] of taskMessageBatches) {
        if (!isTaskMessageTimelineHeld(client, taskId)) continue;
        client.setQueriesData<TaskMessagePayload[]>(
          { queryKey: chatKeys.taskMessages(taskId) },
          (old = []) => mergeTaskMessagesBySeq(old, batch),
        );
      }
      taskMessageBatches.clear();
    };
    const invalidatePendingAggregate = () => {
      if (aggregateRefreshTimer) clearTimeout(aggregateRefreshTimer);
      aggregateRefreshTimer = setTimeout(() => {
        aggregateRefreshTimer = null;
        refetchPendingChatAggregate(client, workspaceId);
      }, 750);
    };
    const invalidateSessionLists = () => {
      void client.invalidateQueries({ queryKey: chatKeys.sessions(workspaceId) });
    };

    unsubscribe.push(subscribe("task:message", (p) => {
      const payload = p as TaskMessagePayload;
      if (!isTaskMessageTimelineHeld(client, payload.task_id)) return;
      const batch = taskMessageBatches.get(payload.task_id);
      if (batch) batch.push(payload);
      else taskMessageBatches.set(payload.task_id, [payload]);
      if (!taskMessageFlushTimer) {
        taskMessageFlushTimer = setTimeout(flushTaskMessages, TASK_MESSAGE_FLUSH_MS);
      }
    }));
    unsubscribe.push(subscribe("chat:message", (p) => {
      applyChatMessageToCache(client, p as ChatMessageEventPayload);
    }));
    unsubscribe.push(subscribe("chat:done", (p) => {
      applyChatDoneToCache(client, p as ChatDonePayload);
      invalidateSessionLists();
    }));
    unsubscribe.push(subscribe("chat:quick_actions", (p) => {
      void applyChatQuickActionsToCache(client, p as ChatQuickActionsPayload);
    }));
    unsubscribe.push(subscribe("chat:cancel_finalized", (p) => {
      const payload = p as ChatCancelFinalizedPayload;
      applyChatCancelFinalizedToCache(client, payload, useAuthStore.getState?.()?.user?.id);
      if (payload.outcome === "stopped") invalidateSessionLists();
    }));
    unsubscribe.push(subscribe("task:queued", (p) => {
      const payload = p as TaskQueuedPayload;
      if (!payload.chat_session_id) return;
      void client.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    }));
    unsubscribe.push(subscribe("task:dispatch", (p) => {
      const payload = p as TaskDispatchPayload;
      if (!payload.chat_session_id) return;
      client.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => promotePendingChatTask(old, payload.task_id, "running"),
      );
      invalidateChatMessageQueries(client, payload.chat_session_id);
      void client.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    }));
    unsubscribe.push(subscribe("task:running", (p) => {
      const payload = p as TaskRunningPayload;
      if (!payload.chat_session_id) return;
      client.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => promotePendingChatTask(old, payload.task_id, "running"),
      );
      invalidateChatMessageQueries(client, payload.chat_session_id);
      void client.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    }));
    unsubscribe.push(subscribe("task:waiting_local_directory", (p) => {
      const payload = p as TaskWaitingLocalDirectoryPayload;
      if (!payload.chat_session_id) return;
      client.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => promotePendingChatTask(old, payload.task_id, "waiting_local_directory", undefined, payload.wait_reason),
      );
      invalidateChatMessageQueries(client, payload.chat_session_id);
      void client.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    }));
    unsubscribe.push(subscribe("task:cancelled", (p) => {
      const payload = p as TaskCancelledPayload;
      if (!payload.chat_session_id) return;
      client.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => removePendingChatTask(old, payload.task_id),
      );
      void client.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidateChatMessageQueries(client, payload.chat_session_id);
      invalidatePendingAggregate();
      invalidateSessionLists();
    }));
    unsubscribe.push(subscribe("task:completed", (p) => {
      const payload = p as TaskCompletedPayload;
      if (!payload.chat_session_id) return;
      client.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => removePendingChatTask(old, payload.task_id),
      );
      void client.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
    }));
    unsubscribe.push(subscribe("task:failed", (p) => {
      const payload = p as TaskFailedPayload;
      if (!payload.chat_session_id) return;
      client.setQueryData<ChatPendingTask>(
        chatKeys.pendingTask(payload.chat_session_id),
        (old) => removePendingChatTask(old, payload.task_id),
      );
      invalidateChatMessageQueries(client, payload.chat_session_id);
      void client.invalidateQueries({ queryKey: chatKeys.pendingTask(payload.chat_session_id) });
      invalidatePendingAggregate();
      invalidateSessionLists();
    }));
    unsubscribe.push(subscribe("chat:session_read", () => {
      invalidateSessionLists();
    }));
    unsubscribe.push(subscribe("chat:session_created", (p) => {
      const payload = p as ChatSessionCreatedPayload;
      if (payload.workspace_id !== workspaceId) return;
      invalidateSessionLists();
    }));
    unsubscribe.push(subscribe("chat:session_updated", (p) => {
      applyChatSessionUpdatedToCache(client, workspaceId, p as Parameters<typeof applyChatSessionUpdatedToCache>[2]);
    }));
    unsubscribe.push(subscribe("chat:session_deleted", (p) => {
      const payload = p as { chat_session_id: string };
      client.setQueryData(chatKeys.sessions(workspaceId), (old?: { id: string }[]) =>
        old?.filter((s) => s.id !== payload.chat_session_id),
      );
    }));

    unsubscribe.push(subscribe("subscribe_error", (payload) => {
      if (payload && typeof payload === "object" && "scope" in payload && payload.scope === "workspace" &&
        "id" in payload && payload.id === workspaceId && "error" in payload && payload.error === "forbidden") denyInboxWorkspace(client, workspaceId);
    }));
    unsubscribe.push(subscribe("collaboration:source_access_changed", (payload) => {
      if (payload && typeof payload === "object" && "workspace_id" in payload && payload.workspace_id === workspaceId) denyInboxWorkspace(client, workspaceId);
    }));
    unsubscribe.push(subscribe("workspace:deleted", (payload) => {
      if (payload && typeof payload === "object" && "workspace_id" in payload && payload.workspace_id === workspaceId) denyInboxWorkspace(client, workspaceId);
    }));
    return () => {
      for (const timer of debounceTimers.values()) clearTimeout(timer);
      debounceTimers.clear();
      if (taskMessageFlushTimer) clearTimeout(taskMessageFlushTimer);
      if (aggregateRefreshTimer) clearTimeout(aggregateRefreshTimer);
      taskMessageBatches.clear();
      for (const dispose of unsubscribe) dispose();
    };
  }, [client, workspaceId, subscribe, subscribeScope, authenticated]);
}
