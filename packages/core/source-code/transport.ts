import type {
  SourceFileContent,
  SourceGitBranchesResponse,
  SourceGitCommitsResponse,
  SourceGitDiff,
  SourceInspection,
  SourceSearchMode,
  SourceSearchResponse,
  SourceTreeResponse,
} from "../types/source-code";

export interface LocalSourceCodeRequestBase {
  workspaceId: string;
  projectId: string;
  resourceId: string;
  subRepoPath?: string;
}

/**
 * Platform-injected bridge for reading bound `local_directory` resources on the
 * owning desktop machine. Registered by the desktop platform layer so
 * `@multica/core` remains free of Electron / window references.
 */
export interface LocalSourceCodeAdapter {
  inspect: (
    req: LocalSourceCodeRequestBase & { forceRefresh?: boolean },
  ) => Promise<SourceInspection>;
  tree: (
    req: LocalSourceCodeRequestBase & { path?: string; ref?: string },
  ) => Promise<SourceTreeResponse>;
  file: (
    req: LocalSourceCodeRequestBase & { path: string; ref?: string },
  ) => Promise<SourceFileContent>;
  search: (
    req: LocalSourceCodeRequestBase & { query: string; ref?: string; mode?: SourceSearchMode; signal?: AbortSignal },
  ) => Promise<SourceSearchResponse>;
  branches: (
    req: LocalSourceCodeRequestBase,
  ) => Promise<SourceGitBranchesResponse>;
  commits: (
    req: LocalSourceCodeRequestBase & { ref?: string; limit?: number },
  ) => Promise<SourceGitCommitsResponse>;
  diff: (
    req: LocalSourceCodeRequestBase & { ref?: string; base?: string; path?: string },
  ) => Promise<SourceGitDiff>;
}

let registeredLocalAdapter: LocalSourceCodeAdapter | null = null;

export function registerLocalSourceCodeAdapter(
  adapter: LocalSourceCodeAdapter | null,
): void {
  registeredLocalAdapter = adapter;
}

export function getLocalSourceCodeAdapter(): LocalSourceCodeAdapter | null {
  return registeredLocalAdapter;
}
