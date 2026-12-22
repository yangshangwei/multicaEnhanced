import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useSourceCodeStore } from "./store";
import type {
  SourceCodeKind,
  SourceFileContent,
  SourceGitBranchesResponse,
  SourceGitCommitsResponse,
  SourceGitDiff,
  SourceInspection,
  SourceSearchMode,
  SourceSearchResponse,
  SourceTreeResponse,
} from "../types/source-code";
import { getLocalSourceCodeAdapter } from "./transport";

export const sourceCodeKeys = {
  // Project aggregates also refresh for ordinary task and membership edits.
  // Those events should never fetch GitHub trees or re-scan local checkouts.
  workspace: (wsId: string) => ["source-code", wsId] as const,
  all: (wsId: string, projectId: string) =>
    [...sourceCodeKeys.workspace(wsId), projectId] as const,
  inspect: (wsId: string, projectId: string, resourceId: string, kind: SourceCodeKind) =>
    [...sourceCodeKeys.all(wsId, projectId), "inspect", resourceId, kind] as const,
  tree: (
    wsId: string,
    projectId: string,
    resourceId: string,
    kind: SourceCodeKind,
    path: string,
    ref?: string,
    subRepoPath?: string,
  ) =>
    [...sourceCodeKeys.all(wsId, projectId), "tree", resourceId, kind, path, ref ?? "", subRepoPath ?? ""] as const,
  file: (
    wsId: string,
    projectId: string,
    resourceId: string,
    kind: SourceCodeKind,
    path: string,
    ref?: string,
    subRepoPath?: string,
  ) =>
    [
      ...sourceCodeKeys.all(wsId, projectId),
      "file",
      resourceId,
      kind,
      path,
      ref ?? "",
      subRepoPath ?? "",
    ] as const,
  search: (
    wsId: string,
    projectId: string,
    resourceId: string,
    kind: SourceCodeKind,
    query: string,
    ref?: string,
    subRepoPath?: string,
    mode: SourceSearchMode = "filename",
  ) =>
    [...sourceCodeKeys.all(wsId, projectId), "search", resourceId, kind, mode, query, ref ?? "", subRepoPath ?? ""] as const,
  branches: (
    wsId: string,
    projectId: string,
    resourceId: string,
    kind: SourceCodeKind,
    subRepoPath?: string,
  ) =>
    [
      ...sourceCodeKeys.all(wsId, projectId),
      "branches",
      resourceId,
      kind,
      subRepoPath ?? "",
    ] as const,
  commits: (
    wsId: string,
    projectId: string,
    resourceId: string,
    kind: SourceCodeKind,
    ref?: string,
    subRepoPath?: string,
  ) =>
    [
      ...sourceCodeKeys.all(wsId, projectId),
      "commits",
      resourceId,
      kind,
      ref ?? "",
      subRepoPath ?? "",
    ] as const,
  diff: (
    wsId: string,
    projectId: string,
    resourceId: string,
    kind: SourceCodeKind,
    ref?: string,
    base?: string,
    path?: string,
    subRepoPath?: string,
  ) =>
    [
      ...sourceCodeKeys.all(wsId, projectId),
      "diff",
      resourceId,
      kind,
      ref ?? "",
      base ?? "",
      path ?? "",
      subRepoPath ?? "",
    ] as const,
};

export function clearProjectSource(qc: QueryClient, wsId: string, projectId?: string) {
  const queryKey = projectId ? sourceCodeKeys.all(wsId, projectId) : sourceCodeKeys.workspace(wsId);
  qc.removeQueries({ queryKey });
  const retain = ([key]: [string, unknown]) => {
    const [, workspace, project] = key.split(":", 3);
    return workspace !== wsId || (!!projectId && project !== projectId);
  };
  useSourceCodeStore.setState((state) => ({
    scopes: Object.fromEntries(Object.entries(state.scopes).filter(retain)),
    issueDrawerOpen: Object.fromEntries(Object.entries(state.issueDrawerOpen).filter(retain)),
  }));
}

export function issueSourceSelectionOptions(wsId: string, projectId: string, issueId: string) {
  return queryOptions({
    queryKey: [...sourceCodeKeys.all(wsId, projectId), "selection", issueId],
    queryFn: ({ signal }) => api.getIssueSourceSelection(issueId, { workspaceId: wsId, signal }),
    enabled: Boolean(wsId && projectId && issueId),
    retry: false,
    refetchOnWindowFocus: false,
  });
}

