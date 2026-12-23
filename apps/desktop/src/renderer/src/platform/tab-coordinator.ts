import type { DataRouter } from "react-router-dom";
import type { QueryClient } from "@tanstack/react-query";
import type {
  ExternalScrollSource,
  ScrollRestorationAdapter,
  ScrollRestorationEntry,
} from "@multica/views/platform";
import { createAppRouter } from "@/routes";
import {
  useTabStore,
  getActiveTab,
  restorationKeyForUrl,
  scrollMementoKey,
} from "@/stores/tab-store";
import {
  HotTabPool,
  MAX_HOT_TABS,
  type HotTabEntry,
} from "@/platform/hot-tab-pool";

/**
 * Tab Coordinator — the ONLY writer of Desktop's tab routers.
 *
 * Architecture:
 * - `useTabStore` remains the sole source of truth (virtual history stack,
 *   per-route `TabMemento`, and persisted schema).
 * - Within the active workspace scope, the Coordinator maintains a controlled
 *   LRU `HotTabPool` (cap = `MAX_HOT_TABS`) of per-tab `MemoryRouter`s rendered
 *   under React 19 `<Activity>` so switching between recently used tabs in the
 *   same workspace is instant and preserves DOM/component state.
 * - Account scope uses its own dedicated single `accountRouter`, never mixed
 *   into a workspace pool. Entering account scope, switching workspaces,
 *   logging out, or changing Server/viewer synchronously clears and disposes
 *   the entire workspace pool.
 * - Every router is guarded by a per-router navigation token tracker:
 *     - Location change WITH a pending token   → expected, consume it.
 *     - Location change WITHOUT a pending token → protocol error → bounded
 *       recovery toward that tab's own session URL.
 */

interface RouterGuard {
  pendingTokens: number;
  recoveryAttempts: number;
  unsubscribe: () => void;
  disposed: boolean;
}

const MAX_RECOVERY_ATTEMPTS = 5;

const hotTabPool = new HotTabPool<DataRouter>({ maxSize: MAX_HOT_TABS });
const hotTabListeners = new Set<() => void>();
let lastNotifiedSnapshot: readonly HotTabEntry<DataRouter>[] =
  hotTabPool.getEntries();

/** Dedicated single router for account scope (and non-workspace fallback). */
let accountRouter: DataRouter | null = null;

/** Per-router protocol-error & pending-token tracking. */
const routerGuards = new Map<DataRouter, RouterGuard>();

/** Per-tab reload generation within the active workspace so Cmd+R only remounts the reloaded tab. */
const tabGenerations = new Map<string, number>();

/** Per-tab host elements — where DOM scroll mementos are captured from. */
const hostElements = new Map<string, HTMLElement>();

/** Back-compat slot for legacy `registerActiveHostElement(el)` callers/tests. */
let legacyHostElement: HTMLElement | null = null;
let legacyHostTabId: string | null = null;

/** Query client for reload()'s current-page-scope invalidation. */
let queryClient: QueryClient | null = null;

let initialized = false;
let storeUnsubscribe: (() => void) | null = null;

/**
 * Scroll sources outside the outer DOM that the Coordinator cannot scan for
 * itself — currently the document inside a sandboxed HTML-attachment iframe
 * (opaque origin → `contentWindow.scrollY` throws). Keyed by tab id so each
 * tab's sources are captured only when that tab is outgoing.
 */
const externalScrollSources = new Map<
  string,
  Map<string, ExternalScrollSource>
>();

/** Identity of what the active host currently shows. */
let lastIdentity: string | null = null;
let lastActiveTabId: string | null = null;
/** The active session's url as last seen — the route the mounted DOM shows. */
let lastActiveUrl: string | null = null;
let lastSessionOwner: string | null = null;

function workspaceScopeKey(slug: string): string {
  return `workspace:${slug}`;
}

function currentRouterUrl(r: DataRouter): string {
  const { pathname, search, hash } = r.state.location;
  return `${pathname}${search ?? ""}${hash ?? ""}`;
}

