import type { AppearanceAPI } from "../shared/appearance";
import type { LocalSourceCodeAdapter } from "@multica/core/source-code/transport";
import type {
  AIAssistConfigPatch,
  AIAssistConfigSnapshot,
  AIAssistDataBoundaryPolicy,
  AIAssistHealthSnapshot,
  AIAssistListModelsResult,
  AIAssistProviderInput,
  AIAssistServerOutcomeReport,
  AIAssistStreamIpcEvent,
  AIAssistStreamStartPayload,
  AIAssistTestResult,
} from "../shared/ai-assist";
import type { DaemonReauthResult } from "../shared/daemon-types";
import type { InstallationMetadataProof } from "../shared/managed-installation";
import { ElectronAPI } from "@electron-toolkit/preload";
import type { RuntimeConfig, RuntimeConfigResult } from "../shared/runtime-config";
import type { DeviceIdentity } from "../shared/device-identity";
import type { NavigationGesture } from "../shared/navigation-gestures";
import type { RendererRouteContextInput } from "../shared/renderer-route-context";
import type { FreezeBreadcrumb } from "../shared/freeze-breadcrumb";
import type {
  DesktopWindowContext,
  IssueWindowRequest,
} from "../shared/issue-window";
import type { IssueWindowSeedSnapshot } from "../shared/issue-window-seed";
import type {
  ManualUpdateCheckResult,
  UpdaterPreferences,
  UpdateStatus,
} from "../shared/updater-types";
import type {
  DaemonStatus,
  DaemonPrefs,
  DaemonTaskTiming,
  LocalRuntimeProbe,
} from "../shared/daemon-types";
import type {
  CloseBehavior,
  CloseBehaviorPromptRequest,
  CloseBehaviorPromptResult,
  CloseBehaviorSetResult,
} from "../shared/close-behavior";
import type { DesktopLoginCredentialsAPI } from "../shared/login-credentials";

