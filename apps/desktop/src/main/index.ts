import { registerAppearanceController, resolveSkinIconPath } from "./appearance";
import type { AppearanceSnapshot } from "../shared/appearance";
import { registerAIAssistController } from "./ai-assist/controller";
import { registerLoginCredentialHandlers } from "./login-credentials";
import { parseAccountDeepLink, parseDesktopAccountPath } from "../shared/account-navigation";
import { app, BrowserWindow, dialog, ipcMain, nativeImage, Notification, screen } from "electron";
import { join } from "path";
import { pathToFileURL } from "url";
import { electronApp, optimizer, is } from "@electron-toolkit/utils";
import { ensureShellPathResolved } from "./shell-path";
import { setupAutoUpdater } from "./updater";
import { getSourceDaemonSession, resetDaemonForServerSwitch, setupDaemonManager } from "./daemon-manager";
import { setupLocalDirectory } from "./local-directory";
import { setupSourceCode } from "./source-code";
import { openExternalSafely, downloadURLSafely } from "./external-url";
import { installContextMenu } from "./context-menu";
import { handleAppShortcut } from "./keyboard-shortcuts";
import { installNavigationGestures } from "./navigation-gestures";
import { installNavigationGuard } from "./navigation-guard";
import { createRendererWebPreferences } from "./renderer-web-preferences";
import { installRendererFileAccess } from "./renderer-file-access";
import { getAppVersion } from "./app-version";
import { loadRuntimeConfig, saveRuntimeConfig } from "./runtime-config-loader";
import { configurePackagedAcceptanceHome } from "./packaged-acceptance-home";
import { openRuntimeConfigEditorFromWindow } from "./runtime-config-editor";
import {
  deviceIdentityFilePath,
  loadOrCreateDeviceIdentity,
  systemDeviceName,
} from "./device-identity";
import type { DeviceIdentity } from "../shared/device-identity";
import { mergeRuntimeConfigInput, parseRuntimeConfig, type RuntimeConfigResult } from "../shared/runtime-config";
import {
  RENDERER_ROUTE_CONTEXT_CHANNEL,
  sanitizeRendererRouteContext,
  type RendererRouteContext,
} from "../shared/renderer-route-context";
import {
  createElectronReloadPrompt,
  installRendererRecoveryHandlers,
  type RendererRecoveryWindow,
} from "./renderer-recovery";
import { createBestEffortDevLog } from "./dev-log";
import {
  writeFreezeBreadcrumb,
  readFreezeBreadcrumb,
  ackFreezeBreadcrumb,
  clearFreezeBreadcrumb,
} from "./freeze-breadcrumb";
import {
  loadWindowState,
  resolveWindowOptions,
  saveWindowStateToFile,
  snapshotWindowState,
  windowStateFilePath,
} from "./window-state";
import {
  encodeIssueWindowArgument,
  parseIssueWindowRequest,
  type IssueWindowContext,
} from "../shared/issue-window";
import { encodeBootConfigArgument, type DesktopAppInfo } from "../shared/boot-config";
import {
  ISSUE_WINDOW_COLLECT_SEED_CHANNEL,
  ISSUE_WINDOW_CONSUME_SEED_CHANNEL,
  ISSUE_WINDOW_SEED_RESULT_CHANNEL,
  type IssueWindowSeedSnapshot,
} from "../shared/issue-window-seed";
import {
  AUTH_SESSION_STATE_CHANNEL,
  parseAuthSessionUserId,
} from "../shared/auth-session";
import {
  MAIN_RENDERER_CHANNEL_STATE_CHANNEL,
  MainRendererMessageQueue,
  parseMainRendererChannelState,
  type MainRendererMessageChannel,
} from "../shared/main-renderer-messages";
import { BrowserLoginAttempt, ServerSwitchCoordinator, clearServerCookies, probeServer } from "./server-switch";
import { AuthSessionCoordinator } from "./auth-session-coordinator";
import {
  NotificationGate,
  parseNativeNotificationPayload,
} from "./notification-gate";
import {
  applyCloseBehavior,
  closePreferencesPath,
  loadClosePreferenceStore,
  type ClosePreferenceStore,
} from "./close-behavior";
import { CloseBehaviorPromptCoordinator } from "./close-behavior-prompt";
import {
  CLOSE_BEHAVIOR_CHANNELS,
  isCloseBehavior,
} from "../shared/close-behavior";
import {
  buildTrayIconPath,
  createTray,
  resolveTrayLabels,
  type TrayHandle,
} from "./tray";

let appearance: Awaited<ReturnType<typeof registerAppearanceController>>;
let aiAssist: Awaited<ReturnType<typeof registerAIAssistController>> | null = null;

// Guards against registering the will-download handler more than once on the
// same session. window.webContents.session is shared, and createWindow() can
// be called again on macOS (app "activate" after all windows are closed).
const downloadDialogSessions = new WeakSet<Electron.Session>();

function installDownloadSaveDialogHandler(window: BrowserWindow): void {
  const { session } = window.webContents;
  if (downloadDialogSessions.has(session)) return;
  downloadDialogSessions.add(session);
  session.on("will-download", (_event, item) => {
    item.setSaveDialogOptions({
      defaultPath: join(app.getPath("downloads"), item.getFilename()),
    });
  });
}

// Bundled icon used for dock/taskbar branding. macOS/Windows production
// builds let the OS pick up the icon from the .app bundle / .exe resources,
// but Linux production needs an explicit BrowserWindow `icon` — AppImage
// direct-launch doesn't register the .desktop entry, so GNOME has no path
// from the running window to the hicolor icon and falls back to the
// theme default. Consumed in createWindow() (all platforms in dev, Linux
// in prod) and the macOS dev dock branch.
//
// `asarUnpack: resources/**` in electron-builder.yml extracts the icon to
// `app.asar.unpacked/`, but `__dirname` resolves into `app.asar/`. The
// Linux native window-icon code path expects a real filesystem path
// (unlike Electron's nativeImage loader which transparently reads from
// asar), so swap the segment — same pattern as bundledCliPath() in
// daemon-manager.ts. In dev `__dirname` has no `app.asar`, so the replace
// is a no-op.
const BUNDLED_RESOURCES_DIR = join(__dirname, "../../resources").replace(
  "app.asar",
  "app.asar.unpacked",
);
const BUNDLED_ICON_PATH = join(BUNDLED_RESOURCES_DIR, "icon.png");