function notifyHotTabListenersIfChanged(): void {
  const current = hotTabPool.getEntries();
  if (current === lastNotifiedSnapshot) return;
  lastNotifiedSnapshot = current;
  for (const listener of hotTabListeners) {
    listener();
  }
}

function navigateRouter(r: DataRouter, target: string): void {
  const guard = routerGuards.get(r);
  if (currentRouterUrl(r) === target) {
    if (guard) guard.recoveryAttempts = 0;
    return;
  }
  if (guard) guard.pendingTokens += 1;
  r.navigate(target, { replace: true });
}

function attachRouterGuard(
  r: DataRouter,
  getExpectedUrl: () => string | null,
): void {
  const guard: RouterGuard = {
    pendingTokens: 0,
    recoveryAttempts: 0,
    disposed: false,
    unsubscribe: () => {},
  };

  guard.unsubscribe = r.subscribe(() => {
    if (guard.disposed) return;
    if (guard.pendingTokens > 0) {
      guard.pendingTokens -= 1;
      guard.recoveryAttempts = 0;
      return;
    }
    const url = currentRouterUrl(r);
    const expected = getExpectedUrl();
    if (expected === null || url === expected) return;
    if (guard.recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) {
      console.error(
        `[tab-coordinator] giving up recovery after ${MAX_RECOVERY_ATTEMPTS} attempts ` +
          `(router at "${url}", session at "${expected}")`,
      );
      return;
    }
    guard.recoveryAttempts += 1;
    console.error(
      `[tab-coordinator] protocol error: router moved to "${url}" without a ` +
        `Coordinator token (session at "${expected}") — recovering ` +
        `(${guard.recoveryAttempts}/${MAX_RECOVERY_ATTEMPTS})`,
    );
    navigateRouter(r, expected);
  });

  routerGuards.set(r, guard);
}

function detachRouterGuard(r: DataRouter): void {
  const guard = routerGuards.get(r);
  if (!guard) return;
  guard.disposed = true;
  guard.unsubscribe();
  routerGuards.delete(r);
}

function createWorkspaceTabRouter(
  slug: string,
  tabId: string,
  initialUrl: string,
): DataRouter {
  const r = createAppRouter(initialUrl);
  attachRouterGuard(r, () => {
    const state = useTabStore.getState();
    if (state.activeScope !== "workspace" || state.activeWorkspaceSlug !== slug) {
      return null;
    }
    const tab = state.byWorkspace[slug]?.tabs.find((t) => t.id === tabId);
    return tab?.url ?? null;
  });
  return r;
}

function disposeAccountRouter(): void {
  if (!accountRouter) return;
  const r = accountRouter;
  accountRouter = null;
  detachRouterGuard(r);
  r.dispose();
}

function handleEntryEvicted(entry: HotTabEntry<DataRouter>): void {
  detachRouterGuard(entry.router);
  externalScrollSources.delete(entry.tabId);
  hostElements.delete(entry.tabId);
  if (legacyHostTabId === entry.tabId) {
    legacyHostElement = null;
    legacyHostTabId = null;
  }
}

function clearWorkspacePool(): void {
  const evicted = hotTabPool.clear(handleEntryEvicted);
  tabGenerations.clear();
  if (evicted.length > 0) {
    notifyHotTabListenersIfChanged();
  }
}

/**
 * Register (or unregister, when `source` is null) an external scroll source
 * for a tab. The view's ScrollRestorationAdapter is per-tab, so it passes its
 * own tabId here. Safe to call with null on cleanup.
 */
export function registerExternalScrollSource(
  tabId: string,
  containerKey: string,
  source: ExternalScrollSource | null,
): void {
  let perTab = externalScrollSources.get(tabId);
  if (!source) {
    if (!perTab) return;
    perTab.delete(containerKey);
    if (perTab.size === 0) externalScrollSources.delete(tabId);
    return;
  }
  if (!perTab) {
    perTab = new Map();
    externalScrollSources.set(tabId, perTab);
  }
  perTab.set(containerKey, source);
}

