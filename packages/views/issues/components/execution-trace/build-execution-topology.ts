import { runtimeDisplayName } from "@multica/core/runtimes";
import type {
  Agent,
  AgentRuntime,
  AgentTask,
  IssueExecutionSummary,
  TaskCheckpoint,
} from "@multica/core/types";
import {
  DEFAULT_STALL_THRESHOLD_MS,
  isActiveTaskStatus,
  taskDurationMs,
} from "./build-execution-trace";

export type TopologyScope = "issue" | "workspace";

export type TopologyNodeSelection =
  | { kind: "origin"; id: string }
  | { kind: "task"; id: string }
  | { kind: "runtime"; id: string };

export interface TopologyOriginNode {
  id: string;
  kind: "parent_issue" | "member" | "autopilot" | "chat" | "comment" | "workspace";
  label: string;
  subtitle: string;
  routeCount: number;
  activeCount: number;
}

export interface TopologyTaskNode {
  id: string;
  task: AgentTask;
  originId: string;
  runtimeId: string;
  issueId: string;
  issueIdentifier: string;
  issueTitle: string;
  agentId: string;
  agentName: string;
  model: string;
  status: AgentTask["status"];
  isActive: boolean;
  isCurrent: boolean;
  /** True when this task represents the issue's active or chronologically latest run. */
  isLatestForIssue: boolean;
  /** 1-based chronological run index within the same issue when 2+ runs exist, otherwise null. */
  runNumber: number | null;
  durationMs: number;
  summary: IssueExecutionSummary | null;
  silentMs: number;
  /** Epoch ms of the last observed activity for running tasks, used by live leaf timers. */
  lastActivityMs?: number;
  isStalled: boolean;
  branchName?: string;
  relativeWorkDir?: string;
  forkedFromTaskId?: string;
  forkRootTaskId?: string;
  forkBranchLabel?: string;
  steeringPrompt?: string;
  branchAdoptionState?: string;
}

export interface TopologyRuntimeNode {
  id: string;
  label: string;
  mode: "cloud" | "local" | "unknown";
  onlineStatus: "online" | "offline" | "unknown";
  runningCount: number;
  queuedCount: number;
  totalTaskCount: number;
  branches: string[];
}

export interface TopologyEdge {
  id: string;
  fromKind: "origin" | "task";
  fromId: string;
  toKind: "task" | "runtime";
  toId: string;
  active: boolean;
  /** Distinguishes standard origin/runtime flow edges from task->task fork lineage edges. */
  kind?: "flow" | "fork";
}

export interface ExecutionTopologyGraph {
  origins: TopologyOriginNode[];
  tasks: TopologyTaskNode[];
  runtimes: TopologyRuntimeNode[];
  edges: TopologyEdge[];
  activeTaskCount: number;
  totalDurationMs: number;
  /** True only when the graph mixes current-issue runs with other issues/runs. */
  showCurrentIssueBadge: boolean;
  /** True when at least one visible task participates in a fork lineage or adoption state. */
  hasForkBranches: boolean;
  /** Number of visible tasks currently archived after another branch was adopted. */
  archivedCount: number;
}

export interface TopologyIssueMeta {
  id: string;
  identifier: string;
  title: string;
}

export interface BuildExecutionTopologyInput {
  scope: TopologyScope;
  tasks: readonly AgentTask[];
  summaries: readonly IssueExecutionSummary[];
  agents: readonly Agent[];
  runtimes: readonly AgentRuntime[];
  issuesById: ReadonlyMap<string, TopologyIssueMeta>;
  /** Current issue when opened from an issue detail page (highlighted as "current"). */
  currentIssueId?: string;
  /** Parent issue metadata when rendering an issue + its sub-issues. */
  parentIssue?: TopologyIssueMeta | null;
  /** Resolves human member display name for attribution origins. */
  resolveMemberName?: (memberId: string) => string;
  nowMs?: number;
}

function statusSortRank(status: AgentTask["status"]): number {
  switch (status) {
    case "running":
      return 0;
    case "waiting_local_directory":
      return 1;
    case "dispatched":
      return 2;
    case "queued":
      return 3;
    case "failed":
      return 4;
    case "cancelled":
      return 5;
    default:
      return 6;
  }
}

