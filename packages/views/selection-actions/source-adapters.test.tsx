import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CollaborationComment } from "@multica/core/collaboration";
import type { ChatMessage, TimelineEntry } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import {
  ChatReplySelectionSource,
  CollaborationCommentSelectionSource,
  CollaborationDeliverySelectionSource,
  CollaborationDescriptionSelectionSource,
  CommentSelectionSource,
  SourceCodeSelectionSource,
} from "./source-adapters";

const mocks = vi.hoisted(() => ({
  scope: { server: "server", viewerId: "viewer", workspaceId: "workspace", generation: 1 },
  workspaceScope: { id: "workspace", slug: "team" } as { id: string; slug: string } | null,
  begin: vi.fn(),
}));
vi.mock("@multica/core/paths", async (original) => ({
  ...await original<typeof import("@multica/core/paths")>(),
  useCurrentWorkspace: () => ({ id: "workspace", slug: "team" }),
  useWorkspaceScope: () => mocks.workspaceScope,
}));
vi.mock("@multica/core/selection-actions", () => ({
  captureSelectionScope: () => mocks.scope,
  isSelectionScopeCurrent: () => true,
  useSelectionActionStore: Object.assign(
    (selector: (state: { scope: typeof mocks.scope }) => unknown) => selector({ scope: mocks.scope }),
    { getState: () => ({ hydrate: async () => true, begin: mocks.begin }) },
  ),
}));
const comment: TimelineEntry = { type: "comment", id: "comment", actor_type: "user", actor_id: "user", created_at: "2026-12-09" };
const reply: ChatMessage = { id: "message", role: "assistant", chat_session_id: "session", task_id: null, content: "reply", created_at: "2026-12-09" };
function select(element: HTMLElement) {
  const range = document.createRange(); range.selectNodeContents(element);
  const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  fireEvent.pointerUp(element);
}
beforeEach(() => {
  mocks.workspaceScope = { id: "workspace", slug: "team" };
  mocks.begin.mockReset().mockReturnValue({ id: "operation" });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect(20, 20, 80, 20) });
});

