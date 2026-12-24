"use client";

import { useFailureLabel, FailureDetails } from "../task-failure";
import { memo, useState, useRef, useCallback, useContext, useEffect, useLayoutEffect, useMemo, forwardRef, type RefObject } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Virtuoso, type VirtuosoHandle, type Components } from "react-virtuoso";
import {
  Bot,
  Brain,
  CircleAlert,
  CheckCircle2,
  XCircle,
  X,
  Loader2,
  Clock,
  Copy,
  Check,
  ChevronRight,
  Filter,
  FilePen,
  FileText,
  Search,
  Terminal,
  Wrench,
  MoreHorizontal,
  ArrowDown,
  ArrowDownNarrowWide,
  ArrowLeft,
  ArrowUp,
  ArrowUpNarrowWide,
  Info,
  Coins,
  GitBranch,
} from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import { Button } from "@multica/ui/components/ui/button";
import { Dialog, DialogContent, DialogMaximize, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
} from "@multica/ui/components/ui/dropdown-menu";
import { ActorAvatar } from "../actor-avatar";
import { LiveElapsedTimer } from "../live-elapsed-timer";
import { AttributionBadge } from "../../issues/components/attribution-badge";
import { CodeReviewButton } from "../../code-review";
import { cancelReasonLabel, failureReasonLabel } from "../../agents/components/tabs/task-failure";
import { RichContent } from "../../rich-content";
import { useOptionalWorkspaceId } from "@multica/core/hooks";
import { api } from "@multica/core/api";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import { agentListOptions } from "@multica/core/workspace/queries";
import {
  useTranscriptViewStore,
  type TranscriptFilterKey,
  type TranscriptSortDirection,
} from "@multica/core/agents/stores";
import { classifyTool } from "@multica/core/agents/tool-classify";
import type { AgentTask, Agent, AgentRuntime } from "@multica/core/types/agent";
import { resolveWorkdirCopyTarget } from "@multica/core/issues";
import { runtimeDisplayName, providerDisplayName } from "@multica/core/runtimes";
import { useCustomPricingStore } from "@multica/core/runtimes/custom-pricing-store";
import { redactSecrets } from "./redact";
import {
  createLiveEndFollow,
  FOLLOW_EDGE_THRESHOLD,
  LINE_SCROLL_PX,
} from "./transcript-follow";
import type { TimelineItem } from "./build-timeline";
import {
  buildLanes,
  buildSteps,
  groupSteps,
  isCallStep,
  isGroupRow,
  rowCalls,
  shouldShowTimeline,
  toolKindTotals,
  type TraceCallStep,
  type TraceGroupRow,
  type TraceMessageStep,
  type TraceRow,
  type TraceStep,
} from "./build-steps";
import { buildRunOutcome } from "./run-outcome";
import { RunTimeline } from "./run-timeline";
import {
  base64ByteLength,
  readImageResult,
  stripInlineMarkdownSummary,
  traceEventCopyText,
  traceEventDetail,
  traceEventLabel,
  traceEventSummary,
  traceToolArgSummary,
} from "./trace-event-presenter";
import type { TraceSummaryLabels } from "./trace-event-presenter";
import {
  DiffDetailSurface,
  FileWriteSurface,
  PatchDetailSurface,
  ToolDetailSurface,
} from "./detail-surfaces";
import { languageForPath } from "./diff-highlight";
import { useLocale, useT } from "../../i18n";
import {
  formatTokens,
  formatUsd,
  summarizeTaskUsage,
} from "../../runtimes/utils";
import "../../editor/styles/code.css";
import "./task-transcript.css";

// The run surface, read in four layers: what happened (header), what it
// produced (outcome), where the time went (timeline), and the evidence (steps).
// Only one layer is expanded at a time — the inspector opens on demand rather
// than splitting the surface in two before the reader has asked anything.

interface AgentTranscriptDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: AgentTask;
  items: TimelineItem[];
  agentName: string;
  isLive?: boolean;
  /**
   * Optional content rendered between the header chips and the event list.
   * Used by autopilot run rows to surface the inbound webhook trigger
   * payload so it's visible regardless of whether the agent echoes it.
   * The dialog stays generic — slot content is the caller's concern.
   */
  headerSlot?: React.ReactNode;
  readState?: React.ReactNode;
  /** Optional step seq to select and scroll into view once items load. */
  initialSeq?: number | null;
  /** Render inline inside a parent workbench shell instead of wrapping in a Dialog. */
  embedded?: boolean;
  /** Optional back action shown in the header when rendered in embedded mode. */
  onBack?: () => void;
}

const FAILURE_OUTPUT_RE =
  /(?:^|\n)\s*(?:error:|fatal:|panic:|traceback|command failed|exit (?:status|code) [1-9]\d*|FAIL\b)/i;

const errorLikeResultCache = new WeakMap<TimelineItem, { output: string; matched: boolean }>();

/** Returns true when a step represents an error or a failed tool output. */
export function isErrorLikeStep(step: TraceStep): boolean {
  if (step.kind === "error") return true;
  if (step.kind !== "call") return false;
  const result = step.result;
  const output = result?.output;
  if (!result || !output) return false;
  const cached = errorLikeResultCache.get(result);
  if (cached && cached.output === output) return cached.matched;
  const matched = FAILURE_OUTPUT_RE.test(output.slice(0, 4000));
  errorLikeResultCache.set(result, { output, matched });
  return matched;
}

/**
 * Finds the most likely root-cause step seq for a failed run:
 * prefers the last explicit `error` step, falling back to the last call step
 * whose output looks like an error or non-zero exit.
 */
export function findRootCauseStepSeq(steps: readonly TraceStep[]): number | null {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]!;
    if (step.kind === "error") return step.seq;
  }
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]!;
    if (step.kind === "call" && isErrorLikeStep(step)) return step.seq;
  }
  return null;
}

