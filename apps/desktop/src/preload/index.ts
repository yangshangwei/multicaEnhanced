import { APPEARANCE_CHANNELS, type AppearanceAPI, type AppearanceSnapshot } from "../shared/appearance";
import type { LocalSourceCodeAdapter } from "@multica/core/source-code/transport";
import {
  AI_ASSIST_CHANNELS,
  type AIAssistConfigPatch,
  type AIAssistConfigSnapshot,
  type AIAssistDataBoundaryPolicy,
  type AIAssistHealthSnapshot,
  type AIAssistListModelsResult,
  type AIAssistProviderInput,
  type AIAssistServerOutcomeReport,
  type AIAssistStreamIpcEvent,
  type AIAssistStreamStartPayload,
  type AIAssistTestResult,
} from "../shared/ai-assist";
import type { DaemonReauthResult } from "../shared/daemon-types";
import type { InstallationMetadataProof } from "../shared/managed-installation";
import { contextBridge, ipcRenderer } from "electron";
import { electronAPI } from "@electron-toolkit/preload";
import type { RuntimeConfigResult } from "../shared/runtime-config";
import type { DeviceIdentity } from "../shared/device-identity";
import type { FreezeBreadcrumb } from "../shared/freeze-breadcrumb";
import type {
  ManualUpdateCheckResult,
  UpdaterPreferences,
  UpdateStatus,
} from "../shared/updater-types";
import {
  RENDERER_ROUTE_CONTEXT_CHANNEL,
  type RendererRouteContextInput,
} from "../shared/renderer-route-context";
import {
  isNavigationGesture,
  NAVIGATION_GESTURE_CHANNEL,
  type NavigationGesture,
} from "../shared/navigation-gestures";
import {
  readDesktopWindowContext,
  type IssueWindowRequest,
} from "../shared/issue-window";
import { readDesktopBootConfig } from "../shared/boot-config";
import {
  ISSUE_WINDOW_COLLECT_SEED_CHANNEL,
  ISSUE_WINDOW_CONSUME_SEED_CHANNEL,
  ISSUE_WINDOW_SEED_RESULT_CHANNEL,
  type IssueWindowSeedSnapshot,
} from "../shared/issue-window-seed";
import { AUTH_SESSION_STATE_CHANNEL } from "../shared/auth-session";
import type {
  DaemonStatus,
  DaemonTaskTiming,
  LocalRuntimeProbe,
} from "../shared/daemon-types";
import {
  MAIN_RENDERER_CHANNEL_STATE_CHANNEL,
  type MainRendererMessageChannel,
} from "../shared/main-renderer-messages";
import {
  CLOSE_BEHAVIOR_CHANNELS,
  type CloseBehavior,
  type CloseBehaviorPromptRequest,
  type CloseBehaviorPromptResult,
  type CloseBehaviorSetResult,
} from "../shared/close-behavior";
import {
  LOGIN_CREDENTIALS_CHANNELS,
  type DesktopLoginCredentialsAPI,
} from "../shared/login-credentials";

// Synchronously fetch app metadata from main at preload time so the renderer
// can pass it into CoreProvider during the initial render — the alternative
// (async ipc.invoke) would race the ApiClient construction in initCore and
// the first few HTTP requests would go out without X-Client-Version/OS.
function fetchAppInfo(): { version: string; os: "macos" | "windows" | "linux" | "unknown" } {
  try {
    const info = ipcRenderer.sendSync("app:get-info") as
      | { version: string; os: "macos" | "windows" | "linux" | "unknown" }
      | undefined;
    if (info && typeof info.version === "string" && typeof info.os === "string") return info;
  } catch {
    // fall through
  }
  // Fallback: derive OS from process.platform; version unknown.
  const p = process.platform;
  const os: "macos" | "windows" | "linux" | "unknown" =
    p === "darwin" ? "macos" : p === "win32" ? "windows" : p === "linux" ? "linux" : "unknown";
  return { version: "unknown", os };
}

