import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { ApiError } from "../api/client";
import { RECOVERY_REQUEST_TIMEOUT_MS } from "../api/request-lifecycle";
import { withQueryAccessBoundary } from "../query-access";
import type { Agent, Skill, Squad, Workspace } from "../types";

export const workspaceKeys = {
  all: (wsId: string) => ["workspaces", wsId] as const,
  list: () => ["workspaces", "list"] as const,
  members: (wsId: string) => ["workspaces", wsId, "members"] as const,
  invitations: (wsId: string) => ["workspaces", wsId, "invitations"] as const,
  shareLinks: (wsId: string) => ["workspaces", wsId, "share-links"] as const,
  myInvitations: () => ["invitations", "mine"] as const,
  agents: (wsId: string) => ["workspaces", wsId, "agents"] as const,
  agent: (wsId: string, agentId: string) =>
    ["workspaces", wsId, "agents", "detail", agentId] as const,
  squads: (wsId: string) => ["workspaces", wsId, "squads"] as const,
  squadMembers: (wsId: string, squadId: string) =>
    ["workspaces", wsId, "squads", squadId, "members"] as const,
  // Per-squad member status. Lives under the workspace key tree so
  // workspace switches naturally drop the cache, and so a broad
  // `["workspaces", wsId, "squads"]` invalidation covers it.
  squadMemberStatus: (wsId: string, squadId: string) =>
    ["workspaces", wsId, "squads", squadId, "members-status"] as const,
  skills: (wsId: string) => ["workspaces", wsId, "skills"] as const,
  skillTemplates: (wsId: string) => ["workspaces", wsId, "skill-templates"] as const,
  communitySkillCatalog: (wsId: string) => ["workspaces", wsId, "community-skill-catalog"] as const,
  communitySkillDetail: (wsId: string, repoId: string, skillSlug: string) =>
    ["workspaces", wsId, "community-skill-detail", repoId, skillSlug] as const,
  assigneeFrequency: (wsId: string) => ["workspaces", wsId, "assignee-frequency"] as const,
  mcpServers: (wsId: string) => ["workspaces", wsId, "mcp-servers"] as const,
  mcpServerTemplates: (wsId: string, language: string, apiBaseUrl: string) =>
    ["workspaces", wsId, "mcp-server-templates", apiBaseUrl, language] as const,
};

export function workspaceListOptions() {
  return queryOptions({
    queryKey: workspaceKeys.list(),
    queryFn: ({ signal }) => api.listWorkspaces({ signal, timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS }),
  });
}

/** Resolves the workspace whose slug matches, from the cached workspace list. */
export function workspaceBySlugOptions(slug: string) {
  return queryOptions({
    ...workspaceListOptions(),
    select: (list: Workspace[]) => list.find((w) => w.slug === slug) ?? null,
  });
}

export function memberListOptions(wsId: string) {
  return queryOptions({
    queryKey: workspaceKeys.members(wsId),
    queryFn: withQueryAccessBoundary(() => api.listMembers(wsId)),
  });
}

export function agentListOptions(wsId: string) {
  const queryFn = withQueryAccessBoundary(({ signal }) =>
    api.listAgents({ workspace_id: wsId, include_archived: true }, { workspaceId: wsId, signal }),
  );
  return queryOptions({
    queryKey: workspaceKeys.agents(wsId),
    queryFn,
    // Projected unstable can age offline without an event; polling online also
    // covers a missed demotion. Offline recovery is event/reconnect-driven.
    refetchInterval: (query) =>
      Array.isArray(query.state.data) && query.state.data.some(
        (agent) =>
          agent != null && !agent.archived_at &&
          (agent.runtime_availability === "online" ||
            agent.runtime_availability === "unstable"),
      )
        ? 30_000
        : false,
  });
}

export function agentDetailOptions(wsId: string, agentId: string) {
  return queryOptions({
    queryKey: workspaceKeys.agent(wsId, agentId),
    queryFn: ({ signal }) => api.getAgent(agentId, { workspaceId: wsId, signal }),
    enabled: !!wsId && !!agentId,
    retry: false,
  });
}

/**
 * Makes an authoritative agent response immediately visible to both agent
 * detail and list consumers. A cold list stays cold so one agent is never
 * mistaken for the complete workspace list.
 */
