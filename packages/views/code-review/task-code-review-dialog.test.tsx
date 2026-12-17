import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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
    getTaskCodeReviewFileDiff: vi.fn(),
    listIssuePullRequests: vi.fn(),
  },
}));

vi.mock("@multica/core/hooks", () => ({
  useOptionalWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/github", () => ({
  issuePullRequestsOptions: (issueId: string, wsId: string) => ({
    queryKey: ["github", "pull-requests", wsId, issueId],
    queryFn: () => api.listIssuePullRequests(issueId),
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
  const getTaskCodeReviewFileDiff = vi.mocked(api.getTaskCodeReviewFileDiff);
  const listIssuePullRequests = vi.mocked(api.listIssuePullRequests);

  beforeEach(() => {
    getTaskCodeReview.mockReset();
    getTaskCodeReviewFileDiff.mockReset();
    listIssuePullRequests.mockReset();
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
});
