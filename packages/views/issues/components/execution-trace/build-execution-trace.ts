import {
  classifyTool,
  shortenToolPath,
  type ToolCategory,
} from "@multica/core/agents/tool-classify";
import type {
  Agent,
  AgentTask,
  Issue,
  Squad,
  SquadMember,
  TimelineEntry,
} from "@multica/core/types";
import type { TimelineItem } from "../../../common/task-transcript/build-timeline";
import {
  buildLanes,
  buildSteps,
  type TraceCallStep,
  type TraceLanes,
  type TraceStep,
} from "../../../common/task-transcript/build-steps";

// ─── Status helpers ─────────────────────────────────────────────────────────

export function isActiveTaskStatus(status: AgentTask["status"]): boolean {
  return (
    status === "queued" ||
    status === "dispatched" ||
    status === "waiting_local_directory" ||
    status === "running"
  );
}

function toTimestampMs(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

export function taskStartTimestampMs(task: AgentTask): number | undefined {
  return (
    toTimestampMs(task.started_at) ??
    toTimestampMs(task.dispatched_at) ??
    toTimestampMs(task.created_at)
  );
}

export function taskDurationMs(task: AgentTask, nowMs: number): number {
  const start = taskStartTimestampMs(task);
  if (start === undefined) return 0;
  const end = isActiveTaskStatus(task.status)
    ? nowMs
    : (toTimestampMs(task.completed_at) ?? nowMs);
  return Math.max(0, end - start);
}

// ─── Execution stall detection ──────────────────────────────────────────────

/** Default silence window before surfacing a soft stall notice on a running task. */
export const DEFAULT_STALL_THRESHOLD_MS = 120_000;

export interface ExecutionStallState {
  isStalled: true;
  silentMs: number;
  lastSeq: number | null;
  /** Epoch ms of the last observed timeline event or task start, used by live leaf timers. */
  lastActivityMs?: number;
}

/**
 * Detects when an actively running task has emitted no new timeline events for
 * longer than `thresholdMs`. Queued and waiting_local_directory runs already
 * explain their wait state, so only `running` tasks can report a silent stall.
 */
export function detectExecutionStall(
  task: AgentTask | null,
  items: readonly TimelineItem[],
  nowMs: number,
  thresholdMs = DEFAULT_STALL_THRESHOLD_MS,
): ExecutionStallState | null {
  if (!task || task.status !== "running") return null;

  let lastActivityMs: number | undefined;
  let lastSeq: number | null = null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]!;
    if (lastSeq === null) lastSeq = item.seq;
    const ms = toTimestampMs(item.created_at);
    if (ms !== undefined) {
      lastActivityMs = ms;
      break;
    }
  }

  if (lastActivityMs === undefined) {
    lastActivityMs =
      toTimestampMs(task.started_at) ??
      toTimestampMs(task.dispatched_at) ??
      toTimestampMs(task.created_at);
  }
  if (lastActivityMs === undefined) return null;

  const silentMs = Math.max(0, nowMs - lastActivityMs);
  if (silentMs < thresholdMs) return null;
  return { isStalled: true, silentMs, lastSeq, lastActivityMs };
}

/**
 * Formats a canonical Multica agent mention link (`[@Name](mention://agent/id)`)
 * with optional leading context so clicking a quick-intervention button drops a
 * live triggerable mention straight into the comment composer.
 */
export function buildCorrectionMentionMarkdown(
  agentId: string,
  agentName: string,
  prefixText?: string,
): string {
  const safeName = agentName.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
  const mention = `[@${safeName}](mention://agent/${agentId})`;
  const note = prefixText?.trim();
  return note ? `${mention} ${note} ` : `${mention} `;
}

// ─── Single-run semantic stage aggregation ──────────────────────────────────

export type SemanticStageKind =
  | "plan"
  | "explore"
  | "implement"
  | "verify"
  | "deliver";

export type SemanticStageStatus = "done" | "active" | "failed" | "pending";

export interface SemanticStageItem {
  seq: number;
  label: string;
  detail?: string;
  status: "done" | "running" | "error";
  durationMs?: number;
}

export interface SemanticStage {
  id: string;
  kind: SemanticStageKind;
  /** Non-empty for agent-authored plan items; built-in stages resolve title via i18n by `kind`. */
  customTitle?: string;
  status: SemanticStageStatus;
  durationMs: number;
  eventCount: number;
  readCount: number;
  writeCount: number;
  commandCount: number;
  files: string[];
  keyItems: SemanticStageItem[];
}

export interface CurrentActionSummary {
  kind: "command" | "write" | "read" | "thinking" | "deliver" | "error" | "queued" | "waiting";
  label: string;
  seq?: number;
  startedAt?: string;
}

export interface SingleRunTraceModel {
  source: "plan" | "heuristic";
  stages: SemanticStage[];
  activeStageIndex: number;
  completedStageCount: number;
  totalStageCount: number;
  totalRawSteps: number;
  currentAction: CurrentActionSummary;
  lanes: TraceLanes | null;
}

type ToolBucket = ToolCategory;

function classifyToolCall(step: TraceCallStep): ToolBucket {
  return classifyTool(step.tool, step.call?.input);
}

function shortPath(raw: unknown): string | null {
  return shortenToolPath(raw);
}

function extractTouchedFiles(step: TraceCallStep): string[] {
  const input = step.call?.input;
  if (!input) return [];
  const candidates: string[] = [];
  for (const key of ["file_path", "path", "target_file", "filename"]) {
    const p = shortPath(input[key]);
    if (p) candidates.push(p);
  }
  if (Array.isArray(input.changes)) {
    for (const change of input.changes) {
      if (change && typeof change === "object" && "path" in change) {
        const p = shortPath((change as { path?: unknown }).path);
        if (p) candidates.push(p);
      }
    }
  }
  return candidates;
}