/** Returns true when a step modifies files, runs commands, or reports an error. */
export function isChangeOrCommandStep(step: TraceStep): boolean {
  if (step.kind === "error") return true;
  if (step.kind !== "call") return false;
  const category = classifyTool(step.tool, step.call?.input);
  return category === "write" || category === "command";
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatDuration(start: string, end: string): string {
  const ms = new Date(end).getTime() - new Date(start).getTime();
  return formatElapsedMs(ms);
}

function formatElapsedMs(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${minutes}m ${secs}s`;
}

/** A step's own duration, in the compact form the right column carries. */
function formatStepDuration(ms: number): string {
  if (ms < 100) return "<0.1s";
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/** Offset from the run's start, which is what a step's position means. */
function formatOffset(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `+${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  const hours = Math.floor(minutes / 60);
  return `+${hours}:${String(minutes % 60).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatRunTime(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function timeMs(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : undefined;
}

function stepFilterKey(step: TraceStep): TranscriptFilterKey {
  return step.kind === "call" ? `tool:${step.tool}` : step.kind;
}

/** Lowercased haystack for the in-run search. Outputs are clipped: a match
 *  past 4KB of command output is not one anybody is scanning for. */
function stepHaystack(step: TraceStep): string {
  if (step.kind !== "call") return (step.item.content ?? "").toLowerCase();
  const input = step.call?.input ? JSON.stringify(step.call.input) : "";
  return `${step.tool} ${input} ${(step.result?.output ?? "").slice(0, 4000)}`.toLowerCase();
}

function StepIcon({ step, className }: { step: TraceStep; className?: string }) {
  if (!isCallStep(step)) {
    if (step.kind === "thinking") return <Brain className={className} />;
    if (step.kind === "error") return <CircleAlert className={className} />;
    return <Bot className={className} />;
  }

  // Tool names differ per provider, so the input's shape picks the glyph.
  const input = step.call?.input;
  if (input) {
    if (typeof input.command === "string") return <Terminal className={className} />;
    if (typeof input.old_string === "string" || typeof input.content === "string" || input.changes)
      return <FilePen className={className} />;
    if (typeof input.query === "string" || typeof input.pattern === "string")
      return <Search className={className} />;
    if (typeof input.file_path === "string" || typeof input.path === "string")
      return <FileText className={className} />;
  }
  return <Wrench className={className} />;
}

// ─── Run detail row (ⓘ popover) ─────────────────────────────────────────────
// One labeled fact in the diagnostic popover. When `onCopy` is given the whole
// row is a copy button (used for the workdir path).
function RunDetailRow({
  label,
  value,
  mono,
  onCopy,
  copied,
  copyTitle,
}: {
  label: string;
  value: string;
  mono?: boolean;
  onCopy?: () => void;
  copied?: boolean;
  copyTitle?: string;
}) {
  const valueClass = cn("min-w-0 select-text break-all text-foreground", mono && "font-mono");
  if (onCopy) {
    return (
      <button
        type="button"
        onClick={onCopy}
        title={copyTitle}
        className="group -mx-1 grid w-[calc(100%+0.5rem)] grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-3 rounded px-1 py-0.5 text-left transition-colors hover:bg-accent/60"
      >
        <span className="text-muted-foreground">{label}</span>
        <span className="flex min-w-0 items-start gap-1.5">
          <span className={cn(valueClass, "flex-1")}>{value}</span>
          {copied ? (
            <Check className="mt-0.5 h-3 w-3 shrink-0 text-success" />
          ) : (
            <Copy className="mt-0.5 h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 group-focus-within:opacity-100" />
          )}
        </span>
      </button>
    );
  }
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={valueClass}>{value}</span>
    </div>
  );
}

// ─── Main dialog ────────────────────────────────────────────────────────────

// Virtuoso mounts rows as direct children of its List element; carry the
// divider styling the plain list container used to provide. Defined at module
// scope — an inline `components` object would remount the list every render.
const VirtuosoList = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  function VirtuosoList(props, ref) {
    return <div ref={ref} {...props} className="divide-y" />;
  },
);
const LIST_COMPONENTS: Components<TraceRow> = { List: VirtuosoList };
const COPY_FEEDBACK_DURATION_MS = 2000;

function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, []);

  const showCopied = useCallback(() => {
    if (!mountedRef.current) return;
    setCopied(true);
    if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null;
      if (mountedRef.current) setCopied(false);
    }, COPY_FEEDBACK_DURATION_MS);
  }, []);

  return [copied, showCopied] as const;
}

type OutcomeFilter = "write" | "command" | null;

export function AgentTranscriptDialog({
  open,
  onOpenChange,
  task,
  items,
  agentName,
  isLive = false,
  headerSlot,
  readState,
  initialSeq = null,
  embedded = false,
  onBack,
}: AgentTranscriptDialogProps) {
  const workspaceId = useOptionalWorkspaceId();
  const { t } = useT("agents");
  const locale = useLocale();
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(() => new Set());
  const [query, setQuery] = useState("");
  const [focusChangesOnly, setFocusChangesOnly] = useState(false);
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>(null);
  const [followPaused, setFollowPaused] = useState(false);
  const pausedBaselineCountRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [copied, showCopied] = useCopyFeedback();
  const [copiedWorkdir, showCopiedWorkdir] = useCopyFeedback();
  const [copiedBranch, showCopiedBranch] = useCopyFeedback();
  const [agentInfo, setAgentInfo] = useState<Agent | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<AgentRuntime | null>(null);
  const workdirCopyTarget = useMemo(
    () => resolveWorkdirCopyTarget([task]),
    [task],
  );
  const sortDirection = useTranscriptViewStore((s) => s.sortDirection);
  const setSortDirection = useTranscriptViewStore((s) => s.setSortDirection);
  // Filters always persist across opens — a facet a run doesn't have simply
  // no-ops (see activeFilterKeys), so there is no reason to make persistence a
  // user-facing toggle.
  const selectedFilterKeys = useTranscriptViewStore((s) => s.selectedFilterKeys);
  const toggleFilterKey = useTranscriptViewStore((s) => s.toggleFilterKey);
  const clearFilters = useTranscriptViewStore((s) => s.clearFilterKeys);
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  // Newest-first live follow (#5921): all latch decisions live in the pure
  // controller (see transcript-follow.ts for the model); this component only
  // wires DOM events to it. A stable instance, never re-rendered by scroll
  // traffic.
  const followCtl = useMemo(() => createLiveEndFollow(), []);
  const detachScrollerRef = useRef<(() => void) | null>(null);

  const handleScrollerRef = useCallback(
    (el: HTMLElement | Window | null) => {
      detachScrollerRef.current?.();
      detachScrollerRef.current = null;
      if (!(el instanceof HTMLElement)) return;
      let inputFrame: number | null = null;
      const stageInput = (delta: number) => {
        followCtl.input(delta);
        if (inputFrame !== null) cancelAnimationFrame(inputFrame);
        inputFrame = requestAnimationFrame(() => {
          inputFrame = null;
          followCtl.endInputFrame();
        });
      };
      const onWheel = (e: WheelEvent) => {
        const scale =
          e.deltaMode === 1 ? LINE_SCROLL_PX : e.deltaMode === 2 ? el.clientHeight : 1;
        stageInput(e.deltaY * scale);
      };
      let touchId: number | null = null;
      let lastTouchY: number | null = null;
      const trackedTouch = (touches: TouchList) =>
        Array.from(touches).find((touch) => touch.identifier === touchId);
      const onTouchStart = (e: TouchEvent) => {
        if (touchId !== null) return;
        const touch = e.changedTouches[0] ?? e.touches[0];
        if (!touch) return;
        touchId = touch.identifier;
        lastTouchY = touch.clientY;
        followCtl.touchStart();
      };
      const onTouchMove = (e: TouchEvent) => {
        const touch = trackedTouch(e.touches);
        if (!touch) return;
        // Finger moving up scrolls the content down (away from the live end).
        if (lastTouchY !== null) stageInput(lastTouchY - touch.clientY);
        lastTouchY = touch.clientY;
      };
      const onTouchEnd = (e: TouchEvent) => {
        if (touchId === null || trackedTouch(e.touches)) return;
        touchId = null;
        lastTouchY = null;
        followCtl.touchEnd();
      };
      const onKeyDown = (e: KeyboardEvent) => {
        // Only keys aimed at the scroller itself; Space/arrows bubbling from
        // row controls are not scroll intent.
        if (e.target !== el) return;
        if (e.key === "ArrowDown") stageInput(LINE_SCROLL_PX);
        else if (e.key === "ArrowUp") stageInput(-LINE_SCROLL_PX);
        else if (e.key === "PageDown") stageInput(el.clientHeight);
        // Shift+Space pages up — toward this list's live end.
        else if (e.key === " ") stageInput(e.shiftKey ? -el.clientHeight : el.clientHeight);
        else if (e.key === "PageUp") stageInput(-el.clientHeight);
        else if (e.key === "End") followCtl.disengage();
      };
      // Scrollbar drags hit the scroller element itself; clicks on row
      // content hit children (tracked too — enforcement must not fight text
      // selection autoscroll while the button is held).
      const onPointerDown = (e: MouseEvent) => {
        followCtl.pointerDown(e.target === el);
      };
      const onPointerUp = () => {
        followCtl.pointerUp();
      };
      const onScroll = () => {
        // Enforce the follow here, on the scroll event itself: Virtuoso's
        // prepend compensation lands after React effects, so an effect-timed
        // snap alone stays one flush behind. NOTE: this direct write staying
        // ahead of Virtuoso's own state relies on react-virtuoso registering
        // its scroll listener after calling scrollerRef (true in 4.18.7); if
        // that inverts, route the write through virtuosoRef.scrollTo instead.
        if (followCtl.onScroll(el.scrollTop)) el.scrollTop = 0;
      };
      el.addEventListener("wheel", onWheel, { passive: true });
      el.addEventListener("touchstart", onTouchStart, { passive: true });
      el.addEventListener("touchmove", onTouchMove, { passive: true });
      el.addEventListener("touchend", onTouchEnd, { passive: true });
      el.addEventListener("touchcancel", onTouchEnd, { passive: true });
      el.addEventListener("keydown", onKeyDown);
      el.addEventListener("mousedown", onPointerDown);
      window.addEventListener("mouseup", onPointerUp, { capture: true });
      el.addEventListener("scroll", onScroll, { passive: true });
      detachScrollerRef.current = () => {
        if (inputFrame !== null) cancelAnimationFrame(inputFrame);
        followCtl.endInputFrame();
        el.removeEventListener("wheel", onWheel);
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("touchend", onTouchEnd);
        el.removeEventListener("touchcancel", onTouchEnd);
        el.removeEventListener("keydown", onKeyDown);
        el.removeEventListener("mousedown", onPointerDown);
        window.removeEventListener("mouseup", onPointerUp, { capture: true });
        el.removeEventListener("scroll", onScroll);
        // The scroller can detach mid-drag (listEpoch remount); a stuck
        // held-mouse flag would suppress enforcement forever.
        followCtl.pointerUp();
        followCtl.touchEnd();
      };
    },
    [followCtl],
  );

  useEffect(() => () => detachScrollerRef.current?.(), []);

  // A different run is a different reading position: drop the selection and
  // any group the reader had opened.
  useEffect(() => {
    setSelectedSeq(null);
    setExpandedGroups(new Set());
    setOutcomeFilter(null);
    setFollowPaused(false);
    pausedBaselineCountRef.current = 0;
  }, [task.id]);

  const handleToggleFocusChanges = useCallback(() => {
    setFocusChangesOnly((prev) => {
      const next = !prev;
      if (next) setOutcomeFilter(null);
      return next;
    });
  }, []);

  const handleToggleOutcomeFilter = useCallback((kind: "write" | "command") => {
    setFocusChangesOnly(false);
    setOutcomeFilter((prev) => (prev === kind ? null : kind));
  }, []);

  // ── Derived model ────────────────────────────────────────────────────────

  // One step per tool call, with its result folded in — see build-steps.ts for
  // why the pairing is positional.
  const steps = useMemo(() => buildSteps(items), [items]);

  // A facet reads as what its rows look like: the glyph the rows carry, and the
  // name the rows print. The first step of a kind stands in for the glyph. The
  // `tool:` prefix stays in the key (it is what gets persisted) but never
  // reaches the menu — the rows say `Bash`, so the facet says `Bash` too.
  const filterOptions = useMemo(() => {
    const options = new Map<string, { label: string; step: TraceStep }>();
    for (const step of steps) {
      const key = stepFilterKey(step);
      if (options.has(key)) continue;
      options.set(key, {
        label:
          step.kind === "call"
            ? step.tool || t(($) => $.transcript.kind_tool)
            : step.kind === "thinking"
              ? t(($) => $.transcript.kind_thinking)
              : step.kind === "text"
                ? t(($) => $.transcript.kind_agent)
                : step.kind === "error"
                  ? t(($) => $.transcript.kind_error)
                  : traceEventLabel({ type: step.item.type, tool: step.item.tool }),
        step,
      });
    }
    return Array.from(options.entries()).sort((a, b) => a[1].label.localeCompare(b[1].label));
  }, [steps, t]);

  const filterOptionKeys = useMemo(
    () => new Set(filterOptions.map(([value]) => value)),
    [filterOptions],
  );

  const activeFilterKeys = useMemo(
    () => selectedFilterKeys.filter((key) => filterOptionKeys.has(key)),
    [selectedFilterKeys, filterOptionKeys],
  );

  const activeFilterSet = useMemo(() => new Set(activeFilterKeys), [activeFilterKeys]);

  const trimmedQuery = query.trim().toLowerCase();
  const hasActiveNarrowing =
    activeFilterSet.size > 0 ||
    trimmedQuery.length > 0 ||
    focusChangesOnly ||
    outcomeFilter !== null;

  const filteredSteps = useMemo(() => {
    if (!hasActiveNarrowing) {
      return steps;
    }
    return steps.filter((step) => {
      if (focusChangesOnly && !isChangeOrCommandStep(step)) return false;
      if (outcomeFilter !== null) {
        if (step.kind !== "call") return false;
        if (classifyTool(step.tool, step.call?.input) !== outcomeFilter) return false;
      }
      if (activeFilterSet.size > 0 && !activeFilterSet.has(stepFilterKey(step))) return false;
      if (trimmedQuery.length > 0 && !stepHaystack(step).includes(trimmedQuery)) return false;
      return true;
    });
  }, [steps, hasActiveNarrowing, activeFilterSet, trimmedQuery, focusChangesOnly, outcomeFilter]);

  // Grouping runs on what the reader is looking at: filtering breaks adjacency,
  // and a group that spans a hidden step would be a lie about what ran.
  const rows = useMemo(() => groupSteps(filteredSteps), [filteredSteps]);

  // Apply user-chosen sort direction. Reverse is a pure presentation concern —
  // the underlying steps (and their seq numbers) are untouched.
  const displayRows = useMemo(
    () => (sortDirection === "newest_first" ? [...rows].reverse() : rows),
    [rows, sortDirection],
  );

  const runStart = task.started_at ?? task.dispatched_at ?? steps[0]?.startedAt;
  const runStartMs = timeMs(runStart);
  const lastStamp = useMemo(() => {
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i]!;
      const stamp = step.kind === "call" ? (step.endedAt ?? step.startedAt) : step.startedAt;
      if (stamp) return stamp;
    }
    return undefined;
  }, [steps]);
  const runEnd = task.completed_at ?? lastStamp;

  const lanes = useMemo(() => buildLanes(steps, runStart, runEnd), [steps, runStart, runEnd]);
  // A short run's timeline says less than the durations already on each row,
  // so it does not render at all.
  const showTimeline = shouldShowTimeline(steps, lanes);
  const toolKinds = useMemo(() => toolKindTotals(steps), [steps]);
  const outcome = useMemo(() => buildRunOutcome(steps), [steps]);

  const selectedStep = useMemo(() => {
    if (selectedSeq === null) return null;
    return steps.find((step) => step.seq === selectedSeq) ?? null;
  }, [steps, selectedSeq]);

  const selectedOffsetMs =
    selectedStep && runStartMs !== undefined
      ? Math.max(0, (timeMs(selectedStep.startedAt) ?? runStartMs) - runStartMs)
      : undefined;

  // Keyed on the run having produced nothing at all, not on the filtered view
  // being empty — a filter that hides every step is not a runtime limitation.
  const isAntigravityLiveEmpty =
    isLive && steps.length === 0 && runtimeInfo?.provider === "antigravity";

  // Newest-first shows live events as PREPENDS, and Virtuoso items opt out of
  // native scroll anchoring (`overflow-anchor: none`), so without compensation
  // every 500ms flush shifts the reading position. Virtuoso's contract: a
  // decrease of firstItemIndex by N anchors the viewport across an N-item
  // prepend, and the value must never increase within an instance — counting
  // down from a large base satisfies that while the list only grows. Sort,
  // filter, or task changes can shrink the list, so `listEpoch` remounts the
  // instance (fresh at top) instead of letting firstItemIndex climb.
  const firstItemIndex =
    sortDirection === "newest_first" ? 1_000_000 - displayRows.length : 0;
  const listEpoch = `${task.id}:${sortDirection}:${activeFilterKeys.join(",")}:${trimmedQuery}:${focusChangesOnly ? "1" : "0"}:${outcomeFilter ?? ""}`;

  const handleSortDirectionChange = useCallback(
    (dir: TranscriptSortDirection) => {
      if (dir === sortDirection) return;
      setSortDirection(dir);
      virtuosoRef.current?.scrollTo({ top: 0 });
    },
    [sortDirection, setSortDirection],
  );

  useLayoutEffect(() => {
    followCtl.setActive(isLive && sortDirection === "newest_first");
  }, [followCtl, isLive, sortDirection]);

  // A new list instance (task/sort/filter change) mounts at its live end with
  // the follow engaged — the same contract as first open.
  useLayoutEffect(() => {
    followCtl.reset();
    setFollowPaused(false);
    pausedBaselineCountRef.current = 0;
  }, [followCtl, listEpoch]);

  // Live follow for newest-first (#5921): while the latch is engaged, every
  // flush snaps back to the newest row — prepend anchoring would otherwise
  // hold the viewport on the previous first row. Instant (not smooth): a
  // smooth animation spans multiple flushes and its in-flight position reads
  // as user displacement. The scroll-event enforcement in handleScrollerRef
  // is the authoritative pin; this effect just shortens the first-paint gap.
  const displayCount = displayRows.length;
  useLayoutEffect(() => {
    if (!followCtl.isFollowing()) return;
    virtuosoRef.current?.scrollToIndex({ index: 0, align: "start", behavior: "auto" });
  }, [followCtl, displayCount]);

  const optionalQueryClient = useContext(QueryClientContext);

  // Resolve agent and runtime metadata from React Query caches first to avoid
  // redundant naked API fetches every time the transcript opens.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const cachedAgents =
      optionalQueryClient && workspaceId
        ? optionalQueryClient.getQueryData<Agent[]>(agentListOptions(workspaceId).queryKey)
        : undefined;
    const cachedAgent = task.agent_id
      ? cachedAgents?.find((a) => a.id === task.agent_id)
      : undefined;

    if (cachedAgent) {
      setAgentInfo(cachedAgent);
    } else if (task.agent_id) {
      api.getAgent(task.agent_id, { workspaceId }).then((agent) => {
        if (!cancelled) setAgentInfo(agent);
      }).catch(() => {});
    }

    const cachedRuntimes =
      optionalQueryClient && workspaceId
        ? optionalQueryClient.getQueryData<AgentRuntime[]>(runtimeListOptions(workspaceId).queryKey)
        : undefined;
    const cachedRuntime = task.runtime_id
      ? cachedRuntimes?.find((r) => r.id === task.runtime_id)
      : undefined;

    if (cachedRuntime) {
      setRuntimeInfo(cachedRuntime);
    } else if (task.runtime_id) {
      api.listRuntimes(undefined, undefined, { workspaceId }).then((runtimes) => {
        if (cancelled) return;
        const rt = runtimes.find((r) => r.id === task.runtime_id);
        if (rt) setRuntimeInfo(rt);
      }).catch(() => {});
    }

    return () => { cancelled = true; };
  }, [open, optionalQueryClient, task.agent_id, task.runtime_id, workspaceId]);

  // Elapsed time for live runs is rendered directly by the leaf
  // <LiveElapsedTimer /> so the dialog tree never re-renders every second.

  const scrollToStep = useCallback(
    (seq: number) => {
      const index = displayRows.findIndex((row) => row.seq === seq || rowCalls(row).some((c) => c.seq === seq));
      if (index < 0) return;
      // Explicit navigation away from the live end unlatches the newest-first
      // follow — otherwise the scroll-event enforcement would pin the viewport
      // straight back to the top. Scrolling back re-engages it as usual.
      if (index > 0) followCtl.disengage();
      virtuosoRef.current?.scrollToIndex({ index, align: "center", behavior: "smooth" });
    },
    [displayRows, followCtl],
  );

  // One-shot jump when opened from a step deep-link (e.g. live trace drill-down).
  const appliedInitialSeqRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || initialSeq === null) {
      appliedInitialSeqRef.current = null;
      return;
    }
    const key = `${task.id}:${initialSeq}`;
    if (appliedInitialSeqRef.current === key) return;
    const match = steps.find((step) => step.seq === initialSeq);
    if (!match) return;
    appliedInitialSeqRef.current = key;
    const enclosingGroup = displayRows.find(
      (row) => isGroupRow(row) && row.steps.some((step) => step.seq === initialSeq),
    );
    if (enclosingGroup && isGroupRow(enclosingGroup)) {
      setExpandedGroups((prev) => {
        if (prev.has(enclosingGroup.seq)) return prev;
        const next = new Set(prev);
        next.add(enclosingGroup.seq);
        return next;
      });
    }
    setSelectedSeq(initialSeq);
    requestAnimationFrame(() => scrollToStep(initialSeq));
  }, [open, initialSeq, task.id, steps, displayRows, scrollToStep]);

  // Auto-focus the most likely root-cause step when opening a failed run
  // without an explicit initialSeq deep-link.
  const autoFocusedFailureRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || task.status !== "failed" || initialSeq !== null) {
      if (!open) autoFocusedFailureRef.current = null;
      return;
    }
    if (autoFocusedFailureRef.current === task.id) return;
    const rootSeq = findRootCauseStepSeq(steps);
    if (rootSeq === null) return;
    autoFocusedFailureRef.current = task.id;
    const enclosingGroup = displayRows.find(
      (row) => isGroupRow(row) && row.steps.some((step) => step.seq === rootSeq),
    );
    if (enclosingGroup && isGroupRow(enclosingGroup)) {
      setExpandedGroups((prev) => {
        if (prev.has(enclosingGroup.seq)) return prev;
        const next = new Set(prev);
        next.add(enclosingGroup.seq);
        return next;
      });
    }
    setSelectedSeq((prev) => prev ?? rootSeq);
    requestAnimationFrame(() => scrollToStep(rootSeq));
  }, [open, task.id, task.status, initialSeq, steps, displayRows, scrollToStep]);

  // Flat navigable step sequence matching the visible display order (for j/k/e).
  const navigableSteps = useMemo(() => {
    const list: TraceStep[] = [];
    for (const row of displayRows) {
      if (isGroupRow(row)) {
        for (const s of row.steps) list.push(s);
      } else if (row.kind !== "text") {
        list.push(row);
      }
    }
    return list;
  }, [displayRows]);

  const errorStepSeqs = useMemo(
    () => navigableSteps.filter(isErrorLikeStep).map((s) => s.seq),
    [navigableSteps],
  );

  const selectAndRevealSeq = useCallback(
    (seq: number) => {
      const enclosingGroup = displayRows.find(
        (row) => isGroupRow(row) && row.steps.some((step) => step.seq === seq),
      );
      if (enclosingGroup && isGroupRow(enclosingGroup)) {
        setExpandedGroups((prev) => {
          if (prev.has(enclosingGroup.seq)) return prev;
          const next = new Set(prev);
          next.add(enclosingGroup.seq);
          return next;
        });
      }
      setSelectedSeq(seq);
      scrollToStep(seq);
    },
    [displayRows, scrollToStep],
  );

  // Developer keyboard navigation: j/k step navigation, e next error, / search,
  // f toggle changes & commands only, Esc closes inspector before dialog.
  // Scoped to this transcript surface so nested menus/popovers/dialogs and
  // adjacent panes in embedded mode are never hijacked (WCAG 2.1.4).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const rawTarget = e.target;
      const targetEl = rawTarget instanceof Element ? rawTarget : null;
      const activeEl = document.activeElement instanceof Element ? document.activeElement : null;

      // Never intercept keys directed at an open menu, listbox, or menubar.
      if (
        targetEl?.closest('[role="menu"], [role="listbox"], [role="menubar"]') ||
        activeEl?.closest('[role="menu"], [role="listbox"], [role="menubar"]')
      ) {
        return;
      }

      const container = containerRef.current;
      // In modal dialog mode Base UI focuses the `[role="dialog"]` popup element
      // that wraps `containerRef`, so scope to that dialog root rather than only
      // its inner flex child.
      const rootEl = embedded
        ? container
        : (container?.closest('[role="dialog"]') ?? container);
      const insideRoot =
        rawTarget instanceof Node && rootEl !== null && rootEl.contains(rawTarget);
      if (embedded) {
        if (!insideRoot) return;
      } else if (!insideRoot) {
        // In modal dialog mode, allow top-level window/body events only when this
        // dialog is the topmost open dialog and focus is not inside an external
        // popover/portal.
        const isTopLevelTarget =
          rawTarget === e.currentTarget ||
          rawTarget === window ||
          rawTarget === document.defaultView ||
          rawTarget === document ||
          rawTarget === document.body ||
          rawTarget === document.documentElement;
        if (!isTopLevelTarget) return;
        const openDialogs = document.querySelectorAll('[role="dialog"]');
        if (openDialogs.length > 0 && openDialogs[openDialogs.length - 1] !== rootEl) return;
        if (
          activeEl &&
          activeEl !== document.body &&
          activeEl !== document.documentElement &&
          rootEl &&
          !rootEl.contains(activeEl)
        ) {
          return;
        }
      }

      const target = rawTarget as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        if (target === searchInputRef.current) {
          e.preventDefault();
          e.stopPropagation();
          searchInputRef.current?.blur();
          return;
        }
        if (selectedSeq !== null) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedSeq(null);
        }
        return;
      }

      if (isEditable) return;

      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === "f") {
        e.preventDefault();
        handleToggleFocusChanges();
        return;
      }

      if (e.key === "j" || e.key === "k") {
        if (navigableSteps.length === 0) return;
        e.preventDefault();
        const currentIdx =
          selectedSeq === null
            ? -1
            : navigableSteps.findIndex((s) => s.seq === selectedSeq);
        const nextIdx =
          e.key === "j"
            ? currentIdx < 0
              ? 0
              : Math.min(navigableSteps.length - 1, currentIdx + 1)
            : currentIdx < 0
              ? navigableSteps.length - 1
              : Math.max(0, currentIdx - 1);
        const nextStep = navigableSteps[nextIdx];
        if (nextStep) selectAndRevealSeq(nextStep.seq);
        return;
      }

      if (e.key === "e") {
        if (errorStepSeqs.length === 0) return;
        e.preventDefault();
        const currentErrIdx =
          selectedSeq === null ? -1 : errorStepSeqs.indexOf(selectedSeq);
        const nextErrSeq =
          errorStepSeqs[(currentErrIdx + 1) % errorStepSeqs.length];
        if (nextErrSeq !== undefined) selectAndRevealSeq(nextErrSeq);
      }
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [
    open,
    embedded,
    selectedSeq,
    navigableSteps,
    errorStepSeqs,
    selectAndRevealSeq,
    handleToggleFocusChanges,
  ]);

  const handleLiveEdgeChange = useCallback(
    (atLiveEdge: boolean) => {
      if (!isLive) {
        setFollowPaused(false);
        return;
      }
      setFollowPaused((wasPaused) => {
        if (atLiveEdge) {
          pausedBaselineCountRef.current = 0;
          return false;
        }
        if (!wasPaused) {
          pausedBaselineCountRef.current = steps.length;
        }
        return true;
      });
    },
    [isLive, steps.length],
  );

  const handleJumpToLatest = useCallback(() => {
    setFollowPaused(false);
    pausedBaselineCountRef.current = 0;
    if (sortDirection === "newest_first") {
      followCtl.reset();
      virtuosoRef.current?.scrollToIndex({ index: 0, align: "start", behavior: "auto" });
    } else {
      virtuosoRef.current?.scrollToIndex({ index: "LAST", align: "end", behavior: "auto" });
    }
  }, [followCtl, sortDirection]);

  const missedLiveCount = followPaused
    ? Math.max(0, steps.length - pausedBaselineCountRef.current)
    : 0;

  // Clicking the timeline lands on the first step at or after that offset,
  // expanding any collapsed group that encloses it.
  const handleSeek = useCallback(
    (offsetMs: number) => {
      if (runStartMs === undefined) return;
      const target = runStartMs + offsetMs;
      let best: TraceStep | null = null;
      for (const step of steps) {
        const at = timeMs(step.startedAt);
        if (at === undefined || at < target) continue;
        if (!best || at < (timeMs(best.startedAt) ?? Infinity)) best = step;
      }
      if (!best) return;
      selectAndRevealSeq(best.seq);
    },
    [steps, runStartMs, selectAndRevealSeq],
  );

  const handleCopyWorkdir = useCallback(() => {
    if (!workdirCopyTarget) return;
    void copyText(workdirCopyTarget.path).then((ok) => {
      if (!ok) return;
      showCopiedWorkdir();
    });
  }, [workdirCopyTarget, showCopiedWorkdir]);

  // Worktree-mode runs deliver a branch instead of edits in the working copy,
  // so copying the name is the fastest path to `git diff <branch>`.
  const handleCopyBranch = useCallback(() => {
    if (!task.branch_name) return;
    void copyText(task.branch_name).then((ok) => {
      if (!ok) return;
      showCopiedBranch();
    });
  }, [task.branch_name, showCopiedBranch]);

  const handleCopyAll = useCallback(() => {
    // Copy the full body of each event (not the truncated row summary), with
    // the same secret redaction the detail view applies. A step copies as its
    // call followed by its result, which is the order it happened in.
    const events: TimelineItem[] = [];
    for (const row of displayRows) {
      if (row.kind === "group") {
        for (const call of row.steps) {
          if (call.call) events.push(call.call);
          if (call.result) events.push(call.result);
        }
        continue;
      }
      if (row.kind === "call") {
        if (row.call) events.push(row.call);
        if (row.result) events.push(row.result);
        continue;
      }
      events.push(row.item);
    }
    const text = events.map((event) => redactSecrets(traceEventCopyText(event))).join("\n\n");
    void copyText(text).then((ok) => {
      if (!ok) return;
      showCopied();
    });
  }, [displayRows, showCopied]);

  const handleToggleGroup = useCallback((seq: number) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  }, []);

  const liveStartRef = task.started_at ?? task.dispatched_at ?? undefined;
  const staticDuration =
    task.started_at && task.completed_at
      ? formatDuration(task.started_at, task.completed_at)
      : null;

  const copyTranscriptLabel = copied
    ? t(($) => $.transcript.copied)
    : hasActiveNarrowing
      ? t(($) => $.transcript.copy_filtered)
      : t(($) => $.transcript.copy_all);

  // Status badge — full state machine, so queued/dispatched/cancelled render as
  // proper labels instead of raw enum text.
  const effectiveStatus = isLive ? "running" : task.status;
  const statusBadge = (() => {
    const base = "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-caption font-medium";
    switch (effectiveStatus) {
      case "running":
        return (
          <span className={cn(base, "bg-info/15 text-info-foreground")}>
            <Loader2 className="h-3 w-3 animate-spin" />
            {t(($) => $.transcript.status_running)}
          </span>
        );
      case "completed":
        return (
          <span className={cn(base, "bg-success/15 text-success-foreground")}>
            <CheckCircle2 className="h-3 w-3" />
            {t(($) => $.transcript.status_completed)}
          </span>
        );
      case "failed":
        return (
          <span className={cn(base, "bg-destructive/15 text-destructive-foreground")}>
            <XCircle className="h-3 w-3" />
            {t(($) => $.transcript.status_failed)}
          </span>
        );
      case "cancelled":
        return (
          <span className={cn(base, "bg-muted text-muted-foreground")}>
            <XCircle className="h-3 w-3" />
            {t(($) => $.transcript.status_cancelled)}
          </span>
        );
      case "queued":
        return (
          <span className={cn(base, "bg-muted text-muted-foreground")}>
            {t(($) => $.transcript.status_queued)}
          </span>
        );
      case "dispatched":
        return (
          <span className={cn(base, "bg-info/15 text-info-foreground")}>
            {t(($) => $.transcript.status_dispatched)}
          </span>
        );
      case "waiting_local_directory":
        return (
          <span className={cn(base, "bg-muted text-muted-foreground")}>
            {t(($) => $.transcript.status_waiting)}
          </span>
        );
      default:
        return (
          <span className={cn(base, "bg-muted text-muted-foreground capitalize")}>
            {task.status}
          </span>
        );
    }
  })();

  // Trigger source: one word answering "why does this run exist" — more useful
  // up front than the runtime/provider diagnostics, which live in the ⓘ popover.
  const triggerLabel = task.parent_task_id
    ? t(($) => $.transcript.trigger_retry)
    : task.kind === "comment" || task.trigger_comment_id
      ? t(($) => $.transcript.trigger_comment)
      : task.kind === "autopilot" || task.autopilot_run_id
        ? t(($) => $.transcript.trigger_autopilot)
        : task.kind === "chat" || task.chat_session_id
          ? t(($) => $.transcript.trigger_chat)
          : task.kind === "quick_create"
            ? t(($) => $.transcript.trigger_quick_create)
            : task.kind === "direct" || task.handoff_note
              ? t(($) => $.transcript.trigger_direct)
              : t(($) => $.transcript.trigger_initial);

  // Diagnostic detail for the ⓘ popover: everything a reader needs only when
  // debugging this specific run, kept off the always-visible surface.
  const providerLabel = runtimeInfo?.provider ? transcriptProviderLabel(runtimeInfo.provider) : null;
  const createdLabel = task.created_at ? formatRunTime(task.created_at, locale) : null;
  const startedLabel = task.started_at ? formatRunTime(task.started_at, locale) : null;
  const completedLabel = task.completed_at ? formatRunTime(task.completed_at, locale) : null;
  const hasTriggeredBy = !!task.attribution?.initiator;
  // This run's own spend. Present on transcripts opened from the issue
  // execution log (the endpoint that hydrates usage); absent elsewhere, where
  // the chip and the usage rows below simply don't render.
  //
  // `summarizeTaskUsage` prices through the custom-rate store, which it reads
  // imperatively — subscribing here is what makes a saved rate change reach
  // this figure, same as on the other usage surfaces.
  useCustomPricingStore((s) => s.pricings);
  const usage = summarizeTaskUsage(task.usage);
  // Two separate things, deliberately not one string (#7411):
  //   • `reasonLabel` — the localized reason, derived from the stable
  //     `failure_reason` enum. This is the user-facing explanation.
  //   • `task.error` — the raw diagnostic the server/daemon persisted, in
  //     English, for classification and logs. Kept readable (it is how you
  //     find "which worktree holds my preserved work" and "which machine
  //     needs upgrading") but labelled as a technical detail rather than
  //     presented as the reason, and never merged into the localized text.
  const diagnosticLabel = useFailureLabel(task.failure_diagnostic_summary, task.failure_reason);
  const reasonLabel =
    task.status === "failed"
      ? (task.failure_diagnostic_summary || task.failure_reason === "agent_error.model_not_found_or_unavailable" ? diagnosticLabel : failureReasonLabel(task.failure_reason, t))
      : cancelReasonLabel(task, t);
  const hasRunDetails =
    !!runtimeInfo ||
    !!workdirCopyTarget?.relativePath ||
    !!task.branch_name ||
    !!reasonLabel ||
    !!task.error ||
    !!createdLabel ||
    !!startedLabel ||
    !!completedLabel ||
    !!usage;

  const surfaceContent = (
    <>
        {/* ── Header: outcome, identity, spend ─────────────────────────
            Everything a viewer needs BEFORE reading: how it ended, who ran
            it, why it exists, how long it took and what it cost. Diagnostics
            stay in the ⓘ popover. */}
        <div className="border-b px-4 py-3 shrink-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 sm:flex-nowrap">
            {embedded && onBack && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onBack}
                className="-ml-1.5 h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{t(($) => $.transcript.back_to_workbench)}</span>
              </Button>
            )}
            {statusBadge}
            {/* Primary identity: the agent that ran this. It is the one
                foreground entity — avatar + medium weight. */}
            <div className="flex min-w-0 items-center gap-2">
              {task.agent_id ? (
                <ActorAvatar actorType="agent" actorId={task.agent_id} size="sm" enableHoverCard />
              ) : (
                <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-info/10 text-info">
                  <Bot className="h-3 w-3" />
                </div>
              )}
              <span className="truncate font-medium text-body">
                {agentName || agentInfo?.name || ""}
              </span>
            </div>
            {/* Provenance, one muted secondary unit set apart from the agent:
                who triggered the run and how — reads as "<person> · <how>",
                not three peer entities. The person's avatar is dropped here so
                two same-size faces don't read as two agents. */}
            <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted-foreground sm:order-none sm:basis-auto sm:flex-1 sm:flex-nowrap sm:overflow-hidden">
              {hasTriggeredBy && (
                <>
                  <AttributionBadge
                    attribution={task.attribution}
                    variant="inline"
                    hideAvatar
                    className="min-w-0"
                  />
                  <FactDot />
                </>
              )}
              <span className="shrink-0">{triggerLabel}</span>
              {staticDuration ? (
                <>
                  <FactDot />
                  <span className="shrink-0 tabular-nums">
                    {t(($) => $.transcript.fact_took, { duration: staticDuration })}
                  </span>
                </>
              ) : isLive && liveStartRef ? (
                <>
                  <FactDot />
                  <LiveElapsedTimer
                    startedAt={liveStartRef}
                    active
                    className="shrink-0 tabular-nums"
                  />
                </>
              ) : null}
            </div>

            {/* What this run cost, in the header of the run you are reading —
                so "why was this one expensive" is answerable without going
                back to the list. The split lives one click away in the ⓘ
                popover. */}
            {usage && (
              <span
                className="flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-micro tabular-nums"
                title={t(($) => $.transcript.usage_chip_title)}
              >
                <Coins aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                <span className="font-medium">{formatTokens(usage.tokens)}</span>
                <span className="text-faint-foreground">·</span>
                <span className="text-muted-foreground">{formatUsd(usage.cost)}</span>
              </span>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:ml-0">
              <CodeReviewButton task={task} compact className="mr-1" />
              {hasRunDetails && (
                <Popover>
                  <PopoverTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t(($) => $.transcript.run_info)}
                        title={t(($) => $.transcript.run_info)}
                        className="text-muted-foreground pointer-coarse:size-11"
                      />
                    }
                  >
                    <Info className="h-3.5 w-3.5" />
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] p-3">
                    <div className="mb-2 text-caption font-medium text-foreground">
                      {t(($) => $.transcript.run_info)}
                    </div>
                    <div className="space-y-1 text-caption">
                      {runtimeInfo && (
                        <RunDetailRow
                          label={t(($) => $.transcript.details_runtime)}
                          value={runtimeDisplayName(runtimeInfo)}
                        />
                      )}
                      {providerLabel && (
                        <RunDetailRow label={t(($) => $.transcript.details_provider)} value={providerLabel} />
                      )}
                      {runtimeInfo && (
                        <RunDetailRow label={t(($) => $.transcript.details_mode)} value={runtimeInfo.runtime_mode} />
                      )}
                      {workdirCopyTarget?.relativePath && (
                        <RunDetailRow
                          label={
                            workdirCopyTarget.source ===
                            "durable_project_directory"
                              ? t(
                                  ($) =>
                                    $.transcript.details_project_directory,
                                )
                              : t(($) => $.transcript.details_workdir)
                          }
                          value={workdirCopyTarget.relativePath}
                          mono
                          onCopy={handleCopyWorkdir}
                          copied={copiedWorkdir}
                          copyTitle={
                            workdirCopyTarget.source ===
                            "durable_project_directory"
                              ? t(
                                  ($) =>
                                    $.transcript.copy_project_directory,
                                )
                              : t(($) => $.transcript.copy_workdir)
                          }
                        />
                      )}
                      {task.branch_name && (
                        <RunDetailRow
                          label={t(($) => $.transcript.details_branch)}
                          value={task.branch_name}
                          mono
                          onCopy={handleCopyBranch}
                          copied={copiedBranch}
                          copyTitle={t(($) => $.transcript.copy_branch)}
                        />
                      )}
                      {/* The localized reason, from the stable
                          `failure_reason` enum — this is the explanation, and
                          it reads in the user's language. */}
                      {reasonLabel && (
                        <RunDetailRow
                          label={t(($) => $.transcript.details_reason)}
                          value={reasonLabel}
                        />
                      )}
                      {createdLabel && (
                        <RunDetailRow label={t(($) => $.transcript.details_created)} value={createdLabel} />
                      )}
                      {startedLabel && (
                        <RunDetailRow label={t(($) => $.transcript.details_started)} value={startedLabel} />
                      )}
                      {completedLabel && (
                        <RunDetailRow label={t(($) => $.transcript.details_completed)} value={completedLabel} />
                      )}
                      {/* The raw persisted diagnostic, last and behind its own
                          divider. It is English prose written by the server
                          and daemon for logs and classification, so it is
                          labelled "Technical details" — a translated heading
                          over untranslated content — rather than shown as the
                          run's reason (#7411). Still the place where "which
                          worktree holds my preserved work" is readable. */}
                      {task.error && (
                        <>
                          <div className="my-2 h-px bg-border" />
                          <RunDetailRow
                            label={t(($) => $.transcript.details_diagnostics)}
                            value={task.error}
                            mono
                          />
                        </>
                      )}
                      {usage && (
                        <>
                          <div className="my-2 h-px bg-border" />
                          <RunDetailRow
                            label={t(($) => $.transcript.details_input)}
                            value={formatTokens(usage.input)}
                          />
                          <RunDetailRow
                            label={t(($) => $.transcript.details_output)}
                            value={formatTokens(usage.output)}
                          />
                          {usage.cacheRead > 0 && (
                            <RunDetailRow
                              label={t(($) => $.transcript.details_cache_read)}
                              value={formatTokens(usage.cacheRead)}
                            />
                          )}
                          {usage.cacheWrite > 0 && (
                            <RunDetailRow
                              label={t(($) => $.transcript.details_cache_write)}
                              value={formatTokens(usage.cacheWrite)}
                            />
                          )}
                          <RunDetailRow
                            label={t(($) => $.transcript.details_cost)}
                            value={formatUsd(usage.cost)}
                          />
                        </>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
              {!embedded && <DialogMaximize />}
              {!embedded && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onOpenChange(false)}
                  aria-label={t(($) => $.transcript.close)}
                  className="text-muted-foreground pointer-coarse:size-11"
                >
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </div>

        {/* ── What the run produced ──────────────────────────────────── */}
        <RunOutcomeRow
          outcome={outcome}
          branch={task.branch_name}
          outcomeFilter={outcomeFilter}
          onToggleFilter={handleToggleOutcomeFilter}
        />

        {task.status === "failed" && <div className="shrink-0 px-4 py-2"><FailureDetails taskId={task.id} summary={task.failure_diagnostic_summary} legacyReason={task.failure_reason} /></div>}

        {task.status === "cancelled" && reasonLabel && (
          <div
            role="status"
            className="flex shrink-0 items-center gap-2 border-b bg-muted/30 px-4 py-1.5 text-caption text-muted-foreground"
          >
            <XCircle aria-hidden className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 truncate">{reasonLabel}</span>
          </div>
        )}

        {/* ── Where the time went ────────────────────────────────────── */}
        {showTimeline && lanes && (
          <RunTimeline
            lanes={lanes}
            toolKinds={toolKinds}
            selectedOffsetMs={selectedOffsetMs}
            onSeek={handleSeek}
          />
        )}

        {/* ── Optional header slot (e.g. webhook payload preview or inline knowledge) ── */}
        {headerSlot && (
          <div className="border-b px-4 py-3 shrink-0 bg-muted/20 has-[>[data-inline-slot]]:bg-transparent has-[>[data-inline-slot]]:p-0">
            {headerSlot}
          </div>
        )}

        {/* ── List toolbar: search left, focus toggle & menus right ── */}
        <div className="flex items-center gap-2 border-b px-4 py-1.5 shrink-0">
          <label className="flex min-h-7 min-w-0 max-w-xs flex-1 items-center gap-1.5 rounded-md border border-transparent bg-muted px-2 py-1 text-caption transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 pointer-coarse:min-h-11">
            <Search aria-hidden className="h-3 w-3 shrink-0 text-faint-foreground" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(($) => $.transcript.search_placeholder)}
              aria-label={t(($) => $.transcript.search_placeholder)}
              className="min-w-0 flex-1 bg-transparent text-title-sm sm:text-caption outline-none placeholder:text-muted-foreground"
            />
          </label>
          <Button
            type="button"
            variant={focusChangesOnly ? "brand" : "ghost"}
            size="sm"
            aria-pressed={focusChangesOnly}
            aria-label={t(($) => $.transcript.focus_changes)}
            title={t(($) => $.transcript.focus_changes_hint)}
            onClick={handleToggleFocusChanges}
            className={cn(
              "h-7 shrink-0 gap-1 px-2 text-micro pointer-coarse:min-h-11 pointer-coarse:min-w-11",
              !focusChangesOnly && "text-muted-foreground",
            )}
          >
            <FilePen className="h-3 w-3" />
            <span className="hidden md:inline">{t(($) => $.transcript.focus_changes)}</span>
          </Button>
          <span className="ml-auto shrink-0 whitespace-nowrap text-caption text-muted-foreground">
            {hasActiveNarrowing
              ? t(($) => $.transcript.steps_filtered, {
                  shown: filteredSteps.length,
                  total: steps.length,
                })
              : t(($) => $.transcript.steps_count, { count: steps.length })}
          </span>
          {filterOptions.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant={activeFilterKeys.length > 0 ? "brand" : "ghost"}
                    size="sm"
                    aria-label={t(($) => $.transcript.filter)}
                    className={cn(
                      "pointer-coarse:min-h-11 pointer-coarse:min-w-11",
                      activeFilterKeys.length === 0 && "text-muted-foreground",
                    )}
                  />
                }
              >
                <Filter className="h-3 w-3" />
                <span className="hidden sm:inline">{t(($) => $.transcript.filter)}</span>
                {activeFilterKeys.length > 0 && (
                  <span className="ml-0.5 rounded-full bg-brand-foreground/20 px-1.5 py-0 text-micro font-medium tabular-nums">
                    {activeFilterKeys.length}
                  </span>
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto">
                {filterOptions.map(([value, option]) => (
                  <DropdownMenuCheckboxItem
                    key={value}
                    checked={selectedFilterKeys.includes(value)}
                    onCheckedChange={() => toggleFilterKey(value)}
                  >
                    <span className="flex items-center gap-1.5">
                      <StepIcon
                        step={option.step}
                        className="h-3 w-3 shrink-0 text-muted-foreground"
                      />
                      {option.label}
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
                {selectedFilterKeys.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={clearFilters} className="text-muted-foreground">
                      {t(($) => $.transcript.clear_filters)}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {/* Sort and copy are the run-level actions nobody needs on the way
              in, so they live behind one overflow control instead of two
              permanent buttons. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t(($) => $.transcript.more_actions)}
                  className="text-muted-foreground pointer-coarse:size-11"
                />
              }
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem
                onClick={() =>
                  handleSortDirectionChange(
                    sortDirection === "chronological" ? "newest_first" : "chronological",
                  )
                }
              >
                {sortDirection === "chronological" ? (
                  <ArrowUpNarrowWide className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownNarrowWide className="h-3.5 w-3.5" />
                )}
                {sortDirection === "chronological"
                  ? t(($) => $.transcript.sort_newest_first)
                  : t(($) => $.transcript.sort_chronological)}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleCopyAll} disabled={!!readState}>
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copyTranscriptLabel}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* ── Steps, and the inspector when one is selected ───────────── */}
        <div className="relative flex min-h-0 flex-1">
          <div className="relative flex min-w-0 flex-1 flex-col">
            {readState ? readState : displayRows.length === 0 ? (
              <div className="flex h-full items-center justify-center text-body text-muted-foreground">
                {isAntigravityLiveEmpty ? (
                  <div className="flex max-w-md items-center gap-2 px-4 text-center">
                    <Clock className="h-4 w-4 shrink-0" />
                    {t(($) => $.transcript.antigravity_live_unavailable)}
                  </div>
                ) : isLive && steps.length === 0 ? (
                  <div className="flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t(($) => $.transcript.waiting_events)}
                  </div>
                ) : steps.length === 0 ? (
                  t(($) => $.transcript.no_data)
                ) : (
                  t(($) => $.transcript.no_matches)
                )}
              </div>
            ) : (
              // Virtualized so a multi-thousand-step run mounts a bounded
              // number of DOM rows (#5733).
              <Virtuoso
                key={listEpoch}
                ref={virtuosoRef}
                style={{ height: "100%" }}
                data={displayRows}
                firstItemIndex={firstItemIndex}
                // Open a live chronological transcript pinned to the newest
                // step (#5921); the per-listEpoch remount re-applies this after
                // task / sort / filter changes.
                initialTopMostItemIndex={
                  isLive && sortDirection !== "newest_first"
                    ? { index: "LAST", align: "end" }
                    : 0
                }
                followOutput={(atBottom) =>
                  isLive && sortDirection !== "newest_first" && atBottom ? "auto" : false
                }
                atBottomThreshold={FOLLOW_EDGE_THRESHOLD}
                atTopThreshold={FOLLOW_EDGE_THRESHOLD}
                atTopStateChange={(atTop) => {
                  followCtl.onAtEdgeChange(atTop);
                  if (sortDirection === "newest_first") handleLiveEdgeChange(atTop);
                }}
                atBottomStateChange={(atBottom) => {
                  if (sortDirection !== "newest_first") handleLiveEdgeChange(atBottom);
                }}
                scrollerRef={handleScrollerRef}
                computeItemKey={(_, row) => row.seq}
                components={LIST_COMPONENTS}
                itemContent={(_, row) => {
                  const isGroup = isGroupRow(row);
                  const selectedChildSeq =
                    isGroup && selectedSeq !== null && row.steps.some((s) => s.seq === selectedSeq)
                      ? selectedSeq
                      : null;
                  return (
                    <TranscriptRow
                      row={row}
                      runStartMs={runStartMs}
                      isLive={isLive}
                      selected={!isGroup && selectedSeq === row.seq}
                      selectedChildSeq={selectedChildSeq}
                      expanded={isGroup && expandedGroups.has(row.seq)}
                      onToggleGroup={handleToggleGroup}
                      onSelect={setSelectedSeq}
                    />
                  );
                }}
              />
            )}

            {/* Explicit live-follow recovery capsule when scrolled away from live edge */}
            {isLive && followPaused && displayRows.length > 0 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 z-header flex justify-center">
                <button
                  type="button"
                  onClick={handleJumpToLatest}
                  className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-info/40 bg-background/95 px-3 py-1 text-micro font-medium text-info shadow-md backdrop-blur-xs transition-colors hover:bg-info hover:text-background focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
                >
                  {sortDirection === "newest_first" ? (
                    <ArrowUp className="h-3 w-3" />
                  ) : (
                    <ArrowDown className="h-3 w-3" />
                  )}
                  <span>
                    {missedLiveCount > 0
                      ? t(($) => $.transcript.jump_to_latest_new, {
                          count: missedLiveCount,
                        })
                      : t(($) => $.transcript.jump_to_latest)}
                  </span>
                </button>
              </div>
            )}
          </div>
          {selectedStep && (
            <StepInspector
              step={selectedStep}
              taskId={task.id}
              workspaceId={workspaceId}
              runStartMs={runStartMs}
              containerRef={containerRef}
              embedded={embedded}
              onClose={() => setSelectedSeq(null)}
            />
          )}
        </div>

        {/* Subtle keyboard shortcuts footer */}
        <div className="hidden shrink-0 items-center justify-end border-t bg-muted/20 px-4 py-1 text-micro text-muted-foreground sm:flex">
          <span>
            {errorStepSeqs.length > 0
              ? t(($) => $.transcript.shortcuts_hint)
              : t(($) => $.transcript.shortcuts_hint_no_errors)}
          </span>
        </div>
    </>
  );

  if (embedded) {
    if (!open) return null;
    return (
      <div
        ref={containerRef}
        tabIndex={-1}
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background outline-none"
      >
        {surfaceContent}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="!max-w-5xl !w-[calc(100vw-2rem)] sm:!w-[calc(100vw-4rem)] !max-h-[calc(100dvh-2rem)] sm:!max-h-[calc(100dvh-4rem)] !h-[calc(100dvh-2rem)] sm:!h-[calc(100dvh-4rem)] flex flex-col !p-0 !gap-0 overflow-hidden"
        showCloseButton={false}
        showMaximizeButton={false}
      >
        <DialogTitle className="sr-only">{t(($) => $.transcript.dialog_title)}</DialogTitle>
        <div ref={containerRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col overflow-hidden outline-none">
          {surfaceContent}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Provider slugs this view names differently from the runtime list. The daemon
// has no display-name override for Claude, so the shared formatter answers
// "Claude" — but a run's diagnostics have always named the tool "Claude Code",
// and `claude-code` is a legacy provider value still present on older tasks
// (title-casing it alone would read as "Claude-code"). Every other provider
// defers to the shared formatter so this row cannot drift from the runtime
// list the way it did before (#5260).
const TRANSCRIPT_PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude Code",
  "claude-code": "Claude Code",
};

function transcriptProviderLabel(provider: string): string {
  return TRANSCRIPT_PROVIDER_LABELS[provider.toLowerCase()] ?? providerDisplayName(provider);
}

// ─── Facts line separator ───────────────────────────────────────────────────

function FactDot() {
  return (
    <span aria-hidden className="text-faint-foreground">
      ·
    </span>
  );
}

// ─── Outcome row ────────────────────────────────────────────────────────────

/**
 * What the run produced, above the evidence for it. For most readers this is
 * the whole answer — "it touched these files and ran these commands" settles
 * "can I trust this" without opening a single step.
 *
 * Renders nothing when the run produced nothing nameable; a row of zeroes
 * would read as "it did nothing" rather than "we have nothing to summarize".
 */
function RunOutcomeRow({
  outcome,
  branch,
  outcomeFilter,
  onToggleFilter,
}: {
  outcome: ReturnType<typeof buildRunOutcome>;
  branch?: string | null;
  outcomeFilter: OutcomeFilter;
  onToggleFilter: (kind: "write" | "command") => void;
}) {
  const { t } = useT("agents");
  if (!outcome) return null;

  const chipBase =
    "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-caption transition-colors";
  const interactiveChip = (active: boolean) =>
    cn(
      chipBase,
      "cursor-pointer focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11",
      active
        ? "border-brand/28 bg-brand/7 text-brand-active hover:bg-brand/12 dark:border-brand/45 dark:bg-brand/12 dark:hover:bg-brand/18"
        : "bg-surface text-foreground hover:bg-surface-hover",
    );

  const filesChipTitle = [
    t(($) => $.transcript.outcome_files_filter_hint),
    ...outcome.paths,
  ].join("\n");

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-1.5">
      <span className="shrink-0 text-micro text-muted-foreground">
        {t(($) => $.transcript.outcome_label)}
      </span>
      {outcome.paths.length > 0 && (
        <button
          type="button"
          aria-pressed={outcomeFilter === "write"}
          onClick={() => onToggleFilter("write")}
          title={filesChipTitle}
          className={interactiveChip(outcomeFilter === "write")}
        >
          <FilePen aria-hidden className="h-3 w-3 text-muted-foreground" />
          <span className="font-medium">
            {t(($) => $.transcript.outcome_files, { count: outcome.paths.length })}
          </span>
          {outcome.addedLines > 0 && (
            <span className="tabular-nums text-success-foreground">+{outcome.addedLines}</span>
          )}
          {outcome.removedLines > 0 && (
            <span className="tabular-nums text-destructive-foreground">−{outcome.removedLines}</span>
          )}
        </button>
      )}
      {outcome.commandCount > 0 && (
        <button
          type="button"
          aria-pressed={outcomeFilter === "command"}
          onClick={() => onToggleFilter("command")}
          title={t(($) => $.transcript.outcome_commands_filter_hint)}
          className={interactiveChip(outcomeFilter === "command")}
        >
          <Terminal aria-hidden className="h-3 w-3 text-muted-foreground" />
          <span className="font-medium">
            {t(($) => $.transcript.outcome_commands, { count: outcome.commandCount })}
          </span>
        </button>
      )}
      {branch && (
        <span className={cn(chipBase, "min-w-0 bg-surface")}>
          <GitBranch aria-hidden className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-micro">{branch}</span>
        </span>
      )}
    </div>
  );
}

// ─── Rows ───────────────────────────────────────────────────────────────────

interface TranscriptRowProps {
  row: TraceRow;
  runStartMs?: number;
  isLive: boolean;
  selected: boolean;
  selectedChildSeq: number | null;
  expanded: boolean;
  onToggleGroup: (seq: number) => void;
  onSelect: (seq: number) => void;
}

const TranscriptRow = memo(function TranscriptRow(props: TranscriptRowProps) {
  const { row } = props;
  if (isGroupRow(row)) return <GroupRow {...props} row={row} />;
  if (!isCallStep(row) && row.kind === "text") return <ProseRow {...props} row={row} />;
  return <StepRow {...props} row={row} />;
});

/** The offset column: where in the run this happened. */
function OffsetCell({ startedAt, runStartMs }: { startedAt?: string; runStartMs?: number }) {
  const locale = useLocale();
  const at = timeMs(startedAt);
  const label = at !== undefined && runStartMs !== undefined ? formatOffset(at - runStartMs) : "";
  return (
    <span
      className="w-11 shrink-0 pt-0.5 text-right font-mono text-micro tabular-nums text-muted-foreground"
      title={startedAt ? new Date(startedAt).toLocaleString(locale) : undefined}
    >
      {label}
    </span>
  );
}

function DurationCell({ ms, pending }: { ms?: number; pending?: boolean }) {
  const { t } = useT("agents");
  if (pending) {
    return (
      <span className="shrink-0 pt-0.5 text-micro text-info" title={t(($) => $.transcript.step_running)}>
        <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
        <span className="sr-only">{t(($) => $.transcript.step_running)}</span>
      </span>
    );
  }
  if (ms === undefined) return <span className="w-12 shrink-0" />;
  return (
    <span className="w-12 shrink-0 pt-0.5 text-right font-mono text-micro tabular-nums text-muted-foreground">
      {formatStepDuration(ms)}
    </span>
  );
}

/**
 * The agent's own words, at body size and in reading measure.
 *
 * This is the layer inversion the redesign turns on: the report used to look
 * exactly like a `Read`, so the one thing worth reading was the hardest thing
 * to find. Prose is content and stays open; tool calls are evidence and fold.
 *
 * Identity is deliberately absent here. A transcript is one run by one agent —
 * `TraceMessageStep` carries no per-step actor, so an avatar and name on the
 * row would be the same two values repeated for every step, and the header
 * already states them. Repeating them cost a semibold 12px line above 12px
 * body text, which on a run of short steps made the row's heaviest element its
 * least informative one.
 *
 * What the row does keep is its kind: the same `StepIcon` column every other
 * row carries, so "Agent" in the filter has something to point at. Kind, not
 * identity — the glyph says "the agent's own words", which is what the facet
 * selects, and it says it in 12px without a repeated string.
 */
function ProseRow({ row, runStartMs }: TranscriptRowProps & { row: TraceMessageStep }) {
  return (
    <div className="group flex items-start gap-2 px-4 py-2.5">
      <OffsetCell startedAt={row.startedAt} runStartMs={runStartMs} />
      <span aria-hidden className="mt-1 w-0.5 self-stretch rounded-full bg-success" />
      <StepIcon step={row} className="mt-1 h-3 w-3 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 pr-2">
        <RichContent
          content={row.item.content ?? ""}
          density="compact"
          className="transcript-prose max-w-[62rem]"
        />
      </div>
    </div>
  );
}

/** One call, one thinking block, or one error: a line, with its detail one
 *  click away in the inspector. */
function StepRow({
  row,
  runStartMs,
  isLive,
  selected,
  onSelect,
}: TranscriptRowProps & { row: TraceStep }) {
  const { t } = useT("agents");
  const summaryLabels = useMemo<TraceSummaryLabels>(
    () => ({
      morePaths: (path, extraCount) =>
        t(($) => $.transcript.patch_summary_more, { path, extra: extraCount }),
    }),
    [t],
  );

  const call = isCallStep(row) ? row : null;
  const label = call
    ? call.tool || t(($) => $.transcript.kind_tool)
    : row.kind === "thinking"
      ? t(($) => $.transcript.kind_thinking)
      : t(($) => $.transcript.kind_error);
  const summary = call
    ? callSummary(call, summaryLabels)
    : row.kind === "thinking"
      ? stripInlineMarkdownSummary(firstLineOf((row as TraceMessageStep).item.content))
      : firstLineOf((row as TraceMessageStep).item.content);
  const pending = call !== null && isLive && !call.result;

  return (
    <button
      type="button"
      onClick={() => onSelect(row.seq)}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "group flex w-full items-start gap-2 px-4 py-1.5 text-left transition-colors pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50",
        selected
          ? "bg-brand/8 hover:bg-brand/10"
          : row.kind === "error"
            ? "bg-destructive/5 hover:bg-destructive/10"
            : "hover:bg-surface-hover",
      )}
    >
      <OffsetCell startedAt={row.startedAt} runStartMs={runStartMs} />
      <span
        aria-hidden
        className={cn(
          "mt-0.5 w-0.5 self-stretch rounded-full",
          selected ? "bg-brand" : row.kind === "error" ? "bg-destructive" : "bg-border",
        )}
      />
      <StepIcon
        step={row}
        className={cn(
          "mt-1 h-3 w-3 shrink-0",
          row.kind === "error" ? "text-destructive-foreground" : "text-muted-foreground",
        )}
      />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span
          className={cn(
            "shrink-0 text-caption font-medium",
            row.kind === "error" ? "text-destructive-foreground" : "text-foreground",
          )}
        >
          {label}
        </span>
        <span
          className={cn(
            "truncate text-micro text-muted-foreground",
            call && "font-mono",
          )}
        >
          {summary}
        </span>
      </span>
      <DurationCell ms={call?.durationMs} pending={pending} />
      <ChevronRight
        aria-hidden
        className={cn(
          "mt-1 h-3 w-3 shrink-0 transition-opacity",
          selected
            ? "text-brand-active opacity-100"
            : "text-faint-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
        )}
      />
    </button>
  );
}

/** Consecutive same-tool calls, folded to one line until asked. */
function GroupRow({
  row,
  runStartMs,
  selectedChildSeq,
  expanded,
  onToggleGroup,
  onSelect,
}: TranscriptRowProps & { row: TraceGroupRow }) {
  const { t } = useT("agents");
  const summaryLabels = useMemo<TraceSummaryLabels>(
    () => ({
      morePaths: (path, extraCount) =>
        t(($) => $.transcript.patch_summary_more, { path, extra: extraCount }),
    }),
    [t],
  );

  return (
    <div className={cn(selectedChildSeq !== null && "bg-brand/5")}>
      <button
        type="button"
        onClick={() => onToggleGroup(row.seq)}
        aria-expanded={expanded}
        className="group flex w-full items-start gap-2 px-4 py-1.5 text-left transition-colors hover:bg-surface-hover pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        <OffsetCell startedAt={row.startedAt} runStartMs={runStartMs} />
        <span aria-hidden className="mt-0.5 w-0.5 self-stretch rounded-full bg-border" />
        <ChevronRight
          aria-hidden
          className={cn(
            "mt-1 h-3 w-3 shrink-0 text-faint-foreground transition-transform",
            expanded && "rotate-90",
          )}
        />
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="shrink-0 text-caption font-medium">{row.tool}</span>
          {/* Name the first thing it touched, not just how many: "Read · 4
              calls" hides the one detail that makes a folded group scannable. */}
          <span className="truncate font-mono text-micro text-muted-foreground">
            {callSummary(row.steps[0]!, summaryLabels)}
          </span>
          <span className="shrink-0 text-micro text-muted-foreground">
            {t(($) => $.transcript.group_calls, { count: row.steps.length })}
          </span>
        </span>
        <DurationCell ms={row.durationMs} />
        <span aria-hidden className="w-3 shrink-0" />
      </button>
      {expanded && (
        <div className="ml-[4.4rem] border-l pl-3">
          {row.steps.map((step) => (
            <button
              key={step.seq}
              type="button"
              aria-current={selectedChildSeq === step.seq ? "true" : undefined}
              onClick={() => onSelect(step.seq)}
              className={cn(
                "flex min-h-6 w-full items-center gap-2 rounded px-2 py-1 text-left text-micro transition-colors pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50",
                selectedChildSeq === step.seq
                  ? "bg-brand/10 hover:bg-brand/12"
                  : "hover:bg-surface-hover",
              )}
            >
              <span className="truncate font-mono text-muted-foreground">
                {callSummary(step, summaryLabels) || step.tool}
              </span>
              <span className="ml-auto shrink-0 font-mono tabular-nums text-muted-foreground">
                {step.durationMs === undefined ? "" : formatStepDuration(step.durationMs)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The one line a call is worth in the list: what it was asked to do.
 *
 * Deliberately the call's argument, never the result — the result row is where
 * base64 screenshots and 8KB command dumps used to land in the middle of the
 * list. Only a call we never saw falls back to its output.
 */
function callSummary(step: TraceCallStep, labels: TraceSummaryLabels): string {
  if (step.call) {
    const summary = traceToolArgSummary(step.call.input, labels);
    if (summary) return summary;
  }
  if (!step.result) return "";
  if (readImageResult(step.result.output)) return "";
  return traceEventSummary({ type: "tool_result", output: step.result.output });
}

function firstLineOf(value: string | undefined): string {
  return value?.split("\n").find((line) => line.trim().length > 0) ?? "";
}

// ─── Inspector ──────────────────────────────────────────────────────────────

function isMobileInspectorOverlay(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 767px)").matches
  );
}

/**
 * The evidence for one step, opened on demand.
 *
 * Input and result are stacked rather than tabbed: at this width both fit, and
 * a tab would hide half the evidence behind a click to save nothing.
 */
function StepInspector({
  step,
  taskId,
  workspaceId,
  runStartMs,
  containerRef,
  embedded,
  onClose,
}: {
  step: TraceStep;
  taskId: string;
  workspaceId?: string;
  runStartMs?: number;
  containerRef: RefObject<HTMLDivElement | null>;
  embedded: boolean;
  onClose: () => void;
}) {
  const { t } = useT("agents");
  const [copied, showCopied] = useCopyFeedback();
  const asideRef = useRef<HTMLElement | null>(null);
  const backButtonRef = useRef<HTMLButtonElement | null>(null);

  // In narrow/mobile overlay mode the inspector covers the step list, so move
  // keyboard focus into the overlay on open and restore it to the invoking
  // control on close. Desktop split-pane keeps focus untouched for j/k flows.
  useEffect(() => {
    if (!isMobileInspectorOverlay()) return;

    const container = containerRef.current;
    const dialogRoot = embedded
      ? container
      : (container?.closest('[role="dialog"]') ?? container);
    const asideEl = asideRef.current;
    const active = document.activeElement;
    const previousFocus =
      active instanceof HTMLElement &&
      dialogRoot !== null &&
      dialogRoot.contains(active) &&
      !asideEl?.contains(active)
        ? active
        : null;

    const backBtn = backButtonRef.current;
    if (backBtn) {
      backBtn.focus();
    }
    if (document.activeElement !== backBtn) {
      asideEl?.focus();
    }

    return () => {
      // Only restore focus when focus stayed inside the unmounting inspector
      // or fell back to the document root as a result of unmount; if the user
      // deliberately moved focus elsewhere (e.g. clicking another task in
      // embedded mode), never steal focus back.
      const currentActive = document.activeElement;
      const shouldRestore =
        !currentActive ||
        currentActive === document.body ||
        currentActive === document.documentElement ||
        !currentActive.isConnected ||
        Boolean(asideEl?.contains(currentActive));
      if (!shouldRestore) return;

      const root =
        dialogRoot && dialogRoot.isConnected
          ? dialogRoot
          : container && container.isConnected
            ? container
            : null;
      if (!root) return;

      if (previousFocus && previousFocus.isConnected && root.contains(previousFocus)) {
        previousFocus.focus();
        return;
      }

      // Original opener row was virtualized out or absent: land focus safely
      // on the dialog/transcript container rather than leaving it on body.
      if (root instanceof HTMLElement) {
        root.focus();
        if (document.activeElement !== root && container && container.isConnected) {
          container.focus();
        }
      }
    };
  }, [containerRef, embedded]);

  const at = timeMs(step.startedAt);
  const offset = at !== undefined && runStartMs !== undefined ? formatOffset(at - runStartMs) : null;

  const call = isCallStep(step) ? step : null;
  const message = call ? null : (step as TraceMessageStep);

  const handleCopy = useCallback(() => {
    const parts: string[] = [];
    if (call) {
      if (call.call) parts.push(traceEventCopyText(call.call));
      if (call.result) parts.push(traceEventCopyText(call.result));
    } else if (message) {
      parts.push(traceEventCopyText(message.item));
    }
    void copyText(redactSecrets(parts.join("\n\n"))).then((ok) => {
      if (!ok) return;
      showCopied();
    });
  }, [call, message, showCopied]);

  const title =
    call
      ? call.tool || t(($) => $.transcript.kind_tool)
      : step.kind === "thinking"
        ? t(($) => $.transcript.kind_thinking)
        : t(($) => $.transcript.kind_error);

  return (
    <aside
      ref={asideRef}
      tabIndex={-1}
      aria-label={t(($) => $.transcript.step_inspector_label)}
      className="absolute inset-0 z-sidebar flex w-full flex-col bg-surface-raised outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 md:static md:z-auto md:w-[26rem] md:shrink-0 md:border-l md:bg-muted/25"
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <Button
          ref={backButtonRef}
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="-ml-1 h-7 shrink-0 gap-1 px-1.5 text-caption text-muted-foreground hover:text-foreground md:hidden pointer-coarse:min-h-11"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>{t(($) => $.transcript.back_to_steps)}</span>
        </Button>
        <StepIcon step={step} className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0 text-label font-semibold">{title}</span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-micro text-muted-foreground">
          {offset && <span className="font-mono tabular-nums">{offset}</span>}
          {call?.durationMs !== undefined && (
            <>
              <FactDot />
              <span className="font-mono tabular-nums">{formatStepDuration(call.durationMs)}</span>
            </>
          )}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={handleCopy}
          aria-label={t(($) => $.transcript.copy_step)}
          title={t(($) => $.transcript.copy_step)}
          className="shrink-0 text-muted-foreground pointer-coarse:size-11"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={t(($) => $.transcript.close_step)}
          className="shrink-0 text-muted-foreground pointer-coarse:size-11"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {call ? (
          <>
            {call.call && (
              <InspectorSection label={t(($) => $.transcript.step_input)}>
                <StepBody item={call.call} taskId={taskId} workspaceId={workspaceId} />
              </InspectorSection>
            )}
            {call.result && (
              <InspectorSection label={t(($) => $.transcript.step_result)}>
                <StepBody item={call.result} taskId={taskId} workspaceId={workspaceId} />
              </InspectorSection>
            )}
          </>
        ) : step.kind === "thinking" ? (
          <InspectorSection label={title}>
            <RichContent
              content={redactSecrets(message?.item.content ?? "")}
              density="compact"
              className="transcript-prose px-2 py-1"
            />
          </InspectorSection>
        ) : (
          <InspectorSection label={title}>
            <ToolDetailSurface text={redactSecrets(message?.item.content ?? "")} />
          </InspectorSection>
        )}
      </div>
    </aside>
  );
}

function InspectorSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="border-b last:border-b-0">
      <h3 className="px-3 pt-2 text-micro font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </h3>
      <div className="px-1 pb-2">{children}</div>
    </section>
  );
}

/** One payload, rendered as what it is. Hydrates full output on demand when summary-truncated. */
function StepBody({
  item,
  taskId,
  workspaceId,
}: {
  item: TimelineItem;
  taskId?: string;
  workspaceId?: string;
}) {
  const { t } = useT("agents");
  const [hydratedOutput, setHydratedOutput] = useState<string | null>(null);
  const [hydrating, setHydrating] = useState(false);

  useEffect(() => {
    setHydratedOutput(null);
    if (!item.output_truncated || !taskId) {
      setHydrating(false);
      return;
    }
    let cancelled = false;
    setHydrating(true);
    api
      .getTaskMessage(taskId, item.seq, { workspaceId })
      .then((full) => {
        if (!cancelled && typeof full.output === "string") {
          setHydratedOutput(full.output);
        }
      })
      .catch(() => {
        // Keep the truncated preview if on-demand hydration fails.
      })
      .finally(() => {
        if (!cancelled) setHydrating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item.output_truncated, item.seq, taskId, workspaceId]);

  const effectiveItem = useMemo(
    () => (hydratedOutput !== null ? { ...item, output: hydratedOutput, output_truncated: false } : item),
    [item, hydratedOutput],
  );
  const detail = useMemo(() => traceEventDetail(effectiveItem), [effectiveItem]);
  const image = useMemo(() => readImageResult(effectiveItem.output), [effectiveItem.output]);

  // A screenshot is a picture, not a 200KB base64 string in a <pre>.
  if (image) {
    return (
      <figure className="px-2 py-1">
        <img
          src={`data:${image.mediaType};base64,${image.base64}`}
          alt={t(($) => $.transcript.image_result)}
          className="max-h-80 w-full rounded-md border object-contain"
        />
        <figcaption className="pt-1 text-micro text-muted-foreground">
          {t(($) => $.transcript.image_result)} · {formatBytes(base64ByteLength(image.base64))}
        </figcaption>
      </figure>
    );
  }

  switch (detail.kind) {
    case "diff":
      return <DiffDetailSurface lines={detail.lines} path={detail.path} />;
    case "patch":
      return <PatchDetailSurface files={detail.files} truncated={detail.truncated} />;
    case "file":
      return (
        <FileWriteSurface text={detail.text} lineCount={detail.lineCount} path={detail.path} />
      );
    default: {
      const text = detail.text;
      const clipped =
        text.length > 8000
          ? `${redactSecrets(text.slice(0, 8000))}\n${t(($) => $.transcript.patch_truncated)}`
          : redactSecrets(text);
      const path = effectiveItem.type === "tool_use" ? readPathFromInput(effectiveItem.input) : undefined;
      return (
        <div>
          <ToolDetailSurface text={clipped} language={path ? languageForPath(path) : undefined} />
          {hydrating && (
            <div className="flex items-center gap-1.5 px-2 pt-1 text-micro text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
            </div>
          )}
        </div>
      );
    }
  }
}

function readPathFromInput(input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  const path = input.file_path ?? input.path;
  return typeof path === "string" ? path : undefined;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