export function cacheAgentResponse(
  queryClient: QueryClient,
  wsId: string,
  agent: Agent,
  options: { insertIntoList?: boolean } = {},
) {
  queryClient.setQueryData(workspaceKeys.agent(wsId, agent.id), agent);
  queryClient.setQueryData<Agent[]>(workspaceKeys.agents(wsId), (current) => {
    if (!current) return current;
    const existingIndex = current.findIndex((item) => item.id === agent.id);
    if (existingIndex === -1) {
      return options.insertIntoList === false ? current : [...current, agent];
    }
    return current.map((item, index) =>
      index === existingIndex ? agent : item,
    );
  });
}

export function squadListOptions(wsId: string) {
  return queryOptions<Squad[]>({
    queryKey: workspaceKeys.squads(wsId),
    queryFn: withQueryAccessBoundary(({ signal }) => api.listSquads({ workspaceId: wsId, signal })),
    enabled: !!wsId,
  });
}

/** A deleted squad is definitive for its detail and membership snapshots. */
function withSquadAccessBoundary<T>(read: () => Promise<T>) {
  return withQueryAccessBoundary(async ({ client, queryKey, signal }) => {
    const query = client.getQueryCache().find({ queryKey, exact: true });
    try {
      return await read();
    } catch (error) {
      if (!signal.aborted && error instanceof ApiError && !error.isStaleAuthResponse && error.status === 404) {
        query?.setData(undefined, { manual: true, updatedAt: 0 });
      }
      throw error;
    }
  });
}

export function squadDetailOptions(wsId: string, squadId: string) {
  return queryOptions({
    queryKey: [...workspaceKeys.squads(wsId), squadId],
    queryFn: withSquadAccessBoundary(() => api.getSquad(squadId)),
    enabled: !!wsId && !!squadId,
  });
}

/** Full membership, fetched only when a selected legacy squad omits its list
 *  projection. Shares the existing squad detail cache and WS invalidations. */
export function squadMembersOptions(wsId: string, squadId: string) {
  return queryOptions({
    queryKey: workspaceKeys.squadMembers(wsId, squadId),
    queryFn: withSquadAccessBoundary(() => api.listSquadMembers(squadId)),
    enabled: !!wsId && !!squadId,
  });
}

// Per-squad members status snapshot. The freshness signal is the WS task /
// agent / runtime invalidation wired in use-realtime-sync (which broadly
// invalidates `["workspaces", wsId, "squads"]`); the staleTime is a
// tab-focus safety net.
export function squadMemberStatusOptions(wsId: string, squadId: string) {
  return queryOptions({
    queryKey: workspaceKeys.squadMemberStatus(wsId, squadId),
    queryFn: () => api.getSquadMemberStatus(squadId),
    enabled: !!wsId && !!squadId,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
  });
}

export function skillListOptions(wsId: string) {
  return queryOptions({
    queryKey: workspaceKeys.skills(wsId),
    queryFn: ({ signal }) => api.listSkills({ workspaceId: wsId, signal }),
  });
}

export function skillTemplateListOptions(wsId: string, { poll = false }: { poll?: boolean } = {}) {
  return queryOptions({
    queryKey: workspaceKeys.skillTemplates(wsId),
    queryFn: ({ signal }) => api.listSkillTemplates(wsId, signal),
    enabled: !!wsId,
    // Mounted template files change without WebSocket events.
    staleTime: 0,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: poll ? 30_000 : false,
    refetchIntervalInBackground: false,
  });
}

export function communitySkillCatalogOptions(wsId: string) {
  return queryOptions({
    queryKey: workspaceKeys.communitySkillCatalog(wsId),
    queryFn: ({ signal }) => api.listCommunitySkillCatalog(wsId, signal),
    enabled: !!wsId,
    staleTime: 10 * 60 * 1000,
  });
}

export function communitySkillDetailOptions(
  wsId: string,
  repoId: string | null,
  skillSlug: string | null,
) {
  return queryOptions({
    queryKey: workspaceKeys.communitySkillDetail(wsId, repoId ?? "", skillSlug ?? ""),
    queryFn: ({ signal }) => api.getCommunitySkillDetail(wsId, repoId!, skillSlug!, signal),
    enabled: !!wsId && !!repoId && !!skillSlug,
    staleTime: 10 * 60 * 1000,
  });
}

