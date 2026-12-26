// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Agent, AgentRuntime, AgentTask, Squad, SquadMember } from "@multica/core/types";
import { renderWithI18n } from "../../../test/i18n";

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
  useOptionalWorkspaceId: () => "ws-1",
}));

const rerunIssueMock = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock("@multica/core/api", () => ({
  api: {
    rerunIssue: rerunIssueMock,
    cancelTask: vi.fn().mockResolvedValue({}),
  },
  dispatchReasonCode: () => null,
}));

vi.mock("../../../common/actor-avatar", () => ({
  ActorAvatar: () => <span data-testid="actor-avatar" />,
}));

vi.mock("../../../common/squad-avatar", () => ({
  SquadAvatar: () => <span data-testid="squad-avatar" />,
}));

vi.mock("../../../common/task-transcript", () => ({
  TranscriptButton: ({
    open,
    initialSeq,
    task,
    onOpenChange,
  }: {
    open?: boolean;
    initialSeq?: number | null;
    task: AgentTask;
    onOpenChange?: (open: boolean) => void;
  }) =>
    open ? (
      <button
        type="button"
        data-testid="mock-transcript"
        data-task-id={task.id}
        data-initial-seq={initialSeq ?? ""}
        onClick={() => onOpenChange?.(false)}
      >
        Transcript open
      </button>
    ) : null,
}));

vi.mock("../task-knowledge-panel", () => ({
  TaskKnowledgePanel: () => null,
  TaskKnowledgeTrigger: () => null,
}));

vi.mock("../terminate-task-confirm-dialog", () => ({
  TerminateTaskConfirmDialog: () => null,
}));

import {
  buildSemanticStages,
  buildSquadRelayModel,
  detectExecutionStall,
} from "./build-execution-trace";
import { ExecutionTracePanel } from "./execution-trace-panel";
import { IssueExecutionBanner } from "./issue-execution-banner";
import type { LiveExecutionTraceState } from "./use-live-execution-trace";
import type { TimelineItem } from "../../../common/task-transcript/build-timeline";

function makeTask(overrides: Partial<AgentTask> & { id: string; agent_id: string }): AgentTask {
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
    branch_name: "feat/ws-quota",
    relative_work_dir: "server/pkg",
    ...overrides,
  };
}

