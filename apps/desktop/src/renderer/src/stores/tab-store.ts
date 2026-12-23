import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createPersistStorage, defaultStorage } from "@multica/core/platform";
import { createSafeId } from "@multica/core/utils";
import { accountPath, parseAccountPath, accountRouteKey, isReservedSlug } from "@multica/core/paths";

function arrayMove<T>(items: readonly T[], from: number, to: number): T[] {
  const next = items.slice();
  const startIndex = from < 0 ? next.length + from : from;
  if (startIndex < 0 || startIndex >= next.length) return next;
  const endIndex = to < 0 ? next.length + to : to;
  if (startIndex === endIndex) return next;
  const [item] = next.splice(startIndex, 1);
  next.splice(endIndex, 0, item!);
  return next;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
//
// MUL-4741 Phase 2: tabs are *sessions*, not routers. A TabSession is pure
// serializable state — URL, identity, virtual history, and a memento of
// restorable view state. The single app router is a projection of the active
// session, driven exclusively by the tab Coordinator (src/platform/
// tab-coordinator.ts) which subscribes to this store and reconciles the
// router to `activeSession.url` with a navigation token. Nothing in this
// file touches react-router.

/**
 * One captured scroll position.
 *
 * `contentKey` is an optional fingerprint of the rendered content, used by
 * out-of-DOM scroll sources (the sandboxed HTML-attachment iframe — see
 * multica-ai#6405) to invalidate restoration when the content changed
 * (re-upload to the same attachment id). Plain `[data-tab-scroll-root]`
 * containers leave it undefined; identity comparison (undefined ===
 * undefined) means their behavior is unchanged.
 */
export interface ScrollMementoEntry {
  top: number;
  height: number;
  contentKey?: string;
}

export interface TabMemento {
  /**
   * Scroll offsets keyed `${routePathname}::${containerKey}` where the
   * container key is the `data-tab-scroll-root` attribute value ("main"
   * when bare). Scoping by route lets in-tab back/forward restore each
   * route's own offsets and stops same-named containers on different routes
   * from colliding (Linear keys its scroll memory the same way: route +
   * tab). `height` is the container's scrollHeight at capture time, kept
   * for diagnostics and future pre-sizing heuristics.
   */
  scroll: Record<string, ScrollMementoEntry>;
  /**
   * Generic restorable view-state entries, keyed like `scroll`
   * (`${routePathname}::${entryKey}`). The memento's second kind of cargo:
   * state that must survive the active tab's unmount but is not a scroll
   * offset — e.g. "this route's comment-highlight deep link already
   * landed". Unlike scroll these are not captured by DOM scan; views write
   * them through the restoration adapter when the state changes
   * (commitViewState) and read them back at mount.
   */
  view: Record<string, string>;
}

export function emptyMemento(): TabMemento {
  return { scroll: {}, view: {} };
}

export function scrollMementoKey(routeKey: string, containerKey: string): string {
  return `${routeKey}::${containerKey}`;
}

/**
 * Upper bound on a tab's view-state entries. Scroll entries are bounded by
 * REPLACE-per-route, but view entries are only cleared by the views that own
 * them — a long-lived (persisted) tab would otherwise accumulate one entry
 * per notification ever opened in it. Oldest-written entries evict first;
 * losing one merely re-runs a deep-link landing that old. Same bound as the
 * in-session scroll cache (use-issue-detail-scroll-restore).
 */
const VIEW_MEMENTO_MAX_ENTRIES = 100;

export interface TabSession {
  id: string;
  /**
   * Full tab URL (pathname + search + hash). Every tab URL is
   * workspace-scoped: `/{workspaceSlug}/{route}/...`.
   */
  url: string;
  /**
   * Dedup identity: the pathname, plus the Inbox sub-view where applicable.
   * Other search/hash values (filters, anchors) are view state — opening
   * `/slug/issues?filter=a` while `/slug/issues?filter=b` exists focuses
   * the existing tab (RFC §8.2; deliberate semantic change from the old
   * exact-path dedupe).
   */
  resourceKey: string;
  title: string;
  /**
   * Pinned tabs render at the left of the tab bar as icon-only, suppress the
   * X close button, and turn any `navigation.push()` originating in them into
   * an `openInNewTab()` so they stay parked on their original path. Pinning
   * is invariant-preserving: pinned tabs always come before unpinned tabs in
   * a workspace's `tabs` array; `togglePin` / `moveTab` enforce this.
   */
  pinned: boolean;
  /**
   * Virtual per-tab history. The single router never uses its own history
   * (the Coordinator always navigates with replace), so back/forward are
   * session operations: move `index` and project `stack[index]` to `url`.
   */
  history: { stack: string[]; index: number };
  memento: TabMemento;
}

/** Back-compat alias — external consumers still say `Tab`. */
export type Tab = TabSession;

export interface WorkspaceTabGroup {
  tabs: TabSession[];
  /** Must be a valid tab.id in `tabs`; the empty-tabs state is transient only. */
  activeTabId: string;
  /**
   * Previously visited tabs of this group, most recent first. Never contains
   * `activeTabId`, never contains an id that is no longer in `tabs`.
   *
   * This is the group's MRU (most-recently-used) order, and it exists for one
   * question: where do we land when the active tab goes away? Closing a tab
   * returns to the tab you were last looking at (MUL-5665), not to a
   * positional neighbour — opening a detail tab from a list, then closing it,
   * must put you back on that list even when the tab bar appended the new tab
   * far away from it.
   */
  recentTabIds: string[];
}

export type TabScope = "account" | "workspace" | "none";

interface TabStore {
  activeScope: TabScope;
  /** Last visited workspace; account scope deliberately clears the active slug. */
  lastWorkspaceSlug: string | null;
  /** Transient focus intent; explicit same-URL opens still get a new key. */
  isScopeResume: boolean;
  isHistoryTraversal: boolean;
  navigationKey: number;
  accountGroup: WorkspaceTabGroup | null;
  /** Server/viewer owner of persisted client state; never a credential. */
  sessionOwner: string | null;
  setSessionOwner: (owner: string) => void;
  switchAccount: (path?: string, opts?: { replace?: boolean }) => void;
  /**
   * The workspace currently visible in the TabBar / TabContent. Null in three
   * cases:
   *   - Fresh install, before any workspace exists or is selected.
   *   - Logged-out state (reset() wipes it).
   *   - Every workspace the user had access to got deleted / revoked.
   * When null, TabContent renders nothing and the WindowOverlay takes over.
   */
  activeWorkspaceSlug: string | null;

  /**
   * Tab groups keyed by workspace slug. Each slug maps to an independent
   * (tabs, activeTabId) pair; switching workspaces swaps the visible set
   * without affecting any other group. Cross-workspace tab leakage is
   * impossible by construction because there is no global tab array.
   */
  byWorkspace: Record<string, WorkspaceTabGroup>;

  /**
   * Bumped by reloadActiveTab. The ActiveTabHost keys its subtree on
   * `${activeTabId}:${mountGeneration}` so a bump force-remounts the whole
   * page tree (RFC: reload is a remount, never router.revalidate()).
   * Deliberately NOT persisted.
   */
  mountGeneration: number;

  /**
   * Switch to a workspace.
   *   - If the group doesn't exist yet, create it with a single default tab.
   *   - If `openPath` is given, find a tab with that resourceKey and activate
   *     it; otherwise add a new tab and activate it.
   *   - If `openPath` is omitted, restore the group's last active tab
   *     (VSCode / Slack behavior — workspaces resume where you left off).
   */
  switchWorkspace: (slug: string, openPath?: string) => void;
  /**
   * Open-or-activate (dedupes by resourceKey) a tab in the active workspace.
   * `activate` focuses the opened/existing tab in the SAME store write — a
   * separate setActiveTab call would give subscribers (and React) two full
   * passes for one user action.
   */
  openTab: (
    path: string,
    title: string,
    opts?: { activate?: boolean },
  ) => string;
  /** Always creates a new tab (no dedupe) in the active workspace. */
  addTab: (path: string, title: string) => string;
  /**
   * Close a tab. Finds it across all workspaces (callers like the X button
   * only know the tab id, not the owning workspace). If this is the last
   * tab in its workspace, reseed a default tab so the invariant
   * "every live workspace has at least one tab" holds.
   *
   * Closing the ACTIVE tab activates the group's most recently visited
   * surviving tab (`recentTabIds`), falling back to the positional neighbour
   * only when that order is empty.
   */
  closeTab: (tabId: string) => void;
  /** Close every other unpinned tab in the target tab's workspace. */
  closeOtherTabs: (tabId: string) => void;
  /**
   * Activate a tab. Finds it across all workspaces. Sets both the owning
   * workspace as active and that group's activeTabId; needed for any code
   * path that "jumps" to a tab belonging to a non-active workspace.
   */
  setActiveTab: (tabId: string) => void;
  /** Patch display metadata of a tab (title-sync). Finds across groups. */
  updateTab: (tabId: string, patch: Partial<Pick<TabSession, "title">>) => void;
  /**
   * In-tab navigation: update the active session's url/resourceKey and its
   * virtual history. This is the ONLY way a session's url changes; the
   * Coordinator reconciles the router afterwards.
   */
  navigateActiveSession: (url: string, opts?: { replace?: boolean }) => void;
  /** Session-driven back/forward (there is no router history to pop). */
  goBack: () => void;
  goForward: () => void;
  /**
   * Persist captured scroll offsets for one route of a tab (Coordinator, on
   * deactivate / before in-tab navigation). REPLACE semantics per route: all
   * of the route's previous entries are dropped and the given ones written.
   * DOM roots retain explicit top:0 entries so history can distinguish a
   * visited route at the top from a route with no saved position.
   */
  commitScrollMemento: (
    tabId: string,
    routeKey: string,
    entries: Record<string, ScrollMementoEntry>,
  ) => void;
  /**
   * Write (string) or clear (undefined) one generic view-state entry for one
   * route of a tab (views, through the restoration adapter, at the moment
   * the state changes). Unlike scroll there is no capture pass and no
   * per-route REPLACE: each entry's lifecycle is owned by the view that
   * writes it.
   */
  commitViewState: (
    tabId: string,
    routeKey: string,
    entryKey: string,
    value: string | undefined,
  ) => void;
  /**
   * Force-remount the active tab at the same URL: bump mountGeneration.
   * Query invalidation for the current page's scope is handled by the
   * Coordinator (it watches this counter) so this action stays pure state.
   */
  reloadActiveTab: () => void;
  /**
   * Close the active tab. The always-safe escape from a route-level crash:
   * unlike reloadActiveTab (remounts the same crashing URL), closing
   * destroys the crashing session entirely and falls back to the last tab
   * you were on (or a reseeded default if it was the last tab).
   */
  closeActiveTab: () => void;
  /**
   * Reorder within the active workspace's group only. Clamped so a tab can
   * never cross the pinned / unpinned boundary — a drag that would move a
   * pinned tab into the unpinned zone (or vice versa) is dropped at the
   * boundary instead. This keeps the "pinned tabs first" invariant without
   * requiring callers to know about it.
   */
  moveTab: (fromIndex: number, toIndex: number) => void;
  /**
   * Flip a tab's pinned state. Pinning moves it to the end of the pinned
   * zone; unpinning moves it to the start of the unpinned zone. Both
   * preserve the "pinned tabs before unpinned tabs" invariant.
   */
  togglePin: (tabId: string) => void;
  /**
   * After the workspace list arrives/changes (login, realtime delete), drop
   * any tab group whose slug is no longer in `validSlugs`, and repoint
   * `activeWorkspaceSlug` if it pointed at one of the dropped groups.
   */
  validateWorkspaceSlugs: (validSlugs: Set<string>) => void;
  /**
   * Wipe everything. Called from logout so the next user doesn't inherit
   * the prior user's tabs. Zustand persist only writes to localStorage;
   * clearing the storage key alone would leave this live store intact
   * until app restart.
   */
  reset: () => void;
}

// ---------------------------------------------------------------------------
// Session identity helpers
// ---------------------------------------------------------------------------
//
// A tab's icon is NOT part of this model. It is derived from `tab.url` at
// render time via `routeIconForPath` (@multica/views/layout), which shares the
// route → icon map in `@multica/core/paths` with the sidebar nav — so the two
// surfaces cannot drift, and no stale icon can survive in persisted state.
// Title is likewise not determined here; it comes from document.title.

/** Extract the leading workspace slug from a path, or null if the path
 *  isn't workspace-scoped (global path, root, or empty). */
function extractWorkspaceSlug(path: string): string | null {
  const first = splitTabUrl(path).pathname.split("/").filter(Boolean)[0] ?? "";
  if (!first) return null;
  if (isReservedSlug(first)) return null;
  return first;
}

// ---------------------------------------------------------------------------
// URL helpers
// ---------------------------------------------------------------------------

/** Split a tab URL into pathname and the search+hash suffix. */
export function splitTabUrl(url: string): { pathname: string; suffix: string } {
  const searchIdx = url.indexOf("?");
  const hashIdx = url.indexOf("#");
  const cut =
    searchIdx === -1
      ? hashIdx
      : hashIdx === -1
        ? searchIdx
        : Math.min(searchIdx, hashIdx);
  if (cut === -1) return { pathname: url, suffix: "" };
  return { pathname: url.slice(0, cut), suffix: url.slice(cut) };
}

/** Inbox sub-views are distinct resources; other query/hash values are view state. */
export function resourceKeyForUrl(url: string): string {
  const { pathname, suffix } = splitTabUrl(url);
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 2 && segments[1] === "inbox") {
    const view = new URLSearchParams(suffix.split("#")[0]).get("view");
    if (view === "snoozed" || view === "archived") return `${pathname}?view=${view}`;
  }
  return pathname;
}

