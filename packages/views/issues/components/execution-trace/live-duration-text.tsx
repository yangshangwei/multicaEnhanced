"use client";

import type { ReactNode } from "react";
import { useSharedSecondNow } from "../../../common/live-elapsed-timer";

export function formatCompactDuration(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins < 60) return `${mins}m ${String(rem).padStart(2, "0")}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${String(mins % 60).padStart(2, "0")}m`;
}

export function computeLiveDurationMs(
  completedMs: number,
  activeStartedAtMs: readonly number[] | undefined,
  nowMs: number,
  fallbackMs: number,
): number {
  if (!activeStartedAtMs || activeStartedAtMs.length === 0) {
    return fallbackMs;
  }
  let total = completedMs;
  for (const startMs of activeStartedAtMs) {
    total += Math.max(0, nowMs - startMs);
  }
  return total;
}

export interface LiveDurationTextProps {
  completedMs?: number;
  activeStartedAtMs?: readonly number[];
  fallbackMs: number;
  format?: (ms: number) => string;
  className?: string;
  render?: (formattedDuration: string) => ReactNode;
}

/**
 * Leaf-only 1Hz duration display for execution stall warnings and squad active
 * durations. Subscribes to the shared 1s clock only when at least one active
 * start timestamp is provided, keeping parent trace views at 0 timer re-renders.
 */
export function LiveDurationText({
  completedMs = 0,
  activeStartedAtMs,
  fallbackMs,
  format = formatCompactDuration,
  className,
  render,
}: LiveDurationTextProps) {
  const hasActive = !!activeStartedAtMs && activeStartedAtMs.length > 0;
  const nowMs = useSharedSecondNow(hasActive);
  const durationMs = computeLiveDurationMs(
    completedMs,
    activeStartedAtMs,
    nowMs,
    fallbackMs,
  );
  const formatted = format(durationMs);
  if (render) return <>{render(formatted)}</>;
  return <span className={className}>{formatted}</span>;
}
