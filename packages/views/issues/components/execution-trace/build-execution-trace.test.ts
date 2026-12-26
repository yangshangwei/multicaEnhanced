import { describe, expect, it } from "vitest";
import type {
  Agent,
  AgentTask,
  Squad,
  SquadMember,
  TimelineEntry,
} from "@multica/core/types";
import type { TimelineItem } from "../../../common/task-transcript/build-timeline";
import {
  buildCorrectionMentionMarkdown,
  buildSemanticStages,
  buildSquadRelayModel,
  detectExecutionStall,
  resolveIssueSquad,
} from "./build-execution-trace";
import {
  computeLiveDurationMs,
  formatCompactDuration,
} from "./live-duration-text";

function makeTask(overrides: Partial<AgentTask> & { id: string; agent_id: string }): AgentTask {
  return {
    runtime_id: "rt-1",
    issue_id: "issue-1",
    status: "completed",
    priority: 0,
    dispatched_at: "2026-12-15T00:00:00Z",
    started_at: "2026-12-15T00:00:05Z",
    completed_at: "2026-12-15T00:01:05Z",
    result: null,
    error: null,
    created_at: "2026-12-15T00:00:00Z",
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
    status: "idle",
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

function makeSquad(overrides: Partial<Squad> & { id: string; name: string; leader_id: string }): Squad {
  return {
    workspace_id: "ws-1",
    description: "",
    instructions: "",
    avatar_url: null,
    creator_id: "user-1",
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

function makeMember(
  overrides: Partial<SquadMember> & { member_id: string; role: string },
): SquadMember {
  return {
    id: `sm-${overrides.member_id}`,
    squad_id: "squad-1",
    member_type: "agent",
    created_at: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

describe("buildSemanticStages", () => {
  it("clusters raw read, write, and command calls into 4 heuristic stages", () => {
    const task = makeTask({
      id: "task-1",
      agent_id: "agent-1",
      status: "running",
      completed_at: null,
    });
    const items: TimelineItem[] = [
      {
        seq: 1,
        type: "tool_use",
        tool: "Read",
        input: { file_path: "/repo/server/pkg/quota/quota.go" },
        created_at: "2026-12-15T00:00:10Z",
      },
      {
        seq: 2,
        type: "tool_result",
        tool: "Read",
        output: "ok",
        created_at: "2026-12-15T00:00:12Z",
      },
      {
        seq: 3,
        type: "tool_use",
        tool: "Edit",
        input: {
          file_path: "/repo/server/pkg/quota/quota.go",
          old_string: "a",
          new_string: "b",
        },
        created_at: "2026-12-15T00:00:20Z",
      },
      {
        seq: 4,
        type: "tool_result",
        tool: "Edit",
        output: "updated",
        created_at: "2026-12-15T00:00:25Z",
      },
      {
        seq: 5,
        type: "tool_use",
        tool: "Bash",
        input: { command: "pnpm test --filter @multica/core" },
        created_at: "2026-12-15T00:00:30Z",
      },
    ];

    const trace = buildSemanticStages(items, task, Date.parse("2026-12-15T00:01:00Z"));
    expect(trace.source).toBe("heuristic");
    expect(trace.stages).toHaveLength(4);
    expect(trace.stages[0]?.status).toBe("done");
    expect(trace.stages[0]?.readCount).toBe(1);
    expect(trace.stages[1]?.status).toBe("done");
    expect(trace.stages[1]?.files).toEqual(["quota/quota.go"]);
    expect(trace.stages[2]?.status).toBe("active");
    expect(trace.stages[2]?.keyItems[0]?.status).toBe("running");
    expect(trace.stages[2]?.keyItems[0]?.seq).toBe(5);
    expect(trace.stages[3]?.status).toBe("pending");
    expect(trace.currentAction.kind).toBe("command");
    expect(trace.currentAction.label).toContain("pnpm test");
  });

  it("prefers agent-authored plan/todo snapshots over heuristic buckets", () => {
    const task = makeTask({
      id: "task-plan",
      agent_id: "agent-1",
      status: "running",
      completed_at: null,
    });
    const items: TimelineItem[] = [
      {
        seq: 1,
        type: "tool_use",
        tool: "TodoWrite",
        input: {
          todos: [
            { content: "Inspect quota handler", status: "completed" },
            { content: "Add concurrency lock guard", status: "in_progress" },
            { content: "Run race tests", status: "pending" },
          ],
        },
        created_at: "2026-12-15T00:00:10Z",
      },
      {
        seq: 2,
        type: "tool_result",
        tool: "TodoWrite",
        output: "ok",
        created_at: "2026-12-15T00:00:11Z",
      },
      {
        seq: 3,
        type: "tool_use",
        tool: "Edit",
        input: { file_path: "server/pkg/quota_lock.go", old_string: "x" },
        created_at: "2026-12-15T00:00:15Z",
      },
    ];

    const trace = buildSemanticStages(items, task, Date.parse("2026-12-15T00:00:30Z"));
    expect(trace.source).toBe("plan");
    expect(trace.stages.map((s) => s.customTitle)).toEqual([
      "Inspect quota handler",
      "Add concurrency lock guard",
      "Run race tests",
    ]);
    expect(trace.stages.map((s) => s.status)).toEqual(["done", "active", "pending"]);
    expect(trace.activeStageIndex).toBe(1);
    expect(trace.stages[1]?.keyItems[0]?.seq).toBe(3);
  });
});

describe("buildSquadRelayModel", () => {
  it("tracks built-in feature-delivery skips, rework return loop, and needs_retest", () => {
    const squad = makeSquad({
      id: "squad-fd",
      name: "特性交付小队",
      leader_id: "a-lead",
      template_key: "feature-delivery",
    });
    const agents = [
      makeAgent({ id: "a-lead", name: "特性交付队长", template_key: "feature-delivery-lead" }),
      makeAgent({ id: "a-pm", name: "产品分析师", template_key: "product-analyst" }),
      makeAgent({ id: "a-arch", name: "架构师", template_key: "architect" }),
      makeAgent({ id: "a-dev", name: "实现工程师", template_key: "implementer" }),
      makeAgent({ id: "a-qa", name: "测试工程师", template_key: "qa-engineer" }),
      makeAgent({ id: "a-rev", name: "代码审查员", template_key: "code-reviewer" }),
    ];
    const members = [
      makeMember({ member_id: "a-lead", role: "队长" }),
      makeMember({ member_id: "a-rev", role: "代码审查" }),
      makeMember({ member_id: "a-dev", role: "实现工程师" }),
      makeMember({ member_id: "a-pm", role: "产品分析" }),
      makeMember({ member_id: "a-qa", role: "测试工程师" }),
      makeMember({ member_id: "a-arch", role: "架构设计" }),
    ];
    const tasks = [
      makeTask({
        id: "t-lead-1",
        agent_id: "a-lead",
        created_at: "2026-12-15T00:00:00Z",
        started_at: "2026-12-15T00:00:00Z",
        completed_at: "2026-12-15T00:00:30Z",
      }),
      makeTask({
        id: "t-pm-1",
        agent_id: "a-pm",
        created_at: "2026-12-15T00:01:00Z",
        started_at: "2026-12-15T00:01:00Z",
        completed_at: "2026-12-15T00:02:00Z",
      }),
      // Architect skipped by lead
      makeTask({
        id: "t-dev-1",
        agent_id: "a-dev",
        created_at: "2026-12-15T00:03:00Z",
        started_at: "2026-12-15T00:03:00Z",
        completed_at: "2026-12-15T00:06:00Z",
      }),
      makeTask({
        id: "t-qa-1",
        agent_id: "a-qa",
        created_at: "2026-12-15T00:07:00Z",
        started_at: "2026-12-15T00:07:00Z",
        completed_at: "2026-12-15T00:09:00Z",
      }),
      makeTask({
        id: "t-rev-1",
        agent_id: "a-rev",
        created_at: "2026-12-15T00:10:00Z",
        started_at: "2026-12-15T00:10:00Z",
        completed_at: "2026-12-15T00:11:30Z",
      }),
      // Returned to implementer for round 2
      makeTask({
        id: "t-dev-2",
        agent_id: "a-dev",
        status: "running",
        created_at: "2026-12-15T00:12:00Z",
        started_at: "2026-12-15T00:12:00Z",
        completed_at: null,
      }),
    ];

    const relay = buildSquadRelayModel({
      squad,
      members,
      tasks,
      agents,
      nowMs: Date.parse("2026-12-15T00:14:00Z"),
    });

    expect(relay.isCustomOrder).toBe(false);
    // Built-in feature-delivery canonical order even when members array was shuffled
    expect(relay.roles.map((r) => r.agentId)).toEqual([
      "a-pm",
      "a-arch",
      "a-dev",
      "a-qa",
      "a-rev",
    ]);
    expect(relay.roles.map((r) => r.status)).toEqual([
      "done",
      "skipped",
      "active",
      "needs_retest",
      "returned",
    ]);
    expect(relay.reworkLoop).toEqual({
      fromAgentId: "a-rev",
      toAgentId: "a-dev",
      fromIndex: 4,
      toIndex: 2,
      returnCount: 1,
    });
    expect(relay.needsHumanAttention).toBe(false);
    expect(relay.activeTurn?.task.id).toBe("t-dev-2");
    expect(relay.activeTurn?.isRework).toBe(true);
    expect(relay.activeTurn?.round).toBe(2);
    expect(relay.roleTimeSlices.some((s) => s.isLeader)).toBe(true);
  });

  it("dynamically orders custom squad roles by actual handoff sequence followed by idle roster members", () => {
    const customSquad = makeSquad({
      id: "squad-custom",
      name: "增长实验小队",
      leader_id: "c-lead",
    });
    const agents = [
      makeAgent({ id: "c-lead", name: "实验队长" }),
      makeAgent({ id: "c-data", name: "数据分析" }),
      makeAgent({ id: "c-copy", name: "文案策划" }),
      makeAgent({ id: "c-fe", name: "前端落地" }),
      makeAgent({ id: "c-ops", name: "灰度发布" }),
    ];
    // Declared roster order differs from actual runtime handoff order
    const members = [
      makeMember({ member_id: "c-lead", role: "队长" }),
      makeMember({ member_id: "c-ops", role: "灰度发布" }),
      makeMember({ member_id: "c-fe", role: "前端实现" }),
      makeMember({ member_id: "c-copy", role: "文案撰写" }),
      makeMember({ member_id: "c-data", role: "埋点分析" }),
    ];
    // Actual handoff order: c-data -> c-fe (running), while c-ops & c-copy haven't run yet
    const tasks = [
      makeTask({
        id: "ct-1",
        agent_id: "c-data",
        created_at: "2026-12-15T00:01:00Z",
        started_at: "2026-12-15T00:01:00Z",
        completed_at: "2026-12-15T00:02:00Z",
      }),
      makeTask({
        id: "ct-2",
        agent_id: "c-fe",
        status: "running",
        created_at: "2026-12-15T00:03:00Z",
        started_at: "2026-12-15T00:03:00Z",
        completed_at: null,
      }),
    ];

    const relay = buildSquadRelayModel({
      squad: customSquad,
      members,
      tasks,
      agents,
      nowMs: Date.parse("2026-12-15T00:04:00Z"),
    });

    expect(relay.isCustomOrder).toBe(true);
    // Participating roles come first in actual handoff order; idle members preserve roster order without false "skipped"
    expect(relay.roles.map((r) => r.agentId)).toEqual([
      "c-data",
      "c-fe",
      "c-ops",
      "c-copy",
    ]);
    expect(relay.roles.map((r) => r.status)).toEqual([
      "done",
      "active",
      "upcoming",
      "upcoming",
    ]);
  });

  it("raises needsHumanAttention when rework returns reach 2", () => {
    const squad = makeSquad({
      id: "squad-fd",
      name: "特性交付小队",
      leader_id: "a-lead",
      template_key: "feature-delivery",
    });
    const agents = [
      makeAgent({ id: "a-lead", name: "队长", template_key: "feature-delivery-lead" }),
      makeAgent({ id: "a-dev", name: "实现", template_key: "implementer" }),
      makeAgent({ id: "a-rev", name: "审查", template_key: "code-reviewer" }),
    ];
    const members = [
      makeMember({ member_id: "a-lead", role: "队长" }),
      makeMember({ member_id: "a-dev", role: "实现" }),
      makeMember({ member_id: "a-rev", role: "审查" }),
    ];
    const tasks = [
      makeTask({ id: "t1", agent_id: "a-dev", created_at: "2026-12-15T00:01:00Z" }),
      makeTask({ id: "t2", agent_id: "a-rev", created_at: "2026-12-15T00:02:00Z" }),
      makeTask({ id: "t3", agent_id: "a-dev", created_at: "2026-12-15T00:03:00Z" }),
      makeTask({ id: "t4", agent_id: "a-rev", created_at: "2026-12-15T00:04:00Z" }),
      makeTask({
        id: "t5",
        agent_id: "a-dev",
        status: "running",
        created_at: "2026-12-15T00:05:00Z",
        completed_at: null,
      }),
    ];

    const relay = buildSquadRelayModel({ squad, members, tasks, agents });
    expect(relay.totalReturns).toBe(2);
    expect(relay.needsHumanAttention).toBe(true);
    expect(relay.attentionReason).toBe("rework_limit");
  });

  it("resolves squad directly by assignee or implicitly by overlapping task agents", () => {
    const squad = makeSquad({
      id: "sq-1",
      name: "Squad A",
      leader_id: "a-lead",
      agent_member_ids: ["a-lead", "a-1", "a-2"],
    });
    expect(
      resolveIssueSquad(
        { assignee_type: "squad", assignee_id: "sq-1" },
        [],
        [squad],
      )?.id,
    ).toBe("sq-1");

    expect(
      resolveIssueSquad(
        { assignee_type: "agent", assignee_id: "a-1" },
        [
          makeTask({ id: "t1", agent_id: "a-1" }),
          makeTask({ id: "t2", agent_id: "a-2" }),
        ],
        [squad],
      )?.id,
    ).toBe("sq-1");
  });

  it("extracts commit refs, must-fix items, and lead skip reasons from issue comments", () => {
    const squad = makeSquad({
      id: "squad-fd",
      name: "特性交付小队",
      leader_id: "a-lead",
      template_key: "feature-delivery",
    });
    const agents = [
      makeAgent({ id: "a-lead", name: "特性交付队长", template_key: "feature-delivery-lead" }),
      makeAgent({ id: "a-pm", name: "产品分析师", template_key: "product-analyst" }),
      makeAgent({ id: "a-arch", name: "架构师", template_key: "architect" }),
      makeAgent({ id: "a-dev", name: "实现工程师", template_key: "implementer" }),
      makeAgent({ id: "a-rev", name: "代码审查员", template_key: "code-reviewer" }),
    ];
    const members = [
      makeMember({ member_id: "a-lead", role: "队长" }),
      makeMember({ member_id: "a-pm", role: "澄清需求并给出验收标准" }),
      makeMember({ member_id: "a-arch", role: "架构设计" }),
      makeMember({ member_id: "a-dev", role: "在隔离分支上实现改动和测试" }),
      makeMember({ member_id: "a-rev", role: "代码审查：检查 diff 与风险" }),
    ];
    const tasks = [
      makeTask({ id: "t-pm", agent_id: "a-pm", created_at: "2026-12-15T00:01:00Z" }),
      makeTask({ id: "t-dev", agent_id: "a-dev", created_at: "2026-12-15T00:03:00Z" }),
      makeTask({ id: "t-rev", agent_id: "a-rev", created_at: "2026-12-15T00:05:00Z" }),
    ];
    const comments: TimelineEntry[] = [
      {
        type: "comment",
        id: "c-lead-skip",
        actor_type: "agent",
        actor_id: "a-lead",
        created_at: "2026-12-15T00:02:30Z",
        content: "沿用现有模式，跳过架构设计阶段，直接交由实现工程师开发。",
      },
      {
        type: "comment",
        id: "c-dev-1",
        actor_type: "agent",
        actor_id: "a-dev",
        source_task_id: "t-dev",
        created_at: "2026-12-15T00:04:30Z",
        content: "已完成开发并提交候选 #1 `a3f91c2`，自测通过。",
      },
      {
        type: "comment",
        id: "c-rev-1",
        actor_type: "agent",
        actor_id: "a-rev",
        source_task_id: "t-rev",
        created_at: "2026-12-15T00:06:30Z",
        content: [
          "审查候选 `a3f91c2` 发现以下问题：",
          "- 必改 #1：quota_lock.go 缺少降级保护",
          "- 必改 #2：handler.go 未透传 ErrQuotaBusy",
        ].join("\n"),
      },
    ];

    const relay = buildSquadRelayModel({ squad, members, tasks, agents, comments });
    expect(relay.skippedRoles).toEqual([
      {
        agentId: "a-arch",
        roleLabel: "架构设计",
        reason: "沿用现有模式，跳过架构设计阶段，直接交由实现工程师开发",
        commentId: "c-lead-skip",
      },
    ]);
    expect(relay.turns[1]?.handoff.commentId).toBe("c-dev-1");
    expect(relay.turns[1]?.handoff.commitRefs).toEqual(["a3f91c2"]);
    expect(relay.turns[2]?.handoff.commentId).toBe("c-rev-1");
    expect(relay.turns[2]?.handoff.mustFixItems).toEqual([
      "必改 #1：quota_lock.go 缺少降级保护",
      "必改 #2：handler.go 未透传 ErrQuotaBusy",
    ]);
  });
});

describe("detectExecutionStall & buildCorrectionMentionMarkdown", () => {
  it("flags silent running tasks past threshold while ignoring queued or active runs", () => {
    const runningTask = makeTask({
      id: "t-run",
      agent_id: "a-1",
      status: "running",
      started_at: "2026-12-15T00:00:00Z",
      completed_at: null,
    });
    const items: TimelineItem[] = [
      { seq: 9, type: "tool_use", tool: "Bash", created_at: "2026-12-15T00:01:00Z" },
    ];

    // 45s after last event -> not stalled
    expect(
      detectExecutionStall(runningTask, items, Date.parse("2026-12-15T00:01:45Z")),
    ).toBeNull();

    // 150s after last event -> stalled with lastSeq = 9 and exact lastActivityMs anchor
    expect(
      detectExecutionStall(runningTask, items, Date.parse("2026-12-15T00:03:30Z")),
    ).toEqual({
      isStalled: true,
      silentMs: 150_000,
      lastSeq: 9,
      lastActivityMs: Date.parse("2026-12-15T00:01:00Z"),
    });

    // Waiting on directory lock already explains itself -> never stalled
    const waitingTask = makeTask({
      id: "t-wait",
      agent_id: "a-1",
      status: "waiting_local_directory",
      started_at: "2026-12-15T00:00:00Z",
      completed_at: null,
    });
    expect(
      detectExecutionStall(waitingTask, items, Date.parse("2026-12-15T00:10:00Z")),
    ).toBeNull();
  });

  it("exposes live duration anchors on active squad relays and computes advancing totals", () => {
    const squad = makeSquad({
      id: "sq-live",
      name: "Live Squad",
      template_key: "feature_delivery",
      leader_id: "a-lead",
    });
    const members: SquadMember[] = [
      makeMember({ squad_id: "sq-live", member_id: "a-lead", role: "Lead" }),
      makeMember({ squad_id: "sq-live", member_id: "a-dev", role: "Implementer" }),
    ];
    const agents: Agent[] = [
      makeAgent({ id: "a-lead", name: "Lead" }),
      makeAgent({ id: "a-dev", name: "Dev", template_key: "implementer" }),
    ];
    const leadDone = makeTask({
      id: "t-lead",
      agent_id: "a-lead",
      status: "completed",
      started_at: "2026-12-15T00:00:00Z",
      completed_at: "2026-12-15T00:01:00Z",
    });
    const devRunning = makeTask({
      id: "t-dev",
      agent_id: "a-dev",
      status: "running",
      created_at: "2026-12-15T00:02:00Z",
      started_at: "2026-12-15T00:02:00Z",
      completed_at: null,
    });
    const snapshotNowMs = Date.parse("2026-12-15T00:04:00Z");

    const relay = buildSquadRelayModel({
      squad,
      members,
      tasks: [leadDone, devRunning],
      agents,
      nowMs: snapshotNowMs,
    });

    expect(relay.totalDurationMs).toBe(180_000);
    expect(relay.completedDurationMs).toBe(60_000);
    expect(relay.activeStartedAtMs).toEqual([Date.parse("2026-12-15T00:02:00Z")]);
    expect(relay.activeTurn?.startedAtMs).toBe(Date.parse("2026-12-15T00:02:00Z"));

    const devSlice = relay.roleTimeSlices.find((s) => s.id === "a-dev");
    expect(devSlice?.completedDurationMs).toBe(0);
    expect(devSlice?.activeStartedAtMs).toEqual([Date.parse("2026-12-15T00:02:00Z")]);

    // Exact match at snapshot time, and exact advancement 3 hours later.
    expect(
      computeLiveDurationMs(
        relay.completedDurationMs,
        relay.activeStartedAtMs,
        snapshotNowMs,
        relay.totalDurationMs,
      ),
    ).toBe(relay.totalDurationMs);

    const threeHoursLater = snapshotNowMs + 3 * 60 * 60 * 1000;
    const liveTotalMs = computeLiveDurationMs(
      relay.completedDurationMs,
      relay.activeStartedAtMs,
      threeHoursLater,
      relay.totalDurationMs,
    );
    expect(liveTotalMs).toBe(180_000 + 3 * 60 * 60 * 1000);
    expect(formatCompactDuration(liveTotalMs)).toBe("3h 03m");
  });

  it("escapes brackets when formatting canonical mention markdown", () => {
    expect(buildCorrectionMentionMarkdown("agent-9", "Lead [Core]")).toBe(
      "[@Lead \\[Core\\]](mention://agent/agent-9) ",
    );
  });
});
