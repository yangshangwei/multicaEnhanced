"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createPersistStorage } from "../platform/persist-storage";
import { defaultStorage } from "../platform/storage";
import type { StorageAdapter } from "../types/storage";
import { DEFAULT_SIDEBAR_NAVIGATION, normalizeSidebarNavigation, type SidebarEntryId, type SidebarNavigationMode, type SidebarNavigationPreferences } from "./sidebar-navigation";

export type SidebarGroup = "work" | "ai" | "resources" | "collaboration";
const defaults: Record<SidebarGroup, boolean> = { work: true, ai: false, resources: false, collaboration: false };

interface SidebarPreferences {
  groups: Record<SidebarGroup, boolean>;
  navigationByOwner: Record<string, SidebarNavigationPreferences>;
  setGroupOpen(group: SidebarGroup, open: boolean): void;
  setNavigationMode(owner: string, mode: SidebarNavigationMode): void;
  setSimpleModeHintSeen(owner: string): void;
  setPinnedNavigation(owner: string, ids: readonly SidebarEntryId[]): void;
  resetPinnedNavigation(owner: string): void;
}

function readGroups(value: unknown): Record<SidebarGroup, boolean> {
  const result = { ...defaults };
  if (!value || typeof value !== "object" || !("groups" in value)) return result;
  const groups = value.groups;
  if (!groups || typeof groups !== "object" || Array.isArray(groups)) return result;
  for (const group of Object.keys(defaults) as SidebarGroup[]) {
    const candidate = Object.entries(groups).find(([key]) => key === group)?.[1];
    if (typeof candidate === "boolean") result[group] = candidate;
  }
  return result;
}

function readNavigation(value: unknown): Record<string, SidebarNavigationPreferences> {
  if (!value || typeof value !== "object" || !("navigationByOwner" in value)) return {};
  const entries = value.navigationByOwner;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return {};
  return Object.fromEntries(Object.entries(entries)
    .filter(([owner]) => owner.trim().length > 0)
    .map(([owner, preferences]) => [owner, normalizeSidebarNavigation(preferences)]));
}

/** Only durable menu choices are stored; route reveal and open panels are view state. */
export function createSidebarPreferencesStore(adapter: StorageAdapter = defaultStorage) {
  const storage = createPersistStorage({
    getItem: (key) => {
      try {
        const value = adapter.getItem(key);
        // A malformed JSON record is equivalent to missing storage, including hydration readiness.
        if (value !== null) JSON.parse(value);
        return value;
      } catch { return null; }
    },
    setItem: (key, value) => { try { adapter.setItem(key, value); } catch { /* Keep the session preference. */ } },
    removeItem: (key) => { try { adapter.removeItem(key); } catch { /* Storage may be unavailable. */ } },
  });
  const hydrate = () => {
    // StorageAdapter is synchronous: finish reading existing owners before any write.
    if (!store.persist.hasHydrated()) void store.persist.rehydrate();
  };
  const updateNavigation = (owner: string, update: (current: SidebarNavigationPreferences) => SidebarNavigationPreferences) => {
    if (!owner.trim()) return;
    hydrate();
    store.setState((state) => ({
      navigationByOwner: {
        ...state.navigationByOwner,
        [owner]: update(state.navigationByOwner[owner] ?? DEFAULT_SIDEBAR_NAVIGATION),
      },
    }));
  };
  const store = create<SidebarPreferences>()(persist((set) => ({
    groups: { ...defaults },
    navigationByOwner: {},
    setGroupOpen: (group, open) => {
      hydrate();
      set((state) => ({ groups: { ...state.groups, [group]: open } }));
    },
    setNavigationMode: (owner, mode) => updateNavigation(owner, (current) => normalizeSidebarNavigation({
      ...current,
      mode,
      simpleModeHintSeen: current.simpleModeHintSeen || current.mode === "full" || mode === "full",
    })),
    setSimpleModeHintSeen: (owner) => updateNavigation(owner, (current) => ({ ...current, simpleModeHintSeen: true })),
    setPinnedNavigation: (owner, ids) => updateNavigation(owner, (current) => normalizeSidebarNavigation({ ...current, pinnedEntryIds: ids })),
    resetPinnedNavigation: (owner) => updateNavigation(owner, (current) => ({ ...current, pinnedEntryIds: DEFAULT_SIDEBAR_NAVIGATION.pinnedEntryIds })),
  }), {
    name: "multica_sidebar_preferences",
    storage: createJSONStorage(() => storage),
    skipHydration: true,
    partialize: (state) => ({ groups: state.groups, navigationByOwner: state.navigationByOwner }),
    merge: (persisted, current) => ({ ...current, groups: readGroups(persisted), navigationByOwner: readNavigation(persisted) }),
  }));
  return store;
}

export const useSidebarPreferences = createSidebarPreferencesStore();
