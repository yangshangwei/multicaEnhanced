import {
  Activity,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { RouterProvider, type DataRouter } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ScrollRestorationProvider } from "@multica/views/platform";
import { useActiveGroup, useTabStore } from "@/stores/tab-store";
import { TabActiveContext } from "@/platform/tab-activity-context";
import {
  createScrollRestorationAdapter,
  getAccountRouter,
  getHotTabEntries,
  initTabCoordinator,
  registerCoordinatorQueryClient,
  registerTabHostElement,
  subscribeHotTabEntries,
} from "@/platform/tab-coordinator";

/**
 * Renders the active tab session(s):
 *
 * - In **workspace scope**, renders the active workspace's controlled LRU hot
 *   tab pool (up to `MAX_HOT_TABS`) wrapped in React 19 `<Activity>`. Switching
 *   between warm tabs preserves DOM nodes and component state while `<Activity
 *   mode="hidden">` automatically tears down inactive effects (keyboard
 *   listeners, `document.title` sync, `setCurrentWorkspace` writes, observers).
 *   Evicted or restarted tabs fall back seamlessly to pull-based `TabMemento`
 *   restoration.
 * - In **account scope**, renders the single dedicated account tab host while
 *   the workspace hot pool is synchronously emptied so no workspace subtree can
 *   survive in account scope.
 */
export function TabContent() {
  const activeScope = useTabStore((s) => s.activeScope);
  const group = useActiveGroup();
  const generation = useTabStore((s) => s.mountGeneration);
  const qc = useQueryClient();

  // Wire the Coordinator before the first host mount so the active router
  // already projects the active session's URL on the very first render.
  useState(() => {
    initTabCoordinator();
    return true;
  });

  const hotEntries = useSyncExternalStore(
    subscribeHotTabEntries,
    getHotTabEntries,
  );

  useEffect(() => {
    registerCoordinatorQueryClient(qc);
  }, [qc]);

  const activeTabTitle = group?.tabs.find(
    (t) => t.id === group.activeTabId,
  )?.title;

  // Seed document.title from the active tab before passive effects run so
  // route-driven TitleSync / useDocumentTitle effects always win on mount and
  // on `<Activity mode="hidden" -> "visible">` reveal, while empty seed titles
  // never clobber a route's resolved title.
  useLayoutEffect(() => {
    if (activeTabTitle) document.title = activeTabTitle;
  }, [group?.activeTabId, activeTabTitle]);

  if (!group) return null;

  if (activeScope === "workspace") {
    return (
      <>
        {hotEntries.map((entry) => {
          const isActive = entry.tabId === group.activeTabId;
          return (
            <Activity
              key={`${entry.tabId}:${entry.generation}`}
              mode={isActive ? "visible" : "hidden"}
            >
              <TabHost
                tabId={entry.tabId}
                router={entry.router}
                isActive={isActive}
              />
            </Activity>
          );
        })}
      </>
    );
  }

  return (
    <TabHost
      key={`${group.activeTabId}:${generation}`}
      tabId={group.activeTabId}
      router={getAccountRouter()}
      isActive
    />
  );
}

function TabHost({
  tabId,
  router,
  isActive,
}: {
  tabId: string;
  router: DataRouter;
  isActive: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wasHiddenRef = useRef(false);
  const scrollAdapter = useMemo(
    () => createScrollRestorationAdapter(tabId),
    [tabId],
  );

  // Register the host DOM root while visible (Activity cleans this up on hide,
  // ensuring display:none containers are never scanned during later evictions).
  // When returning from `<Activity mode="hidden">`, Chromium resets scrollTop
  // on display:none containers; restore any reset `[data-tab-scroll-root]`
  // offsets synchronously before paint from the tab's saved memento.
  useLayoutEffect(() => {
    const el = hostRef.current;
    registerTabHostElement(tabId, el);
    if (wasHiddenRef.current && el) {
      wasHiddenRef.current = false;
      const scrollRoots = el.querySelectorAll<HTMLElement>(
        "[data-tab-scroll-root]",
      );
      scrollRoots.forEach((root) => {
        const key = root.getAttribute("data-tab-scroll-root") || "main";
        const saved = scrollAdapter.get(key);
        if (saved && saved.top > 0 && root.scrollTop === 0) {
          root.scrollTop = saved.top;
        }
      });
    }
    return () => {
      wasHiddenRef.current = true;
      registerTabHostElement(tabId, null);
    };
  }, [tabId, scrollAdapter]);

  // Real flex container (not `display: contents`) so React `<Activity
  // mode="hidden">` can reliably apply `display: none !important` directly to
  // this wrapper without breaking layout or visibility isolation.
  return (
    <div
      ref={hostRef}
      data-tab-host={tabId}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <TabActiveContext.Provider value={isActive}>
        <ScrollRestorationProvider adapter={scrollAdapter}>
          <RouterProvider router={router} />
        </ScrollRestorationProvider>
      </TabActiveContext.Provider>
    </div>
  );
}