function truncateInline(value: string, maxLen: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function callStepLabel(step: TraceCallStep, bucket: ToolBucket): string {
  const input = step.call?.input;
  if (bucket === "command" && typeof input?.command === "string") {
    return truncateInline(input.command, 68);
  }
  const files = extractTouchedFiles(step);
  if (files.length > 0) {
    return `${step.tool || "file"} ${files[0]}`;
  }
  if (typeof input?.pattern === "string") {
    return `${step.tool || "search"} "${truncateInline(input.pattern, 44)}"`;
  }
  if (typeof input?.query === "string") {
    return `${step.tool || "search"} "${truncateInline(input.query, 44)}"`;
  }
  return step.tool || "tool";
}

function callHasError(step: TraceCallStep): boolean {
  const output = step.result?.output;
  if (!output) return false;
  return /^\s*(error:|exit status [1-9]|command failed|fatal:)/i.test(output);
}

interface ParsedPlanItem {
  label: string;
  status: SemanticStageStatus;
}

function extractLatestPlanItems(steps: TraceStep[]): ParsedPlanItem[] | null {
  let latest: ParsedPlanItem[] | null = null;
  for (const step of steps) {
    if (step.kind !== "call") continue;
    if (classifyToolCall(step) !== "plan") continue;
    const input = step.call?.input;
    const rawList =
      (Array.isArray(input?.todos) && input.todos) ||
      (Array.isArray(input?.plan) && input.plan) ||
      (Array.isArray(input?.steps) && input.steps) ||
      (Array.isArray(input?.items) && input.items) ||
      null;
    if (!rawList || rawList.length < 2) continue;

    const parsed: ParsedPlanItem[] = [];
    for (const entry of rawList) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const rawLabel =
        record.content ?? record.step ?? record.title ?? record.text ?? record.subject;
      if (typeof rawLabel !== "string" || !rawLabel.trim()) continue;
      const rawStatus = String(record.status ?? "pending").toLowerCase();
      const status: SemanticStageStatus =
        rawStatus === "completed" || rawStatus === "done"
          ? "done"
          : rawStatus === "in_progress" || rawStatus === "running" || rawStatus === "active"
            ? "active"
            : rawStatus === "failed" || rawStatus === "error"
              ? "failed"
              : "pending";
      parsed.push({ label: truncateInline(rawLabel, 64), status });
    }
    if (parsed.length >= 2) {
      latest = parsed;
    }
  }
  return latest;
}

function deriveCurrentAction(
  steps: TraceStep[],
  task: AgentTask,
): CurrentActionSummary {
  if (task.status === "queued" || task.status === "dispatched") {
    return { kind: "queued", label: "" };
  }
  if (task.status === "waiting_local_directory") {
    return { kind: "waiting", label: "" };
  }

  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]!;
    if (step.kind === "call") {
      const bucket = classifyToolCall(step);
      if (bucket === "plan") continue;
      const kind =
        bucket === "command"
          ? "command"
          : bucket === "write"
            ? "write"
            : "read";
      return {
        kind,
        label: callStepLabel(step, bucket),
        seq: step.seq,
        startedAt: step.startedAt,
      };
    }
    if (step.kind === "error") {
      return {
        kind: "error",
        label: truncateInline(step.item.content ?? "", 72),
        seq: step.seq,
        startedAt: step.startedAt,
      };
    }
    if (step.kind === "text" && step.item.content?.trim()) {
      return {
        kind: "deliver",
        label: truncateInline(step.item.content, 72),
        seq: step.seq,
        startedAt: step.startedAt,
      };
    }
    if (step.kind === "thinking") {
      return {
        kind: "thinking",
        label: truncateInline(step.item.content ?? "", 72),
        seq: step.seq,
        startedAt: step.startedAt,
      };
    }
  }

  return { kind: "thinking", label: "" };
}

function buildKeyItem(step: TraceCallStep, bucket: ToolBucket): SemanticStageItem {
  const isRunning = step.call !== undefined && step.result === undefined;
  const isError = !isRunning && callHasError(step);
  return {
    seq: step.seq,
    label: callStepLabel(step, bucket),
    status: isRunning ? "running" : isError ? "error" : "done",
    durationMs: step.durationMs,
  };
}

const MAX_STAGE_STEP_CACHE = 4096;
interface StepMetaCache {
  bucket: ToolBucket;
  files: string[];
  keyItem: SemanticStageItem;
}
const callStepMetaCache = new WeakMap<TraceCallStep, StepMetaCache>();

function getCallStepMeta(step: TraceCallStep): StepMetaCache {
  const cached = callStepMetaCache.get(step);
  if (cached) return cached;
  const bucket = classifyToolCall(step);
  const files = bucket === "plan" ? [] : extractTouchedFiles(step);
  const keyItem = bucket === "plan" ? { seq: step.seq, label: "", status: "done" as const } : buildKeyItem(step, bucket);
  const meta: StepMetaCache = { bucket, files, keyItem };
  callStepMetaCache.set(step, meta);
  return meta;
}

interface HeuristicAccumulator {
  stepsRef: TraceStep[];
  processedLen: number;
  hasPlan: boolean;
  hasOpenCall: boolean;
  exploreFiles: string[];
  exploreFileSet: Set<string>;
  writeFiles: string[];
  writeFileSet: Set<string>;
  exploreItems: SemanticStageItem[];
  writeItems: SemanticStageItem[];
  verifyItems: SemanticStageItem[];
  exploreMs: number;
  writeMs: number;
  verifyMs: number;
  exploreEvents: number;
  writeEvents: number;
  verifyEvents: number;
  deliverEvents: number;
  readCount: number;
  writeCount: number;
  commandCount: number;
  lastTouchedBucket: "explore" | "implement" | "verify" | "deliver";
}

const heuristicAccByTask = new Map<string, HeuristicAccumulator>();

function createEmptyAcc(steps: TraceStep[]): HeuristicAccumulator {
  return {
    stepsRef: steps,
    processedLen: 0,
    hasPlan: false,
    hasOpenCall: false,
    exploreFiles: [],
    exploreFileSet: new Set(),
    writeFiles: [],
    writeFileSet: new Set(),
    exploreItems: [],
    writeItems: [],
    verifyItems: [],
    exploreMs: 0,
    writeMs: 0,
    verifyMs: 0,
    exploreEvents: 0,
    writeEvents: 0,
    verifyEvents: 0,
    deliverEvents: 0,
    readCount: 0,
    writeCount: 0,
    commandCount: 0,
    lastTouchedBucket: "explore",
  };
}