/** Mounted MCP recipes change without WebSocket events. */
export function mcpServerTemplateListOptions(
  wsId: string,
  language: string,
  { poll = false }: { poll?: boolean } = {},
) {
  // The proxy binds this method to the current API instance. Keep it with the
  // key so an observer surviving a server switch cannot cache the new catalog
  // under the previous deployment's URL.
  const listTemplates = api.listMcpServerTemplates;
  return queryOptions({
    queryKey: workspaceKeys.mcpServerTemplates(wsId, language, api.getBaseUrl()),
    queryFn: ({ signal }) => listTemplates(wsId, language, signal),
    enabled: !!wsId,
    staleTime: 0,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: poll ? 30_000 : false,
    refetchIntervalInBackground: false,
  });
}

export function skillDetailOptions(wsId: string, skillId: string) {
  return queryOptions({
    queryKey: [...workspaceKeys.skills(wsId), skillId] as const,
    queryFn: () => api.getSkill(skillId),
    enabled: !!skillId,
  });
}

export function cacheSkillResponse(queryClient: QueryClient, wsId: string, skill: Skill) {
  queryClient.setQueryData(skillDetailOptions(wsId, skill.id).queryKey, skill);
  queryClient.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
  queryClient.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
}

/**
 * Builds a `Map<skillId, Agent[]>` from the cached agent list. The server
 * already returns each agent with its full skill list inline, so no extra
 * request is needed — "which agents use skill X" is pure client-side fold.
 *
 * Exposed as a plain helper rather than a `queryOptions` with `select` so
 * the Map's identity is stable across unrelated agent-cache rerenders —
 * callers wrap this in `useMemo(..., [agents])` and only re-fold when the
 * agent array identity actually changes. Previously this was `{ select }`,
 * which returned a new Map every subscription tick and triggered cascading
 * re-renders on every `agent:updated` WS event.
 */
export function selectSkillAssignments(
  agents: Agent[] | undefined,
): Map<string, Agent[]> {
  const map = new Map<string, Agent[]>();
  if (!agents) return map;
  for (const a of agents) {
    if (a.archived_at) continue;
    for (const s of a.skills ?? []) {
      const existing = map.get(s.id);
      if (existing) existing.push(a);
      else map.set(s.id, [a]);
    }
  }
  return map;
}

export function invitationListOptions(wsId: string) {
  return queryOptions({
    queryKey: workspaceKeys.invitations(wsId),
    queryFn: withQueryAccessBoundary(() => api.listWorkspaceInvitations(wsId)),
  });
}

export function shareLinkListOptions(wsId: string, enabled = true) {
  return queryOptions({
    queryKey: workspaceKeys.shareLinks(wsId),
    queryFn: withQueryAccessBoundary(() => api.listShareLinks(wsId)),
    enabled: enabled && !!wsId,
  });
}

export function myInvitationListOptions() {
  return queryOptions({
    queryKey: workspaceKeys.myInvitations(),
    queryFn: () => api.listMyInvitations(),
  });
}

export function assigneeFrequencyOptions(wsId: string) {
  return queryOptions({
    queryKey: workspaceKeys.assigneeFrequency(wsId),
    queryFn: () => api.getAssigneeFrequency({ workspaceId: wsId }),
  });
}

/**
 * The workspace's MCP server library. Fetched for plain members too — the
 * payload is names and transports only, and an agent owner needs to see what
 * is available to assign.
 */
export function workspaceMcpServersOptions(wsId: string) {
  return queryOptions({
    queryKey: workspaceKeys.mcpServers(wsId),
    queryFn: withQueryAccessBoundary(() => api.listWorkspaceMcpServers(wsId)),
    enabled: wsId !== "",
  });
}

/** The workspace MCP servers assigned to one agent, with their toggles. */
export function agentMcpServersOptions(agentId: string) {
  return queryOptions({
    queryKey: ["agents", agentId, "mcp-servers"] as const,
    queryFn: () => api.listAgentMcpServers(agentId),
    enabled: agentId !== "",
  });
}