/**
 * Defensive: catch URLs that don't belong in the tab store, and normalize
 * the ones that do.
 *
 * Rejects:
 *  1. **Transition paths** (`/workspaces/new`, `/invite/...`). These are
 *     pre-workspace flows rendered by the window overlay on desktop, not
 *     tab routes. The navigation adapter normally intercepts these before
 *     they reach the store; this guard catches older persisted state.
 *  2. **Malformed workspace-scoped paths** like a stray `/issues/abc` that
 *     was constructed without the workspace prefix. The router would
 *     interpret `issues` as a workspace slug → NoAccessPage.
 *
 * Normalizes: a bare `/{slug}` (no route segment) becomes `/{slug}/issues` —
 * the workspace's default surface. This replaces the old in-router
 * `<Navigate to="issues">` index redirect (MUL-4741 invariant 1: the router
 * never self-navigates; URLs are normalized before they become sessions).
 *
 * Returns null for rejects (caller decides how to recover — usually by
 * dropping the tab or substituting a default).
 */
export function sanitizeTabPath(path: string): string | null {
  if (splitTabUrl(path).pathname === "/account") {
    const destination = parseAccountPath(path);
    return destination ? accountPath(destination) : null;
  }
  const { pathname, suffix } = splitTabUrl(path);
  const segments = pathname.split("/").filter(Boolean);
  const firstSegment = segments[0] ?? "";
  if (!firstSegment) return null;
  if (isReservedSlug(firstSegment)) {
    // Don't log for known transition paths — these are legitimate inputs
    // at the interception boundary (older persisted state or stale callers).
    const isTransition = path === "/workspaces/new" || path.startsWith("/invite/");
    if (!isTransition) {
      console.warn(
        `[tab-store] tab path "${path}" starts with reserved slug "${firstSegment}" — ` +
          `caller likely forgot the workspace prefix. Dropping.`,
      );
    }
    return null;
  }
  if (segments.length === 1) {
    return `/${firstSegment}/issues${suffix}`;
  }
  return path;
}

