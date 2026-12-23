import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetTabCoordinatorForTests,
  createScrollRestorationAdapter,
  getAccountRouter,
  getAppRouter,
  getHotTabEntries,
  initTabCoordinator,
  registerActiveHostElement,
  registerCoordinatorQueryClient,
  registerTabHostElement,
  resetTabCoordinator,
} from "./tab-coordinator";
import { MAX_HOT_TABS } from "./hot-tab-pool";
import { getActiveTab, useTabStore } from "@/stores/tab-store";

describe("tab-coordinator restoration", () => {
  beforeEach(() => {
    __resetTabCoordinatorForTests();
    useTabStore.getState().reset();
    useTabStore.getState().switchWorkspace("acme");
    initTabCoordinator();
  });

  function seedActiveTab(path: string, title: string): string {
    return useTabStore.getState().openTab(path, title, { activate: true });
  }

  it.each([false, true])("clears the explicit origin only in the owning tab (inactive: %s)", (inactive) => {
    const origin = "/acme/autopilots";
    const current = "/acme/autopilots/new/template";
    const tabId = seedActiveTab(current, "Create automation");
    const adapter = createScrollRestorationAdapter(tabId);
    useTabStore.getState().commitViewState(tabId, origin, "pending-focus", "source-card");
    useTabStore.getState().commitViewState(tabId, origin, "template-group", "maintenance");
    adapter.setViewState?.("pending-focus", "current-card");
    expect(adapter.getViewState?.("pending-focus")).toBe("current-card");

    const otherId = seedActiveTab("/acme/issues", "Issues");
    useTabStore.getState().commitViewState(otherId, origin, "pending-focus", "other-tab-card");
    if (inactive) {
      adapter.setViewState?.("pending-focus", "ignored");
      expect(adapter.getViewState?.("pending-focus")).toBeUndefined();
    } else {
      useTabStore.getState().setActiveTab(tabId);
    }
    adapter.setViewState?.("pending-focus", undefined, origin);

    const tabs = useTabStore.getState().byWorkspace.acme.tabs;
    const ownerView = tabs.find((tab) => tab.id === tabId)!.memento.view;
    expect(ownerView[`${origin}::pending-focus`]).toBeUndefined();
    expect(ownerView[`${origin}::template-group`]).toBe("maintenance");
    expect(ownerView[`${current}::pending-focus`]).toBe("current-card");
    expect(tabs.find((tab) => tab.id === otherId)!.memento.view[`${origin}::pending-focus`]).toBe("other-tab-card");
  });

  it("captures external sources registered by the outgoing tab alongside DOM scroll roots", () => {
    const tabId = seedActiveTab("/acme/attachments/abc/preview", "Report");
    const adapter = createScrollRestorationAdapter(tabId);

    // Set up an outer DOM scroll root to confirm both paths merge.
    const host = document.createElement("div");
    const list = document.createElement("div");
    list.setAttribute("data-tab-scroll-root", "list");
    Object.defineProperty(list, "scrollTop", { value: 250, configurable: true });
    Object.defineProperty(list, "scrollHeight", { value: 1000, configurable: true });
    const notifications = document.createElement("div");
    notifications.setAttribute("data-tab-scroll-root", "notifications");
    Object.defineProperty(notifications, "scrollTop", { value: 0, configurable: true });
    Object.defineProperty(notifications, "scrollHeight", { value: 2400, configurable: true });
    host.append(list, notifications);
    registerActiveHostElement(host);

    // Register an iframe-style external source with a contentKey.
    adapter.registerExternalSource?.("html-iframe", {
      capture: () => ({ top: 512, height: 4000, contentKey: "v1hash" }),
    });

    // Switch to another tab — the Coordinator's store subscription fires
    // synchronously during the set() and captures the outgoing tab's state.
    const otherId = useTabStore
      .getState()
      .openTab("/acme/issues", "Issues", { activate: true });
    void otherId;

    const outgoing = useTabStore
      .getState()
      .byWorkspace.acme.tabs.find((t) => t.id === tabId)!;
    const scroll = outgoing.memento.scroll;
    // DOM roots retain both positive and explicit top:0 positions.
    expect(scroll["/acme/attachments/abc/preview::list"]).toEqual({
      top: 250,
      height: 1000,
    });
    expect(scroll["/acme/attachments/abc/preview::notifications"]).toEqual({
      top: 0,
      height: 2400,
    });
    // External source was captured with its contentKey.
    expect(scroll["/acme/attachments/abc/preview::html-iframe"]).toEqual({
      top: 512,
      height: 4000,
      contentKey: "v1hash",
    });

    registerActiveHostElement(null);
  });

  it("writes external-source entries even at top:0 so a contentKey change clears stale offsets", () => {
    const tabId = seedActiveTab("/acme/attachments/abc/preview", "Report");
    const adapter = createScrollRestorationAdapter(tabId);
    registerActiveHostElement(document.createElement("div"));

    // Positive offset first.
    adapter.registerExternalSource?.("html-iframe", {
      capture: () => ({ top: 800, height: 5000, contentKey: "old" }),
    });
    useTabStore
      .getState()
      .openTab("/acme/issues", "Issues", { activate: true });

    // Re-activate the original tab, then switch again with new content but
    // no scroll yet (top:0). capture() should produce top:0 with the new
    // contentKey and the old offset must be replaced, not left behind.
    useTabStore.getState().setActiveTab(tabId);
    const adapter2 = createScrollRestorationAdapter(tabId);
    adapter2.registerExternalSource?.("html-iframe", {
      capture: () => ({ top: 0, height: 0, contentKey: "new" }),
    });
    useTabStore
      .getState()
      .openTab("/acme/issues", "Issues", { activate: true });

    const entry = useTabStore
      .getState()
      .byWorkspace.acme.tabs.find((t) => t.id === tabId)!.memento.scroll[
      "/acme/attachments/abc/preview::html-iframe"
    ];
    expect(entry).toEqual({ top: 0, height: 0, contentKey: "new" });

    registerActiveHostElement(null);
  });

  it("isolates external sources per tab: an incoming tab cannot read another tab's source", () => {
    const tabA = seedActiveTab("/acme/attachments/a/preview", "A");
    const adapterA = createScrollRestorationAdapter(tabA);
    adapterA.registerExternalSource?.("html-iframe", {
      capture: () => ({ top: 111, height: 1000, contentKey: "a" }),
    });

    const tabB = useTabStore
      .getState()
      .openTab("/acme/attachments/b/preview", "B", { activate: true });
    // tab B is now incoming; its adapter registers its own source. tab A's
    // capture must NOT be attributed to B when B leaves.
    const adapterB = createScrollRestorationAdapter(tabB);
    adapterB.registerExternalSource?.("html-iframe", {
      capture: () => ({ top: 222, height: 2000, contentKey: "b" }),
    });

    useTabStore
      .getState()
      .openTab("/acme/issues", "Issues", { activate: true });

    const tabs = useTabStore.getState().byWorkspace.acme.tabs;
    const aEntry = tabs.find((t) => t.id === tabA)!.memento.scroll[
      "/acme/attachments/a/preview::html-iframe"
    ];
    const bEntry = tabs.find((t) => t.id === tabB)!.memento.scroll[
      "/acme/attachments/b/preview::html-iframe"
    ];
    expect(aEntry).toEqual({ top: 111, height: 1000, contentKey: "a" });
    expect(bEntry).toEqual({ top: 222, height: 2000, contentKey: "b" });
  });

  it("get() on the per-tab adapter only returns entries when that tab is active", () => {
    const tabId = seedActiveTab("/acme/attachments/abc/preview", "Report");
    const adapter = createScrollRestorationAdapter(tabId);
    registerActiveHostElement(document.createElement("div"));
    adapter.registerExternalSource?.("html-iframe", {
      capture: () => ({ top: 321, height: 900, contentKey: "v" }),
    });
    useTabStore
      .getState()
      .openTab("/acme/issues", "Issues", { activate: true });

    // While another tab is active, get() returns undefined even though the
    // entry exists in the memento (prevents a stale view pulling another
    // tab's offset).
    expect(adapter.get("html-iframe")).toBeUndefined();

    useTabStore.getState().setActiveTab(tabId);
    expect(getActiveTab(useTabStore.getState())?.id).toBe(tabId);
    // A fresh adapter for the now-active tab sees the memento.
    const adapterAgain = createScrollRestorationAdapter(tabId);
    expect(adapterAgain.get("html-iframe")).toEqual({
      top: 321,
      height: 900,
      contentKey: "v",
    });
    registerActiveHostElement(null);
  });
});