describe("selection source adapters", () => {
  it("enables only ordinary comments and preserves their content DOM when eligibility changes", () => {
    const view = renderWithI18n(<CommentSelectionSource issueId="issue" entry={comment}><p>comment text</p></CommentSelectionSource>);
    const content = screen.getByText("comment text"); select(content); expect(screen.getByRole("toolbar")).toBeInTheDocument();
    view.rerender(<CommentSelectionSource issueId="issue" entry={{ ...comment, comment_type: "system" }}><p>comment text</p></CommentSelectionSource>);
    select(content); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument(); expect(screen.getByText("comment text")).toBe(content);
    view.rerender(<CommentSelectionSource issueId="issue" entry={{ ...comment, type: "activity" }}><p>comment text</p></CommentSelectionSource>);
    select(content); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  });
  it("keeps streamed content mounted and only registers a completed assistant reply", () => {
    const view = renderWithI18n(<ChatReplySelectionSource><p>reply text</p></ChatReplySelectionSource>);
    const content = screen.getByText("reply text"); select(content); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    view.rerender(<ChatReplySelectionSource message={reply}><p>reply text</p></ChatReplySelectionSource>);
    expect(screen.getByText("reply text")).toBe(content); select(content); expect(screen.getByRole("toolbar")).toBeInTheDocument();
    view.rerender(<ChatReplySelectionSource message={{ ...reply, role: "user" }}><p>reply text</p></ChatReplySelectionSource>);
    select(content); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    view.rerender(<ChatReplySelectionSource message={{ ...reply, message_kind: "no_response" }}><p>reply text</p></ChatReplySelectionSource>);
    select(content); expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  });
  it("hands off a private reply snapshot with its existing session locator", async () => {
    renderWithI18n(<ChatReplySelectionSource message={reply}><p>reply text</p></ChatReplySelectionSource>);
    select(screen.getByText("reply text"));
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(mocks.begin).toHaveBeenCalledWith("create_issue", expect.objectContaining({
      text: "reply text", visibility: "private_chat", locatorPath: "/team/chat?session=session",
      source: { kind: "chat_reply", sessionId: "session", messageId: "message" },
    }), mocks.scope));
  });
  it("captures collaboration description, comment, and delivery with account locators only when a workspace scope is bound", async () => {
    const issueId = "00000000-0000-4000-8000-000000000001";
    const commentId = "00000000-0000-4000-8000-000000000002";
    const submissionId = "00000000-0000-4000-8000-000000000003";
    const collabComment = { id: commentId, deleted_at: null } as unknown as CollaborationComment;

    mocks.workspaceScope = null;
    const noWs = renderWithI18n(
      <CollaborationDescriptionSelectionSource issueId={issueId} issueTitle="Collab task">
        <p>collab description</p>
      </CollaborationDescriptionSelectionSource>,
    );
    select(screen.getByText("collab description"));
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    noWs.unmount();

    mocks.workspaceScope = { id: "workspace", slug: "team" };
    const descView = renderWithI18n(
      <CollaborationDescriptionSelectionSource issueId={issueId} issueTitle="Collab task">
        <p>collab description</p>
      </CollaborationDescriptionSelectionSource>,
    );
    select(screen.getByText("collab description"));
    fireEvent.click(screen.getByRole("button", { name: "Ask about this" }));
    await waitFor(() => expect(mocks.begin).toHaveBeenCalledWith("ask", expect.objectContaining({
      text: "collab description",
      visibility: "collaboration",
      locatorPath: `/account?view=participating&issue=${issueId}#description`,
      source: { kind: "collaboration_description", issueId },
    }), mocks.scope));
    descView.unmount();

    const commentView = renderWithI18n(
      <CollaborationCommentSelectionSource issueId={issueId} issueTitle="Collab task" comment={collabComment}>
        <p>collab comment</p>
      </CollaborationCommentSelectionSource>,
    );
    select(screen.getByText("collab comment"));
    fireEvent.click(screen.getByRole("button", { name: "Quote in chat" }));
    await waitFor(() => expect(mocks.begin).toHaveBeenCalledWith("quote", expect.objectContaining({
      text: "collab comment",
      visibility: "collaboration",
      locatorPath: `/account?view=participating&issue=${issueId}#comment-${commentId}`,
      source: { kind: "collaboration_comment", issueId, commentId },
    }), mocks.scope));
    commentView.rerender(
      <CollaborationCommentSelectionSource issueId={issueId} issueTitle="Collab task" comment={{ ...collabComment, deleted_at: "2026-12-10T00:00:00Z" }}>
        <p>collab comment</p>
      </CollaborationCommentSelectionSource>,
    );
    select(screen.getByText("collab comment"));
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    commentView.unmount();

    renderWithI18n(
      <CollaborationDeliverySelectionSource issueId={issueId} issueTitle="Collab task" submissionId={submissionId}>
        <p>delivery result</p>
      </CollaborationDeliverySelectionSource>,
    );
    select(screen.getByText("delivery result"));
    fireEvent.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(mocks.begin).toHaveBeenCalledWith("create_issue", expect.objectContaining({
      text: "delivery result",
      visibility: "collaboration",
      locatorPath: `/account?view=participating&issue=${issueId}#delivery-${submissionId}`,
      source: { kind: "collaboration_delivery", issueId, submissionId },
    }), mocks.scope));
  });

  it("captures source_code selections with computed 1-based line ranges and deep-link locators", async () => {
    renderWithI18n(
      <SourceCodeSelectionSource
        projectId="proj-1"
        resourceId="res-1"
        sourceKind="github_repo"
        path="src/auth/login.ts"
        refName="main"
      >
        <code>{"line 1\nconst token = sign();\nreturn token;\nline 4"}</code>
      </SourceCodeSelectionSource>,
    );
    const codeEl = document.querySelector("code")!;
    const textNode = codeEl.firstChild!;
    const range = document.createRange();
    // Select across lines 2 and 3.
    range.setStart(textNode, 7);
    range.setEnd(textNode, 41);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.pointerUp(codeEl);

    fireEvent.click(screen.getByRole("button", { name: "Ask about this" }));
    await waitFor(() => expect(mocks.begin).toHaveBeenCalledWith("ask", expect.objectContaining({
      text: "const token = sign();\nreturn token",
      visibility: "workspace",
      label: "Source code · src/auth/login.ts:L2-L3",
      locatorPath: "/team/projects/proj-1/code?resource=res-1&path=src%2Fauth%2Flogin.ts&ref=main&line=2&endLine=3",
      source: {
        kind: "source_code",
        projectId: "proj-1",
        resourceId: "res-1",
        sourceKind: "github_repo",
        path: "src/auth/login.ts",
        ref: "main",
        startLine: 2,
        endLine: 3,
      },
    }), mocks.scope));
  });

  it("offers Copy path:line and Copy link actions in the source_code selection floating toolbar", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderWithI18n(
      <SourceCodeSelectionSource
        projectId="proj-1"
        resourceId="res-1"
        sourceKind="github_repo"
        path="src/auth/login.ts"
        refName="main"
      >
        <code>{"line 1\nconst token = sign();\nreturn token;\nline 4"}</code>
      </SourceCodeSelectionSource>,
    );
    const codeEl = document.querySelector("code")!;
    const textNode = codeEl.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 7);
    range.setEnd(textNode, 41);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.pointerUp(codeEl);

    fireEvent.click(screen.getByRole("button", { name: "Copy path:line" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("src/auth/login.ts:L2-L3");
    });

    // Re-trigger selection overlay to test Copy link.
    fireEvent.pointerUp(codeEl);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenLastCalledWith(
        expect.stringContaining("/team/projects/proj-1/code?resource=res-1&path=src%2Fauth%2Flogin.ts&ref=main&line=2&endLine=3"),
      );
    });
  });
});
