import { useEffect } from "react";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError } from "../api";
import { useAuthStore } from "../auth";
import { promotePendingChatTask, removePendingChatTask } from "../chat/pending";
import { chatKeys, isTaskMessageTimelineHeld, mergeTaskMessagesBySeq } from "../chat/queries";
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
  TaskCancelledPayload,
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
    const refresh = () => {
      void client.invalidateQueries({ predicate: (query) => belongsToWorkspace(query.queryKey, workspaceId) });
      void client.invalidateQueries({ queryKey: ["inbox-entry"] });
      void client.invalidateQueries({ queryKey: ["inbox-actionable"] });
    };
    const unsubscribe = [subscribeScope("workspace", workspaceId), authenticated(refresh)];
    const events: WSEventType[] = [
      "issue:updated", "issue:deleted", "issue_attachments:changed", "issue_labels:changed",
      "issue_metadata:changed", "issue_properties:changed", "task:queued", "task:dispatch",
      "task:running", "task:waiting_local_directory", "task:completed", "task:failed", "task:cancelled",
      "task:code_review_updated", "task:branch_adopted", "approval:updated",
      "member:added", "member:updated", "member:removed", "agent:status",
      "agent:created", "agent:archived", "agent:restored", "property:created", "property:updated",
    ];
    for (const event of events) unsubscribe.push(subscribe(event, refresh));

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
      if (taskMessageFlushTimer) clearTimeout(taskMessageFlushTimer);
      if (aggregateRefreshTimer) clearTimeout(aggregateRefreshTimer);
      taskMessageBatches.clear();
      for (const dispose of unsubscribe) dispose();
    };
  }, [client, workspaceId, subscribe, subscribeScope, authenticated]);
}
