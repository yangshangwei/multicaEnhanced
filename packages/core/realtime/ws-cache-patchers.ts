import type { QueryClient } from "@tanstack/react-query";
import {
  agentTaskSnapshotKeys,
  issueExecutionSummaryKeys,
  workspaceWorkingAgentsKeys,
} from "../agents/queries";
import { autopilotKeys } from "../autopilots/queries";
import { chatKeys } from "../chat/queries";
import { issueKeys } from "../issues/queries";
import { labelKeys } from "../labels/queries";
import { pinKeys } from "../pins/queries";
import { canAccessProject, isProjectDeletePending, markProjectDeleted } from "../projects/access";
import { projectP1Keys } from "../projects/p1-queries";
import { projectKeys } from "../projects/queries";
import { propertyKeys } from "../properties/queries";
import { workspaceKeys } from "../workspace/queries";
import type {
  Agent,
  AgentSkillSummary,
  AgentTask,
  Autopilot,
  AutopilotTrigger,
  ChatSession,
  GetAutopilotResponse,
  IssueExecutionSummary,
  IssueProperty,
  IssueReaction,
  IssueReactionAddedPayload,
  IssueReactionRemovedPayload,
  IssueSubscriber,
  Label,
  LabelResourceType,
  ListAutopilotsResponse,
  ListLabelsResponse,
  ListProjectsResponse,
  ListPropertiesResponse,
  MemberRemovedPayload,
  MemberUpdatedPayload,
  MemberWithUser,
  PinnedItem,
  PinnedItemType,
  Project,
  SkillSummary,
  SubscriberRemovedPayload,
} from "../types";

// ---------------------------------------------------------------------------
// Shared internal helper
// ---------------------------------------------------------------------------

export function invalidateSquadMemberStatusQueries(
  qc: QueryClient,
  wsId: string,
): void {
  qc.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return (
        key[0] === "workspaces" &&
        key[1] === wsId &&
        key[2] === "squads" &&
        key[4] === "members-status"
      );
    },
  });
}

// ---------------------------------------------------------------------------
// 1. task:progress
// ---------------------------------------------------------------------------

export interface TaskProgressEventPayload {
  task_id?: string;
  issue_id?: string;
  summary?: string;
  step?: number;
  total?: number;
  updated_at?: string;
  created_at?: string;
}

/**
 * Incrementally patches `agentTaskSnapshotKeys.list(wsId)` and
 * `issueExecutionSummaryKeys.list(wsId)` on `task:progress` with zero
 * `invalidateQueries` calls.
 */
export function applyTaskProgressToCache(
  qc: QueryClient,
  wsId: string,
  payload: TaskProgressEventPayload,
): void {
  const taskId = payload?.task_id;
  if (!wsId || !taskId) return;

  let resolvedIssueId = payload.issue_id;
  const snapshotKey = agentTaskSnapshotKeys.list(wsId);
  const snapshot = qc.getQueryData<AgentTask[]>(snapshotKey);

  if (snapshot && snapshot.length > 0) {
    const idx = snapshot.findIndex((t) => t.id === taskId);
    if (idx !== -1) {
      const target = snapshot[idx]!;
      if (!resolvedIssueId && target.issue_id) {
        resolvedIssueId = target.issue_id;
      }
      if (target.status === "dispatched" || target.status === "queued") {
        const nowIso = payload.updated_at || payload.created_at || new Date().toISOString();
        const next = snapshot.slice();
        next[idx] = {
          ...target,
          status: "running",
          started_at: target.started_at ?? nowIso,
        };
        qc.setQueryData<AgentTask[]>(snapshotKey, next);
      }
    }
  }

  if (!resolvedIssueId) return;

  const summaryKey = issueExecutionSummaryKeys.list(wsId);
  const summaries = qc.getQueryData<IssueExecutionSummary[]>(summaryKey);
  if (!summaries || summaries.length === 0) return;

  const summaryIdx = summaries.findIndex((s) => s.issue_id === resolvedIssueId);
  if (summaryIdx === -1) return;

  const current = summaries[summaryIdx]!;
  const nowIso = payload.updated_at || payload.created_at || new Date().toISOString();
  const nextSummary =
    typeof payload.summary === "string" && payload.summary.trim().length > 0
      ? payload.summary.trim()
      : current.current_action;
  const nextStep =
    typeof payload.step === "number" && Number.isFinite(payload.step) && payload.step >= 0
      ? payload.step
      : current.stage_index;
  const nextTotal =
    typeof payload.total === "number" && Number.isFinite(payload.total) && payload.total > 0
      ? payload.total
      : current.stage_total;

  const nextSummaries = summaries.slice();
  nextSummaries[summaryIdx] = {
    ...current,
    status: current.status === "queued" || current.status === "dispatched" ? "running" : current.status,
    last_activity_at: nowIso,
    current_action: nextSummary,
    stage_index: nextStep,
    stage_total: nextTotal,
  };
  qc.setQueryData<IssueExecutionSummary[]>(summaryKey, nextSummaries);
}

// ---------------------------------------------------------------------------
// 2. Non-terminal task lifecycle (task:queued / dispatch / running / waiting_local_directory)
// ---------------------------------------------------------------------------

export type NonTerminalTaskStatus =
  | "queued"
  | "dispatched"
  | "running"
  | "waiting_local_directory";

export interface NonTerminalTaskLifecyclePayload {
  task_id?: string;
  workspace_id?: string;
  agent_id?: string;
  issue_id?: string;
  runtime_id?: string;
  chat_session_id?: string;
  status?: string;
  wait_reason?: string;
}

function invalidateIfCached(qc: QueryClient, queryKey: readonly unknown[]): void {
  if (qc.getQueryCache().findAll({ queryKey }).length > 0) {
    qc.invalidateQueries({ queryKey });
  }
}

function invalidateSquadMemberStatusIfCached(qc: QueryClient, wsId: string): void {
  const hasCached = qc.getQueryCache().findAll({
    predicate: (q) =>
      q.queryKey[0] === "workspaces" &&
      q.queryKey[1] === wsId &&
      q.queryKey[2] === "squads" &&
      q.queryKey[4] === "members-status",
  }).length > 0;
  if (hasCached) {
    invalidateSquadMemberStatusQueries(qc, wsId);
  }
}