function requireLocalAdapter() {
  const adapter = getLocalSourceCodeAdapter();
  if (!adapter) {
    throw new Error("Local directory source viewer is unavailable in this environment");
  }
  return adapter;
}

export function sourceInspectionOptions(params: {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  localDaemonId?: string | null;
  localDaemonRunning?: boolean;
  resourceDaemonId?: string | null;
  deviceName?: string | null;
  rootName?: string;
  enabled?: boolean;
}) {
  const {
    wsId,
    projectId,
    resourceId,
    kind,
    localDaemonId,
    localDaemonRunning = true,
    resourceDaemonId,
    deviceName,
    rootName = "",
    enabled = true,
  } = params;

  return queryOptions<SourceInspection>({
    queryKey: [
      ...sourceCodeKeys.inspect(wsId, projectId, resourceId, kind),
      localDaemonId ?? "",
      localDaemonRunning,
      resourceDaemonId ?? "",
      deviceName ?? "",
      rootName,
    ] as const,
    enabled: enabled && Boolean(wsId) && Boolean(projectId) && Boolean(resourceId),
    // A restarted daemon can keep its ID but needs a fresh session check.
    staleTime: kind === "local_directory" ? 0 : 15_000,
    queryFn: async ({ signal }): Promise<SourceInspection> => {
      if (kind === "local_directory") {
        const adapter = getLocalSourceCodeAdapter();
        if (adapter && localDaemonRunning && localDaemonId && localDaemonId === resourceDaemonId) {
          return adapter.inspect({ workspaceId: wsId, projectId, resourceId });
        }
        // Desktop omits the daemon ID when stopped. Only known IDs can establish a mismatch.
        const otherDevice = !adapter || (localDaemonId && resourceDaemonId && resourceDaemonId !== localDaemonId);
        const unavailable: SourceInspection = {
          resource_id: resourceId,
          kind: "local_directory",
          availability: otherDevice ? "other_device" : "daemon_offline",
          is_git_repo: false,
          is_parent_directory: false,
          root_name: rootName,
          sub_repos: [],
          device_name: deviceName ?? null,
          daemon_id: resourceDaemonId ?? null,
        };
        if (!otherDevice && localDaemonRunning) {
          return { ...unavailable, availability: "error", error_code: "session_unavailable" };
        }
        return unavailable;
      }
      return api.inspectProjectResourceCode(projectId, resourceId, {
        workspaceId: wsId,
        signal,
      });
    },
  });
}

export function sourceTreeOptions(params: {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  path: string;
  ref?: string;
  subRepoPath?: string;
  enabled?: boolean;
}) {
  const { wsId, projectId, resourceId, kind, path, ref, subRepoPath, enabled = true } = params;
  return queryOptions<SourceTreeResponse>({
    queryKey: sourceCodeKeys.tree(wsId, projectId, resourceId, kind, path, ref, subRepoPath),
    enabled: enabled && Boolean(wsId) && Boolean(projectId) && Boolean(resourceId),
    staleTime: 15_000,
    queryFn: ({ signal }) => {
      if (kind === "local_directory") {
        return requireLocalAdapter().tree({
          workspaceId: wsId,
          projectId,
          resourceId,
          path,
          ref,
          subRepoPath,
        });
      }
      return api.listProjectResourceCodeTree(
        projectId,
        resourceId,
        { path, ref },
        { workspaceId: wsId, signal },
      );
    },
  });
}

export function sourceFileOptions(params: {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  path: string;
  ref?: string;
  subRepoPath?: string;
  enabled?: boolean;
}) {
  const { wsId, projectId, resourceId, kind, path, ref, subRepoPath, enabled = true } = params;
  return queryOptions<SourceFileContent>({
    queryKey: sourceCodeKeys.file(wsId, projectId, resourceId, kind, path, ref, subRepoPath),
    enabled:
      enabled &&
      Boolean(wsId) &&
      Boolean(projectId) &&
      Boolean(resourceId) &&
      Boolean(path),
    staleTime: 15_000,
    queryFn: ({ signal }) => {
      if (kind === "local_directory") {
        return requireLocalAdapter().file({
          workspaceId: wsId,
          projectId,
          resourceId,
          path,
          ref,
          subRepoPath,
        });
      }
      return api.getProjectResourceCodeFile(
        projectId,
        resourceId,
        { path, ref },
        { workspaceId: wsId, signal },
      );
    },
  });
}

