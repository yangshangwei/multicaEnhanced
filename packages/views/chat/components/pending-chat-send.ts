import { useQuery, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { enqueuePendingChatTask, type PendingChatSend } from "@multica/core/chat/pending";
import { chatKeys, pendingChatSendOptions } from "@multica/core/chat/queries";
import type { Attachment, ChatMessage, ChatMessagesPage, ChatPendingTask } from "@multica/core/types";
import { createSafeId } from "@multica/core/utils";

// Keep the temporary message separate from the server snapshots, so reads
// during a reconnect can refresh history without removing a pending send.
export function usePendingChatSend(
  workspaceId: string,
  sessionId: string | null,
  messages: ChatMessage[],
  pendingTask: ChatPendingTask | undefined,
) {
  const { data } = useQuery(pendingChatSendOptions(workspaceId, sessionId ?? ""));
  if (!data?.message) return { messages, pendingTask };
  const { message, previousMessageId } = data;
  // Realtime can deliver the user row before the POST returns. Only consider
  // rows after the send boundary so a repeated prompt still gets its own bubble.
  const boundary = messages.findIndex((row) => row.id === previousMessageId);
  const echo = (!previousMessageId || boundary >= 0) && messages.find((row, index) =>
    index > boundary && row.chat_session_id === message.chat_session_id &&
    row.role === "user" && row.content === message.content,
  );
  let visible = messages;
  if (!echo) {
    visible = [...messages, message];
  } else if (!echo.attachments && message.attachments?.length) {
    // The realtime payload omits attachments until the history refetch.
    visible = messages.map((row) => row === echo ? { ...row, attachments: message.attachments } : row);
  }
  return {
    messages: visible,
    pendingTask: pendingTask?.task_id ? pendingTask : enqueuePendingChatTask(pendingTask, {
      task_id: message.task_id,
      status: "queued",
      created_at: message.created_at,
      message_id: message.id,
      content: message.content,
    }),
  };
}

export function beginPendingChatSend(
  client: QueryClient,
  workspaceId: string,
  sessionId: string,
  content: string,
  attachments: Attachment[],
) {
  const key = chatKeys.pendingSend(workspaceId, sessionId);
  if (client.getQueryData<PendingChatSend | null>(key)) return null;
  const nonce = createSafeId();
  const message: PendingChatSend["message"] = {
    id: "optimistic-msg:" + nonce,
    task_id: "optimistic-task:" + nonce,
    chat_session_id: sessionId,
    role: "user",
    content,
    created_at: new Date().toISOString(),
    attachments,
  };
  const history = client.getQueryData<InfiniteData<ChatMessagesPage>>(chatKeys.messagesPage(sessionId));
  const previousMessageId = history?.pages[0]?.messages.at(-1)?.id;
  client.setQueryData<PendingChatSend>(key, { message, previousMessageId });
  return message;
}

export function requestPendingChatSendStop(client: QueryClient, workspaceId: string, sessionId: string, taskId: string) {
  client.setQueryData<PendingChatSend | null>(chatKeys.pendingSend(workspaceId, sessionId), (send) =>
    send?.message.task_id === taskId ? { ...send, stopRequested: true } : send,
  );
}

export function finishPendingChatSend(client: QueryClient, workspaceId: string, message: PendingChatSend["message"]) {
  const key = chatKeys.pendingSend(workspaceId, message.chat_session_id);
  const send = client.getQueryData<PendingChatSend | null>(key);
  if (send?.message.id !== message.id) return false;
  client.setQueryData(key, null);
  return send.stopRequested === true;
}
