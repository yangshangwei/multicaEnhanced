import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isDaemonAttentionState,
  useLocalDaemonStatus,
  type DaemonSupervisorState,
} from "./use-local-daemon-status";

type DaemonStatusCallback = (status: {
  state?: string;
  daemonId?: string;
  deviceName?: string;
}) => void;

function setWindowDaemonAPI(
  api:
    | {
        getStatus?: () => Promise<{ state?: string; daemonId?: string; deviceName?: string }>;
        onStatusChange?: (cb: DaemonStatusCallback) => () => void;
      }
    | undefined,
) {
  Object.defineProperty(window, "daemonAPI", {
    configurable: true,
    writable: true,
    value: api,
  });
}

describe("isDaemonAttentionState", () => {
  it.each<[DaemonSupervisorState | null, boolean]>([
    ["stopped", true],
    ["cli_not_found", true],
    ["recovery_paused", true],
    ["auth_expired", true],
    ["running", false],
    ["starting", false],
    ["stopping", false],
    ["installing_cli", false],
    [null, false],
  ])("classifies %s as attention=%s", (state, expected) => {
    expect(isDaemonAttentionState(state)).toBe(expected);
  });
});

describe("useLocalDaemonStatus", () => {
  afterEach(() => {
    setWindowDaemonAPI(undefined);
  });

  it("returns unavailable defaults on Web when window.daemonAPI is absent", () => {
    setWindowDaemonAPI(undefined);
    const { result } = renderHook(() => useLocalDaemonStatus());
    expect(result.current).toEqual({
      daemonId: null,
      deviceName: null,
      running: false,
      state: null,
      available: false,
    });
  });

  it("reads initial Desktop daemon status and reacts to live onStatusChange transitions", async () => {
    let listener: DaemonStatusCallback | null = null;
    const unsubscribe = vi.fn();
    setWindowDaemonAPI({
      getStatus: vi.fn().mockResolvedValue({
        state: "running",
        daemonId: "daemon-1",
        deviceName: "Workstation",
      }),
      onStatusChange: vi.fn((cb: DaemonStatusCallback) => {
        listener = cb;
        return unsubscribe;
      }),
    });

    const { result, unmount } = renderHook(() => useLocalDaemonStatus());

    await waitFor(() => {
      expect(result.current).toEqual({
        daemonId: "daemon-1",
        deviceName: "Workstation",
        running: true,
        state: "running",
        available: true,
      });
    });

    act(() => {
      listener?.({ state: "stopped", daemonId: "daemon-1", deviceName: "Workstation" });
    });
    expect(result.current).toMatchObject({ running: false, state: "stopped", available: true });

    act(() => {
      listener?.({ state: "auth_expired", daemonId: "daemon-1", deviceName: "Workstation" });
    });
    expect(result.current).toMatchObject({ running: false, state: "auth_expired", available: true });

    act(() => {
      listener?.({ state: "recovery_paused", daemonId: "daemon-1", deviceName: "Workstation" });
    });
    expect(result.current).toMatchObject({ running: false, state: "recovery_paused", available: true });

    act(() => {
      listener?.({ state: "future_unknown_state", daemonId: "daemon-1", deviceName: "Workstation" });
    });
    expect(result.current).toMatchObject({ running: false, state: null, available: true });

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("ignores a late getStatus resolution after unmount", async () => {
    let resolveStatus!: (s: { state: string; daemonId: string }) => void;
    const unsubscribe = vi.fn();
    setWindowDaemonAPI({
      getStatus: vi.fn(
        () =>
          new Promise<{ state: string; daemonId: string }>((resolve) => {
            resolveStatus = resolve;
          }),
      ),
      onStatusChange: vi.fn(() => unsubscribe),
    });

    const { result, unmount } = renderHook(() => useLocalDaemonStatus());
    expect(result.current.available).toBe(true);

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();

    await act(async () => {
      resolveStatus({ state: "running", daemonId: "late-daemon" });
      await Promise.resolve();
    });
    expect(result.current.daemonId).toBeNull();
  });
});