const PROTOCOL = "multica";
const devLog = is.dev ? createBestEffortDevLog() : undefined;

// Where the main process parks a freeze/crash breadcrumb until the next
// renderer boot flushes it to telemetry. Lives in userData so it survives a
// force-quit. Resolved lazily — app.getPath is only valid after `ready`.
function freezeBreadcrumbPath(): string {
  return join(app.getPath("userData"), "last-client-failure.json");
}

let mainWindow: BrowserWindow | null = null;
const serverSwitch = new ServerSwitchCoordinator();
const browserLoginAttempt = new BrowserLoginAttempt();
let replacementRendererExpected = false;
const issueWindows = new Set<BrowserWindow>();
const pendingIssueSeeds = new Map<
  number,
  { seed: IssueWindowSeedSnapshot; timer: ReturnType<typeof setTimeout> }
>();
let nextSeedRequestId = 1;

function deletePendingIssueSeed(webContentsId: number): void {
  const entry = pendingIssueSeeds.get(webContentsId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingIssueSeeds.delete(webContentsId);
}

function requestIssueWindowSeed(
  sender: Electron.WebContents,
  path: string,
): Promise<IssueWindowSeedSnapshot | null> {
  if (sender.isDestroyed()) return Promise.resolve(null);
  const requestId = nextSeedRequestId++;
  return new Promise((resolve) => {
    const finish = (seed: IssueWindowSeedSnapshot | null) => {
      clearTimeout(timer);
      ipcMain.removeListener(ISSUE_WINDOW_SEED_RESULT_CHANNEL, onReply);
      resolve(seed);
    };
    const onReply = (
      replyEvent: Electron.IpcMainEvent,
      payload: { requestId?: number; seed?: IssueWindowSeedSnapshot | null } | undefined,
    ) => {
      if (replyEvent.sender !== sender || payload?.requestId !== requestId) return;
      const candidate = payload.seed;
      if (candidate && typeof candidate === "object" && Array.isArray(candidate.queries)) {
        finish(candidate);
      } else {
        finish(null);
      }
    };
    const timer = setTimeout(() => finish(null), 150);
    ipcMain.on(ISSUE_WINDOW_SEED_RESULT_CHANNEL, onReply);
    try {
      sender.send(ISSUE_WINDOW_COLLECT_SEED_CHANNEL, { requestId, path });
    } catch {
      finish(null);
    }
  });
}
const authSessionCoordinator = new AuthSessionCoordinator<BrowserWindow>(
  (window) => {
    issueWindows.delete(window);
    if (!window.isDestroyed()) window.close();
  },
);
const notificationGate = new NotificationGate();
const mainRendererMessages = new MainRendererMessageQueue();
let desktopInitialized = false;

// Close-behavior state (Windows / Linux only — macOS keeps the OS-native
// close-hides / activate-reopens convention).
//
// `isQuitting` flips to true on any path that means "user really wants the
// app gone" (Cmd+Q, menu Quit, tray Quit, renderer prompt choosing Quit),
// and the close interception in close-behavior.applyCloseBehavior reads it
// to short-circuit. Without it, minimizing then choosing Quit from the tray
// would re-trigger the close prompt.
let isQuitting = false;
// Hydrated before any main window or preference IPC handler is created.
let closePreferences: ClosePreferenceStore;
let trayHandle: TrayHandle | null = null;
const closePrompt = new CloseBehaviorPromptCoordinator();

function quitApplication(): void {
  isQuitting = true;
  app.quit();
}
let authSessionGeneration = 0;
const rendererRouteContexts = new WeakMap<
  Electron.WebContents,
  RendererRouteContext
>();

let runtimeConfigResult: RuntimeConfigResult = {
  ok: false,
  error: { message: "Runtime config has not loaded yet" },
};

// Resolved once at startup and handed to the renderer at preload time, so the
// first render already knows which machine it is. Only used on deployments
// that declare device auth; elsewhere the renderer ignores it.
let deviceIdentity: DeviceIdentity | null = null;

// --- Deep link helpers ---------------------------------------------------

function sendMainRendererMessage(
  channel: MainRendererMessageChannel,
  payload: unknown,
): void {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  window.webContents.send(channel, payload);
}

function focusMainWindow(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function ensureMainWindow(): BrowserWindow | null {
  if (!desktopInitialized || !app.isReady()) return null;
  if (!mainWindow || mainWindow.isDestroyed()) return createWindow();
  return mainWindow;
}

function dispatchToMainRenderer(
  channel: MainRendererMessageChannel,
  payload: unknown,
): void {
  mainRendererMessages.enqueue(channel, payload, sendMainRendererMessage);
  const window = ensureMainWindow();
  if (window) focusMainWindow(window);
}

function handleDeepLink(url: string): void {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== `${PROTOCOL}:`) return;

    // multica://auth/callback?token=<jwt>
    if (parsed.hostname === "auth" && parsed.pathname === "/callback") {
      const token = parsed.searchParams.get("token");
      if (token && !serverSwitch.blocked && browserLoginAttempt.consume(parsed.searchParams.get("desktop_state"))) {
        dispatchToMainRenderer("auth:token", token);
      }
      return;
    }

    const accountPath = parseAccountDeepLink(url);
    if (accountPath && !serverSwitch.blocked) {
      dispatchToMainRenderer("account:open", accountPath);
      return;
    }

    // multica://invite/<invitationId>
    // Dispatched from the web invite page when the user chooses "Open in
    // desktop app". The renderer opens the invite overlay — no tab, no
    // route persistence, so deep-linking the same invite twice stays safe.
    if (parsed.hostname === "invite") {
      const id = parsed.pathname.replace(/^\//, "");
      if (id) dispatchToMainRenderer("invite:open", decodeURIComponent(id));
      return;
    }
  } catch {
    // Ignore malformed URLs
  }
}

// --- Window creation -----------------------------------------------------

// Tracks the OS-preferred language as last seen by the running process.
// Updated on each window-focus check so we can emit a `locale:system-changed`
// event to the renderer when the user changes their OS language without
// quitting the app — without restart, app.getPreferredSystemLanguages()
// would still report the boot value forever.
let lastKnownSystemLocale = "en";

function getSystemLocale(): string {
  return app.getPreferredSystemLanguages()[0] ?? "en";
}

function loadRenderer(window: BrowserWindow): void {
  const rendererEntry = join(__dirname, "../renderer/index.html");
  const rendererURL =
    is.dev && process.env["ELECTRON_RENDERER_URL"]
      ? process.env["ELECTRON_RENDERER_URL"]
      : pathToFileURL(rendererEntry).toString();

  // Installed before the load so the very first navigation is already covered.
  // Both the main window and every issue window load through here, so guarding
  // this one site covers both — see navigation-guard.ts for what is and is not
  // in scope (it is origin hardening; in-app routing never reaches it).
  installNavigationGuard(window, rendererURL);
  installRendererFileAccess(window);

  if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
    void window.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    void window.loadFile(rendererEntry);
  }
}

