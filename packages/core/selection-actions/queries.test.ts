// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { selectionSourceAccessOptions } from "./queries";
import type { SelectionOperation } from "./types";

const mocks = vi.hoisted(() => ({
  getIssue: vi.fn(), listComments: vi.fn(), getChatSession: vi.fn(), listChatMessages: vi.fn(),
  listProjectResources: vi.fn(),
  getCollaborationIssue: vi.fn(), getCollaborationComment: vi.fn(), getCollaborationDeliveryHistory: vi.fn(),
  getSessionScope: vi.fn(() => "session"), current: vi.fn(() => true),
}));
vi.mock("../api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api")>();
  return { api: mocks, ApiError: original.ApiError };
});
vi.mock("./runtime", () => ({ isSelectionScopeCurrent: mocks.current }));

const operation: SelectionOperation = {
  id: "operation", action: "create_issue", draftKey: "selection:operation", revision: 0,
  scope: { server: "server", viewerId: "viewer", workspaceId: "workspace", generation: 1 },
  excerpt: { version: 1, text: "private snapshot", label: "Source", capturedAt: "2026-12-09", visibility: "workspace",
    source: { kind: "issue_description", issueId: "issue" } },
  status: "draft", execution: "none", handoff: "pending",
};
const check = (op = operation) => new QueryClient().fetchQuery(selectionSourceAccessOptions(op));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.current.mockReturnValue(true);
  mocks.getSessionScope.mockReturnValue("session");
  mocks.getIssue.mockResolvedValue({ id: "issue", workspace_id: "workspace" });
  mocks.listComments.mockResolvedValue([{ id: "comment", issue_id: "issue", type: "comment", author_type: "member" }]);
  mocks.getChatSession.mockResolvedValue({ id: "chat", workspace_id: "workspace", creator_id: "viewer" });
  mocks.listChatMessages.mockResolvedValue([{ id: "reply", chat_session_id: "chat", role: "assistant" }]);
  mocks.listProjectResources.mockResolvedValue({
    resources: [{ id: "res-1", project_id: "proj-1", workspace_id: "workspace", resource_type: "github_repo" }],
  });
  mocks.getCollaborationIssue.mockResolvedValue({
    id: "collab-issue",
    capabilities: { read: true },
    delivery: { current: null, latest: { id: "sub-latest", issue_id: "collab-issue" }, has_history: true },
  });
  mocks.getCollaborationComment.mockResolvedValue({
    id: "collab-comment",
    issue_id: "collab-issue",
    deleted_at: null,
  });
  mocks.getCollaborationDeliveryHistory.mockResolvedValue({
    issue_id: "collab-issue",
    items: [{ id: "sub-history", issue_id: "collab-issue" }],
    next_cursor: null,
  });
});