function makeAgent(overrides: Partial<Agent> & { id: string; name: string }): Agent {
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
    model: "gpt-6.2-sol",
    owner_id: "user-1",
    skills: [],
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

const mockRuntime: AgentRuntime = {
  id: "rt-1",
  workspace_id: "ws-1",
  daemon_id: "d-1",
  name: "Codex (cloud-raw)",
  custom_name: "Cloud Box 1",
  runtime_mode: "cloud",
  provider: "codex",
  launch_header: "",
  status: "online",
  device_info: "linux",
  metadata: {},
  owner_id: "user-1",
  visibility: "public",
  last_seen_at: "2026-12-15T00:00:00Z",
  created_at: "2026-12-15T00:00:00Z",
  updated_at: "2026-12-15T00:00:00Z",
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ExecutionTracePanel & IssueExecutionBanner", () => {
  it("renders single-agent semantic stages and drills down with initialSeq", () => {
    const workDir = "polaris-fkx-5a4bc733949c/pola-22-e8b269257c94/workdir";
    const task = makeTask({ id: "t-single", agent_id: "a-1", relative_work_dir: workDir });
    const agent = makeAgent({ id: "a-1", name: "Codex" });
    const items: TimelineItem[] = [
      {
        seq: 10,
        type: "tool_use",
        tool: "Edit",
        input: { file_path: "server/pkg/quota.go", old_string: "a" },
        created_at: "2026-12-15T00:00:10Z",
      },
      {
        seq: 11,
        type: "tool_result",
        tool: "Edit",
        output: "ok",
        created_at: "2026-12-15T00:00:12Z",
      },
      {
        seq: 12,
        type: "tool_use",
        tool: "Bash",
        input: { command: "go test ./pkg/quota/..." },
        created_at: "2026-12-15T00:00:20Z",
      },
    ];
    const nowMs = Date.parse("2026-12-15T00:01:00Z");
    const singleRunTrace = buildSemanticStages(items, task, nowMs);

    const trace: LiveExecutionTraceState = {
      tasks: [task],
      activeTasks: [task],
      hasTasks: true,
      hasActiveTask: true,
      focusTask: task,
      focusAgent: agent,
      focusRuntime: mockRuntime,
      focusItems: items,
      singleRunTrace,
      squadRelay: null,
      stall: null,
      agents: [agent],
      runtimes: [mockRuntime],
      nowMs,
      loadingFocusMessages: false,
    };

    const onOpenTrace = vi.fn();
    renderWithI18n(
      <>
        <IssueExecutionBanner trace={trace} onOpenTrace={onOpenTrace} />
        <ExecutionTracePanel
          issueId="issue-1"
          workspaceId="ws-1"
          trace={trace}
          onSelectTask={vi.fn()}
        />
      </>,
    );

    // Displays runtime custom display name rather than raw daemon name
    expect(screen.getByText("Cloud Box 1")).not.toHaveClass("truncate");
    expect(screen.getByText(workDir)).not.toHaveClass("truncate");
    expect(screen.queryByText("Codex (cloud-raw)")).toBeNull();
    // Active stage is auto-expanded with the live command and drill-down button
    expect(screen.getAllByText("go test ./pkg/quota/...").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /^Log$/i }));
    const transcript = screen.getByTestId("mock-transcript");
    expect(transcript.getAttribute("data-task-id")).toBe("t-single");
    expect(transcript.getAttribute("data-initial-seq")).toBe("12");
  });

  it("renders custom squad dynamic order, rework return banner, and role selection", () => {
    const squad: Squad = {
      id: "sq-custom",
      workspace_id: "ws-1",
      name: "Growth Squad",
      description: "",
      instructions: "",
      avatar_url: null,
      leader_id: "a-lead",
      creator_id: "user-1",
      created_at: "2026-12-15T00:00:00Z",
      updated_at: "2026-12-15T00:00:00Z",
      archived_at: null,
      archived_by: null,
    };
    const agents = [
      makeAgent({ id: "a-lead", name: "Squad Lead" }),
      makeAgent({ id: "a-dev", name: "Builder" }),
      makeAgent({ id: "a-rev", name: "Reviewer" }),
    ];
    const members: SquadMember[] = [
      { id: "m0", squad_id: "sq-custom", member_type: "agent", member_id: "a-lead", role: "Lead", created_at: "2026-12-15T00:00:00Z" },
      { id: "m1", squad_id: "sq-custom", member_type: "agent", member_id: "a-dev", role: "Builder", created_at: "2026-12-15T00:00:00Z" },
      { id: "m2", squad_id: "sq-custom", member_type: "agent", member_id: "a-rev", role: "Reviewer", created_at: "2026-12-15T00:00:00Z" },
    ];
    const t1 = makeTask({
      id: "t1",
      agent_id: "a-dev",
      status: "completed",
      created_at: "2026-12-15T00:01:00Z",
      started_at: "2026-12-15T00:01:00Z",
      completed_at: "2026-12-15T00:03:00Z",
    });
    const t2 = makeTask({
      id: "t2",
      agent_id: "a-rev",
      status: "completed",
      created_at: "2026-12-15T00:04:00Z",
      started_at: "2026-12-15T00:04:00Z",
      completed_at: "2026-12-15T00:05:00Z",
    });
    const t3 = makeTask({
      id: "t3",
      agent_id: "a-dev",
      status: "running",
      created_at: "2026-12-15T00:06:00Z",
      started_at: "2026-12-15T00:06:00Z",
      completed_at: null,
    });

    const nowMs = Date.parse("2026-12-15T00:07:00Z");
    const squadRelay = buildSquadRelayModel({
      squad,
      members,
      tasks: [t1, t2, t3],
      agents,
      nowMs,
    });

    const trace: LiveExecutionTraceState = {
      tasks: [t1, t2, t3],
      activeTasks: [t3],
      hasTasks: true,
      hasActiveTask: true,
      focusTask: t3,
      focusAgent: agents[1]!,
      focusRuntime: mockRuntime,
      focusItems: [],
      singleRunTrace: buildSemanticStages([], t3, nowMs),
      squadRelay,
      stall: null,
      agents,
      runtimes: [mockRuntime],
      nowMs,
      loadingFocusMessages: false,
    };

    const onSelectTask = vi.fn();
    renderWithI18n(
      <ExecutionTracePanel
        issueId="issue-1"
        workspaceId="ws-1"
        trace={trace}
        onSelectTask={onSelectTask}
      />,
    );

    expect(screen.getByText("Growth Squad")).toBeTruthy();
    expect(screen.getByText("Dynamic order")).toBeTruthy();
    expect(screen.getByText(/Reviewer returned to Builder \(1\)/)).toBeTruthy();

    // The same role appears in the selector and the duration legend.
    for (const label of screen.getAllByText("Reviewer")) {
      expect(label).not.toHaveClass("truncate");
    }
    const role = screen.getByRole("button", { name: "Reviewer Returned" });
    const chain = screen.getByTestId("squad-relay-chain");
    expect(chain).toContainElement(role);
    expect(chain).toHaveClass("flex", "flex-col");
    expect(chain).not.toHaveClass("overflow-x-auto");
    expect(chain.className).toMatch(/@\S+:flex-row/);
    expect(chain.className).toMatch(/@\S+:flex-wrap/);
    // Single-focus spectral beam applies only to the active role node.
    const activeRole = within(chain).getByRole("button", { name: "Builder Rework #2" });
    expect(activeRole).toHaveClass("squad-relay-beam");
    expect(role).not.toHaveClass("squad-relay-beam");
    fireEvent.click(role);
    expect(onSelectTask).toHaveBeenCalledWith("t2");
    onSelectTask.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /#2 · Reviewer/ }));
    expect(onSelectTask).toHaveBeenCalledWith("t2");
  });

  it("shows stall warning with last-log drill-down, comment jump, @lead prefill, and failed turn retry", () => {
    rerunIssueMock.mockClear();
    const squad: Squad = {
      id: "sq-fd",
      workspace_id: "ws-1",
      name: "Feature Squad",
      description: "",
      instructions: "",
      avatar_url: null,
      leader_id: "a-lead",
      creator_id: "user-1",
      template_key: "feature-delivery",
      created_at: "2026-12-15T00:00:00Z",
      updated_at: "2026-12-15T00:00:00Z",
      archived_at: null,
      archived_by: null,
    };
    const agents = [
      makeAgent({ id: "a-lead", name: "Delivery Lead", template_key: "feature-delivery-lead" }),
      makeAgent({ id: "a-dev", name: "Implementer", template_key: "implementer" }),
    ];
    const members: SquadMember[] = [
      { id: "m0", squad_id: "sq-fd", member_type: "agent", member_id: "a-lead", role: "Lead", created_at: "2026-12-15T00:00:00Z" },
      { id: "m1", squad_id: "sq-fd", member_type: "agent", member_id: "a-dev", role: "Implementer", created_at: "2026-12-15T00:00:00Z" },
    ];
    const failedTask = makeTask({
      id: "t-fail",
      agent_id: "a-dev",
      status: "failed",
      started_at: "2026-12-15T00:01:00Z",
      completed_at: "2026-12-15T00:02:00Z",
    });
    const runningTask = makeTask({
      id: "t-stall",
      agent_id: "a-dev",
      status: "running",
      created_at: "2026-12-15T00:03:00Z",
      started_at: "2026-12-15T00:03:00Z",
      completed_at: null,
    });
    const items: TimelineItem[] = [
      { seq: 42, type: "tool_use", tool: "Bash", input: { command: "go test ./..." }, created_at: "2026-12-15T00:03:30Z" },
    ];
    const nowMs = Date.parse("2026-12-15T00:06:30Z");
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(nowMs);
    const comments = [
      {
        type: "comment" as const,
        id: "c-dev-handoff",
        actor_type: "agent",
        actor_id: "a-dev",
        source_task_id: "t-stall",
        created_at: "2026-12-15T00:03:40Z",
        content: "Candidate `b7e210f`\n- Must-fix: guard nil workspace",
      },
    ];
    const squadRelay = buildSquadRelayModel({
      squad,
      members,
      tasks: [failedTask, runningTask],
      agents,
      comments,
      nowMs,
    });
    const stall = detectExecutionStall(runningTask, items, nowMs);

    const trace: LiveExecutionTraceState = {
      tasks: [failedTask, runningTask],
      activeTasks: [runningTask],
      hasTasks: true,
      hasActiveTask: true,
      focusTask: runningTask,
      focusAgent: agents[1]!,
      focusRuntime: mockRuntime,
      focusItems: items,
      singleRunTrace: buildSemanticStages(items, runningTask, nowMs),
      squadRelay,
      stall,
      agents,
      runtimes: [mockRuntime],
      nowMs,
      loadingFocusMessages: false,
    };

    const onJumpToComment = vi.fn();
    const onPrefillComment = vi.fn();

    renderWithI18n(
      <>
        <IssueExecutionBanner trace={trace} onOpenTrace={vi.fn()} />
        <ExecutionTracePanel
          issueId="issue-1"
          workspaceId="ws-1"
          trace={trace}
          onSelectTask={vi.fn()}
          onJumpToComment={onJumpToComment}
          onPrefillComment={onPrefillComment}
        />
      </>,
    );

    // Stall warning + last log drill-down
    expect(screen.getByText(/No new events for 3m 00s/)).toBeTruthy();
    expect(screen.getByText(/Quiet 3m 00s/)).toBeTruthy();

    // Advance wall clock without any new logs/events: both stall silence counters
    // and squad active durations must keep ticking (regression for frozen 2m 00s).
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getByText(/No new events for 3m 05s/)).toBeTruthy();
    expect(screen.getByText(/Quiet 3m 05s/)).toBeTruthy();
    expect(screen.getAllByText("3m 35s").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("4m 35s").length).toBeGreaterThanOrEqual(3);

    // Advance 3 hours: silence duration rolls into hours cleanly without new events.
    act(() => {
      vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    });
    expect(screen.getByText(/No new events for 3h 03m/)).toBeTruthy();
    expect(screen.getByText(/Quiet 3h 03m/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Last log/i }));
    expect(screen.getByTestId("mock-transcript").getAttribute("data-initial-seq")).toBe("42");

    // Handoff commit badge, must-fix item, and jump to comment
    expect(screen.getByText("b7e210f")).toBeTruthy();
    expect(screen.getByText(/Must-fix: guard nil workspace/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Comment$/i }));
    expect(onJumpToComment).toHaveBeenCalledWith("c-dev-handoff");

    // One-click @Lead guidance prefill
    fireEvent.click(screen.getByRole("button", { name: /@Lead/i }));
    expect(onPrefillComment).toHaveBeenCalledWith(
      "[@Delivery Lead](mention://agent/a-lead) ",
    );
  });

  it("retries a failed focused run directly from the trace panel", () => {
    rerunIssueMock.mockClear();
    const failedTask = makeTask({
      id: "t-failed-single",
      agent_id: "a-1",
      status: "failed",
      failure_reason: "timeout",
      completed_at: "2026-12-15T00:02:00Z",
    });
    const agent = makeAgent({ id: "a-1", name: "Codex" });
    const nowMs = Date.parse("2026-12-15T00:03:00Z");

    const trace: LiveExecutionTraceState = {
      tasks: [failedTask],
      activeTasks: [],
      hasTasks: true,
      hasActiveTask: false,
      focusTask: failedTask,
      focusAgent: agent,
      focusRuntime: mockRuntime,
      focusItems: [],
      singleRunTrace: buildSemanticStages([], failedTask, nowMs),
      squadRelay: null,
      stall: null,
      agents: [agent],
      runtimes: [mockRuntime],
      nowMs,
      loadingFocusMessages: false,
    };

    renderWithI18n(
      <ExecutionTracePanel
        issueId="issue-1"
        workspaceId="ws-1"
        trace={trace}
        onSelectTask={vi.fn()}
      />,
    );

    const retryButtons = screen.getAllByRole("button", { name: /^Retry$/i });
    fireEvent.click(retryButtons[0]!);
    expect(rerunIssueMock).toHaveBeenCalledWith("issue-1", "t-failed-single", {
      workspaceId: "ws-1",
    });
    // Top bar no longer duplicates Retry / Transcript icon buttons, and Task knowledge is folded into overflow menu.
    expect(screen.queryByRole("button", { name: "Task knowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "View transcript" })).toBeNull();
    // Primary action promotes Retry on failed runs (Carbon Ink primary fill), demoting Full log to outline.
    const footerRetry = retryButtons[retryButtons.length - 1]!;
    expect(footerRetry.className).toContain("bg-primary");
    const fullLogBtn = screen.getByRole("button", { name: /Full log/i });
    expect(fullLogBtn.className).toContain("border-input");
  });

  it("hides IssueExecutionBanner while tracePanelOpen is true for healthy runs, but keeps stall warnings visible", () => {
    const runningTask = makeTask({ id: "t-healthy", agent_id: "a-1", status: "running" });
    const agent = makeAgent({ id: "a-1", name: "Codex" });
    const nowMs = Date.parse("2026-12-15T00:01:00Z");
    const baseTrace: LiveExecutionTraceState = {
      tasks: [runningTask],
      activeTasks: [runningTask],
      hasTasks: true,
      hasActiveTask: true,
      focusTask: runningTask,
      focusAgent: agent,
      focusRuntime: mockRuntime,
      focusItems: [],
      singleRunTrace: buildSemanticStages([], runningTask, nowMs),
      squadRelay: null,
      stall: null,
      agents: [agent],
      runtimes: [mockRuntime],
      nowMs,
      loadingFocusMessages: false,
    };

    const { container, rerender } = renderWithI18n(
      <IssueExecutionBanner trace={baseTrace} tracePanelOpen onOpenTrace={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <IssueExecutionBanner
        trace={{
          ...baseTrace,
          stall: { isStalled: true, silentMs: 180_000, lastSeq: 12 },
        }}
        tracePanelOpen
        onOpenTrace={vi.fn()}
      />,
    );
    expect(screen.getByText(/Quiet 3m 00s/)).toBeTruthy();
  });

  it("toggles SquadTurnRow and StageCard expansion on click and double-click", () => {
    // 1) Squad trace: focused turn starts expanded, can be collapsed and re-expanded
    const squad: Squad = {
      id: "sq-toggle",
      workspace_id: "ws-1",
      name: "Security Squad",
      description: "",
      instructions: "",
      avatar_url: null,
      leader_id: "a-lead",
      creator_id: "user-1",
      created_at: "2026-12-15T00:00:00Z",
      updated_at: "2026-12-15T00:00:00Z",
      archived_at: null,
      archived_by: null,
    };
    const agents = [
      makeAgent({ id: "a-lead", name: "Lead" }),
      makeAgent({ id: "a-dev", name: "Implementer" }),
    ];
    const members: SquadMember[] = [
      { id: "m0", squad_id: "sq-toggle", member_type: "agent", member_id: "a-lead", role: "Lead", created_at: "2026-12-15T00:00:00Z" },
      { id: "m1", squad_id: "sq-toggle", member_type: "agent", member_id: "a-dev", role: "Implementer", created_at: "2026-12-15T00:00:00Z" },
    ];
    const t1 = makeTask({
      id: "t-sq-1",
      agent_id: "a-dev",
      status: "completed",
      created_at: "2026-12-15T00:01:00Z",
      started_at: "2026-12-15T00:01:00Z",
      completed_at: "2026-12-15T00:02:00Z",
    });
    const nowMs = Date.parse("2026-12-15T00:03:00Z");
    const squadRelay = buildSquadRelayModel({
      squad,
      members,
      tasks: [t1],
      agents,
      nowMs,
    });
    const squadTrace: LiveExecutionTraceState = {
      tasks: [t1],
      activeTasks: [],
      hasTasks: true,
      hasActiveTask: false,
      focusTask: t1,
      focusAgent: agents[1]!,
      focusRuntime: mockRuntime,
      focusItems: [],
      singleRunTrace: buildSemanticStages([], t1, nowMs),
      squadRelay,
      stall: null,
      agents,
      runtimes: [mockRuntime],
      nowMs,
      loadingFocusMessages: false,
    };

    const { rerender } = renderWithI18n(
      <ExecutionTracePanel
        issueId="issue-1"
        workspaceId="ws-1"
        trace={squadTrace}
        onSelectTask={vi.fn()}
      />,
    );

    const turnButton = screen.getByRole("button", { name: /#1 · Implementer/ });
    expect(turnButton).toHaveAttribute("aria-expanded", "true");

    // Click collapses the focused squad turn
    fireEvent.click(turnButton);
    expect(turnButton).toHaveAttribute("aria-expanded", "false");

    // Double-click expands it back
    fireEvent.doubleClick(turnButton);
    expect(turnButton).toHaveAttribute("aria-expanded", "true");

    // Browser double-click sequence (detail 1 -> detail 2 -> dblclick detail 2) toggles cleanly once
    fireEvent.click(turnButton, { detail: 1 });
    fireEvent.click(turnButton, { detail: 2 });
    fireEvent.doubleClick(turnButton, { detail: 2 });
    expect(turnButton).toHaveAttribute("aria-expanded", "false");

    // 2) Single-agent live trace: StageCard toggles on click and double-click
    const singleItems: TimelineItem[] = [
      {
        seq: 10,
        type: "tool_use",
        tool: "Edit",
        input: { file_path: "server/pkg/quota.go", old_string: "a" },
        created_at: "2026-12-15T00:01:10Z",
      },
    ];
    const singleTrace: LiveExecutionTraceState = {
      tasks: [t1],
      activeTasks: [],
      hasTasks: true,
      hasActiveTask: false,
      focusTask: t1,
      focusAgent: agents[1]!,
      focusRuntime: mockRuntime,
      focusItems: singleItems,
      singleRunTrace: buildSemanticStages(singleItems, t1, nowMs),
      squadRelay: null,
      stall: null,
      agents,
      runtimes: [mockRuntime],
      nowMs,
      loadingFocusMessages: false,
    };

    rerender(
      <ExecutionTracePanel
        issueId="issue-1"
        workspaceId="ws-1"
        trace={singleTrace}
        onSelectTask={vi.fn()}
      />,
    );

    const stageButton = screen.getByRole("button", { name: /Plan & implement changes/i });
    expect(stageButton).toHaveAttribute("aria-expanded", "false");
    fireEvent.doubleClick(stageButton);
    expect(stageButton).toHaveAttribute("aria-expanded", "true");
    fireEvent.doubleClick(stageButton);
    expect(stageButton).toHaveAttribute("aria-expanded", "false");
  });
});