function installLocaleRefresh(window: BrowserWindow): void {
  // Electron has no dedicated OS-language event. Check whenever any Multica
  // window regains focus, then broadcast so all open windows remain aligned.
  window.on("focus", () => {
    const current = getSystemLocale();
    if (current === lastKnownSystemLocale) return;
    lastKnownSystemLocale = current;
    for (const target of BrowserWindow.getAllWindows()) {
      if (!target.isDestroyed()) {
        target.webContents.send("locale:system-changed", current);
      }
    }
  });
}

function installWindowShortcutHandler(window: BrowserWindow): void {
  window.webContents.on("before-input-event", (event, input) => {
    const result = handleAppShortcut(input, window.webContents);
    if (result === "close-tab") {
      event.preventDefault();
      window.webContents.send("tab:close-active");
    } else if (result === "open-settings") {
      event.preventDefault();
      // Settings is a tab, so it can only live in the tabbed main window.
      // Routing through the queue means the chord also works from a
      // dedicated issue window — and from one that outlived the main window,
      // which is recreated and only then handed the request.
      dispatchToMainRenderer("settings:open", null);
    } else if (result) {
      event.preventDefault();
    }
  });
}

function resolveDesktopAppInfo(): DesktopAppInfo {
  const p = process.platform;
  const os: DesktopAppInfo["os"] =
    p === "darwin" ? "macos" : p === "win32" ? "windows" : p === "linux" ? "linux" : "unknown";
  return { version: getAppVersion(), os };
}

function buildBootConfigArgument(): string {
  return encodeBootConfigArgument({
    appInfo: resolveDesktopAppInfo(),
    deviceIdentity,
    appearance: appearance.getSnapshot(),
  });
}

