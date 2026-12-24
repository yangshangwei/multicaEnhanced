import { classifyTool, isShellToolInput } from "@multica/core/agents/tool-classify";
import type { TimelineItem } from "./build-timeline";

/**
 * A run's steps, derived from the flat event stream.
 *
 * The stream stores a tool call and its result as two independent rows
 * (`tool_use` then `tool_result`), which is how the transcript ended up twice
 * as long as the work it describes: a 75-call run rendered 150 rows, and the
 * output row was where raw base64 and 8KB command dumps landed. A step folds
 * the pair back together, so one call reads as one line and its result is that
 * line's detail.
 *
 * Pairing is positional because the events carry no call id. `agent.Message`
 * has `CallID` all the way to the daemon, but `TaskMessageData` drops it before
 * the report and `task_message` has no column for it — until that lands, a
 * result belongs to the oldest still-open call with the same tool name.
 */

/** One tool call. Either side can be missing: a call still running has no
 *  result yet, and a stream that reconnected mid-flight can deliver a result
 *  whose call was never recorded. */
export interface TraceCallStep {
  kind: "call";
  /** Ordering key: the call's seq, or the result's when the call is missing. */
  seq: number;
  tool: string;
  call?: TimelineItem;
  result?: TimelineItem;
  startedAt?: string;
  endedAt?: string;
  /** Wall-clock ms between call and result. Undefined when either side is
   *  missing a timestamp — never guessed. */
  durationMs?: number;
}

/** Agent prose, model thinking, or an error: one message, nothing to pair. */
export interface TraceMessageStep {
  kind: "text" | "thinking" | "error";
  seq: number;
  item: TimelineItem;
  startedAt?: string;
}

export type TraceStep = TraceCallStep | TraceMessageStep;

/** Consecutive same-tool calls, folded. Expands back to its members. */
export interface TraceGroupRow {
  kind: "group";
  seq: number;
  tool: string;
  steps: TraceCallStep[];
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
}

export type TraceRow = TraceStep | TraceGroupRow;

/**
 * How many consecutive same-tool calls it takes to fold into one row.
 *
 * Three, not two: two file reads are still two lines worth reading, five are
 * one act.
 */
export const MIN_GROUP_SIZE = 3;

/**
 * A shell call never folds, however many run in a row.
 *
 * Reading a run, `pnpm typecheck` and `pnpm exec playwright test` are two
 * different things that happened; "Bash · 5 calls" hides exactly what the
 * reader came for, and a group duration spanning the gaps between them reads
 * as one ten-minute command. Keyed on the input carrying a `command` string
 * rather than a tool-name allowlist, so it holds for every backend.
 */
function isShellCall(step: TraceCallStep): boolean {
  return isShellToolInput(step.call?.input);
}

const MAX_ISO_CACHE_SIZE = 4096;
const isoMsCache = new Map<string, number>();

function timeMs(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const cached = isoMsCache.get(iso);
  if (cached !== undefined) return Number.isNaN(cached) ? undefined : cached;
  const ms = Date.parse(iso);
  if (isoMsCache.size >= MAX_ISO_CACHE_SIZE) {
    isoMsCache.clear();
  }
  isoMsCache.set(iso, Number.isFinite(ms) ? ms : Number.NaN);
  return Number.isFinite(ms) ? ms : undefined;
}

function durationBetween(start?: string, end?: string): number | undefined {
  const a = timeMs(start);
  const b = timeMs(end);
  if (a === undefined || b === undefined) return undefined;
  // Clamp rather than drop: the daemon flushes in 500ms batches, so a fast
  // call can land with its result on the same tick or one tick earlier.
  return Math.max(0, b - a);
}

// Incremental memoization for `buildSteps(items)`.
interface StepsCacheEntry {
  items: TimelineItem[];
  steps: TraceStep[];
  /** Maps tool name -> indices inside `steps` of still-open calls (FIFO). */
  openIndices: Map<string, number[]>;
}

const MAX_STEPS_CACHE_ENTRIES = 8;
const stepsCache: StepsCacheEntry[] = [];
const exactStepsCache = new WeakMap<TimelineItem[], TraceStep[]>();