function applyStepToAcc(acc: HeuristicAccumulator, step: TraceStep, isTerminalDone: boolean): void {
  if (step.kind === "call") {
    if (step.call !== undefined && step.result === undefined) {
      acc.hasOpenCall = true;
    }
    const { bucket, files, keyItem } = getCallStepMeta(step);
    if (bucket === "plan") {
      acc.hasPlan = true;
      return;
    }
    const dur = step.durationMs ?? 0;
    if (bucket === "write") {
      acc.writeCount += 1;
      acc.writeEvents += 1;
      acc.writeMs += dur;
      for (const file of files) {
        if (!acc.writeFileSet.has(file)) {
          acc.writeFileSet.add(file);
          acc.writeFiles.push(file);
        }
      }
      acc.writeItems.push(keyItem);
      acc.lastTouchedBucket = "implement";
    } else if (bucket === "command") {
      acc.commandCount += 1;
      acc.verifyEvents += 1;
      acc.verifyMs += dur;
      acc.verifyItems.push(keyItem);
      acc.lastTouchedBucket = "verify";
    } else {
      acc.readCount += 1;
      acc.exploreEvents += 1;
      acc.exploreMs += dur;
      for (const file of files) {
        if (!acc.exploreFileSet.has(file)) {
          acc.exploreFileSet.add(file);
          acc.exploreFiles.push(file);
        }
      }
      acc.exploreItems.push(keyItem);
      if (acc.writeCount === 0 && acc.commandCount === 0) {
        acc.lastTouchedBucket = "explore";
      }
    }
    return;
  }

  if (step.kind === "text") {
    acc.deliverEvents += 1;
    if (acc.writeCount > 0 || acc.commandCount > 0 || isTerminalDone) {
      acc.lastTouchedBucket = "deliver";
    }
  } else if (step.kind === "thinking") {
    acc.exploreEvents += 1;
  }
}

/**
 * Collapses a raw task timeline into high-signal semantic stages.
 * Prefers agent-authored plan/todo items when present, falling back to
 * deterministic 4-phase clustering (explore -> implement -> verify -> deliver).
 */
export function buildSemanticStages(
  items: TimelineItem[],
  task: AgentTask,
  nowMs = Date.now(),
): SingleRunTraceModel {
  const steps = buildSteps(items);
  const runEnd = isActiveTaskStatus(task.status)
    ? new Date(nowMs).toISOString()
    : (task.completed_at ?? undefined);
  const lanes = buildLanes(
    steps,
    task.started_at ?? task.dispatched_at ?? task.created_at,
    runEnd,
  );
  const currentAction = deriveCurrentAction(steps, task);
  const isTerminalDone = task.status === "completed";
  const isTerminalFailed = task.status === "failed";
  const isRunning = isActiveTaskStatus(task.status);

  // Fast-path incremental accumulator for heuristic 4-stage clustering (99% of runs).
  const prevAcc = task.id ? heuristicAccByTask.get(task.id) : undefined;
  const canResumeAcc =
    prevAcc !== undefined &&
    !prevAcc.hasPlan &&
    !prevAcc.hasOpenCall &&
    prevAcc.processedLen > 0 &&
    prevAcc.processedLen <= steps.length &&
    steps[0] === prevAcc.stepsRef[0] &&
    steps[prevAcc.processedLen - 1] === prevAcc.stepsRef[prevAcc.processedLen - 1];

  let acc: HeuristicAccumulator;
  if (canResumeAcc) {
    acc = prevAcc;
    for (let i = acc.processedLen; i < steps.length; i += 1) {
      applyStepToAcc(acc, steps[i]!, isTerminalDone);
      if (acc.hasPlan) break;
    }
    acc.stepsRef = steps;
    acc.processedLen = steps.length;
  } else {
    acc = createEmptyAcc(steps);
    for (const step of steps) {
      applyStepToAcc(acc, step, isTerminalDone);
      if (acc.hasPlan) break;
    }
    acc.processedLen = steps.length;
    if (task.id) {
      if (heuristicAccByTask.size >= 16 && !heuristicAccByTask.has(task.id)) {
        const oldest = heuristicAccByTask.keys().next().value;
        if (oldest !== undefined) heuristicAccByTask.delete(oldest);
      }
      heuristicAccByTask.set(task.id, acc);
    }
  }

  // Only scan for explicit agent plan items when a plan tool was actually seen.
  const planItems = acc.hasPlan ? extractLatestPlanItems(steps) : null;
  if (planItems) {
    const recentCallItems: SemanticStageItem[] = [];
    for (const step of steps) {
      if (step.kind !== "call") continue;
      const meta = getCallStepMeta(step);
      if (meta.bucket === "plan") continue;
      recentCallItems.push(meta.keyItem);
    }

    let activeIdx = planItems.findIndex((p) => p.status === "active");
    if (activeIdx === -1 && isRunning) {
      activeIdx = planItems.findIndex((p) => p.status === "pending");
    }
    const stages: SemanticStage[] = planItems.map((item, idx) => {
      let status = item.status;
      if (isTerminalDone) {
        status = "done";
      } else if (isTerminalFailed && idx === activeIdx) {
        status = "failed";
      } else if (isRunning && activeIdx === idx && status === "pending") {
        status = "active";
      }
      return {
        id: `plan-${idx}`,
        kind: "plan",
        customTitle: item.label,
        status,
        durationMs: 0,
        eventCount: idx === activeIdx ? recentCallItems.length : 0,
        readCount: 0,
        writeCount: 0,
        commandCount: 0,
        files: [],
        keyItems: idx === activeIdx ? recentCallItems.slice(-4) : [],
      };
    });

    const completedStageCount = stages.filter((s) => s.status === "done").length;
    return {
      source: "plan",
      stages,
      activeStageIndex: activeIdx >= 0 ? activeIdx : Math.max(0, stages.length - 1),
      completedStageCount,
      totalStageCount: stages.length,
      totalRawSteps: steps.length,
      currentAction,
      lanes,
    };
  }

  // Note: MAX_STAGE_STEP_CACHE is referenced only for documentation symmetry.
  void MAX_STAGE_STEP_CACHE;

  const order: Array<"explore" | "implement" | "verify" | "deliver"> = [
    "explore",
    "implement",
    "verify",
    "deliver",
  ];
  const activeStageIndex = isTerminalDone
    ? 3
    : order.indexOf(acc.lastTouchedBucket);

  const stageStatusFor = (idx: number, hasActivity: boolean): SemanticStageStatus => {
    if (isTerminalDone) return hasActivity || idx === 3 || idx === 0 ? "done" : "pending";
    if (idx < activeStageIndex) return hasActivity || idx === 0 ? "done" : "pending";
    if (idx === activeStageIndex) {
      if (isTerminalFailed) return "failed";
      return isRunning ? "active" : hasActivity ? "done" : "pending";
    }
    return "pending";
  };

  const stages: SemanticStage[] = [
    {
      id: "explore",
      kind: "explore",
      status: stageStatusFor(0, acc.exploreEvents > 0 || steps.length > 0),
      durationMs: acc.exploreMs,
      eventCount: acc.exploreEvents,
      readCount: acc.readCount,
      writeCount: 0,
      commandCount: 0,
      files: acc.exploreFiles.slice(0, 6),
      keyItems: acc.exploreItems.slice(-4),
    },
    {
      id: "implement",
      kind: "implement",
      status: stageStatusFor(1, acc.writeEvents > 0),
      durationMs: acc.writeMs,
      eventCount: acc.writeEvents,
      readCount: 0,
      writeCount: acc.writeCount,
      commandCount: 0,
      files: acc.writeFiles.slice(),
      keyItems: acc.writeItems.slice(-4),
    },
    {
      id: "verify",
      kind: "verify",
      status: stageStatusFor(2, acc.verifyEvents > 0),
      durationMs: acc.verifyMs,
      eventCount: acc.verifyEvents,
      readCount: 0,
      writeCount: 0,
      commandCount: acc.commandCount,
      files: [],
      keyItems: acc.verifyItems.slice(-4),
    },
    {
      id: "deliver",
      kind: "deliver",
      status: stageStatusFor(3, isTerminalDone || (acc.deliverEvents > 0 && activeStageIndex === 3)),
      durationMs: 0,
      eventCount: acc.deliverEvents,
      readCount: 0,
      writeCount: 0,
      commandCount: 0,
      files: [],
      keyItems: [],
    },
  ];

  const completedStageCount = stages.filter((s) => s.status === "done").length;

  return {
    source: "heuristic",
    stages,
    activeStageIndex,
    completedStageCount,
    totalStageCount: stages.length,
    totalRawSteps: steps.length,
    currentAction,
    lanes,
  };
}