function fetchRuntimeConfig(): RuntimeConfigResult {
  try {
    const result = ipcRenderer.sendSync("runtime-config:get") as RuntimeConfigResult | undefined;
    if (result && typeof result === "object" && "ok" in result) return result;
  } catch (err) {
    return {
      ok: false,
      error: {
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
  return { ok: false, error: { message: "Runtime config unavailable" } };
}

function fetchDeviceIdentity(): DeviceIdentity | null {
  try {
    const identity = ipcRenderer.sendSync("device-identity:get") as
      | DeviceIdentity
      | null
      | undefined;
    if (identity && typeof identity.deviceId === "string") return identity;
  } catch {
    // Main could not resolve one. The renderer treats a missing identity as
    // "no device auth", which is the login page — the same place it would end
    // up on a deployment that does not offer it.
  }
  return null;
}

const bootConfig = readDesktopBootConfig(process.argv);
const appInfo = bootConfig?.appInfo ?? fetchAppInfo();
const runtimeConfig = fetchRuntimeConfig();
const deviceIdentity = bootConfig ? bootConfig.deviceIdentity : fetchDeviceIdentity();
const windowContext = readDesktopWindowContext(process.argv);
const issueWindowSeed: IssueWindowSeedSnapshot | null =
  windowContext.kind === "issue"
    ? (() => {
        try {
          return (ipcRenderer.sendSync(ISSUE_WINDOW_CONSUME_SEED_CHANNEL) as IssueWindowSeedSnapshot | null) ?? null;
        } catch {
          return null;
        }
      })()
    : null;

// Read the OS-preferred locale that main injected via additionalArguments.
// Zero IPC, zero blocking — process.argv is populated before preload runs.
function fetchSystemLocale(): string {
  const arg = process.argv.find((a) => a.startsWith("--multica-locale="));
  return arg?.split("=")[1] ?? "en";
}

const systemLocale = fetchSystemLocale();

function subscribeToMainRendererChannel<T>(
  channel: MainRendererMessageChannel,
  callback: (payload: T) => void,
): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) =>
    callback(payload);
  ipcRenderer.on(channel, handler);
  ipcRenderer.send(MAIN_RENDERER_CHANNEL_STATE_CHANNEL, {
    channel,
    ready: true,
  });
  return () => {
    ipcRenderer.removeListener(channel, handler);
    ipcRenderer.send(MAIN_RENDERER_CHANNEL_STATE_CHANNEL, {
      channel,
      ready: false,
    });
  };
}

let cachedAppearance: AppearanceSnapshot | null = bootConfig?.appearance ?? null;
ipcRenderer.on(APPEARANCE_CHANNELS.changed, (_event, snapshot: AppearanceSnapshot) => {
  if (!cachedAppearance || snapshot.revision >= cachedAppearance.revision) {
    cachedAppearance = snapshot;
  }
});

const appearance: AppearanceAPI = {
  get: () => {
    if (cachedAppearance) return cachedAppearance;
    const snap = ipcRenderer.sendSync(APPEARANCE_CHANNELS.get) as AppearanceSnapshot;
    cachedAppearance = snap;
    return snap;
  },
  initialize: (legacy) => {
    const snap = ipcRenderer.sendSync(APPEARANCE_CHANNELS.initialize, legacy) as AppearanceSnapshot;
    cachedAppearance = snap;
    return snap;
  },
  set: async (patch) => {
    const snap = await ipcRenderer.invoke(APPEARANCE_CHANNELS.set, patch) as AppearanceSnapshot;
    if (!cachedAppearance || snap.revision >= cachedAppearance.revision) {
      cachedAppearance = snap;
    }
    return snap;
  },
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: AppearanceSnapshot) => {
      if (!cachedAppearance || snapshot.revision >= cachedAppearance.revision) {
        cachedAppearance = snapshot;
      }
      callback(snapshot);
    };
    ipcRenderer.on(APPEARANCE_CHANNELS.changed, handler);
    return () => ipcRenderer.removeListener(APPEARANCE_CHANNELS.changed, handler);
  },
};

