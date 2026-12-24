import { describe, expect, it } from "vitest";
import type {
  Agent,
  AgentRuntime,
  AgentTask,
  IssueExecutionSummary,
  TaskCheckpoint,
} from "@multica/core/types";
import {
  buildExecutionTopology,
  buildForkLineageRows,
  buildRuntimeLanes,
  buildTopologyStagePills,
  computeHighlightedTopology,
  type TopologyIssueMeta,
} from "./build-execution-topology";

function makeTask(
  overrides: Partial<AgentTask> & { id: string; agent_id: string; runtime_id: string },
): AgentTask {
  return {
    issue_id: "issue-1",
    status: "running",
    priority: 0,
    dispatched_at: "2026-12-15T08:00:00Z",
    started_at: "2026-12-15T08:00:05Z",
    completed_at: null,
    result: null,
    error: null,
    created_at: "2026-12-15T08:00:00Z",
    ...overrides,
  };
}

function makeAgent(id: string, name: string, model = "gpt-6.2-sol"): Agent {
  return {
    id,
    workspace_id: "ws-1",
    runtime_id: "rt-1",
    name,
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
    model,
    owner_id: "u-1",
    skills: [],
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    archived_at: null,
    archived_by: null,
  };
}

function makeRuntime(
  id: string,
  name: string,
  customName: string | null,
  mode: "cloud" | "local",
): AgentRuntime {
  return {
    id,
    workspace_id: "ws-1",
    daemon_id: `d-${id}`,
    name,
    custom_name: customName,
    runtime_mode: mode,
    provider: "codex",
    launch_header: "",
    status: "online",
    device_info: mode,
    metadata: {},
    owner_id: "u-1",
    visibility: "public",
    last_seen_at: "2026-12-15T08:05:00Z",
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
  };
}