/**
 * Patches `agentTaskSnapshotKeys.list(wsId)` and `issueExecutionSummaryKeys.list(wsId)`
 * for non-terminal task transitions without triggering the 11-way `refreshMap.task`
 * invalidation storm (30d histograms, run counts, issue usage, table queries, etc.).
 */
export function applyNonTerminalTaskLifecycleToCache(
  qc: QueryClient,
  wsId: string,
  nextStatus: NonTerminalTaskStatus,
  payload: NonTerminalTaskLifecyclePayload,
): void {
  if (!wsId || !payload?.task_id) return;
  if (payload.workspace_id && payload.workspace_id !== wsId) return;
  const nowIso = new Date().toISOString();
  const taskId = payload.task_id;

  const snapshotKey = agentTaskSnapshotKeys.list(wsId);
  qc.setQueryData<AgentTask[]>(snapshotKey, (old) => {
    if (!old) return old;
    const idx = old.findIndex((t) => t.id === taskId);
    if (idx !== -1) {
      const target = old[idx]!;
      const next = old.slice();
      next[idx] = {
        ...target,
        status: nextStatus,
        runtime_id: payload.runtime_id ?? target.runtime_id,
        dispatched_at:
          target.dispatched_at ??
          (nextStatus === "dispatched" || nextStatus === "running" || nextStatus === "waiting_local_directory"
            ? nowIso
            : null),
        started_at:
          target.started_at ?? (nextStatus === "running" ? nowIso : null),
      };
      return next;
    }
    if (!payload.agent_id) return old;
    const inserted: AgentTask = {
      id: taskId,
      agent_id: payload.agent_id,
      runtime_id: payload.runtime_id ?? "",
      issue_id: payload.issue_id ?? "",
      status: nextStatus,
      priority: 0,
      dispatched_at:
        nextStatus === "dispatched" || nextStatus === "running" || nextStatus === "waiting_local_directory"
          ? nowIso
          : null,
      started_at: nextStatus === "running" ? nowIso : null,
      completed_at: null,
      result: null,
      error: null,
      created_at: nowIso,
      ...(payload.chat_session_id ? { chat_session_id: payload.chat_session_id } : {}),
    };
    return [...old, inserted];
  });

  // Refresh lightweight active-execution projections that are actually cached
  // without invoking the 11-way refreshMap.task invalidation storm.
  invalidateIfCached(qc, workspaceWorkingAgentsKeys.all(wsId));
  invalidateSquadMemberStatusIfCached(qc, wsId);
  invalidateIfCached(qc, issueKeys.commentTriggerPreviewAll());

  if (!payload.issue_id) return;

  invalidateIfCached(qc, issueKeys.tasks(payload.issue_id));

  const summaryKey = issueExecutionSummaryKeys.list(wsId);
  let summaryMatched = false;
  let hadSummaryCache = false;
  qc.setQueryData<IssueExecutionSummary[]>(summaryKey, (old) => {
    if (!old) return old;
    hadSummaryCache = true;
    const idx = old.findIndex((s) => s.issue_id === payload.issue_id);
    if (idx === -1) return old;
    summaryMatched = true;
    const current = old[idx]!;
    const nextAttention =
      nextStatus === "waiting_local_directory"
        ? "waiting_directory"
        : nextStatus === "running" && current.attention === "waiting_directory"
          ? "none"
          : current.attention;
    const next = old.slice();
    next[idx] = {
      ...current,
      status: nextStatus,
      attention: nextAttention,
      last_activity_at: nowIso,
      started_at: current.started_at ?? (nextStatus === "running" ? nowIso : undefined),
      ...(payload.agent_id ? { active_agent_id: payload.agent_id } : {}),
    };
    return next;
  });
  if (hadSummaryCache && !summaryMatched) {
    qc.invalidateQueries({ queryKey: summaryKey });
  }
}

// ---------------------------------------------------------------------------
// 3. agent:status (REDACTION-SAFE partial merge)
// ---------------------------------------------------------------------------

export interface AgentStatusEventPayload {
  agent?: Partial<Agent> & { id?: string };
  agent_id?: string;
  skills?: Array<{
    id: string;
    name: string;
    description: string;
    enabled?: boolean;
  }>;
}

export interface AgentStatusPatchResult {
  foundInCache: boolean;
  statusChanged: boolean;
}

function normalizeSkillSummaries(
  skills: NonNullable<AgentStatusEventPayload["skills"]>,
): AgentSkillSummary[] {
  return skills
    .filter((s): s is NonNullable<typeof s> => Boolean(s && typeof s.id === "string"))
    .map((s) => ({
      id: s.id,
      name: s.name ?? "",
      description: s.description ?? "",
      ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
    }));
}

/**
 * Merges ONLY non-redacted, non-secret fields from an `agent:status` broadcast
 * onto a cached `Agent`.
 *
 * SECURITY INVARIANT: `server/internal/handler/agent.go` (`broadcastAgentResponse`)
 * strips `mcp_config` and `composio_toolkit_allowlist` and masks `runtime_config`
 * on every workspace broadcast; `server/internal/service/task.go` (`agentToMap`)
 * omits `instructions`, `model`, `permission_mode`, and sends `"skills": []`.
 * This merge explicitly preserves all cached owner-only fields (`mcp_config`,
 * `mcp_config_redacted`, `composio_toolkit_allowlist`,
 * `composio_toolkit_allowlist_redacted`, `instructions`, `system_instructions`,
 * `runtime_config`, `custom_args`) so broadcasts never erase an authorized
 * owner's cached configuration.
 */