/**
 * Register or unregister a specific tab host's root DOM element.
 * Inside `<Activity mode="hidden">`, the host unregisters on hide so
 * `display: none` nodes are never scanned for scroll positions.
 */
export function registerTabHostElement(
  tabId: string,
  el: HTMLElement | null,
): void {
  if (el) {
    hostElements.set(tabId, el);
  } else {
    hostElements.delete(tabId);
  }
}

/**
 * Backwards-compatible registration for single-host callers and tests.
 * Associates the element with the currently active tab.
 */
export function registerActiveHostElement(el: HTMLElement | null): void {
  const activeId = getActiveTab(useTabStore.getState())?.id ?? lastActiveTabId;
  if (el) {
    legacyHostElement = el;
    legacyHostTabId = activeId;
    if (activeId) hostElements.set(activeId, el);
  } else {
    if (legacyHostTabId && hostElements.get(legacyHostTabId) === legacyHostElement) {
      hostElements.delete(legacyHostTabId);
    } else if (activeId && hostElements.get(activeId) === legacyHostElement) {
      hostElements.delete(activeId);
    }
    legacyHostElement = null;
    legacyHostTabId = null;
  }
}

export function registerCoordinatorQueryClient(qc: QueryClient): void {
  queryClient = qc;
}

export function getHotTabEntries(): readonly HotTabEntry<DataRouter>[] {
  return hotTabPool.getEntries();
}

export function subscribeHotTabEntries(listener: () => void): () => void {
  hotTabListeners.add(listener);
  return () => {
    hotTabListeners.delete(listener);
  };
}

export function getAccountRouter(initialUrl?: string): DataRouter {
  if (!accountRouter) {
    const startUrl =
      initialUrl ??
      (useTabStore.getState().activeScope === "account"
        ? getActiveTab(useTabStore.getState())?.url
        : undefined) ??
      "/";
    accountRouter = createAppRouter(startUrl);
    attachRouterGuard(accountRouter, () => {
      const state = useTabStore.getState();
      if (state.activeScope === "account") {
        return getActiveTab(state)?.url ?? "/account";
      }
      return "/";
    });
  }
  return accountRouter;
}

/**
 * Returns the router for the currently active session: the active workspace
 * hot-tab router when in workspace scope, or the dedicated account router
 * otherwise.
 */
export function getAppRouter(): DataRouter {
  const state = useTabStore.getState();
  if (state.activeScope === "workspace" && state.activeWorkspaceSlug) {
    const active = getActiveTab(state);
    if (active) {
      const existing = hotTabPool.get(active.id);
      if (existing) return existing.router;
    }
  }
  return getAccountRouter();
}

/**
 * Serves saved scroll offsets back to mounting views (pull-based restore —
 * see ScrollRestorationProvider in @multica/views/platform). Offsets are
 * looked up live against the tab's memento, scoped to the route the view is
 * mounting under, so in-tab back/forward pulls each route's own offsets.
 */
export function createScrollRestorationAdapter(
  tabId: string,
): ScrollRestorationAdapter {
  const activeRouteKey = (): string | null => {
    const state = useTabStore.getState();
    const active = getActiveTab(state);
    if (!active || active.id !== tabId) return null;
    return restorationKeyForUrl(active.url);
  };
  return {
    get(containerKey) {
      const routeKey = activeRouteKey();
      if (routeKey === null) return undefined;
      const active = getActiveTab(useTabStore.getState());
      return active?.memento.scroll[scrollMementoKey(routeKey, containerKey)];
    },
    getViewState(entryKey) {
      const routeKey = activeRouteKey();
      if (routeKey === null) return undefined;
      const active = getActiveTab(useTabStore.getState());
      return active?.memento.view[scrollMementoKey(routeKey, entryKey)];
    },
    setViewState(entryKey, value, routePathname) {
      const routeKey = routePathname ?? activeRouteKey();
      if (routeKey === null) return;
      useTabStore.getState().commitViewState(tabId, routeKey, entryKey, value);
    },
    registerExternalSource(containerKey, source) {
      registerExternalScrollSource(tabId, containerKey, source);
    },
  };
}

