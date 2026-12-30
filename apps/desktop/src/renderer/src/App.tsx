import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { parseDesktopAccountPath } from "../../shared/account-navigation";
import { installDesktopAIAssistAdapter } from "./platform/desktop-ai-assist-adapter";
import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { clearClientSessionData } from "@multica/core/platform";
import { CoreProvider } from "@multica/core/platform";
import { pickLocale, type LocaleResources, type SupportedLocale } from "@multica/core/i18n";
import { useAuthStore, type AuthRecoveryState } from "@multica/core/auth";
import { useWelcomeStore } from "@multica/core/onboarding";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { useWorkspaceList } from "@multica/core/workspace";
import { api } from "@multica/core/api";
import { useHasOnboarded } from "@multica/core/paths";
import { setCurrentWorkspace, getCurrentSlug, subscribeToCurrentSlug } from "@multica/core/platform";
import { DesktopAppearanceProvider } from "./platform/desktop-appearance-provider";
import { MulticaIcon } from "@multica/ui/components/common/multica-icon";
import { Toaster } from "@multica/ui/components/ui/sonner";
import { DesktopEndpointSetupPage } from "./pages/endpoint-setup";
import { DesktopConnectionRecoveryBoundary } from "./components/connection-recovery-boundary";
import { useWorkspaceConnectionRecovery } from "./hooks/use-workspace-connection-recovery";
import { UpdateNotification, UpdateNotificationNavigationProvider } from "./components/update-notification";
import { useTabStore, getActiveGroup } from "./stores/tab-store";
import { useWindowOverlayStore } from "./stores/window-overlay-store";
import { accountBootstrapDestination } from "./platform/account-bootstrap";
import { applyWorkspaceScopeAction, nextWorkspaceScope, type WorkspaceScope } from "./platform/workspace-daemon-scope";
import { useOpenSettingsShortcut } from "./hooks/use-open-settings-shortcut";
import { useDaemonIPCBridge } from "./platform/daemon-ipc-bridge";
import { syncDaemonOnLogin } from "./platform/daemon-login-sync";
import { createDesktopLocaleAdapter, createDesktopLocaleReload } from "./platform/i18n-adapter";
import { captureEvent } from "@multica/core/analytics";
import { loadLocaleNamespace } from "@multica/views/locales/namespace-loader";
import {
  getLoadedBootLocaleResources,
  loadBootLocaleResources,
} from "./platform/boot-locale";
import { DesktopClientUsageReporter } from "./platform/client-usage-reporter";
import { DiagnosticRouteReporter } from "./platform/diagnostic-route-reporter";
import { flushFreezeBreadcrumb } from "./freeze-flush";
import { DesktopAuthSessionBridge } from "./platform/auth-session-bridge";
import { DesktopInstallationMetadataBridge } from "./platform/installation-metadata-bridge";
import {
  applyIssueWindowSeed,
  collectIssueWindowSeed,
} from "./platform/issue-window-seed";
import {
  tearDownOnLogout,
  tearDownOnSessionExpiry,
  type SessionTeardown,
} from "./platform/session-teardown";

const CloseBehaviorPrompt = lazy(() =>
  import("./components/close-behavior-prompt").then((m) => ({
    default: m.CloseBehaviorPrompt,
  })),
);
const AdminSessionBoundary = lazy(() =>
  import("@multica/views/admin/session-boundary").then((m) => ({
    default: m.AdminSessionBoundary,
  })),
);

const WindowOverlay = lazy(() =>
  import("./components/window-overlay").then((m) => ({ default: m.WindowOverlay })),
);
const DesktopLoginPage = lazy(() =>
  import("./pages/login").then((m) => ({ default: m.DesktopLoginPage })),
);
const loadDesktopShell = () =>
  import("./components/desktop-layout").then((m) => ({ default: m.DesktopShell }));
const loadIssueWindow = () =>
  import("./components/issue-window").then((m) => ({ default: m.IssueWindow }));

const DesktopShell = lazy(loadDesktopShell);
const IssueWindow = lazy(loadIssueWindow);