function mergeSafeAgentFields(
  cached: Agent,
  incoming: Partial<Agent>,
): Agent {
  const next: Agent = { ...cached };

  if (incoming.status !== undefined) next.status = incoming.status;
  if (incoming.updated_at !== undefined) next.updated_at = incoming.updated_at;
  if (incoming.runtime_id !== undefined) next.runtime_id = incoming.runtime_id;
  if (incoming.runtime_bound !== undefined) next.runtime_bound = incoming.runtime_bound;
  if (incoming.runtime_availability !== undefined) {
    next.runtime_availability = incoming.runtime_availability;
  }
  if (incoming.runtime_mode !== undefined) next.runtime_mode = incoming.runtime_mode;
  if (incoming.name !== undefined) next.name = incoming.name;
  if (incoming.description !== undefined) next.description = incoming.description;
  if (incoming.avatar_url !== undefined) next.avatar_url = incoming.avatar_url;
  if (incoming.visibility !== undefined) next.visibility = incoming.visibility;
  if (incoming.permission_mode !== undefined) next.permission_mode = incoming.permission_mode;
  if (incoming.invocation_targets !== undefined) {
    next.invocation_targets = incoming.invocation_targets;
  }
  if (incoming.max_concurrent_tasks !== undefined) {
    next.max_concurrent_tasks = incoming.max_concurrent_tasks;
  }
  if (incoming.model !== undefined) next.model = incoming.model;
  if (incoming.thinking_level !== undefined) next.thinking_level = incoming.thinking_level;
  if (incoming.service_tier !== undefined) next.service_tier = incoming.service_tier;
  if (incoming.category !== undefined) next.category = incoming.category;
  if (incoming.autonomy_level !== undefined) next.autonomy_level = incoming.autonomy_level;
  if (incoming.archived_at !== undefined) next.archived_at = incoming.archived_at;
  if (incoming.archived_by !== undefined) next.archived_by = incoming.archived_by;
  if (incoming.has_custom_env !== undefined) next.has_custom_env = incoming.has_custom_env;
  if (incoming.custom_env_key_count !== undefined) {
    next.custom_env_key_count = incoming.custom_env_key_count;
  }
  if (incoming.disabled_runtime_skills !== undefined) {
    next.disabled_runtime_skills = incoming.disabled_runtime_skills;
  }
  if (incoming.conversation_starters !== undefined) {
    next.conversation_starters = incoming.conversation_starters;
  }

  // `service/task.go:agentToMap` and `handler/runtime.go` (runtime unbind)
  // both emit `{ agent }` broadcasts with `"skills": []` without loading
  // junction-table bindings. Deliberate skill assignment / clearing emits
  // Shape A (`{ agent_id, skills }` from `handler/skill.go`), so never wipe
  // cached skills with an empty array on `{ agent }` broadcasts.
  if (Array.isArray(incoming.skills) && incoming.skills.length > 0) {
    next.skills = normalizeSkillSummaries(incoming.skills);
  }

  return next;
}

function hasAgentLiveStatusChanged(
  existing: Agent,
  incoming: Partial<Agent>,
): boolean {
  return (
    (incoming.status !== undefined && existing.status !== incoming.status) ||
    (incoming.archived_at !== undefined && existing.archived_at !== incoming.archived_at) ||
    (incoming.runtime_id !== undefined && existing.runtime_id !== incoming.runtime_id) ||
    (incoming.runtime_bound !== undefined && existing.runtime_bound !== incoming.runtime_bound) ||
    (incoming.runtime_availability !== undefined &&
      existing.runtime_availability !== incoming.runtime_availability)
  );
}

/**
 * Applies an `agent:status` WS broadcast safely to `workspaceKeys.agents(wsId)`
 * and `workspaceKeys.agent(wsId, agentId)`. Handles both `{ agent }` and
 * `{ agent_id, skills }` wire shapes, preserves redacted/owner-only fields, and
 * invalidates working-agent / squad-status projections only when live status
 * actually changed.
 */
export function applyAgentStatusToCache(
  qc: QueryClient,
  wsId: string,
  payload: AgentStatusEventPayload,
): AgentStatusPatchResult {
  if (!wsId || !payload) {
    return { foundInCache: false, statusChanged: false };
  }

  // Shape A: `{ agent_id, skills }` emitted by `handler/skill.go` on skill assignment updates.
  if (payload.agent_id && Array.isArray(payload.skills) && !payload.agent) {
    const agentId = payload.agent_id;
    const skills = normalizeSkillSummaries(payload.skills);
    let foundInList = false;

    const listKey = workspaceKeys.agents(wsId);
    const list = qc.getQueryData<Agent[]>(listKey);
    if (list) {
      const idx = list.findIndex((a) => a.id === agentId);
      if (idx !== -1) {
        foundInList = true;
        const next = list.slice();
        next[idx] = { ...list[idx]!, skills };
        qc.setQueryData<Agent[]>(listKey, next);
      }
    }

    const detailKey = workspaceKeys.agent(wsId, agentId);
    const detail = qc.getQueryData<Agent>(detailKey);
    if (detail) {
      qc.setQueryData<Agent>(detailKey, { ...detail, skills });
    }

    if (list && !foundInList) {
      qc.invalidateQueries({ queryKey: listKey });
    }
    return { foundInCache: foundInList || Boolean(detail), statusChanged: false };
  }

  // Shape B: `{ agent }` emitted by `handler/agent.go` / `service/task.go` / etc.
  const incoming = payload.agent;
  const agentId = incoming?.id;
  if (!incoming || !agentId) {
    qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
    return { foundInCache: false, statusChanged: true };
  }

  let foundInList = false;
  let statusChanged = false;

  const listKey = workspaceKeys.agents(wsId);
  const list = qc.getQueryData<Agent[]>(listKey);
  if (list) {
    const idx = list.findIndex((a) => a.id === agentId);
    if (idx !== -1) {
      foundInList = true;
      const existing = list[idx]!;
      if (hasAgentLiveStatusChanged(existing, incoming)) {
        statusChanged = true;
      }
      const next = list.slice();
      next[idx] = mergeSafeAgentFields(existing, incoming);
      qc.setQueryData<Agent[]>(listKey, next);
    } else {
      // Agent not yet present in cached list: refetch list authoritatively.
      qc.invalidateQueries({ queryKey: listKey });
      statusChanged = true;
    }
  }

  const detailKey = workspaceKeys.agent(wsId, agentId);
  const detail = qc.getQueryData<Agent>(detailKey);
  if (detail) {
    if (hasAgentLiveStatusChanged(detail, incoming)) {
      statusChanged = true;
    }
    qc.setQueryData<Agent>(detailKey, mergeSafeAgentFields(detail, incoming));
  }

  if (statusChanged) {
    qc.invalidateQueries({ queryKey: workspaceWorkingAgentsKeys.all(wsId) });
    invalidateSquadMemberStatusQueries(qc, wsId);
  }

  return { foundInCache: foundInList || Boolean(detail), statusChanged };
}

// ---------------------------------------------------------------------------
// 4. chat:session_read
// ---------------------------------------------------------------------------

