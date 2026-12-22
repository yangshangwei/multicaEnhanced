import { create } from "zustand";

export interface SourceCodeOpenTab {
  path: string;
  name: string;
}

const MAX_RECENT_FILES = 20;

export interface SourceCodeScopeState {
  resourceId: string | null;
  subRepoPath: string;
  selectedRef: string | null;
  expandedDirs: string[];
  openTabs: SourceCodeOpenTab[];
  recentFiles: string[];
  activeFilePath: string | null;
  viewMode: "code" | "diff";
}

export const EMPTY_SOURCE_SCOPE_STATE: SourceCodeScopeState = {
  resourceId: null,
  subRepoPath: "",
  selectedRef: null,
  expandedDirs: [],
  openTabs: [],
  recentFiles: [],
  activeFilePath: null,
  viewMode: "code",
};

interface SourceCodeStoreState {
  scopes: Record<string, SourceCodeScopeState>;
  issueDrawerOpen: Record<string, boolean>;
  selectResource: (scopeKey: string, resourceId: string | null) => void;
  selectSubRepo: (scopeKey: string, subRepoPath: string) => void;
  selectRef: (scopeKey: string, ref: string | null) => void;
  toggleDir: (scopeKey: string, dirPath: string) => void;
  expandDirs: (scopeKey: string, dirPaths: string[]) => void;
  openFile: (scopeKey: string, path: string) => void;
  closeFile: (scopeKey: string, path: string) => void;
  setActiveFile: (scopeKey: string, path: string | null) => void;
  setViewMode: (scopeKey: string, mode: "code" | "diff") => void;
  setIssueDrawerOpen: (issueId: string, open: boolean) => void;
  resetScope: (scopeKey: string) => void;
}

function fileNameFromPath(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

function updateScope(
  scopes: Record<string, SourceCodeScopeState>,
  scopeKey: string,
  updater: (prev: SourceCodeScopeState) => SourceCodeScopeState,
): Record<string, SourceCodeScopeState> {
  const prev = scopes[scopeKey] ?? EMPTY_SOURCE_SCOPE_STATE;
  const next = updater(prev);
  if (next === prev) return scopes;
  return { ...scopes, [scopeKey]: next };
}

export const useSourceCodeStore = create<SourceCodeStoreState>((set) => ({
  scopes: {},
  issueDrawerOpen: {},

  selectResource: (scopeKey, resourceId) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) =>
        prev.resourceId === resourceId
          ? prev
          : {
              ...EMPTY_SOURCE_SCOPE_STATE,
              resourceId,
            },
      ),
    })),

  selectSubRepo: (scopeKey, subRepoPath) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) =>
        prev.subRepoPath === subRepoPath
          ? prev
          : {
              ...EMPTY_SOURCE_SCOPE_STATE,
              resourceId: prev.resourceId,
              subRepoPath,
            },
      ),
    })),

  selectRef: (scopeKey, selectedRef) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) =>
        prev.selectedRef === selectedRef ? prev : { ...prev, selectedRef },
      ),
    })),

  toggleDir: (scopeKey, dirPath) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) => {
        const exists = prev.expandedDirs.includes(dirPath);
        return {
          ...prev,
          expandedDirs: exists
            ? prev.expandedDirs.filter((p) => p !== dirPath)
            : [...prev.expandedDirs, dirPath],
        };
      }),
    })),

  expandDirs: (scopeKey, dirPaths) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) => {
        const missing = dirPaths.filter((p) => p && !prev.expandedDirs.includes(p));
        if (missing.length === 0) return prev;
        return {
          ...prev,
          expandedDirs: [...prev.expandedDirs, ...missing],
        };
      }),
    })),

  openFile: (scopeKey, path) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) => {
        const exists = prev.openTabs.some((tab) => tab.path === path);
        const openTabs = exists
          ? prev.openTabs
          : [...prev.openTabs, { path, name: fileNameFromPath(path) }];
        const recentFiles = [
          path,
          ...prev.recentFiles.filter((item) => item !== path),
        ].slice(0, MAX_RECENT_FILES);
        return {
          ...prev,
          openTabs,
          recentFiles,
          activeFilePath: path,
          viewMode: "code",
        };
      }),
    })),

  closeFile: (scopeKey, path) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) => {
        const idx = prev.openTabs.findIndex((tab) => tab.path === path);
        if (idx === -1) return prev;
        const openTabs = prev.openTabs.filter((tab) => tab.path !== path);
        let activeFilePath = prev.activeFilePath;
        if (activeFilePath === path) {
          const fallback = openTabs[Math.min(idx, openTabs.length - 1)];
          activeFilePath = fallback ? fallback.path : null;
        }
        return {
          ...prev,
          openTabs,
          activeFilePath,
        };
      }),
    })),

  setActiveFile: (scopeKey, activeFilePath) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) =>
        prev.activeFilePath === activeFilePath ? prev : { ...prev, activeFilePath },
      ),
    })),

  setViewMode: (scopeKey, viewMode) =>
    set((state) => ({
      scopes: updateScope(state.scopes, scopeKey, (prev) =>
        prev.viewMode === viewMode ? prev : { ...prev, viewMode },
      ),
    })),

  setIssueDrawerOpen: (issueId, open) =>
    set((state) =>
      state.issueDrawerOpen[issueId] === open
        ? state
        : {
            issueDrawerOpen: {
              ...state.issueDrawerOpen,
              [issueId]: open,
            },
          },
    ),

  resetScope: (scopeKey) =>
    set((state) => {
      if (!(scopeKey in state.scopes)) return state;
      const next = { ...state.scopes };
      delete next[scopeKey];
      return { scopes: next };
    }),
}));