// Pre-warm the primary shell + route chunk concurrently with /api/me on warm
// token boots so the authenticated view mounts immediately when auth resolves
// instead of serializing a dynamic import after /api/me.
let bootShellPrewarmed = false;
function prewarmBootShellChunks(windowKind: "main" | "issue"): void {
  if (bootShellPrewarmed) return;
  bootShellPrewarmed = true;
  if (windowKind === "issue") {
    void loadIssueWindow();
    void import("./pages/issue-detail-page");
    return;
  }
  try {
    if (localStorage.getItem("multica_token")) {
      void loadDesktopShell();
      void import("@multica/views/issues/page");
    }
  } catch {
    // Ignore storage read errors in restricted environments.
  }
}

function AppBootSplash() {
  return (
    <div className="flex h-screen items-center justify-center">
      <MulticaIcon className="size-6 animate-pulse" />
    </div>
  );
}

// BCP-47 region tags for the <html lang> attribute, mirroring
// apps/web/app/layout.tsx HTML_LANG. index.html ships a static lang="en";
// we sync it to the resolved locale at boot so screen readers announce the
// right language.
const HTML_LANG: Record<SupportedLocale, string> = {
  en: "en",
  "zh-Hans": "zh-CN",
};

const PENDING_AUTH_RECOVERY: AuthRecoveryState = {
  isRetrying: false,
  nextRetryAt: null,
  failure: null,
};


/**
 * Cmd/Ctrl+W: close the active tab. When the last real tab is closed
 * (or no tabs/workspace exist — e.g. login page), close the window.
 *
 * Mounted at the App root so every renderer state — including login,
 * loading, onboarding, and runtime-config errors — has a working Cmd+W
 * handler. Without this, states outside the tab shell would swallow the
 * shortcut and do nothing.
 */
function useCmdWCloseTab() {
  useEffect(() => {
    return window.desktopAPI.onCloseActiveTab(() => {
      if (window.desktopAPI.windowContext?.kind === "issue") {
        window.desktopAPI.closeWindow();
        return;
      }
      const store = useTabStore.getState();
      const group = getActiveGroup(store);
      if (!group || group.tabs.length <= 1) {
        // Last tab (or no tabs) — close the window.
        window.desktopAPI.closeWindow();
        return;
      }
      // Multiple tabs — close the active one.
      store.closeActiveTab();
    });
  }, []);
}

function IssueWindowSeedResponder() {
  const qc = useQueryClient();
  useEffect(() => {
    return window.desktopAPI.onIssueWindowSeedRequest?.((path) =>
      collectIssueWindowSeed(qc, path),
    );
  }, [qc]);
  return null;
}

function IssueWindowContent() {
  const user = useAuthStore((state) => state.user);
  const isLoading = useAuthStore((state) => state.isLoading);
  const authStatus = useAuthStore((state) => state.status);
  const authRecovery = useAuthStore((state) => state.recovery);
  const retryAuthentication = useAuthStore((state) => state.retryAuthentication);
  const context = window.desktopAPI.windowContext ?? { kind: "main" as const };

  if (context.kind !== "issue") return null;
  return (
    <DesktopConnectionRecoveryBoundary
      recovery={authStatus === "recovering" ? authRecovery ?? PENDING_AUTH_RECOVERY : null}
      onRetry={retryAuthentication}
    >
      {isLoading ? (
        <AppBootSplash />
      ) : (
        <Suspense fallback={<AppBootSplash />}>
          {user?.requires_account_setup || user?.requires_password_change
            ? <DesktopLoginPage />
            : user ? <IssueWindow context={context} /> : <DesktopLoginPage />}
        </Suspense>
      )}
    </DesktopConnectionRecoveryBoundary>
  );
}

