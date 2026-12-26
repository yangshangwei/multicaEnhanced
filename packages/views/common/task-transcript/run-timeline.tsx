"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@multica/ui/lib/utils";
import {
  timelineTicks,
  type LaneSegment,
  type LaneSegmentKind,
  type TraceLanes,
  type ToolKindTotals,
} from "./build-steps";
import { useT } from "../../i18n";

/**
 * Where a run's time went, on a real wall-clock axis.
 *
 * Uses a single aggregated SVG per lane (capped at 120 buckets per 1x viewport)
 * instead of one `<button>` per segment so 1,000-step runs stay under 120
 * primitives while preserving semantic priority (`error > report > tool > think`)
 * and exact click-to-seek offset calculation.
 */

const SEGMENT_FILL: Record<LaneSegmentKind, string> = {
  tool: "fill-chart-1",
  think: "fill-faint-foreground",
  report: "fill-success",
  error: "fill-destructive",
};

const KIND_PRIORITY: Record<LaneSegmentKind, number> = {
  think: 1,
  tool: 2,
  report: 3,
  error: 4,
};

const BASE_BUCKET_COUNT = 120;

/** Fit-to-width, then powers of two. Past 8x a 30-minute run is 20 screens of
 *  scrolling, which stops being navigation. */
const ZOOM_STEPS = [1, 2, 4, 8] as const;
const LABEL_WIDTH = "5.75rem";

export interface AggregatedLaneBar {
  startBucket: number;
  spanBuckets: number;
  kind: LaneSegmentKind;
  startMs: number;
  durationMs: number;
  isPulse?: boolean;
}

/**
 * Collapses arbitrarily many lane segments into at most `bucketCount` buckets
 * and merges contiguous same-kind buckets into single SVG rects.
 */
export function aggregateLaneSegments(
  segments: readonly LaneSegment[],
  totalMs: number,
  bucketCount = BASE_BUCKET_COUNT,
): AggregatedLaneBar[] {
  if (segments.length === 0 || !Number.isFinite(totalMs) || totalMs <= 0 || bucketCount <= 0) {
    return [];
  }

  const buckets: (LaneSegmentKind | null)[] = new Array(bucketCount).fill(null);
  const bucketStartMs: number[] = new Array(bucketCount).fill(0);
  const bucketIsPulse: boolean[] = new Array(bucketCount).fill(false);

  for (const seg of segments) {
    if (seg.pulse) {
      const rawBucket = Math.floor((seg.startMs / totalMs) * bucketCount);
      const b = Math.max(0, Math.min(bucketCount - 1, rawBucket));
      if (!buckets[b]) {
        buckets[b] = seg.kind;
        bucketStartMs[b] = seg.startMs;
        bucketIsPulse[b] = true;
      }
      continue;
    }

    if (seg.durationMs <= 0) continue;
    const rawStart = Math.floor((seg.startMs / totalMs) * bucketCount);
    const rawEnd = Math.ceil(((seg.startMs + seg.durationMs) / totalMs) * bucketCount);
    const bStart = Math.max(0, Math.min(bucketCount - 1, rawStart));
    const bEnd = Math.max(bStart + 1, Math.min(bucketCount, rawEnd));
    const priority = KIND_PRIORITY[seg.kind];

    for (let b = bStart; b < bEnd; b += 1) {
      const existing = buckets[b];
      if (!existing || bucketIsPulse[b] || priority > KIND_PRIORITY[existing]) {
        buckets[b] = seg.kind;
        bucketStartMs[b] = seg.startMs;
        bucketIsPulse[b] = false;
      }
    }
  }

  const bars: AggregatedLaneBar[] = [];
  let idx = 0;
  while (idx < bucketCount) {
    const kind = buckets[idx];
    if (!kind) {
      idx += 1;
      continue;
    }
    const isPulse = bucketIsPulse[idx] === true;
    const startBucket = idx;
    const firstStartMs = bucketStartMs[idx]!;
    while (idx < bucketCount && buckets[idx] === kind && bucketIsPulse[idx] === isPulse) {
      idx += 1;
    }
    const spanBuckets = idx - startBucket;
    bars.push({
      startBucket,
      spanBuckets,
      kind,
      startMs: firstStartMs,
      durationMs: isPulse ? 0 : Math.round((spanBuckets / bucketCount) * totalMs),
      ...(isPulse ? { isPulse: true } : {}),
    });
  }

  return bars;
}