interface DesktopAPI {
  appearance: AppearanceAPI;
  /** App version + normalized OS, captured synchronously at preload time. */
  appInfo: {
    version: string;
    os: "macos" | "windows" | "linux" | "unknown";
  };
  /** OS-preferred locale (BCP 47) injected by main via additionalArguments. */
  systemLocale: string;
  /** Subscribe to OS language changes detected after boot. Returns an unsubscribe function. */
  onSystemLocaleChanged: (callback: (locale: string) => void) => () => void;
  /** Validated runtime endpoint config, or a blocking config error. */
  runtimeConfig: RuntimeConfigResult;
  testRuntimeConfig: (apiUrl: string) => Promise<
    | { ok: true; latencyMs: number }
    | { ok: false; category: "invalid" | "dns" | "tls" | "timeout" | "http" | "redirect" | "network"; message: string }
  >;
  onRuntimeConfigReset: (callback: () => Promise<void>) => () => void;
  /** Focus main and request its endpoint editor without changing configuration. */
  openRuntimeConfigEditor: () => Promise<{ ok: boolean }>;
  onRuntimeConfigEditorOpen: (callback: () => void) => () => void;
  saveRuntimeConfig: (input: { apiUrl: string; appUrl?: string; wsUrl?: string }) => Promise<
    | { ok: true; config: RuntimeConfig }
    | { ok: false; message: string }
  >;
  /** Stable identity of this installation, used only where the server declares
   *  intranet device auth. Null when main could not resolve one. */
  deviceIdentity: DeviceIdentity | null;
  /** Main tabbed window or a dedicated issue-only window. */
  windowContext: DesktopWindowContext;
  /** One-shot non-sensitive cache snapshot handed from opener to issue window. */
  issueWindowSeed?: IssueWindowSeedSnapshot | null;
  /** Register main-window collector for dedicated issue window cache seeds. */
  onIssueWindowSeedRequest?: (
    callback: (path: string) => IssueWindowSeedSnapshot | null,
  ) => () => void;
  /** Read any freeze/crash breadcrumb from a previous session, so the renderer
   *  can flush it to telemetry on boot. Null when nothing's pending. Reading
   *  does not consume it — acknowledge with `ackFreeze`. */
  getLastFreeze: () => FreezeBreadcrumb | null;
  getLastFreezeAsync?: () => Promise<FreezeBreadcrumb | null>;
  /** Retire the breadcrumb with this exact timestamp once its event has been
   *  handed to analytics. Unacknowledged breadcrumbs are retried next boot. */
  ackFreeze: (ts: number) => void;
  /** Report the resolved account identity so stale issue windows can close. */
  reportAuthSession: (userId: string | null) => void;
  /** Listen for auth token delivered via deep link. Returns an unsubscribe function. */
  onAuthToken: (callback: (token: string) => void) => () => void;
  /** Listen for invitation IDs delivered via deep link. Returns an unsubscribe function. */
  onAccountOpen: (callback: (path: string) => void) => () => void;
  openAccount: (path: string) => Promise<{ ok: boolean }>;
  onInviteOpen: (callback: (invitationId: string) => void) => () => void;
  /** Open a URL in the default browser. */
  openExternal: (url: string) => Promise<void>;
  /** Download a file by URL through Electron's native download system.
   *  Shows a native save dialog. On non-desktop platforms this is undefined. */
  downloadURL: (url: string) => Promise<void>;
  /** Hide macOS traffic lights for full-screen modals; restore when false. */
  setImmersiveMode: (immersive: boolean) => Promise<void>;
  /** Show a native OS notification for a new inbox item. */
  showNotification: (payload: {
    slug: string;
    itemId: string;
    issueKey: string;
    title: string;
    body: string;
  }) => void;
  /** Update the OS dock / taskbar unread badge. Pass 0 to clear. */
  setUnreadBadge: (count: number) => void;
  /** Listen for "open inbox row" requests from notification clicks. Returns an unsubscribe function. */
  onInboxOpen: (
    callback: (payload: {
      slug: string;
      itemId: string;
      issueKey: string;
    }) => void,
  ) => () => void;
  /** Listen for native macOS back/forward swipe gestures. Returns an unsubscribe function. */
  onNavigationGesture: (callback: (gesture: NavigationGesture) => void) => () => void;
  /** Report the renderer's memory-router path for recovery diagnostics. */
  setRendererRouteContext: (context: RendererRouteContextInput) => void;
  sourceCode: LocalSourceCodeAdapter;
  /** Open the OS folder picker and return the chosen absolute path.
   *  Used by the Project settings "Add local directory" flow. */
  pickDirectory: (
    defaultPath?: string,
  ) => Promise<{
    ok: boolean;
    path?: string;
    basename?: string;
    reason?: "cancelled" | "no_window" | "error";
    error?: string;
  }>;
  /** Validate that a path is an existing readable+writable directory.
   *  Mirrors the daemon's runtime check so the user sees errors before submit. */
  validateLocalDirectory: (
    path: string,
  ) => Promise<{
    ok: boolean;
    reason?:
      | "not_absolute"
      | "not_found"
      | "not_a_directory"
      | "not_readable"
      | "not_writable"
      | "error";
    error?: string;
    /** Whether the path sits inside a git working tree. Only set when ok=true.
     *  Drives the worktree execution-mode option in the resource UI. */
    is_git_repo?: boolean;
  }>;
  /** Listen for Cmd/Ctrl+W tab-close requests from the main process.
   *  Returns an unsubscribe function. */
  onCloseActiveTab: (callback: () => void) => () => void;
  /** Listen for Cmd/Ctrl+, requests to open Settings, delivered to the main
   *  window whichever window had focus. Returns an unsubscribe function. */
  onOpenSettings: (callback: () => void) => () => void;
  /** Ask the main process to close the window. */
  closeWindow: () => void;
  /** Desktop AI assist service center IPC bridge (no plaintext keys cross IPC). */
  aiAssist: {
    getState: () => Promise<AIAssistConfigSnapshot>;
    updateConfig: (patch: AIAssistConfigPatch) => Promise<AIAssistConfigSnapshot>;
    upsertProvider: (input: AIAssistProviderInput) => Promise<AIAssistConfigSnapshot>;
    deleteProvider: (id: string) => Promise<AIAssistConfigSnapshot>;
    reorderProviders: (orderedIds: string[]) => Promise<AIAssistConfigSnapshot>;
    testProvider: (args: {
      providerId?: string;
      baseUrl?: string;
      model?: string;
      apiKey?: string;
      supportsStreaming?: boolean;
      policy?: AIAssistDataBoundaryPolicy;
    }) => Promise<AIAssistTestResult>;
    listModels: (args: {
      providerId?: string;
      baseUrl?: string;
      apiKey?: string;
      policy?: AIAssistDataBoundaryPolicy;
    }) => Promise<AIAssistListModelsResult>;
    getHealth: () => Promise<AIAssistHealthSnapshot>;
    reportServerOutcome: (report: AIAssistServerOutcomeReport) => Promise<AIAssistHealthSnapshot>;
    resetCircuit: (providerId: string) => Promise<AIAssistHealthSnapshot>;
    streamStart: (payload: AIAssistStreamStartPayload) => Promise<{ started: boolean }>;
    streamCancel: (requestId: string) => Promise<boolean>;
    onStreamEvent: (callback: (event: AIAssistStreamIpcEvent) => void) => () => void;
    onStateChange: (callback: (snapshot: AIAssistConfigSnapshot) => void) => () => void;
    onHealthChange: (callback: (health: AIAssistHealthSnapshot) => void) => () => void;
  };
  /** Open an issue-detail tab in a dedicated native window. */
  openIssueWindow: (
    request: IssueWindowRequest,
  ) => Promise<{ ok: true } | { ok: false; reason: "invalid_request" }>;
  /** OS-encrypted per-server login credential storage (plaintext never sent on load). */
  loginCredentials: DesktopLoginCredentialsAPI;
}