/**
 * Patches `chatKeys.sessions(wsId)` to zero unread counts for the read session.
 * Returns `true` if patched in place, or `false` if the session list wasn't
 * cached or the session wasn't found (caller may fall back to invalidation).
 */
export function applyChatSessionReadToCache(
  qc: QueryClient,
  wsId: string,
  payload: { chat_session_id?: string },
): boolean {
  const sessionId = payload?.chat_session_id;
  if (!wsId || !sessionId) return false;
  const key = chatKeys.sessions(wsId);
  const list = qc.getQueryData<ChatSession[]>(key);
  if (!list) return false;
  const idx = list.findIndex((s) => s.id === sessionId);
  if (idx === -1) return false;
  const target = list[idx]!;
  if (target.unread_count === 0 && target.has_unread === false) {
    return true;
  }
  const next = list.slice();
  next[idx] = { ...target, unread_count: 0, has_unread: false };
  qc.setQueryData<ChatSession[]>(key, next);
  return true;
}

// ---------------------------------------------------------------------------
// 5. issue_reaction:added & issue_reaction:removed
// ---------------------------------------------------------------------------

export function applyIssueReactionAddedToCache(
  qc: QueryClient,
  payload: Partial<IssueReactionAddedPayload>,
): boolean {
  const issueId = payload?.issue_id;
  const reaction = payload?.reaction;
  if (!issueId) return false;
  if (!reaction || !reaction.id || !reaction.emoji) {
    qc.invalidateQueries({ queryKey: issueKeys.reactions(issueId) });
    return false;
  }

  const queries = qc.getQueriesData<IssueReaction[]>({
    queryKey: issueKeys.reactions(issueId),
  });
  if (queries.length === 0) return true;

  qc.setQueriesData<IssueReaction[]>(
    { queryKey: issueKeys.reactions(issueId) },
    (old) => {
      if (!old) return old;
      const exists = old.some(
        (r) =>
          r.id === reaction.id ||
          (r.emoji === reaction.emoji &&
            r.actor_type === reaction.actor_type &&
            r.actor_id === reaction.actor_id),
      );
      if (exists) return old;
      return [...old, reaction];
    },
  );
  return true;
}

export function applyIssueReactionRemovedToCache(
  qc: QueryClient,
  payload: Partial<IssueReactionRemovedPayload>,
): boolean {
  const issueId = payload?.issue_id;
  if (!issueId) return false;
  if (!payload.emoji || !payload.actor_type || !payload.actor_id) {
    qc.invalidateQueries({ queryKey: issueKeys.reactions(issueId) });
    return false;
  }

  const queries = qc.getQueriesData<IssueReaction[]>({
    queryKey: issueKeys.reactions(issueId),
  });
  if (queries.length === 0) return true;

  qc.setQueriesData<IssueReaction[]>(
    { queryKey: issueKeys.reactions(issueId) },
    (old) => {
      if (!old) return old;
      const next = old.filter(
        (r) =>
          !(
            r.emoji === payload.emoji &&
            r.actor_type === payload.actor_type &&
            r.actor_id === payload.actor_id
          ),
      );
      return next.length === old.length ? old : next;
    },
  );
  return true;
}

// ---------------------------------------------------------------------------
// 6. subscriber:removed
// ---------------------------------------------------------------------------

export function applySubscriberRemovedToCache(
  qc: QueryClient,
  payload: Partial<SubscriberRemovedPayload>,
): boolean {
  const issueId = payload?.issue_id;
  if (!issueId) return false;
  if (!payload.user_type || !payload.user_id) {
    qc.invalidateQueries({ queryKey: issueKeys.subscribers(issueId) });
    return false;
  }

  qc.setQueriesData<IssueSubscriber[]>(
    { queryKey: issueKeys.subscribers(issueId) },
    (old) => {
      if (!old) return old;
      const next = old.filter(
        (s) =>
          !(s.user_type === payload.user_type && s.user_id === payload.user_id),
      );
      return next.length === old.length ? old : next;
    },
  );
  return true;
}

// ---------------------------------------------------------------------------
// 7. member:updated & member:removed (other user)
// ---------------------------------------------------------------------------

export function applyMemberUpdatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: Partial<MemberUpdatedPayload>,
): boolean {
  const member = payload?.member;
  const targetWsId = member?.workspace_id || wsId;
  if (!targetWsId) return false;
  if (!member?.id && !member?.user_id) {
    qc.invalidateQueries({ queryKey: workspaceKeys.members(targetWsId) });
    return false;
  }

  const key = workspaceKeys.members(targetWsId);
  const list = qc.getQueryData<MemberWithUser[]>(key);
  if (!list) return true;

  const idx = list.findIndex(
    (m) =>
      (member.id && m.id === member.id) ||
      (member.user_id && m.user_id === member.user_id),
  );
  if (idx === -1) {
    qc.invalidateQueries({ queryKey: key });
    return false;
  }

  const next = list.slice();
  next[idx] = { ...list[idx]!, ...member };
  qc.setQueryData<MemberWithUser[]>(key, next);
  return true;
}

export function applyOtherMemberRemovedToCache(
  qc: QueryClient,
  wsId: string,
  payload: Partial<MemberRemovedPayload>,
): boolean {
  const targetWsId = payload?.workspace_id || wsId;
  if (!targetWsId) return false;
  if (!payload.member_id && !payload.user_id) {
    qc.invalidateQueries({ queryKey: workspaceKeys.members(targetWsId) });
    return false;
  }

  const key = workspaceKeys.members(targetWsId);
  const list = qc.getQueryData<MemberWithUser[]>(key);
  if (!list) {
    qc.invalidateQueries({ queryKey: key });
    return false;
  }

  const next = list.filter(
    (m) =>
      !(
        (payload.member_id && m.id === payload.member_id) ||
        (payload.user_id && m.user_id === payload.user_id)
      ),
  );
  if (next.length !== list.length) {
    qc.setQueryData<MemberWithUser[]>(key, next);
  }
  return true;
}

// ---------------------------------------------------------------------------
// 8. skill:created / skill:updated / skill:deleted
// ---------------------------------------------------------------------------

export interface SkillEventPayload {
  skill?: Partial<SkillSummary> & { id?: string; content?: string; files?: unknown[] };
  skill_id?: string;
}