// ─── AI Squad relay & dynamic role ordering ─────────────────────────────────

export type SquadRoleNodeStatus =
  | "done"
  | "skipped"
  | "active"
  | "needs_retest"
  | "returned"
  | "failed"
  | "upcoming";

export interface SquadRoleNode {
  agentId: string;
  name: string;
  roleLabel: string;
  roleDescription?: string;
  templateKey?: string;
  status: SquadRoleNodeStatus;
  runCount: number;
  latestTaskId?: string;
  totalDurationMs: number;
  colorIndex: number;
  /** True when the agent ran on this issue despite not being listed in the squad roster. */
  isExternal?: boolean;
}

export interface SquadTurnHandoff {
  /** Comment ID to jump to in the issue timeline (prefers outcome comment over trigger). */
  commentId?: string;
  /** Short commit hashes or PR refs extracted from the turn's handoff comment. */
  commitRefs: string[];
  /** Explicit must-fix / blocking findings extracted from review or QA comments. */
  mustFixItems: string[];
}

export interface SquadSkippedRoleInfo {
  agentId: string;
  roleLabel: string;
  reason?: string;
  commentId?: string;
}

export interface SquadTurn {
  turnNumber: number;
  task: AgentTask;
  agentId: string;
  agentName: string;
  roleLabel: string;
  isLeader: boolean;
  isRework: boolean;
  round: number;
  status: "active" | "done" | "returned" | "needs_retest" | "failed" | "cancelled";
  durationMs: number;
  /** Epoch ms when this turn started, used by live leaf timers while active. */
  startedAtMs?: number;
  summaryText: string;
  handoff: SquadTurnHandoff;
  colorIndex: number;
}

export interface SquadReworkLoop {
  fromAgentId: string;
  toAgentId: string;
  fromIndex: number;
  toIndex: number;
  returnCount: number;
}

export interface SquadRoleTimeSlice {
  id: string;
  label: string;
  durationMs: number;
  completedDurationMs: number;
  activeStartedAtMs: number[];
  percentage: number;
  colorIndex: number;
  isLeader: boolean;
  latestTaskId?: string;
}

export interface SquadRelayModel {
  squad: Squad;
  leaderId: string;
  leaderName: string;
  isCustomOrder: boolean;
  roles: SquadRoleNode[];
  turns: SquadTurn[];
  skippedRoles: SquadSkippedRoleInfo[];
  activeTurn: SquadTurn | null;
  reworkLoop: SquadReworkLoop | null;
  totalReturns: number;
  needsHumanAttention: boolean;
  attentionReason: "rework_limit" | "task_failed" | "waiting_directory" | null;
  totalDurationMs: number;
  completedDurationMs: number;
  activeStartedAtMs: number[];
  roleTimeSlices: SquadRoleTimeSlice[];
}

/**
 * Canonical role-template order for built-in ordered squad templates.
 * Custom squads (or unrecognized templates) fall back to dynamic ordering:
 * participating members ordered by first handoff timestamp, followed by
 * remaining roster members in declared order.
 */
const BUILTIN_SQUAD_ROLE_ORDER: Record<string, readonly string[]> = {
  "feature-delivery": [
    "product-analyst",
    "architect",
    "implementer",
    "qa-engineer",
    "code-reviewer",
  ],
  "bug-fix": [
    "product-analyst",
    "qa-engineer",
    "diagnostician",
    "implementer",
    "code-reviewer",
  ],
  "review-gate": ["code-reviewer", "qa-engineer"],
};

