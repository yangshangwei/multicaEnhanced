import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@multica/core/api";
import { agentApprovalListOptions } from "@multica/core/agent-approvals/queries";
import { agentTaskSnapshotOptions } from "@multica/core/agents/queries";
import { useModalStore } from "@multica/core/modals";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import type { AgentApproval, AgentRuntime, AgentTask, Workspace } from "@multica/core/types";
import { renderWithI18n } from "../test/i18n";
import {
  GlobalRailDispatchPulse,
  WorkspaceDispatchPulse,
  deriveDispatchPulseSnapshot,
} from "./live-dispatch-pulse";

vi.mock("@multica/core/api", () => ({
  api: {
    getAgentTaskSnapshot: vi.fn(),
    listAgentApprovals: vi.fn(),
    listRuntimes: vi.fn(),
  },
}));

vi.mock("../navigation", () => ({
  AppLink: ({
    children,
    href,
    newTabTitle: _newTabTitle,
    ...props
  }: React.ComponentProps<"a"> & { newTabTitle?: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const WORKSPACE: Workspace = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Acme",
  slug: "acme",
  description: null,
  context: null,
  settings: {},
  repos: [],
  issue_prefix: "ACM",
  avatar_url: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function makeApproval(overrides: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "apr-1",
    workspace_id: WORKSPACE.id,
    agent_id: "agent-1",
    status: "pending",
    action_type: "shell_exec",
    summary: "Run deploy script",
    payload: {},
    risk_level: "high",
    requested_by_task_id: null,
    decided_by: null,
    decided_at: null,
    decision_note: null,
    created_at: "2026-12-23T00:00:00Z",
    updated_at: "2026-12-23T00:00:00Z",
    ...overrides,
  } as AgentApproval;
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-1",
    agent_id: "agent-1",
    runtime_id: "rt-1",
    issue_id: "issue-1",
    status: "running",
    priority: 0,
    dispatched_at: null,
    started_at: "2026-12-23T00:00:00Z",
    completed_at: null,
    result: null,
    error_message: null,
    created_at: "2026-12-23T00:00:00Z",
    ...overrides,
  } as AgentTask;
}

function makeRuntime(overrides: Partial<AgentRuntime> = {}): AgentRuntime {
  return {
    id: "rt-1",
    workspace_id: WORKSPACE.id,
    daemon_id: "daemon-1",
    name: "Mac Studio",
    runtime_mode: "local",
    provider: "claude",
    status: "online",
    device_info: "",
    metadata: {},
    owner_id: null,
    last_seen_at: "2026-12-23T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-12-23T00:00:00Z",
    ...overrides,
  } as AgentRuntime;
}

function setWindowDaemonAPI(
  daemonAPI:
    | {
        getStatus?: () => Promise<{ state?: string; daemonId?: string; deviceName?: string }>;
        onStatusChange?: (
          cb: (status: { state?: string; daemonId?: string; deviceName?: string }) => void,
        ) => () => void;
      }
    | undefined,
) {
  Object.defineProperty(window, "daemonAPI", {
    configurable: true,
    writable: true,
    value: daemonAPI,
  });
}

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

describe("deriveDispatchPulseSnapshot", () => {
  it("prioritizes pending approvals and daemon/runtime attention over active and healthy states", () => {
    const webDaemon = { daemonId: null, deviceName: null, running: false, state: null, available: false };
    expect(
      deriveDispatchPulseSnapshot({
        tasks: [makeTask({ status: "running" })],
        approvals: [makeApproval({ status: "pending" })],
        runtimes: [makeRuntime({ status: "online" })],
        daemon: webDaemon,
      }),
    ).toMatchObject({
      severity: "attention",
      pendingApprovals: 1,
      runningCount: 1,
      badgeCount: 1,
    });

    expect(
      deriveDispatchPulseSnapshot({
        tasks: [],
        approvals: [],
        runtimes: [makeRuntime({ status: "offline" })],
        daemon: webDaemon,
      }),
    ).toMatchObject({
      severity: "attention",
      runtimesOffline: true,
    });

    expect(
      deriveDispatchPulseSnapshot({
        tasks: [makeTask({ status: "running" }), makeTask({ id: "task-2", status: "queued" })],
        approvals: [],
        runtimes: [makeRuntime({ status: "online" })],
        daemon: webDaemon,
      }),
    ).toMatchObject({
      severity: "active",
      runningCount: 1,
      queuedCount: 1,
      badgeCount: 1,
    });
  });
});

describe("Live Dispatch Pulse components", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setWindowDaemonAPI(undefined);
    useModalStore.getState().close();
    vi.mocked(api.getAgentTaskSnapshot).mockResolvedValue([]);
    vi.mocked(api.listAgentApprovals).mockResolvedValue([]);
    vi.mocked(api.listRuntimes).mockResolvedValue([makeRuntime({ status: "online" })]);
  });

  afterEach(() => {
    setWindowDaemonAPI(undefined);
  });

  it("surfaces pending approvals in workspace footer and offers 1-click navigation to approvals, agents, and runtimes", async () => {
    vi.mocked(api.listAgentApprovals).mockResolvedValue([
      makeApproval({ id: "apr-1" }),
      makeApproval({ id: "apr-2" }),
    ]);
    vi.mocked(api.getAgentTaskSnapshot).mockResolvedValue([makeTask({ status: "running" })]);

    const client = createTestQueryClient();
    renderWithI18n(
      <QueryClientProvider client={client}>
        <WorkspaceDispatchPulse workspace={WORKSPACE} activeWorkspace />
      </QueryClientProvider>,
    );

    const trigger = await waitFor(() => {
      const btn = screen.getByRole("button", { name: /2 pending approvals/i });
      expect(btn).toHaveAttribute("data-pulse-severity", "attention");
      return btn;
    });

    fireEvent.click(trigger);

    const approvalsLink = await screen.findByRole("link", { name: "Review" });
    expect(approvalsLink).toHaveAttribute("href", "/acme/agents/approvals");

    const agentsLink = screen.getByRole("link", { name: "Agents" });
    expect(agentsLink).toHaveAttribute("href", "/acme/agents");

    const runtimesLink = screen.getByRole("link", { name: "Runtimes" });
    expect(runtimesLink).toHaveAttribute("href", "/acme/runtimes");
  });

  it("reacts to live Desktop daemon stopped/auth_expired transitions and opens Desktop daemon settings", async () => {
    let listener:
      | ((s: { state?: string; daemonId?: string; deviceName?: string }) => void)
      | null = null;
    setWindowDaemonAPI({
      getStatus: vi.fn().mockResolvedValue({
        state: "running",
        daemonId: "daemon-1",
        deviceName: "MacBook Pro",
      }),
      onStatusChange: vi.fn((cb) => {
        listener = cb;
        return vi.fn();
      }),
    });

    const client = createTestQueryClient();
    renderWithI18n(
      <QueryClientProvider client={client}>
        <GlobalRailDispatchPulse workspace={WORKSPACE} activeWorkspace />
      </QueryClientProvider>,
    );

    const railBtn = await waitFor(() => {
      const btn = screen.getByRole("button", { name: /Dispatch ready/i });
      expect(btn).toHaveAttribute("data-pulse-severity", "healthy");
      return btn;
    });

    act(() => {
      listener?.({ state: "stopped", daemonId: "daemon-1", deviceName: "MacBook Pro" });
    });
    expect(railBtn).toHaveAttribute("data-pulse-severity", "attention");
    expect(railBtn).toHaveAttribute("aria-label", expect.stringMatching(/Daemon stopped/i));

    act(() => {
      listener?.({ state: "auth_expired", daemonId: "daemon-1", deviceName: "MacBook Pro" });
    });
    expect(railBtn).toHaveAttribute("data-pulse-severity", "attention");
    expect(railBtn).toHaveAttribute("aria-label", expect.stringMatching(/Daemon sign-in expired/i));

    fireEvent.click(railBtn);

    const daemonSettingsBtn = await screen.findByRole("button", { name: "Settings" });
    fireEvent.click(daemonSettingsBtn);
    expect(useModalStore.getState().personalSettingsRequest).toMatchObject({
      section: "daemon",
    });
  });

  it("issues zero workspace HTTP requests on /account (activeWorkspace=false) while reading warm cache and live Desktop daemon IPC", async () => {
    let listener:
      | ((s: { state?: string; daemonId?: string; deviceName?: string }) => void)
      | null = null;
    setWindowDaemonAPI({
      getStatus: vi.fn().mockResolvedValue({
        state: "running",
        daemonId: "daemon-1",
        deviceName: "Workstation",
      }),
      onStatusChange: vi.fn((cb) => {
        listener = cb;
        return vi.fn();
      }),
    });

    const client = createTestQueryClient();
    client.setQueryData(agentApprovalListOptions(WORKSPACE.id, "pending").queryKey, [makeApproval()]);
    client.setQueryData(agentTaskSnapshotOptions(WORKSPACE.id).queryKey, [makeTask({ status: "running" })]);
    client.setQueryData(runtimeListOptions(WORKSPACE.id).queryKey, [makeRuntime({ status: "online" })]);

    const { rerender } = renderWithI18n(
      <QueryClientProvider client={client}>
        <GlobalRailDispatchPulse workspace={WORKSPACE} activeWorkspace={false} />
      </QueryClientProvider>,
    );

    const railBtn = screen.getByRole("button", { name: /1 pending approval/i });
    expect(railBtn).toHaveAttribute("data-pulse-severity", "attention");

    expect(api.listAgentApprovals).not.toHaveBeenCalled();
    expect(api.getAgentTaskSnapshot).not.toHaveBeenCalled();
    expect(api.listRuntimes).not.toHaveBeenCalled();

    // Even with workspace=null on /account, live Desktop daemon alerts still surface with zero HTTP calls.
    rerender(
      <QueryClientProvider client={client}>
        <GlobalRailDispatchPulse workspace={null} activeWorkspace={false} />
      </QueryClientProvider>,
    );

    act(() => {
      listener?.({ state: "recovery_paused", daemonId: "daemon-1", deviceName: "Workstation" });
    });

    const zeroWsBtn = screen.getByRole("button", { name: /Daemon recovery paused/i });
    expect(zeroWsBtn).toHaveAttribute("data-pulse-severity", "attention");
    expect(api.listAgentApprovals).not.toHaveBeenCalled();
    expect(api.getAgentTaskSnapshot).not.toHaveBeenCalled();
    expect(api.listRuntimes).not.toHaveBeenCalled();
  });
});
