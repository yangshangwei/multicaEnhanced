// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, AgentTask } from "@multica/core/types";
import { renderWithI18n } from "../../../test/i18n";
import { BranchComparePanel } from "./branch-compare-panel";

const adoptBranchMock = vi.fn();
const getCodeReviewMock = vi.fn();

vi.mock("@multica/core/api", () => ({
  api: {
    adoptTaskBranch: (...args: unknown[]) => adoptBranchMock(...args),
    getTaskCodeReview: (...args: unknown[]) => getCodeReviewMock(...args),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("../../../common/actor-avatar", () => ({
  ActorAvatar: () => <span data-testid="actor-avatar" />,
}));

function makeAgent(id: string, name: string): Agent {
  return {
    id,
    workspace_id: "ws-1",
    name,
    description: "",
    instructions: "",
    avatar_url: null,
    runtime_mode: "local",
    runtime_config: {},
    visibility: "workspace",
    max_concurrent_tasks: 2,
    owner_id: "user-1",
    runtime_id: `rt-${id}`,
    model: "claude-sonnet",
    status: "idle",
    archived_at: null,
    created_at: "2026-12-21T00:00:00Z",
    updated_at: "2026-12-21T00:00:00Z",
  } as unknown as Agent;
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-1",
    agent_id: "agent-a",
    runtime_id: "rt-agent-a",
    issue_id: "issue-1",
    status: "completed",
    priority: 1,
    dispatched_at: null,
    started_at: "2026-12-21T10:00:00Z",
    completed_at: "2026-12-21T10:02:00Z",
    result: null,
    error: null,
    created_at: "2026-12-21T10:00:00Z",
    branch_name: "agent/coder/mul-412",
    branch_adoption_state: "candidate",
    ...overrides,
  };
}

describe("BranchComparePanel", () => {
  beforeEach(() => {
    adoptBranchMock.mockReset();
    getCodeReviewMock.mockReset();
    getCodeReviewMock.mockResolvedValue({
      total_files: 3,
      total_additions: 42,
      total_deletions: 7,
    });
  });
  afterEach(() => {
    cleanup();
  });

  it("renders sibling branches with diff stats and calls adoptTaskBranch on Adopt click", async () => {
    const rootTask = makeTask({
      id: "task-root",
      status: "failed",
      branch_adoption_state: "archived",
      branch_name: "agent/coder/mul-412-run1",
    });
    const forkTask = makeTask({
      id: "task-fork-1",
      forked_from_task_id: "task-root",
      fork_root_task_id: "task-root",
      fork_branch_label: "Fork #1",
      steering_prompt: "Use internal/redislock.AcquireWithTTL",
      branch_name: "multica/fork/coder/fork1",
      branch_adoption_state: "candidate",
      created_at: "2026-12-21T10:05:00Z",
    });

    adoptBranchMock.mockResolvedValue({
      adopted_task: { ...forkTask, branch_adoption_state: "adopted" },
      archived_task_ids: ["task-root"],
    });

    const onForkTask = vi.fn();
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    renderWithI18n(
      <QueryClientProvider client={qc}>
        <BranchComparePanel
          workspaceId="ws-1"
          issueId="issue-1"
          tasks={[rootTask, forkTask]}
          agents={[makeAgent("agent-a", "Backend Coder")]}
          nowMs={Date.parse("2026-12-21T10:10:00Z")}
          onForkTask={onForkTask}
          onOpenTranscript={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Fork #1")).toBeTruthy();
    expect(screen.getByText("Use internal/redislock.AcquireWithTTL")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getAllByText(/3 files \(\+42 \/ -7\)/)).toHaveLength(2);
    });
    expect(screen.getAllByRole("button", { name: /changes/i })).toHaveLength(2);

    const adoptButtons = screen.getAllByRole("button", { name: /adopt branch/i });
    fireEvent.click(adoptButtons[1]!);

    await waitFor(() => {
      expect(adoptBranchMock).toHaveBeenCalledWith("issue-1", "task-fork-1", {
        workspaceId: "ws-1",
      });
    });
  });
});
