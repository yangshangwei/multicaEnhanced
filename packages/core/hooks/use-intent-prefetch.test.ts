/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  DEFAULT_INTENT_PREFETCH_DELAY_MS,
  useIntentPrefetch,
} from "./use-intent-prefetch";

describe("useIntentPrefetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels hover prefetch when pointer leaves before the 65ms dwell threshold", () => {
    const prefetch = vi.fn();
    const { result } = renderHook(() => useIntentPrefetch(prefetch));

    act(() => {
      result.current.onPointerEnter();
    });
    act(() => {
      vi.advanceTimersByTime(DEFAULT_INTENT_PREFETCH_DELAY_MS - 1);
    });
    expect(prefetch).not.toHaveBeenCalled();

    act(() => {
      result.current.onPointerLeave();
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("fires once after hovering for at least 65ms", () => {
    const prefetch = vi.fn();
    const { result } = renderHook(() => useIntentPrefetch(prefetch));

    act(() => {
      result.current.onPointerEnter();
    });
    act(() => {
      vi.advanceTimersByTime(DEFAULT_INTENT_PREFETCH_DELAY_MS);
    });

    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("fires immediately on focus and cancels any queued hover timer", () => {
    const prefetch = vi.fn();
    const { result } = renderHook(() => useIntentPrefetch(prefetch));

    act(() => {
      result.current.onPointerEnter();
    });
    act(() => {
      vi.advanceTimersByTime(20);
      result.current.onFocus();
    });
    expect(prefetch).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("fires immediately on pointerDown and cancels any queued hover timer", () => {
    const prefetch = vi.fn();
    const { result } = renderHook(() => useIntentPrefetch(prefetch));

    act(() => {
      result.current.onPointerEnter();
    });
    act(() => {
      vi.advanceTimersByTime(30);
      result.current.onPointerDown();
    });
    expect(prefetch).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("does not trigger when disabled and cancels pending hover timers when disabled flips false", () => {
    const prefetch = vi.fn();
    const { result, rerender } = renderHook(
      ({ enabled }) => useIntentPrefetch(prefetch, { enabled }),
      { initialProps: { enabled: false } },
    );

    act(() => {
      result.current.onPointerEnter();
      result.current.onFocus();
      result.current.onPointerDown();
      vi.advanceTimersByTime(200);
    });
    expect(prefetch).not.toHaveBeenCalled();

    rerender({ enabled: true });
    act(() => {
      result.current.onPointerEnter();
    });
    rerender({ enabled: false });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("clears a pending hover timer on unmount", () => {
    const prefetch = vi.fn();
    const { result, unmount } = renderHook(() => useIntentPrefetch(prefetch));

    act(() => {
      result.current.onPointerEnter();
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(prefetch).not.toHaveBeenCalled();
  });

  it("swallows synchronous throws and rejected promises", async () => {
    const syncThrow = vi.fn(() => {
      throw new Error("sync boom");
    });
    const { result: syncResult } = renderHook(() => useIntentPrefetch(syncThrow));
    expect(() => {
      act(() => {
        syncResult.current.onFocus();
      });
    }).not.toThrow();
    expect(syncThrow).toHaveBeenCalledTimes(1);

    const asyncReject = vi.fn(() => Promise.reject(new Error("async boom")));
    const { result: asyncResult } = renderHook(() => useIntentPrefetch(asyncReject));
    act(() => {
      asyncResult.current.onPointerDown();
    });
    await Promise.resolve();
    expect(asyncReject).toHaveBeenCalledTimes(1);
  });

  it("supports custom delayMs including zero delay", () => {
    const prefetch = vi.fn();
    const { result } = renderHook(() => useIntentPrefetch(prefetch, { delayMs: 0 }));

    act(() => {
      result.current.onPointerEnter();
    });
    expect(prefetch).toHaveBeenCalledTimes(1);
  });
});
