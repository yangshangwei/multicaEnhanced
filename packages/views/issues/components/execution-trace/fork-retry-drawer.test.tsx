import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Agent, AgentTask } from "@multica/core/types";
import { renderWithI18n } from "../../../test/i18n";
import { ForkRetryDrawer } from "./fork-retry-drawer";

const forkTaskMock = vi.fn();

vi.mock("@multica/core/auth", () => {
  const authState = { user: { id: "user-1" }, status: "authenticated" };
  return {
    useAuthStore: Object.assign(
      (selector?: (s: typeof authState) => unknown) =>
        selector ? selector(authState) : authState,
      { getState: () => authState },
    ),
  };
});

vi.mock("@multica/core/api", () => ({
  api: {
    forkTask: (...args: unknown[]) => forkTaskMock(...args),
    listAgents: vi.fn().mockResolvedValue([]),
    listSquads: vi.fn().mockResolvedValue([]),
    listMembers: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../../../common/actor-avatar", () => ({
  ActorAvatar: ({ actorId }: { actorId: string }) => (
    <span data-testid={`actor-avatar-${actorId}`} />
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function makeAgent(id: string, name: string, model = "claude-sonnet"): Agent {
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
    model,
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
    status: "running",
    priority: 1,
    dispatched_at: null,
    started_at: "2026-12-21T10:00:00Z",
    completed_at: null,
    result: null,
    error: null,
    created_at: "2026-12-21T10:00:00Z",
    branch_name: "agent/coder/mul-412",
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderWithI18n(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("ForkRetryDrawer", () => {
  beforeEach(() => {
    forkTaskMock.mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  it("submits same-agent fork with active run policy and steering prompt", async () => {
    const createdTask = makeTask({
      id: "task-fork-1",
      status: "queued",
      forked_from_task_id: "task-1",
      fork_branch_label: "Fork #1",
    });
    forkTaskMock.mockResolvedValue({
      task: createdTask,
      cancelled_task_id: "task-1",
    });

    const onForked = vi.fn();
    const onOpenChange = vi.fn();
    const sourceTask = makeTask({ status: "running" });

    renderWithQuery(
      <ForkRetryDrawer
        open
        onOpenChange={onOpenChange}
        workspaceId="ws-1"
        issueId="issue-1"
        sourceTask={sourceTask}
        agents={[
          makeAgent("agent-a", "Backend Coder"),
          makeAgent("agent-b", "Codex Reviewer", "gpt-5.3-codex"),
        ]}
        issueTasks={[sourceTask]}
        onForked={onForked}
      />,
    );

    // Same-agent active run policy radios appear when source agent is running
    const queueRadio = screen.getByDisplayValue("queue_behind");
    fireEvent.click(queueRadio);

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, {
      target: { value: "Use distributed Redis lock instead of sync.Map" },
    });

    const submitBtn = screen.getByRole("button", { name: /create fork|创建 fork/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(forkTaskMock).toHaveBeenCalledWith(
        "issue-1",
        "task-1",
        {
          steering_prompt: "Use distributed Redis lock instead of sync.Map",
          target_agent_id: undefined,
          active_run_policy: "queue_behind",
        },
        { workspaceId: "ws-1" },
      );
    });
    expect(onForked).toHaveBeenCalledWith(createdTask);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows parallel A/B mode and hides active-run policy when switching target agent", async () => {
    const createdTask = makeTask({
      id: "task-fork-2",
      agent_id: "agent-b",
      status: "queued",
      forked_from_task_id: "task-1",
      fork_branch_label: "Fork #1",
    });
    forkTaskMock.mockResolvedValue({ task: createdTask });

    const sourceTask = makeTask({ status: "running" });

    renderWithQuery(
      <ForkRetryDrawer
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        issueId="issue-1"
        sourceTask={sourceTask}
        agents={[
          makeAgent("agent-a", "Backend Coder"),
          makeAgent("agent-b", "Codex Reviewer", "gpt-5.3-codex"),
        ]}
        issueTasks={[sourceTask]}
      />,
    );

    const pickerTrigger = screen.getByRole("button", { name: /Target agent|目标智能体/i });
    fireEvent.click(pickerTrigger);
    const codexOption = await screen.findByRole("button", { name: /^Codex Reviewer/i });
    fireEvent.click(codexOption);

    expect(screen.queryByDisplayValue("cancel_and_fork")).toBeNull();
    expect(screen.getByText(/Parallel A\/B|并行 A\/B/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /create fork|创建 fork/i }));

    await waitFor(() => {
      expect(forkTaskMock).toHaveBeenCalledWith(
        "issue-1",
        "task-1",
        {
          steering_prompt: "",
          target_agent_id: "agent-b",
          active_run_policy: undefined,
          checkpoint_id: undefined,
        },
        { workspaceId: "ws-1" },
      );
    });
  });

  it("selects first available agent when source agent is archived", async () => {
    const createdTask = makeTask({
      id: "task-fork-3",
      agent_id: "agent-b",
      status: "queued",
      forked_from_task_id: "task-1",
      fork_branch_label: "Fork #1",
    });
    forkTaskMock.mockResolvedValue({ task: createdTask });

    const archivedAgent = {
      ...makeAgent("agent-a", "Archived Coder"),
      archived_at: "2026-12-20T00:00:00Z",
    };
    const sourceTask = makeTask({ agent_id: "agent-a", status: "completed" });

    renderWithQuery(
      <ForkRetryDrawer
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        issueId="issue-1"
        sourceTask={sourceTask}
        agents={[archivedAgent, makeAgent("agent-b", "Active Coder")]}
        issueTasks={[sourceTask]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /create fork|创建 fork/i }));

    await waitFor(() => {
      expect(forkTaskMock).toHaveBeenCalledWith(
        "issue-1",
        "task-1",
        {
          steering_prompt: "",
          target_agent_id: "agent-b",
          active_run_policy: undefined,
          checkpoint_id: undefined,
        },
        { workspaceId: "ws-1" },
      );
    });
  });

  it("submits checkpoint_id and surfaces expired snapshot notice for step-level forks", async () => {
    const createdTask = makeTask({
      id: "task-fork-step",
      status: "queued",
      forked_from_task_id: "task-1",
      forked_from_checkpoint_id: "cp-14",
      fork_branch_label: "Fork #2",
    });
    forkTaskMock.mockResolvedValue({ task: createdTask });

    const sourceTask = makeTask({ status: "completed" });

    renderWithQuery(
      <ForkRetryDrawer
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        issueId="issue-1"
        sourceTask={sourceTask}
        agents={[makeAgent("agent-a", "Backend Coder")]}
        issueTasks={[sourceTask]}
        checkpoint={{
          id: "cp-14",
          seq: 14,
          label: "Explore complete",
          gitSnapshotSha: "a8f3c12a8f3c12a8f3c12a8f3c12a8f3c12a8f3c",
          status: "expired",
        }}
      />,
    );

    expect(screen.getByRole("status").textContent).toMatch(/seq #14/i);
    fireEvent.click(screen.getByRole("button", { name: /create fork|创建 fork/i }));

    await waitFor(() => {
      expect(forkTaskMock).toHaveBeenCalledWith(
        "issue-1",
        "task-1",
        {
          steering_prompt: "",
          target_agent_id: undefined,
          active_run_policy: undefined,
          checkpoint_id: "cp-14",
        },
        { workspaceId: "ws-1" },
      );
    });
  });
});