const desktopAPI = {
  appearance,
  /** App version + normalized OS. Read once at preload time so the renderer
   *  can use it synchronously when initializing the API client. */
  appInfo,
  /** OS-preferred locale (BCP 47), passed from main via additionalArguments.
   *  Used by the renderer's LocaleAdapter as the system-preference signal. */
  systemLocale,
  /** Subscribe to OS language changes detected after boot. The renderer
   *  decides whether to act (no-op when the user has an explicit Settings
   *  choice). Returns an unsubscribe function. */
  onSystemLocaleChanged: (callback: (locale: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, locale: string) =>
      callback(locale);
    ipcRenderer.on("locale:system-changed", handler);
    return () => {
      ipcRenderer.removeListener("locale:system-changed", handler);
    };
  },
  /** Validated runtime endpoint config, or a blocking config error. */
  runtimeConfig,
  testRuntimeConfig: (apiUrl: string) => ipcRenderer.invoke("runtime-config:test", apiUrl),
  openRuntimeConfigEditor: () => ipcRenderer.invoke("runtime-config:open-editor"),
  onRuntimeConfigEditorOpen: (callback: () => void) =>
    subscribeToMainRendererChannel("runtime-config:edit", () => callback()),
  onRuntimeConfigReset: (callback: () => Promise<void>): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: number) => {
      void Promise.resolve().then(callback).then(
        () => ipcRenderer.send("runtime-config:reset-result", { id, ok: true }),
        () => ipcRenderer.send("runtime-config:reset-result", { id, ok: false }),
      );
    };
    ipcRenderer.on("runtime-config:reset", listener);
    return () => ipcRenderer.removeListener("runtime-config:reset", listener);
  },
  saveRuntimeConfig: (input: { apiUrl: string; appUrl?: string; wsUrl?: string }) =>
    ipcRenderer.invoke("runtime-config:save", input),
  /** Stable identity of this installation, used only on deployments that
   *  declare intranet device auth. Null when main could not resolve one. */
  deviceIdentity,
  /** Identifies whether this renderer owns the main tabbed window or a
   *  dedicated issue window, parsed from validated launch arguments. */
  windowContext,
  /** One-shot non-sensitive cache snapshot handed from the opener window to a
   *  dedicated issue window. Always null for the main window. */
  issueWindowSeed,
  /** Subscribe the main window to collect a cache snapshot when opening a
   *  dedicated issue window. */
  onIssueWindowSeedRequest: (
    callback: (path: string) => IssueWindowSeedSnapshot | null,
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { requestId?: number; path?: string } | undefined,
    ) => {
      if (!payload || typeof payload.requestId !== "number" || typeof payload.path !== "string") {
        return;
      }
      let seed: IssueWindowSeedSnapshot | null = null;
      try {
        seed = callback(payload.path);
      } catch {
        seed = null;
      }
      ipcRenderer.send(ISSUE_WINDOW_SEED_RESULT_CHANNEL, {
        requestId: payload.requestId,
        seed,
      });
    };
    ipcRenderer.on(ISSUE_WINDOW_COLLECT_SEED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(ISSUE_WINDOW_COLLECT_SEED_CHANNEL, handler);
  },
  /** Read any freeze/crash breadcrumb left by a previous session, so the
   *  renderer can flush it to telemetry on boot. Returns null when there's
   *  nothing pending (the normal case). Reading does not consume it — call
   *  `ackFreeze` once the event is on the wire. */
  getLastFreeze: (): FreezeBreadcrumb | null => {
    try {
      return ipcRenderer.sendSync("freeze:get-last") as FreezeBreadcrumb | null;
    } catch {
      return null;
    }
  },
  getLastFreezeAsync: async (): Promise<FreezeBreadcrumb | null> => {
    try {
      return (await ipcRenderer.invoke("freeze:get-last-async")) as FreezeBreadcrumb | null;
    } catch {
      return null;
    }
  },
  /** Retire the breadcrumb with this exact timestamp after its event has been
   *  handed to analytics. Anything left unacknowledged is retried next boot. */
  ackFreeze: (ts: number) => ipcRenderer.send("freeze:ack", ts),
  /** Report only the resolved user id (never a token) so main can close
   *  dedicated issue windows that belong to an old account. */
  reportAuthSession: (userId: string | null) =>
    ipcRenderer.send(AUTH_SESSION_STATE_CHANNEL, userId),
  /** Listen for auth token delivered via deep link */
  onAuthToken: (callback: (token: string) => void) =>
    subscribeToMainRendererChannel("auth:token", callback),
  /** Listen for account destinations delivered through the main window. */
  onAccountOpen: (callback: (path: string) => void) =>
    subscribeToMainRendererChannel("account:open", callback),
  openAccount: (path: string) => ipcRenderer.invoke("window:open-account", path),
  /** Listen for invitation IDs delivered via deep link */
  onInviteOpen: (callback: (invitationId: string) => void) =>
    subscribeToMainRendererChannel("invite:open", callback),
  /** Open a URL in the default browser */
  openExternal: (url: string) => ipcRenderer.invoke("shell:openExternal", url),
  /** Download a file by URL through Electron's native download system.
   *  Shows a save dialog and saves to disk. Unlike openExternal, this
   *  avoids browser rendering of HTML files on Linux.
   *  On non-desktop platforms this property is undefined. */
  downloadURL: (url: string) => ipcRenderer.invoke("file:download-url", url),
  /** Toggle immersive mode — hide macOS traffic lights for full-screen modals */
  setImmersiveMode: (immersive: boolean) =>
    ipcRenderer.invoke("window:setImmersive", immersive),
  /**
   * Show a native OS notification for a new inbox item. Fired from the
   * renderer only when the app is unfocused — in-focus feedback is the
   * inbox sidebar's unread styling. `slug`, `itemId`, and `issueKey` are
   * all round-tripped on click: slug pins routing to the source workspace
   * (the user may switch workspaces before clicking the banner), itemId
   * lets the renderer mark the row read, issueKey maps to the inbox URL
   * param.
   */
  showNotification: (payload: {
    slug: string;
    itemId: string;
    issueKey: string;
    title: string;
    body: string;
  }) => ipcRenderer.send("notification:show", payload),
  /**
   * Update the OS dock / taskbar unread badge. Pass 0 to clear. Values
   * above 99 render as "99+" (capping is handled in the main process).
   */
  setUnreadBadge: (count: number) =>
    ipcRenderer.send("badge:set", Math.max(0, Math.floor(count))),
  /**
   * Subscribe to "open this inbox row" requests sent by the main process
   * when the user clicks an OS notification banner. Returns an unsubscribe
   * function. The payload echoes the `slug`, `itemId`, and `issueKey` that
   * were passed to `showNotification`.
   */
  onInboxOpen: (
    callback: (payload: {
      slug: string;
      itemId: string;
      issueKey: string;
    }) => void,
  ) => subscribeToMainRendererChannel("inbox:open", callback),
  /** Listen for native macOS back/forward swipe gestures. */
  onNavigationGesture: (callback: (gesture: NavigationGesture) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, gesture: unknown) => {
      if (isNavigationGesture(gesture)) callback(gesture);
    };
    ipcRenderer.on(NAVIGATION_GESTURE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(NAVIGATION_GESTURE_CHANNEL, handler);
    };
  },
  /** Report the renderer's memory-router path for recovery diagnostics. */
  setRendererRouteContext: (context: RendererRouteContextInput) =>
    ipcRenderer.send(RENDERER_ROUTE_CONTEXT_CHANNEL, context),
  sourceCode: {
    inspect: (request) => ipcRenderer.invoke("source-code:inspect", request),
    tree: (request) => ipcRenderer.invoke("source-code:tree", request),
    file: (request) => ipcRenderer.invoke("source-code:file", request),
    search: (request) => {
      const { signal, ...payload } = request;
      if (signal?.aborted) {
        return Promise.reject(new DOMException("Aborted", "AbortError"));
      }
      const requestId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const onAbort = () => {
        ipcRenderer.send("source-code:cancel", requestId);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      return ipcRenderer
        .invoke("source-code:search", { ...payload, requestId })
        .finally(() => {
          signal?.removeEventListener("abort", onAbort);
        });
    },
    branches: (request) => ipcRenderer.invoke("source-code:branches", request),
    commits: (request) => ipcRenderer.invoke("source-code:commits", request),
    diff: (request) => ipcRenderer.invoke("source-code:diff", request),
  } satisfies LocalSourceCodeAdapter,
  /** Open the OS folder picker and return the chosen absolute path. */
  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke("local-directory:pick", defaultPath),
  /** Validate that a path is an existing readable+writable directory. */
  validateLocalDirectory: (path: string) =>
    ipcRenderer.invoke("local-directory:validate", path),
  /** Listen for Cmd/Ctrl+W tab-close requests from the main process.
   *  The renderer should close the active tab; if it was the last tab,
   *  call `closeWindow()` to dismiss the window. Returns an unsubscribe fn. */
  onCloseActiveTab: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on("tab:close-active", handler);
    return () => {
      ipcRenderer.removeListener("tab:close-active", handler);
    };
  },
  /** Listen for Cmd/Ctrl+, requests to open Settings. Only the main window
   *  subscribes — main delivers the chord there even when it was pressed in
   *  an issue window, because Settings is a tab. Returns an unsubscribe fn. */
  onOpenSettings: (callback: () => void) =>
    subscribeToMainRendererChannel("settings:open", () => callback()),
  /** Ask the main process to close the window (used after closing the last tab). */
  closeWindow: () => ipcRenderer.send("window:close"),
  aiAssist: {
    getState: () => ipcRenderer.invoke(AI_ASSIST_CHANNELS.getState) as Promise<AIAssistConfigSnapshot>,
    updateConfig: (patch: AIAssistConfigPatch) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.updateConfig, patch) as Promise<AIAssistConfigSnapshot>,
    upsertProvider: (input: AIAssistProviderInput) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.upsertProvider, input) as Promise<AIAssistConfigSnapshot>,
    deleteProvider: (id: string) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.deleteProvider, id) as Promise<AIAssistConfigSnapshot>,
    reorderProviders: (orderedIds: string[]) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.reorderProviders, orderedIds) as Promise<AIAssistConfigSnapshot>,
    testProvider: (args: {
      providerId?: string;
      baseUrl?: string;
      model?: string;
      apiKey?: string;
      supportsStreaming?: boolean;
      policy?: AIAssistDataBoundaryPolicy;
    }) => ipcRenderer.invoke(AI_ASSIST_CHANNELS.testProvider, args) as Promise<AIAssistTestResult>,
    listModels: (args: {
      providerId?: string;
      baseUrl?: string;
      apiKey?: string;
      policy?: AIAssistDataBoundaryPolicy;
    }) => ipcRenderer.invoke(AI_ASSIST_CHANNELS.listModels, args) as Promise<AIAssistListModelsResult>,
    getHealth: () => ipcRenderer.invoke(AI_ASSIST_CHANNELS.getHealth) as Promise<AIAssistHealthSnapshot>,
    reportServerOutcome: (report: AIAssistServerOutcomeReport) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.reportServerOutcome, report) as Promise<AIAssistHealthSnapshot>,
    resetCircuit: (providerId: string) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.resetCircuit, providerId) as Promise<AIAssistHealthSnapshot>,
    streamStart: (payload: AIAssistStreamStartPayload) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.streamStart, payload) as Promise<{ started: boolean }>,
    streamCancel: (requestId: string) =>
      ipcRenderer.invoke(AI_ASSIST_CHANNELS.streamCancel, requestId) as Promise<boolean>,
    onStreamEvent: (callback: (event: AIAssistStreamIpcEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, ev: AIAssistStreamIpcEvent) => callback(ev);
      ipcRenderer.on(AI_ASSIST_CHANNELS.streamEvent, handler);
      return () => ipcRenderer.removeListener(AI_ASSIST_CHANNELS.streamEvent, handler);
    },
    onStateChange: (callback: (snapshot: AIAssistConfigSnapshot) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snap: AIAssistConfigSnapshot) => callback(snap);
      ipcRenderer.on(AI_ASSIST_CHANNELS.stateChanged, handler);
      return () => ipcRenderer.removeListener(AI_ASSIST_CHANNELS.stateChanged, handler);
    },
    onHealthChange: (callback: (health: AIAssistHealthSnapshot) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snap: AIAssistHealthSnapshot) => callback(snap);
      ipcRenderer.on(AI_ASSIST_CHANNELS.healthChanged, handler);
      return () => ipcRenderer.removeListener(AI_ASSIST_CHANNELS.healthChanged, handler);
    },
  },
  /** Open a validated issue-detail route in a dedicated native window. */
  openIssueWindow: (request: IssueWindowRequest) =>
    ipcRenderer.invoke("window:open-issue", request),
  /** OS-encrypted per-server login credential storage (plaintext never sent on load). */
  loginCredentials: {
    load: (apiUrl: string) =>
      ipcRenderer.invoke(LOGIN_CREDENTIALS_CHANNELS.load, apiUrl),
    resolvePassword: (apiUrl: string, username: string) =>
      ipcRenderer.invoke(LOGIN_CREDENTIALS_CHANNELS.resolvePassword, { apiUrl, username }),
    save: (input) =>
      ipcRenderer.invoke(LOGIN_CREDENTIALS_CHANNELS.save, input),
    clear: (apiUrl: string) =>
      ipcRenderer.invoke(LOGIN_CREDENTIALS_CHANNELS.clear, apiUrl),
    syncPassword: (input) =>
      ipcRenderer.invoke(LOGIN_CREDENTIALS_CHANNELS.syncPassword, input),
  } satisfies DesktopLoginCredentialsAPI,
};

