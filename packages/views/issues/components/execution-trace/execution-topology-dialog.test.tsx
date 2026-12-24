// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Agent,
  AgentRuntime,
  AgentTask,
  Issue,
  IssueExecutionSummary,
  MemberWithUser,
  TaskCheckpoint,
} from "@multica/core/types";
import { renderWithI18n } from "../../../test/i18n";

const mockData = vi.hoisted(() => ({
  snapshotTasks: [] as AgentTask[],
  summaries: [] as IssueExecutionSummary[],
  workspaceIssues: [] as Issue[],
  agents: [] as Agent[],
  runtimes: [] as AgentRuntime[],
  members: [] as MemberWithUser[],
  checkpointsByTaskId: {} as Record<string, TaskCheckpoint[]>,
}));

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
    listTasksByIssue: vi.fn().mockResolvedValue([]),
    cancelTask: vi.fn().mockResolvedValue({}),
    forkTask: vi.fn().mockResolvedValue({}),
    adoptTaskBranch: vi.fn().mockResolvedValue({}),
  },
}));

const batchCheckpointsSpy = vi.hoisted(() => vi.fn());

vi.mock("@multica/core/agents/queries", () => ({
  agentTaskSnapshotOptions: (wsId: string) => ({
    queryKey: ["agent-task-snapshot", wsId],
    queryFn: async () => mockData.snapshotTasks,
  }),
  issueExecutionSummariesOptions: (wsId: string) => ({
    queryKey: ["issue-execution-summaries", wsId],
    queryFn: async () => mockData.summaries,
  }),
  taskCheckpointsBatchOptions: (wsId: string, taskIds: readonly string[]) => ({
    queryKey: ["task-checkpoints-batch", wsId, [...taskIds].sort().join(",")],
    queryFn: async () => {
      batchCheckpointsSpy(taskIds);
      const out: Record<string, TaskCheckpoint[]> = {};
      for (const id of taskIds) {
        if (mockData.checkpointsByTaskId[id]) {
          out[id] = mockData.checkpointsByTaskId[id]!;
        }
      }
      return out;
    },
  }),
}));

vi.mock("@multica/core/issues/queries", () => ({
  issueKeys: {
    tasks: (issueId: string, wsId: string) => ["issue-tasks", issueId, wsId],
  },
  childIssuesOptions: (wsId: string, issueId: string) => ({
    queryKey: ["child-issues", wsId, issueId],
    queryFn: async () => [],
  }),
  issueListOptions: (wsId: string) => ({
    queryKey: ["issue-list", wsId],
    queryFn: async () => mockData.workspaceIssues,
  }),
}));

vi.mock("@multica/core/runtimes/queries", () => ({
  runtimeListOptions: (wsId: string) => ({
    queryKey: ["runtime-list", wsId],
    queryFn: async () => mockData.runtimes,
  }),
}));

vi.mock("@multica/core/workspace/queries", () => ({
  agentListOptions: (wsId: string) => ({
    queryKey: ["agent-list", wsId],
    queryFn: async () => mockData.agents,
  }),
  memberListOptions: (wsId: string) => ({
    queryKey: ["member-list", wsId],
    queryFn: async () => mockData.members,
  }),
  squadListOptions: (wsId: string) => ({
    queryKey: ["squad-list", wsId],
    queryFn: async () => [],
  }),
}));

vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    issueDetail: (id: string) => `/ws/issues/${id}`,
  }),
}));

vi.mock("../../../common/actor-avatar", () => ({
  ActorAvatar: () => <span data-testid="actor-avatar" />,
}));

vi.mock("../../../navigation", () => ({
  AppLink: ({
    href,
    children,
    onClick,
  }: {
    href: string;
    children: React.ReactNode;
    onClick?: () => void;
  }) => (
    <a href={href} onClick={onClick}>
      {children}
    </a>
  ),
}));

vi.mock("../../../common/task-transcript", () => ({
  TranscriptButton: ({
    open,
    task,
    embedded,
    onBack,
    onOpenChange,
  }: {
    open?: boolean;
    task: AgentTask;
    embedded?: boolean;
    onBack?: () => void;
    onOpenChange?: (open: boolean) => void;
  }) =>
    open ? (
      <button
        type="button"
        data-testid="mock-topology-transcript"
        data-task-id={task.id}
        data-embedded={String(Boolean(embedded))}
        onClick={() => (onBack ? onBack() : onOpenChange?.(false))}
      >
        Transcript open
      </button>
    ) : null,
}));