export function AppContent({ onServerEditorOpenChange }: { onServerEditorOpenChange: (open: boolean) => void }) {
  const user = useAuthStore((s) => s.user);
  const isLoading = useAuthStore((s) => s.isLoading);
  const authStatus = useAuthStore((s) => s.status);
  const authRecovery = useAuthStore((s) => s.recovery);
  const retryAuthentication = useAuthStore((s) => s.retryAuthentication);
  const qc = useQueryClient();
  const restricted = user?.requires_account_setup === true || user?.requires_password_change === true;
  useEffect(() => window.desktopAPI.onRuntimeConfigReset(async () => {
    api.invalidateSession();
    await qc.cancelQueries();
    useAuthStore.setState({user: null, status: "unauthenticated", isLoading: false, expired: false, recovery: null});
    tearDownOnSessionExpiry(sessionTeardown);
    clearClientSessionData(qc);
    localStorage.removeItem("multica_token");
    setCurrentWorkspace(null, null);
  }), [qc]);
  useEffect(() => {
    if (!restricted) return;
    setCurrentWorkspace(null, null);
    useWindowOverlayStore.getState().open({type: user?.requires_account_setup ? "account-setup" : "password-change"});
  }, [restricted, user]);

  // Only authentication blocks account entry. Workspace loading belongs to
  // the shared Query below and must not prolong this login transition.
  const [bootstrapping, setBootstrapping] = useState(false);

  const runtimeConfig = window.desktopAPI.runtimeConfig.ok
    ? window.desktopAPI.runtimeConfig.config
    : null;

  // Tell the main process which backend URL we talk to, so daemon-manager
  // can pick the matching CLI profile (server_url from ~/.multica config).
  useEffect(() => {
    if (!runtimeConfig) return;
    window.daemonAPI.setTargetApiUrl(runtimeConfig.apiUrl);
  }, [runtimeConfig]);

  // Native links may arrive before identity recovery. Keep only the path;
  // authorized account reads still run after the authentication gates.
  const pendingAccountPath = useRef<string | null>(null);
  useEffect(() => window.desktopAPI.onAccountOpen?.((value) => {
    const path = parseDesktopAccountPath(value);
    if (!path) return;
    const current = useAuthStore.getState();
    if (!current.user || current.status !== "authenticated" || current.user.requires_account_setup || current.user.requires_password_change) {
      pendingAccountPath.current = path;
      return;
    }
    if (runtimeConfig) useTabStore.getState().setSessionOwner(JSON.stringify([runtimeConfig.apiUrl, current.user.id]));
    setCurrentWorkspace(null, null);
    useWindowOverlayStore.getState().close();
    useTabStore.getState().switchAccount(path);
  }), [runtimeConfig]);
  useEffect(() => {
    if (!user || restricted || authStatus !== "authenticated" || !runtimeConfig || !pendingAccountPath.current) return;
    const path = pendingAccountPath.current;
    pendingAccountPath.current = null;
    useTabStore.getState().setSessionOwner(JSON.stringify([runtimeConfig.apiUrl, user.id]));
    setCurrentWorkspace(null, null);
    useWindowOverlayStore.getState().close();
    useTabStore.getState().switchAccount(path);
  }, [user, restricted, authStatus, runtimeConfig]);

  // Listen for invite IDs delivered via deep link (multica://invite/<id>).
  // We open the overlay regardless of login state — if the user isn't logged
  // in, InvitePage's queries will fail and render the "not found" state,
  // which is acceptable; the expected pre-flight happens in the web app
  // (login + next=/invite/... dance) before the deep link is ever dispatched.
  useEffect(() => {
    return window.desktopAPI.onInviteOpen((invitationId) => {
      useWindowOverlayStore.getState().open({ type: "invite", invitationId });
    });
  }, []);

  // Listen for auth token delivered via deep link (multica://auth/callback?token=...).
  // daemonAPI.syncToken is handled separately by the [user] effect below, which
  // fires whenever a user logs in (deep link, session restore, account switch).
  useEffect(() => {
    return window.desktopAPI.onAuthToken(async (token) => {
      setBootstrapping(true);
      try {
        await useAuthStore.getState().loginWithToken(token);
      } catch {
        // Token invalid or expired — user stays on login page
      } finally {
        setBootstrapping(false);
      }
    });
  }, []);

  // Sync token and start the daemon whenever the user logs in. The ordering
  // inside syncDaemonOnLogin is load-bearing — see that module.
  useEffect(() => {
    if (!user || restricted || !runtimeConfig) return;
    const token = localStorage.getItem("multica_token");
    if (!token) return;
    const userId = user.id;
    (async () => {
      try {
        await syncDaemonOnLogin(
          window.daemonAPI,
          runtimeConfig.apiUrl,
          token,
          userId,
        );
      } catch (err) {
        console.error("Failed to sync daemon on login", err);
      }
    })();
  }, [user, restricted, runtimeConfig]);

  const workspaceListEnabled = !!user && !restricted && !bootstrapping && authStatus === "authenticated";
  const workspaceList = useWorkspaceList({ enabled: workspaceListEnabled });
  const {
    workspaces,
    ready: workspaceListReady,
  } = workspaceList;
  const { retry: retryWorkspaceList } =
    useWorkspaceConnectionRecovery(workspaceList, workspaceListEnabled);
  const wsCount = workspaces.length;
  const hasOnboarded = useHasOnboarded();

  // Bridge local daemon IPC status into the runtimes cache so this user's
  // own daemon flips to offline/online sub-second instead of waiting on the
  // server's 75s sweeper. Resolves wsId from the active tab so workspace
  // switches automatically rebind the subscription.
  const activeScope = useTabStore((s) => s.activeScope);
  const activeWorkspaceSlug = useTabStore((s) => s.activeWorkspaceSlug);
  const sessionOwner = useTabStore((s) => s.sessionOwner);
  const expectedOwner = user && runtimeConfig ? JSON.stringify([runtimeConfig.apiUrl, user.id]) : null;
  const ownerReady = expectedOwner === null || sessionOwner === expectedOwner;
  useLayoutEffect(() => {
    if (expectedOwner) useTabStore.getState().setSessionOwner(expectedOwner);
  }, [expectedOwner]);

  useLayoutEffect(() => {
    if (!ownerReady) return;
    const destination = accountBootstrapDestination({ authenticated: !!user && authStatus === "authenticated", restricted, hasOnboarded, activeScope, workspaceListReady, workspaceListUnavailable: workspaceList.unavailable, workspaceCount: wsCount });
    if (destination) {
      setCurrentWorkspace(null, null);
      useTabStore.getState().switchAccount();
    }
  }, [user, authStatus, restricted, hasOnboarded, activeScope, workspaceListReady, workspaceList.unavailable, wsCount, ownerReady]);
  const activeWsId = activeWorkspaceSlug
    ? workspaces.find((w) => w.slug === activeWorkspaceSlug)?.id
    : undefined;
  useDaemonIPCBridge(activeWsId);

  // Pre-workspace overlay routing for desktop. Mirrors the web layout
  // hard gate via overlays (desktop has no URL bar, so we open the
  // onboarding overlay instead of router.replace):
  //   onboarded + has workspace      → no overlay, dashboard
  //   un-onboarded (any wsCount):
  //     pending invites on email     → /invitations overlay
  //     no invites                   → /onboarding overlay
  //   onboarded + no workspace       → account fallback above
  //
  // V3 invariant: `onboarded_at != null` is the only path into the
  // dashboard. CreateWorkspace does not mark onboarded; only Step 3's
  // CompleteOnboarding (and AcceptInvitation) flip the flag. A user who
  // somehow has a workspace but no onboarded mark must be sent back to
  // /onboarding — we also clear the active workspace so the dashboard
  // doesn't render under the overlay with stale workspace context.
  useEffect(() => {
    // The layout effect can select the account tab before this effect runs.
    if (!user || restricted || !workspaceListReady || useTabStore.getState().activeScope === "account") return undefined;
    const { overlay, open } = useWindowOverlayStore.getState();
    if (overlay) return undefined;
    if (hasOnboarded && wsCount > 0) return undefined;
    if (!hasOnboarded) {
      // Stale workspace context (if any) would leak X-Workspace-Slug
      // headers into onboarding-time API calls. Clear it before opening
      // the overlay.
      setCurrentWorkspace(null, null);
      // Look up pending invitations by email. Network blip is non-fatal —
      // fall through to onboarding so the user isn't stuck on a blank
      // window. The sidebar's pending-invitations dropdown will surface
      // missed invites later once they're onboarded.
      let cancelled = false;
      void api
        .listMyInvitations()
        .then((invites) => {
          if (cancelled) return;
          const { overlay: latestOverlay, open: latestOpen } =
            useWindowOverlayStore.getState();
          if (latestOverlay) return;
          if (invites.length > 0) {
            qc.setQueryData(workspaceKeys.myInvitations(), invites);
            latestOpen({ type: "invitations" });
          } else {
            latestOpen({ type: "onboarding" });
          }
        })
        .catch(() => {
          if (cancelled) return;
          const { overlay: latestOverlay, open: latestOpen } =
            useWindowOverlayStore.getState();
          if (latestOverlay) return;
          latestOpen({ type: "onboarding" });
        });
      return () => {
        cancelled = true;
      };
    }
    open({ type: "new-workspace" });
    return undefined;
  }, [user, restricted, workspaceListReady, wsCount, workspaces, hasOnboarded, qc, activeScope]);


  // Validate persisted tab state against the current user's workspace list,
  // and pick an active workspace if none is set. Runs in useLayoutEffect
  // (synchronously after render, before paint) rather than the render
  // phase — the original render-phase pattern triggered React's
  // "Cannot update a component while rendering a different component"
  // warning because `switchWorkspace` is a Zustand setState that the
  // TabBar is subscribed to. useLayoutEffect flushes both renders before
  // the user sees anything, so there's no visible flicker.
  //
  // Gate on authoritative data: pending and initial errors expose no data,
  // while a failed background refetch retains the last successful list.
  useLayoutEffect(() => {
    if (!workspaceListReady || !ownerReady || restricted) return;
    const validSlugs = new Set(workspaces.map((w) => w.slug));
    useTabStore.getState().validateWorkspaceSlugs(validSlugs);
    const { activeWorkspaceSlug, switchWorkspace } = useTabStore.getState();
    if (!activeWorkspaceSlug && useTabStore.getState().activeScope !== "account" && workspaces.length > 0) {
      switchWorkspace(workspaces[0].slug);
    }
  }, [workspaces, workspaceListReady, ownerReady, restricted]);

  // Bind the managed daemon to every workspace this account gains during the
  // session (created, joined or shared); see platform/workspace-daemon-scope.
  const workspaceScopeRef = useRef<WorkspaceScope | null>(null);
  const workspaceIdsKey = workspaces.map((w) => w.id).join(",");
  useEffect(() => {
    const { scope, action } = nextWorkspaceScope(workspaceScopeRef.current, {
      userId: user?.id ?? null,
      listReady: workspaceListReady,
      workspaceIds: workspaceIdsKey ? workspaceIdsKey.split(",") : [],
    });
    workspaceScopeRef.current = scope;
    if (action === "none") return;
    applyWorkspaceScopeAction(window.daemonAPI, action).catch((err) => {
      console.warn("[daemon] workspace binding refresh failed:", err);
    });
  }, [user?.id, workspaceListReady, workspaceIdsKey]);

  return (
    <DesktopConnectionRecoveryBoundary
      recovery={authStatus === "recovering" ? authRecovery ?? PENDING_AUTH_RECOVERY : null}
      onRetry={authStatus === "recovering" ? retryAuthentication : retryWorkspaceList}
      onEditorOpenChange={onServerEditorOpenChange}
    >
      {isLoading || bootstrapping || !ownerReady ? (
        <AppBootSplash />
      ) : (
        <Suspense fallback={<AppBootSplash />}>
          {restricted ? <WindowOverlay /> : user ? <DesktopShell onRetryWorkspaceList={retryWorkspaceList} /> : <DesktopLoginPage />}
        </Suspense>
      )}
    </DesktopConnectionRecoveryBoundary>
  );
}