function resolveSeekMs(segments: readonly LaneSegment[], targetMs: number): number {
  if (segments.length === 0) return Math.max(0, Math.round(targetMs));
  // Prefer a segment covering targetMs; otherwise snap to the nearest segment start.
  let best = segments[0]!;
  let bestDist = Infinity;
  for (const seg of segments) {
    const segEnd = seg.startMs + seg.durationMs;
    if (targetMs >= seg.startMs && targetMs <= segEnd) {
      return seg.startMs;
    }
    const dist = Math.min(Math.abs(targetMs - seg.startMs), Math.abs(targetMs - segEnd));
    if (dist < bestDist) {
      bestDist = dist;
      best = seg;
    }
  }
  return best.startMs;
}

function formatTick(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

export function formatLaneTotal(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * Drops intermediate axis ticks that sit too close to the right-aligned end
 * label or to a preceding tick, preventing label overlap in narrow sidebars
 * (e.g. `3m` colliding with `4m 6s`).
 */
export function selectVisibleTicks(
  ticks: readonly number[],
  totalMs: number,
  compact = false,
): number[] {
  if (ticks.length <= 2 || !Number.isFinite(totalMs) || totalMs <= 0) {
    return [...ticks];
  }
  const minEdgeGapRatio = compact ? 0.3 : 0.16;
  const minStepGapRatio = compact ? 0.24 : 0.12;
  const last = ticks[ticks.length - 1]!;
  const kept: number[] = [ticks[0]!];
  let prevRatio = ticks[0]! / totalMs;

  for (let i = 1; i < ticks.length - 1; i += 1) {
    const tick = ticks[i]!;
    const ratio = tick / totalMs;
    if (ratio - prevRatio < minStepGapRatio) continue;
    if (1 - ratio < minEdgeGapRatio) continue;
    kept.push(tick);
    prevRatio = ratio;
  }

  kept.push(last);
  return kept;
}

function LaneLabel({ label, total, title }: { label: string; total: string; title?: string }) {
  return (
    <div
      title={title}
      className="flex min-h-6 pointer-coarse:min-h-11 items-center gap-1.5 pr-2.5 text-micro text-muted-foreground"
    >
      <span className="truncate">{label}</span>
      <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{total}</span>
    </div>
  );
}

function LaneTrack({
  label,
  segments,
  laneMs,
  totalMs,
  zoom,
  selectedOffsetMs,
  onSeek,
}: {
  label: string;
  segments: LaneSegment[];
  laneMs: number;
  totalMs: number;
  zoom: number;
  selectedOffsetMs?: number;
  onSeek: (ms: number) => void;
}) {
  const bucketCount = Math.max(BASE_BUCKET_COUNT, Math.round(BASE_BUCKET_COUNT * zoom));
  const bars = useMemo(
    () => aggregateLaneSegments(segments, totalMs, bucketCount),
    [segments, totalMs, bucketCount],
  );
  const defaultTitle = `${label} · ${formatLaneTotal(laneMs)}`;
  const clampedSelectedMs = Math.min(Math.max(selectedOffsetMs ?? 0, 0), totalMs);

  const offsetFromClientX = useCallback(
    (el: HTMLElement, clientX: number): number => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return ratio * totalMs;
    },
    [totalMs],
  );

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const targetMs = offsetFromClientX(e.currentTarget, e.clientX);
      onSeek(resolveSeekMs(segments, targetMs));
    },
    [offsetFromClientX, onSeek, segments],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const hovered = offsetFromClientX(e.currentTarget, e.clientX);
      e.currentTarget.title = `${label} · ${formatTick(hovered)}`;
    },
    [label, offsetFromClientX],
  );

  const handleMouseLeave = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.currentTarget.title = defaultTitle;
    },
    [defaultTitle],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onSeek(segments[0]?.startMs ?? 0);
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        onSeek(segments[0]?.startMs ?? 0);
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        onSeek(segments[segments.length - 1]?.startMs ?? totalMs);
        return;
      }
      if (e.key === "ArrowRight" || e.key === "ArrowUp") {
        e.preventDefault();
        if (segments.length > 1) {
          const next = segments.find((seg) => seg.startMs > clampedSelectedMs);
          onSeek(next ? next.startMs : segments[segments.length - 1]!.startMs);
        } else {
          const stepMs = Math.max(1000, Math.round(totalMs * 0.05));
          onSeek(Math.min(totalMs, clampedSelectedMs + stepMs));
        }
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
        e.preventDefault();
        if (segments.length > 1) {
          let prev: LaneSegment | undefined;
          for (let i = segments.length - 1; i >= 0; i -= 1) {
            if (segments[i]!.startMs < clampedSelectedMs) {
              prev = segments[i];
              break;
            }
          }
          onSeek(prev ? prev.startMs : segments[0]!.startMs);
        } else {
          const stepMs = Math.max(1000, Math.round(totalMs * 0.05));
          onSeek(Math.max(0, clampedSelectedMs - stepMs));
        }
      }
    },
    [clampedSelectedMs, onSeek, segments, totalMs],
  );

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${label} ${formatLaneTotal(laneMs)}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(totalMs)}
      aria-valuenow={Math.round(clampedSelectedMs)}
      aria-valuetext={formatTick(clampedSelectedMs)}
      title={defaultTitle}
      onClick={handleClick}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onKeyDown={handleKeyDown}
      className="relative flex min-h-6 cursor-pointer items-center rounded-sm py-[5px] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 pointer-coarse:py-[15px]"
    >
      <svg
        aria-hidden="true"
        className="block h-[14px] w-full overflow-hidden rounded-sm bg-muted/35 ring-1 ring-inset ring-border/70"
        viewBox={`0 0 ${bucketCount} 14`}
        preserveAspectRatio="none"
      >
        {bars.map((bar) => (
          <rect
            key={`${bar.kind}:${bar.isPulse ? "p" : "b"}:${bar.startBucket}`}
            x={bar.startBucket}
            y={bar.isPulse ? 2 : 0}
            width={
              bar.isPulse
                ? Math.max(0.75, bar.spanBuckets - 0.15)
                : Math.max(0.85, bar.spanBuckets - 0.12)
            }
            height={bar.isPulse ? 10 : 14}
            rx={bar.isPulse ? 0.4 : 0.6}
            className={cn(SEGMENT_FILL[bar.kind], "transition-opacity")}
          />
        ))}
      </svg>
    </div>
  );
}