describe("selection source restoration authority", () => {
  it("uses the captured workspace and abort signal, returning only access authority", async () => {
    expect(await check()).toBe(true);
    expect(mocks.getIssue).toHaveBeenCalledWith("issue", { workspaceId: "workspace", signal: expect.any(AbortSignal) });
  });
  it("rejects foreign workspace entities and excluded collaboration issues", async () => {
    mocks.getIssue.mockResolvedValueOnce({ id: "issue", workspace_id: "foreign" });
    expect(await check()).toBe(false);
    mocks.getIssue.mockResolvedValueOnce({ id: "issue", workspace_id: "workspace", collaboration: {} });
    expect(await check()).toBe(false);
  });
  it("requires the source comment to exist and remain an ordinary comment", async () => {
    const op = { ...operation, excerpt: { ...operation.excerpt, source: { kind: "issue_comment" as const, issueId: "issue", commentId: "comment" } } };
    expect(await check(op)).toBe(true);
    mocks.listComments.mockResolvedValueOnce([]);
    expect(await check(op)).toBe(false);
    mocks.listComments.mockResolvedValueOnce([{ id: "comment", issue_id: "issue", type: "comment", author_type: "system" }]);
    expect(await check(op)).toBe(false);
  });
  it("checks private session ownership and persisted assistant source identity", async () => {
    const op = { ...operation, excerpt: { ...operation.excerpt, source: { kind: "chat_reply" as const, sessionId: "chat", messageId: "reply" } } };
    expect(await check(op)).toBe(true);
    mocks.getChatSession.mockResolvedValueOnce({ id: "chat", workspace_id: "workspace", creator_id: "other" });
    expect(await check(op)).toBe(false);
    mocks.listChatMessages.mockResolvedValueOnce([{ id: "reply", chat_session_id: "chat", role: "user" }]);
    expect(await check(op)).toBe(false);
  });
  it("refuses old credentials before the request and late identity changes", async () => {
    mocks.current.mockReturnValueOnce(false);
    await expect(check()).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.getIssue).not.toHaveBeenCalled();
    mocks.getIssue.mockImplementationOnce(async () => {
      mocks.getSessionScope.mockReturnValue("new-session");
      return { id: "issue", workspace_id: "workspace" };
    });
    await expect(check()).rejects.toMatchObject({ name: "AbortError" });
  });
  it("replaces cached authority after denial and does not revive it on a later transient failure", async () => {
    const client = new QueryClient();
    const options = selectionSourceAccessOptions(operation);
    expect(await client.fetchQuery(options)).toBe(true);
    mocks.getIssue.mockRejectedValueOnce(new ApiError("denied", 403, "Forbidden"));
    expect(await client.fetchQuery(options)).toBe(false);
    mocks.getIssue.mockRejectedValueOnce(new ApiError("temporary", 500, "Server Error"));
    await expect(client.fetchQuery(options)).rejects.toMatchObject({ status: 500 });
    expect(client.getQueryData(options.queryKey)).toBe(false);
  });
  it("retains cached authority for transient failures so the existing draft stays mounted", async () => {
    const client = new QueryClient();
    const options = selectionSourceAccessOptions(operation);
    await client.fetchQuery(options);
    mocks.getIssue.mockRejectedValueOnce(new ApiError("temporary", 500, "Server Error"));
    await expect(client.fetchQuery(options)).rejects.toMatchObject({ status: 500 });
    expect(client.getQueryData(options.queryKey)).toBe(true);
  });
  it("propagates access failure without treating cached data as permission", async () => {
    mocks.getIssue.mockRejectedValueOnce(new Error("access denied"));
    await expect(check()).rejects.toThrow("access denied");
    expect(selectionSourceAccessOptions(operation).retry).toBe(false);
  });
  it("validates collaboration description, comment, and delivery sources via collaboration APIs", async () => {
    const descOp: SelectionOperation = {
      ...operation,
      excerpt: {
        ...operation.excerpt,
        visibility: "collaboration",
        source: { kind: "collaboration_description", issueId: "collab-issue" },
      },
    };
    expect(await check(descOp)).toBe(true);
    expect(mocks.getCollaborationIssue).toHaveBeenCalledWith("collab-issue", { signal: expect.any(AbortSignal) });

    mocks.getCollaborationIssue.mockResolvedValueOnce({ id: "collab-issue", capabilities: { read: false } });
    expect(await check(descOp)).toBe(false);

    const commentOp: SelectionOperation = {
      ...operation,
      excerpt: {
        ...operation.excerpt,
        visibility: "collaboration",
        source: { kind: "collaboration_comment", issueId: "collab-issue", commentId: "collab-comment" },
      },
    };
    expect(await check(commentOp)).toBe(true);
    mocks.getCollaborationComment.mockResolvedValueOnce({
      id: "collab-comment",
      issue_id: "collab-issue",
      deleted_at: "2026-12-10T00:00:00Z",
    });
    expect(await check(commentOp)).toBe(false);

    const latestDeliveryOp: SelectionOperation = {
      ...operation,
      excerpt: {
        ...operation.excerpt,
        visibility: "collaboration",
        source: { kind: "collaboration_delivery", issueId: "collab-issue", submissionId: "sub-latest" },
      },
    };
    expect(await check(latestDeliveryOp)).toBe(true);
    expect(mocks.getCollaborationDeliveryHistory).not.toHaveBeenCalled();

    const historyDeliveryOp: SelectionOperation = {
      ...operation,
      excerpt: {
        ...operation.excerpt,
        visibility: "collaboration",
        source: { kind: "collaboration_delivery", issueId: "collab-issue", submissionId: "sub-history" },
      },
    };
    expect(await check(historyDeliveryOp)).toBe(true);
    expect(mocks.getCollaborationDeliveryHistory).toHaveBeenCalledWith(
      "collab-issue",
      { limit: 100, cursor: undefined },
      { signal: expect.any(AbortSignal) },
    );

    const missingDeliveryOp: SelectionOperation = {
      ...operation,
      excerpt: {
        ...operation.excerpt,
        visibility: "collaboration",
        source: { kind: "collaboration_delivery", issueId: "collab-issue", submissionId: "sub-missing" },
      },
    };
    expect(await check(missingDeliveryOp)).toBe(false);
  });

  it("validates source_code excerpts via project resources in the captured workspace", async () => {
    const codeOp: SelectionOperation = {
      ...operation,
      excerpt: {
        ...operation.excerpt,
        visibility: "workspace",
        source: {
          kind: "source_code",
          projectId: "proj-1",
          resourceId: "res-1",
          sourceKind: "github_repo",
          path: "src/app.ts",
          startLine: 10,
          endLine: 15,
        },
      },
    };
    expect(await check(codeOp)).toBe(true);
    expect(mocks.listProjectResources).toHaveBeenCalledWith("proj-1", {
      workspaceId: "workspace",
      signal: expect.any(AbortSignal),
    });

    mocks.listProjectResources.mockResolvedValueOnce({ resources: [] });
    expect(await check(codeOp)).toBe(false);

    mocks.listProjectResources.mockResolvedValueOnce({
      resources: [{ id: "res-1", project_id: "proj-1", workspace_id: "other-ws", resource_type: "github_repo" }],
    });
    expect(await check(codeOp)).toBe(false);
  });
});