function cloneOpenIndices(src: Map<string, number[]>): Map<string, number[]> {
  const copy = new Map<string, number[]>();
  for (const [tool, indices] of src) {
    if (indices.length > 0) copy.set(tool, indices.slice());
  }
  return copy;
}

function recordStepsCache(entry: StepsCacheEntry): void {
  exactStepsCache.set(entry.items, entry.steps);
  // Replace an existing entry sharing the same first item (same stream).
  const first = entry.items[0];
  const existingIdx = first
    ? stepsCache.findIndex((c) => c.items[0] === first)
    : -1;
  if (existingIdx !== -1) {
    stepsCache.splice(existingIdx, 1);
  } else if (stepsCache.length >= MAX_STEPS_CACHE_ENTRIES) {
    stepsCache.shift();
  }
  stepsCache.push(entry);
}

function applyItemToSteps(
  item: TimelineItem,
  steps: TraceStep[],
  openIndices: Map<string, number[]>,
  cloneOnMutate: boolean,
): void {
  if (item.type === "tool_use") {
    const tool = item.tool ?? "";
    const step: TraceCallStep = {
      kind: "call",
      seq: item.seq,
      tool,
      call: item,
      startedAt: item.created_at,
    };
    const idx = steps.push(step) - 1;
    const queue = openIndices.get(tool);
    if (queue) queue.push(idx);
    else openIndices.set(tool, [idx]);
    return;
  }

  if (item.type === "tool_result") {
    const tool = item.tool ?? "";
    const queue = openIndices.get(tool);
    const pendingIdx = queue?.shift();
    if (pendingIdx !== undefined) {
      const prev = steps[pendingIdx] as TraceCallStep;
      const updated: TraceCallStep = cloneOnMutate ? { ...prev } : prev;
      updated.result = item;
      updated.endedAt = item.created_at;
      updated.durationMs = durationBetween(updated.startedAt, item.created_at);
      if (cloneOnMutate) steps[pendingIdx] = updated;
      return;
    }
    // Orphan result: keep it as a step of its own so no output is dropped.
    steps.push({
      kind: "call",
      seq: item.seq,
      tool,
      result: item,
      startedAt: item.created_at,
      endedAt: item.created_at,
    });
    return;
  }

  steps.push({
    kind: item.type,
    seq: item.seq,
    item,
    startedAt: item.created_at,
  });
}

/** Fold `tool_use` / `tool_result` pairs into single steps, in stream order. */
export function buildSteps(items: TimelineItem[]): TraceStep[] {
  if (items.length === 0) return [];

  const exact = exactStepsCache.get(items);
  if (exact) return exact;

  // Incremental prefix fast-path: common case when streaming appends 1..k items
  // or updates only the coalesced trailing text/thinking item.
  const firstItem = items[0];
  if (firstItem) {
    const cached = stepsCache.find(
      (c) =>
        c.items.length > 0 &&
        c.items.length <= items.length &&
        c.items[0] === firstItem,
    );
    if (cached) {
      const prevLen = cached.items.length;
      const tailIndex = prevLen - 1;
      const prefixUntouched =
        prevLen === 1 || items[tailIndex - 1] === cached.items[tailIndex - 1];
      const tailSame = items[tailIndex] === cached.items[tailIndex];
      const tailCoalescedMessage =
        !tailSame &&
        items[tailIndex]!.seq === cached.items[tailIndex]!.seq &&
        items[tailIndex]!.type === cached.items[tailIndex]!.type &&
        (items[tailIndex]!.type === "text" || items[tailIndex]!.type === "thinking");

      if (prefixUntouched && (tailSame || tailCoalescedMessage)) {
        const steps = cached.steps.slice();
        const openIndices = cloneOpenIndices(cached.openIndices);

        if (tailCoalescedMessage && steps.length > 0) {
          const updatedItem = items[tailIndex]!;
          const lastStep = steps[steps.length - 1]!;
          if (lastStep.kind === updatedItem.type && lastStep.seq === updatedItem.seq) {
            steps[steps.length - 1] = {
              kind: updatedItem.type,
              seq: updatedItem.seq,
              item: updatedItem,
              startedAt: updatedItem.created_at,
            };
          }
        }

        for (let i = prevLen; i < items.length; i += 1) {
          applyItemToSteps(items[i]!, steps, openIndices, true);
        }

        recordStepsCache({ items, steps, openIndices });
        return steps;
      }
    }
  }

  const steps: TraceStep[] = [];
  const openIndices = new Map<string, number[]>();
  for (const item of items) {
    applyItemToSteps(item, steps, openIndices, false);
  }

  recordStepsCache({ items, steps, openIndices });
  return steps;
}