function toSkillSummary(
  incoming: Partial<SkillSummary> & { id: string },
  existing?: SkillSummary,
): SkillSummary {
  return {
    id: incoming.id,
    workspace_id: incoming.workspace_id ?? existing?.workspace_id ?? "",
    name: incoming.name ?? existing?.name ?? "",
    description: incoming.description ?? existing?.description ?? "",
    config: incoming.config ?? existing?.config ?? {},
    created_by: incoming.created_by !== undefined ? incoming.created_by : (existing?.created_by ?? null),
    created_at: incoming.created_at ?? existing?.created_at ?? "",
    updated_at: incoming.updated_at ?? existing?.updated_at ?? "",
    ...(incoming.enabled !== undefined
      ? { enabled: incoming.enabled }
      : existing?.enabled !== undefined
        ? { enabled: existing.enabled }
        : {}),
    ...(incoming.labels !== undefined
      ? { labels: incoming.labels }
      : existing?.labels !== undefined
        ? { labels: existing.labels }
        : {}),
  };
}

export function applySkillCreatedOrUpdatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: SkillEventPayload,
): boolean {
  if (!wsId) return false;
  const skill = payload?.skill;
  const eventWsId = skill?.workspace_id ?? (payload as { workspace_id?: string })?.workspace_id;
  if (eventWsId && eventWsId !== wsId) return false;
  if (!skill?.id) {
    qc.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
    return false;
  }
  const key = workspaceKeys.skills(wsId);
  const list = qc.getQueryData<SkillSummary[]>(key);
  if (list) {
    const idx = list.findIndex((s) => s.id === skill.id);
    const summary = toSkillSummary(skill as Partial<SkillSummary> & { id: string }, idx !== -1 ? list[idx] : undefined);
    if (idx !== -1) {
      const next = list.slice();
      next[idx] = summary;
      qc.setQueryData<SkillSummary[]>(key, next);
    } else {
      qc.setQueryData<SkillSummary[]>(key, [...list, summary]);
    }
  }
  invalidateIfCached(qc, [...workspaceKeys.skills(wsId), skill.id]);
  return true;
}

export function applySkillDeletedToCache(
  qc: QueryClient,
  wsId: string,
  payload: SkillEventPayload,
): boolean {
  if (!wsId) return false;
  const eventWsId = (payload as { workspace_id?: string })?.workspace_id;
  if (eventWsId && eventWsId !== wsId) return false;
  const skillId = payload?.skill_id;
  if (!skillId) {
    qc.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
    return false;
  }
  const key = workspaceKeys.skills(wsId);
  const list = qc.getQueryData<SkillSummary[]>(key);
  if (list) {
    const next = list.filter((s) => s.id !== skillId);
    if (next.length !== list.length) {
      qc.setQueryData<SkillSummary[]>(key, next);
    }
  }
  qc.removeQueries({ queryKey: [...workspaceKeys.skills(wsId), skillId] });
  return true;
}

// ---------------------------------------------------------------------------
// 9. pin:created / pin:deleted / pin:reordered
// ---------------------------------------------------------------------------

export interface PinCreatedEventPayload {
  pin?: PinnedItem;
}

export interface PinDeletedEventPayload {
  item_type?: PinnedItemType;
  item_id?: string;
}

export interface PinReorderedEventPayload {
  items?: Array<{ id: string; position: number }>;
}

export function applyPinCreatedToCache(
  qc: QueryClient,
  wsId: string,
  userId: string,
  payload: PinCreatedEventPayload,
  actorId?: string,
): boolean {
  if (!wsId || !userId) return false;
  if (actorId && actorId !== userId) return true;
  const pin = payload?.pin;
  if (!pin?.id) {
    qc.invalidateQueries({ queryKey: pinKeys.all(wsId, userId) });
    return false;
  }
  // Enforce strict per-user & per-workspace isolation even when actorId is absent.
  if (pin.user_id ? pin.user_id !== userId : !actorId) return true;
  if (pin.workspace_id && pin.workspace_id !== wsId) return true;

  const key = pinKeys.list(wsId, userId);
  const list = qc.getQueryData<PinnedItem[]>(key);
  if (!list) return true;

  const idx = list.findIndex(
    (p) =>
      p.id === pin.id ||
      (p.item_type === pin.item_type && p.item_id === pin.item_id),
  );
  const next =
    idx !== -1
      ? list.map((p, i) => (i === idx ? pin : p))
      : [...list, pin];
  next.sort((a, b) => a.position - b.position);
  qc.setQueryData<PinnedItem[]>(key, next);
  return true;
}

export function applyPinDeletedToCache(
  qc: QueryClient,
  wsId: string,
  userId: string,
  payload: PinDeletedEventPayload,
  actorId?: string,
): boolean {
  if (!wsId || !userId) return false;
  // Pin deletion payload lacks user_id; require a verified actorId before mutating.
  if (!actorId) {
    qc.invalidateQueries({ queryKey: pinKeys.all(wsId, userId) });
    return false;
  }
  if (actorId !== userId) return true;
  if (!payload?.item_type || !payload?.item_id) {
    qc.invalidateQueries({ queryKey: pinKeys.all(wsId, userId) });
    return false;
  }

  const key = pinKeys.list(wsId, userId);
  const list = qc.getQueryData<PinnedItem[]>(key);
  if (!list) return true;

  const next = list.filter(
    (p) => !(p.item_type === payload.item_type && p.item_id === payload.item_id),
  );
  if (next.length !== list.length) {
    qc.setQueryData<PinnedItem[]>(key, next);
  }
  return true;
}

export function applyPinReorderedToCache(
  qc: QueryClient,
  wsId: string,
  userId: string,
  payload: PinReorderedEventPayload,
  actorId?: string,
): boolean {
  if (!wsId || !userId) return false;
  if (!actorId) {
    qc.invalidateQueries({ queryKey: pinKeys.all(wsId, userId) });
    return false;
  }
  if (actorId !== userId) return true;
  const items = payload?.items;
  if (!Array.isArray(items)) {
    qc.invalidateQueries({ queryKey: pinKeys.all(wsId, userId) });
    return false;
  }

  const key = pinKeys.list(wsId, userId);
  const list = qc.getQueryData<PinnedItem[]>(key);
  if (!list || list.length === 0) return true;

  const posMap = new Map<string, number>();
  for (const entry of items) {
    if (entry && typeof entry.id === "string" && typeof entry.position === "number") {
      posMap.set(entry.id, entry.position);
    }
  }
  if (posMap.size === 0) return true;

  let matched = false;
  const next = list.map((p) => {
    const nextPos = posMap.get(p.id);
    if (nextPos === undefined) return p;
    matched = true;
    return nextPos === p.position ? p : { ...p, position: nextPos };
  });
  if (!matched) return true;

  next.sort((a, b) => a.position - b.position);
  qc.setQueryData<PinnedItem[]>(key, next);
  return true;
}

