import { create } from "zustand";

interface KnowledgeViewState {
  collapsedFolders: Record<string, boolean>;
  toggleFolderCollapsed: (folderId: string) => void;
  setFolderExpanded: (folderId: string) => void;
}

export const useKnowledgeViewStore = create<KnowledgeViewState>((set) => ({
  collapsedFolders: {},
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
}));