function createWindow(): BrowserWindow {
  // Pass the OS-preferred language to the renderer via additionalArguments
  // instead of a sync IPC call. process.argv is available to the preload
  // script before the first network request, so the renderer's i18next
  // instance can initialize with the right locale on the very first paint.
  const systemLocale = getSystemLocale();
  lastKnownSystemLocale = systemLocale;

  mainRendererMessages.resetReady();

  // Restore prior size/position/maximized/fullscreen (#5244), constraining
  // bounds to the work area of the display the window will land on.
  const stateFile = windowStateFilePath(app.getPath("userData"));
  const savedWindowState = loadWindowState(stateFile);
  const windowOpts = resolveWindowOptions(
    savedWindowState,
    screen.getAllDisplays().map((d) => d.workArea),
    screen.getPrimaryDisplay().workArea,
  );

  mainWindow = new BrowserWindow({
    width: windowOpts.width,
    height: windowOpts.height,
    ...(windowOpts.x != null && windowOpts.y != null
      ? { x: windowOpts.x, y: windowOpts.y }
      : {}),
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 17 },
    show: false,
    backgroundColor: appearance.backgroundColor(),
    autoHideMenuBar: true,
    // Windows/Linux pick up the window/taskbar icon from this option.
    // On macOS it's ignored (dock comes from app.dock.setIcon below).
    // Linux production needs this explicitly because AppImage direct-launch
    // does not install a .desktop entry, so the WM has no other path to
    // the bundled icon; without it Ubuntu falls back to the theme default.
    ...(is.dev || process.platform === "linux"
      ? { icon: BUNDLED_ICON_PATH }
      : {}),
    webPreferences: createRendererWebPreferences(
      join(__dirname, "../preload/index.js"),
      systemLocale,
      [buildBootConfigArgument()],
    ),
  });
  const window = mainWindow;
  appearance.attachWindow(window);
  aiAssist?.attachWindow(window);

  // Persist bounds on resize/move (debounced) and on close so the next
  // launch restores size/position and max/fullscreen flags. getNormalBounds
  // is used so maximized/fullscreen still saves the restore size.
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  const persistWindowState = () => {
    const snap = snapshotWindowState(window);
    if (snap) saveWindowStateToFile(stateFile, snap);
  };
  const schedulePersistWindowState = () => {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(persistWindowState, 400);
  };
  window.on("resize", schedulePersistWindowState);
  window.on("move", schedulePersistWindowState);
  window.on("close", () => {
    if (persistTimer) clearTimeout(persistTimer);
    persistWindowState();
  });

  window.on("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      mainRendererMessages.resetReady();
    }
  });

  // Install close interception (Windows/Linux). On macOS this is a no-op —
  // close-behavior.applyCloseBehavior returns immediately when
  // `process.platform === "darwin"`. Interception consults the cached
  // preference only; the disk read has already happened during whenReady.
  applyCloseBehavior({
    mainWindow: window,
    getIsQuitting: () => isQuitting,
    quitApp: quitApplication,
    showTray: () => trayHandle?.show() ?? Promise.resolve(false),
    promptChoice: (w) => closePrompt.request(w),
    getCachedBehavior: () => closePreferences.get(),
    setCachedBehavior: (value) => closePreferences.set(value),
  });
  // Attach to every main window, including one recreated by a deep link.
  window.on("show", () => trayHandle?.hide());

  // Strip Origin header from WebSocket upgrade requests so the server's
  // origin whitelist doesn't reject connections from localhost dev origins.
  window.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ["wss://*/*", "ws://*/*"] },
    (details, callback) => {
      delete details.requestHeaders["Origin"];
      callback({ requestHeaders: details.requestHeaders });
    },
  );

  window.on("ready-to-show", () => {
    // Restore max/fullscreen after normal bounds are applied.
    if (windowOpts.isFullScreen) {
      window.setFullScreen(true);
    } else if (windowOpts.isMaximized) {
      window.maximize();
    }
    window.show();
    // Pre-warm login-shell PATH resolution in the background after the window is visible
    // so cold launch is never blocked by user shell rc files, while subsequent CLI/daemon/git
    // subprocesses await the same cached single-flight resolution.
    void ensureShellPathResolved();
  });

  installLocaleRefresh(window);

  installDownloadSaveDialogHandler(window);

  window.webContents.setWindowOpenHandler((details) => {
    openExternalSafely(details.url);
    return { action: "deny" };
  });

  // Calling preventDefault in the shared shortcut handler prevents both the
  // renderer keydown and the application-menu accelerator from double-firing.
  installWindowShortcutHandler(window);

  // Dev-mode renderer diagnostics. When the renderer crashes hard enough
  // that DevTools can't be opened (white screen with no clickable surface),
  // the only way to recover the actual JS error is to forward it from the
  // main process to the dev launcher log. Without these, the
  // user sees only the daemon-manager polling noise (`Render frame was
  // disposed before WebFrameMain could be accessed`) which is a downstream
  // symptom, not the cause.
  //
  // Gated by `is.dev` to keep production logs clean — packaged builds ship
  // failures to crash-reporting separately.
  if (devLog) {
    // Forward every renderer-side console.* call. The detail object also
    // carries source URL + line — included so a thrown stack trace from
    // window.onerror is traceable back to a file.
    window.webContents.on("console-message", (details) => {
      const { level, message, sourceId, lineNumber } = details;
      devLog(level, `${message} (${sourceId}:${lineNumber})`);
    });

    // Fires when loadURL / loadFile can't reach its target (dev server
    // not up yet, network blip, file missing). errorCode is a Chromium
    // net error number; -3 = ABORTED is normal during HMR and skipped.
    window.webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (errorCode === -3) return;
        devLog(
          "did-fail-load",
          `code=${errorCode} desc=${errorDescription} url=${validatedURL} mainFrame=${isMainFrame}`,
        );
      },
    );
  }

  installRendererRecoveryHandlers(window as unknown as RendererRecoveryWindow, {
    isDev: is.dev,
    showReloadPrompt: createElectronReloadPrompt((options) =>
      dialog.showMessageBox(window, options),
    ),
    getDiagnosticContext: () => {
      // No `windowUrl`: it is an absolute install path (`/Users/<name>/...`
      // when installed per-user) and the bucketed route below already says
      // which page the window was on, which is the part we can act on.
      const routeContext = rendererRouteContexts.get(window.webContents);
      return routeContext ? { desktopRoute: routeContext } : {};
    },
    // Only persist in production: a true hang/crash can't report itself, so we
    // write a breadcrumb and the next renderer boot flushes it to PostHog. Dev
    // is excluded to keep field telemetry clean.
    persistBreadcrumb: is.dev
      ? undefined
      : (payload) =>
          writeFreezeBreadcrumb(freezeBreadcrumbPath(), {
            ownerId: `main:${window.id}`,
            kind: payload.kind,
            context: payload.context,
            ts: Date.now(),
            version: getAppVersion(),
          }),
    clearBreadcrumb: is.dev
      ? undefined
      : () =>
          clearFreezeBreadcrumb(freezeBreadcrumbPath(), `main:${window.id}`),
    log: devLog,
  });

  installContextMenu(window.webContents);
  installNavigationGestures(window);

  loadRenderer(window);
  return window;
}