interface DaemonAPI {
  endInstallationSession: () => Promise<void>;
  getInstallationMetadata: () => Promise<InstallationMetadataProof | null>;
  onInstallationMetadata: (callback: (value: InstallationMetadataProof | null) => void) => () => void;
  refreshManagedWorkspaces: () => Promise<{ managed: boolean; accepted: boolean }>;
  start: () => Promise<{ success: boolean; error?: string }>;
  stop: () => Promise<{ success: boolean; error?: string }>;
  restart: () => Promise<{ success: boolean; error?: string }>;
  getStatus: () => Promise<DaemonStatus>;
  getTimings: () => Promise<DaemonTaskTiming[]>;
  probeRuntimes: () => Promise<LocalRuntimeProbe>;
  getHostName: () => Promise<string>;
  onStatusChange: (callback: (status: DaemonStatus) => void) => () => void;
  setTargetApiUrl: (url: string) => Promise<void>;
  syncToken: (token: string, userId: string) => Promise<void>;
  clearToken: () => Promise<void>;
  reauthenticate: (
    token: string,
    userId: string,
  ) => Promise<DaemonReauthResult>;
  getCliPath: () => Promise<string | null>;
  getPrefs: () => Promise<DaemonPrefs>;
  setPrefs: (prefs: Partial<DaemonPrefs>) => Promise<DaemonPrefs>;
  autoStart: () => Promise<void>;
  retryInstall: () => Promise<void>;
  startLogStream: () => void;
  stopLogStream: () => void;
  onLogLine: (callback: (line: string) => void) => () => void;
  openLogFile: () => Promise<{ success: boolean; error?: string }>;
}

interface UpdaterAPI {
  getStatus: () => Promise<UpdateStatus>;
  onStatus: (callback: (status: UpdateStatus) => void) => () => void;
  onUpdateAvailable: (callback: (info: { version: string; releaseNotes?: string }) => void) => () => void;
  onDownloadProgress: (callback: (progress: { percent: number }) => void) => () => void;
  onUpdateDownloaded: (
    callback: (info: { version: string; releaseNotes?: string }) => void,
  ) => () => void;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  getPreferences: () => Promise<UpdaterPreferences>;
  setAutomaticUpdates: (enabled: boolean) => Promise<UpdaterPreferences>;
  checkForUpdates: () => Promise<ManualUpdateCheckResult>;
}

interface CloseBehaviorAPI {
  get: () => Promise<CloseBehavior>;
  set: (value: CloseBehavior) => Promise<CloseBehaviorSetResult>;
  isTraySupported: () => Promise<boolean>;
  acknowledge: (requestId: string) => void;
  onPrompt: (
    handler: (req: CloseBehaviorPromptRequest) => void,
  ) => () => void;
  respond: (requestId: string, result: CloseBehaviorPromptResult) => void;
}

declare global {
  interface Window {
    electron: ElectronAPI;
    desktopAPI: DesktopAPI;
    daemonAPI: DaemonAPI;
    updater: UpdaterAPI;
    closeBehaviorAPI: CloseBehaviorAPI;
  }
}

export {};
