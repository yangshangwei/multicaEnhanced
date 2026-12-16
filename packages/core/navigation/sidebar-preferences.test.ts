// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createSidebarPreferencesStore } from "./sidebar-preferences";

function storage(initial?: string) {
  let value = initial ?? null;
  return { getItem: () => value, setItem: vi.fn((_key: string, next: string) => { value = next; }), removeItem: vi.fn() };
}

describe("sidebar group preferences", () => {
  it("starts with daily work open and secondary groups closed", () => {
    const store = createSidebarPreferencesStore(storage());
    expect(store.getState().groups).toEqual({ work: true, ai: false, resources: false, collaboration: false });
  });

  it("restores only boolean preferences and preserves explicit user choices", async () => {
    const adapter = storage(JSON.stringify({ state: { groups: { work: false, ai: true, resources: "open", injected: true } }, version: 0 }));
    const store = createSidebarPreferencesStore(adapter);
    await store.persist.rehydrate();
    expect(store.getState().groups).toEqual({ work: false, ai: true, resources: false, collaboration: false });
    store.getState().setGroupOpen("resources", true);
    const remount = createSidebarPreferencesStore(adapter);
    await remount.persist.rehydrate();
    expect(remount.getState().groups).toEqual({ work: false, ai: true, resources: true, collaboration: false });
    expect(JSON.parse(adapter.getItem()!).state).toEqual({ navigationByOwner: {}, groups: { work: false, ai: true, resources: true, collaboration: false } });
  });

  it("defaults legacy collaboration disclosure to closed and restores its later manual choice", async () => {
    const adapter = storage(JSON.stringify({ state: { groups: { work: false, ai: true, resources: true } }, version: 0 }));
    const store = createSidebarPreferencesStore(adapter);
    await store.persist.rehydrate();
    expect(store.getState().groups.collaboration).toBe(false);
    store.getState().setGroupOpen("collaboration", true);
    const remount = createSidebarPreferencesStore(adapter);
    await remount.persist.rehydrate();
    expect(remount.getState().groups).toEqual({ work: false, ai: true, resources: true, collaboration: true });
  });

  it("keeps navigation working when browser storage is blocked", async () => {
    const store = createSidebarPreferencesStore({ getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: vi.fn() });
    await store.persist.rehydrate();
    expect(() => store.getState().setGroupOpen("ai", true)).not.toThrow();
    expect(store.getState().groups.ai).toBe(true);
  });
});