function createIssueWindow(
  context: IssueWindowContext,
  seed: IssueWindowSeedSnapshot | null = null,
): void {
  if (serverSwitch.blocked) return;
  const systemLocale = getSystemLocale();
  lastKnownSystemLocale = systemLocale;

  const window = new BrowserWindow({
    width: 960,
    height: 760,
    minWidth: 720,
    minHeight: 520,
    title: context.title,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 17 },
    show: false,
    backgroundColor: appearance.backgroundColor(),
    autoHideMenuBar: true,
    ...(is.dev || process.platform === "linux"
      ? { icon: BUNDLED_ICON_PATH }
      : {}),
    webPreferences: createRendererWebPreferences(
      join(__dirname, "../preload/index.js"),
      systemLocale,
      [buildBootConfigArgument(), encodeIssueWindowArgument(context)],
    ),
  });

  appearance.attachWindow(window);
  aiAssist?.attachWindow(window);
  issueWindows.add(window);
  authSessionCoordinator.registerIssueWindow(window);
  const wcId = window.webContents.id;
  if (seed) {
    const timer = setTimeout(() => deletePendingIssueSeed(wcId), 15_000);
    pendingIssueSeeds.set(wcId, { seed, timer });
  }
  window.on("closed", () => {
    deletePendingIssueSeed(wcId);
    issueWindows.delete(window);
    authSessionCoordinator.unregisterIssueWindow(window);
  });

  window.on("ready-to-show", () => window.show());
  installLocaleRefresh(window);
  installDownloadSaveDialogHandler(window);

  window.webContents.setWindowOpenHandler((details) => {
    void openExternalSafely(details.url);
    return { action: "deny" };
  });
  installWindowShortcutHandler(window);

  const initialRouteContext = sanitizeRendererRouteContext({
    surface: "tab",
    path: context.path,
  });
  if (initialRouteContext) {
    rendererRouteContexts.set(window.webContents, initialRouteContext);
  }
  installRendererRecoveryHandlers(window as unknown as RendererRecoveryWindow, {
    isDev: is.dev,
    showReloadPrompt: createElectronReloadPrompt((options) =>
      dialog.showMessageBox(window, options),
    ),
    getDiagnosticContext: () => {
      // No `windowUrl`: it is an absolute install path (`/Users/<name>/...`
      // when installed per-user) and the bucketed route below already says
      // which page the window was on, which is the part we can act on.
      const routeContext = rendererRouteContexts.get(window.webContents);
      return routeContext ? { desktopRoute: routeContext } : {};
    },
    persistBreadcrumb: is.dev
      ? undefined
      : (payload) =>
          writeFreezeBreadcrumb(freezeBreadcrumbPath(), {
            ownerId: `issue:${window.id}`,
            kind: payload.kind,
            context: payload.context,
            ts: Date.now(),
            version: getAppVersion(),
          }),
    clearBreadcrumb: is.dev
      ? undefined
      : () =>
          clearFreezeBreadcrumb(freezeBreadcrumbPath(), `issue:${window.id}`),
    log: devLog,
  });

  installContextMenu(window.webContents);
  loadRenderer(window);
}

// --- Dev / production isolation -------------------------------------------
// Give dev mode a separate app name and userData path so it gets its own
// single-instance lock file and doesn't conflict with the packaged production
// app. Must run BEFORE requestSingleInstanceLock() because the lock location
// is derived from the userData path. (Same approach VS Code uses for
// Stable / Insiders coexistence.)

// DESKTOP_APP_SUFFIX lets parallel worktrees run dev Electron side-by-side
// without fighting for the shared single-instance lock. The suffix is
// appended to the app name + userData path, so each worktree gets its own
// lock file. Default (no env var) keeps behavior unchanged — the common
// single-worktree case still lands at "Multica Canary".
const DEV_APP_NAME = process.env.DESKTOP_APP_SUFFIX
  ? `Multica Canary ${process.env.DESKTOP_APP_SUFFIX}`
  : "Multica Canary";

if (is.dev) {
  app.setName(DEV_APP_NAME);
  app.setPath("userData", join(app.getPath("appData"), DEV_APP_NAME));
} else {
  // Pin the production app name in code. Electron's Linux WM_CLASS is set
  // from app.getName() when the first BrowserWindow is realized; the
  // packaged ASAR's package.json `productName` already steers app.getName()
  // to "Multica", but anchoring it here makes WM_CLASS ↔ StartupWMClass
  // (declared in electron-builder.yml) survive a regression in
  // productName / the build pipeline. Must run before requestSingleInstanceLock().
  app.setName("Multica");
}

// A packaged acceptance run may provide an isolated OS home. This must happen
// before the single-instance lock and before runtime config/daemon preferences
// are read. Normal installations leave Electron's platform home untouched.
configurePackagedAcceptanceHome({
  isDev: is.dev,
  setPath: (name, value) => app.setPath(name, value),
});

// --- Protocol registration -----------------------------------------------

