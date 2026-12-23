import { useCallback, useEffect, useMemo, useRef } from "react";

export const DEFAULT_INTENT_PREFETCH_DELAY_MS = 65;

export interface UseIntentPrefetchOptions {
  /** Delay before pointer hover triggers prefetch, preventing storms while skimming rows. */
  delayMs?: number;
  /** Disable all intent prefetch handlers and cancel any pending hover timer. */
  enabled?: boolean;
}

export interface IntentPrefetchHandlers {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: () => void;
  onPointerDown: () => void;
}

/**
 * Fires a prefetch callback on explicit user navigation intent:
 * - pointer hover after a short dwell (`delayMs`, default 65ms), cancelled on leave or unmount
 * - keyboard focus or pointer press immediately (cancelling any queued hover timer)
 *
 * Errors (sync throws or rejected promises) are swallowed so prefetching can never
 * interfere with primary click/keyboard navigation.
 */
export function useIntentPrefetch(
  prefetch: () => void | Promise<unknown>,
  options?: UseIntentPrefetchOptions,
): IntentPrefetchHandlers {
  const delayMs = options?.delayMs ?? DEFAULT_INTENT_PREFETCH_DELAY_MS;
  const enabled = options?.enabled ?? true;

  const prefetchRef = useRef(prefetch);
  prefetchRef.current = prefetch;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const delayRef = useRef(delayMs);
  delayRef.current = delayMs;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const runPrefetch = useCallback(() => {
    clearTimer();
    if (!enabledRef.current) return;
    try {
      const result = prefetchRef.current();
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        void Promise.resolve(result).catch(() => {});
      }
    } catch {
      // Prefetch is best-effort and must never disrupt navigation.
    }
  }, [clearTimer]);

  const onPointerEnter = useCallback(() => {
    if (!enabledRef.current) return;
    clearTimer();
    const delay = delayRef.current;
    if (delay <= 0) {
      runPrefetch();
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      runPrefetch();
    }, delay);
  }, [clearTimer, runPrefetch]);

  const onPointerLeave = useCallback(() => {
    clearTimer();
  }, [clearTimer]);

  const onFocus = useCallback(() => {
    runPrefetch();
  }, [runPrefetch]);

  const onPointerDown = useCallback(() => {
    runPrefetch();
  }, [runPrefetch]);

  useEffect(() => {
    if (!enabled) clearTimer();
  }, [enabled, clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  return useMemo(
    () => ({
      onPointerEnter,
      onPointerLeave,
      onFocus,
      onPointerDown,
    }),
    [onPointerEnter, onPointerLeave, onFocus, onPointerDown],
  );
}