describe("account coordinator restoration", () => {
  it("projects account queries through the sole router and isolates issue/view mementos", () => {
    const a = "/account?view=current&issue=11111111-1111-4111-8111-111111111111";
    const b = "/account?view=participating&issue=22222222-2222-4222-8222-222222222222";
    __resetTabCoordinatorForTests();
    useTabStore.getState().reset();
    useTabStore.getState().switchAccount(a);
    initTabCoordinator();
    const id = getActiveTab(useTabStore.getState())!.id;
    const adapter = createScrollRestorationAdapter(id);
    adapter.setViewState?.("thread", "a-thread");
    const host = document.createElement("div");
    const scroller = document.createElement("div");
    scroller.setAttribute("data-tab-scroll-root", "detail");
    scroller.scrollTop = 350;
    Object.defineProperty(scroller, "scrollHeight", { value: 2000 });
    host.appendChild(scroller);
    registerActiveHostElement(host);
    useTabStore.getState().switchAccount(b);
    expect(adapter.getViewState?.("thread")).toBeUndefined();
    adapter.setViewState?.("thread", "b-thread");
    useTabStore.getState().goBack();
    expect(adapter.getViewState?.("thread")).toBe("a-thread");
    expect(adapter.get("detail")?.top).toBe(350);
    expect(getActiveTab(useTabStore.getState())?.id).toBe(id);
    registerActiveHostElement(null);
  });
});