// ---------------------------------------------------------------------------
// 10. label:created / label:updated / label:deleted (resource_type-scoped)
// ---------------------------------------------------------------------------

export interface LabelEventPayload {
  label?: Label;
  label_id?: string;
  resource_type?: LabelResourceType;
}

const ALL_LABEL_RESOURCE_TYPES: readonly LabelResourceType[] = [
  "issue",
  "agent",
  "skill",
];

function invalidateLabelDownstream(
  qc: QueryClient,
  wsId: string,
  resourceType: LabelResourceType | undefined,
): void {
  switch (resourceType) {
    case "issue":
      qc.invalidateQueries({ queryKey: issueKeys.all(wsId) });
      return;
    case "agent":
      qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
      qc.invalidateQueries({ queryKey: [...labelKeys.all(wsId), "agent"] });
      return;
    case "skill":
      qc.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
      qc.invalidateQueries({ queryKey: [...labelKeys.all(wsId), "skill"] });
      return;
    default:
      qc.invalidateQueries({ queryKey: issueKeys.all(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.agents(wsId) });
      qc.invalidateQueries({ queryKey: workspaceKeys.skills(wsId) });
      return;
  }
}

export function applyLabelCreatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: LabelEventPayload,
): boolean {
  if (!wsId) return false;
  const label = payload?.label;
  const eventWsId = label?.workspace_id ?? (payload as { workspace_id?: string })?.workspace_id;
  if (eventWsId && eventWsId !== wsId) return false;
  if (!label?.id) {
    qc.invalidateQueries({ queryKey: labelKeys.all(wsId) });
    return false;
  }
  const resourceType: LabelResourceType = label.resource_type ?? payload.resource_type ?? "issue";
  const key = labelKeys.list(wsId, resourceType);
  qc.setQueryData<ListLabelsResponse>(key, (old) => {
    if (!old) return old;
    if (old.labels.some((l) => l.id === label.id)) {
      return {
        ...old,
        labels: old.labels.map((l) => (l.id === label.id ? { ...l, ...label } : l)),
      };
    }
    return {
      ...old,
      labels: [...old.labels, label],
      total: old.total + 1,
    };
  });
  return true;
}

export function applyLabelUpdatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: LabelEventPayload,
): boolean {
  if (!wsId) return false;
  const label = payload?.label;
  const eventWsId = label?.workspace_id ?? (payload as { workspace_id?: string })?.workspace_id;
  if (eventWsId && eventWsId !== wsId) return false;
  const resourceType = label?.resource_type ?? payload?.resource_type;

  if (label?.id) {
    const listResourceType: LabelResourceType = resourceType ?? "issue";
    const key = labelKeys.list(wsId, listResourceType);
    qc.setQueryData<ListLabelsResponse>(key, (old) => {
      if (!old) return old;
      const idx = old.labels.findIndex((l) => l.id === label.id);
      if (idx === -1) {
        return {
          ...old,
          labels: [...old.labels, label],
          total: old.total + 1,
        };
      }
      const existing = old.labels[idx]!;
      const nextLabels = old.labels.slice();
      nextLabels[idx] = {
        ...existing,
        ...label,
        ...(label.usage_count === undefined && existing.usage_count !== undefined
          ? { usage_count: existing.usage_count }
          : {}),
      };
      return { ...old, labels: nextLabels };
    });
    invalidateLabelDownstream(qc, wsId, resourceType);
    return true;
  }

  // Detach from agent/skill sends `{ label_id, resource_type }` with no `label` body.
  if (payload?.label_id && resourceType) {
    invalidateLabelDownstream(qc, wsId, resourceType);
    return true;
  }

  qc.invalidateQueries({ queryKey: labelKeys.all(wsId) });
  invalidateLabelDownstream(qc, wsId, resourceType);
  return false;
}

export function applyLabelDeletedToCache(
  qc: QueryClient,
  wsId: string,
  payload: LabelEventPayload,
): boolean {
  if (!wsId) return false;
  const eventWsId = (payload as { workspace_id?: string })?.workspace_id;
  if (eventWsId && eventWsId !== wsId) return false;
  const labelId = payload?.label_id;
  if (!labelId) {
    qc.invalidateQueries({ queryKey: labelKeys.all(wsId) });
    invalidateLabelDownstream(qc, wsId, payload?.resource_type);
    return false;
  }

  const candidateTypes = payload.resource_type
    ? [payload.resource_type]
    : ALL_LABEL_RESOURCE_TYPES;
  const matchedTypes: LabelResourceType[] = [];

  for (const rt of candidateTypes) {
    const key = labelKeys.list(wsId, rt);
    const current = qc.getQueryData<ListLabelsResponse>(key);
    if (!current) continue;
    if (current.labels.some((l) => l.id === labelId)) {
      matchedTypes.push(rt);
      qc.setQueryData<ListLabelsResponse>(key, {
        ...current,
        labels: current.labels.filter((l) => l.id !== labelId),
        total: Math.max(0, current.total - 1),
      });
    }
  }

  if (payload.resource_type) {
    invalidateLabelDownstream(qc, wsId, payload.resource_type);
  } else if (matchedTypes.length > 0) {
    for (const rt of matchedTypes) {
      invalidateLabelDownstream(qc, wsId, rt);
    }
  } else {
    invalidateLabelDownstream(qc, wsId, undefined);
  }
  return true;
}

// ---------------------------------------------------------------------------
// 11. property:created / property:updated
// ---------------------------------------------------------------------------

export interface PropertyEventPayload {
  property?: IssueProperty;
}