describe("buildExecutionTopology & computeHighlightedTopology", () => {
  it("groups parent + child tasks into 3 columns and uses custom runtime display names", () => {
    const nowMs = Date.parse("2026-12-15T08:06:00Z");
    const parent: TopologyIssueMeta = {
      id: "issue-parent",
      identifier: "MUL-428",
      title: "Backend Agent Quota & Workspace Contract",
    };
    const child: TopologyIssueMeta = {
      id: "issue-child",
      identifier: "MUL-429",
      title: "Frontend Quota Modal",
    };

    const tasks: AgentTask[] = [
      makeTask({
        id: "t-parent",
        issue_id: "issue-parent",
        agent_id: "a-codex",
        runtime_id: "rt-cloud",
        branch_name: "feat/quota",
        attribution: {
          source: "direct_human",
          precise: true,
          initiator: { id: "u-artisan", name: "Artisan" },
        },
      }),
      makeTask({
        id: "t-child",
        issue_id: "issue-child",
        agent_id: "a-claude",
        runtime_id: "rt-local",
        status: "waiting_local_directory",
        branch_name: "feat/quota-ui",
      }),
    ];

    const summaries: IssueExecutionSummary[] = [
      {
        issue_id: "issue-parent",
        mode: "single",
        status: "running",
        attention: "none",
        last_activity_at: "2026-12-15T08:02:00Z", // 4 min silent -> stalled
        total_duration_ms: 360_000,
        stage_index: 2,
        stage_total: 4,
        stage_kind: "verify",
        current_action: "pnpm test",
      },
    ];

    const graph = buildExecutionTopology({
      scope: "issue",
      tasks,
      summaries,
      agents: [
        makeAgent("a-codex", "Codex", "gpt-6.2-sol"),
        makeAgent("a-claude", "Claude", "claude-opus"),
      ],
      runtimes: [
        makeRuntime("rt-cloud", "Codex (raw-cloud)", "Cloud Box 1", "cloud"),
        makeRuntime("rt-local", "Claude (raw-mac)", "Artisan-MacBook-Pro", "local"),
      ],
      issuesById: new Map([
        [parent.id, parent],
        [child.id, child],
      ]),
      currentIssueId: "issue-parent",
      parentIssue: parent,
      nowMs,
    });

    expect(graph.origins).toHaveLength(2);
    expect(graph.tasks).toHaveLength(2);
    expect(graph.runtimes).toHaveLength(2);
    expect(graph.activeTaskCount).toBe(2);

    // Custom runtime display name is respected (never raw daemon name)
    expect(graph.runtimes.map((r) => r.label)).toEqual([
      "Cloud Box 1",
      "Artisan-MacBook-Pro",
    ]);
    expect(graph.tasks[0]?.isCurrent).toBe(true);
    expect(graph.tasks[0]?.isStalled).toBe(true);
    expect(graph.tasks[0]?.lastActivityMs).toBe(Date.parse("2026-12-15T08:02:00Z"));
    expect(graph.tasks[0]?.runNumber).toBeNull();
    expect(graph.showCurrentIssueBadge).toBe(true);

    // Selecting the local runtime highlights only the task contending on that machine
    const rtHighlight = computeHighlightedTopology(graph, {
      kind: "runtime",
      id: "rt-local",
    });
    expect([...rtHighlight.taskIds]).toEqual(["t-child"]);
    expect([...rtHighlight.runtimeIds]).toEqual(["rt-local"]);
    expect([...rtHighlight.originIds]).toEqual(["origin:parent:issue-parent"]);
    expect(rtHighlight.edgeIds.size).toBe(2);
  });

  it("highlights all tasks spawned from the same origin when selecting an origin node", () => {
    const tasks: AgentTask[] = [
      makeTask({
        id: "t1",
        issue_id: "i1",
        agent_id: "a1",
        runtime_id: "rt1",
        autopilot_run_id: "ap-1",
      }),
      makeTask({
        id: "t2",
        issue_id: "i2",
        agent_id: "a2",
        runtime_id: "rt2",
        autopilot_run_id: "ap-2",
      }),
    ];

    const graph = buildExecutionTopology({
      scope: "workspace",
      tasks,
      summaries: [],
      agents: [makeAgent("a1", "Codex"), makeAgent("a2", "Claude")],
      runtimes: [
        makeRuntime("rt1", "Raw 1", "Cloud 1", "cloud"),
        makeRuntime("rt2", "Raw 2", "Cloud 2", "cloud"),
      ],
      issuesById: new Map(),
    });

    expect(graph.origins).toHaveLength(1);
    expect(graph.origins[0]?.routeCount).toBe(2);
    const hl = computeHighlightedTopology(graph, {
      kind: "origin",
      id: graph.origins[0]!.id,
    });
    expect(hl.taskIds.size).toBe(2);
    expect(hl.runtimeIds.size).toBe(2);
    expect(hl.edgeIds.size).toBe(4);
    expect(graph.showCurrentIssueBadge).toBe(false);
  });

  it("hides the current-issue badge and assigns chronological run numbers when all runs belong to the same issue", () => {
    const issue: TopologyIssueMeta = {
      id: "issue-solo",
      identifier: "POLA-37",
      title: "Disable access code prompt on login",
    };

    const tasks: AgentTask[] = [
      makeTask({
        id: "t-old",
        issue_id: issue.id,
        agent_id: "a1",
        runtime_id: "rt1",
        status: "completed",
        created_at: "2026-12-15T08:00:00Z",
        started_at: "2026-12-15T08:00:02Z",
        completed_at: "2026-12-15T08:01:04Z",
      }),
      makeTask({
        id: "t-new",
        issue_id: issue.id,
        agent_id: "a1",
        runtime_id: "rt1",
        status: "running",
        created_at: "2026-12-15T08:05:00Z",
        started_at: "2026-12-15T08:05:02Z",
      }),
    ];

    const graph = buildExecutionTopology({
      scope: "issue",
      tasks,
      summaries: [],
      agents: [makeAgent("a1", "Claude")],
      runtimes: [makeRuntime("rt1", "Raw 1", "MacBook", "local")],
      issuesById: new Map([[issue.id, issue]]),
      currentIssueId: issue.id,
      parentIssue: issue,
    });

    // Running task sorts first (#2), older completed task sorts second (#1)
    expect(
      graph.tasks.map((t) => ({
        id: t.id,
        runNumber: t.runNumber,
        isLatestForIssue: t.isLatestForIssue,
      })),
    ).toEqual([
      { id: "t-new", runNumber: 2, isLatestForIssue: true },
      { id: "t-old", runNumber: 1, isLatestForIssue: false },
    ]);
    expect(graph.tasks.every((t) => t.isCurrent)).toBe(true);
    expect(graph.showCurrentIssueBadge).toBe(false);
  });

  it("marks only the chronologically latest run as isLatestForIssue when no run is active", () => {
    const issue: TopologyIssueMeta = {
      id: "issue-squad",
      identifier: "POLA-31",
      title: "Multi-turn squad delivery",
    };

    const tasks: AgentTask[] = [
      makeTask({
        id: "t-8",
        issue_id: issue.id,
        agent_id: "a1",
        runtime_id: "rt1",
        status: "failed",
        created_at: "2026-12-15T08:00:00Z",
      }),
      makeTask({
        id: "t-9",
        issue_id: issue.id,
        agent_id: "a1",
        runtime_id: "rt1",
        status: "completed",
        created_at: "2026-12-15T08:05:00Z",
      }),
      makeTask({
        id: "t-10",
        issue_id: issue.id,
        agent_id: "a1",
        runtime_id: "rt1",
        status: "cancelled",
        created_at: "2026-12-15T08:10:00Z",
      }),
    ];

    const graph = buildExecutionTopology({
      scope: "issue",
      tasks,
      summaries: [],
      agents: [makeAgent("a1", "Implementer")],
      runtimes: [makeRuntime("rt1", "Raw 1", "MacBook", "local")],
      issuesById: new Map([[issue.id, issue]]),
      currentIssueId: issue.id,
      parentIssue: issue,
    });

    // Sorted by status rank (failed -> cancelled -> completed), but only t-10 is the latest run
    expect(
      graph.tasks.map((t) => ({
        id: t.id,
        runNumber: t.runNumber,
        isLatestForIssue: t.isLatestForIssue,
      })),
    ).toEqual([
      { id: "t-8", runNumber: 1, isLatestForIssue: false },
      { id: "t-10", runNumber: 3, isLatestForIssue: true },
      { id: "t-9", runNumber: 2, isLatestForIssue: false },
    ]);
  });

  it("emits fork lineage edges, tracks archivedCount, and highlights fork chains", () => {
    const issue: TopologyIssueMeta = {
      id: "issue-fork",
      identifier: "MUL-412",
      title: "Idempotent payment callback",
    };

    const tasks: AgentTask[] = [
      makeTask({
        id: "t-root",
        issue_id: issue.id,
        agent_id: "a1",
        runtime_id: "rt1",
        status: "failed",
        fork_root_task_id: "t-root",
        branch_adoption_state: "archived",
        created_at: "2026-12-21T08:00:00Z",
      }),
      makeTask({
        id: "t-fork-1",
        issue_id: issue.id,
        agent_id: "a1",
        runtime_id: "rt1",
        status: "completed",
        forked_from_task_id: "t-root",
        fork_root_task_id: "t-root",
        fork_branch_label: "Fork #1",
        steering_prompt: "Use internal/redislock.AcquireWithTTL",
        branch_adoption_state: "adopted",
        created_at: "2026-12-21T08:05:00Z",
      }),
    ];

    const graph = buildExecutionTopology({
      scope: "issue",
      tasks,
      summaries: [],
      agents: [makeAgent("a1", "Backend Coder")],
      runtimes: [makeRuntime("rt1", "Local", "MacBook", "local")],
      issuesById: new Map([[issue.id, issue]]),
      currentIssueId: issue.id,
      parentIssue: issue,
    });

    expect(graph.hasForkBranches).toBe(true);
    expect(graph.archivedCount).toBe(1);
    const forkEdge = graph.edges.find((e) => e.kind === "fork");
    expect(forkEdge).toMatchObject({
      id: "fork:t-root->t-fork-1",
      fromKind: "task",
      fromId: "t-root",
      toKind: "task",
      toId: "t-fork-1",
    });

    const hl = computeHighlightedTopology(graph, { kind: "task", id: "t-fork-1" });
    expect(hl.taskIds.has("t-fork-1")).toBe(true);
    expect(hl.taskIds.has("t-root")).toBe(true);
    expect(hl.edgeIds.has("fork:t-root->t-fork-1")).toBe(true);
  });

  it("builds inherited pre-fork stage pills and clickable own stage pills for step-forked runs", () => {
    const parentCheckpoints: TaskCheckpoint[] = [
      {
        id: "cp-plan",
        workspace_id: "ws-1",
        task_id: "t-root",
        seq: 4,
        stage_kind: "plan",
        label: "Plan",
        git_snapshot_sha: "1111111111111111111111111111111111111111",
        changed_files_count: 0,
        status: "available",
        created_at: "2026-12-21T08:01:00Z",
      },
      {
        id: "cp-explore",
        workspace_id: "ws-1",
        task_id: "t-root",
        seq: 14,
        stage_kind: "explore",
        label: "Explore",
        git_snapshot_sha: "a8f3c12a8f3c12a8f3c12a8f3c12a8f3c12a8f3c",
        changed_files_count: 0,
        status: "available",
        created_at: "2026-12-21T08:02:00Z",
      },
      {
        id: "cp-impl-bad",
        workspace_id: "ws-1",
        task_id: "t-root",
        seq: 28,
        stage_kind: "implement",
        label: "Drifted implement",
        git_snapshot_sha: "2222222222222222222222222222222222222222",
        changed_files_count: 2,
        status: "available",
        created_at: "2026-12-21T08:03:00Z",
      },
    ];

    const childCheckpoints: TaskCheckpoint[] = [
      {
        id: "cp-fork-impl",
        workspace_id: "ws-1",
        task_id: "t-fork-1",
        seq: 9,
        stage_kind: "implement",
        label: "Fixed implement",
        git_snapshot_sha: "e51b77de51b77de51b77de51b77de51b77de51b7",
        changed_files_count: 2,
        status: "available",
        created_at: "2026-12-21T08:06:00Z",
      },
      {
        id: "cp-fork-verify",
        workspace_id: "ws-1",
        task_id: "t-fork-1",
        seq: 18,
        stage_kind: "verify",
        label: "Verify passed",
        git_snapshot_sha: "c92a01ec92a01ec92a01ec92a01ec92a01ec92a0",
        changed_files_count: 2,
        status: "available",
        created_at: "2026-12-21T08:07:00Z",
      },
    ];

    const originIds = new Set(["cp-explore"]);
    const rootNode = {
      id: "t-root",
      task: makeTask({ id: "t-root", agent_id: "a1", runtime_id: "rt1" }),
      forkedFromTaskId: undefined,
    };
    const rootPills = buildTopologyStagePills(
      rootNode,
      parentCheckpoints,
      [],
      originIds,
    );
    expect(
      rootPills.map((p) => ({
        stageKind: p.stageKind,
        inherited: p.inherited,
        isForkOrigin: p.isForkOrigin,
      })),
    ).toEqual([
      { stageKind: "plan", inherited: false, isForkOrigin: false },
      { stageKind: "explore", inherited: false, isForkOrigin: true },
      { stageKind: "implement", inherited: false, isForkOrigin: false },
    ]);

    const forkNode = {
      id: "t-fork-1",
      task: makeTask({
        id: "t-fork-1",
        agent_id: "a1",
        runtime_id: "rt1",
        forked_from_task_id: "t-root",
        forked_from_checkpoint_id: "cp-explore",
      }),
      forkedFromTaskId: "t-root",
    };
    const forkPills = buildTopologyStagePills(
      forkNode,
      childCheckpoints,
      parentCheckpoints,
      originIds,
    );
    expect(
      forkPills.map((p) => ({
        stageKind: p.stageKind,
        inherited: p.inherited,
        seq: p.checkpoint.seq,
      })),
    ).toEqual([
      { stageKind: "plan", inherited: true, seq: 4 },
      { stageKind: "explore", inherited: true, seq: 14 },
      { stageKind: "implement", inherited: false, seq: 9 },
      { stageKind: "verify", inherited: false, seq: 18 },
    ]);
  });

  it("builds depth-first fork lineage rows and groups workspace tasks into per-runtime swimlanes", () => {
    const root = makeTask({
      id: "t-root",
      issue_id: "i-1",
      agent_id: "a1",
      runtime_id: "rt1",
      status: "failed",
      created_at: "2026-12-21T08:00:00Z",
    });
    const child = makeTask({
      id: "t-child",
      issue_id: "i-1",
      agent_id: "a1",
      runtime_id: "rt2",
      status: "running",
      forked_from_task_id: "t-root",
      created_at: "2026-12-21T08:05:00Z",
    });
    const grandchild = makeTask({
      id: "t-grandchild",
      issue_id: "i-1",
      agent_id: "a1",
      runtime_id: "rt2",
      status: "completed",
      forked_from_task_id: "t-child",
      created_at: "2026-12-21T08:10:00Z",
    });

    const graph = buildExecutionTopology({
      scope: "workspace",
      tasks: [root, child, grandchild],
      summaries: [],
      agents: [makeAgent("a1", "Coder")],
      runtimes: [
        makeRuntime("rt1", "raw-1", "Cloud Box", "cloud"),
        makeRuntime("rt2", "raw-2", "Local Mini", "local"),
      ],
      issuesById: new Map([["i-1", { id: "i-1", identifier: "MUL-1", title: "Lock" }]]),
    });

    const rows = buildForkLineageRows(graph.tasks);
    expect(rows.map((r) => [r.node.id, r.depth])).toEqual([
      ["t-root", 0],
      ["t-child", 1],
      ["t-grandchild", 2],
    ]);

    const lanes = buildRuntimeLanes(graph, graph.tasks);
    expect(lanes.map((l) => [l.runtime.label, l.tasks.length])).toEqual([
      ["Local Mini", 2],
      ["Cloud Box", 1],
    ]);
  });

  it("attaches issue-level execution summary only to the focal/latest run, not historical completed or failed runs", () => {
    const issue: TopologyIssueMeta = {
      id: "issue-relay",
      identifier: "TRC-2",
      title: "Multi-turn squad delivery",
    };

    const tasks: AgentTask[] = [
      makeTask({
        id: "t-1",
        issue_id: issue.id,
        agent_id: "a-arch",
        runtime_id: "rt-1",
        status: "completed",
        created_at: "2026-12-15T08:00:00Z",
        started_at: "2026-12-15T08:00:02Z",
        completed_at: "2026-12-15T08:04:02Z",
      }),
      makeTask({
        id: "t-2",
        issue_id: issue.id,
        agent_id: "a-dev",
        runtime_id: "rt-1",
        status: "failed",
        error: "race condition detected on quota mutex",
        created_at: "2026-12-15T08:05:00Z",
        started_at: "2026-12-15T08:05:02Z",
        completed_at: "2026-12-15T08:09:02Z",
      }),
      makeTask({
        id: "t-3",
        issue_id: issue.id,
        agent_id: "a-dev",
        runtime_id: "rt-2",
        status: "completed",
        created_at: "2026-12-15T08:10:00Z",
        started_at: "2026-12-15T08:10:02Z",
        completed_at: "2026-12-15T08:17:02Z",
      }),
      makeTask({
        id: "t-4",
        issue_id: issue.id,
        agent_id: "a-review",
        runtime_id: "rt-2",
        status: "running",
        created_at: "2026-12-15T08:18:00Z",
        started_at: "2026-12-15T08:18:02Z",
      }),
    ];

    const summaries: IssueExecutionSummary[] = [
      {
        issue_id: issue.id,
        mode: "single",
        status: "running",
        attention: "none",
        last_activity_at: "2026-12-15T08:20:00Z",
        total_duration_ms: 330_000,
        stage_index: 2,
        stage_total: 4,
        stage_kind: "verify",
        current_action: "Running stress concurrency regression check on Linux Runner",
      },
    ];

    const graph = buildExecutionTopology({
      scope: "issue",
      tasks,
      summaries,
      agents: [
        makeAgent("a-arch", "Architect"),
        makeAgent("a-dev", "Fullstack"),
        makeAgent("a-review", "Reviewer"),
      ],
      runtimes: [
        makeRuntime("rt-1", "raw-1", "MacBook Pro", "local"),
        makeRuntime("rt-2", "raw-2", "Linux Runner", "cloud"),
      ],
      issuesById: new Map([[issue.id, issue]]),
      currentIssueId: issue.id,
      parentIssue: issue,
      nowMs: Date.parse("2026-12-15T08:23:32Z"),
    });

    const byId = new Map(graph.tasks.map((node) => [node.id, node]));
    expect(byId.get("t-4")?.isLatestForIssue).toBe(true);
    expect(byId.get("t-4")?.summary?.current_action).toBe(
      "Running stress concurrency regression check on Linux Runner",
    );
    expect(byId.get("t-1")?.isLatestForIssue).toBe(false);
    expect(byId.get("t-1")?.summary).toBeNull();
    expect(byId.get("t-2")?.isLatestForIssue).toBe(false);
    expect(byId.get("t-2")?.summary).toBeNull();
    expect(byId.get("t-3")?.isLatestForIssue).toBe(false);
    expect(byId.get("t-3")?.summary).toBeNull();
  });
});