/** Fold runs of `MIN_GROUP_SIZE`+ consecutive same-tool calls into group rows. */
export function groupSteps(steps: TraceStep[]): TraceRow[] {
  const rows: TraceRow[] = [];
  let run: TraceCallStep[] = [];

  const flush = () => {
    if (run.length === 0) return;
    if (run.length < MIN_GROUP_SIZE) {
      rows.push(...run);
    } else {
      const first = run[0]!;
      const last = run[run.length - 1]!;
      rows.push({
        kind: "group",
        seq: first.seq,
        tool: first.tool,
        steps: run,
        startedAt: first.startedAt,
        endedAt: last.endedAt,
        durationMs: durationBetween(first.startedAt, last.endedAt),
      });
    }
    run = [];
  };

  for (const step of steps) {
    if (
      step.kind === "call" &&
      !isShellCall(step) &&
      (run.length === 0 || run[0]!.tool === step.tool)
    ) {
      run.push(step);
      continue;
    }
    flush();
    if (step.kind === "call") run.push(step);
    else rows.push(step);
  }
  flush();

  return rows;
}

// `TraceMessageStep` carries three kinds on one interface, so a `kind` check
// alone narrows the property without dropping the constituent. These predicates
// are what let callers switch on a row and get a usable type back.
export function isGroupRow(row: TraceRow): row is TraceGroupRow {
  return row.kind === "group";
}

export function isCallStep(row: TraceRow): row is TraceCallStep {
  return row.kind === "call";
}

export function isMessageStep(row: TraceRow): row is TraceMessageStep {
  return row.kind === "text" || row.kind === "thinking" || row.kind === "error";
}

/** Every call inside a row, so a group and a lone call read the same way. */
export function rowCalls(row: TraceRow): TraceCallStep[] {
  if (row.kind === "group") return row.steps;
  return row.kind === "call" ? [row] : [];
}

// ─── Lanes ──────────────────────────────────────────────────────────────────

export type LaneSegmentKind = "tool" | "think" | "report" | "error";

export interface LaneSegment {
  /** ms from the run's start. */
  startMs: number;
  durationMs: number;
  kind: LaneSegmentKind;
  /** Point-in-time marker for a 0ms / same-batch tool call so fast bursts remain visible. */
  pulse?: boolean;
}

export interface TraceLanes {
  /** Model turns: the complement of the tool lane. */
  model: LaneSegment[];
  tool: LaneSegment[];
  modelMs: number;
  toolMs: number;
  totalMs: number;
}

interface Interval {
  start: number;
  end: number;
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length <= 1) return intervals.map((i) => ({ ...i }));
  let alreadySorted = true;
  for (let i = 1; i < intervals.length; i += 1) {
    if (intervals[i]!.start < intervals[i - 1]!.start) {
      alreadySorted = false;
      break;
    }
  }
  const sorted = alreadySorted ? intervals : [...intervals].sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const interval of sorted) {
    const prev = out[out.length - 1];
    if (prev && interval.start <= prev.end) {
      prev.end = Math.max(prev.end, interval.end);
      continue;
    }
    out.push({ start: interval.start, end: interval.end });
  }
  return out;
}

interface TimedMessage {
  ms: number;
  kind: "text" | "thinking" | "error";
}

/**
 * Two lanes: what the tools were doing, and what the model was doing.
 *
 * The model lane is derived as the complement of the tool lane rather than
 * from the model's own events, because that is the only honest source we have
 * — a `text` or `thinking` row carries one arrival timestamp, not a span. The
 * gaps between tool calls ARE the model's time, which is what makes the
 * "28 minutes went where" question answerable at all.
 *
 * Runs in O(N) time by pre-parsing timestamps and using a monotonic pointer
 * sweep across non-call messages instead of scanning all steps per gap.
 *
 * Returns null when the events carry no usable timestamps; callers drop the
 * timeline entirely rather than draw an axis that means nothing.
 */