const daemonAPI = {
  endInstallationSession: (): Promise<void> => ipcRenderer.invoke("daemon:end-installation-session"),
  getInstallationMetadata: (): Promise<InstallationMetadataProof | null> => ipcRenderer.invoke("daemon:get-installation-metadata"),
  onInstallationMetadata: (callback: (value: InstallationMetadataProof | null) => void) => {
    const handler = (_: unknown, value: InstallationMetadataProof | null) => callback(value);
    ipcRenderer.on("daemon:installation-metadata", handler);
    return () => ipcRenderer.removeListener("daemon:installation-metadata", handler);
  },
  refreshManagedWorkspaces: (): Promise<{ managed: boolean; accepted: boolean }> => ipcRenderer.invoke("daemon:refresh-managed-workspaces"),

  start: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:start"),
  stop: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:stop"),
  restart: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:restart"),
  getStatus: (): Promise<DaemonStatus> =>
    ipcRenderer.invoke("daemon:get-status"),
  getTimings: (): Promise<DaemonTaskTiming[]> =>
    ipcRenderer.invoke("daemon:get-timings"),
  probeRuntimes: (): Promise<LocalRuntimeProbe> =>
    ipcRenderer.invoke("daemon:probe-runtimes"),
  getHostName: (): Promise<string> =>
    ipcRenderer.invoke("daemon:get-host-name"),
  onStatusChange: (callback: (status: DaemonStatus) => void) => {
    const handler = (_: unknown, status: DaemonStatus) => callback(status);
    ipcRenderer.on("daemon:status", handler);
    return () => ipcRenderer.removeListener("daemon:status", handler);
  },
  setTargetApiUrl: (url: string): Promise<void> =>
    ipcRenderer.invoke("daemon:set-target-api-url", url),
  syncToken: (token: string, userId: string): Promise<void> =>
    ipcRenderer.invoke("daemon:sync-token", token, userId),
  clearToken: (): Promise<void> =>
    ipcRenderer.invoke("daemon:clear-token"),
  reauthenticate: (
    token: string,
    userId: string,
  ): Promise<DaemonReauthResult> =>
    ipcRenderer.invoke("daemon:reauthenticate", token, userId),
  getCliPath: (): Promise<string | null> =>
    ipcRenderer.invoke("daemon:get-cli-path"),
  getPrefs: (): Promise<{ autoStart: boolean; autoStop: boolean }> =>
    ipcRenderer.invoke("daemon:get-prefs"),
  setPrefs: (prefs: Partial<{ autoStart: boolean; autoStop: boolean }>): Promise<{ autoStart: boolean; autoStop: boolean }> =>
    ipcRenderer.invoke("daemon:set-prefs", prefs),
  autoStart: (): Promise<void> =>
    ipcRenderer.invoke("daemon:auto-start"),
  retryInstall: (): Promise<void> =>
    ipcRenderer.invoke("daemon:retry-install"),
  startLogStream: () => ipcRenderer.send("daemon:start-log-stream"),
  stopLogStream: () => ipcRenderer.send("daemon:stop-log-stream"),
  onLogLine: (callback: (line: string) => void) => {
    const handler = (_: unknown, line: string) => callback(line);
    ipcRenderer.on("daemon:log-line", handler);
    return () => ipcRenderer.removeListener("daemon:log-line", handler);
  },
  openLogFile: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("daemon:open-log-file"),
};

