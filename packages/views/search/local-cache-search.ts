import type { QueryClient } from "@tanstack/react-query";
import { issueKeys } from "@multica/core/issues/queries";
import { projectKeys } from "@multica/core/projects/queries";
import { knowledgeKeys } from "@multica/core/knowledge/queries";
import type {
  Agent,
  Issue,
  KnowledgeDocument,
  Project,
  SearchIssueResult,
  SearchProjectResult,
} from "@multica/core/types";

type PinyinMatcher = (name: string, query: string) => boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isIssueLike(value: unknown, wsId: string): value is Issue {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    typeof value.identifier !== "string" ||
    typeof value.title !== "string" ||
    typeof value.status !== "string"
  ) {
    return false;
  }
  if (typeof value.workspace_id === "string" && value.workspace_id !== wsId) {
    return false;
  }
  return true;
}

function isProjectLike(value: unknown, wsId: string): value is Project {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    typeof value.title !== "string" ||
    typeof value.status !== "string" ||
    // Issues also have id/title/status; require absence of issue identifier.
    typeof value.identifier === "string"
  ) {
    return false;
  }
  if (typeof value.workspace_id === "string" && value.workspace_id !== wsId) {
    return false;
  }
  return true;
}

function isKnowledgeDocumentLike(value: unknown): value is KnowledgeDocument {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.status === "string" &&
    Array.isArray(value.tags)
  );
}

function collectIssues(value: unknown, wsId: string, out: Map<string, SearchIssueResult>): void {
  if (!value) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isIssueLike(item, wsId) && !out.has(item.id)) {
        out.set(item.id, { ...item, match_source: "title" });
      }
    }
    return;
  }
  if (!isRecord(value)) return;
  if (isIssueLike(value, wsId)) {
    if (!out.has(value.id)) {
      out.set(value.id, { ...value, match_source: "title" });
    }
    return;
  }
  if (Array.isArray(value.issues)) {
    collectIssues(value.issues, wsId, out);
  }
  if (Array.isArray(value.pages)) {
    for (const page of value.pages) {
      if (isRecord(page) && Array.isArray(page.issues)) {
        collectIssues(page.issues, wsId, out);
      }
    }
  }
  if (Array.isArray(value.groups)) {
    for (const group of value.groups) {
      if (isRecord(group) && Array.isArray(group.issues)) {
        collectIssues(group.issues, wsId, out);
      }
    }
  }
}

export function extractCachedIssues(queryClient: QueryClient, wsId: string): SearchIssueResult[] {
  if (!wsId || typeof queryClient.getQueriesData !== "function") return [];
  const entries = queryClient.getQueriesData({ queryKey: issueKeys.all(wsId) });
  const map = new Map<string, SearchIssueResult>();
  for (const [, data] of entries) {
    collectIssues(data, wsId, map);
  }
  return [...map.values()];
}

export function filterCachedIssues(
  issues: readonly SearchIssueResult[],
  query: string,
  matchesPinyin: PinyinMatcher,
  limit = 8,
): SearchIssueResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: Array<{ rank: number; issue: SearchIssueResult }> = [];
  for (const issue of issues) {
    const idLower = issue.identifier.toLowerCase();
    const titleLower = issue.title.toLowerCase();
    let rank = -1;
    if (idLower === q) rank = 0;
    else if (idLower.startsWith(q)) rank = 1;
    else if (titleLower.startsWith(q)) rank = 2;
    else if (idLower.includes(q) || titleLower.includes(q)) rank = 3;
    else if (matchesPinyin(issue.title, q)) rank = 4;
    if (rank >= 0) scored.push({ rank, issue });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.slice(0, limit).map((entry) => entry.issue);
}