export function RunTimeline({
  lanes,
  toolKinds,
  selectedOffsetMs,
  compact = false,
  onSeek,
}: {
  lanes: TraceLanes;
  /** Breakdown behind the tool lane's total, shown on hover. */
  toolKinds?: ToolKindTotals;
  /** Offset of the selected step, drawn as a playhead across both lanes. */
  selectedOffsetMs?: number;
  /** Narrow sidebar mode: reduces tick density and tightens outer padding. */
  compact?: boolean;
  onSeek: (ms: number) => void;
}) {
  const { t } = useT("agents");
  const [zoom, setZoom] = useState(1);
  const scrollerRef = useRef<HTMLDivElement>(null);

  // More screen means more room for labels: ticks scale with zoom so their
  // on-screen density stays constant instead of thinning out as you zoom in.
  const ticks = useMemo(() => {
    const raw = timelineTicks(lanes.totalMs, (compact ? 3 : 6) * zoom);
    return selectVisibleTicks(raw, lanes.totalMs, compact && zoom === 1);
  }, [lanes.totalMs, zoom, compact]);

  const setZoomAround = useCallback(
    (next: number) => {
      const el = scrollerRef.current;
      const previous = zoom;
      setZoom(next);
      if (!el) return;
      // Keep whatever is under the middle of the viewport under it after the
      // zoom, so zooming never teleports the reader somewhere else.
      const centerRatio = (el.scrollLeft + el.clientWidth / 2) / (el.clientWidth * previous);
      requestAnimationFrame(() => {
        el.scrollLeft = centerRatio * el.clientWidth * next - el.clientWidth / 2;
      });
    },
    [zoom],
  );

  // A selected step off-screen would leave the playhead invisible.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || selectedOffsetMs === undefined || zoom === 1) return;
    const x = (selectedOffsetMs / lanes.totalMs) * el.clientWidth * zoom;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth) {
      el.scrollLeft = Math.max(0, x - el.clientWidth / 2);
    }
  }, [selectedOffsetMs, lanes.totalMs, zoom]);

  const zoomIndex = ZOOM_STEPS.indexOf(zoom as (typeof ZOOM_STEPS)[number]);
  const canZoomIn = zoomIndex >= 0 && zoomIndex < ZOOM_STEPS.length - 1;
  const canZoomOut = zoomIndex > 0;

  const toolTitle = toolKinds
    ? [
        [t(($) => $.transcript.tool_kind_command), toolKinds.command],
        [t(($) => $.transcript.tool_kind_write), toolKinds.write],
        [t(($) => $.transcript.tool_kind_read), toolKinds.read],
        [t(($) => $.transcript.tool_kind_misc), toolKinds.other],
      ]
        .filter(([, ms]) => (ms as number) > 0)
        .map(([name, ms]) => `${name} ${formatLaneTotal(ms as number)}`)
        .join(" · ")
    : undefined;

  return (
    <div
      className={cn(
        "group/timeline relative shrink-0",
        compact ? "px-0.5 pb-0.5 pt-1" : "border-b px-4 pb-2.5 pt-2",
      )}
    >
      <div className="flex items-start">
        {/* Labels stay put while the track scrolls — a total that scrolls away
            is a total you cannot read against the bars it belongs to. */}
        <div className="shrink-0" style={{ width: LABEL_WIDTH }}>
          <div className="h-3" />
          <div className="mt-0.5">
            <LaneLabel
              label={t(($) => $.transcript.lane_model)}
              total={formatLaneTotal(lanes.modelMs)}
            />
            <LaneLabel
              label={t(($) => $.transcript.lane_tool)}
              total={formatLaneTotal(lanes.toolMs)}
              title={toolTitle}
            />
          </div>
        </div>

        <div
          ref={scrollerRef}
          className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain"
        >
          <div className="relative" style={{ width: `${zoom * 100}%` }}>
            <div className="relative h-3">
              {ticks.map((tick, index) => (
                <span
                  key={tick}
                  className={cn(
                    "absolute top-0 whitespace-nowrap text-micro tabular-nums text-muted-foreground",
                    index === 0
                      ? ""
                      : index === ticks.length - 1
                        ? "-translate-x-full"
                        : "-translate-x-1/2",
                  )}
                  style={{ left: `${(tick / lanes.totalMs) * 100}%` }}
                >
                  {formatTick(tick)}
                </span>
              ))}
            </div>
            <div className="mt-0.5">
              <LaneTrack
                label={t(($) => $.transcript.lane_model)}
                segments={lanes.model}
                laneMs={lanes.modelMs}
                totalMs={lanes.totalMs}
                zoom={zoom}
                selectedOffsetMs={selectedOffsetMs}
                onSeek={onSeek}
              />
              <LaneTrack
                label={t(($) => $.transcript.lane_tool)}
                segments={lanes.tool}
                laneMs={lanes.toolMs}
                totalMs={lanes.totalMs}
                zoom={zoom}
                selectedOffsetMs={selectedOffsetMs}
                onSeek={onSeek}
              />
            </div>
            {selectedOffsetMs !== undefined && (
              <div
                aria-hidden
                className="pointer-events-none absolute bottom-0 top-2.5 w-0.5 rounded-full bg-brand"
                style={{
                  left: `${
                    (Math.min(Math.max(selectedOffsetMs, 0), lanes.totalMs) / lanes.totalMs) * 100
                  }%`,
                }}
              />
            )}
          </div>
        </div>
      </div>

      <div
        className={cn(
          "absolute right-3 top-1 flex items-center gap-0.5 rounded-md border bg-surface/95 p-0.5 shadow-sm transition-opacity",
          zoom > 1
            ? "opacity-100"
            : "opacity-0 focus-within:opacity-100 group-hover/timeline:opacity-100 [@media(hover:none)]:opacity-100 pointer-coarse:opacity-100",
        )}
      >
        <button
          type="button"
          disabled={!canZoomOut}
          onClick={() => setZoomAround(ZOOM_STEPS[zoomIndex - 1] ?? 1)}
          aria-label={t(($) => $.transcript.timeline_zoom_out)}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <Minus className="h-3 w-3" />
        </button>
        <span className="min-w-[2rem] text-center text-micro tabular-nums text-muted-foreground">
          {zoom}×
        </span>
        <button
          type="button"
          disabled={!canZoomIn}
          onClick={() => setZoomAround(ZOOM_STEPS[zoomIndex + 1] ?? zoom)}
          aria-label={t(($) => $.transcript.timeline_zoom_in)}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <Plus className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}