describe("tab-coordinator hot tab pool", () => {
  beforeEach(() => {
    resetTabCoordinator();
    useTabStore.getState().reset();
    useTabStore.getState().setSessionOwner("https://api.example:user-1");
    useTabStore.getState().switchWorkspace("acme");
    initTabCoordinator();
  });

  it("reconciles in-tab navigation and back/forward only on the active tab router", () => {
    const store = useTabStore.getState();
    const tab1 = getActiveTab(useTabStore.getState())!.id;
    const router1 = getAppRouter();

    const tab2 = store.openTab("/acme/projects", "Projects", { activate: true });
    const router2 = getAppRouter();
    expect(router2).not.toBe(router1);
    expect(router1.state.location.pathname).toBe("/acme/issues");
    expect(router2.state.location.pathname).toBe("/acme/projects");

    store.navigateActiveSession("/acme/projects/p-1");
    expect(router2.state.location.pathname).toBe("/acme/projects/p-1");
    expect(router1.state.location.pathname).toBe("/acme/issues");

    store.goBack();
    expect(router2.state.location.pathname).toBe("/acme/projects");

    store.goForward();
    expect(router2.state.location.pathname).toBe("/acme/projects/p-1");

    store.setActiveTab(tab1);
    expect(getAppRouter()).toBe(router1);
    expect(getHotTabEntries().map((e) => e.tabId)).toEqual([tab1, tab2]);
  });

  it("evicts the LRU tab beyond MAX_HOT_TABS without clobbering its saved scroll memento", () => {
    const store = useTabStore.getState();
    const tab1 = getActiveTab(useTabStore.getState())!.id;

    // Give tab1 a scroll offset while visible.
    const host1 = document.createElement("div");
    const scroller1 = document.createElement("div");
    scroller1.setAttribute("data-tab-scroll-root", "list");
    Object.defineProperty(scroller1, "scrollTop", { value: 480, configurable: true });
    Object.defineProperty(scroller1, "scrollHeight", { value: 2400, configurable: true });
    host1.appendChild(scroller1);
    registerTabHostElement(tab1, host1);

    const entry1Router = getHotTabEntries()[0]!.router;
    const disposeSpy = vi.spyOn(entry1Router, "dispose");

    const tab2 = store.openTab("/acme/projects", "Projects", { activate: true });
    // Simulate `<Activity mode="hidden">` unregistering tab1's hidden host and Chromium resetting scrollTop to 0.
    registerTabHostElement(tab1, null);
    Object.defineProperty(scroller1, "scrollTop", { value: 0, configurable: true });

    const tab3 = store.openTab("/acme/agents", "Agents", { activate: true });
    const tab4 = store.openTab("/acme/chat", "Chat", { activate: true });
    expect(getHotTabEntries()).toHaveLength(MAX_HOT_TABS);

    // Opening a 5th tab evicts tab1 (LRU) and disposes its router.
    const tab5 = store.openTab("/acme/skills", "Skills", { activate: true });
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(getHotTabEntries().map((e) => e.tabId)).toEqual([tab2, tab3, tab4, tab5]);

    // Tab1's captured memento from deactivation MUST remain intact (480, not overwritten with 0).
    const savedTab1 = useTabStore
      .getState()
      .byWorkspace.acme.tabs.find((t) => t.id === tab1)!;
    expect(savedTab1.memento.scroll["/acme/issues::list"]).toEqual({
      top: 480,
      height: 2400,
    });
  });

  it("prunes closed tabs immediately and recreates only the reloaded tab on reloadActiveTab()", () => {
    const store = useTabStore.getState();
    const tab1 = getActiveTab(useTabStore.getState())!.id;
    const tab2 = store.openTab("/acme/projects", "Projects", { activate: true });
    const tab3 = store.openTab("/acme/agents", "Agents", { activate: true });

    const r1 = getHotTabEntries().find((e) => e.tabId === tab1)!.router;
    const r2 = getHotTabEntries().find((e) => e.tabId === tab2)!.router;
    const r3 = getHotTabEntries().find((e) => e.tabId === tab3)!.router;
    const dispose1 = vi.spyOn(r1, "dispose");
    const dispose2 = vi.spyOn(r2, "dispose");
    const dispose3 = vi.spyOn(r3, "dispose");

    // Closing background tab2 immediately removes and disposes it.
    store.closeTab(tab2);
    expect(dispose2).toHaveBeenCalledTimes(1);
    expect(getHotTabEntries().map((e) => e.tabId)).toEqual([tab1, tab3]);

    // Reloading active tab3 disposes & recreates ONLY tab3, keeping tab1 warm.
    store.reloadActiveTab();
    expect(dispose3).toHaveBeenCalledTimes(1);
    expect(dispose1).not.toHaveBeenCalled();

    const nextEntry1 = getHotTabEntries().find((e) => e.tabId === tab1)!;
    const nextEntry3 = getHotTabEntries().find((e) => e.tabId === tab3)!;
    expect(nextEntry1.router).toBe(r1);
    expect(nextEntry1.generation).toBe(0);
    expect(nextEntry3.router).not.toBe(r3);
    expect(nextEntry3.generation).toBe(1);
  });

  it("synchronously clears and disposes all workspace routers on workspace switch, account switch, session change, and reset", () => {
    const store = useTabStore.getState();
    store.openTab("/acme/projects", "Projects", { activate: true });
    const acmeRouters = getHotTabEntries().map((e) => ({
      router: e.router,
      dispose: vi.spyOn(e.router, "dispose"),
    }));
    expect(acmeRouters).toHaveLength(2);

    // 1. Switch workspace: all acme routers disposed synchronously.
    store.switchWorkspace("beta");
    for (const item of acmeRouters) {
      expect(item.dispose).toHaveBeenCalledTimes(1);
    }
    expect(getHotTabEntries().every((e) => e.scopeKey === "workspace:beta")).toBe(true);

    // 2. Switch to account scope: all beta routers disposed synchronously; account uses dedicated router.
    const betaRouters = getHotTabEntries().map((e) => ({
      dispose: vi.spyOn(e.router, "dispose"),
    }));
    store.switchAccount("/account?view=current");
    for (const item of betaRouters) {
      expect(item.dispose).toHaveBeenCalledTimes(1);
    }
    expect(getHotTabEntries()).toEqual([]);
    const acctRouter = getAccountRouter();
    expect(acctRouter.state.location.pathname).toBe("/account");
    expect(acctRouter.state.location.search).toBe("?view=current");

    // 3. Switch back to workspace, then change sessionOwner (logout/server switch): clears pool & disposes account router.
    store.switchWorkspace("beta");
    expect(getHotTabEntries()).toHaveLength(1);
    const betaAgainDispose = vi.spyOn(getHotTabEntries()[0]!.router, "dispose");
    const acctDispose = vi.spyOn(acctRouter, "dispose");

    store.setSessionOwner("https://other.example:user-2");
    expect(betaAgainDispose).toHaveBeenCalledTimes(1);
    expect(acctDispose).toHaveBeenCalledTimes(1);
    expect(getHotTabEntries()).toEqual([]);

    // 4. Logout via reset() also clears workspace pool.
    store.switchWorkspace("gamma");
    expect(getHotTabEntries()).toHaveLength(1);
    const gammaDispose = vi.spyOn(getHotTabEntries()[0]!.router, "dispose");
    store.reset();
    expect(gammaDispose).toHaveBeenCalledTimes(1);
    expect(getHotTabEntries()).toEqual([]);
  });

  it("does not trigger reload invalidation on reset() after reloadActiveTab() and disposes account router on logout", () => {
    const invalidateQueries = vi.fn();
    registerCoordinatorQueryClient({
      invalidateQueries,
    } as unknown as Parameters<typeof registerCoordinatorQueryClient>[0]);

    const store = useTabStore.getState();
    store.reloadActiveTab();
    expect(invalidateQueries).toHaveBeenCalledTimes(1);

    // Simulate logout without a prior sessionOwner, with an active account router.
    resetTabCoordinator();
    useTabStore.getState().reset();
    useTabStore.getState().switchAccount("/account?view=current");
    initTabCoordinator();
    registerCoordinatorQueryClient({
      invalidateQueries,
    } as unknown as Parameters<typeof registerCoordinatorQueryClient>[0]);

    const acctRouter = getAccountRouter();
    const acctDispose = vi.spyOn(acctRouter, "dispose");
    useTabStore.getState().reloadActiveTab();
    expect(invalidateQueries).toHaveBeenCalledTimes(2);

    // reset() brings mountGeneration back to 0 — must NOT fire invalidateQueries again,
    // and must dispose the account router even when sessionOwner was null.
    useTabStore.getState().reset();
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
    expect(acctDispose).toHaveBeenCalledTimes(1);
  });
});