export function extractCachedProjects(queryClient: QueryClient, wsId: string): SearchProjectResult[] {
  if (!wsId || typeof queryClient.getQueriesData !== "function") return [];
  const entries = queryClient.getQueriesData({ queryKey: projectKeys.all(wsId) });
  const map = new Map<string, SearchProjectResult>();
  for (const [, data] of entries) {
    if (!data) continue;
    if (Array.isArray(data)) {
      for (const item of data) {
        if (isProjectLike(item, wsId) && !map.has(item.id)) {
          map.set(item.id, { ...item, match_source: "title" });
        }
      }
    } else if (isRecord(data)) {
      if (isProjectLike(data, wsId)) {
        if (!map.has(data.id)) {
          map.set(data.id, { ...data, match_source: "title" });
        }
      } else if (Array.isArray(data.projects)) {
        for (const item of data.projects) {
          if (isProjectLike(item, wsId) && !map.has(item.id)) {
            map.set(item.id, { ...item, match_source: "title" });
          }
        }
      }
    }
  }
  return [...map.values()];
}

export function filterCachedProjects(
  projects: readonly SearchProjectResult[],
  query: string,
  matchesPinyin: PinyinMatcher,
  limit = 5,
): SearchProjectResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: Array<{ rank: number; project: SearchProjectResult }> = [];
  for (const project of projects) {
    const titleLower = project.title.toLowerCase();
    let rank = -1;
    if (titleLower === q) rank = 0;
    else if (titleLower.startsWith(q)) rank = 1;
    else if (titleLower.includes(q)) rank = 2;
    else if (matchesPinyin(project.title, q)) rank = 3;
    if (rank >= 0) scored.push({ rank, project });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.slice(0, limit).map((entry) => entry.project);
}

export function filterAgents(
  agents: readonly Agent[],
  query: string,
  matchesPinyin: PinyinMatcher,
  limit = 6,
): Agent[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const wantsAll =
    q.length >= 3 &&
    ("agents".startsWith(q) || "bots".startsWith(q) || "智能体".startsWith(q));
  const out: Agent[] = [];
  for (const agent of agents) {
    if (!agent || agent.archived_at) continue;
    const matched =
      wantsAll ||
      agent.name.toLowerCase().includes(q) ||
      (agent.description ? agent.description.toLowerCase().includes(q) : false) ||
      matchesPinyin(agent.name, q);
    if (matched) {
      out.push(agent);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * Account-safe read-only extraction of cached personal knowledge documents.
 * Never initiates HTTP requests or depends on workspace context.
 */
export function extractCachedKnowledgeDocuments(queryClient: QueryClient): KnowledgeDocument[] {
  if (typeof queryClient.getQueriesData !== "function") return [];
  const entries = queryClient.getQueriesData({ queryKey: knowledgeKeys.all() });
  const map = new Map<string, KnowledgeDocument>();
  for (const [, data] of entries) {
    if (!data) continue;
    if (Array.isArray(data)) {
      for (const item of data) {
        if (isKnowledgeDocumentLike(item) && !map.has(item.id)) {
          map.set(item.id, item);
        }
      }
    } else if (isKnowledgeDocumentLike(data)) {
      if (!map.has(data.id)) {
        map.set(data.id, data);
      }
    }
  }
  return [...map.values()];
}

export function filterCachedKnowledgeDocuments(
  docs: readonly KnowledgeDocument[],
  query: string,
  matchesPinyin: PinyinMatcher,
  limit = 6,
): KnowledgeDocument[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: Array<{ rank: number; doc: KnowledgeDocument }> = [];
  for (const doc of docs) {
    const titleLower = doc.title.toLowerCase();
    const summaryLower = (doc.summary ?? "").toLowerCase();
    const tagMatch = doc.tags.some((tag) => tag.toLowerCase().includes(q));
    let rank = -1;
    if (titleLower === q) rank = 0;
    else if (titleLower.startsWith(q)) rank = 1;
    else if (titleLower.includes(q)) rank = 2;
    else if (matchesPinyin(doc.title, q)) rank = 3;
    else if (tagMatch || summaryLower.includes(q)) rank = 4;
    if (rank >= 0) scored.push({ rank, doc });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.slice(0, limit).map((entry) => entry.doc);
}

/** Merge server-ranked results first, then deduplicated local cached matches. */
export function mergeById<T extends { id: string }>(
  primary: readonly T[],
  secondary: readonly T[],
): T[] {
  if (secondary.length === 0) return [...primary];
  if (primary.length === 0) return [...secondary];
  const seen = new Set(primary.map((item) => item.id));
  const merged = [...primary];
  for (const item of secondary) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}