export function sourceSearchOptions(params: {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  query: string;
  mode?: SourceSearchMode;
  ref?: string;
  subRepoPath?: string;
  enabled?: boolean;
}) {
  const { wsId, projectId, resourceId, kind, query, mode = "filename", ref, subRepoPath, enabled = true } = params;
  const trimmed = query.trim();
  const minLength = mode === "content" ? 2 : 1;
  return queryOptions<SourceSearchResponse>({
    queryKey: sourceCodeKeys.search(wsId, projectId, resourceId, kind, trimmed, ref, subRepoPath, mode),
    enabled:
      enabled &&
      Boolean(wsId) &&
      Boolean(projectId) &&
      Boolean(resourceId) &&
      trimmed.length >= minLength,
    staleTime: 10_000,
    queryFn: ({ signal }) => {
      if (kind === "local_directory") {
        return requireLocalAdapter().search({
          workspaceId: wsId,
          projectId,
          resourceId,
          query: trimmed,
          mode,
          ref,
          subRepoPath,
          signal,
        });
      }
      return api.searchProjectResourceCode(
        projectId,
        resourceId,
        { q: trimmed, ref, mode },
        { workspaceId: wsId, signal },
      );
    },
  });
}

export function sourceBranchesOptions(params: {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  subRepoPath?: string;
  enabled?: boolean;
}) {
  const { wsId, projectId, resourceId, kind, subRepoPath, enabled = true } = params;
  return queryOptions<SourceGitBranchesResponse>({
    queryKey: sourceCodeKeys.branches(wsId, projectId, resourceId, kind, subRepoPath),
    enabled: enabled && Boolean(wsId) && Boolean(projectId) && Boolean(resourceId),
    staleTime: 30_000,
    queryFn: ({ signal }) => {
      if (kind === "local_directory") {
        return requireLocalAdapter().branches({
          workspaceId: wsId,
          projectId,
          resourceId,
          subRepoPath,
        });
      }
      return api.listProjectResourceCodeBranches(projectId, resourceId, {
        workspaceId: wsId,
        signal,
      });
    },
  });
}

export function sourceCommitsOptions(params: {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  ref?: string;
  subRepoPath?: string;
  limit?: number;
  enabled?: boolean;
}) {
  const {
    wsId,
    projectId,
    resourceId,
    kind,
    ref,
    subRepoPath,
    limit = 30,
    enabled = true,
  } = params;
  return queryOptions<SourceGitCommitsResponse>({
    queryKey: [...sourceCodeKeys.commits(wsId, projectId, resourceId, kind, ref, subRepoPath), limit],
    enabled: enabled && Boolean(wsId) && Boolean(projectId) && Boolean(resourceId),
    staleTime: 30_000,
    queryFn: ({ signal }) => {
      if (kind === "local_directory") {
        return requireLocalAdapter().commits({
          workspaceId: wsId,
          projectId,
          resourceId,
          ref,
          subRepoPath,
          limit,
        });
      }
      return api.listProjectResourceCodeCommits(
        projectId,
        resourceId,
        { ref, limit },
        { workspaceId: wsId, signal },
      );
    },
  });
}

export function sourceDiffOptions(params: {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  ref?: string;
  base?: string;
  path?: string;
  subRepoPath?: string;
  enabled?: boolean;
}) {
  const {
    wsId,
    projectId,
    resourceId,
    kind,
    ref,
    base,
    path,
    subRepoPath,
    enabled = true,
  } = params;
  return queryOptions<SourceGitDiff>({
    queryKey: sourceCodeKeys.diff(
      wsId,
      projectId,
      resourceId,
      kind,
      ref,
      base,
      path,
      subRepoPath,
    ),
    enabled: enabled && Boolean(wsId) && Boolean(projectId) && Boolean(resourceId),
    staleTime: 15_000,
    queryFn: ({ signal }) => {
      if (kind === "local_directory") {
        return requireLocalAdapter().diff({
          workspaceId: wsId,
          projectId,
          resourceId,
          ref,
          base,
          path,
          subRepoPath,
        });
      }
      return api.getProjectResourceCodeDiff(
        projectId,
        resourceId,
        { ref, base, path },
        { workspaceId: wsId, signal },
      );
    },
  });
}
