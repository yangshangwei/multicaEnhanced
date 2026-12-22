import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@multica/core/i18n/react";
import { api } from "@multica/core/api";
import type { AgentTask, TaskCodeReviewSummary } from "@multica/core/types";
import enCommon from "../locales/en/common.json";
import enIssues from "../locales/en/issues.json";
import { TaskCodeReviewDialog } from "./task-code-review-dialog";

const TEST_RESOURCES = { en: { common: enCommon, issues: enIssues } };

// Pure unified diff parsing & split pairing matrix lives in parse-unified-diff.test.ts.

vi.mock("@multica/core/api", () => ({
  api: {
    getTaskCodeReview: vi.fn(),
    listIssueCodeReviewRounds: vi.fn(),
    getTaskCodeReviewFileDiff: vi.fn(),
    createTaskCodeReviewComment: vi.fn(),
    updateTaskCodeReviewComment: vi.fn(),
    deleteTaskCodeReviewComment: vi.fn(),
    submitTaskCodeReview: vi.fn(),
    getTaskCodeReviewPRContext: vi.fn(),
    createOrUpdateTaskCodeReviewPR: vi.fn(),
    listIssuePullRequests: vi.fn(),
  },
}));

vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "user-1", name: "Alice" } };
  return {
    useAuthStore: Object.assign(
      (selector: (s: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});

vi.mock("@multica/core/hooks", () => ({
  useOptionalWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/github", () => ({
  issuePullRequestsOptions: (issueId: string, wsId: string) => ({
    queryKey: ["github", "pull-requests", wsId, issueId],
    queryFn: () => api.listIssuePullRequests(issueId),
  }),
}));

vi.mock("@multica/core/workspace/queries", () => ({
  memberListOptions: (wsId: string) => ({
    queryKey: ["workspace", wsId, "members"],
    queryFn: async () => [
      { id: "m-1", workspace_id: wsId, user_id: "user-1", role: "admin" },
    ],
  }),
  workspaceListOptions: () => ({
    queryKey: ["workspaces"],
    queryFn: async () => [{ id: "ws-1", slug: "ws-1", name: "Workspace 1" }],
  }),
}));

const baseTask: AgentTask = {
  id: "task-1",
  agent_id: "agent-1",
  runtime_id: "rt-1",
  issue_id: "issue-1",
  status: "running",
  priority: 0,
  dispatched_at: null,
  started_at: "2026-12-16T10:00:00Z",
  completed_at: null,
  result: null,
  error: null,
  created_at: "2026-12-16T10:00:00Z",
  branch_name: "main",
  relative_work_dir: "multica-0.4.37",
};

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </I18nProvider>,
  );
}

