// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Agent,
  AgentRuntime,
  AgentTask,
  Issue,
  IssueExecutionSummary,
  MemberWithUser,
} from "@multica/core/types";
import { renderWithI18n } from "../../../test/i18n";

const mockData = vi.hoisted(() => ({
  snapshotTasks: [] as AgentTask[],
  summaries: [] as IssueExecutionSummary[],
  workspaceIssues: [] as Issue[],
  agents: [] as Agent[],
  runtimes: [] as AgentRuntime[],
  members: [] as MemberWithUser[],
}));

vi.mock("@multica/core/api", () => ({
  api: {
    listTasksByIssue: vi.fn().mockResolvedValue([]),
    cancelTask: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("@multica/core/agents/queries", () => ({
  agentTaskSnapshotOptions: (wsId: string) => ({
    queryKey: ["agent-task-snapshot", wsId],
    queryFn: async () => mockData.snapshotTasks,
  }),
  issueExecutionSummariesOptions: (wsId: string) => ({
    queryKey: ["issue-execution-summaries", wsId],
    queryFn: async () => mockData.summaries,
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
    onOpenChange,
  }: {
    open?: boolean;
    task: AgentTask;
    onOpenChange?: (open: boolean) => void;
  }) =>
    open ? (
      <button
        type="button"
        data-testid="mock-topology-transcript"
        data-task-id={task.id}
        onClick={() => onOpenChange?.(false)}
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
  mockData.snapshotTasks = [];
  mockData.summaries = [];
  mockData.workspaceIssues = [];
  mockData.agents = [];
  mockData.runtimes = [];
  mockData.members = [];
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

    // Privacy checks: never leak raw runtime daemon names or absolute work_dir
    expect(screen.queryByText(/raw-secret-hostname/)).toBeNull();
    expect(screen.queryByText(/secret-local-user/)).toBeNull();
    expect(screen.getByText(/feat\/quota-lock · server\/pkg\/quota/)).toBeTruthy();

    // Selecting right-column runtime focuses its linked task in the bottom inspector
    fireEvent.click(screen.getByRole("button", { name: /Local Mac Mini/ }));
    expect(screen.getByText(/feat\/child-ui · apps\/web/)).toBeTruthy();

    // Full log button opens transcript for the currently focused task
    fireEvent.click(screen.getByRole("button", { name: /Full log/i }));
    expect(
      screen.getByTestId("mock-topology-transcript").getAttribute("data-task-id"),
    ).toBe("t-child");

    // Switching to Workspace scope reveals tasks across the entire workspace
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
});