// ---------------------------------------------------------------------------
// Session factory
// ---------------------------------------------------------------------------

function createId(): string {
  return createSafeId();
}

function makeSession(url: string, title: string): TabSession {
  return {
    id: createId(),
    url,
    resourceKey: resourceKeyForUrl(url),
    title,
    pinned: false,
    history: { stack: [url], index: 0 },
    memento: emptyMemento(),
  };
}

/** Index of the first unpinned tab in a group (== pinned count). */
function pinnedBoundary(tabs: TabSession[]): number {
  let i = 0;
  while (i < tabs.length && tabs[i].pinned) i++;
  return i;
}

/** Default entry point for a workspace — its issues list. */
function defaultPathFor(slug: string): string {
  return `/${slug}/issues`;
}

function defaultTabFor(slug: string): TabSession {
  const path = defaultPathFor(slug);
  return makeSession(path, "Issues");
}

// ---------------------------------------------------------------------------
// Group helpers
// ---------------------------------------------------------------------------

/**
 * Build a group with its MRU order reconciled against the new (tabs,
 * activeTabId) pair. Every write that changes which tab is active or which
 * tabs exist goes through here, so `recentTabIds` cannot drift from `tabs`.
 *
 * `prev` is the group being replaced: when the active tab changes, the
 * outgoing tab becomes the most recent visit. Pass null when seeding a brand
 * new group (nothing has been visited yet).
 */
function reconcileGroup(
  prev: WorkspaceTabGroup | null,
  tabs: TabSession[],
  activeTabId: string,
): WorkspaceTabGroup {
  const live = new Set(tabs.map((t) => t.id));
  const carried =
    prev && prev.activeTabId !== activeTabId
      ? [prev.activeTabId, ...prev.recentTabIds]
      : (prev?.recentTabIds ?? []);

  const recentTabIds: string[] = [];
  for (const id of carried) {
    if (id === activeTabId) continue;
    if (!live.has(id)) continue; // closed tabs leave the MRU order
    if (recentTabIds.includes(id)) continue;
    recentTabIds.push(id);
  }
  return { tabs, activeTabId, recentTabIds };
}

/**
 * Which tab to activate when the active tab closes: the most recently
 * visited surviving tab. Falls back to the positional neighbour when the MRU
 * order has nothing live left — the tab was never left and returned to, or
 * the group was rehydrated from a build that persisted no MRU order.
 */
function nextActiveAfterClose(
  group: WorkspaceTabGroup,
  nextTabs: TabSession[],
  closedIndex: number,
): string {
  const survivors = new Set(nextTabs.map((t) => t.id));
  const recent = group.recentTabIds.find((id) => survivors.has(id));
  if (recent) return recent;
  return nextTabs[Math.min(closedIndex, nextTabs.length - 1)].id;
}

function findTabLocation(
  byWorkspace: Record<string, WorkspaceTabGroup>,
  tabId: string,
): { slug: string; group: WorkspaceTabGroup; index: number } | null {
  for (const slug of Object.keys(byWorkspace)) {
    const group = byWorkspace[slug];
    const index = group.tabs.findIndex((t) => t.id === tabId);
    if (index >= 0) return { slug, group, index };
  }
  return null;
}