function compactRoleLabel(roleText: string | undefined, fallbackName: string): string {
  const cleaned = (roleText ?? "").trim();
  if (!cleaned) return fallbackName;

  // Explicit "Label: description" / "标签：描述" prefix format.
  const colonIdx = cleaned.search(/[：:]/);
  if (colonIdx > 0) {
    const prefix = cleaned.slice(0, colonIdx).trim();
    const maxLen = /[\u4e00-\u9fff]/.test(prefix) ? 8 : 16;
    if (
      prefix.length >= 2 &&
      prefix.length <= maxLen &&
      !/[，,。.;；、]/.test(prefix)
    ) {
      return prefix;
    }
  }

  // Responsibility sentences fall back to the concise agent name (full note remains in tooltip).
  if (/[，,。.;；、]/.test(cleaned)) {
    return fallbackName;
  }
  if (/[\u4e00-\u9fff]/.test(cleaned)) {
    return cleaned.length >= 2 && cleaned.length <= 6 ? cleaned : fallbackName;
  }
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (cleaned.length >= 2 && cleaned.length <= 16 && words.length <= 2) {
    return cleaned;
  }
  return fallbackName;
}

/**
 * Resolves whether this issue is being handled by an AI squad.
 * Matches directly when the issue is assigned to a squad, or implicitly when
 * tasks on this issue span >= 2 distinct agent members of the same squad.
 */
export function resolveIssueSquad(
  issue: Pick<Issue, "assignee_type" | "assignee_id">,
  tasks: readonly AgentTask[],
  squads: readonly Squad[],
): Squad | null {
  const activeSquads = squads.filter((s) => !s.archived_at);
  if (issue.assignee_type === "squad" && issue.assignee_id) {
    const direct = activeSquads.find((s) => s.id === issue.assignee_id);
    if (direct) return direct;
  }

  if (tasks.length < 2) return null;
  const taskAgentIds = new Set(tasks.map((t) => t.agent_id));
  if (taskAgentIds.size < 2) return null;

  let bestSquad: Squad | null = null;
  let bestOverlap = 1;
  for (const squad of activeSquads) {
    const memberIds = new Set<string>([
      squad.leader_id,
      ...(squad.agent_member_ids ?? []),
      ...(squad.member_preview
        ?.filter((m) => m.member_type === "agent")
        .map((m) => m.member_id) ?? []),
    ]);
    let overlap = 0;
    for (const aid of taskAgentIds) {
      if (memberIds.has(aid)) overlap += 1;
    }
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestSquad = squad;
    }
  }
  return bestSquad;
}

export interface BuildSquadRelayInput {
  squad: Squad;
  members: readonly SquadMember[];
  tasks: readonly AgentTask[];
  agents: readonly Agent[];
  comments?: readonly TimelineEntry[];
  nowMs?: number;
}

function stripMarkdownNoise(raw: string): string {
  return raw
    .replace(/\[@([^\]]+)\]\(mention:\/\/[^)]+\)/g, "@$1")
    .replace(/\[([^\]]+)\]\(mention:\/\/[^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|>\s*)+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractCommitRefs(markdown: string): string[] {
  const found = new Set<string>();
  // Inline code 7-12 char hex hashes (e.g. `a3f91c2`) with at least one digit and one a-f letter.
  for (const m of markdown.matchAll(/`([0-9a-f]{7,12})`/gi)) {
    const hash = m[1]!;
    if (/[0-9]/.test(hash) && /[a-f]/i.test(hash)) {
      found.add(hash.toLowerCase());
    }
  }
  // Contextual commit references ("commit a3f91c2", "提交 a3f91c2", "候选 #1 a3f91c2").
  for (const m of markdown.matchAll(
    /(?:commit|sha|提交|候选(?:\s*#?\d+)?)\s*[:：]?\s*([0-9a-f]{7,12})\b/gi,
  )) {
    const hash = m[1]!;
    if (/[0-9]/.test(hash) && /[a-f]/i.test(hash)) {
      found.add(hash.toLowerCase());
    }
  }
  return [...found].slice(0, 3);
}

function extractMustFixItems(markdown: string): string[] {
  const items: string[] = [];
  const lines = markdown.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const isMustFix =
      /(?:必改|必须修复|阻塞项|阻断项|must[\s-]?fix|blocker|blocking\s+issue|required\s+change)/i.test(
        line,
      ) || /^-\s*\[\s*\]\s+/.test(line);
    if (!isMustFix) continue;
    const cleaned = stripMarkdownNoise(line.replace(/^[-*•]\s*(\[\s*\]\s*)?/, ""));
    if (cleaned.length >= 4) {
      items.push(truncateInline(cleaned, 90));
    }
    if (items.length >= 3) break;
  }
  return items;
}

function extractCommentLeadSummary(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("```")) continue;
    const cleaned = stripMarkdownNoise(trimmed);
    if (cleaned.length >= 4) {
      return truncateInline(cleaned, 84);
    }
  }
  return "";
}

function findOutcomeComment(
  task: AgentTask,
  nextTaskCreatedMs: number | undefined,
  commentEntries: readonly TimelineEntry[],
): TimelineEntry | undefined {
  // Primary: exact backend link via source_task_id.
  const direct = commentEntries.filter((c) => c.source_task_id === task.id);
  if (direct.length > 0) return direct[direct.length - 1];

  // Fallback: agent-authored comment inside this task's execution window.
  const startMs =
    toTimestampMs(task.started_at) ??
    toTimestampMs(task.dispatched_at) ??
    toTimestampMs(task.created_at);
  if (startMs === undefined) return undefined;
  const endMs =
    toTimestampMs(task.completed_at) !== undefined
      ? toTimestampMs(task.completed_at)! + 60_000
      : nextTaskCreatedMs;

  let latest: TimelineEntry | undefined;
  for (const entry of commentEntries) {
    if (entry.actor_type !== "agent" || entry.actor_id !== task.agent_id) continue;
    const ts = toTimestampMs(entry.created_at);
    if (ts === undefined || ts < startMs - 5_000) continue;
    if (endMs !== undefined && ts > endMs) continue;
    latest = entry;
  }
  return latest;
}