if (process.defaultApp) {
  // In dev, register with the path to the electron binary + app path
  app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [
    app.getAppPath(),
  ]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

// --- Single instance lock ------------------------------------------------

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  // Any quit path — Cmd+Q, menu Quit, OS shutdown, tray Quit — must mark
  // isQuitting so the close interception in close-behavior.applyCloseBehavior
  // knows the user really intends exit (and does not re-prompt). Multiple
  // listeners are fine; daemon-manager.ts installs its own for cleanup.
  app.on("before-quit", () => {
    isQuitting = true;
    closePrompt.cancel();
  });

  // Register before `ready`: macOS can deliver a cold-start URL while runtime
  // config is still loading. handleDeepLink queues the payload until both the
  // main window and its matching React listener exist.
  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  // Windows/Linux: second instance passes deep link via argv
  app.on("second-instance", (_event, argv) => {
    const window = ensureMainWindow();
    if (window) focusMainWindow(window);

    // On Windows the deep link URL is the last argv entry
    const deepLinkUrl = argv.find((arg) => arg.startsWith(`${PROTOCOL}://`));
    if (deepLinkUrl) handleDeepLink(deepLinkUrl);
  });

  // Windows/Linux cold-start deep links are safe to parse now. Delivery is
  // queued because desktopInitialized remains false until runtime config and
  // IPC handlers are ready.
  const coldStartDeepLink = process.argv.find((arg) =>
    arg.startsWith(`${PROTOCOL}://`),
  );
  if (coldStartDeepLink) handleDeepLink(coldStartDeepLink);

  app.whenReady().then(async () => {
    const viteEnv = import.meta.env as ImportMetaEnv & {
      readonly VITE_API_URL?: string;
      readonly VITE_WS_URL?: string;
      readonly VITE_APP_URL?: string;
    };

    deviceIdentity = loadOrCreateDeviceIdentity(
      deviceIdentityFilePath(),
      systemDeviceName(),
    );

    const userDataPath = app.getPath("userData");
    const syncDockIcon = (snapshot: AppearanceSnapshot) => {
      if (process.platform !== "darwin" || !app.dock) return;
      const iconPath = resolveSkinIconPath(
        BUNDLED_RESOURCES_DIR,
        snapshot.skin,
        snapshot.resolvedTheme,
      );
      if (!is.dev && iconPath === BUNDLED_ICON_PATH) return;
      const icon = nativeImage.createFromPath(iconPath);
      if (!icon.isEmpty()) app.dock.setIcon(icon);
    };

    // Run independent disk-backed boot initializers concurrently so createWindow()
    // is not serialized behind four separate I/O steps.
    const [loadedRuntimeConfig, loadedClosePreferences, loadedAppearance, loadedAIAssist] =
      await Promise.all([
        loadRuntimeConfig({
          isDev: is.dev,
          // electron-vite exposes VITE_* on import.meta.env for the main process;
          // keep dev URL overrides on the same source the renderer used before
          // runtime config moved endpoint resolution into main/preload.
          env: {
            apiUrl: viteEnv.VITE_API_URL,
            wsUrl: viteEnv.VITE_WS_URL,
            appUrl: viteEnv.VITE_APP_URL,
          },
        }),
        loadClosePreferenceStore(closePreferencesPath(userDataPath)),
        registerAppearanceController(userDataPath, {
          onAppearanceChange: syncDockIcon,
        }),
        registerAIAssistController(userDataPath),
      ]);
    runtimeConfigResult = loadedRuntimeConfig;
    closePreferences = loadedClosePreferences;
    appearance = loadedAppearance;
    aiAssist = loadedAIAssist;
    app.once("will-quit", () => appearance.dispose());
    app.once("will-quit", () => aiAssist?.dispose());

    electronApp.setAppUserModelId(
      is.dev ? "ai.multica.desktop.dev" : "ai.multica.desktop",
    );

    app.on("browser-window-created", (_, window) => {
      optimizer.watchWindowShortcuts(window);
    });

    // IPC: open URL in default browser (used by renderer for Google login).
    // All scheme-allowlist enforcement lives in openExternalSafely — this
    // is the single audit point for renderer-controlled URLs reaching the
    // OS shell under the app's intentional webSecurity: false configuration
    // (the renderer itself runs sandboxed).
    ipcMain.handle("shell:openExternal", (event, url: string) => {
      const target = new URL(url);
      if (target.pathname === "/login" && target.searchParams.get("platform") === "desktop") {
        if (!mainWindow || event.sender !== mainWindow.webContents || serverSwitch.blocked || !runtimeConfigResult.ok || target.origin !== new URL(runtimeConfigResult.config.appUrl).origin) return;
        target.searchParams.set("desktop_state", browserLoginAttempt.begin());
      }
      return openExternalSafely(target.toString());
    });

    // Renderer requests its own window close (e.g. Cmd+W on the last main
    // tab, or Cmd+W anywhere in a dedicated issue window).
    ipcMain.on("window:close", (event) => {
      BrowserWindow.fromWebContents(event.sender)?.close();
    });

    ipcMain.handle("window:open-account", (event, value: unknown) => {
      const source = BrowserWindow.fromWebContents(event.sender);
      const path = parseDesktopAccountPath(value);
      if (!source || !path || serverSwitch.blocked) return { ok: false };
      if (source === mainWindow ? !authSessionCoordinator.hasActiveMainSession() : !issueWindows.has(source) || !authSessionCoordinator.isCurrentIssueSession(source)) return { ok: false };
      dispatchToMainRenderer("account:open", path);
      return { ok: true };
    });

    ipcMain.on(ISSUE_WINDOW_CONSUME_SEED_CHANNEL, (event) => {
      const wcId = event.sender.id;
      const entry = pendingIssueSeeds.get(wcId);
      if (!entry) {
        event.returnValue = null;
        return;
      }
      deletePendingIssueSeed(wcId);
      event.returnValue = entry.seed;
    });

    ipcMain.handle("window:open-issue", async (event, request: unknown) => {
      if (!BrowserWindow.fromWebContents(event.sender)) {
        return { ok: false, reason: "invalid_request" } as const;
      }
      const context = parseIssueWindowRequest(request);
      if (!context) {
        return { ok: false, reason: "invalid_request" } as const;
      }
      const seed = await requestIssueWindowSeed(event.sender, context.path);
      createIssueWindow(context, seed);
      return { ok: true } as const;
    });

    ipcMain.handle("file:download-url", (event, url: string) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender);
      if (!sourceWindow) {
        console.warn("[download] ignored file:download-url — source window torn down");
        return;
      }
      downloadURLSafely(sourceWindow, url);
    });

    // Sync IPC: app version + normalized OS for preload. Sync (not invoke) so
    // preload can attach the values to `desktopAPI.appInfo` before any renderer
    // code reads them, ensuring the very first HTTP request from the renderer
    // already carries X-Client-Version and X-Client-OS.
    ipcMain.on("app:get-info", (event) => {
      event.returnValue = resolveDesktopAppInfo();
    });

    // Sync IPC: read + clear any freeze/crash breadcrumb left by a previous
    // session. The renderer flushes it to telemetry on boot (it couldn't be
    // reported when it happened — the renderer was hung or gone). Read-and-
    // clear so a failure reports exactly once.
    ipcMain.on("freeze:get-last", (event) => {
      event.returnValue = readFreezeBreadcrumb(freezeBreadcrumbPath());
    });
    ipcMain.handle("freeze:get-last-async", () =>
      readFreezeBreadcrumb(freezeBreadcrumbPath()),
    );

    // The renderer got its breadcrumb event to posthog — retire that exact
    // payload. A newer failure recorded since the read keeps its own ts and
    // survives to be reported on the next boot.
    ipcMain.on("freeze:ack", (event, ts: unknown) => {
      if (!BrowserWindow.fromWebContents(event.sender)) return;
      if (typeof ts !== "number" || !Number.isFinite(ts)) return;
      ackFreezeBreadcrumb(freezeBreadcrumbPath(), ts);
    });

    // Sync IPC: preload exposes the validated runtime config before renderer
    // boot. If desktop.json exists but is invalid, renderer receives the
    // blocking error and must not silently fall back to the cloud defaults.
    ipcMain.on("runtime-config:get", (event) => {
      // Preload runs before React effects; release only for the new main
      // renderer so its initial daemon target setup cannot race load events.
      if (replacementRendererExpected && mainWindow && event.sender === mainWindow.webContents) {
        replacementRendererExpected = false;
        serverSwitch.rendererReady();
      }
      event.returnValue = runtimeConfigResult;
    });

    ipcMain.handle("runtime-config:test", async (event, value: unknown) => {
      if (!BrowserWindow.fromWebContents(event.sender) || typeof value !== "string") {
        return { ok: false, category: "invalid", message: "Invalid server address" };
      }
      let apiUrl: string;
      try {
        apiUrl = parseRuntimeConfig(JSON.stringify({ schemaVersion: 1, apiUrl: value })).apiUrl;
      } catch {
        return { ok: false, category: "invalid", message: "Enter a valid http or https URL" };
      }
      const started = Date.now();
      try {
        await probeServer(apiUrl);
        return { ok: true, latencyMs: Date.now() - started };
      } catch (error) {
        return { ok: false, category: "network", message: error instanceof Error ? error.message : "Could not connect to server" };
      }
    });

    ipcMain.handle("runtime-config:open-editor", (event) =>
      openRuntimeConfigEditorFromWindow({
        sourceWindow: BrowserWindow.fromWebContents(event.sender),
        mainWindow,
        issueWindows,
        openMainEditor: () => dispatchToMainRenderer("runtime-config:edit", null),
      }),
    );

    ipcMain.handle("runtime-config:save", async (event, input: unknown) => {
      if (!mainWindow || event.sender !== mainWindow.webContents || !input || typeof input !== "object") {
        return { ok: false, message: "Invalid runtime configuration" };
      }
      try {
        const current =
          runtimeConfigResult.ok && runtimeConfigResult.source === "configured"
            ? runtimeConfigResult.config
            : null;
        const config = parseRuntimeConfig(
          JSON.stringify(mergeRuntimeConfigInput(current, input as Record<string, unknown>)),
        );
        const window = mainWindow;
        await serverSwitch.run({
          probe: () => probeServer(config.apiUrl),
          freeze: () => {
            browserLoginAttempt.clear();
            authSessionGeneration += 1;
            mainRendererMessages.clear("auth:token");
            mainRendererMessages.clear("inbox:open");
            mainRendererMessages.clear("account:open");
            for (const issue of issueWindows) if (!issue.isDestroyed()) issue.destroy();
            authSessionCoordinator.reportMain(null);
          },
          cleanup: async () => {
            await new Promise<void>((resolve, reject) => {
              const id = authSessionGeneration;
              const finish = (error?: Error) => {
                clearTimeout(timer);
                ipcMain.removeListener("runtime-config:reset-result", listener);
                if (error) reject(error); else resolve();
              };
              const listener = (ack: Electron.IpcMainEvent, result: unknown) => {
                if (ack.sender !== window.webContents || !result || typeof result !== "object" || !("id" in result) || result.id !== id) return;
                finish("ok" in result && result.ok === true ? undefined : new Error("Could not clear the previous session"));
              };
              const timer = setTimeout(() => finish(new Error("Session cleanup timed out")), 15000);
              ipcMain.on("runtime-config:reset-result", listener);
              window.webContents.send("runtime-config:reset", id);
            });
            await resetDaemonForServerSwitch();
            const urls = runtimeConfigResult.ok ? [runtimeConfigResult.config.apiUrl, runtimeConfigResult.config.appUrl] : [];
            await clearServerCookies(window.webContents.session.cookies, [...urls, config.apiUrl, config.appUrl]);
          },
          save: async () => {
            const saved = await saveRuntimeConfig(config);
            runtimeConfigResult = { ok: true, source: "configured", config: saved };
          },
          reload: () => {
            replacementRendererExpected = true;
            window.webContents.reload();
          },
        });
        return { ok: true, config };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "Could not save server configuration" };
      }
    });

    // Sync IPC, same reason as the runtime config above: the renderer needs
    // this during its first render to decide whether it can boot into a
    // session instead of the login page.
    ipcMain.on("device-identity:get", (event) => {
      event.returnValue = deviceIdentity;
    });

    ipcMain.on(RENDERER_ROUTE_CONTEXT_CHANNEL, (event, context: unknown) => {
      if (!BrowserWindow.fromWebContents(event.sender)) return;
      const sanitized = sanitizeRendererRouteContext(context);
      if (!sanitized) return;
      rendererRouteContexts.set(event.sender, sanitized);
    });

    // Preload announces each listener only after it has been installed by the
    // main renderer. Ignore issue-window senders so they can never drain a
    // payload intended for the tabbed application window.
    ipcMain.on(
      MAIN_RENDERER_CHANNEL_STATE_CHANNEL,
      (event, state: unknown) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) return;
        const parsed = parseMainRendererChannelState(state);
        if (!parsed) return;
        mainRendererMessages.setReady(
          parsed.channel,
          parsed.ready,
          sendMainRendererMessage,
        );
      },
    );

    // Account identity is the only cross-renderer auth signal. Main remains
    // authoritative and closes issue windows instead of copying credentials.
    ipcMain.on(AUTH_SESSION_STATE_CHANNEL, (event, value: unknown) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender);
      const userId = parseAuthSessionUserId(value);
      if (!sourceWindow || userId === undefined || serverSwitch.blocked) return;

      if (sourceWindow === mainWindow) {
        const accountInvalidated = authSessionCoordinator.reportMain(userId);
        if (accountInvalidated) {
          authSessionGeneration += 1;
          mainRendererMessages.clear("inbox:open");
          mainRendererMessages.clear("account:open");
        }
        return;
      }
      if (issueWindows.has(sourceWindow)) {
        authSessionCoordinator.reportIssue(sourceWindow, userId);
      }
    });

    // IPC: toggle immersive mode — hides the macOS traffic lights so full-screen
    // modals (e.g. create-workspace) can place UI in the top-left corner
    // without fighting the native window controls' hit-test.
    ipcMain.handle("window:setImmersive", (event, immersive: boolean) => {
      if (process.platform !== "darwin") return;
      BrowserWindow.fromWebContents(event.sender)?.setWindowButtonVisibility(
        !immersive,
      );
    });

    // Main owns foreground detection and item-level dedupe. Every renderer
    // has its own WebSocket and `document.hasFocus()` only describes that one
    // window, so renderer-only gating can emit N duplicate system banners.
    ipcMain.on("notification:show", (event, value: unknown) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender);
      if (!sourceWindow) return;
      if (sourceWindow === mainWindow) {
        if (!authSessionCoordinator.hasActiveMainSession()) return;
      } else if (
        !issueWindows.has(sourceWindow) ||
        !authSessionCoordinator.isCurrentIssueSession(sourceWindow)
      ) {
        return;
      }

      const payload = parseNativeNotificationPayload(value);
      if (!payload || !Notification.isSupported()) return;
      const anyWindowFocused = BrowserWindow.getAllWindows().some(
        (window) => !window.isDestroyed() && window.isFocused(),
      );
      if (!notificationGate.shouldShow(payload.itemId, anyWindowFocused)) {
        return;
      }

      const notification = new Notification({
        title: payload.title,
        body: payload.body,
      });
      const notificationSessionGeneration = authSessionGeneration;
      notification.on("click", () => {
        // A banner emitted for user A must not navigate after the main window
        // logs out or switches to user B.
        if (notificationSessionGeneration !== authSessionGeneration) return;
        // Recreate the main window when an issue-only window outlived it, then
        // wait for the inbox listener before delivering the navigation.
        dispatchToMainRenderer("inbox:open", {
          slug: payload.slug,
          itemId: payload.itemId,
          issueKey: payload.issueKey,
        });
      });
      notification.show();
    });

    // IPC: update the dock / taskbar unread badge. Values above 99 render as
    // "99+". macOS is the primary target (user-visible dock badge); Linux
    // Unity launchers also respect `setBadgeCount`. Windows' taskbar overlay
    // needs a pre-rendered PNG and is deferred — the OS notification + the
    // in-app inbox sidebar cover the core UX there for now.
    ipcMain.on("badge:set", (_event, rawCount: number) => {
      const count = Math.max(0, Math.floor(rawCount));
      if (process.platform === "darwin") {
        const label = count === 0 ? "" : count > 99 ? "99+" : String(count);
        app.dock?.setBadge(label);
      } else {
        app.setBadgeCount(count);
      }
    });

    // ---- Close-behavior (Windows/Linux): register IPC --------------------
    // closePreferences was already loaded in parallel at the top of whenReady.
    ipcMain.handle(CLOSE_BEHAVIOR_CHANNELS.get, () => closePreferences.get());

    ipcMain.handle(
      CLOSE_BEHAVIOR_CHANNELS.set,
      async (_event, value: unknown) => {
        if (!isCloseBehavior(value)) {
          return { ok: false, reason: "invalid_value" } as const;
        }
        try {
          await closePreferences.set(value);
          return { ok: true } as const;
        } catch (err) {
          console.warn("[close-behavior] failed to persist", err);
          return { ok: false, reason: "persist_failed" } as const;
        }
      },
    );

    ipcMain.handle(
      CLOSE_BEHAVIOR_CHANNELS.isTraySupported,
      () => trayHandle?.isSupported() ?? false,
    );

    ipcMain.on(CLOSE_BEHAVIOR_CHANNELS.acknowledge, (event, requestId: unknown) => {
      closePrompt.acknowledge(event.sender, requestId);
    });
    ipcMain.on(
      CLOSE_BEHAVIOR_CHANNELS.respond,
      (event, payload: unknown) => {
        closePrompt.respond(event.sender, payload);
      },
    );

    const loginCredentials = registerLoginCredentialHandlers(userDataPath);
    app.once("will-quit", () => loginCredentials.dispose());
    desktopInitialized = true;
    createWindow();

    // The handle stays inert until a successful close-to-tray operation.
    trayHandle = createTray({
      getMainWindow: () => mainWindow,
      onQuit: quitApplication,
      labels: resolveTrayLabels(),
      iconPath: buildTrayIconPath({
        isDev: is.dev,
        resourcesPath: is.dev ? app.getAppPath() : process.resourcesPath,
      }),
    });

    // Fully teardown on quit so we don't leave a stale icon behind if the
    // user kills the app with the window hidden.
    app.on("before-quit", () => {
      trayHandle?.destroy();
      trayHandle = null;
    });

    setupAutoUpdater(() => mainWindow, {
      getUpdateUrl: () => runtimeConfigResult.ok
        ? runtimeConfigResult.config.updateUrl
        : undefined,
    });
    setupDaemonManager(() => mainWindow, () => serverSwitch.blocked);
    setupLocalDirectory(() => mainWindow);
    setupSourceCode(ipcMain, async (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      const frame = event.senderFrame;
      const userId = authSessionCoordinator.currentUserId();
      if (!window || !frame || !userId || !runtimeConfigResult.ok) return null;
      const generation = authSessionGeneration;
      const isAuthorized = () => !serverSwitch.blocked && generation === authSessionGeneration &&
        !window.isDestroyed() && !frame.detached && frame === window.webContents.mainFrame &&
        (window === mainWindow || (issueWindows.has(window) && authSessionCoordinator.isCurrentIssueSession(window)));
      if (!isAuthorized()) return null;
      const session = await getSourceDaemonSession(runtimeConfigResult.config.apiUrl, userId);
      if (!session) return null;
      return { ...session, isCurrent: () => isAuthorized() && session.isCurrent() };
    });

    app.on("activate", () => {
      const window = ensureMainWindow();
      if (window) focusMainWindow(window);
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
