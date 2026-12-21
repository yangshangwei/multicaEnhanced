import { queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "../api";
import { isSelectionScopeCurrent } from "./runtime";
import type { SelectionOperation } from "./types";

/** Revalidate access before revealing a restored private excerpt. Read content
 * remains in Query's request lifetime and never becomes submission material. */
export function selectionSourceAccessOptions(operation: SelectionOperation) {
  const { scope, excerpt } = operation;
  const sessionScope = api.getSessionScope();
  return queryOptions({
    queryKey: ["selection-source-access", scope.server, scope.viewerId, scope.workspaceId, scope.generation, operation.id],
    queryFn: async ({ signal }): Promise<boolean> => {
      const assertCurrent = () => {
        if (!isSelectionScopeCurrent(scope) || sessionScope !== api.getSessionScope()) {
          throw new DOMException("Selection source scope changed", "AbortError");
        }
      };
      assertCurrent();
      try {
        const options = { workspaceId: scope.workspaceId, signal };
        const source = excerpt.source;
        let available = false;
        if (source.kind === "chat_reply") {
          const session = await api.getChatSession(source.sessionId, options);
          assertCurrent();
          if (session.id !== source.sessionId || session.workspace_id !== scope.workspaceId ||
            session.creator_id !== scope.viewerId || session.channel_source) return false;
          const messages = await api.listChatMessages(source.sessionId, options);
          assertCurrent();
          available = messages.some((message) => message.id === source.messageId &&
            message.chat_session_id === source.sessionId && message.role === "assistant" &&
            !message.failure_reason && message.message_kind !== "no_response");
        } else if (
          source.kind === "collaboration_description" ||
          source.kind === "collaboration_comment" ||
          source.kind === "collaboration_delivery"
        ) {
          const issue = await api.getCollaborationIssue(source.issueId, { signal });
          assertCurrent();
          if (!issue || issue.id !== source.issueId || issue.capabilities.read !== true) return false;
          if (source.kind === "collaboration_description") {
            available = true;
          } else if (source.kind === "collaboration_comment") {
            const comment = await api.getCollaborationComment(source.issueId, source.commentId, { signal });
            assertCurrent();
            available = Boolean(
              comment &&
              comment.id === source.commentId &&
              comment.issue_id === source.issueId &&
              comment.deleted_at === null,
            );
          } else {
            if (
              issue.delivery?.latest?.id === source.submissionId ||
              issue.delivery?.current?.id === source.submissionId
            ) {
              available = true;
            } else if (issue.delivery?.has_history) {
              let cursor: string | undefined;
              for (let pageIndex = 0; pageIndex < 50; pageIndex++) {
                const page = await api.getCollaborationDeliveryHistory(source.issueId, { limit: 100, cursor }, { signal });
                assertCurrent();
                if (!page) break;
                if (page.items.some((item) => item.id === source.submissionId && item.issue_id === source.issueId)) {
                  available = true;
                  break;
                }
                if (!page.next_cursor) break;
                cursor = page.next_cursor;
              }
            }
          }
        } else if (source.kind === "source_code") {
          const response = await api.listProjectResources(source.projectId, options);
          assertCurrent();
          available = response.resources.some(
            (resource) =>
              resource.id === source.resourceId &&
              resource.project_id === source.projectId &&
              resource.workspace_id === scope.workspaceId &&
              resource.resource_type === source.sourceKind,
          );
        } else {
          const issue = await api.getIssue(source.issueId, options);
          assertCurrent();
          if (issue.id !== source.issueId || issue.workspace_id !== scope.workspaceId || issue.collaboration) return false;
          if (source.kind === "issue_description") available = true;
          else {
            const comments = await api.listComments(source.issueId, options);
            assertCurrent();
            available = comments.some((comment) => comment.id === source.commentId &&
              comment.issue_id === source.issueId && comment.type === "comment" && comment.author_type !== "system");
          }
        }
        return available;
      } catch (error) {
        assertCurrent();
        // A definitive denial replaces previously cached authority. Later
        // transport errors must never revive that private source snapshot.
        if (error instanceof ApiError && !error.isStaleAuthResponse && [401, 403, 404, 410].includes(error.status)) return false;
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
}
