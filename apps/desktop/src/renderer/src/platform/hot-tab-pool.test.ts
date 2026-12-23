// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  HotTabPool,
  MAX_HOT_TABS,
  type DisposableRouter,
} from "./hot-tab-pool";

interface FakeRouter extends DisposableRouter {
  id: string;
  initialUrl: string;
  disposed: boolean;
  dispose: ReturnType<typeof vi.fn<() => void>>;
}

function createFakeRouterFactory() {
  let counter = 0;
  const created: FakeRouter[] = [];
  const createRouter = (initialUrl: string): FakeRouter => {
    counter += 1;
    const router: FakeRouter = {
      id: `r-${counter}`,
      initialUrl,
      disposed: false,
      dispose: vi.fn(() => {
        router.disposed = true;
      }),
    };
    created.push(router);
    return router;
  };
  return { createRouter, created };
}

describe("HotTabPool", () => {
  it("exports MAX_HOT_TABS = 4 and validates maxSize", () => {
    expect(MAX_HOT_TABS).toBe(4);
    expect(() => new HotTabPool({ maxSize: 0 })).toThrow(RangeError);
    expect(() => new HotTabPool({ maxSize: -1 })).toThrow(RangeError);
    expect(() => new HotTabPool({ maxSize: 1.5 })).toThrow(RangeError);
  });

  it("keeps up to MAX_HOT_TABS entries warm and reuses them with stable insertion order", () => {
    const pool = new HotTabPool<FakeRouter>();
    const { createRouter, created } = createFakeRouterFactory();

    const r1 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t1",
      generation: 0,
      initialUrl: "/acme/issues",
      createRouter,
    });
    const r2 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t2",
      generation: 0,
      initialUrl: "/acme/projects",
      createRouter,
    });
    const r3 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t3",
      generation: 0,
      initialUrl: "/acme/agents",
      createRouter,
    });
    const r4 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t4",
      generation: 0,
      initialUrl: "/acme/chat",
      createRouter,
    });

    expect(r1.reused).toBe(false);
    expect(r2.reused).toBe(false);
    expect(r3.reused).toBe(false);
    expect(r4.reused).toBe(false);
    expect(pool.size).toBe(4);
    expect(created).toHaveLength(4);

    const snapshotBeforeReuse = pool.getEntries();
    expect(snapshotBeforeReuse.map((e) => e.tabId)).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
    ]);

    // Re-activating t1 reuses the same router, preserves insertion order and snapshot identity.
    const r1Again = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t1",
      generation: 0,
      initialUrl: "/acme/issues",
      createRouter,
    });
    expect(r1Again.reused).toBe(true);
    expect(r1Again.entry.router).toBe(r1.entry.router);
    expect(r1Again.evicted).toEqual([]);
    expect(created).toHaveLength(4);
    expect(pool.getEntries()).toBe(snapshotBeforeReuse);
    expect(pool.getEntries().map((e) => e.tabId)).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
    ]);
  });

  it("evicts the least-recently-used non-active entry when exceeding MAX_HOT_TABS", () => {
    const pool = new HotTabPool<FakeRouter>();
    const { createRouter } = createFakeRouterFactory();
    const events: string[] = [];

    for (const id of ["t1", "t2", "t3", "t4"]) {
      pool.activate({
        scopeKey: "workspace:acme",
        tabId: id,
        generation: 0,
        initialUrl: `/acme/${id}`,
        createRouter,
      });
    }

    // Touch t1 so t2 becomes the oldest (LRU) entry.
    pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t1",
      generation: 0,
      initialUrl: "/acme/t1",
      createRouter,
    });

    const t2Entry = pool.get("t2")!;
    t2Entry.router.dispose.mockImplementation(() => {
      events.push("dispose:t2");
    });

    const r5 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t5",
      generation: 0,
      initialUrl: "/acme/t5",
      createRouter,
      onEvict: (entry) => {
        events.push(`onEvict:${entry.tabId}`);
        expect(entry.router.dispose).not.toHaveBeenCalled();
      },
    });

    expect(r5.reused).toBe(false);
    expect(r5.evicted.map((e) => e.tabId)).toEqual(["t2"]);
    expect(events).toEqual(["onEvict:t2", "dispose:t2"]);
    expect(pool.size).toBe(4);
    expect(pool.get("t2")).toBeUndefined();
    expect(pool.getEntries().map((e) => e.tabId)).toEqual([
      "t1",
      "t3",
      "t4",
      "t5",
    ]);
  });

  it("disposes evicted router even when onEvict throws", () => {
    const pool = new HotTabPool<FakeRouter>({ maxSize: 1 });
    const { createRouter } = createFakeRouterFactory();

    const r1 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t1",
      generation: 0,
      initialUrl: "/acme/t1",
      createRouter,
    });

    expect(() =>
      pool.activate({
        scopeKey: "workspace:acme",
        tabId: "t2",
        generation: 0,
        initialUrl: "/acme/t2",
        createRouter,
        onEvict: () => {
          throw new Error("memento failed");
        },
      }),
    ).toThrow("memento failed");

    expect(r1.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(pool.get("t1")).toBeUndefined();
  });

  it("immediately evicts and disposes closed tabs via pruneClosed", () => {
    const pool = new HotTabPool<FakeRouter>();
    const { createRouter } = createFakeRouterFactory();
    const evictedIds: string[] = [];

    for (const id of ["t1", "t2", "t3"]) {
      pool.activate({
        scopeKey: "workspace:acme",
        tabId: id,
        generation: 0,
        initialUrl: `/acme/${id}`,
        createRouter,
      });
    }
    const r2 = pool.get("t2")!.router;
    const r3 = pool.get("t3")!.router;

    const pruned = pool.pruneClosed(new Set(["t1"]), (entry) => {
      evictedIds.push(entry.tabId);
    });

    expect(pruned.map((e) => e.tabId)).toEqual(["t2", "t3"]);
    expect(evictedIds).toEqual(["t2", "t3"]);
    expect(r2.dispose).toHaveBeenCalledTimes(1);
    expect(r3.dispose).toHaveBeenCalledTimes(1);
    expect(pool.getEntries().map((e) => e.tabId)).toEqual(["t1"]);

    // Pruning when all entries are valid is a no-op and preserves snapshot ref.
    const snap = pool.getEntries();
    expect(pool.pruneClosed(new Set(["t1"]))).toEqual([]);
    expect(pool.getEntries()).toBe(snap);
  });

  it("recreates only the reloaded tab on generation mismatch without disturbing siblings", () => {
    const pool = new HotTabPool<FakeRouter>();
    const { createRouter } = createFakeRouterFactory();

    const r1 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t1",
      generation: 0,
      initialUrl: "/acme/issues",
      createRouter,
    });
    const r2 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t2",
      generation: 0,
      initialUrl: "/acme/projects",
      createRouter,
    });

    // Reload t2 via activate with generation = 1
    const onEvict = vi.fn();
    const r2Reloaded = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "t2",
      generation: 1,
      initialUrl: "/acme/projects",
      createRouter,
      onEvict,
    });

    expect(r2Reloaded.reused).toBe(false);
    expect(r2Reloaded.evicted).toEqual([r2.entry]);
    expect(onEvict).toHaveBeenCalledWith(r2.entry);
    expect(r2.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(r2Reloaded.entry.router).not.toBe(r2.entry.router);
    expect(r2Reloaded.entry.generation).toBe(1);

    // Sibling t1 is untouched and still warm.
    expect(r1.entry.router.dispose).not.toHaveBeenCalled();
    expect(pool.get("t1")?.router).toBe(r1.entry.router);

    // Explicit evictOnReload no-ops when generation matches, evicts when different.
    expect(pool.evictOnReload("t2", 1)).toBeNull();
    const evicted = pool.evictOnReload("t2", 2);
    expect(evicted).toBe(r2Reloaded.entry);
    expect(r2Reloaded.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(pool.get("t2")).toBeUndefined();
    expect(pool.get("t1")?.router).toBe(r1.entry.router);
  });

  it("clears and disposes all previous-workspace entries on workspace scope switch", () => {
    const pool = new HotTabPool<FakeRouter>();
    const { createRouter } = createFakeRouterFactory();
    const evicted: string[] = [];

    const a1 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "a1",
      generation: 0,
      initialUrl: "/acme/issues",
      createRouter,
    });
    const a2 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "a2",
      generation: 0,
      initialUrl: "/acme/projects",
      createRouter,
    });
    expect(pool.scopeKey).toBe("workspace:acme");

    const b1 = pool.activate({
      scopeKey: "workspace:beta",
      tabId: "b1",
      generation: 0,
      initialUrl: "/beta/issues",
      createRouter,
      onEvict: (entry) => evicted.push(`${entry.scopeKey}:${entry.tabId}`),
    });

    expect(pool.scopeKey).toBe("workspace:beta");
    expect(evicted).toEqual(["workspace:acme:a1", "workspace:acme:a2"]);
    expect(b1.evicted.map((e) => e.tabId)).toEqual(["a1", "a2"]);
    expect(a1.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(a2.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(pool.size).toBe(1);
    expect(pool.getEntries().map((e) => e.tabId)).toEqual(["b1"]);
  });

  it("clear() and dispose() synchronously evict everything and reset scopeKey", () => {
    const pool = new HotTabPool<FakeRouter>();
    const { createRouter } = createFakeRouterFactory();

    const a1 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "a1",
      generation: 0,
      initialUrl: "/acme/issues",
      createRouter,
    });
    const a2 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "a2",
      generation: 0,
      initialUrl: "/acme/projects",
      createRouter,
    });

    const onEvict = vi.fn();
    const cleared = pool.clear(onEvict);

    expect(cleared.map((e) => e.tabId)).toEqual(["a1", "a2"]);
    expect(onEvict).toHaveBeenCalledTimes(2);
    expect(a1.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(a2.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(pool.size).toBe(0);
    expect(pool.scopeKey).toBeNull();
    expect(pool.getEntries()).toEqual([]);

    // Repeated clear / dispose on empty pool is a clean no-op.
    expect(pool.dispose()).toEqual([]);
  });

  it("still disposes remaining routers in clear() and pruneClosed() when an earlier onEvict throws", () => {
    const pool = new HotTabPool<FakeRouter>();
    const { createRouter } = createFakeRouterFactory();

    const a1 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "a1",
      generation: 0,
      initialUrl: "/acme/issues",
      createRouter,
    });
    const a2 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "a2",
      generation: 0,
      initialUrl: "/acme/projects",
      createRouter,
    });

    expect(() =>
      pool.clear((entry) => {
        if (entry.tabId === "a1") throw new Error("a1 evict failed");
      }),
    ).toThrow("a1 evict failed");

    expect(a1.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(a2.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(pool.size).toBe(0);

    const b1 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "b1",
      generation: 0,
      initialUrl: "/acme/agents",
      createRouter,
    });
    const b2 = pool.activate({
      scopeKey: "workspace:acme",
      tabId: "b2",
      generation: 0,
      initialUrl: "/acme/chat",
      createRouter,
    });

    expect(() =>
      pool.pruneClosed(new Set<string>(), (entry) => {
        if (entry.tabId === "b1") throw new Error("b1 evict failed");
      }),
    ).toThrow("b1 evict failed");

    expect(b1.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(b2.entry.router.dispose).toHaveBeenCalledTimes(1);
    expect(pool.size).toBe(0);
  });
});
