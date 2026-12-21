import type { SourceCodeKind } from "../types/source-code";

export type SelectionAction = "quote" | "ask" | "create_issue" | "append_issue";
export type SelectionCreateIntent = "create_only" | "create_and_start";
export interface SelectionScope {
  server: string;
  viewerId: string;
  workspaceId: string;
  generation: number;
}
export interface SelectionExcerpt {
  version: 1;
  text: string;
  source:
    | { kind: "issue_description"; issueId: string }
    | { kind: "issue_comment"; issueId: string; commentId: string }
    | { kind: "chat_reply"; sessionId: string; messageId: string }
    | { kind: "collaboration_description"; issueId: string }
    | { kind: "collaboration_comment"; issueId: string; commentId: string }
    | { kind: "collaboration_delivery"; issueId: string; submissionId: string }
    | {
        kind: "source_code";
        projectId: string;
        resourceId: string;
        sourceKind: SourceCodeKind;
        path: string;
        subRepoPath?: string;
        ref?: string;
        startLine?: number;
        endLine?: number;
      };
  label: string;
  locatorPath?: string;
  capturedAt: string;
  visibility: "workspace" | "private_chat" | "collaboration";
}
export type SelectionExecution = "none" | "unconfirmed" | "accepted" | "queued" | "running" | "blocked";
export interface SelectionOperation {
  id: string;
  action: SelectionAction;
  scope: SelectionScope;
  excerpt: SelectionExcerpt;
  draftKey: string;
  revision: number;
  status: "draft" | "submitting" | "saved" | "unknown";
  execution: SelectionExecution;
  handoff: "pending" | "consumed";
  targetId?: string;
  sessionId?: string;
  issueId?: string;
  commentId?: string;
  requestKey?: string;
  messageId?: string;
  taskId?: string;
}
export type SelectionOperationPatch = Partial<Pick<SelectionOperation,
  "targetId" | "sessionId" | "issueId" | "commentId" | "requestKey" | "messageId" | "taskId" | "execution"
>>;

export function sameSelectionScope(a: SelectionScope | null, b: SelectionScope | null): boolean {
  return a !== null && b !== null && a.server === b.server && a.viewerId === b.viewerId &&
    a.workspaceId === b.workspaceId && a.generation === b.generation;
}
export function selectionScopeKey(scope: Pick<SelectionScope, "server" | "viewerId" | "workspaceId">): string {
  return JSON.stringify([scope.server, scope.viewerId, scope.workspaceId]);
}