// Binds the teardown steps to this renderer's real stores and IPC. Which of
// them each path runs — and why logout stops the daemon while an expiry
// leaves it running — lives in platform/session-teardown.
const sessionTeardown: SessionTeardown = {
  reportAuthSession: (userId) =>
    window.desktopAPI.reportAuthSession?.(userId),
  resetTabs: () => useTabStore.getState().reset(),
  closeOverlay: () => useWindowOverlayStore.getState().close(),
  resetWelcome: () => useWelcomeStore.getState().reset(),
  clearDaemonToken: () => window.daemonAPI.clearToken(),
  stopDaemon: () => window.daemonAPI.stop(),
};

function handleDaemonLogout() {
  return tearDownOnLogout(sessionTeardown);
}

function handleSessionExpired() {
  tearDownOnSessionExpiry(sessionTeardown);
}

export default function App() {
  const { version, os } = window.desktopAPI.appInfo;
  const systemLocale = window.desktopAPI.systemLocale;
  const runtimeConfigResult = window.desktopAPI.runtimeConfig;
  useEffect(() => {
    if (runtimeConfigResult.ok) return;
    return window.desktopAPI.onRuntimeConfigReset(async () => {
      tearDownOnSessionExpiry(sessionTeardown);
      clearClientSessionData(new QueryClient());
      localStorage.removeItem("multica_token");
      setCurrentWorkspace(null, null);
    });
  }, [runtimeConfigResult]);
  // The fallback keeps renderer HMR safe while a main/preload rebuild is
  // restarting Electron; packaged builds always expose windowContext.
  const windowContext =
    window.desktopAPI.windowContext ?? { kind: "main" as const };
  prewarmBootShellChunks(windowContext.kind);
  // Seed workspace identity synchronously before the first render computes
  // deferRealtimeConnection so dedicated issue windows open 1 workspace-bound
  // WebSocket on the very first attempt.
  if (
    windowContext.kind === "issue" &&
    window.desktopAPI.issueWindowSeed?.workspaceSlug &&
    window.desktopAPI.issueWindowSeed?.workspaceId &&
    !getCurrentSlug()
  ) {
    setCurrentWorkspace(
      window.desktopAPI.issueWindowSeed.workspaceSlug,
      window.desktopAPI.issueWindowSeed.workspaceId,
    );
  }
  useCmdWCloseTab();
  // Mounted at the App root for the same reason as Cmd+W: the chord has to
  // work in every renderer state, not only inside the tab shell.
  useOpenSettingsShortcut();

  useEffect(() => installDesktopAIAssistAdapter(), []);

  // Flush a freeze/crash breadcrumb the main process parked from a previous
  // session. A true hang or process death can't report itself when it happens
  // (the renderer is blocked or gone), so the main process persists it and we
  // emit it here on the next boot. The in-thread, recoverable freeze tier is
  // handled separately by the shared watchdog in CoreProvider.
  useEffect(
    () =>
      flushFreezeBreadcrumb({
        getLastFreeze: () =>
          window.desktopAPI.getLastFreezeAsync
            ? window.desktopAPI.getLastFreezeAsync()
            : window.desktopAPI.getLastFreeze(),
        ackFreeze: (ts) => window.desktopAPI.ackFreeze(ts),
        capture: captureEvent,
      }),
    [],
  );

  // Stable identity reference so downstream effects (WS reconnect) don't
  // tear down on every parent render.
  const identity = useMemo(
    () => ({ platform: "desktop", version, os }),
    [version, os],
  );
  // Machine identity for intranet deployments that mint a session from a
  // device id. Read once at preload time; CoreProvider only reaches for it on a
  // boot with no stored token, and only when the server declares device auth.
  const deviceIdentity = window.desktopAPI.deviceIdentity;
  const deviceAuth = useMemo(
    () =>
      deviceIdentity
        ? {
            deviceId: deviceIdentity.deviceId,
            deviceName: deviceIdentity.deviceName,
          }
        : undefined,
    [deviceIdentity],
  );

  const localeReload = useMemo(
    () => createDesktopLocaleReload(() => window.location.reload()),
    [],
  );
  // Locale resolution happens once at app boot. The adapter waits for an
  // open recovery editor to be dismissed before requesting a locale reload.
  const localeAdapter = useMemo(
    () => createDesktopLocaleAdapter(systemLocale, localeReload.reload),
    [systemLocale, localeReload],
  );
  const locale = useMemo(() => pickLocale(localeAdapter), [localeAdapter]);
  const [loadedLocale, setLoadedLocale] = useState<{
    locale: SupportedLocale;
    bundle: LocaleResources;
  } | null>(() => {
    const cached = getLoadedBootLocaleResources(locale);
    return cached ? { locale, bundle: cached } : null;
  });

  useEffect(() => {
    let cancelled = false;
    const cached = getLoadedBootLocaleResources(locale);
    if (cached) {
      setLoadedLocale({ locale, bundle: cached });
      return undefined;
    }

    void loadBootLocaleResources(locale)
      .then((bundle) => {
        if (!cancelled) setLoadedLocale({ locale, bundle });
      })
      .catch(async () => {
        if (cancelled) return;
        // Preserve any already-loaded locale bundle on a failed switch; on cold
        // boot fall back to English before settling on an empty bundle.
        if (locale !== "en") {
          try {
            const fallback = await loadBootLocaleResources("en");
            if (!cancelled) {
              setLoadedLocale((prev) => prev ?? { locale: "en", bundle: fallback });
            }
            return;
          } catch {
            // Fall through to empty-bundle safeguard below.
          }
        }
        if (!cancelled) {
          setLoadedLocale((prev) => prev ?? { locale, bundle: {} });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [locale]);

  const activeLocale = loadedLocale?.locale ?? locale;
  const resources = useMemo(
    () => (loadedLocale ? { [loadedLocale.locale]: loadedLocale.bundle } : null),
    [loadedLocale],
  );

  // Keep <html lang> in sync with the resolved locale (index.html hardcodes
  // "en"). Drives the lang-scoped Japanese CJK font override and a11y.
  // useLayoutEffect (not useEffect) so lang is committed before the first
  // paint — otherwise Japanese users would see one frame of Kanji rendered
  // with the Chinese-first fallback stack before the override kicks in.
  useLayoutEffect(() => {
    document.documentElement.lang = HTML_LANG[activeLocale];
  }, [activeLocale]);

  // React to OS-level language changes detected by main on focus regain.
  // Only act when the user is following the system signal (no explicit
  // Settings choice) — otherwise their preference wins. Cross-device sync
  // for the explicit-choice case is handled inside CoreProvider.
  useEffect(() => {
    return window.desktopAPI.onSystemLocaleChanged((nextSystemLocale) => {
      if (localeAdapter.getUserChoice()) return;
      const next = pickLocale({
        ...localeAdapter,
        getSystemPreferences: () =>
          nextSystemLocale ? [nextSystemLocale] : [],
      });
      if (next === locale) return;
      localeAdapter.persist(next);
      localeAdapter.reload?.();
    });
  }, [localeAdapter, locale]);

  const currentSlug = useSyncExternalStore(
    subscribeToCurrentSlug,
    getCurrentSlug,
    () => null,
  );
  const activeScope = useTabStore((s) => s.activeScope);
  // Defer the initial WebSocket until the target workspace slug is set so
  // cold boot and workspace-scoped issue windows open 1 workspace-bound socket
  // instead of a throwaway account-level socket that immediately disconnects.
  const deferRealtimeConnection =
    windowContext.kind === "issue"
      ? windowContext.scope === "workspace" && !currentSlug
      : activeScope !== "account" && !currentSlug;

  const handleQueryClientCreated = useCallback((qc: QueryClient) => {
    if (windowContext.kind === "issue" && window.desktopAPI.issueWindowSeed) {
      applyIssueWindowSeed(qc, window.desktopAPI.issueWindowSeed);
    }
  }, [windowContext.kind]);

  return (
    <DesktopAppearanceProvider locale={activeLocale}>
      <UpdateNotificationNavigationProvider>
      {runtimeConfigResult.ok ? (
        resources ? (
        <CoreProvider
          apiBaseUrl={runtimeConfigResult.config.apiUrl}
          wsUrl={runtimeConfigResult.config.wsUrl}
          onLogout={
            windowContext.kind === "main" ? handleDaemonLogout : undefined
          }
          onSessionExpired={
            windowContext.kind === "main" ? handleSessionExpired : undefined
          }
          identity={identity}
          deviceAuth={deviceAuth}
          locale={activeLocale}
          resources={resources}
          namespaceLoader={loadLocaleNamespace}
          localeAdapter={localeAdapter}
          onQueryClientCreated={handleQueryClientCreated}
          deferRealtimeConnection={deferRealtimeConnection}
        >
          <DesktopAuthSessionBridge />
          <Suspense fallback={null}>
            <AdminSessionBoundary />
          </Suspense>
          <DesktopInstallationMetadataBridge />
          {windowContext.kind === "main" && <IssueWindowSeedResponder />}
          {windowContext.kind === "main" && (
            <Suspense fallback={null}>
              <CloseBehaviorPrompt />
            </Suspense>
          )}
          {windowContext.kind === "main" && <DiagnosticRouteReporter />}
          {windowContext.kind === "main" && (
            <DesktopClientUsageReporter
              apiUrl={runtimeConfigResult.config.apiUrl}
            />
          )}
          {windowContext.kind === "issue" ? (
            <IssueWindowContent />
          ) : (
            <AppContent onServerEditorOpenChange={localeReload.onEditorOpenChange} />
          )}
        </CoreProvider>
        ) : (
          <AppBootSplash />
        )
      ) : (
        <Suspense fallback={<AppBootSplash />}>
          <DesktopEndpointSetupPage
            initialError={runtimeConfigResult.needsSetup ? undefined : runtimeConfigResult.error.message}
          />
        </Suspense>
      )}
      <Toaster />
      {windowContext.kind === "main" && <UpdateNotification locale={activeLocale} />}
      </UpdateNotificationNavigationProvider>
    </DesktopAppearanceProvider>
  );
}