/**
 * Capture the mounted route's restorable view state from the outgoing tab's
 * host element. Runs synchronously inside Zustand's `set()` notification,
 * before React hides or unmounts the outgoing tab.
 */
function captureScrollEntries(
  outgoingTabId: string | null,
): Record<string, ScrollRestorationEntry> {
  const entries: Record<string, ScrollRestorationEntry> = {};
  const hostEl =
    (outgoingTabId ? hostElements.get(outgoingTabId) : undefined) ??
    (outgoingTabId === legacyHostTabId || legacyHostTabId === null
      ? legacyHostElement
      : null);
  if (hostEl) {
    const els = hostEl.querySelectorAll<HTMLElement>("[data-tab-scroll-root]");
    els.forEach((el) => {
      const key = el.getAttribute("data-tab-scroll-root") || "main";
      entries[key] = { top: el.scrollTop, height: el.scrollHeight };
    });
  }
  if (outgoingTabId) {
    const sources = externalScrollSources.get(outgoingTabId);
    if (sources) {
      for (const [key, source] of sources) {
        const entry = source.capture();
        if (entry) entries[key] = entry;
      }
    }
  }
  return entries;
}

function syncPoolAndReconcile(
  state: ReturnType<typeof useTabStore.getState>,
): void {
  // Server or viewer switch (excluding one-time null → owner adoption) wipes
  // all kept-alive routers immediately.
  if (lastSessionOwner !== null && state.sessionOwner !== lastSessionOwner) {
    clearWorkspacePool();
    disposeAccountRouter();
  }
  lastSessionOwner = state.sessionOwner;

  if (state.activeScope === "workspace" && state.activeWorkspaceSlug) {
    const slug = state.activeWorkspaceSlug;
    const group = state.byWorkspace[slug];
    const active = group
      ? (group.tabs.find((t) => t.id === group.activeTabId) ?? null)
      : null;

    if (!group || !active) {
      clearWorkspacePool();
      return;
    }

    const scopeKey = workspaceScopeKey(slug);
    if (hotTabPool.scopeKey !== null && hotTabPool.scopeKey !== scopeKey) {
      clearWorkspacePool();
    }

    const validTabIds = new Set(group.tabs.map((t) => t.id));
    const pruned = hotTabPool.pruneClosed(validTabIds, handleEntryEvicted);
    for (const entry of pruned) {
      tabGenerations.delete(entry.tabId);
    }

    const generation = tabGenerations.get(active.id) ?? 0;
    const { entry, reused } = hotTabPool.activate({
      scopeKey,
      tabId: active.id,
      generation,
      initialUrl: active.url,
      createRouter: (initialUrl) =>
        createWorkspaceTabRouter(slug, active.id, initialUrl),
      onEvict: handleEntryEvicted,
    });

    notifyHotTabListenersIfChanged();

    if (reused) {
      navigateRouter(entry.router, active.url);
    }
    return;
  }

  // Account scope or none (logout / zero-workspace): clear workspace pool
  // synchronously so no hidden workspace subtree can survive outside its scope.
  clearWorkspacePool();

  if (state.activeScope === "account") {
    const active = getActiveTab(state);
    const target = active?.url ?? "/account";
    const r = getAccountRouter(target);
    navigateRouter(r, target);
    return;
  }

  if (accountRouter) {
    if (state.accountGroup === null) {
      disposeAccountRouter();
    } else {
      navigateRouter(accountRouter, "/");
    }
  }
}