function resolveTaskOrigin(
  task: AgentTask,
  scope: TopologyScope,
  parentIssue: TopologyIssueMeta | null | undefined,
  resolveMemberName: ((memberId: string) => string) | undefined,
): { id: string; kind: TopologyOriginNode["kind"]; label: string; subtitle: string } {
  // In issue scope, tasks belonging to child issues originate from the parent issue.
  if (
    scope === "issue" &&
    parentIssue &&
    task.issue_id &&
    task.issue_id !== parentIssue.id
  ) {
    return {
      id: `origin:parent:${parentIssue.id}`,
      kind: "parent_issue",
      label: parentIssue.identifier,
      subtitle: parentIssue.title,
    };
  }

  if (task.autopilot_run_id || task.kind === "autopilot") {
    return {
      id: "origin:autopilot",
      kind: "autopilot",
      label: "Autopilot",
      subtitle: task.trigger_summary?.trim() || "Scheduled automation",
    };
  }

  if (task.chat_session_id || task.kind === "chat") {
    return {
      id: `origin:chat:${task.chat_session_id ?? "direct"}`,
      kind: "chat",
      label: "Chat",
      subtitle: task.trigger_summary?.trim() || "Direct conversation",
    };
  }

  const attr = task.attribution;
  const actor = attr?.initiator ?? attr?.originator;
  if (actor?.id) {
    const memberName =
      actor.name?.trim() ||
      resolveMemberName?.(actor.id) ||
      "Member";
    return {
      id: `origin:member:${actor.id}`,
      kind: "member",
      label: memberName,
      subtitle:
        task.handoff_note?.trim() ||
        task.trigger_summary?.trim() ||
        (task.trigger_comment_id ? "Comment trigger" : "Assigned workflow"),
    };
  }

  if (task.trigger_comment_id || task.kind === "comment") {
    return {
      id: "origin:comment",
      kind: "comment",
      label: "Comment",
      subtitle: task.trigger_summary?.trim() || "Issue discussion",
    };
  }

  return {
    id: "origin:workspace",
    kind: "workspace",
    label: "Workspace",
    subtitle: task.trigger_summary?.trim() || "Issue execution",
  };
}

/**
 * Builds the 3-column execution topology graph (Origins -> Execution Tasks -> Runtimes)
 * shared by both issue-scoped (parent + sub-issues) and workspace-wide views.
 */
