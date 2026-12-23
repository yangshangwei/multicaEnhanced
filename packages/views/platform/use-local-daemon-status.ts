"use client";

import { useEffect, useState } from "react";

export type DaemonSupervisorState =
  | "running"
  | "stopped"
  | "starting"
  | "stopping"
  | "installing_cli"
  | "cli_not_found"
  | "recovery_paused"
  | "auth_expired";

const KNOWN_DAEMON_STATES = new Set<DaemonSupervisorState>([
  "running",
  "stopped",
  "starting",
  "stopping",
  "installing_cli",
  "cli_not_found",
  "recovery_paused",
  "auth_expired",
]);

const DAEMON_ATTENTION_STATES = new Set<DaemonSupervisorState>([
  "stopped",
  "cli_not_found",
  "recovery_paused",
  "auth_expired",
]);

/** Returns true when the local desktop daemon requires user action to run tasks. */
export function isDaemonAttentionState(state: DaemonSupervisorState | null): boolean {
  return state !== null && DAEMON_ATTENTION_STATES.has(state);
}

/** Subset of the daemonAPI status shape that shared UI consumes.
 *  Redeclared here so this hook doesn't depend on the desktop preload types. */
export interface LocalDaemonStatus {
  daemonId: string | null;
  deviceName: string | null;
  running: boolean;
  state: DaemonSupervisorState | null;
  /** True when `window.daemonAPI` is exposed by the Desktop shell; false on Web. */
  available: boolean;
}

interface DaemonStatusLike {
  state?: string;
  daemonId?: string;
  deviceName?: string;
}

interface DaemonAPILike {
  getStatus?: () => Promise<DaemonStatusLike>;
  onStatusChange?: (cb: (s: DaemonStatusLike) => void) => () => void;
}

function readDaemonAPI(): DaemonAPILike | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { daemonAPI?: DaemonAPILike }).daemonAPI;
}

function normalizeDaemonState(raw: string | undefined): DaemonSupervisorState | null {
  if (!raw) return null;
  return KNOWN_DAEMON_STATES.has(raw as DaemonSupervisorState)
    ? (raw as DaemonSupervisorState)
    : null;
}

function toStatus(s: DaemonStatusLike | undefined, available: boolean): LocalDaemonStatus {
  if (!s) {
    return {
      daemonId: null,
      deviceName: null,
      running: false,
      state: null,
      available,
    };
  }
  const state = normalizeDaemonState(s.state);
  return {
    daemonId: s.daemonId ?? null,
    deviceName: s.deviceName ?? null,
    running: state === "running",
    state,
    available,
  };
}

const INITIAL_STATUS: LocalDaemonStatus = {
  daemonId: null,
  deviceName: null,
  running: false,
  state: null,
  available: false,
};

/**
 * Live snapshot of the desktop's local daemon: the daemon_id it registers
 * under, the OS device name, its supervisor state, and whether the supervisor
 * is currently running.
 *
 * On web (no `window.daemonAPI`) every field is null/false — components can
 * unconditionally call this hook and branch on `available` or `daemonId`.
 *
 * The initial paint reads `getStatus()` once so the UI doesn't flash a
 * "no daemon" state while waiting for the first push from `onStatusChange`.
 */
export function useLocalDaemonStatus(): LocalDaemonStatus {
  const [status, setStatus] = useState<LocalDaemonStatus>(INITIAL_STATUS);

  useEffect(() => {
    const api = readDaemonAPI();
    if (!api) return;
    let cancelled = false;
    setStatus((prev) => (prev.available ? prev : { ...prev, available: true }));
    if (api.getStatus) {
      api
        .getStatus()
        .then((s) => {
          if (!cancelled) setStatus(toStatus(s, true));
        })
        .catch(() => {
          // Ignore — onStatusChange will populate once the daemon comes up.
        });
    }
    const unsubscribe = api.onStatusChange?.((s) => {
      if (!cancelled) setStatus(toStatus(s, true));
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  return status;
}