const updaterAPI = {
  getStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke("updater:get-status"),
  onStatus: (callback: (status: UpdateStatus) => void) => {
    const handler = (_: unknown, status: UpdateStatus) => callback(status);
    ipcRenderer.on("updater:status", handler);
    return () => ipcRenderer.removeListener("updater:status", handler);
  },
  onUpdateAvailable: (callback: (info: { version: string; releaseNotes?: string }) => void) => {
    const handler = (_: unknown, info: { version: string; releaseNotes?: string }) => callback(info);
    ipcRenderer.on("updater:update-available", handler);
    return () => ipcRenderer.removeListener("updater:update-available", handler);
  },
  onDownloadProgress: (callback: (progress: { percent: number }) => void) => {
    const handler = (_: unknown, progress: { percent: number }) => callback(progress);
    ipcRenderer.on("updater:download-progress", handler);
    return () => ipcRenderer.removeListener("updater:download-progress", handler);
  },
  onUpdateDownloaded: (
    callback: (info: { version: string; releaseNotes?: string }) => void,
  ) => {
    const handler = (_: unknown, info: { version: string; releaseNotes?: string }) =>
      callback(info);
    ipcRenderer.on("updater:update-downloaded", handler);
    return () => ipcRenderer.removeListener("updater:update-downloaded", handler);
  },
  downloadUpdate: () => ipcRenderer.invoke("updater:download"),
  installUpdate: () => ipcRenderer.invoke("updater:install"),
  getPreferences: (): Promise<UpdaterPreferences> =>
    ipcRenderer.invoke("updater:get-preferences"),
  setAutomaticUpdates: (enabled: boolean): Promise<UpdaterPreferences> =>
    ipcRenderer.invoke("updater:set-automatic-updates", enabled),
  checkForUpdates: (): Promise<ManualUpdateCheckResult> =>
    ipcRenderer.invoke("updater:check"),
};

