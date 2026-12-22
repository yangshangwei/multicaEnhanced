"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createPersistStorage } from "../platform/persist-storage";
import { defaultStorage } from "../platform/storage";
import type { StorageAdapter } from "../types/storage";

export type KnowledgeViewMode = "grid" | "list";

export const KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH = 220;
export const KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH = 480;
export const KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH = 286;

export function clampKnowledgeTreeSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH;
  return Math.round(
    Math.min(
      KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH,
      Math.max(KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH, width),
    ),
  );
}

interface KnowledgeViewState {
  viewMode: KnowledgeViewMode;
  setViewMode: (mode: KnowledgeViewMode) => void;
  collapsedFolders: Record<string, boolean>;
  toggleFolderCollapsed: (folderId: string) => void;
  setFolderExpanded: (folderId: string) => void;
  treeSidebarWidth: number;
  setTreeSidebarWidth: (width: number) => void;
  resetTreeSidebarWidth: () => void;
  treeSidebarCollapsed: boolean;
  setTreeSidebarCollapsed: (collapsed: boolean) => void;
  toggleTreeSidebarCollapsed: () => void;
  introCollapsed: boolean;
  setIntroCollapsed: (collapsed: boolean) => void;
  toggleIntroCollapsed: () => void;
  /** Session-only open document tabs per knowledge base root folder id (not persisted). */
  openDocTabsByKb: Record<string, string[]>;
  openDocTab: (kbId: string, docId: string) => void;
  closeDocTab: (kbId: string, docId: string) => void;
  removeDocFromAllTabs: (docId: string) => void;
}

const DEFAULTS = {
  viewMode: "grid" as KnowledgeViewMode,
  collapsedFolders: {} as Record<string, boolean>,
  treeSidebarWidth: KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH,
  treeSidebarCollapsed: false,
  introCollapsed: false,
};

function readPersistedState(value: unknown): typeof DEFAULTS {
  if (!value || typeof value !== "object") return { ...DEFAULTS };
  const record = value as Record<string, unknown>;
  const viewMode: KnowledgeViewMode =
    record.viewMode === "list" || record.viewMode === "grid"
      ? record.viewMode
      : DEFAULTS.viewMode;
  const treeSidebarWidth =
    typeof record.treeSidebarWidth === "number"
      ? clampKnowledgeTreeSidebarWidth(record.treeSidebarWidth)
      : DEFAULTS.treeSidebarWidth;
  const treeSidebarCollapsed =
    typeof record.treeSidebarCollapsed === "boolean"
      ? record.treeSidebarCollapsed
      : DEFAULTS.treeSidebarCollapsed;
  const introCollapsed =
    typeof record.introCollapsed === "boolean"
      ? record.introCollapsed
      : DEFAULTS.introCollapsed;
  const collapsedFolders: Record<string, boolean> = {};
  if (
    record.collapsedFolders &&
    typeof record.collapsedFolders === "object" &&
    !Array.isArray(record.collapsedFolders)
  ) {
    for (const [k, v] of Object.entries(
      record.collapsedFolders as Record<string, unknown>,
    )) {
      if (typeof v === "boolean") {
        collapsedFolders[k] = v;
      }
    }
  }
  return {
    viewMode,
    collapsedFolders,
    treeSidebarWidth,
    treeSidebarCollapsed,
    introCollapsed,
  };
}

export function createKnowledgeViewStore(
  adapter: StorageAdapter = defaultStorage,
) {
  const storage = createPersistStorage({
    getItem: (key) => {
      try {
        const value = adapter.getItem(key);
        if (value !== null) JSON.parse(value);
        return value;
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        adapter.setItem(key, value);
      } catch {
        // Keep session preference even when storage is unavailable.
      }
    },
    removeItem: (key) => {
      try {
        adapter.removeItem(key);
      } catch {
        // Storage may be unavailable.
      }
    },
  });

  return create<KnowledgeViewState>()(
    persist(
      (set) => ({
        ...DEFAULTS,
        openDocTabsByKb: {},
        setViewMode: (mode) => set({ viewMode: mode }),
        toggleFolderCollapsed: (folderId) =>
          set((state) => ({
            collapsedFolders: {
              ...state.collapsedFolders,
              [folderId]: !state.collapsedFolders[folderId],
            },
          })),
        setFolderExpanded: (folderId) =>
          set((state) => {
            if (!state.collapsedFolders[folderId]) return state;
            const next = { ...state.collapsedFolders };
            delete next[folderId];
            return { collapsedFolders: next };
          }),
        setTreeSidebarWidth: (width) =>
          set({ treeSidebarWidth: clampKnowledgeTreeSidebarWidth(width) }),
        resetTreeSidebarWidth: () =>
          set({ treeSidebarWidth: KNOWLEDGE_TREE_SIDEBAR_DEFAULT_WIDTH }),
        setTreeSidebarCollapsed: (collapsed) =>
          set({ treeSidebarCollapsed: collapsed }),
        toggleTreeSidebarCollapsed: () =>
          set((state) => ({
            treeSidebarCollapsed: !state.treeSidebarCollapsed,
          })),
        setIntroCollapsed: (collapsed) => set({ introCollapsed: collapsed }),
        toggleIntroCollapsed: () =>
          set((state) => ({ introCollapsed: !state.introCollapsed })),
        openDocTab: (kbId, docId) =>
          set((state) => {
            if (!kbId || !docId) return state;
            const current = state.openDocTabsByKb[kbId] ?? [];
            if (current.includes(docId)) return state;
            return {
              openDocTabsByKb: {
                ...state.openDocTabsByKb,
                [kbId]: [...current, docId],
              },
            };
          }),
        closeDocTab: (kbId, docId) =>
          set((state) => {
            const current = state.openDocTabsByKb[kbId];
            if (!current || !current.includes(docId)) return state;
            const nextList = current.filter((id) => id !== docId);
            return {
              openDocTabsByKb: {
                ...state.openDocTabsByKb,
                [kbId]: nextList,
              },
            };
          }),
        removeDocFromAllTabs: (docId) =>
          set((state) => {
            let changed = false;
            const nextMap: Record<string, string[]> = {};
            for (const [kbId, list] of Object.entries(state.openDocTabsByKb)) {
              if (list.includes(docId)) {
                changed = true;
                nextMap[kbId] = list.filter((id) => id !== docId);
              } else {
                nextMap[kbId] = list;
              }
            }
            return changed ? { openDocTabsByKb: nextMap } : state;
          }),
      }),
      {
        name: "multica_knowledge_view",
        storage: createJSONStorage(() => storage),
        partialize: (state) => ({
          viewMode: state.viewMode,
          collapsedFolders: state.collapsedFolders,
          treeSidebarWidth: state.treeSidebarWidth,
          treeSidebarCollapsed: state.treeSidebarCollapsed,
          introCollapsed: state.introCollapsed,
        }),
        merge: (persisted, current) => ({
          ...current,
          ...readPersistedState(persisted),
        }),
      },
    ),
  );
}

export const useKnowledgeViewStore = createKnowledgeViewStore();