export function buildLanes(
  steps: TraceStep[],
  runStart: string | undefined,
  runEnd: string | undefined,
): TraceLanes | null {
  let minStamp = Infinity;
  let maxStamp = -Infinity;
  let hasStamp = false;

  const rawCalls: Interval[] = [];
  const zeroMsCalls: number[] = [];
  const messages: TimedMessage[] = [];
  let messagesSorted = true;
  let prevMsgMs = -Infinity;

  for (const step of steps) {
    const sMs = timeMs(step.startedAt);
    if (sMs !== undefined) {
      hasStamp = true;
      if (sMs < minStamp) minStamp = sMs;
      if (sMs > maxStamp) maxStamp = sMs;
    }

    if (step.kind === "call") {
      const eMs = timeMs(step.endedAt);
      if (eMs !== undefined) {
        hasStamp = true;
        if (eMs < minStamp) minStamp = eMs;
        if (eMs > maxStamp) maxStamp = eMs;
      }
      if (sMs !== undefined && eMs !== undefined) {
        if (eMs > sMs) {
          rawCalls.push({ start: sMs, end: eMs });
        } else {
          zeroMsCalls.push(sMs);
        }
      }
    } else if (sMs !== undefined) {
      if (sMs < prevMsgMs) messagesSorted = false;
      prevMsgMs = sMs;
      messages.push({ ms: sMs, kind: step.kind });
    }
  }

  if (!hasStamp) return null;

  const runStartMs = timeMs(runStart);
  const runEndMs = timeMs(runEnd);
  const startMs = runStartMs !== undefined ? Math.min(runStartMs, minStamp) : minStamp;
  const endMs = runEndMs !== undefined ? Math.max(runEndMs, maxStamp) : maxStamp;
  const totalMs = endMs - startMs;
  if (!Number.isFinite(totalMs) || totalMs <= 0) return null;

  const clampedCalls: Interval[] = [];
  for (const c of rawCalls) {
    const s = Math.max(startMs, c.start);
    const e = Math.min(endMs, c.end);
    if (e > s) clampedCalls.push({ start: s, end: e });
  }

  const merged = mergeIntervals(clampedCalls);
  let toolMs = 0;
  const tool: LaneSegment[] = merged.map((c) => {
    const dur = c.end - c.start;
    toolMs += dur;
    return {
      startMs: c.start - startMs,
      durationMs: dur,
      kind: "tool",
    };
  });

  if (zeroMsCalls.length > 0) {
    const uniqueZeroStamps = Array.from(
      new Set(zeroMsCalls.map((ts) => Math.max(startMs, Math.min(endMs, ts)))),
    ).sort((a, b) => a - b);
    let mIdx = 0;
    let addedPulse = false;
    for (const ts of uniqueZeroStamps) {
      while (mIdx < merged.length && merged[mIdx]!.end < ts) {
        mIdx += 1;
      }
      const enclosing = merged[mIdx];
      if (enclosing && ts >= enclosing.start && ts <= enclosing.end) continue;
      tool.push({
        startMs: ts - startMs,
        durationMs: 0,
        kind: "tool",
        pulse: true,
      });
      addedPulse = true;
    }
    if (addedPulse && merged.length > 0) {
      tool.sort((a, b) => a.startMs - b.startMs);
    }
  }

  if (!messagesSorted && messages.length > 1) {
    messages.sort((a, b) => a.ms - b.ms);
  }

  // O(N) monotonic pointer sweep to determine each model gap's kind.
  const model: LaneSegment[] = [];
  let modelMs = 0;
  let msgCursor = 0;

  const kindForGapLinear = (from: number, to: number): LaneSegmentKind => {
    // Advance past messages strictly before `from`.
    while (msgCursor < messages.length && messages[msgCursor]!.ms < from) {
      msgCursor += 1;
    }
    let kind: LaneSegmentKind = "think";
    let scan = msgCursor;
    while (scan < messages.length && messages[scan]!.ms <= to) {
      const msgKind = messages[scan]!.kind;
      if (msgKind === "error") {
        kind = "error";
        break;
      }
      if (msgKind === "text") {
        kind = "report";
      }
      scan += 1;
    }
    // Keep cursor at first message with ms >= to so boundary timestamps (ms === to)
    // remain visible if a subsequent adjacent gap starts at `to`.
    while (msgCursor < messages.length && messages[msgCursor]!.ms < to) {
      msgCursor += 1;
    }
    return kind;
  };

  let cursor = startMs;
  const pushModel = (from: number, to: number) => {
    if (to <= from) return;
    const dur = to - from;
    modelMs += dur;
    model.push({
      startMs: from - startMs,
      durationMs: dur,
      kind: kindForGapLinear(from, to),
    });
  };

  for (const interval of merged) {
    pushModel(cursor, interval.start);
    cursor = Math.max(cursor, interval.end);
  }
  pushModel(cursor, endMs);

  return {
    model,
    tool,
    modelMs,
    toolMs,
    totalMs,
  };
}