describe("owner-scoped sidebar navigation", () => {
  it("hydrates old groups before writing a navigation choice and keeps version zero", () => {
    const adapter = storage(JSON.stringify({ state: { groups: { work: false, resources: true } }, version: 0 }));
    const store = createSidebarPreferencesStore(adapter);
    store.getState().setNavigationMode('["","a"]', "simple");
    expect(store.getState().groups).toEqual({ work: false, ai: false, resources: true, collaboration: false });
    expect(JSON.parse(adapter.getItem()!).version).toBe(0);
    expect(JSON.parse(adapter.getItem()!).state.navigationByOwner['["","a"]'].mode).toBe("simple");
  });

  it("isolates accounts and servers and resets only current owner favorites", async () => {
    const adapter = storage();
    const store = createSidebarPreferencesStore(adapter);
    const a = '["https://a","viewer"]';
    const b = '["https://a","other"]';
    const c = '["https://b","viewer"]';
    store.getState().setNavigationMode(a, "simple");
    store.getState().setPinnedNavigation(a, ["usage"]);
    store.getState().setPinnedNavigation(b, ["skills"]);
    store.getState().setPinnedNavigation(c, []);
    store.getState().setGroupOpen("resources", true);
    store.getState().resetPinnedNavigation(a);
    const restored = createSidebarPreferencesStore(adapter);
    await restored.persist.rehydrate();
    expect(restored.getState().navigationByOwner).toEqual({
      [a]: { mode: "simple", pinnedEntryIds: ["chat", "myIssues", "projects", "agents", "collaboration"], simpleModeHintSeen: false },
      [b]: { mode: "simple", pinnedEntryIds: ["skills", "myIssues"], simpleModeHintSeen: false },
      [c]: { mode: "simple", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: false },
    });
    expect(restored.getState().groups.resources).toBe(true);
  });

  it("preserves a saved full mode while new owners start simple", async () => {
    const existingOwner = '["https://a","viewer"]';
    const adapter = storage(JSON.stringify({ version: 0, state: { navigationByOwner: {
      [existingOwner]: { mode: "full", pinnedEntryIds: ["myIssues"] },
    } } }));
    const store = createSidebarPreferencesStore(adapter);
    await store.persist.rehydrate();

    expect(store.getState().navigationByOwner[existingOwner]).toEqual({ mode: "full", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: true });
    expect(store.getState().navigationByOwner.newOwner).toBeUndefined();

    store.getState().setPinnedNavigation("newOwner", ["skills"]);
    expect(store.getState().navigationByOwner.newOwner).toEqual({ mode: "simple", pinnedEntryIds: ["skills", "myIssues"], simpleModeHintSeen: false });
  });

  it("records the one-time hint per owner and suppresses it after choosing full mode", () => {
    const store = createSidebarPreferencesStore(storage());
    const a = '["https://a","viewer"]';
    const b = '["https://b","viewer"]';

    store.getState().setSimpleModeHintSeen(a);
    expect(store.getState().navigationByOwner[a]?.simpleModeHintSeen).toBe(true);
    expect(store.getState().navigationByOwner[b]).toBeUndefined();

    store.getState().setNavigationMode(b, "full");
    expect(store.getState().navigationByOwner[b]?.simpleModeHintSeen).toBe(true);
    store.getState().setNavigationMode(b, "simple");
    expect(store.getState().navigationByOwner[b]?.simpleModeHintSeen).toBe(true);
  });

  it("normalizes damaged owners independently without losing legacy groups", async () => {
    const adapter = storage(JSON.stringify({ version: 0, state: { groups: { work: false }, navigationByOwner: {
      a: { mode: "simple", pinnedEntryIds: ["usage", "bad", "usage"] }, b: null, c: { mode: "bad", pinnedEntryIds: [] },
    } } }));
    const store = createSidebarPreferencesStore(adapter);
    await store.persist.rehydrate();
    expect(store.getState().groups.work).toBe(false);
    expect(store.getState().navigationByOwner.a).toEqual({ mode: "simple", pinnedEntryIds: ["usage", "myIssues"], simpleModeHintSeen: false });
    expect(store.getState().navigationByOwner.b?.mode).toBe("simple");
    expect(store.getState().navigationByOwner.c).toEqual({ mode: "simple", pinnedEntryIds: ["myIssues"], simpleModeHintSeen: false });
  });

  it.each(["bad JSON", JSON.stringify({ version: 0, state: { navigationByOwner: [] } })])("recovers from malformed storage %s", async (initial) => {
    const store = createSidebarPreferencesStore(storage(initial));
    await store.persist.rehydrate();
    expect(store.persist.hasHydrated()).toBe(true);
    expect(store.getState().navigationByOwner).toEqual({});
    store.getState().setNavigationMode("a", "simple");
    expect(store.getState().navigationByOwner.a?.mode).toBe("simple");
  });

  it("keeps in-memory choices when storage throws and does not create anonymous records", async () => {
    const adapter = { getItem: () => { throw new Error("blocked"); }, setItem: vi.fn(() => { throw new Error("blocked"); }), removeItem: vi.fn() };
    const store = createSidebarPreferencesStore(adapter);
    await store.persist.rehydrate();
    store.getState().setNavigationMode("", "simple");
    expect(adapter.setItem).not.toHaveBeenCalled();
    expect(() => store.getState().setNavigationMode("a", "simple")).not.toThrow();
    store.getState().setPinnedNavigation("a", ["skills"]);
    expect(store.getState().navigationByOwner.a).toEqual({ mode: "simple", pinnedEntryIds: ["skills", "myIssues"], simpleModeHintSeen: false });
  });
});