describe("TaskCodeReviewDialog", () => {
  const getTaskCodeReview = vi.mocked(api.getTaskCodeReview);
  const listIssueCodeReviewRounds = vi.mocked(api.listIssueCodeReviewRounds);
  const getTaskCodeReviewFileDiff = vi.mocked(api.getTaskCodeReviewFileDiff);
  const createTaskCodeReviewComment = vi.mocked(api.createTaskCodeReviewComment);
  const updateTaskCodeReviewComment = vi.mocked(api.updateTaskCodeReviewComment);
  const deleteTaskCodeReviewComment = vi.mocked(api.deleteTaskCodeReviewComment);
  const submitTaskCodeReview = vi.mocked(api.submitTaskCodeReview);
  const getTaskCodeReviewPRContext = vi.mocked(api.getTaskCodeReviewPRContext);
  const createOrUpdateTaskCodeReviewPR = vi.mocked(
    api.createOrUpdateTaskCodeReviewPR,
  );
  const listIssuePullRequests = vi.mocked(api.listIssuePullRequests);

  beforeEach(() => {
    getTaskCodeReview.mockReset();
    listIssueCodeReviewRounds.mockReset();
    getTaskCodeReviewFileDiff.mockReset();
    createTaskCodeReviewComment.mockReset();
    updateTaskCodeReviewComment.mockReset();
    deleteTaskCodeReviewComment.mockReset();
    submitTaskCodeReview.mockReset();
    getTaskCodeReviewPRContext.mockReset();
    createOrUpdateTaskCodeReviewPR.mockReset();
    listIssuePullRequests.mockReset();
    listIssueCodeReviewRounds.mockResolvedValue({
      issue_id: "issue-1",
      rounds: [],
      open_comments: [],
    });
    listIssuePullRequests.mockResolvedValue({ pull_requests: [] });
  });

  it("renders live in-place review, disclosure banner, read-only PR context, and file diff", async () => {
    const summary: TaskCodeReviewSummary = {
      available: true,
      task_id: "task-1",
      issue_id: "issue-1",
      execution_mode: "in_place",
      git_branch: "main",
      relative_work_dir: "multica-0.4.37",
      attribution_mode: "in_place_window_net_diff",
      concurrent_edit_detected: false,
      is_final: false,
      total_files: 2,
      total_additions: 5,
      total_deletions: 1,
      truncated: false,
      snapshot_seq: 2,
      repos: [],
      files: [
        {
          id: "file-1",
          path: "src/app.ts",
          status: "modified",
          additions: 5,
          deletions: 1,
          is_binary: false,
          truncated: false,
        },
        {
          id: "file-2",
          path: "assets/logo.png",
          status: "added",
          additions: 0,
          deletions: 0,
          is_binary: true,
          truncated: false,
        },
      ],
    };
    getTaskCodeReview.mockResolvedValue(summary);
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "file-1",
      path: "src/app.ts",
      status: "modified",
      additions: 5,
      deletions: 1,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,2 +1,3 @@\n keep\n-oldLine\n+newLine\n",
    });
    listIssuePullRequests.mockResolvedValue({
      pull_requests: [
        {
          id: "pr-1",
          number: 814,
          title: "feat(code-review): in-app review",
          state: "open",
          html_url: "https://github.com/org/repo/pull/814",
        } as never,
      ],
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={baseTask}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    expect(await screen.findByTestId("code-review-live-badge")).toBeInTheDocument();
    expect(await screen.findByTestId("code-review-inplace-banner")).toBeInTheDocument();
    expect(await screen.findByTestId("code-review-readonly-pr")).toHaveAttribute(
      "href",
      "https://github.com/org/repo/pull/814",
    );
    expect(await screen.findByText("newLine")).toBeInTheDocument();

    // Switch to binary file row -> no patch fetch, binary notice shown.
    await user.click(screen.getByRole("option", { name: /logo\.png/ }));
    await waitFor(() => {
      expect(screen.getByText(/Binary file changed|二进制文件变更/)).toBeInTheDocument();
    });
  });

  it("renders frozen worktree snapshot without in-place disclosure banner", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-2",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/codex/mul-412",
      relative_work_dir: "multica-0.4.37",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 0,
      total_additions: 0,
      total_deletions: 0,
      truncated: false,
      snapshot_seq: 4,
      repos: [],
      files: [],
    });

    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-2", status: "completed" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    expect(await screen.findByTestId("code-review-frozen-badge")).toBeInTheDocument();
    expect(screen.queryByTestId("code-review-inplace-banner")).not.toBeInTheDocument();
  });

  it("renders non-git unavailable state cleanly", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: false,
      task_id: "task-3",
      unavailable_reason: "not_git_repo",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 0,
      total_additions: 0,
      total_deletions: 0,
      truncated: false,
      snapshot_seq: 1,
      repos: [],
      files: [],
    });

    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-3", status: "completed" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    expect(
      await screen.findByText(/Local directory is not a Git repository|当前本地目录不是 Git 仓库/),
    ).toBeInTheDocument();
  });

  it("groups files by Git repository and filters by repo chip in multi-repo workspaces", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-multi",
      issue_id: "issue-1",
      execution_mode: "in_place",
      relative_work_dir: "workspace-parent",
      attribution_mode: "in_place_window_net_diff",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 2,
      total_additions: 15,
      total_deletions: 3,
      truncated: false,
      snapshot_seq: 2,
      repos: [
        {
          repo_path: "backend",
          git_branch: "feat/order",
          total_files: 1,
          total_additions: 10,
          total_deletions: 2,
        },
        {
          repo_path: "frontend",
          git_branch: "main",
          total_files: 1,
          total_additions: 5,
          total_deletions: 1,
        },
        {
          repo_path: "common",
          git_branch: "develop",
          total_files: 0,
          total_additions: 0,
          total_deletions: 0,
        },
      ],
      files: [
        {
          id: "mf-1",
          repo_path: "backend",
          git_branch: "feat/order",
          path: "order.go",
          status: "modified",
          additions: 10,
          deletions: 2,
          is_binary: false,
          truncated: false,
        },
        {
          id: "mf-2",
          repo_path: "frontend",
          git_branch: "main",
          path: "OrderView.vue",
          status: "added",
          additions: 5,
          deletions: 1,
          is_binary: false,
          truncated: false,
        },
      ],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "mf-1",
      repo_path: "backend",
      git_branch: "feat/order",
      path: "order.go",
      status: "modified",
      additions: 10,
      deletions: 2,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,2 @@\n package order\n+func Create() {}\n",
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-multi", status: "completed" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    expect(await screen.findByTestId("code-review-multi-repo-badge")).toHaveTextContent(
      "2 of 3 Git repos changed",
    );
    expect(screen.getByTestId("code-review-repo-group-backend")).toBeInTheDocument();
    expect(screen.getByTestId("code-review-repo-group-frontend")).toBeInTheDocument();
    expect(screen.getByTestId("code-review-active-file-repo")).toHaveTextContent("backend");

    // Click frontend repo filter chip -> backend group hides, frontend stays visible.
    await user.click(screen.getByRole("button", { name: /frontend \(1\)/ }));
    expect(screen.queryByTestId("code-review-repo-group-backend")).not.toBeInTheDocument();
    expect(screen.getByTestId("code-review-repo-group-frontend")).toBeInTheDocument();
  });

  it("supports creating, resolving, deleting inline comments and showing unanchored comments", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-1",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/fix-1",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 1,
      total_additions: 1,
      total_deletions: 1,
      truncated: false,
      snapshot_seq: 3,
      review_status: "changes_requested",
      open_comment_count: 2,
      total_comment_count: 2,
      repos: [],
      files: [
        {
          id: "file-1",
          repo_path: "backend",
          path: "src/app.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [
        {
          id: "c-anchored",
          review_id: "rev-1",
          task_id: "task-1",
          repo_path: "backend",
          file_path: "src/app.ts",
          side: "new",
          line_number: 2,
          author_id: "user-1",
          author_name: "Alice",
          content: "Please handle empty response.",
          status: "open",
          created_at: "2026-12-20T00:00:00Z",
          updated_at: "2026-12-20T00:00:00Z",
        },
        {
          id: "c-unanchored",
          review_id: "rev-1",
          task_id: "task-1",
          repo_path: "backend",
          file_path: "src/app.ts",
          side: "new",
          line_number: 99,
          code_excerpt: "const oldCode = 1;",
          author_id: "user-2",
          author_name: "Bob",
          content: "Comment from earlier snapshot line.",
          status: "open",
          created_at: "2026-12-20T00:00:01Z",
          updated_at: "2026-12-20T00:00:01Z",
        },
      ],
      submissions: [],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "file-1",
      repo_path: "backend",
      path: "src/app.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,2 +1,2 @@\n keep\n-oldLine\n+newLine\n",
    });
    createTaskCodeReviewComment.mockResolvedValue({
      id: "c-new",
      review_id: "rev-1",
      task_id: "task-1",
      repo_path: "backend",
      file_path: "src/app.ts",
      side: "new",
      line_number: 2,
      author_id: "user-1",
      author_name: "Alice",
      content: "Add guard clause",
      status: "open",
      created_at: "2026-12-20T00:02:00Z",
      updated_at: "2026-12-20T00:02:00Z",
    });
    updateTaskCodeReviewComment.mockResolvedValue({
      id: "c-anchored",
      review_id: "rev-1",
      task_id: "task-1",
      repo_path: "backend",
      file_path: "src/app.ts",
      side: "new",
      line_number: 2,
      author_id: "user-1",
      author_name: "Alice",
      content: "Please handle empty response.",
      status: "resolved",
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:03:00Z",
    });
    deleteTaskCodeReviewComment.mockResolvedValue(undefined);

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, status: "completed" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    expect(await screen.findByTestId("code-review-verdict-badge")).toHaveTextContent(
      "Changes requested",
    );
    expect(screen.getByTestId("code-review-open-comments-badge")).toHaveTextContent(
      "2 open comments",
    );
    expect(screen.getByTestId("code-review-file-comment-count")).toHaveTextContent("2");
    expect(await screen.findByTestId("code-review-comment-c-anchored")).toBeInTheDocument();
    expect(screen.getByTestId("code-review-unanchored-comments")).toHaveTextContent(
      "Comment from earlier snapshot line.",
    );

    // Add a new inline comment on line 2 (newLine).
    const addButtons = screen.getAllByRole("button", { name: "Add comment on line 2" });
    await user.click(addButtons[addButtons.length - 1]!);
    const textarea = screen.getByPlaceholderText("Write a review comment for this line...");
    await user.type(textarea, "Add guard clause");
    await user.click(screen.getByRole("button", { name: "Comment" }));

    await waitFor(() => {
      expect(createTaskCodeReviewComment).toHaveBeenCalledWith(
        "task-1",
        expect.objectContaining({
          repo_path: "backend",
          file_path: "src/app.ts",
          side: "new",
          line_number: 2,
          code_excerpt: "newLine",
          content: "Add guard clause",
        }),
        { workspaceId: "ws-1" },
      );
    });

    // Resolve and delete anchored comment authored by current user.
    const anchoredCard = screen.getByTestId("code-review-comment-c-anchored");
    await user.click(
      anchoredCard.querySelector('button[title="Resolve"]') as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(updateTaskCodeReviewComment).toHaveBeenCalledWith(
        "task-1",
        "c-anchored",
        { status: "resolved" },
        { workspaceId: "ws-1" },
      );
    });

    await user.click(
      anchoredCard.querySelector('button[aria-label="Delete"]') as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(deleteTaskCodeReviewComment).toHaveBeenCalledWith("task-1", "c-anchored", {
        workspaceId: "ws-1",
      });
    });

    // Workspace admin (user-1) can also moderate/delete peer Bob's comment (user-2).
    const peerCard = screen.getByTestId("code-review-comment-c-unanchored");
    expect(peerCard.querySelector('button[aria-label="Delete"]')).toBeInTheDocument();

    // Switch to Split view and verify inline comment remains visible.
    await user.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getByTestId("code-review-comment-c-anchored")).toBeInTheDocument();
  });

  it("submits review verdict with agent dispatch loop", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-1",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/fix-1",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 1,
      total_additions: 1,
      total_deletions: 0,
      truncated: false,
      snapshot_seq: 1,
      review_status: "pending",
      open_comment_count: 1,
      total_comment_count: 1,
      repos: [],
      files: [
        {
          id: "file-1",
          path: "src/app.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [
        {
          id: "c-1",
          review_id: "rev-1",
          task_id: "task-1",
          file_path: "src/app.ts",
          side: "new",
          line_number: 1,
          author_id: "user-1",
          author_name: "Alice",
          content: "Please add error handling.",
          status: "open",
          created_at: "2026-12-20T00:00:00Z",
          updated_at: "2026-12-20T00:00:00Z",
        },
      ],
      submissions: [],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "file-1",
      path: "src/app.ts",
      status: "modified",
      additions: 1,
      deletions: 0,
      is_binary: false,
      truncated: false,
      patch: "@@ -0,0 +1 @@\n+export const x = 1;\n",
    });
    submitTaskCodeReview.mockResolvedValue({
      submission: {
        id: "sub-1",
        review_id: "rev-1",
        task_id: "task-1",
        reviewer_id: "user-1",
        verdict: "changes_requested",
        summary: "Please fix error path",
        comment_count: 1,
        issue_comment_id: "ic-1",
        dispatch_requested: true,
        created_at: "2026-12-20T00:05:00Z",
      },
      review_status: "changes_requested",
      issue_comment_id: "ic-1",
      dispatched_comment_ids: ["c-1"],
      trigger_outcomes: [{ target_type: "agent", target_id: "agent-1", status: "queued", reason_code: "" }],
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, status: "completed" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    const submitTrigger = await screen.findByTestId("code-review-submit-trigger");
    await user.click(submitTrigger);

    // Since there is 1 unsent open comment, verdict defaults to changes_requested with dispatch checked.
    expect(await screen.findByTestId("code-review-submit-popover")).toBeInTheDocument();
    expect(screen.getByTestId("code-review-verdict-changes")).toHaveAttribute("data-active", "true");

    await user.type(screen.getByLabelText("Review summary"), "Please fix error path");
    await user.click(screen.getByTestId("code-review-submit-confirm"));

    await waitFor(() => {
      expect(submitTaskCodeReview).toHaveBeenCalledWith(
        "task-1",
        {
          verdict: "changes_requested",
          summary: "Please fix error path",
          dispatch_to_agent: true,
        },
        { workspaceId: "ws-1" },
      );
    });
  });

  it("supports multi-round interdiff/cumulative scope switching and resolving prior-round open comments", async () => {
    listIssueCodeReviewRounds.mockResolvedValue({
      issue_id: "issue-1",
      rounds: [
        {
          round_number: 1,
          task_id: "task-1",
          task_status: "completed",
          available: true,
          execution_mode: "worktree",
          git_branch: "feat/interdiff",
          is_final: true,
          review_status: "changes_requested",
          total_files: 1,
          total_additions: 10,
          total_deletions: 0,
          interdiff_available: false,
          interdiff_total_files: 0,
          interdiff_total_additions: 0,
          interdiff_total_deletions: 0,
          cumulative_available: false,
          cumulative_total_files: 0,
          cumulative_total_additions: 0,
          cumulative_total_deletions: 0,
          open_comment_count: 1,
          total_comment_count: 1,
          submissions: [],
        },
        {
          round_number: 2,
          task_id: "task-2",
          task_status: "completed",
          available: true,
          execution_mode: "worktree",
          git_branch: "feat/interdiff",
          is_final: true,
          review_status: "pending",
          total_files: 1,
          total_additions: 4,
          total_deletions: 1,
          interdiff_available: true,
          interdiff_continuity: "exact_adjacent",
          interdiff_total_files: 1,
          interdiff_total_additions: 4,
          interdiff_total_deletions: 1,
          cumulative_available: true,
          cumulative_total_files: 2,
          cumulative_total_additions: 14,
          cumulative_total_deletions: 1,
          previous_reviewed_task_id: "task-1",
          open_comment_count: 0,
          total_comment_count: 0,
          submissions: [],
        },
      ],
      open_comments: [
        {
          id: "prior-c-1",
          review_id: "rev-1",
          task_id: "task-1",
          issue_id: "issue-1",
          file_path: "src/fix.ts",
          side: "new",
          line_number: 5,
          author_id: "user-1",
          author_name: "Alice",
          content: "Please check edge case",
          status: "open",
          created_at: "2026-12-20T00:00:00Z",
          updated_at: "2026-12-20T00:00:00Z",
        },
      ],
    });

    getTaskCodeReview.mockImplementation(async (taskId, opts) => {
      const scope = opts?.scope ?? "round";
      if (taskId === "task-2" && scope === "cumulative") {
        return {
          available: true,
          task_id: "task-2",
          issue_id: "issue-1",
          execution_mode: "worktree",
          git_branch: "feat/interdiff",
          attribution_mode: "isolated_worktree",
          concurrent_edit_detected: false,
          is_final: true,
          diff_scope: "cumulative",
          total_files: 2,
          total_additions: 14,
          total_deletions: 1,
          round_total_files: 1,
          interdiff_available: true,
          interdiff_continuity: "exact_adjacent",
          interdiff_total_files: 1,
          cumulative_available: true,
          cumulative_total_files: 2,
          previous_reviewed_task_id: "task-1",
          truncated: false,
          snapshot_seq: 1,
          review_status: "pending",
          repos: [],
          files: [
            {
              id: "cum-1",
              path: "src/initial.ts",
              status: "added",
              additions: 10,
              deletions: 0,
              is_binary: false,
              truncated: false,
            },
            {
              id: "cum-2",
              path: "src/fix.ts",
              status: "modified",
              additions: 4,
              deletions: 1,
              is_binary: false,
              truncated: false,
            },
          ],
          comments: [],
          submissions: [],
        };
      }
      return {
        available: true,
        task_id: taskId,
        issue_id: "issue-1",
        execution_mode: "worktree",
        git_branch: "feat/interdiff",
        attribution_mode: "isolated_worktree",
        concurrent_edit_detected: false,
        is_final: true,
        diff_scope: scope === "interdiff" ? "interdiff" : "round",
        total_files: 1,
        total_additions: 4,
        total_deletions: 1,
        round_total_files: 1,
        interdiff_available: taskId === "task-2",
        interdiff_continuity: taskId === "task-2" ? "exact_adjacent" : "unavailable",
        interdiff_total_files: taskId === "task-2" ? 1 : 0,
        cumulative_available: taskId === "task-2",
        cumulative_total_files: taskId === "task-2" ? 2 : 0,
        previous_reviewed_task_id: taskId === "task-2" ? "task-1" : undefined,
        truncated: false,
        snapshot_seq: 1,
        review_status: "pending",
        repos: [],
        files: [
          {
            id: "f-fix",
            path: "src/fix.ts",
            status: "modified",
            additions: 4,
            deletions: 1,
            is_binary: false,
            truncated: false,
          },
        ],
        comments: [],
        submissions: [],
      };
    });

    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "f-fix",
      path: "src/fix.ts",
      status: "modified",
      additions: 4,
      deletions: 1,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,4 @@\n+export const fixed = true;\n",
    });

    updateTaskCodeReviewComment.mockResolvedValue({
      id: "prior-c-1",
      review_id: "rev-1",
      task_id: "task-1",
      file_path: "src/fix.ts",
      side: "new",
      line_number: 5,
      author_id: "user-1",
      content: "Please check edge case",
      status: "resolved",
      created_at: "2026-12-20T00:00:00Z",
      updated_at: "2026-12-20T00:10:00Z",
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-2", status: "completed", branch_name: "feat/interdiff" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    // Automatically defaults to interdiff scope when round 2 has interdiff available.
    await waitFor(() => {
      expect(screen.getByTestId("code-review-scope-interdiff")).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
    expect(screen.getByTestId("code-review-round-select")).toHaveValue("task-2");

    // Switch to cumulative scope and verify both files appear.
    await user.click(screen.getByTestId("code-review-scope-cumulative"));
    await waitFor(() => {
      expect(screen.getByText("initial.ts")).toBeInTheDocument();
    });

    // Expand prior-round open comments checklist and resolve the comment against task-1.
    await user.click(screen.getByTestId("code-review-prior-open-comments-toggle"));
    expect(screen.getByText("Please check edge case")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mark resolved" }));

    await waitFor(() => {
      expect(updateTaskCodeReviewComment).toHaveBeenCalledWith(
        "task-1",
        "prior-c-1",
        { status: "resolved" },
        { workspaceId: "ws-1" },
      );
    });
  });

  it("opens PR/MR dialog, auto-checks daemon push for unpushed branch, inserts review summary, and creates PR", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-pr-1",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/fix-pr",
      remote_url: "https://github.com/acme/web.git",
      base_branch: "main",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 1,
      total_additions: 6,
      total_deletions: 1,
      truncated: false,
      snapshot_seq: 1,
      repos: [],
      files: [
        {
          id: "f-pr-1",
          path: "src/pr.ts",
          status: "modified",
          additions: 6,
          deletions: 1,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [],
      submissions: [],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "f-pr-1",
      path: "src/pr.ts",
      status: "modified",
      additions: 6,
      deletions: 1,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,2 @@\n+export const prReady = true;\n",
    });
    getTaskCodeReviewPRContext.mockResolvedValue({
      provider: "github",
      remote_url: "https://github.com/acme/web.git",
      repo_label: "acme/web",
      branch_name: "agent/fix-pr",
      base_branch: "main",
      default_branch: "main",
      branches: ["main", "develop"],
      branch_pushed: false,
      can_push_from_daemon: true,
      credentials_configured: true,
      suggested_title: "MUL-99: Fix login race",
      suggested_body: "Fixes login race condition.",
      review_summary_snippet: "## Code Review Summary\n- Approved (1 file)",
    });
    createOrUpdateTaskCodeReviewPR.mockResolvedValue({
      action: "created",
      pushed: true,
      head_sha: "abc1234",
      pull_request: {
        provider: "github",
        number: 51,
        title: "MUL-99: Fix login race",
        state: "open",
        draft: true,
        html_url: "https://github.com/acme/web/pull/51",
        base_branch: "main",
        head_branch: "agent/fix-pr",
      },
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{
          ...baseTask,
          id: "task-pr-1",
          status: "completed",
          branch_name: "agent/fix-pr",
        }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    const trigger = await screen.findByTestId("code-review-pr-trigger");
    await user.click(trigger);

    expect(await screen.findByTestId("code-review-pr-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("code-review-pr-repo-label")).toHaveTextContent(
      "acme/web",
    );
    expect(screen.getByTestId("code-review-pr-unpushed-badge")).toBeInTheDocument();
    expect(screen.getByTestId("code-review-pr-push-checkbox")).toBeChecked();

    await user.click(screen.getByTestId("code-review-pr-insert-summary"));
    expect(screen.getByTestId("code-review-pr-body-input")).toHaveValue(
      "Fixes login race condition.\n\n## Code Review Summary\n- Approved (1 file)",
    );

    await user.click(screen.getByTestId("code-review-pr-draft-checkbox"));
    await user.click(screen.getByTestId("code-review-pr-submit"));

    await waitFor(() => {
      expect(createOrUpdateTaskCodeReviewPR).toHaveBeenCalledWith(
        "task-pr-1",
        {
          repo_path: undefined,
          repo_url: "https://github.com/acme/web.git",
          base_branch: "main",
          title: "MUL-99: Fix login race",
          body: "Fixes login race condition.\n\n## Code Review Summary\n- Approved (1 file)",
          draft: true,
          push_branch: true,
          update_existing: false,
        },
        { workspaceId: "ws-1" },
      );
    });
  });

  it("shows update mode for existing GitLab MR and disables submit when credentials are missing", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-pr-2",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/mr-2",
      remote_url: "https://gitlab.example.com/group/app.git",
      base_branch: "main",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 1,
      total_additions: 2,
      total_deletions: 0,
      truncated: false,
      snapshot_seq: 1,
      repos: [],
      files: [
        {
          id: "f-pr-2",
          path: "src/mr.ts",
          status: "modified",
          additions: 2,
          deletions: 0,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [],
      submissions: [],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "f-pr-2",
      path: "src/mr.ts",
      status: "modified",
      additions: 2,
      deletions: 0,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,2 @@\n+export const mr = 2;\n",
    });
    getTaskCodeReviewPRContext.mockResolvedValue({
      provider: "gitlab",
      remote_url: "https://gitlab.example.com/group/app.git",
      repo_label: "group/app",
      branch_name: "agent/mr-2",
      base_branch: "main",
      default_branch: "main",
      branches: ["main"],
      branch_pushed: true,
      can_push_from_daemon: false,
      credentials_configured: false,
      unavailable_reason: "gitlab_connection_missing",
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{
          ...baseTask,
          id: "task-pr-2",
          status: "completed",
          branch_name: "agent/mr-2",
        }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    await user.click(await screen.findByTestId("code-review-pr-trigger"));
    expect(
      await screen.findByTestId("code-review-pr-unavailable-alert"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("code-review-pr-submit")).toBeDisabled();
  });

  it("updates an existing GitLab MR in place with update_existing=true", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-pr-3",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/mr-3",
      remote_url: "https://gitlab.example.com/group/app.git",
      base_branch: "main",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 1,
      total_additions: 2,
      total_deletions: 0,
      truncated: false,
      snapshot_seq: 1,
      repos: [],
      files: [
        {
          id: "f-pr-3",
          path: "src/mr3.ts",
          status: "modified",
          additions: 2,
          deletions: 0,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [],
      submissions: [],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "f-pr-3",
      path: "src/mr3.ts",
      status: "modified",
      additions: 2,
      deletions: 0,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,2 @@\n+export const mr3 = 3;\n",
    });
    getTaskCodeReviewPRContext.mockResolvedValue({
      provider: "gitlab",
      remote_url: "https://gitlab.example.com/group/app.git",
      repo_label: "group/app",
      branch_name: "agent/mr-3",
      base_branch: "main",
      default_branch: "main",
      branches: ["main"],
      branch_pushed: true,
      can_push_from_daemon: true,
      credentials_configured: true,
      existing_pr: {
        provider: "gitlab",
        number: 19,
        title: "Existing MR title",
        body: "Existing body",
        state: "open",
        draft: false,
        html_url: "https://gitlab.example.com/group/app/-/merge_requests/19",
        base_branch: "main",
        head_branch: "agent/mr-3",
      },
    });
    createOrUpdateTaskCodeReviewPR.mockResolvedValue({
      action: "updated",
      pushed: false,
      pull_request: {
        provider: "gitlab",
        number: 19,
        title: "Existing MR title",
        state: "open",
        draft: false,
        html_url: "https://gitlab.example.com/group/app/-/merge_requests/19",
        base_branch: "main",
        head_branch: "agent/mr-3",
      },
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{
          ...baseTask,
          id: "task-pr-3",
          status: "completed",
          branch_name: "agent/mr-3",
        }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    await user.click(await screen.findByTestId("code-review-pr-trigger"));
    expect(
      await screen.findByTestId("code-review-pr-existing-banner"),
    ).toHaveTextContent("!19");
    expect(screen.getByTestId("code-review-pr-push-checkbox")).not.toBeChecked();
    expect(screen.getByTestId("code-review-pr-submit")).toHaveTextContent(
      "Update MR !19",
    );

    await user.click(screen.getByTestId("code-review-pr-submit"));

    await waitFor(() => {
      expect(createOrUpdateTaskCodeReviewPR).toHaveBeenCalledWith(
        "task-pr-3",
        expect.objectContaining({
          base_branch: "main",
          title: "Existing MR title",
          body: "Existing body",
          push_branch: false,
          update_existing: true,
        }),
        { workspaceId: "ws-1" },
      );
    });
  });

  it("keeps submit review enabled when interdiff scope has zero files but round/cumulative changes exist", async () => {
    listIssueCodeReviewRounds.mockResolvedValue({
      issue_id: "issue-1",
      rounds: [
        {
          round_number: 2,
          task_id: "task-empty-interdiff",
          task_status: "completed",
          available: true,
          execution_mode: "worktree",
          git_branch: "feat/no-new-diff",
          is_final: true,
          review_status: "pending",
          total_files: 2,
          total_additions: 12,
          total_deletions: 3,
          interdiff_available: true,
          interdiff_continuity: "exact_adjacent",
          interdiff_total_files: 0,
          interdiff_total_additions: 0,
          interdiff_total_deletions: 0,
          cumulative_available: true,
          cumulative_total_files: 2,
          cumulative_total_additions: 12,
          cumulative_total_deletions: 3,
          open_comment_count: 0,
          total_comment_count: 0,
          submissions: [],
        },
      ],
      open_comments: [],
    });

    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-empty-interdiff",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "feat/no-new-diff",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      diff_scope: "interdiff",
      total_files: 0,
      total_additions: 0,
      total_deletions: 0,
      round_total_files: 2,
      interdiff_available: true,
      interdiff_total_files: 0,
      cumulative_available: true,
      cumulative_total_files: 2,
      truncated: false,
      snapshot_seq: 1,
      review_status: "pending",
      repos: [],
      files: [],
      comments: [],
      submissions: [],
    });

    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-empty-interdiff", status: "completed" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    const submitTrigger = await screen.findByTestId("code-review-submit-trigger");
    expect(submitTrigger).toBeEnabled();
  });

  it("preserves user-edited PR title and body when refreshing PR context", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-pr-dirty",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/dirty-guard",
      remote_url: "https://github.com/acme/web.git",
      base_branch: "main",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 1,
      total_additions: 3,
      total_deletions: 0,
      truncated: false,
      snapshot_seq: 1,
      repos: [],
      files: [
        {
          id: "f-dirty",
          path: "src/a.ts",
          status: "modified",
          additions: 3,
          deletions: 0,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [],
      submissions: [],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "f-dirty",
      path: "src/a.ts",
      status: "modified",
      additions: 3,
      deletions: 0,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,2 @@\n+export const a = 1;\n",
    });

    getTaskCodeReviewPRContext
      .mockResolvedValueOnce({
        provider: "github",
        remote_url: "https://github.com/acme/web.git",
        repo_label: "acme/web",
        branch_name: "agent/dirty-guard",
        base_branch: "main",
        default_branch: "main",
        branches: ["main", "develop"],
        branch_pushed: false,
        can_push_from_daemon: true,
        credentials_configured: true,
        suggested_title: "Initial suggested title",
        suggested_body: "Initial suggested body",
      })
      .mockResolvedValueOnce({
        provider: "github",
        remote_url: "https://github.com/acme/web.git",
        repo_label: "acme/web",
        branch_name: "agent/dirty-guard",
        base_branch: "main",
        default_branch: "main",
        branches: ["main", "develop"],
        branch_pushed: true,
        can_push_from_daemon: true,
        credentials_configured: true,
        suggested_title: "Refreshed server title",
        suggested_body: "Refreshed server body",
      });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-pr-dirty", status: "completed", branch_name: "agent/dirty-guard" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    await user.click(await screen.findByTestId("code-review-pr-trigger"));
    const titleInput = await screen.findByTestId("code-review-pr-title-input");
    const bodyInput = screen.getByTestId("code-review-pr-body-input");
    expect(titleInput).toHaveValue("Initial suggested title");

    await user.clear(titleInput);
    await user.type(titleInput, "My custom PR title");
    await user.clear(bodyInput);
    await user.type(bodyInput, "My custom PR description");

    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByTestId("code-review-pr-pushed-badge");

    // Edited fields remain intact while untouched pushBranch updates to false.
    expect(titleInput).toHaveValue("My custom PR title");
    expect(bodyInput).toHaveValue("My custom PR description");
    expect(screen.getByTestId("code-review-pr-push-checkbox")).not.toBeChecked();
  });

  it("blocks dismissal while PR submission is pending and offers one-click Switch to Update on 409 pr_already_exists", async () => {
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-pr-409",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/conflict-pr",
      remote_url: "https://github.com/acme/web.git",
      base_branch: "main",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 1,
      total_additions: 2,
      total_deletions: 0,
      truncated: false,
      snapshot_seq: 1,
      repos: [],
      files: [
        {
          id: "f-409",
          path: "src/b.ts",
          status: "modified",
          additions: 2,
          deletions: 0,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [],
      submissions: [],
    });
    getTaskCodeReviewFileDiff.mockResolvedValue({
      id: "f-409",
      path: "src/b.ts",
      status: "modified",
      additions: 2,
      deletions: 0,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,2 @@\n+export const b = 2;\n",
    });
    getTaskCodeReviewPRContext.mockResolvedValue({
      provider: "github",
      remote_url: "https://github.com/acme/web.git",
      repo_label: "acme/web",
      branch_name: "agent/conflict-pr",
      base_branch: "main",
      default_branch: "main",
      branches: ["main"],
      branch_pushed: true,
      can_push_from_daemon: true,
      credentials_configured: true,
      suggested_title: "Handle PR conflict",
      suggested_body: "Body text",
    });

    let rejectFirst!: (reason: unknown) => void;
    createOrUpdateTaskCodeReviewPR
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce({
        action: "updated",
        pushed: false,
        head_sha: "def5678",
        pull_request: {
          provider: "github",
          number: 88,
          title: "Handle PR conflict",
          state: "open",
          draft: false,
          html_url: "https://github.com/acme/web/pull/88",
          base_branch: "main",
          head_branch: "agent/conflict-pr",
        },
      });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-pr-409", status: "completed", branch_name: "agent/conflict-pr" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    await user.click(await screen.findByTestId("code-review-pr-trigger"));
    await screen.findByTestId("code-review-pr-dialog");

    await user.click(screen.getByTestId("code-review-pr-submit"));

    // While pending: Cancel is disabled and Escape cannot close the PR dialog.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    });
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("code-review-pr-dialog")).toBeInTheDocument();

    // Reject with 409 pr_already_exists -> shows recovery banner.
    rejectFirst(
      Object.assign(new Error("pull request already exists"), {
        status: 409,
        body: { code: "pr_already_exists", error: "pull request already exists" },
      }),
    );

    const switchBtn = await screen.findByTestId("code-review-pr-switch-update-retry");
    expect(screen.getByTestId("code-review-pr-conflict-alert")).toBeInTheDocument();

    await user.click(switchBtn);
    await waitFor(() => {
      expect(createOrUpdateTaskCodeReviewPR).toHaveBeenLastCalledWith(
        "task-pr-409",
        expect.objectContaining({
          update_existing: true,
          title: "Handle PR conflict",
        }),
        { workspaceId: "ws-1" },
      );
    });
  });

  it("tracks viewed progress, filters unviewed/commented files, supports j/k/v/n/p shortcuts, and shows linked PR state", async () => {
    getTaskCodeReviewFileDiff.mockResolvedValue({
      file_id: "fr-1",
      path: "src/alpha.ts",
      status: "modified",
      additions: 5,
      deletions: 1,
      is_binary: false,
      truncated: false,
      patch: "@@ -1,1 +1,2 @@\n line1\n+line2\n",
    });
    getTaskCodeReview.mockResolvedValue({
      available: true,
      task_id: "task-fast-review",
      issue_id: "issue-1",
      execution_mode: "worktree",
      git_branch: "agent/fast-review",
      attribution_mode: "isolated_worktree",
      concurrent_edit_detected: false,
      is_final: true,
      total_files: 3,
      total_additions: 15,
      total_deletions: 2,
      truncated: false,
      snapshot_seq: 1,
      repos: [],
      files: [
        {
          id: "fr-1",
          path: "src/alpha.ts",
          status: "modified",
          additions: 5,
          deletions: 1,
          is_binary: false,
          truncated: false,
        },
        {
          id: "fr-2",
          path: "src/beta.ts",
          status: "added",
          additions: 6,
          deletions: 0,
          is_binary: false,
          truncated: false,
        },
        {
          id: "fr-3",
          path: "src/gamma.ts",
          status: "modified",
          additions: 4,
          deletions: 1,
          is_binary: false,
          truncated: false,
        },
      ],
      comments: [
        {
          id: "c-gamma",
          review_id: "rev-1",
          task_id: "task-fast-review",
          file_path: "src/gamma.ts",
          side: "new",
          line_number: 2,
          author_id: "user-1",
          content: "Please check edge case",
          status: "open",
          created_at: "2026-12-22T00:00:00Z",
          updated_at: "2026-12-22T00:00:00Z",
        },
      ],
      open_comment_count: 1,
      submissions: [],
    });
    listIssuePullRequests.mockResolvedValue({
      pull_requests: [
        {
          id: "pr-77",
          provider: "github",
          workspace_id: "ws-1",
          repo_owner: "acme",
          repo_name: "web",
          number: 77,
          title: "Speed up code review",
          state: "open",
          html_url: "https://github.com/acme/web/pull/77",
          branch: "agent/fast-review",
          author_login: "alice",
          author_avatar_url: null,
          merged_at: null,
          closed_at: null,
          pr_created_at: "2026-12-22T00:00:00Z",
          pr_updated_at: "2026-12-22T00:00:00Z",
        },
      ],
    });

    const user = userEvent.setup();
    renderWithQuery(
      <TaskCodeReviewDialog
        task={{ ...baseTask, id: "task-fast-review", status: "completed" }}
        workspaceId="ws-1"
        open
        onOpenChange={() => {}}
      />,
    );

    // Header shows viewed progress 0/3 and linked PR state badge.
    expect(await screen.findByTestId("code-review-viewed-progress")).toHaveTextContent(
      "Viewed 0/3",
    );
    expect(await screen.findByTestId("code-review-pr-state")).toHaveTextContent("Open");

    // Keyboard v marks active file (alpha.ts) as viewed.
    fireEvent.keyDown(window, { key: "v" });
    expect(screen.getByTestId("code-review-viewed-progress")).toHaveTextContent("Viewed 1/3");
    expect(screen.getByTestId("code-review-viewed-toggle")).toHaveAttribute("aria-checked", "true");

    // Keyboard j moves to beta.ts; n jumps to gamma.ts (has unresolved comment).
    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByRole("option", { name: /beta\.ts/ })).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(window, { key: "n" });
    expect(screen.getByRole("option", { name: /gamma\.ts/ })).toHaveAttribute("aria-selected", "true");

    // Shortcuts are ignored when typing in the filter input.
    const searchInput = screen.getByPlaceholderText("Filter changed files...");
    searchInput.focus();
    fireEvent.keyDown(searchInput, { key: "v" });
    expect(screen.getByTestId("code-review-viewed-progress")).toHaveTextContent("Viewed 1/3");

    // Filter to Unviewed hides alpha.ts, filter to Comments keeps only gamma.ts.
    const filters = screen.getByTestId("code-review-status-filters");
    await user.click(within(filters).getByRole("button", { name: /Unviewed/ }));
    expect(screen.queryByRole("option", { name: /alpha\.ts/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /beta\.ts/ })).toBeInTheDocument();

    await user.click(within(filters).getByRole("button", { name: /Comments/ }));
    expect(screen.queryByRole("option", { name: /beta\.ts/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /gamma\.ts/ })).toBeInTheDocument();
  });
});