const SKIP_ROLE_KEYWORDS: Record<string, readonly string[]> = {
  "product-analyst": ["产品", "分析", "验收标准", "analyst", "acceptance"],
  architect: ["架构", "设计", "方案", "architect", "design"],
  implementer: ["实现", "编码", "开发", "implement"],
  "qa-engineer": ["测试", "验证", "qa", "test"],
  "code-reviewer": ["审查", "review"],
};

function findSkipReasonFromLeadComments(
  role: SquadRoleNode,
  leaderComments: readonly TimelineEntry[],
): { reason: string; commentId: string } | null {
  const keywords = [
    role.roleLabel.toLowerCase(),
    role.name.toLowerCase(),
    ...(role.templateKey ? (SKIP_ROLE_KEYWORDS[role.templateKey] ?? []) : []),
  ].filter((k) => k.length >= 2);

  for (let i = leaderComments.length - 1; i >= 0; i -= 1) {
    const comment = leaderComments[i]!;
    const content = comment.content ?? "";
    if (!content) continue;
    const sentences = content.split(/[\r\n。！？!?]+/);
    for (const rawSentence of sentences) {
      const sentence = stripMarkdownNoise(rawSentence);
      if (!sentence) continue;
      if (!/(?:跳过|省略|无需|skip|omit|bypass)/i.test(sentence)) continue;
      const lower = sentence.toLowerCase();
      if (keywords.some((kw) => lower.includes(kw))) {
        return {
          reason: truncateInline(sentence, 76),
          commentId: comment.id,
        };
      }
    }
  }
  return null;
}

/**
 * Builds the macro relay track, dynamic role order, turn history, rework loop,
 * comment-derived handoff insights, and per-role time breakdown for an AI squad.
 */