/**
 * Axis ticks at a round interval.
 *
 * `maxTicks` scales with zoom: a timeline stretched to 4x its container has
 * four screenfuls to label, so it needs four times the ticks to keep the same
 * on-screen density.
 */
export function timelineTicks(totalMs: number, maxTicks = 6): number[] {
  if (!Number.isFinite(totalMs) || totalMs <= 0) return [];
  const steps = [
    1_000, 5_000, 15_000, 30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000,
    15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000,
  ];
  const interval = steps.find((step) => totalMs / step <= maxTicks) ?? steps[steps.length - 1]!;
  const ticks: number[] = [];
  for (let at = 0; at < totalMs; at += interval) ticks.push(at);
  const lastRoundTick = ticks[ticks.length - 1];
  // The exact run end is more useful than a nearby round tick. Keeping both
  // makes labels such as `2m` and `2m 2s` occupy the same right-edge pixels.
  if (
    lastRoundTick !== undefined &&
    lastRoundTick > 0 &&
    totalMs - lastRoundTick < interval / 2
  ) {
    ticks.pop();
  }
  ticks.push(totalMs);
  return ticks;
}

/** A bar thinner than this would vanish; a fast call has to stay clickable. */
const SEGMENT_MIN_PX = 3;

/**
 * Where one segment sits on its lane, as CSS.
 *
 * The width floor is what makes this more than two percentages: a 40ms call in
 * a 40-minute run rounds to a fraction of a pixel, so every bar is given a
 * visible minimum and zooming is what makes its width truthful. That floor is
 * also why `left` is clamped — a sliver starting at 99.99% would otherwise
 * paint its 3px past the end of the axis, and those 3px of scrollable overflow
 * hand the track a horizontal scrollbar it has nothing to scroll with (#6278).
 */
export function laneSegmentPosition(
  segment: LaneSegment,
  totalMs: number,
): { left: string; width: string } {
  const width = `max(${SEGMENT_MIN_PX}px, ${(segment.durationMs / totalMs) * 100}%)`;
  return { left: `min(${(segment.startMs / totalMs) * 100}%, 100% - ${width})`, width };
}

/**
 * How the tool lane's time splits by what the calls were doing.
 *
 * The lane itself stays whole: in a real run one kind dominates (commands run
 * for minutes, reads and edits finish in milliseconds), so a lane per kind
 * would draw three near-empty tracks to say what one line of text says. This
 * is that line of text.
 */
export interface ToolKindTotals {
  command: number;
  write: number;
  read: number;
  other: number;
}

export function toolKindTotals(steps: TraceStep[]): ToolKindTotals {
  const totals: ToolKindTotals = { command: 0, write: 0, read: 0, other: 0 };
  for (const step of steps) {
    if (step.kind !== "call" || step.durationMs === undefined) continue;
    const category = classifyTool(step.tool, step.call?.input);
    const kind: keyof ToolKindTotals =
      category === "command" || category === "write" || category === "read"
        ? category
        : "other";
    totals[kind] += step.durationMs;
  }
  return totals;
}

/** Below these, a timeline is chrome: it would render a handful of bars that
 *  say less than the durations already on each row. */
export const TIMELINE_MIN_STEPS = 8;
export const TIMELINE_MIN_MS = 60_000;

export function shouldShowTimeline(steps: TraceStep[], lanes: TraceLanes | null): boolean {
  if (!lanes) return false;
  return steps.length >= TIMELINE_MIN_STEPS && lanes.totalMs >= TIMELINE_MIN_MS;
}