function buildCloseOtherTabsResult(
  byWorkspace: Record<string, WorkspaceTabGroup>,
  tabId: string,
): Record<string, WorkspaceTabGroup> | null {
  const hit = findTabLocation(byWorkspace, tabId);
  if (!hit) return null;
  const { slug, group } = hit;
  const closingTabs = group.tabs.filter(
    (tab) => !tab.pinned && tab.id !== tabId,
  );
  if (closingTabs.length === 0) return null;

  const closingIds = new Set(closingTabs.map((tab) => tab.id));
  const nextTabs = group.tabs.filter((tab) => !closingIds.has(tab.id));
  const nextActiveTabId = closingIds.has(group.activeTabId)
    ? tabId
    : group.activeTabId;

  return {
    ...byWorkspace,
    [slug]: reconcileGroup(group, nextTabs, nextActiveTabId),
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useTabStore = create<TabStore>()(
  persist(
    (set, get) => ({
      activeWorkspaceSlug: null,
      lastWorkspaceSlug: null,
      isScopeResume: false,
      isHistoryTraversal: false,
      navigationKey: 0,
      activeScope: "none",
      accountGroup: null,
      sessionOwner: null,
      byWorkspace: {},
      mountGeneration: 0,

      setSessionOwner(owner) {
        const previous = get().sessionOwner;
        if (previous === owner) return;
        if (previous !== null) {
          set({ activeWorkspaceSlug: null, lastWorkspaceSlug: null, isScopeResume: false, isHistoryTraversal: false, navigationKey: 0, activeScope: "none", byWorkspace: {}, accountGroup: null, mountGeneration: 0, sessionOwner: owner });
        } else {
          // One-time migration adopts existing workspace-only tabs. Account
          // tabs are never accepted without their persisted owner.
          set({ sessionOwner: owner, accountGroup: null, isHistoryTraversal: false });
        }
      },

      switchAccount(path, opts) {
        const state = get();
        if (path === undefined && state.activeScope === "account") return;
        const clean = path === undefined
          ? state.accountGroup?.tabs[0]?.url ?? accountPath()
          : sanitizeTabPath(path);
        if (!clean || !parseAccountPath(clean)) return;
        const previous = state.accountGroup?.tabs[0];
        const tab = previous ? navigateSession(previous, clean, opts?.replace === true) : makeSession(clean, "");
        set({
          activeScope: "account",
          activeWorkspaceSlug: null,
          lastWorkspaceSlug: state.activeWorkspaceSlug ?? state.lastWorkspaceSlug,
          isScopeResume: path === undefined && previous !== undefined,
          isHistoryTraversal: false,
          navigationKey: state.navigationKey + 1,
          accountGroup: reconcileGroup(state.accountGroup, [tab], tab.id),
        });
      },

      switchWorkspace(slug, openPath) {
        // Defensive no-op if slug is empty/invalid — callers like the
        // NavigationAdapter's path-parser should already have filtered
        // these, but belt-and-braces keeps garbage out of the store.
        if (!slug || isReservedSlug(slug)) return;
        const state = get();
        const { byWorkspace } = state;
        const existing = byWorkspace[slug];
        if (openPath === undefined && state.activeScope === "workspace" && state.activeWorkspaceSlug === slug) return;
        const activation = {
          activeWorkspaceSlug: slug,
          lastWorkspaceSlug: slug,
          activeScope: "workspace" as const,
          isScopeResume: openPath === undefined && existing !== undefined,
          isHistoryTraversal: false,
          navigationKey: state.navigationKey + 1,
        };

        // Decide the desired active path for this workspace.
        const desiredPath = openPath ?? (existing ? null : defaultPathFor(slug));

        if (!existing) {
          // First time entering this workspace — create the group.
          const cleanDesired = desiredPath ? sanitizeTabPath(desiredPath) : null;
          const seedPath = cleanDesired && extractWorkspaceSlug(cleanDesired) === slug ? cleanDesired : defaultPathFor(slug);
          const tab = makeSession(seedPath, "Issues");
          set({
            ...activation,
            byWorkspace: {
              ...byWorkspace,
              [slug]: reconcileGroup(null, [tab], tab.id),
            },
          });
          return;
        }

        // Workspace already has tabs. Either dedupe into an existing tab or
        // add a new one (when openPath was supplied and no tab matches it).
        if (desiredPath) {
          const clean = sanitizeTabPath(desiredPath);
          if (clean && extractWorkspaceSlug(clean) === slug) {
            const key = resourceKeyForUrl(clean);
            const match = existing.tabs.find((t) => t.resourceKey === key);
            if (match) {
              set({
                ...activation,
                byWorkspace: {
                  ...byWorkspace,
                  [slug]: reconcileGroup(existing, existing.tabs, match.id),
                },
              });
              return;
            }
            const tab = makeSession(clean, "Issues");
            set({
              ...activation,
              byWorkspace: {
                ...byWorkspace,
                [slug]: reconcileGroup(
                  existing,
                  [...existing.tabs, tab],
                  tab.id,
                ),
              },
            });
            return;
          }
        }

        // No openPath (or openPath was rejected) — just restore the group.
        set(activation);
      },

      openTab(path, title, opts) {
        if (parseAccountPath(path)) {
          get().switchAccount(path);
          return get().accountGroup?.activeTabId ?? "";
        }
        const { activeWorkspaceSlug, byWorkspace } = get();
        const clean = sanitizeTabPath(path);
        if (!activeWorkspaceSlug || !clean) return "";
        const group = byWorkspace[activeWorkspaceSlug];
        if (!group) return "";

        // Dedup by resourceKey: the existing tab keeps its own url (its
        // filters/anchor are its view state); we only focus it.
        const key = resourceKeyForUrl(clean);
        const existing = group.tabs.find((t) => t.resourceKey === key);
        if (existing) {
          set({
            byWorkspace: {
              ...byWorkspace,
              [activeWorkspaceSlug]: reconcileGroup(
                group,
                group.tabs,
                existing.id,
              ),
            },
          });
          return existing.id;
        }

        const tab = makeSession(clean, title);
        // Insert immediately right of the opener (the active tab) — browser
        // convention for cmd/middle/menu opens (MUL-5860) — rather than
        // appending. The pinned-first invariant caps the left edge: a pinned
        // opener's "right" is the start of the unpinned zone. The explicit
        // "+" button appends instead (see addTab).
        const activeIndex = group.tabs.findIndex(
          (t) => t.id === group.activeTabId,
        );
        const insertAt =
          activeIndex >= 0
            ? Math.max(activeIndex + 1, pinnedBoundary(group.tabs))
            : group.tabs.length;
        const nextTabs = [
          ...group.tabs.slice(0, insertAt),
          tab,
          ...group.tabs.slice(insertAt),
        ];
        set({
          byWorkspace: {
            ...byWorkspace,
            [activeWorkspaceSlug]: reconcileGroup(
              group,
              nextTabs,
              opts?.activate === true ? tab.id : group.activeTabId,
            ),
          },
        });
        return tab.id;
      },

      addTab(path, title) {
        if (parseAccountPath(path)) {
          get().switchAccount(path);
          return get().accountGroup?.activeTabId ?? "";
        }
        const { activeWorkspaceSlug, byWorkspace } = get();
        const clean = sanitizeTabPath(path);
        if (!activeWorkspaceSlug || !clean) return "";
        const group = byWorkspace[activeWorkspaceSlug];
        if (!group) return "";

        const tab = makeSession(clean, title);
        set({
          byWorkspace: {
            ...byWorkspace,
            [activeWorkspaceSlug]: reconcileGroup(
              group,
              [...group.tabs, tab],
              group.activeTabId,
            ),
          },
        });
        return tab.id;
      },

      closeTab(tabId) {
        const state = get();
        if (state.accountGroup?.activeTabId === tabId) {
          const fresh = makeSession(accountPath(), "");
          set({ accountGroup: reconcileGroup(null, [fresh], fresh.id) });
          return;
        }
        const { byWorkspace } = get();
        const hit = findTabLocation(byWorkspace, tabId);
        if (!hit) return;
        const { slug, group, index } = hit;

        if (group.tabs.length === 1) {
          // Last tab in this workspace — reseed a default so the workspace
          // always has at least one tab. Closing a workspace as an explicit
          // action is a separate concern (Leave/Delete in Settings).
          const fresh = defaultTabFor(slug);
          set({
            byWorkspace: {
              ...byWorkspace,
              [slug]: reconcileGroup(null, [fresh], fresh.id),
            },
          });
          return;
        }

        const nextTabs = group.tabs.filter((t) => t.id !== tabId);
        const nextActiveTabId =
          group.activeTabId === tabId
            ? nextActiveAfterClose(group, nextTabs, index)
            : group.activeTabId;

        set({
          byWorkspace: {
            ...byWorkspace,
            [slug]: reconcileGroup(group, nextTabs, nextActiveTabId),
          },
        });
      },

      closeOtherTabs(tabId) {
        const { byWorkspace } = get();
        const next = buildCloseOtherTabsResult(byWorkspace, tabId);
        if (!next) return;
        set({ byWorkspace: next });
      },

      setActiveTab(tabId) {
        if (get().accountGroup?.activeTabId === tabId) {
          get().switchAccount();
          return;
        }
        const { byWorkspace, activeWorkspaceSlug } = get();
        const hit = findTabLocation(byWorkspace, tabId);
        if (!hit) return;
        const { slug, group } = hit;
        if (slug === activeWorkspaceSlug && group.activeTabId === tabId) return;
        set({
          activeWorkspaceSlug: slug,
          lastWorkspaceSlug: slug,
          activeScope: "workspace",
          isScopeResume: true,
          isHistoryTraversal: false,
          navigationKey: get().navigationKey + 1,
          byWorkspace: {
            ...byWorkspace,
            [slug]: reconcileGroup(group, group.tabs, tabId),
          },
        });
      },

      updateTab(tabId, patch) {
        const state = get();
        const hit = findSessionLocation(state, tabId);
        if (!hit) return;
        const { slug, group, index } = hit;
        const current = group.tabs[index];
        const next: TabSession = { ...current, ...patch };
        if (next.title === current.title) {
          return;
        }
        const nextTabs = [...group.tabs];
        nextTabs[index] = next;
        set(groupPatch(state, slug, { ...group, tabs: nextTabs }));
      },

      navigateActiveSession(url, opts) {
        const state = get();
        if (state.activeScope === "account") {
          if (parseAccountPath(url)) state.switchAccount(url, opts);
          return;
        }
        const group = getActiveGroup(state);
        const current = getActiveTab(state);
        const clean = sanitizeTabPath(url);
        if (!group || !current || !clean || extractWorkspaceSlug(clean) !== state.activeWorkspaceSlug) return;
        if (current.url === clean) {
          if (state.isHistoryTraversal) set({ isHistoryTraversal: false });
          return;
        }
        set({
          ...groupPatch(state, state.activeWorkspaceSlug, { ...group, tabs: group.tabs.map((tab) => tab.id === current.id ? navigateSession(current, clean, opts?.replace === true) : tab) }),
          isScopeResume: false,
          isHistoryTraversal: false,
          navigationKey: state.navigationKey + 1,
        });
      },

      goBack() {
        stepHistory(get, set, -1);
      },

      goForward() {
        stepHistory(get, set, +1);
      },

      commitScrollMemento(tabId, routeKey, entries) {
        const state = get();
        const hit = findSessionLocation(state, tabId);
        if (!hit) return;
        const { slug, group, index } = hit;
        const current = group.tabs[index];

        const prefix = `${routeKey}::`;
        const nextScroll: TabMemento["scroll"] = {};
        for (const [key, value] of Object.entries(current.memento.scroll)) {
          if (!key.startsWith(prefix)) nextScroll[key] = value;
        }
        for (const [containerKey, value] of Object.entries(entries)) {
          nextScroll[scrollMementoKey(routeKey, containerKey)] = value;
        }

        // Skip the write when nothing changed (common: an unscrolled route
        // captured as empty over an already-empty route scope) — avoids a
        // re-entrant store tick from inside the Coordinator's subscription.
        const prevKeys = Object.keys(current.memento.scroll);
        const nextKeys = Object.keys(nextScroll);
        const unchanged =
          prevKeys.length === nextKeys.length &&
          nextKeys.every((k) => {
            const prev = current.memento.scroll[k];
            const next = nextScroll[k];
            return (
              prev !== undefined &&
              prev.top === next.top &&
              prev.height === next.height &&
              prev.contentKey === next.contentKey
            );
          });
        if (unchanged) return;

        const nextTabs = [...group.tabs];
        nextTabs[index] = {
          ...current,
          memento: { ...current.memento, scroll: nextScroll },
        };
        set(groupPatch(state, slug, { ...group, tabs: nextTabs }));
      },

      commitViewState(tabId, routeKey, entryKey, value) {
        const state = get();
        const hit = findSessionLocation(state, tabId);
        if (!hit) return;
        const { slug, group, index } = hit;
        const current = group.tabs[index];

        const key = scrollMementoKey(routeKey, entryKey);
        // Skip the write when nothing changed (covers clearing an absent
        // entry) — avoids a re-entrant store tick from inside a view effect.
        if (current.memento.view[key] === value) return;

        const nextView = { ...current.memento.view };
        if (value === undefined) {
          delete nextView[key];
        } else {
          // Re-writing an existing key refreshes its age (delete-then-set
          // moves it to the end of the insertion order the eviction reads).
          delete nextView[key];
          nextView[key] = value;
          const keys = Object.keys(nextView);
          for (let i = 0; i < keys.length - VIEW_MEMENTO_MAX_ENTRIES; i++) {
            delete nextView[keys[i]];
          }
        }

        const nextTabs = [...group.tabs];
        nextTabs[index] = {
          ...current,
          memento: { ...current.memento, view: nextView },
        };
        set(groupPatch(state, slug, { ...group, tabs: nextTabs }));
      },

      reloadActiveTab() {
        if (!getActiveTab(get())) return;
        set({ mountGeneration: get().mountGeneration + 1 });
      },

      closeActiveTab() {
        const active = getActiveTab(get());
        if (active) get().closeTab(active.id);
      },

      moveTab(fromIndex, toIndex) {
        if (fromIndex === toIndex) return;
        const { activeWorkspaceSlug, byWorkspace } = get();
        if (!activeWorkspaceSlug) return;
        const group = byWorkspace[activeWorkspaceSlug];
        if (!group) return;
        if (fromIndex < 0 || fromIndex >= group.tabs.length) return;

        // Clamp the drop position to within the source tab's group (pinned vs
        // unpinned) so the "pinned tabs first" invariant survives drag-reorder.
        // Pinned zone is [0, boundary); unpinned zone is [boundary, length).
        const boundary = pinnedBoundary(group.tabs);
        const source = group.tabs[fromIndex];
        let clampedTo: number;
        if (source.pinned) {
          // boundary is exclusive upper bound for pinned-zone indices.
          clampedTo = Math.max(0, Math.min(toIndex, boundary - 1));
        } else {
          clampedTo = Math.max(boundary, Math.min(toIndex, group.tabs.length - 1));
        }
        if (clampedTo === fromIndex) return;
        set({
          byWorkspace: {
            ...byWorkspace,
            [activeWorkspaceSlug]: {
              ...group,
              tabs: arrayMove(group.tabs, fromIndex, clampedTo),
            },
          },
        });
      },

      togglePin(tabId) {
        if (get().accountGroup?.activeTabId === tabId) {
          const group = get().accountGroup!;
          set({ accountGroup: { ...group, tabs: group.tabs.map((tab) => ({ ...tab, pinned: !tab.pinned })) } });
          return;
        }
        const { byWorkspace } = get();
        const hit = findTabLocation(byWorkspace, tabId);
        if (!hit) return;
        const { slug, group, index } = hit;
        const current = group.tabs[index];
        const nextTab: TabSession = { ...current, pinned: !current.pinned };

        // Remove from current position, then insert at the new zone boundary:
        //   pinning   → end of pinned zone (just before first unpinned tab)
        //   unpinning → start of unpinned zone (right after last pinned tab)
        const withoutCurrent = [
          ...group.tabs.slice(0, index),
          ...group.tabs.slice(index + 1),
        ];
        const newBoundary = pinnedBoundary(withoutCurrent);
        const insertAt = newBoundary;
        const nextTabs = [
          ...withoutCurrent.slice(0, insertAt),
          nextTab,
          ...withoutCurrent.slice(insertAt),
        ];

        set({
          byWorkspace: {
            ...byWorkspace,
            [slug]: { ...group, tabs: nextTabs },
          },
        });
      },

      validateWorkspaceSlugs(validSlugs) {
        const { activeWorkspaceSlug, lastWorkspaceSlug, byWorkspace, activeScope } = get();
        let changed = false;
        const nextByWorkspace: Record<string, WorkspaceTabGroup> = {};
        for (const slug of Object.keys(byWorkspace)) {
          if (validSlugs.has(slug)) {
            nextByWorkspace[slug] = byWorkspace[slug];
          } else {
            changed = true;
          }
        }

        let nextActive = activeWorkspaceSlug;
        if (nextActive && !validSlugs.has(nextActive)) {
          nextActive = Object.keys(nextByWorkspace)[0] ?? null;
          changed = true;
        }

        if (!nextActive && activeScope !== "account") {
          nextActive = Object.keys(nextByWorkspace)[0] ?? null;
          if (nextActive) changed = true;
        }

        if (!nextActive && activeScope !== "account") {
          const fallbackSlug = validSlugs.values().next().value;
          if (fallbackSlug) {
            const fresh = defaultTabFor(fallbackSlug);
            nextByWorkspace[fallbackSlug] = reconcileGroup(
              null,
              [fresh],
              fresh.id,
            );
            nextActive = fallbackSlug;
            changed = true;
          }
        }

        const nextLast = activeScope !== "account" && nextActive
          ? nextActive
          : lastWorkspaceSlug && validSlugs.has(lastWorkspaceSlug) ? lastWorkspaceSlug : null;
        if (nextLast !== lastWorkspaceSlug) changed = true;
        if (!changed) return;
        set({ byWorkspace: nextByWorkspace, activeWorkspaceSlug: nextActive, lastWorkspaceSlug: nextLast, activeScope: activeScope === "account" ? "account" : nextActive ? "workspace" : "none" });
      },

      reset() {
        set({ activeWorkspaceSlug: null, lastWorkspaceSlug: null, isScopeResume: false, isHistoryTraversal: false, navigationKey: 0, activeScope: "none", accountGroup: null, sessionOwner: null, byWorkspace: {}, mountGeneration: 0 });
      },
    }),
    {
      name: "multica_tabs",
      version: 5,
      storage: createJSONStorage(() => createPersistStorage(defaultStorage)),
      migrate: (persistedState, version) => {
        // v1 → v2: flat `tabs` array → per-workspace grouping.
        // Tabs whose path isn't workspace-scoped (root `/`, login, etc.)
        // are dropped — they have no workspace to belong to, and the new
        // model's invariant is "every tab lives in a workspace group".
        let state = persistedState;
        if (version < 2 && state && typeof state === "object") {
          state = migrateV1ToV2(state as Partial<V1Persisted>);
        }
        // v2 → v3: introduce `Tab.pinned`. Existing tabs default to
        // unpinned; pin ordering invariant trivially holds (no pinned tabs).
        if (version < 3 && state && typeof state === "object") {
          state = migrateV2ToV3(state as V2Persisted);
        }
        // v3 → v4: Tab → TabSession (MUL-4741). One-time import of legacy
        // view-state: `path` becomes `url`, identity/history/memento are
        // derived. Routers are no longer part of the model.
        if (version < 4 && state && typeof state === "object") {
          state = migrateV3ToV4(state as V3Persisted);
        }
        return state as V5Persisted;
      },
      partialize: (state) => ({
        activeWorkspaceSlug: state.activeWorkspaceSlug,
        lastWorkspaceSlug: state.lastWorkspaceSlug,
        activeScope: state.activeScope,
        accountGroup: state.accountGroup,
        sessionOwner: state.sessionOwner,
        // mountGeneration is deliberately excluded: reload pressure must
        // never persist across restarts.
        byWorkspace: Object.fromEntries(
          Object.entries(state.byWorkspace).map(([slug, group]) => [
            slug,
            {
              activeTabId: group.activeTabId,
              // Persisted so the first close after a restart still lands on
              // the tab you were last looking at rather than falling back to
              // the positional neighbour.
              recentTabIds: group.recentTabIds,
              tabs: group.tabs.map((t) => ({
                id: t.id,
                url: t.url,
                title: t.title,
                pinned: t.pinned,
                history: t.history,
                memento: t.memento,
              })),
            },
          ]),
        ),
      }),
      merge: (persistedState, currentState) =>
        mergePersistedTabs(persistedState, currentState),
    },
  ),
);

/** The persisted slice of the store — what `merge` reads and rebuilds. */
interface PersistedTabState {
  lastWorkspaceSlug?: string | null;
  activeScope?: TabScope;
  accountGroup?: WorkspaceTabGroup | null;
  sessionOwner?: string | null;
  activeWorkspaceSlug: string | null;
  byWorkspace: Record<string, WorkspaceTabGroup>;
}

/**
 * Rebuild live sessions from a persisted payload.
 *
 * Every persisted field is treated as untrusted: urls are re-sanitized and
 * checked against their group's slug, history indices are clamped, and a
 * missing memento is replaced. Fields that are *derivable* are not read at
 * all — notably `icon`, which older builds persisted and which may name the
 * icon a route used to have. The tab bar computes the icon from `url`, so a
 * stale or unknown persisted name cannot survive rehydration.
 *
 * Exported for tests; production calls it through the persist `merge` hook.
 */
export function mergePersistedTabs<T extends PersistedTabState>(
  persistedState: unknown,
  currentState: T,
): T {
  const persisted = persistedState as Partial<V5Persisted> | undefined;
  if (!persisted?.byWorkspace) return currentState;

  const byWorkspace: Record<string, WorkspaceTabGroup> = {};
  for (const [slug, pGroup] of Object.entries(persisted.byWorkspace)) {
    const tabs: TabSession[] = [];
    for (const pTab of pGroup.tabs) {
      const clean = sanitizeTabPath(pTab.url);
      // Persisted url may have come from a stale version or a
      // manual edit. Drop rather than rewrite so we never silently
      // put users on a url that doesn't match the group's slug.
      if (!clean || extractWorkspaceSlug(clean) !== slug) {
        console.warn(
          `[tab-store] dropping persisted tab "${pTab.url}" from ` +
            `group "${slug}" — url/slug mismatch`,
        );
        continue;
      }
      const stack =
        Array.isArray(pTab.history?.stack) && pTab.history.stack.length > 0
          ? pTab.history.stack
          : [clean];
      const index = Math.min(
        Math.max(pTab.history?.index ?? stack.length - 1, 0),
        stack.length - 1,
      );
      tabs.push({
        id: pTab.id,
        url: clean,
        resourceKey: resourceKeyForUrl(clean),
        title: pTab.title,
        pinned: pTab.pinned === true,
        history: { stack, index },
        memento:
          pTab.memento && typeof pTab.memento.scroll === "object"
            ? {
                scroll: pTab.memento.scroll,
                // Persisted by builds that predate the generic view-state
                // entries — normalize to the current shape.
                view:
                  typeof pTab.memento.view === "object" && pTab.memento.view
                    ? pTab.memento.view
                    : {},
              }
            : emptyMemento(),
      });
    }
    if (tabs.length === 0) continue;
    // Enforce the "pinned first" invariant on rehydration in case a
    // user (or a buggy older write) persisted the pinned tabs out of
    // order. Stable sort preserves intra-group order.
    tabs.sort((a, b) => (a.pinned === b.pinned ? 0 : a.pinned ? -1 : 1));
    const activeTabId = tabs.some((t) => t.id === pGroup.activeTabId)
      ? pGroup.activeTabId
      : tabs[0].id;
    // reconcileGroup filters the persisted MRU order down to live tab ids
    // (tabs dropped just above), drops the active tab from it, and dedupes.
    byWorkspace[slug] = reconcileGroup(
      {
        tabs,
        activeTabId,
        recentTabIds: Array.isArray(pGroup.recentTabIds)
          ? pGroup.recentTabIds.filter((id) => typeof id === "string")
          : [],
      },
      tabs,
      activeTabId,
    );
  }

  const activeWorkspaceSlug =
    persisted.activeWorkspaceSlug && byWorkspace[persisted.activeWorkspaceSlug]
      ? persisted.activeWorkspaceSlug
      : (Object.keys(byWorkspace)[0] ?? null);

  // Legacy profiles can identify only their active workspace, not historical MRU.
  const savedLastWorkspace = persisted.lastWorkspaceSlug === undefined
    ? persisted.activeWorkspaceSlug : persisted.lastWorkspaceSlug;
  const lastWorkspaceSlug = typeof savedLastWorkspace === "string" && Object.hasOwn(byWorkspace, savedLastWorkspace)
    ? savedLastWorkspace : null;

  const owner = typeof persisted.sessionOwner === "string" ? persisted.sessionOwner : null;
  const accountTab = owner ? persisted.accountGroup?.tabs?.find((tab) => typeof tab.url === "string" && parseAccountPath(tab.url)) : undefined;
  let accountGroup: WorkspaceTabGroup | null = null;
  if (accountTab) {
    const clean = sanitizeTabPath(accountTab.url)!;
    const rawStack = Array.isArray(accountTab.history?.stack) ? accountTab.history.stack : [clean];
    const rawIndex = Number.isInteger(accountTab.history?.index)
      ? Math.min(Math.max(accountTab.history.index, 0), rawStack.length - 1)
      : rawStack.length - 1;
    const stack: string[] = [];
    let historyIndex = -1;
    rawStack.forEach((url, index) => {
      const destination = typeof url === "string" ? parseAccountPath(url) : null;
      if (!destination) return;
      const canonical = accountPath(destination);
      if (index === rawIndex && canonical === clean) historyIndex = stack.length;
      stack.push(canonical);
    });
    if (historyIndex < 0) historyIndex = stack.lastIndexOf(clean);
    if (historyIndex < 0) {
      historyIndex = stack.length;
      stack.push(clean);
    }
    const tab: TabSession = {
      ...makeSession(clean, typeof accountTab.title === "string" ? accountTab.title : ""),
      id: typeof accountTab.id === "string" ? accountTab.id : createId(),
      pinned: accountTab.pinned === true,
      history: { stack, index: historyIndex },
      memento: accountTab.memento?.scroll && accountTab.memento?.view ? accountTab.memento : emptyMemento(),
    };
    accountGroup = reconcileGroup(null, [tab], tab.id);
  }
  const accountActive = persisted.activeScope === "account" && accountGroup !== null;
  return { ...currentState, byWorkspace, lastWorkspaceSlug, isScopeResume: true, isHistoryTraversal: false, navigationKey: 0, activeWorkspaceSlug: accountActive ? null : activeWorkspaceSlug, activeScope: accountActive ? "account" : activeWorkspaceSlug ? "workspace" : "none", accountGroup, sessionOwner: owner };
}

function stepHistory(
  get: () => TabStore,
  set: (partial: Partial<TabStore>) => void,
  delta: -1 | 1,
) {
  const state = get();
  const group = getActiveGroup(state);
  if (!group) return;
  const index = group.tabs.findIndex((t) => t.id === group.activeTabId);
  if (index < 0) return;
  const current = group.tabs[index];
  const nextIndex = current.history.index + delta;
  if (nextIndex < 0 || nextIndex >= current.history.stack.length) return;
  const url = current.history.stack[nextIndex];
  const next: TabSession = {
    ...current,
    url,
    resourceKey: resourceKeyForUrl(url),
    history: { ...current.history, index: nextIndex },
  };
  const nextTabs = [...group.tabs];
  nextTabs[index] = next;
  set({
    ...groupPatch(state, state.activeWorkspaceSlug, { ...group, tabs: nextTabs }),
    isScopeResume: false,
    isHistoryTraversal: true,
    navigationKey: state.navigationKey + 1,
  });
}

// ---------------------------------------------------------------------------
// Persisted shapes (for migration)
// ---------------------------------------------------------------------------

interface V1Tab {
  id: string;
  path: string;
  title: string;
  icon: string;
}

interface V1Persisted {
  tabs: V1Tab[];
  activeTabId: string;
}

interface V2PersistedTab {
  id: string;
  path: string;
  title: string;
  icon: string;
}

interface V2PersistedGroup {
  tabs: V2PersistedTab[];
  activeTabId: string;
}

interface V2Persisted {
  activeWorkspaceSlug: string | null;
  byWorkspace: Record<string, V2PersistedGroup>;
}

interface V3PersistedTab {
  id: string;
  path: string;
  title: string;
  icon: string;
  pinned: boolean;
}

interface V3PersistedGroup {
  tabs: V3PersistedTab[];
  activeTabId: string;
}

interface V3Persisted {
  activeWorkspaceSlug: string | null;
  byWorkspace: Record<string, V3PersistedGroup>;
}

interface V4PersistedTab {
  id: string;
  url: string;
  title: string;
  /**
   * Legacy. v4 payloads written before route icons became derived state still
   * carry an icon name, and that name can be stale (a tab opened on an older
   * build kept whatever the route mapped to then). It is never read on
   * rehydration — the tab bar derives the icon from `url` — and `partialize`
   * drops it on the next write.
   */
  icon?: string;
  pinned: boolean;
  history: { stack: string[]; index: number };
  /** `view` is absent in payloads written before the generic view-state
   *  entries existed; rehydration normalizes it to `{}`. */
  memento: { scroll: TabMemento["scroll"]; view?: TabMemento["view"] };
}

interface V4PersistedGroup {
  tabs: V4PersistedTab[];
  activeTabId: string;
  /**
   * MRU activation order. Optional: payloads written before MUL-5665 don't
   * have it, and an absent order simply means the first close of that group
   * falls back to the positional neighbour. Re-validated on rehydration, so
   * a stale id from a hand-edited payload can never become the active tab.
   */
  recentTabIds?: string[];
}

interface V5Persisted extends V4Persisted {
  lastWorkspaceSlug?: string | null;
  activeScope?: TabScope;
  accountGroup?: WorkspaceTabGroup | null;
  sessionOwner?: string | null;
}

interface V4Persisted {
  activeWorkspaceSlug: string | null;
  byWorkspace: Record<string, V4PersistedGroup>;
}

export function migrateV3ToV4(v3: V3Persisted): V4Persisted {
  const byWorkspace: Record<string, V4PersistedGroup> = {};
  for (const [slug, group] of Object.entries(v3.byWorkspace ?? {})) {
    byWorkspace[slug] = {
      activeTabId: group.activeTabId,
      // `icon` is deliberately not carried over: it is derived from the url
      // at render time, and a v3 payload's icon may predate the current
      // route → icon map.
      tabs: group.tabs.map((t) => ({
        id: t.id,
        url: t.path,
        title: t.title,
        pinned: t.pinned,
        history: { stack: [t.path], index: 0 },
        memento: emptyMemento(),
      })),
    };
  }
  return {
    activeWorkspaceSlug: v3.activeWorkspaceSlug ?? null,
    byWorkspace,
  };
}

export function migrateV2ToV3(v2: V2Persisted): V3Persisted {
  const byWorkspace: Record<string, V3PersistedGroup> = {};
  for (const [slug, group] of Object.entries(v2.byWorkspace ?? {})) {
    byWorkspace[slug] = {
      activeTabId: group.activeTabId,
      tabs: group.tabs.map((t) => ({ ...t, pinned: false })),
    };
  }
  return {
    activeWorkspaceSlug: v2.activeWorkspaceSlug ?? null,
    byWorkspace,
  };
}

export function migrateV1ToV2(v1: Partial<V1Persisted>): V2Persisted {
  const byWorkspace: Record<string, V2PersistedGroup> = {};
  const oldTabs = v1.tabs ?? [];
  for (const tab of oldTabs) {
    const slug = extractWorkspaceSlug(tab.path);
    if (!slug) continue; // drop root / global-path tabs
    if (!byWorkspace[slug]) byWorkspace[slug] = { tabs: [], activeTabId: "" };
    byWorkspace[slug].tabs.push({
      id: tab.id,
      path: tab.path,
      title: tab.title,
      icon: tab.icon,
    });
  }

  // Each group needs a valid activeTabId. Prefer the one from v1 if it
  // landed in this group; otherwise fall back to the first tab.
  for (const slug of Object.keys(byWorkspace)) {
    const group = byWorkspace[slug];
    const hasOldActive = group.tabs.some((t) => t.id === v1.activeTabId);
    group.activeTabId = hasOldActive
      ? (v1.activeTabId as string)
      : group.tabs[0].id;
  }

  // Active workspace: whichever group inherited the v1 activeTab, falling
  // back to the first group we created (arbitrary but deterministic given
  // Object.keys iteration order on string keys).
  let activeWorkspaceSlug: string | null = null;
  for (const slug of Object.keys(byWorkspace)) {
    if (byWorkspace[slug].activeTabId === v1.activeTabId) {
      activeWorkspaceSlug = slug;
      break;
    }
  }
  if (!activeWorkspaceSlug) {
    activeWorkspaceSlug = Object.keys(byWorkspace)[0] ?? null;
  }

  return { activeWorkspaceSlug, byWorkspace };
}

// ---------------------------------------------------------------------------
// Selectors (convenience hooks)
// ---------------------------------------------------------------------------

/**
 * Pure non-hook helper — useful from event handlers / effects that already
 * need `.getState()`. For React subscriptions prefer the stable selectors
 * below.
 */
export function getActiveTab(s: TabStore): TabSession | null {
  const group = getActiveGroup(s);
  if (!group) return null;
  return group.tabs.find((t) => t.id === group.activeTabId) ?? null;
}

/**
 * The active workspace's tab group, or null when no workspace is active.
 *
 * Zustand compares selector returns with `Object.is`. Because `updateTab` /
 * `navigateActiveSession` replace the group object on every change
 * (immutable update), this selector returns a new reference on those
 * events — that's fine for TabBar which needs to observe tab-list changes,
 * but don't use this selector from components that only care about one
 * primitive (use `useActiveTabIdentity` / `useActiveTabHistory` instead).
 */
export function useActiveGroup(): WorkspaceTabGroup | null {
  return useTabStore(getActiveGroup);
}

/**
 * Active tab id + active workspace slug as a compact pair. Both primitives
 * are stable across unrelated store updates, so consumers don't re-render.
 */
export function useActiveTabIdentity(): { slug: string | null; tabId: string | null } {
  const slug = useTabStore((s) => s.activeWorkspaceSlug);
  const tabId = useTabStore((s) =>
    getActiveGroup(s)?.activeTabId ?? null,
  );
  return { slug, tabId };
}

/** The active session's url as a primitive (Coordinator, providers). */
export function useActiveTabUrl(): string | null {
  return useTabStore((s) => getActiveTab(s)?.url ?? null);
}

/**
 * History tracking for the active tab as primitives. Subscribers re-render
 * only when the numeric index / length change (i.e. on actual navigations),
 * not on unrelated store updates.
 */
export function useActiveTabHistory(): {
  historyIndex: number;
  historyLength: number;
} {
  const historyIndex = useTabStore(
    (s) => getActiveTab(s)?.history.index ?? 0,
  );
  const historyLength = useTabStore(
    (s) => getActiveTab(s)?.history.stack.length ?? 1,
  );
  return { historyIndex, historyLength };
}

/** Account state is separate from workspace groups, so workspace eviction cannot remove it. */
export function getActiveGroup(state: PersistedTabState): WorkspaceTabGroup | null {
  if (state.activeScope === "account") return state.accountGroup ?? null;
  return state.activeWorkspaceSlug ? state.byWorkspace[state.activeWorkspaceSlug] ?? null : null;
}

export function restorationKeyForUrl(url: string): string {
  return accountRouteKey(url) ?? splitTabUrl(url).pathname;
}

function findSessionLocation(state: TabStore, tabId: string) {
  if (state.accountGroup?.activeTabId === tabId) return { slug: null, group: state.accountGroup, index: 0 };
  return findTabLocation(state.byWorkspace, tabId);
}

function groupPatch(state: TabStore, slug: string | null, group: WorkspaceTabGroup): Partial<TabStore> {
  return slug === null ? { accountGroup: group } : { byWorkspace: { ...state.byWorkspace, [slug]: group } };
}

function navigateSession(tab: TabSession, url: string, replace: boolean): TabSession {
  if (tab.url === url) return tab;
  const stack = replace
    ? [...tab.history.stack.slice(0, tab.history.index), url, ...tab.history.stack.slice(tab.history.index + 1)]
    : [...tab.history.stack.slice(0, tab.history.index + 1), url];
  return { ...tab, url, resourceKey: resourceKeyForUrl(url), history: { stack, index: replace ? tab.history.index : tab.history.index + 1 } };
}