function handleStoreChange(reloadTriggered = false): void {
  const state = useTabStore.getState();
  const active = getActiveTab(state);
  const activeGeneration =
    state.activeScope === "workspace" && active
      ? (tabGenerations.get(active.id) ?? 0)
      : state.mountGeneration;
  const identity = active
    ? `${state.activeScope}:${state.activeWorkspaceSlug ?? "none"}:${active.id}:${activeGeneration}`
    : null;
  const activeUrl = active?.url ?? null;

  // Capture whenever what the DOM currently shows is about to be replaced or
  // hidden: a host switch (tab switch / reload / workspace switch / close) OR
  // an in-tab navigation (url change on the same tab — back/forward included).
  const hostSwitching = identity !== lastIdentity || reloadTriggered;
  const inTabNavigation = !hostSwitching && activeUrl !== lastActiveUrl;
  if (hostSwitching || inTabNavigation) {
    const outgoingTabId = lastActiveTabId;
    const outgoingUrl = lastActiveUrl;
    lastIdentity = identity;
    lastActiveTabId = active?.id ?? null;
    lastActiveUrl = activeUrl;
    const captured =
      outgoingTabId && outgoingUrl ? captureScrollEntries(outgoingTabId) : null;
    if (outgoingTabId && hostSwitching) {
      externalScrollSources.delete(outgoingTabId);
    }
    if (outgoingTabId && outgoingUrl && captured) {
      const routeKey = restorationKeyForUrl(outgoingUrl);
      // Always commit — REPLACE semantics clear entries for containers that
      // scrolled back to 0; the store skips the write when nothing changed.
      useTabStore
        .getState()
        .commitScrollMemento(outgoingTabId, routeKey, captured);
    }
  }

  syncPoolAndReconcile(useTabStore.getState());
}

function handleReloadGenerationChange(generation: number): void {
  // RFC: reload = remount + invalidate the current page's query scope.
  // `type: "active"` limits invalidation to queries with mounted observers —
  // i.e. exactly the current visible page — and is explicitly NOT a global
  // cache invalidation.
  void generation;
  queryClient?.invalidateQueries({ type: "active", refetchType: "none" });
}

/**
 * Wire the Coordinator: store → router pool reconciliation and per-router
 * protocol-error detection. Idempotent — the host calls it on mount.
 */
export function initTabCoordinator(): void {
  if (initialized) return;
  initialized = true;

  let prevGeneration = useTabStore.getState().mountGeneration;
  storeUnsubscribe = useTabStore.subscribe((state) => {
    let reloadTriggered = false;
    if (state.mountGeneration !== prevGeneration) {
      const incremented = state.mountGeneration > prevGeneration;
      prevGeneration = state.mountGeneration;
      if (incremented) {
        reloadTriggered = true;
        handleReloadGenerationChange(state.mountGeneration);
        if (state.activeScope === "workspace") {
          const active = getActiveTab(state);
          if (active) {
            tabGenerations.set(
              active.id,
              (tabGenerations.get(active.id) ?? 0) + 1,
            );
          }
        }
      }
    }
    handleStoreChange(reloadTriggered);
  });

  // Prime identity tracking and align the active router with whatever the store
  // rehydrated to.
  const state = useTabStore.getState();
  const active = getActiveTab(state);
  lastSessionOwner = state.sessionOwner;
  lastIdentity = active
    ? `${state.activeScope}:${state.activeWorkspaceSlug ?? "none"}:${active.id}:${
        state.activeScope === "workspace"
          ? (tabGenerations.get(active.id) ?? 0)
          : state.mountGeneration
      }`
    : null;
  lastActiveTabId = active?.id ?? null;
  lastActiveUrl = active?.url ?? null;
  syncPoolAndReconcile(state);
}

/**
 * Synchronously tear down all kept-alive routers, subscriptions, and host
 * registrations. Used on logout, server switch, and test cleanup.
 */
export function resetTabCoordinator(): void {
  storeUnsubscribe?.();
  storeUnsubscribe = null;
  clearWorkspacePool();
  disposeAccountRouter();
  routerGuards.clear();
  hostElements.clear();
  externalScrollSources.clear();
  tabGenerations.clear();
  legacyHostElement = null;
  legacyHostTabId = null;
  queryClient = null;
  lastIdentity = null;
  lastActiveTabId = null;
  lastActiveUrl = null;
  lastSessionOwner = null;
  initialized = false;
  notifyHotTabListenersIfChanged();
}

/** Test-only alias kept for existing test suites. */
export function __resetTabCoordinatorForTests(): void {
  resetTabCoordinator();
}
