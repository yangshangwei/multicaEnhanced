import type { QueryClient } from "@tanstack/react-query";
import { useAuthStore, userAuthStatus } from "@multica/core/auth";
import { setCurrentWorkspace } from "@multica/core/platform";
import { workspaceKeys } from "@multica/core/workspace/queries";
import { issueStatusKeys } from "@multica/core/issue-statuses/queries";
import { projectKeys } from "@multica/core/projects/queries";
import { labelKeys } from "@multica/core/labels/queries";
import { propertyKeys } from "@multica/core/properties";
import { runtimeKeys } from "@multica/core/runtimes/queries";
import { agentTaskSnapshotKeys } from "@multica/core/agents/queries";
import {
  issueKeys,
  issueListOptions,
  flattenIssueBuckets,
} from "@multica/core/issues/queries";
import type { Issue, ListIssuesCache, User, Workspace } from "@multica/core/types";
import { parseIssueWindowPath } from "../../../shared/issue-window";
import type {
  IssueWindowSeedQueryEntry,
  IssueWindowSeedSnapshot,
} from "../../../shared/issue-window-seed";

function findCachedIssueByRef(
  qc: QueryClient,
  wsId: string,
  issueRef: string,
): Issue | undefined {
  const byId = qc.getQueryData<Issue>(issueKeys.detail(wsId, issueRef));
  if (byId) return byId;

  const byIdentifier = qc.getQueryData<Issue>(issueKeys.identifier(wsId, issueRef));
  if (byIdentifier) return byIdentifier;

  const matches = (item: Issue) =>
    item.id === issueRef || item.identifier.toLowerCase() === issueRef.toLowerCase();

  const cachedList = qc.getQueryData<ListIssuesCache | Issue[]>(issueListOptions(wsId).queryKey);
  if (cachedList) {
    const items = Array.isArray(cachedList)
      ? cachedList
      : cachedList.byStatus
        ? flattenIssueBuckets(cachedList)
        : [];
    const hit = items.find(matches);
    if (hit) return hit;
  }

  const tableQueries = qc.getQueriesData<unknown>({
    queryKey: ["issues", wsId, "table-query", "rows"],
  });
  for (const [, data] of tableQueries) {
    if (!data || typeof data !== "object") continue;
    const pages = (data as { pages?: Array<{ issues?: Issue[] }> }).pages;
    if (Array.isArray(pages)) {
      for (const page of pages) {
        const hit = page?.issues?.find(matches);
        if (hit) return hit;
      }
      continue;
    }
    const issues = (data as { issues?: Issue[] }).issues;
    if (Array.isArray(issues)) {
      const hit = issues.find(matches);
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * Collect a compact, structured-cloneable snapshot of already-warm main-window
 * React Query data for a dedicated issue window so it can paint immediately
 * without re-fetching auth, workspace metadata, or cached issue details.
 */
export function collectIssueWindowSeed(
  qc: QueryClient,
  path: string,
): IssueWindowSeedSnapshot | null {
  const authState = useAuthStore.getState();
  if (
    authState.status !== "authenticated" ||
    !authState.user ||
    authState.user.requires_account_setup ||
    authState.user.requires_password_change
  ) {
    return null;
  }

  const queries: IssueWindowSeedQueryEntry[] = [];
  const pushIfPresent = (queryKey: readonly unknown[]) => {
    const data = qc.getQueryData(queryKey);
    if (data !== undefined) {
      queries.push({ queryKey, data });
    }
  };

  pushIfPresent(workspaceKeys.list());

  const parsed = parseIssueWindowPath(path);
  let workspaceSlug: string | undefined;
  let workspaceId: string | undefined;

  if (parsed?.scope === "workspace") {
    workspaceSlug = parsed.workspaceSlug;
    const workspaces = qc.getQueryData<Workspace[]>(workspaceKeys.list());
    const ws = workspaces?.find((item) => item.slug === workspaceSlug);
    if (ws) {
      workspaceId = ws.id;
      pushIfPresent(workspaceKeys.members(ws.id));
      pushIfPresent(workspaceKeys.agents(ws.id));
      pushIfPresent(workspaceKeys.squads(ws.id));
      pushIfPresent(issueStatusKeys.list(ws.id));
      pushIfPresent(projectKeys.list(ws.id));
      pushIfPresent(labelKeys.list(ws.id));
      pushIfPresent(propertyKeys.list(ws.id));
      pushIfPresent(runtimeKeys.list(ws.id));
      pushIfPresent(agentTaskSnapshotKeys.list(ws.id));

      const matchedIssue = findCachedIssueByRef(qc, ws.id, parsed.issueId);
      const canonicalId = matchedIssue?.id ?? parsed.issueId;

      const fullDetail = qc.getQueryData<Issue>(issueKeys.detail(ws.id, canonicalId));
      if (fullDetail) {
        queries.push({ queryKey: issueKeys.detail(ws.id, canonicalId), data: fullDetail });
        queries.push({
          queryKey: issueKeys.identifier(ws.id, fullDetail.identifier),
          data: fullDetail,
        });
      } else if (matchedIssue) {
        // Seed identifier so useCanonicalIssue resolves the identifier -> UUID
        // immediately without waiting on GET /api/issues/by-identifier/:ref.
        queries.push({
          queryKey: issueKeys.identifier(ws.id, matchedIssue.identifier),
          data: matchedIssue,
        });
      }

      pushIfPresent(issueKeys.timeline(canonicalId, ws.id));
    }
  }

  return {
    user: authState.user,
    workspaceSlug,
    workspaceId,
    queries,
  };
}

/**
 * Hydrate a newly created dedicated issue window before its first effect runs:
 * populates auth store, workspace slug/id (so WSProvider connects directly to
 * the workspace socket on attempt 1), and React Query cache entries.
 */
export function applyIssueWindowSeed(
  qc: QueryClient,
  seed: IssueWindowSeedSnapshot | null,
): void {
  if (!seed) return;

  if (seed.workspaceSlug && seed.workspaceId) {
    setCurrentWorkspace(seed.workspaceSlug, seed.workspaceId);
  }

  for (const entry of seed.queries) {
    if (Array.isArray(entry.queryKey) && entry.data !== undefined) {
      qc.setQueryData(entry.queryKey, entry.data);
    }
  }

  const user = seed.user as User | null | undefined;
  if (user && typeof user.id === "string") {
    const status = userAuthStatus(user);
    if (status === "authenticated") {
      useAuthStore.setState({
        user,
        isLoading: false,
        status,
        expired: false,
        recovery: null,
      });
    }
  }
}