export function applyPropertyChangedToCache(
  qc: QueryClient,
  wsId: string,
  event: "property:created" | "property:updated",
  payload: PropertyEventPayload,
): boolean {
  if (!wsId) return false;
  const prop = payload?.property;
  const eventWsId = prop?.workspace_id ?? (payload as { workspace_id?: string })?.workspace_id;
  if (eventWsId && eventWsId !== wsId) return false;

  if (!prop?.id) {
    qc.invalidateQueries({ queryKey: propertyKeys.all(wsId) });
    qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
    return false;
  }

  const upsert = (
    old: ListPropertiesResponse | undefined,
    includeArchived: boolean,
  ): ListPropertiesResponse | undefined => {
    if (!old) return old;
    const idx = old.properties.findIndex((p) => p.id === prop.id);
    if (!includeArchived && prop.archived === true) {
      if (idx === -1) return old;
      return {
        ...old,
        properties: old.properties.filter((p) => p.id !== prop.id),
        total: Math.max(0, old.total - 1),
      };
    }
    if (idx === -1) {
      const nextProps = [...old.properties, prop].sort((a, b) => a.position - b.position);
      return { ...old, properties: nextProps, total: old.total + 1 };
    }
    const existing = old.properties[idx]!;
    // `property.go:602` emits `propertyToResponse(property, 0)` on update; preserve
    // the cached `usage_count` when updating an existing definition.
    const merged: IssueProperty = {
      ...existing,
      ...prop,
      ...(event === "property:updated" && existing.usage_count !== undefined
        ? { usage_count: existing.usage_count }
        : {}),
    };
    const nextProps = old.properties.slice();
    nextProps[idx] = merged;
    nextProps.sort((a, b) => a.position - b.position);
    return { ...old, properties: nextProps };
  };

  qc.setQueryData<ListPropertiesResponse>(propertyKeys.list(wsId, false), (old) =>
    upsert(old, false),
  );
  qc.setQueryData<ListPropertiesResponse>(propertyKeys.list(wsId, true), (old) =>
    upsert(old, true),
  );
  // Group order, supported group types, and unavailable option values are
  // derived from the property definition, not just issue rows.
  qc.invalidateQueries({ queryKey: issueKeys.tableAll(wsId) });
  return true;
}

// ---------------------------------------------------------------------------
// 12. project:created / project:updated / project:deleted
// ---------------------------------------------------------------------------

export interface ProjectEventPayload {
  project?: Project;
  project_id?: string;
  workspace_id?: string;
}

export function applyProjectCreatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: ProjectEventPayload,
): boolean {
  const project = payload?.project;
  const targetWsId = project?.workspace_id || payload?.workspace_id || wsId;
  if (!targetWsId) return false;
  if (!project?.id || typeof project.title !== "string") {
    if (canAccessProject(targetWsId)) {
      qc.invalidateQueries({ queryKey: projectKeys.list(targetWsId) });
    }
    return false;
  }
  if (!canAccessProject(targetWsId, project.id)) return true;

  qc.setQueryData<ListProjectsResponse>(projectKeys.list(targetWsId), (old) => {
    if (!old) return old;
    if (old.projects.some((p) => p.id === project.id)) {
      return {
        ...old,
        projects: old.projects.map((p) => (p.id === project.id ? project : p)),
      };
    }
    return {
      ...old,
      projects: [...old.projects, project],
      total: old.total + 1,
    };
  });

  if (qc.getQueryData<Project>(projectKeys.detail(targetWsId, project.id))) {
    qc.setQueryData<Project>(projectKeys.detail(targetWsId, project.id), project);
  }
  return true;
}

export function applyProjectUpdatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: ProjectEventPayload,
): boolean {
  const project = payload?.project;
  const targetWsId = project?.workspace_id || payload?.workspace_id || wsId;
  if (!targetWsId) return false;
  if (!project?.id || typeof project.title !== "string") {
    if (canAccessProject(targetWsId)) {
      qc.invalidateQueries({ queryKey: projectKeys.all(targetWsId) });
    }
    return false;
  }
  if (!canAccessProject(targetWsId, project.id)) return true;

  qc.setQueryData<ListProjectsResponse>(projectKeys.list(targetWsId), (old) => {
    if (!old) return old;
    const idx = old.projects.findIndex((p) => p.id === project.id);
    if (idx === -1) return old;
    const next = old.projects.slice();
    next[idx] = { ...old.projects[idx]!, ...project };
    return { ...old, projects: next };
  });

  qc.setQueryData<Project>(projectKeys.detail(targetWsId, project.id), (old) =>
    old ? { ...old, ...project } : old,
  );
  // If P1 management/overview/risks queries are cached for this project,
  // refresh only this project's management slice (target_date/status/squad
  // changes alter overview digests and risk signals) without refetching all
  // projects or lists.
  const p1Key = projectP1Keys.all(targetWsId, project.id);
  if (qc.getQueryCache().findAll({ queryKey: p1Key }).length > 0) {
    qc.invalidateQueries({ queryKey: p1Key });
  }
  return true;
}

export function applyProjectDeletedToCache(
  qc: QueryClient,
  wsId: string,
  payload: ProjectEventPayload,
): boolean {
  const projectId = payload?.project_id;
  const targetWsId = payload?.workspace_id || wsId;
  if (!targetWsId || !projectId) return false;

  // Self-initiated delete is awaiting server confirmation in `useDeleteProject`:
  // do not prematurely evict detail/list caches on the WS echo before HTTP settles.
  if (isProjectDeletePending(targetWsId, projectId)) {
    return true;
  }

  // Capture cached list before `markProjectDeleted` clears project caches so a
  // mounted Projects list stays populated (minus the deleted project) with zero
  // refetch whenever workspace access itself remains valid.
  const prevList = qc.getQueryData<ListProjectsResponse>(projectKeys.list(targetWsId));
  markProjectDeleted(qc, targetWsId, projectId);

  if (prevList && canAccessProject(targetWsId)) {
    const next = prevList.projects.filter((p) => p.id !== projectId);
    qc.setQueryData<ListProjectsResponse>(projectKeys.list(targetWsId), {
      ...prevList,
      projects: next,
      total: Math.max(0, prevList.total - (next.length !== prevList.projects.length ? 1 : 0)),
    });
  }
  return true;
}

// ---------------------------------------------------------------------------
// 13. autopilot:updated / autopilot:deleted
// ---------------------------------------------------------------------------

export interface AutopilotEventPayload {
  autopilot?: Autopilot;
  autopilot_id?: string;
  trigger?: AutopilotTrigger;
  trigger_id?: string;
}