vi.mock("../task-knowledge-panel", () => ({
  TaskKnowledgePanel: () => null,
}));

vi.mock("../terminate-task-confirm-dialog", () => ({
  TerminateTaskConfirmDialog: () => null,
}));

vi.mock("@multica/ui/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({
    children,
    showCloseButton,
    showMaximizeButton,
  }: {
    children: React.ReactNode;
    showCloseButton?: boolean;
    showMaximizeButton?: boolean;
  }) => (
    <div
      data-testid="topology-dialog-content"
      data-show-close-button={String(showCloseButton ?? true)}
      data-show-maximize-button={String(showMaximizeButton ?? true)}
    >
      {children}
    </div>
  ),
  DialogMaximize: () => (
    <button type="button" data-slot="popup-maximize" aria-label="Maximize">
      Maximize
    </button>
  ),
  DialogHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogDescription: ({ children }: { children: React.ReactNode }) => (
    <p>{children}</p>
  ),
  DialogFooter: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
}));

import { ExecutionTopologyDialog } from "./execution-topology-dialog";

function makeTask(
  overrides: Partial<AgentTask> & { id: string; agent_id: string },
): AgentTask {
  return {
    runtime_id: "rt-1",
    issue_id: "issue-1",
    status: "running",
    priority: 0,
    dispatched_at: "2026-12-15T00:00:00Z",
    started_at: "2026-12-15T00:00:05Z",
    completed_at: null,
    result: null,
    error: null,
    created_at: "2026-12-15T00:00:00Z",
    branch_name: "feat/quota-lock",
    relative_work_dir: "server/pkg/quota",
    work_dir: "/Users/secret-local-user/private/repo",
    ...overrides,
  };
}

