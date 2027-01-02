"use client";

import type { ComponentProps } from "react";
import type { Agent } from "@multica/core/types";
import { useRegenerateChatQuickActions } from "@multica/core/chat/mutations";
import { PageLoading } from "../../common/page-loading";
import { ChatQueryFeedback } from "./chat-query-feedback";
import { NewChatButton } from "./new-chat-button";
import type { ChatController } from "./use-chat-controller";
import { chatQuickActionsPendingOptions } from "@multica/core/chat/queries";
import { useQuickActionsPendingTimeout } from "@multica/core/chat/use-quick-actions-pending-timeout";
import { useQuickActionsFailureToast } from "./use-quick-actions-failure-toast";
import { useQuery } from "@tanstack/react-query";
import { ChatMessageList, ChatMessageSkeleton } from "./chat-message-list";
import { ChatInput } from "./chat-input";
import { ChatQueue } from "./chat-queue";
import { ChatSessionHeader } from "./chat-session-header";
import { EmptyState } from "./chat-empty-state";
import { OfflineBanner } from "./offline-banner";
import { NoAgentBanner } from "./no-agent-banner";
import { ArchivedAgentBanner } from "./archived-agent-banner";
import { AgentAccessRevokedBanner } from "./agent-access-revoked-banner";
import { RuntimeRequiredBanner } from "./runtime-required-banner";

type HeaderProps = ComponentProps<typeof ChatSessionHeader>;

export function ChatConversation({
  controller: c, onArchive, onSnooze, onUnsnooze, onStart, onProjectChange, header, panel,
}: Pick<HeaderProps, "onArchive" | "onSnooze" | "onUnsnooze"> & {
  controller: ChatController;
  onStart?: (agent: Agent | null) => void;
  onProjectChange: (id: string | null) => void;
  header?: Pick<HeaderProps, "status" | "controls" | "subtitle">;
  panel?: { sessionId: string; visible: boolean; focused: boolean; compact: boolean };
}) {
  const { data: quickActionsPending = null } = useQuery(
    chatQuickActionsPendingOptions(c.activeSessionId ?? ""),
  );
  // Drop a stuck pending marker (dead daemon / failed supplement) so the pill
  // spinner stops and a later refresh starts clean (MUL-5149).
  useQuickActionsPendingTimeout(c.activeSessionId ?? null, quickActionsPending);
  // Toast when an accepted refresh later fails in the daemon (async half).
  useQuickActionsFailureToast(c.activeSessionId ?? null);
  const regenerateQuickActions = useRegenerateChatQuickActions();
  const queuedTasks = c.pendingTask?.queued_tasks ?? [];
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col @container">
      {c.currentSession && (
        <ChatSessionHeader
          session={c.currentSession}
          agent={c.activeAgent}
          {...header}
          onArchive={onArchive}
          onSnooze={onSnooze}
          onUnsnooze={onUnsnooze}
        />
      )}
      <ChatQueryFeedback
        kind="messages"
        failed={c.messagesError}
        hasData={c.messagesHaveData}
        retrying={c.messagesFetching}
        onRetry={() => void c.refetchMessages()}
      />
      {c.showSkeleton ? (
        <PageLoading>
          <ChatMessageSkeleton />
        </PageLoading>
      ) : c.hasMessages ? (
        <ChatMessageList
          key={c.activeSessionId}
          messages={c.messages}
          pendingTask={c.pendingTask}
          availability={c.availability}
          firstItemIndex={c.firstItemIndex}
          hasOlderMessages={c.hasOlderMessages}
          isFetchingOlderMessages={c.isFetchingOlderMessages}
          onLoadOlderMessages={() => void c.fetchOlderMessages()}
          onQuickAction={(action) => c.handleSend(action.prompt)}
          quickActionsDisabled={
            !!c.pendingTaskId ||
            c.isSessionArchived ||
            c.isAgentArchived ||
            c.isAgentAccessRevoked ||
            !c.isAgentRuntimeBound ||
            c.noAgent
          }
          onRegenerateQuickActions={(message) =>
            c.activeSessionId
              ? regenerateQuickActions.mutateAsync({
                  sessionId: c.activeSessionId,
                  messageId: message.id,
                })
              : undefined
          }
          quickActionsPendingMessageId={quickActionsPending?.message_id ?? null}
        />
      ) : c.messagesError ? (
        <div className="flex-1" />
      ) : (
        <EmptyState
          compact={panel?.compact}
          agent={c.activeAgent}
          hasSessions={c.sessions.length > 0}
          onPickPrompt={c.prefillConversationStarter}
          customizeHref={c.customizeConversationStartersHref}
        />
      )}

      {c.isAgentAccessRevoked ? (
        <AgentAccessRevokedBanner agentName={c.activeAgent?.name} />
      ) : c.noAgent ? (
        <NoAgentBanner />
      ) : c.isAgentArchived ? (
        <ArchivedAgentBanner agentName={c.activeAgent?.name} />
      ) : !c.isAgentRuntimeBound && c.activeAgent ? (
        <RuntimeRequiredBanner
          agentId={c.activeAgent.id}
          agentName={c.activeAgent.name}
        />
      ) : (
        <OfflineBanner agentName={c.activeAgent?.name} availability={c.availability} />
      )}

      <ChatQueue
        tasks={queuedTasks}
        headStatus={c.pendingTask?.status}
        onSendNow={c.handleSendQueuedTaskNow}
        sendNowDisabled={c.isAgentAccessRevoked}
        onEdit={c.handleEditQueuedTask}
        onRemove={c.handleRemoveQueuedTask}
        onClear={c.handleClearQueuedTasks}
      />

      <ChatInput
        draftKeyOverride={panel?.sessionId}
        editorKeyOverride={panel?.sessionId}
        isVisible={panel?.visible}
        compact={panel?.compact}
        refocusAfterSend={panel?.focused}
        onSend={c.handleSend}
        restoreDraftRequest={c.restoreDraftRequest}
        conversationStarterRequest={c.conversationStarterRequest}
        onConversationStarterApplied={c.handleConversationStarterApplied}
        onRestoreDraftApplied={c.handleRestoreDraftApplied}
        uploadEnabled={c.uploadEnabled && !c.isAgentAccessRevoked}
        onStop={c.handleStop}
        isRunning={!!c.pendingTaskId}
        isStopping={c.isStopping}
        onEditLastQueued={
          queuedTasks.length > 0
            ? () => {
                const last = queuedTasks[queuedTasks.length - 1];
                if (last) void c.handleEditQueuedTask(last.task_id);
              }
            : undefined
        }
        allowSubmitWhileRunning={c.pendingTask?.supports_queue === true}
        disabled={
          c.isSessionArchived ||
          c.isAgentArchived ||
          c.isAgentAccessRevoked ||
          !c.isAgentRuntimeBound
        }
        noAgent={c.noAgent}
        agentArchived={c.isAgentArchived}
        agentAccessRevoked={c.isAgentAccessRevoked}
        agentRuntimeRequired={!c.isAgentRuntimeBound}
        agentName={c.activeAgent?.name}
        leftAdornment={
          onStart && !c.activeSessionId && c.availableAgents.length > 1 ? (
            <NewChatButton
              agents={c.availableAgents}
              userId={c.user?.id}
              onStart={onStart}
              label={c.activeAgent?.name}
            />
          ) : undefined
        }
        projects={c.projects}
        projectId={c.activeProjectId}
        projectContextUnsupported={c.projectContextUnsupported}
        onProjectChange={onProjectChange}
        isProjectUpdating={c.isProjectUpdating}
        focusRequest={c.focusInputRequest}
      />
    </div>
  );
}