function mergeAutopilotScalarFields(
  cached: Autopilot,
  incoming: Autopilot,
): Autopilot {
  return {
    ...cached,
    ...incoming,
    // Preserve list-only / detail-only derived fields when omitted from WS payload.
    ...(incoming.trigger_kinds === undefined && cached.trigger_kinds !== undefined
      ? { trigger_kinds: cached.trigger_kinds }
      : {}),
    ...(incoming.next_run_at === undefined && cached.next_run_at !== undefined
      ? { next_run_at: cached.next_run_at }
      : {}),
    ...(incoming.last_run_status === undefined && cached.last_run_status !== undefined
      ? { last_run_status: cached.last_run_status }
      : {}),
    ...(incoming.can_write === undefined && cached.can_write !== undefined
      ? { can_write: cached.can_write }
      : {}),
    ...(incoming.can_manage_access === undefined && cached.can_manage_access !== undefined
      ? { can_manage_access: cached.can_manage_access }
      : {}),
    ...((incoming.subscribers === undefined ||
      (incoming.subscribers.length === 0 &&
        incoming.pause_reason != null &&
        cached.subscribers !== undefined &&
        cached.subscribers.length > 0)) &&
    cached.subscribers !== undefined
      ? { subscribers: cached.subscribers }
      : {}),
  };
}

function syncAutopilotListTriggersFromDetail(
  qc: QueryClient,
  wsId: string,
  autopilotId: string,
  triggers: AutopilotTrigger[] | null,
): void {
  const listKey = autopilotKeys.list(wsId);
  const currentList = qc.getQueryData<ListAutopilotsResponse>(listKey);
  if (!currentList) return;
  if (!triggers) {
    qc.invalidateQueries({ queryKey: listKey });
    return;
  }
  const enabled = triggers.filter((t) => t.enabled);
  const triggerKinds = Array.from(new Set(enabled.map((t) => t.kind)));
  let nextRunAt: string | null = null;
  for (const t of enabled) {
    if (t.next_run_at && (nextRunAt === null || t.next_run_at < nextRunAt)) {
      nextRunAt = t.next_run_at;
    }
  }
  qc.setQueryData<ListAutopilotsResponse>(listKey, (old) => {
    if (!old) return old;
    const idx = old.autopilots.findIndex((a) => a.id === autopilotId);
    if (idx === -1) return old;
    const next = old.autopilots.slice();
    next[idx] = {
      ...old.autopilots[idx]!,
      trigger_kinds: triggerKinds,
      next_run_at: nextRunAt,
    };
    return { ...old, autopilots: next };
  });
}

export function applyAutopilotUpdatedToCache(
  qc: QueryClient,
  wsId: string,
  payload: AutopilotEventPayload,
): boolean {
  if (!wsId || !payload) return false;

  // Shape 1: full/scalar autopilot update (`{ autopilot }`).
  if (payload.autopilot?.id) {
    const incoming = payload.autopilot;
    qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list(wsId), (old) => {
      if (!old) return old;
      const idx = old.autopilots.findIndex((a) => a.id === incoming.id);
      if (idx === -1) return old;
      const next = old.autopilots.slice();
      next[idx] = mergeAutopilotScalarFields(old.autopilots[idx]!, incoming);
      return { ...old, autopilots: next };
    });

    qc.setQueryData<GetAutopilotResponse>(
      autopilotKeys.detail(wsId, incoming.id),
      (old) =>
        old
          ? {
              ...old,
              autopilot: mergeAutopilotScalarFields(old.autopilot, incoming),
            }
          : old,
    );
    return true;
  }

  // Shape 2: trigger created/updated/rotated (`{ autopilot_id, trigger }`).
  if (payload.autopilot_id && payload.trigger?.id) {
    const autopilotId = payload.autopilot_id;
    const trigger = payload.trigger;
    let updatedTriggers: AutopilotTrigger[] | null = null;
    qc.setQueryData<GetAutopilotResponse>(
      autopilotKeys.detail(wsId, autopilotId),
      (old) => {
        if (!old) return old;
        const idx = old.triggers.findIndex((t) => t.id === trigger.id);
        const nextTriggers =
          idx !== -1
            ? old.triggers.map((t, i) => (i === idx ? trigger : t))
            : [...old.triggers, trigger];
        updatedTriggers = nextTriggers;
        return { ...old, triggers: nextTriggers };
      },
    );
    syncAutopilotListTriggersFromDetail(qc, wsId, autopilotId, updatedTriggers);
    return true;
  }

  // Shape 3: trigger deleted (`{ autopilot_id, trigger_id }`).
  if (payload.autopilot_id && payload.trigger_id) {
    const autopilotId = payload.autopilot_id;
    const triggerId = payload.trigger_id;
    let updatedTriggers: AutopilotTrigger[] | null = null;
    qc.setQueryData<GetAutopilotResponse>(
      autopilotKeys.detail(wsId, autopilotId),
      (old) => {
        if (!old) return old;
        const nextTriggers = old.triggers.filter((t) => t.id !== triggerId);
        updatedTriggers = nextTriggers;
        return nextTriggers.length === old.triggers.length
          ? old
          : { ...old, triggers: nextTriggers };
      },
    );
    syncAutopilotListTriggersFromDetail(qc, wsId, autopilotId, updatedTriggers);
    return true;
  }

  // Shape 4: collaborator grant/revoke (`{ autopilot_id }`).
  if (payload.autopilot_id) {
    qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, payload.autopilot_id) });
    qc.invalidateQueries({ queryKey: autopilotKeys.list(wsId) });
    return true;
  }

  qc.invalidateQueries({ queryKey: autopilotKeys.all(wsId) });
  return false;
}

export function applyAutopilotDeletedToCache(
  qc: QueryClient,
  wsId: string,
  payload: AutopilotEventPayload,
): boolean {
  if (!wsId) return false;
  const autopilotId = payload?.autopilot_id;
  if (!autopilotId) {
    qc.invalidateQueries({ queryKey: autopilotKeys.all(wsId) });
    return false;
  }

  qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list(wsId), (old) => {
    if (!old) return old;
    const next = old.autopilots.filter((a) => a.id !== autopilotId);
    if (next.length === old.autopilots.length) return old;
    return {
      ...old,
      autopilots: next,
      total: Math.max(0, old.total - 1),
    };
  });
  qc.removeQueries({ queryKey: autopilotKeys.detail(wsId, autopilotId) });
  return true;
}