const closeBehaviorAPI = {
  get: (): Promise<CloseBehavior> =>
    ipcRenderer.invoke(CLOSE_BEHAVIOR_CHANNELS.get),
  set: (value: CloseBehavior): Promise<CloseBehaviorSetResult> =>
    ipcRenderer.invoke(CLOSE_BEHAVIOR_CHANNELS.set, value),
  isTraySupported: (): Promise<boolean> =>
    ipcRenderer.invoke(CLOSE_BEHAVIOR_CHANNELS.isTraySupported),
  acknowledge: (requestId: string): void =>
    ipcRenderer.send(CLOSE_BEHAVIOR_CHANNELS.acknowledge, requestId),
  onPrompt: (
    handler: (req: CloseBehaviorPromptRequest) => void,
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      req: CloseBehaviorPromptRequest,
    ) => handler(req);
    ipcRenderer.on(CLOSE_BEHAVIOR_CHANNELS.prompt, listener);
    return () => {
      ipcRenderer.removeListener(CLOSE_BEHAVIOR_CHANNELS.prompt, listener);
    };
  },
  respond: (requestId: string, result: CloseBehaviorPromptResult): void =>
    ipcRenderer.send(CLOSE_BEHAVIOR_CHANNELS.respond, {
      requestId,
      action: result.action,
      remember: result.remember,
    }),
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld("electron", electronAPI);
  contextBridge.exposeInMainWorld("desktopAPI", desktopAPI);
  contextBridge.exposeInMainWorld("daemonAPI", daemonAPI);
  contextBridge.exposeInMainWorld("updater", updaterAPI);
  contextBridge.exposeInMainWorld("closeBehaviorAPI", closeBehaviorAPI);
} else {
  // @ts-expect-error - fallback for non-isolated context
  window.electron = electronAPI;
  // @ts-expect-error - fallback for non-isolated context
  window.desktopAPI = desktopAPI;
  // @ts-expect-error - fallback for non-isolated context
  window.daemonAPI = daemonAPI;
  // @ts-expect-error - fallback for non-isolated context
  window.updater = updaterAPI;
  // @ts-expect-error - fallback for non-isolated context
  window.closeBehaviorAPI = closeBehaviorAPI;
}