function makeAgent(
  overrides: Partial<Agent> & { id: string; name: string },
): Agent {
  return {
    workspace_id: "ws-1",
    runtime_id: "rt-1",
    description: "",
    instructions: "",
    avatar_url: null,
    runtime_mode: "cloud",
    runtime_config: {},
    custom_args: [],
    visibility: "workspace",
    permission_mode: "public_to",
    invocation_targets: [],
    status: "working",
    max_concurrent_tasks: 2,
    model: "gpt-6.2",
    owner_id: "u-1",
    skills: [],
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

function makeRuntime(
  overrides: Partial<AgentRuntime> & { id: string; name: string },
): AgentRuntime {
  return {
    workspace_id: "ws-1",
    daemon_id: "d-1",
    custom_name: null,
    runtime_mode: "cloud",
    provider: "codex",
    launch_header: "",
    status: "online",
    device_info: "linux",
    metadata: {},
    owner_id: "u-1",
    visibility: "public",
    last_seen_at: "2026-12-15T00:00:00Z",
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

function makeIssue(
  overrides: Partial<Issue> & { id: string; identifier: string; title: string },
): Issue {
  return {
    workspace_id: "ws-1",
    number: 1,
    description: null,
    status: "in_progress",
    priority: "medium",
    assignee_type: "agent",
    assignee_id: "a-1",
    creator_type: "member",
    creator_id: "u-1",
    parent_issue_id: null,
    project_id: null,
    position: 0,
    stage: null,
    start_date: null,
    due_date: null,
    metadata: {},
    properties: {},
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithI18n(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  batchCheckpointsSpy.mockClear();
  mockData.snapshotTasks = [];
  mockData.summaries = [];
  mockData.workspaceIssues = [];
  mockData.agents = [];
  mockData.runtimes = [];
  mockData.members = [];
  mockData.checkpointsByTaskId = {};
});

describe("ExecutionTopologyDialog", () => {
  it("renders 3-column topology, preserves privacy boundaries, links runtime selection, and switches to workspace scope", async () => {
    const taskIssue1 = makeTask({
      id: "t-main",
      issue_id: "issue-1",
      agent_id: "a-1",
      runtime_id: "rt-1",
      attribution: {
        source: "direct_human",
        precise: true,
        originator: { id: "u-1", name: "Artisan" },
      },
    });
    const taskChild = makeTask({
      id: "t-child",
      issue_id: "issue-child",
      agent_id: "a-2",
      runtime_id: "rt-2",
      branch_name: "feat/child-ui",
      relative_work_dir: "apps/web",
    });
    const taskOther = makeTask({
      id: "t-other",
      issue_id: "issue-other",
      agent_id: "a-2",
      runtime_id: "rt-2",
      branch_name: "fix/other-bug",
      relative_work_dir: "packages/core",
      attribution: {
        source: "autopilot_trigger",
        precise: true,
      },
    });

    mockData.snapshotTasks = [taskIssue1, taskChild, taskOther];
    mockData.agents = [
      makeAgent({ id: "a-1", name: "Codex Core", model: "gpt-6.2" }),
      makeAgent({ id: "a-2", name: "Claude UI", model: "claude-4.5" }),
    ];
    mockData.runtimes = [
      makeRuntime({
        id: "rt-1",
        name: "raw-secret-hostname-1",
        custom_name: "Cloud Runner Alpha",
      }),
      makeRuntime({
        id: "rt-2",
        name: "raw-secret-hostname-2",
        custom_name: "Local Mac Mini",
        runtime_mode: "local",
      }),
    ];
    mockData.workspaceIssues = [
      makeIssue({ id: "issue-1", identifier: "MUL-10", title: "Quota service" }),
      makeIssue({
        id: "issue-child",
        identifier: "MUL-11",
        title: "Quota banner",
        parent_issue_id: "issue-1",
      }),
      makeIssue({
        id: "issue-other",
        identifier: "MUL-99",
        title: "Unrelated hotfix",
      }),
    ];

    renderWithQuery(
      <ExecutionTopologyDialog
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        defaultScope="issue"
        issue={{ id: "issue-1", identifier: "MUL-10", title: "Quota service" }}
        issueTasks={[taskIssue1]}
        childIssues={[mockData.workspaceIssues[1]!]}
      />,
    );

    // Issue scope shows parent + child tasks and custom runtime labels only
    expect((await screen.findAllByText(/Cloud Runner Alpha/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Local Mac Mini/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/MUL-11 · Quota banner/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/MUL-99 · Unrelated hotfix/)).toBeNull();

    // Issue scope with parent + child shows the "This issue" badge only on the current issue card
    const currentBadges = screen
      .getAllByText("This issue")
      .filter((el) => el.getAttribute("role") !== "tab");
    expect(currentBadges).toHaveLength(1);
    expect(currentBadges[0]?.className).toContain("text-info");
    expect(currentBadges[0]?.className).not.toContain("warning");

    // Privacy checks: never leak raw runtime daemon names or absolute work_dir
    expect(screen.queryByText(/raw-secret-hostname/)).toBeNull();
    expect(screen.queryByText(/secret-local-user/)).toBeNull();
    expect(screen.getByText(/feat\/quota-lock · server\/pkg\/quota/)).toBeTruthy();

    // Selecting right-column runtime focuses its linked task in the bottom inspector
    fireEvent.click(screen.getByRole("button", { name: /Local Mac Mini/ }));
    expect(screen.getByText(/feat\/child-ui · apps\/web/)).toBeTruthy();

    // Full log button switches to embedded evidence view inside the same workbench (zero nested modals)
    fireEvent.click(screen.getByRole("button", { name: /Full log/i }));
    const embeddedTranscript = screen.getByTestId("mock-topology-transcript");
    expect(embeddedTranscript.getAttribute("data-task-id")).toBe("t-child");
    expect(embeddedTranscript.getAttribute("data-embedded")).toBe("true");

    // Switching to Workspace scope reveals per-runtime swimlanes across the entire workspace
    fireEvent.click(screen.getByRole("tab", { name: "Workspace" }));
    expect(
      (await screen.findAllByText(/MUL-99 · Unrelated hotfix/)).length,
    ).toBeGreaterThan(0);
  });

  it("renders maximize and close controls inline in the custom header instead of overlapping built-in chrome", () => {
    renderWithQuery(
      <ExecutionTopologyDialog
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        defaultScope="workspace"
      />,
    );

    const content = screen.getByTestId("topology-dialog-content");
    expect(content.getAttribute("data-show-close-button")).toBe("false");
    expect(content.getAttribute("data-show-maximize-button")).toBe("false");

    const maximizeBtn = screen.getByRole("button", { name: "Maximize" });
    const closeBtn = screen.getByRole("button", { name: /Close topology/i });
    expect(maximizeBtn.parentElement).toBe(closeBtn.parentElement);
    expect(
      maximizeBtn.compareDocumentPosition(closeBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("omits the current-issue badge and shows run numbers when all tasks belong to the same issue", async () => {
    const completedRun = makeTask({
      id: "t-run-1",
      issue_id: "issue-solo",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "completed",
      created_at: "2026-12-15T08:00:00Z",
      started_at: "2026-12-15T08:00:02Z",
      completed_at: "2026-12-15T08:01:04Z",
    });
    const activeRun = makeTask({
      id: "t-run-2",
      issue_id: "issue-solo",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "running",
      created_at: "2026-12-15T08:05:00Z",
      started_at: "2026-12-15T08:05:02Z",
    });

    mockData.agents = [makeAgent({ id: "a-1", name: "Claude" })];
    mockData.runtimes = [
      makeRuntime({ id: "rt-1", name: "raw-host", custom_name: "MacBook" }),
    ];

    renderWithQuery(
      <ExecutionTopologyDialog
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        defaultScope="issue"
        issue={{
          id: "issue-solo",
          identifier: "POLA-37",
          title: "Disable access code prompt",
        }}
        issueTasks={[completedRun, activeRun]}
        childIssues={[]}
      />,
    );

    expect(await screen.findByText("#2")).toBeTruthy();
    expect(screen.getByText("#1")).toBeTruthy();

    // Only the scope tab carries "This issue"; task cards do not show a redundant badge
    const thisIssueMatches = screen.getAllByText("This issue");
    expect(thisIssueMatches).toHaveLength(1);
    expect(thisIssueMatches[0]?.getAttribute("role")).toBe("tab");
  });

  it("explains failed, cancelled, and rework-limit states clearly and scopes rework-limit alerts to the latest run", async () => {
    const failedRun = makeTask({
      id: "t-failed",
      issue_id: "issue-squad",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "failed",
      error: "Runtime heartbeat expired",
      created_at: "2026-12-15T08:00:00Z",
      completed_at: "2026-12-15T08:10:00Z",
    });
    const completedRun = makeTask({
      id: "t-completed",
      issue_id: "issue-squad",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "completed",
      created_at: "2026-12-15T08:15:00Z",
      completed_at: "2026-12-15T08:20:00Z",
    });
    const latestCancelledRun = makeTask({
      id: "t-latest-cancelled",
      issue_id: "issue-squad",
      agent_id: "a-2",
      runtime_id: "rt-1",
      status: "cancelled",
      created_at: "2026-12-15T08:25:00Z",
      completed_at: "2026-12-15T08:25:11Z",
    });

    mockData.agents = [
      makeAgent({ id: "a-1", name: "Implementer" }),
      makeAgent({ id: "a-2", name: "Delivery Lead" }),
    ];
    mockData.runtimes = [
      makeRuntime({ id: "rt-1", name: "raw-host", custom_name: "MacBook" }),
    ];
    mockData.summaries = [
      {
        issue_id: "issue-squad",
        mode: "squad",
        status: "failed",
        attention: "rework_limit",
        rework_count: 3,
        total_duration_ms: 600_000,
        active_role_label: "Implementer",
        stage_index: 1,
        stage_total: 4,
        roles: [
          {
            agent_id: "a-1",
            role_label: "Implementer",
            status: "failed",
            duration_ms: 100_000,
          },
          {
            agent_id: "a-2",
            role_label: "Reviewer",
            status: "returned",
            duration_ms: 50_000,
          },
        ],
      },
    ];

    renderWithQuery(
      <ExecutionTopologyDialog
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        defaultScope="issue"
        issue={{
          id: "issue-squad",
          identifier: "POLA-31",
          title: "Multi-turn squad delivery",
        }}
        issueTasks={[failedRun, completedRun, latestCancelledRun]}
        childIssues={[]}
      />,
    );

    // Explicit readable status badges appear for every terminal state (including Cancelled)
    expect((await screen.findAllByText("Failed")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Completed").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cancelled").length).toBeGreaterThan(0);

    // Default selection is the failed run (#1): shows concrete failure error on card and in bottom inspector
    expect(screen.getAllByText("Runtime heartbeat expired").length).toBeGreaterThanOrEqual(2);

    // Squad role dots carry both role name and role status in their tooltip
    expect(
      (await screen.findAllByTitle("Implementer · Failed")).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByTitle("Reviewer · Returned").length).toBeGreaterThan(0);

    // Only the latest run (#3) renders the rework-limit "Needs human" pill with full explanatory tooltip
    const needsHumanBadges = screen.getAllByText("Needs human");
    expect(needsHumanBadges).toHaveLength(1);
    expect(needsHumanBadges[0]?.parentElement?.getAttribute("title")).toContain(
      "Returned 3 times",
    );

    // Selecting the latest run reveals the full rework-limit notice in the bottom inspector
    fireEvent.click(screen.getByRole("button", { name: /#3/ }));
    expect(screen.getByText(/Returned 3 times/)).toBeTruthy();
  });

  it("renders clickable stage checkpoint pills and dashed inherited pre-fork pills inside topology task cards", async () => {
    const rootRun = makeTask({
      id: "t-root",
      issue_id: "issue-fork-ui",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "failed",
      fork_root_task_id: "t-root",
      branch_adoption_state: "candidate",
      created_at: "2026-12-21T08:00:00Z",
    });
    const forkRun = makeTask({
      id: "t-fork-1",
      issue_id: "issue-fork-ui",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "completed",
      forked_from_task_id: "t-root",
      forked_from_checkpoint_id: "cp-explore",
      fork_root_task_id: "t-root",
      fork_branch_label: "Fork #1",
      steering_prompt: "Use internal/redislock.AcquireWithTTL",
      branch_adoption_state: "candidate",
      created_at: "2026-12-21T08:05:00Z",
    });

    mockData.agents = [makeAgent({ id: "a-1", name: "Backend Coder" })];
    mockData.runtimes = [
      makeRuntime({ id: "rt-1", name: "local", custom_name: "MacBook" }),
    ];
    mockData.checkpointsByTaskId = {
      "t-root": [
        {
          id: "cp-explore",
          workspace_id: "ws-1",
          task_id: "t-root",
          seq: 14,
          stage_kind: "explore",
          label: "Explore complete",
          git_snapshot_sha: "a8f3c12a8f3c12a8f3c12a8f3c12a8f3c12a8f3c",
          changed_files_count: 0,
          status: "available",
          created_at: "2026-12-21T08:01:00Z",
        },
      ],
      "t-fork-1": [
        {
          id: "cp-fork-impl",
          workspace_id: "ws-1",
          task_id: "t-fork-1",
          seq: 9,
          stage_kind: "implement",
          label: "Redis lock impl",
          git_snapshot_sha: "e51b77de51b77de51b77de51b77de51b77de51b7",
          changed_files_count: 2,
          status: "available",
          created_at: "2026-12-21T08:06:00Z",
        },
      ],
    };

    renderWithQuery(
      <ExecutionTopologyDialog
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        defaultScope="issue"
        issue={{
          id: "issue-fork-ui",
          identifier: "MUL-412",
          title: "Payment callback lock",
        }}
        issueTasks={[rootRun, forkRun]}
        childIssues={[]}
      />,
    );

    // Root card renders clickable Explore checkpoint pill with short SHA
    const explorePill = await screen.findByRole("button", {
      name: /Fork from Explore \(seq #14\)/i,
    });
    expect(explorePill.textContent).toContain("a8f3c12");

    // Forked card renders dashed inherited Explore pill + clickable Implement pill
    const forkStrip = await screen.findByTestId("topology-stage-pills-t-fork-1");
    expect(forkStrip.querySelector('[data-inherited="true"]')?.textContent).toContain(
      "Reused #14",
    );
    expect(
      screen.getByRole("button", { name: /Fork from Implement \(seq #9\)/i }),
    ).toBeTruthy();

    // Clicking a stage checkpoint pill opens ForkRetryDrawer pre-locked to seq #14
    fireEvent.click(explorePill);
    expect(await screen.findByText(/seq #14/)).toBeTruthy();

    // Checkpoints for all visible tasks were fetched in a single batched query (no N+1)
    expect(batchCheckpointsSpy).toHaveBeenCalledTimes(1);
    expect(batchCheckpointsSpy).toHaveBeenCalledWith(
      expect.arrayContaining(["t-root", "t-fork-1"]),
    );
  });

  it("does not leak the issue-level live current_action onto historical completed task cards", async () => {
    const liveAction = "Running stress concurrency regression check on Linux Runner";
    const historicalNoNote = makeTask({
      id: "t-hist-1",
      issue_id: "issue-relay",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "completed",
      created_at: "2026-12-15T08:00:00Z",
      started_at: "2026-12-15T08:00:02Z",
      completed_at: "2026-12-15T08:04:02Z",
    });
    const historicalWithNote = makeTask({
      id: "t-hist-2",
      issue_id: "issue-relay",
      agent_id: "a-2",
      runtime_id: "rt-1",
      status: "completed",
      trigger_summary: "Fix quota mutex race condition",
      created_at: "2026-12-15T08:05:00Z",
      started_at: "2026-12-15T08:05:02Z",
      completed_at: "2026-12-15T08:12:02Z",
    });
    const activeRun = makeTask({
      id: "t-live-3",
      issue_id: "issue-relay",
      agent_id: "a-2",
      runtime_id: "rt-1",
      status: "running",
      created_at: new Date(Date.now() - 30_000).toISOString(),
      started_at: new Date(Date.now() - 25_000).toISOString(),
    });

    mockData.agents = [
      makeAgent({ id: "a-1", name: "Architect" }),
      makeAgent({ id: "a-2", name: "Fullstack" }),
    ];
    mockData.runtimes = [
      makeRuntime({ id: "rt-1", name: "raw-linux", custom_name: "Linux Runner" }),
    ];
    mockData.summaries = [
      {
        issue_id: "issue-relay",
        mode: "single",
        status: "running",
        attention: "none",
        last_activity_at: new Date(Date.now() - 5_000).toISOString(),
        total_duration_ms: 25_000,
        stage_index: 2,
        stage_total: 4,
        stage_kind: "verify",
        current_action: liveAction,
      },
    ];

    renderWithQuery(
      <ExecutionTopologyDialog
        open
        onOpenChange={vi.fn()}
        workspaceId="ws-1"
        defaultScope="issue"
        issue={{
          id: "issue-relay",
          identifier: "TRC-2",
          title: "Cross-runtime relay loop",
        }}
        issueTasks={[historicalNoNote, historicalWithNote, activeRun]}
        childIssues={[]}
      />,
    );

    // The active run (#3) shows the live current_action, and ONLY once across all cards.
    const liveMatches = await screen.findAllByText(liveAction);
    expect(liveMatches).toHaveLength(1);

    const card3 = screen.getByRole("button", { name: /#3/ });
    const card2 = screen.getByRole("button", { name: /#2/ });
    const card1 = screen.getByRole("button", { name: /#1/ });

    expect(card3.textContent).toContain(liveAction);
    expect(card2.textContent).not.toContain(liveAction);
    expect(card2.textContent).toContain("Fix quota mutex race condition");
    expect(card1.textContent).not.toContain(liveAction);
    // Completed run without its own trigger/handoff note falls back to the terminal stage label.
    expect(card1.textContent).toContain("Summarize & deliver");
  });

  it("transitions an open topology card to stalled after 2m and keeps ticking silence duration live", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const startMs = Date.parse("2026-12-15T08:00:00Z");
    vi.setSystemTime(startMs + 115_000); // 1m 55s silent when dialog opens

    const runningTask = makeTask({
      id: "t-topo-stall",
      issue_id: "issue-stall-topo",
      agent_id: "a-1",
      runtime_id: "rt-1",
      status: "running",
      created_at: "2026-12-15T08:00:00Z",
      started_at: "2026-12-15T08:00:00Z",
      completed_at: null,
    });
    mockData.agents = [makeAgent({ id: "a-1", name: "Codex" })];
    mockData.runtimes = [
      makeRuntime({ id: "rt-1", name: "raw-linux", custom_name: "Linux Runner" }),
    ];
    mockData.summaries = [
      {
        issue_id: "issue-stall-topo",
        mode: "single",
        status: "running",
        attention: "none",
        last_activity_at: "2026-12-15T08:00:00Z",
        total_duration_ms: 115_000,
        stage_index: 1,
        stage_total: 4,
        stage_kind: "implement",
        current_action: "Running tests",
      },
    ];

    try {
      renderWithQuery(
        <ExecutionTopologyDialog
          open
          onOpenChange={vi.fn()}
          workspaceId="ws-1"
          defaultScope="issue"
          issue={{
            id: "issue-stall-topo",
            identifier: "TRC-9",
            title: "Stall topology live test",
          }}
          issueTasks={[runningTask]}
          childIssues={[]}
        />,
      );

      // Flush React Query microtasks (summaries/agents/runtimes)
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.queryByText(/Quiet 02:00/)).toBeNull();

      // Cross the 120s stall threshold while dialog stays open
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText(/Quiet 02:00/)).toBeTruthy();

      // Keep advancing with no new events: silence counter ticks live
      await act(async () => {
        vi.advanceTimersByTime(15_000);
      });
      expect(screen.getByText(/Quiet 02:15/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
