"use client";

import { useSyncExternalStore } from "react";

// Shared 1-second wall-clock store. Starts a single interval only while at
// least one leaf subscriber is mounted, and clears it immediately when zero.
let currentSecondMs = Date.now();
const listeners = new Set<() => void>();
let intervalId: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (intervalId === null && typeof window !== "undefined") {
    currentSecondMs = Date.now();
    intervalId = setInterval(() => {
      currentSecondMs = Date.now();
      for (const fn of listeners) fn();
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };
}

function subscribeNoop(): () => void {
  return () => {};
}

function getSnapshot(): number {
  return currentSecondMs;
}

function getStaticSnapshot(): number {
  return Date.now();
}

/**
 * Subscribe a small leaf component to the shared 1s clock without causing
 * parent layouts or heavy panels to re-render.
 */
export function useSharedSecondNow(active: boolean): number {
  return useSyncExternalStore(
    active ? subscribe : subscribeNoop,
    active ? getSnapshot : getStaticSnapshot,
    getStaticSnapshot,
  );
}

export function formatCompactElapsedMs(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export interface LiveElapsedTimerProps {
  startedAt?: string | null;
  completedAt?: string | null;
  /** When true, only this leaf span re-renders every second. */
  active: boolean;
  /** Optional explicit static duration override (used when completed or in tests). */
  staticMs?: number;
  className?: string;
}

/**
 * Leaf-only elapsed duration display. Isolates 1Hz timer ticks to a single
 * text node so IssueDetail and ExecutionTracePanel stay at 0 timer re-renders.
 */
export function LiveElapsedTimer({
  startedAt,
  completedAt,
  active,
  staticMs,
  className,
}: LiveElapsedTimerProps) {
  const nowMs = useSharedSecondNow(active && staticMs === undefined);

  let elapsedMs = staticMs;
  if (elapsedMs === undefined) {
    const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
    if (Number.isFinite(startMs)) {
      const endMs =
        !active && completedAt && Number.isFinite(Date.parse(completedAt))
          ? Date.parse(completedAt)
          : nowMs;
      elapsedMs = Math.max(0, endMs - startMs);
    } else {
      elapsedMs = 0;
    }
  }

  return <span className={className}>{formatCompactElapsedMs(elapsedMs)}</span>;
}