export function buildSquadRelayModel({
  squad,
  members,
  tasks,
  agents,
  comments = [],
  nowMs = Date.now(),
}: BuildSquadRelayInput): SquadRelayModel {
  const commentEntries = comments
    .filter((entry) => entry.type === "comment" && !!entry.content)
    .sort((a, b) => (toTimestampMs(a.created_at) ?? 0) - (toTimestampMs(b.created_at) ?? 0));
  const commentById = new Map(commentEntries.map((c) => [c.id, c]));
  const leaderComments = commentEntries.filter(
    (c) => c.actor_type === "agent" && c.actor_id === squad.leader_id,
  );
  const agentMap = new Map(agents.map((a) => [a.id, a]));
  const leaderAgent = agentMap.get(squad.leader_id);
  const leaderName = leaderAgent?.name ?? "Lead";

  const chronoTasks = [...tasks].sort((a, b) => {
    const at = toTimestampMs(a.created_at) ?? 0;
    const bt = toTimestampMs(b.created_at) ?? 0;
    return at - bt;
  });

  // Track first execution timestamp per agent for dynamic custom-squad ordering.
  const firstRunAtByAgent = new Map<string, number>();
  for (const task of chronoTasks) {
    if (!firstRunAtByAgent.has(task.agent_id)) {
      firstRunAtByAgent.set(task.agent_id, toTimestampMs(task.created_at) ?? 0);
    }
  }

  // Gather non-leader agent roster members (falling back to preview / agent_member_ids while members load).
  const rosterMeta = new Map<string, { role?: string; order: number }>();
  let rosterIndex = 0;
  if (members.length > 0) {
    for (const m of members) {
      if (m.member_type !== "agent" || m.member_id === squad.leader_id) continue;
      if (!rosterMeta.has(m.member_id)) {
        rosterMeta.set(m.member_id, { role: m.role, order: rosterIndex++ });
      }
    }
  } else {
    for (const preview of squad.member_preview ?? []) {
      if (preview.member_type !== "agent" || preview.member_id === squad.leader_id) continue;
      if (!rosterMeta.has(preview.member_id)) {
        rosterMeta.set(preview.member_id, { role: preview.role, order: rosterIndex++ });
      }
    }
    for (const aid of squad.agent_member_ids ?? []) {
      if (aid === squad.leader_id || rosterMeta.has(aid)) continue;
      rosterMeta.set(aid, { order: rosterIndex++ });
    }
  }

  // Include any non-leader external agent that executed a task on this issue.
  const externalAgentIds = new Set<string>();
  for (const task of chronoTasks) {
    if (task.agent_id === squad.leader_id) continue;
    if (!rosterMeta.has(task.agent_id)) {
      externalAgentIds.add(task.agent_id);
    }
  }

  const builtinOrder = squad.template_key
    ? BUILTIN_SQUAD_ROLE_ORDER[squad.template_key]
    : undefined;
  const isCustomOrder = !builtinOrder;

  const candidateAgentIds = [...rosterMeta.keys(), ...externalAgentIds];

  const sortedAgentIds = [...candidateAgentIds].sort((aId, bId) => {
    const aAgent = agentMap.get(aId);
    const bAgent = agentMap.get(bId);
    const aFirst = firstRunAtByAgent.get(aId);
    const bFirst = firstRunAtByAgent.get(bId);
    const aRoster = rosterMeta.get(aId)?.order ?? Number.MAX_SAFE_INTEGER;
    const bRoster = rosterMeta.get(bId)?.order ?? Number.MAX_SAFE_INTEGER;

    if (builtinOrder) {
      const aTpl = aAgent?.template_key
        ? builtinOrder.indexOf(aAgent.template_key)
        : -1;
      const bTpl = bAgent?.template_key
        ? builtinOrder.indexOf(bAgent.template_key)
        : -1;
      if (aTpl !== -1 && bTpl !== -1 && aTpl !== bTpl) return aTpl - bTpl;
      if (aTpl !== -1 && bTpl === -1) return -1;
      if (aTpl === -1 && bTpl !== -1) return 1;
    }

    // Dynamic ordering for custom squads (and custom members added to a built-in squad):
    // participating agents ordered by first actual handoff time, then idle roster members.
    if (aFirst !== undefined && bFirst !== undefined && aFirst !== bFirst) {
      return aFirst - bFirst;
    }
    if (aFirst !== undefined && bFirst === undefined) return -1;
    if (aFirst === undefined && bFirst !== undefined) return 1;
    return aRoster - bRoster;
  });

  const roleIndexByAgent = new Map<string, number>();
  sortedAgentIds.forEach((aid, idx) => roleIndexByAgent.set(aid, idx));

  // Build chronological worker turns & detect rework loops.
  const workerTasks = chronoTasks.filter((t) => t.agent_id !== squad.leader_id);
  const leaderTasks = chronoTasks.filter((t) => t.agent_id === squad.leader_id);

  const occurrenceByAgent = new Map<string, number>();
  const turns: SquadTurn[] = [];
  let reworkLoop: SquadReworkLoop | null = null;
  let totalReturns = 0;

  for (let i = 0; i < workerTasks.length; i += 1) {
    const task = workerTasks[i]!;
    const agent = agentMap.get(task.agent_id);
    const roster = rosterMeta.get(task.agent_id);
    const agentName = agent?.name ?? "Agent";
    const roleLabel = compactRoleLabel(roster?.role, agentName);
    const round = (occurrenceByAgent.get(task.agent_id) ?? 0) + 1;
    occurrenceByAgent.set(task.agent_id, round);
    const isRework = round > 1;
    const colorIndex = (roleIndexByAgent.get(task.agent_id) ?? i) % 6;

    // Count a return loop only when work moves backward to an earlier role
    // (e.g. code-reviewer -> implementer). Forward re-verification passes
    // (implementer -> qa/reviewer) are follow-ups, not returns.
    const prevTurn = turns[turns.length - 1];
    const prevIndex = prevTurn ? (roleIndexByAgent.get(prevTurn.agentId) ?? 0) : -1;
    const currIndex = roleIndexByAgent.get(task.agent_id) ?? 0;
    const isBackwardReturn =
      isRework && prevTurn !== undefined && prevTurn.agentId !== task.agent_id && currIndex < prevIndex;
    if (isBackwardReturn && prevTurn) {
      totalReturns += 1;
      reworkLoop = {
        fromAgentId: prevTurn.agentId,
        toAgentId: task.agent_id,
        fromIndex: prevIndex,
        toIndex: currIndex,
        returnCount: totalReturns,
      };
      if (prevTurn.status === "done") {
        prevTurn.status = "returned";
      }
    }

    const turnStatus: SquadTurn["status"] = isActiveTaskStatus(task.status)
      ? "active"
      : task.status === "failed"
        ? "failed"
        : task.status === "cancelled"
          ? "cancelled"
          : "done";

    const nextTaskCreatedMs =
      i + 1 < workerTasks.length ? toTimestampMs(workerTasks[i + 1]!.created_at) : undefined;
    const outcomeComment = findOutcomeComment(task, nextTaskCreatedMs, commentEntries);
    const triggerComment = task.trigger_comment_id
      ? commentById.get(task.trigger_comment_id)
      : undefined;
    const insightSourceText = outcomeComment?.content ?? triggerComment?.content ?? "";
    const commitRefs = insightSourceText ? extractCommitRefs(insightSourceText) : [];
    const mustFixItems = outcomeComment?.content
      ? extractMustFixItems(outcomeComment.content)
      : [];

    const summaryText =
      (outcomeComment?.content ? extractCommentLeadSummary(outcomeComment.content) : "") ||
      task.handoff_note?.trim() ||
      task.trigger_summary?.trim() ||
      roster?.role?.trim() ||
      "";

    turns.push({
      turnNumber: i + 1,
      task,
      agentId: task.agent_id,
      agentName,
      roleLabel,
      isLeader: false,
      isRework,
      round,
      status: turnStatus,
      durationMs: taskDurationMs(task, nowMs),
      startedAtMs: taskStartTimestampMs(task),
      summaryText: truncateInline(summaryText, 76),
      handoff: {
        commentId: outcomeComment?.id ?? triggerComment?.id,
        commitRefs,
        mustFixItems,
      },
      colorIndex,
    });
  }

  // If the only tasks so far belong to the leader, expose them so the timeline isn't empty.
  if (turns.length === 0 && leaderTasks.length > 0) {
    leaderTasks.forEach((task, idx) => {
      const outcomeComment = findOutcomeComment(task, undefined, commentEntries);
      turns.push({
        turnNumber: idx + 1,
        task,
        agentId: task.agent_id,
        agentName: leaderName,
        roleLabel: leaderName,
        isLeader: true,
        isRework: false,
        round: idx + 1,
        status: isActiveTaskStatus(task.status)
          ? "active"
          : task.status === "failed"
            ? "failed"
            : task.status === "cancelled"
              ? "cancelled"
              : "done",
        durationMs: taskDurationMs(task, nowMs),
        startedAtMs: taskStartTimestampMs(task),
        summaryText: truncateInline(
          (outcomeComment?.content ? extractCommentLeadSummary(outcomeComment.content) : "") ||
            task.handoff_note?.trim() ||
            task.trigger_summary?.trim() ||
            "",
          76,
        ),
        handoff: {
          commentId: outcomeComment?.id ?? task.trigger_comment_id,
          commitRefs: outcomeComment?.content ? extractCommitRefs(outcomeComment.content) : [],
          mustFixItems: [],
        },
        colorIndex: 5,
      });
    });
  }

  const activeTurn =
    [...turns].reverse().find((t) => t.status === "active") ?? null;
  const latestTurn = turns[turns.length - 1] ?? null;

  // Mark roles that completed before the current rework round and sit downstream as needing re-verification.
  const reworkTargetIndex =
    reworkLoop && latestTurn?.isRework ? reworkLoop.toIndex : null;
  if (reworkTargetIndex !== null && latestTurn) {
    for (const turn of turns) {
      if (turn === latestTurn) continue;
      const idx = roleIndexByAgent.get(turn.agentId);
      if (
        idx !== undefined &&
        idx > reworkTargetIndex &&
        turn.status === "done" &&
        turn.agentId !== reworkLoop?.fromAgentId
      ) {
        turn.status = "needs_retest";
      }
    }
  }

  // Determine the highest role index that has actually run, used for built-in skipped detection.
  let maxExecutedIndex = -1;
  for (const aid of firstRunAtByAgent.keys()) {
    const idx = roleIndexByAgent.get(aid);
    if (idx !== undefined && idx > maxExecutedIndex) maxExecutedIndex = idx;
  }

  const roles: SquadRoleNode[] = sortedAgentIds.map((aid, idx) => {
    const agent = agentMap.get(aid);
    const roster = rosterMeta.get(aid);
    const name = agent?.name ?? "Agent";
    const roleTurns = turns.filter((t) => t.agentId === aid);
    const lastRoleTurn = roleTurns[roleTurns.length - 1];
    const totalRoleDuration = roleTurns.reduce((sum, t) => sum + t.durationMs, 0);

    let status: SquadRoleNodeStatus = "upcoming";
    if (lastRoleTurn) {
      if (lastRoleTurn.status === "active") status = "active";
      else if (lastRoleTurn.status === "failed") status = "failed";
      else if (lastRoleTurn.status === "returned") status = "returned";
      else if (lastRoleTurn.status === "needs_retest") status = "needs_retest";
      else status = "done";
    } else if (!isCustomOrder && maxExecutedIndex > idx) {
      status = "skipped";
    }

    return {
      agentId: aid,
      name,
      roleLabel: compactRoleLabel(roster?.role, name),
      roleDescription: roster?.role || undefined,
      templateKey: agent?.template_key,
      status,
      runCount: roleTurns.length,
      latestTaskId: lastRoleTurn?.task.id,
      totalDurationMs: totalRoleDuration,
      colorIndex: idx % 6,
      isExternal: externalAgentIds.has(aid) || undefined,
    };
  });

  // Attention / escalation signals aligned with squad handoff rules.
  const hasWaitingDir = chronoTasks.some(
    (t) => t.status === "waiting_local_directory",
  );
  const latestFailed = latestTurn?.status === "failed";
  const attentionReason: SquadRelayModel["attentionReason"] =
    totalReturns >= 2
      ? "rework_limit"
      : latestFailed
        ? "task_failed"
        : hasWaitingDir
          ? "waiting_directory"
          : null;

  // Time breakdown by participating role + leader orchestration time.
  const leaderDurationMs = leaderTasks.reduce(
    (sum, t) => sum + taskDurationMs(t, nowMs),
    0,
  );
  const leaderCompletedMs = leaderTasks.reduce(
    (sum, t) => sum + (isActiveTaskStatus(t.status) ? 0 : taskDurationMs(t, nowMs)),
    0,
  );
  const leaderActiveStarts: number[] = [];
  for (const t of leaderTasks) {
    if (!isActiveTaskStatus(t.status)) continue;
    const start = taskStartTimestampMs(t);
    if (start !== undefined) leaderActiveStarts.push(start);
  }

  const workerDurationMs = roles.reduce((sum, r) => sum + r.totalDurationMs, 0);
  const totalDurationMs = leaderDurationMs + workerDurationMs;

  let workerCompletedMs = 0;
  const workerActiveStarts: number[] = [];
  const rawSlices: Omit<SquadRoleTimeSlice, "percentage">[] = [];
  for (const role of roles) {
    if (role.totalDurationMs <= 0 && role.runCount === 0) continue;
    const roleTurns = turns.filter((t) => t.agentId === role.agentId);
    let roleCompletedMs = 0;
    const roleActiveStarts: number[] = [];
    for (const turn of roleTurns) {
      if (isActiveTaskStatus(turn.task.status)) {
        if (turn.startedAtMs !== undefined) {
          roleActiveStarts.push(turn.startedAtMs);
        }
      } else {
        roleCompletedMs += turn.durationMs;
      }
    }
    workerCompletedMs += roleCompletedMs;
    workerActiveStarts.push(...roleActiveStarts);
    rawSlices.push({
      id: role.agentId,
      label: role.roleLabel,
      durationMs: role.totalDurationMs,
      completedDurationMs: roleCompletedMs,
      activeStartedAtMs: roleActiveStarts,
      colorIndex: role.colorIndex,
      isLeader: false,
      latestTaskId: role.latestTaskId,
    });
  }
  if (leaderDurationMs > 0 || leaderActiveStarts.length > 0) {
    rawSlices.push({
      id: squad.leader_id,
      label: leaderName,
      durationMs: leaderDurationMs,
      completedDurationMs: leaderCompletedMs,
      activeStartedAtMs: leaderActiveStarts,
      colorIndex: 5,
      isLeader: true,
      latestTaskId: leaderTasks[leaderTasks.length - 1]?.id,
    });
  }

  const completedDurationMs = leaderCompletedMs + workerCompletedMs;
  const activeStartedAtMs = [...leaderActiveStarts, ...workerActiveStarts];

  const denominator = totalDurationMs > 0 ? totalDurationMs : 1;
  const roleTimeSlices: SquadRoleTimeSlice[] = rawSlices.map((slice) => ({
    ...slice,
    percentage: Math.max(4, Math.round((slice.durationMs / denominator) * 100)),
  }));

  const skippedRoles: SquadSkippedRoleInfo[] = roles
    .filter((r) => r.status === "skipped")
    .map((role) => {
      const match = findSkipReasonFromLeadComments(role, leaderComments);
      return {
        agentId: role.agentId,
        roleLabel: role.roleLabel,
        reason: match?.reason,
        commentId: match?.commentId,
      };
    });

  return {
    squad,
    leaderId: squad.leader_id,
    leaderName,
    isCustomOrder,
    roles,
    turns,
    skippedRoles,
    activeTurn,
    reworkLoop,
    totalReturns,
    needsHumanAttention: attentionReason !== null,
    attentionReason,
    totalDurationMs,
    completedDurationMs,
    activeStartedAtMs,
    roleTimeSlices,
  };
}