export function buildExecutionTopology({
  scope,
  tasks,
  summaries,
  agents,
  runtimes,
  issuesById,
  currentIssueId,
  parentIssue = null,
  resolveMemberName,
  nowMs = Date.now(),
}: BuildExecutionTopologyInput): ExecutionTopologyGraph {
  const agentMap = new Map(agents.map((a) => [a.id, a]));
  const runtimeMap = new Map(runtimes.map((r) => [r.id, r]));
  const summaryByIssue = new Map(summaries.map((s) => [s.issue_id, s]));

  // Deduplicate by task id while keeping active tasks prioritized.
  const uniqueTasks = new Map<string, AgentTask>();
  for (const task of tasks) {
    if (!uniqueTasks.has(task.id)) {
      uniqueTasks.set(task.id, task);
    }
  }

  // Assign 1-based chronological run numbers when an issue has multiple runs.
  const tasksByIssue = new Map<string, AgentTask[]>();
  for (const task of uniqueTasks.values()) {
    if (!task.issue_id) continue;
    const list = tasksByIssue.get(task.issue_id);
    if (list) list.push(task);
    else tasksByIssue.set(task.issue_id, [task]);
  }
  const runNumberByTaskId = new Map<string, number>();
  const latestTaskIdByIssue = new Map<string, string>();
  for (const [issueId, group] of tasksByIssue.entries()) {
    group.sort((a, b) => {
      const timeDiff = Date.parse(a.created_at) - Date.parse(b.created_at);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });
    if (group.length >= 2) {
      group.forEach((task, index) => {
        runNumberByTaskId.set(task.id, index + 1);
      });
    }
    // Issue-level execution summaries represent the active run if any, otherwise the latest run.
    let focalTask = group[group.length - 1]!;
    for (let i = group.length - 1; i >= 0; i -= 1) {
      if (isActiveTaskStatus(group[i]!.status)) {
        focalTask = group[i]!;
        break;
      }
    }
    latestTaskIdByIssue.set(issueId, focalTask.id);
  }

  const sortedTasks = [...uniqueTasks.values()].sort((a, b) => {
    const aCurrent = currentIssueId && a.issue_id === currentIssueId && isActiveTaskStatus(a.status) ? 0 : 1;
    const bCurrent = currentIssueId && b.issue_id === currentIssueId && isActiveTaskStatus(b.status) ? 0 : 1;
    if (aCurrent !== bCurrent) return aCurrent - bCurrent;
    const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  // Keep enough recent tasks visible without truncating active workspace runs.
  const maxNodes = scope === "workspace" ? 60 : 30;
  const visibleTasks = sortedTasks.slice(0, maxNodes);

  const originMap = new Map<string, TopologyOriginNode>();
  const runtimeNodesMap = new Map<string, TopologyRuntimeNode>();
  const runtimeBranchesMap = new Map<string, Set<string>>();
  const taskNodes: TopologyTaskNode[] = [];
  const edges: TopologyEdge[] = [];

  let activeTaskCount = 0;
  let totalDurationMs = 0;

  for (const task of visibleTasks) {
    const active = isActiveTaskStatus(task.status);
    if (active) activeTaskCount += 1;
    const durMs = taskDurationMs(task, nowMs);
    totalDurationMs += durMs;

    const originInfo = resolveTaskOrigin(task, scope, parentIssue, resolveMemberName);
    const existingOrigin = originMap.get(originInfo.id);
    if (existingOrigin) {
      existingOrigin.routeCount += 1;
      if (active) existingOrigin.activeCount += 1;
    } else {
      originMap.set(originInfo.id, {
        id: originInfo.id,
        kind: originInfo.kind,
        label: originInfo.label,
        subtitle: originInfo.subtitle,
        routeCount: 1,
        activeCount: active ? 1 : 0,
      });
    }

    const runtimeId = task.runtime_id || "runtime:unbound";
    const runtime = task.runtime_id ? runtimeMap.get(task.runtime_id) : undefined;
    let runtimeNode = runtimeNodesMap.get(runtimeId);
    if (!runtimeNode) {
      runtimeNode = {
        id: runtimeId,
        label: runtime ? runtimeDisplayName(runtime) : "Runtime",
        mode: runtime ? runtime.runtime_mode : "unknown",
        onlineStatus: runtime ? runtime.status : "unknown",
        runningCount: 0,
        queuedCount: 0,
        totalTaskCount: 0,
        branches: [],
      };
      runtimeNodesMap.set(runtimeId, runtimeNode);
      runtimeBranchesMap.set(runtimeId, new Set<string>());
    }
    runtimeNode.totalTaskCount += 1;
    if (task.status === "running") runtimeNode.runningCount += 1;
    else if (active) runtimeNode.queuedCount += 1;
    if (task.branch_name) {
      runtimeBranchesMap.get(runtimeId)?.add(task.branch_name);
    }

    const agent = agentMap.get(task.agent_id);
    const issueMeta = task.issue_id ? issuesById.get(task.issue_id) : undefined;
    const isLatestForIssue =
      !task.issue_id || latestTaskIdByIssue.get(task.issue_id) === task.id;
    // Issue-level execution summary only reflects the focal/latest run; avoid
    // projecting its live current_action onto historical completed/failed runs.
    const summary =
      task.issue_id && isLatestForIssue
        ? (summaryByIssue.get(task.issue_id) ?? null)
        : null;

    // Stall check derived from backend summary's last_activity_at when running.
    let silentMs = 0;
    let lastActivityMs: number | undefined;
    if (task.status === "running") {
      const refIso =
        summary?.last_activity_at ??
        task.started_at ??
        task.dispatched_at ??
        task.created_at;
      const refMs = Date.parse(refIso);
      if (Number.isFinite(refMs)) {
        lastActivityMs = refMs;
        silentMs = Math.max(0, nowMs - refMs);
      }
    }

    taskNodes.push({
      id: task.id,
      task,
      originId: originInfo.id,
      runtimeId,
      issueId: task.issue_id,
      issueIdentifier: issueMeta?.identifier ?? "",
      issueTitle:
        issueMeta?.title ??
        task.trigger_summary?.trim() ??
        task.handoff_note?.trim() ??
        agent?.name ??
        "Task",
      agentId: task.agent_id,
      agentName: agent?.name ?? "Agent",
      model: agent?.model ?? "",
      status: task.status,
      isActive: active,
      isCurrent: !!currentIssueId && task.issue_id === currentIssueId,
      isLatestForIssue,
      runNumber: runNumberByTaskId.get(task.id) ?? null,
      durationMs: durMs,
      summary,
      silentMs,
      lastActivityMs,
      isStalled: task.status === "running" && silentMs >= DEFAULT_STALL_THRESHOLD_MS,
      branchName: task.branch_name,
      relativeWorkDir: task.relative_work_dir,
      forkedFromTaskId: task.forked_from_task_id || undefined,
      forkRootTaskId: task.fork_root_task_id || undefined,
      forkBranchLabel: task.fork_branch_label || undefined,
      steeringPrompt: task.steering_prompt || undefined,
      branchAdoptionState: task.branch_adoption_state || undefined,
    });

    edges.push(
      {
        id: `e:${originInfo.id}->${task.id}`,
        fromKind: "origin",
        fromId: originInfo.id,
        toKind: "task",
        toId: task.id,
        active,
        kind: "flow",
      },
      {
        id: `e:${task.id}->${runtimeId}`,
        fromKind: "task",
        fromId: task.id,
        toKind: "runtime",
        toId: runtimeId,
        active,
        kind: "flow",
      },
    );
  }

  // Add task -> task fork provenance edges when both endpoints are visible.
  const visibleTaskIds = new Set(taskNodes.map((n) => n.id));
  for (const node of taskNodes) {
    if (node.forkedFromTaskId && visibleTaskIds.has(node.forkedFromTaskId)) {
      edges.push({
        id: `fork:${node.forkedFromTaskId}->${node.id}`,
        fromKind: "task",
        fromId: node.forkedFromTaskId,
        toKind: "task",
        toId: node.id,
        active: node.isActive,
        kind: "fork",
      });
    }
  }

  for (const [rtId, node] of runtimeNodesMap) {
    node.branches = [...(runtimeBranchesMap.get(rtId) ?? [])].slice(0, 3);
  }

  const runtimeNodes = [...runtimeNodesMap.values()].sort((a, b) => {
    if (b.runningCount !== a.runningCount) return b.runningCount - a.runningCount;
    return b.totalTaskCount - a.totalTaskCount;
  });

  const showCurrentIssueBadge =
    Boolean(currentIssueId) &&
    taskNodes.some((node) => node.isCurrent) &&
    taskNodes.some((node) => !node.isCurrent);

  const hasForkBranches = taskNodes.some(
    (node) =>
      Boolean(node.forkedFromTaskId) ||
      Boolean(node.forkRootTaskId) ||
      Boolean(node.branchAdoptionState),
  );
  const archivedCount = taskNodes.filter(
    (node) => node.branchAdoptionState === "archived",
  ).length;

  return {
    origins: [...originMap.values()],
    tasks: taskNodes,
    runtimes: runtimeNodes,
    edges,
    activeTaskCount,
    totalDurationMs,
    showCurrentIssueBadge,
    hasForkBranches,
    archivedCount,
  };
}

export interface TopologyHighlightSet {
  originIds: Set<string>;
  taskIds: Set<string>;
  runtimeIds: Set<string>;
  edgeIds: Set<string>;
}

/**
 * Computes the connected upstream/downstream node & edge sets highlighted when
 * the user selects any origin, execution task, or runtime node.
 */
export function computeHighlightedTopology(
  graph: ExecutionTopologyGraph,
  selection: TopologyNodeSelection | null,
): TopologyHighlightSet {
  const originIds = new Set<string>();
  const taskIds = new Set<string>();
  const runtimeIds = new Set<string>();
  const edgeIds = new Set<string>();

  if (!selection) {
    return { originIds, taskIds, runtimeIds, edgeIds };
  }

  let matchedTasks: TopologyTaskNode[] = [];
  if (selection.kind === "task") {
    matchedTasks = graph.tasks.filter((t) => t.id === selection.id);
  } else if (selection.kind === "origin") {
    originIds.add(selection.id);
    matchedTasks = graph.tasks.filter((t) => t.originId === selection.id);
  } else {
    runtimeIds.add(selection.id);
    matchedTasks = graph.tasks.filter((t) => t.runtimeId === selection.id);
  }

  for (const t of matchedTasks) {
    taskIds.add(t.id);
    originIds.add(t.originId);
    runtimeIds.add(t.runtimeId);
  }

  // Highlight direct fork parent / children when a task node is selected.
  if (selection.kind === "task") {
    for (const edge of graph.edges) {
      if (edge.kind !== "fork") continue;
      if (edge.fromId === selection.id) {
        taskIds.add(edge.toId);
      } else if (edge.toId === selection.id) {
        taskIds.add(edge.fromId);
      }
    }
  }

  for (const edge of graph.edges) {
    if (
      (edge.kind === "fork" &&
        taskIds.has(edge.fromId) &&
        taskIds.has(edge.toId)) ||
      (edge.fromKind === "origin" &&
        originIds.has(edge.fromId) &&
        taskIds.has(edge.toId)) ||
      (edge.fromKind === "task" &&
        edge.toKind === "runtime" &&
        taskIds.has(edge.fromId) &&
        runtimeIds.has(edge.toId))
    ) {
      edgeIds.add(edge.id);
    }
  }

  return { originIds, taskIds, runtimeIds, edgeIds };
}

export interface TopologyStagePill {
  id: string;
  stageKind: "plan" | "explore" | "implement" | "verify" | "deliver" | "step";
  checkpoint: TaskCheckpoint;
  /** True when inherited/reused from the parent task up to the fork checkpoint. */
  inherited: boolean;
  /** True when this pill marks the exact checkpoint from which a child branch forked. */
  isForkOrigin: boolean;
}

const STAGE_KIND_ORDER: Record<TopologyStagePill["stageKind"], number> = {
  plan: 0,
  explore: 1,
  implement: 2,
  verify: 3,
  deliver: 4,
  step: 5,
};

function normalizeStageKind(
  raw: string,
): TopologyStagePill["stageKind"] {
  switch (raw) {
    case "plan":
    case "explore":
    case "implement":
    case "verify":
    case "deliver":
      return raw;
    default:
      return "step";
  }
}

/**
 * Builds ordered per-stage checkpoint pills for a task node in ExecutionTopologyDialog.
 *
 * - Picks the latest checkpoint per semantic stage for `node` (falling back to
 *   `"step"` checkpoints when no stage-level checkpoints exist).
 * - For a forked task (`forked_from_checkpoint_id`), prepends dashed inherited
 *   pills for parent stages with `seq <= forkCheckpoint.seq` that have not been
 *   superseded by the forked run itself, visually distinguishing reused work
 *   from newly executed post-fork stages.
 * - Flags any pill whose checkpoint ID is referenced as a fork origin by a child
 *   branch in the topology.
 */
export function buildTopologyStagePills(
  node: Pick<TopologyTaskNode, "id" | "task" | "forkedFromTaskId">,
  ownCheckpoints: readonly TaskCheckpoint[],
  parentCheckpoints: readonly TaskCheckpoint[],
  forkOriginCheckpointIds: ReadonlySet<string>,
): TopologyStagePill[] {
  const byStageOwn = new Map<TopologyStagePill["stageKind"], TaskCheckpoint>();
  const stepCheckpoints: TaskCheckpoint[] = [];

  for (const cp of ownCheckpoints) {
    const kind = normalizeStageKind(cp.stage_kind);
    if (kind === "step") {
      stepCheckpoints.push(cp);
      continue;
    }
    const existing = byStageOwn.get(kind);
    if (!existing || cp.seq >= existing.seq) {
      byStageOwn.set(kind, cp);
    }
  }

  const pills: TopologyStagePill[] = [];

  // Prepend inherited pre-fork stage pills when this task forked from a checkpoint.
  const forkCpId = node.task.forked_from_checkpoint_id;
  if (node.forkedFromTaskId && forkCpId && parentCheckpoints.length > 0) {
    const forkOrigin = parentCheckpoints.find((cp) => cp.id === forkCpId);
    if (forkOrigin) {
      const byStageParent = new Map<
        TopologyStagePill["stageKind"],
        TaskCheckpoint
      >();
      for (const cp of parentCheckpoints) {
        if (cp.seq > forkOrigin.seq) continue;
        const kind = normalizeStageKind(cp.stage_kind);
        if (kind === "step") continue;
        const existing = byStageParent.get(kind);
        if (!existing || cp.seq >= existing.seq) {
          byStageParent.set(kind, cp);
        }
      }
      const inheritedEntries = [...byStageParent.entries()].sort(
        ([a], [b]) => STAGE_KIND_ORDER[a] - STAGE_KIND_ORDER[b],
      );
      for (const [kind, cp] of inheritedEntries) {
        if (byStageOwn.has(kind)) continue;
        pills.push({
          id: `inherited:${cp.id}`,
          stageKind: kind,
          checkpoint: cp,
          inherited: true,
          isForkOrigin: false,
        });
      }
    }
  }

  const ownEntries = [...byStageOwn.entries()].sort(
    ([a], [b]) => STAGE_KIND_ORDER[a] - STAGE_KIND_ORDER[b],
  );
  for (const [kind, cp] of ownEntries) {
    pills.push({
      id: cp.id,
      stageKind: kind,
      checkpoint: cp,
      inherited: false,
      isForkOrigin: forkOriginCheckpointIds.has(cp.id),
    });
  }

  // Only show generic "step" checkpoints when no semantic stages were recorded.
  if (ownEntries.length === 0 && stepCheckpoints.length > 0) {
    const recentSteps = stepCheckpoints.slice(-4);
    for (const cp of recentSteps) {
      pills.push({
        id: cp.id,
        stageKind: "step",
        checkpoint: cp,
        inherited: false,
        isForkOrigin: forkOriginCheckpointIds.has(cp.id),
      });
    }
  }

  return pills;
}

export interface RuntimeLaneGroup {
  runtime: TopologyRuntimeNode;
  tasks: TopologyTaskNode[];
}

/**
 * Groups visible task nodes into ordered per-runtime swimlanes for the
 * workspace control-room workbench.
 */
export function buildRuntimeLanes(
  graph: ExecutionTopologyGraph,
  visibleTasks: readonly TopologyTaskNode[],
): RuntimeLaneGroup[] {
  const byRuntime = new Map<string, TopologyTaskNode[]>();
  for (const task of visibleTasks) {
    const list = byRuntime.get(task.runtimeId);
    if (list) list.push(task);
    else byRuntime.set(task.runtimeId, [task]);
  }
  return graph.runtimes
    .map((runtime) => ({
      runtime,
      tasks: byRuntime.get(runtime.id) ?? [],
    }))
    .filter((lane) => lane.tasks.length > 0);
}

export interface ForkLineageRow {
  node: TopologyTaskNode;
  /** Tree indentation depth (0 for root tasks, 1+ for forked descendants). */
  depth: number;
}

/**
 * Orders task nodes into a depth-first fork tree so child branches render
 * cleanly beneath their parent without dynamic SVG bezier curves.
 */
export function buildForkLineageRows(
  tasks: readonly TopologyTaskNode[],
): ForkLineageRow[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const childrenByParent = new Map<string, TopologyTaskNode[]>();
  const roots: TopologyTaskNode[] = [];

  for (const task of tasks) {
    const parentId = task.forkedFromTaskId;
    if (parentId && parentId !== task.id && byId.has(parentId)) {
      const children = childrenByParent.get(parentId);
      if (children) children.push(task);
      else childrenByParent.set(parentId, [task]);
    } else {
      roots.push(task);
    }
  }

  const rows: ForkLineageRow[] = [];
  const visited = new Set<string>();
  const visit = (node: TopologyTaskNode, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    rows.push({ node, depth: Math.min(depth, 4) });
    const children = childrenByParent.get(node.id);
    if (!children) return;
    for (const child of children) {
      visit(child, depth + 1);
    }
  };

  for (const root of roots) {
    visit(root, 0);
  }
  // Safety net in case of cyclic metadata.
  for (const task of tasks) {
    if (!visited.has(task.id)) visit(task, 0);
  }
  return rows;
}
