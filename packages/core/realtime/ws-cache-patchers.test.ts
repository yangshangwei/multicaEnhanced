// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import {
  beginProjectDelete,
  clearProtectedProjectContent,
  resetProjectAccessSession,
  useProjectAccessStore,
} from "../projects/access";
import { projectP1Keys } from "../projects/p1-queries";
import { projectKeys } from "../projects/queries";
import { propertyKeys } from "../properties/queries";
import { workspaceKeys } from "../workspace/queries";
import type {
  Agent,
  AgentTask,
  Autopilot,
  AutopilotTrigger,
  ChatSession,
  GetAutopilotResponse,
  IssueExecutionSummary,
  IssueProperty,
  IssueReaction,
  IssueSubscriber,
  Label,
  ListAutopilotsResponse,
  ListLabelsResponse,
  ListProjectsResponse,
  ListPropertiesResponse,
  MemberWithUser,
  PinnedItem,
  Project,
  SkillSummary,
} from "../types";
import {
  applyAgentStatusToCache,
  applyAutopilotDeletedToCache,
  applyAutopilotUpdatedToCache,
  applyChatSessionReadToCache,
  applyIssueReactionAddedToCache,
  applyIssueReactionRemovedToCache,
  applyLabelCreatedToCache,
  applyLabelDeletedToCache,
  applyLabelUpdatedToCache,
  applyMemberUpdatedToCache,
  applyNonTerminalTaskLifecycleToCache,
  applyOtherMemberRemovedToCache,
  applyPinCreatedToCache,
  applyPinDeletedToCache,
  applyPinReorderedToCache,
  applyProjectCreatedToCache,
  applyProjectDeletedToCache,
  applyProjectUpdatedToCache,
  applyPropertyChangedToCache,
  applySkillCreatedOrUpdatedToCache,
  applySkillDeletedToCache,
  applySubscriberRemovedToCache,
  applyTaskProgressToCache,
} from "./ws-cache-patchers";

const WS_ID = "ws-1";
const USER_ID = "user-1";

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "agent-1",
    workspace_id: WS_ID,
    runtime_id: "rt-1",
    name: "Claude",
    description: "Coding agent",
    instructions: "Secret owner prompt instructions",
    avatar_url: null,
    runtime_mode: "local",
    runtime_config: { gateway: { token: "real-secret-token" } },
    custom_args: ["--strict"],
    mcp_config: { servers: { private: { command: "mcp-secret", env: { API_KEY: "sk-live" } } } },
    mcp_config_redacted: false,
    composio_toolkit_allowlist: ["github", "linear"],
    composio_toolkit_allowlist_redacted: false,
    visibility: "workspace",
    permission_mode: "public_to",
    invocation_targets: [{ target_type: "workspace", target_id: null }],
    status: "idle",
    max_concurrent_tasks: 2,
    model: "claude-opus",
    owner_id: USER_ID,
    skills: [{ id: "sk-1", name: "Review", description: "Code review", enabled: true }],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-1",
    agent_id: "agent-1",
    runtime_id: "rt-1",
    issue_id: "issue-1",
    status: "dispatched",
    priority: 0,
    dispatched_at: "2026-01-01T00:00:00Z",
    started_at: null,
    completed_at: null,
    result: null,
    error: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeSummary(overrides: Partial<IssueExecutionSummary> = {}): IssueExecutionSummary {
  return {
    issue_id: "issue-1",
    mode: "single",
    status: "dispatched",
    attention: "none",
    total_duration_ms: 0,
    stage_index: 0,
    stage_total: 4,
    ...overrides,
  };
}

describe("ws-cache-patchers", () => {
  let qc: QueryClient;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    resetProjectAccessSession(qc);
    qc.clear();
    vi.restoreAllMocks();
  });

  describe("task:progress and non-terminal task lifecycle", () => {
    it("patches snapshot and execution summary on task:progress with zero invalidations", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      qc.setQueryData<AgentTask[]>(agentTaskSnapshotKeys.list(WS_ID), [makeTask()]);
      qc.setQueryData<IssueExecutionSummary[]>(issueExecutionSummaryKeys.list(WS_ID), [makeSummary()]);

      applyTaskProgressToCache(qc, WS_ID, {
        task_id: "task-1",
        summary: "Running unit tests",
        step: 2,
        total: 4,
        updated_at: "2026-01-01T00:05:00Z",
      });

      expect(invalidateSpy).not.toHaveBeenCalled();
      const tasks = qc.getQueryData<AgentTask[]>(agentTaskSnapshotKeys.list(WS_ID))!;
      expect(tasks[0]!.status).toBe("running");
      expect(tasks[0]!.started_at).toBe("2026-01-01T00:05:00Z");

      const summaries = qc.getQueryData<IssueExecutionSummary[]>(issueExecutionSummaryKeys.list(WS_ID))!;
      expect(summaries[0]).toMatchObject({
        status: "running",
        current_action: "Running unit tests",
        stage_index: 2,
        stage_total: 4,
        last_activity_at: "2026-01-01T00:05:00Z",
      });
    });

    it("patches non-terminal lifecycle transitions without invalidating 30d histograms or table", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      qc.setQueryData<AgentTask[]>(agentTaskSnapshotKeys.list(WS_ID), []);
      qc.setQueryData<IssueExecutionSummary[]>(issueExecutionSummaryKeys.list(WS_ID), [makeSummary({ status: "queued" })]);

      applyNonTerminalTaskLifecycleToCache(qc, WS_ID, "queued", {
        task_id: "task-2",
        agent_id: "agent-1",
        issue_id: "issue-1",
      });
      expect(qc.getQueryData<AgentTask[]>(agentTaskSnapshotKeys.list(WS_ID))?.[0]?.status).toBe("queued");

      applyNonTerminalTaskLifecycleToCache(qc, WS_ID, "waiting_local_directory", {
        task_id: "task-2",
        agent_id: "agent-1",
        issue_id: "issue-1",
      });
      expect(qc.getQueryData<AgentTask[]>(agentTaskSnapshotKeys.list(WS_ID))?.[0]?.status).toBe("waiting_local_directory");
      expect(qc.getQueryData<IssueExecutionSummary[]>(issueExecutionSummaryKeys.list(WS_ID))?.[0]?.attention).toBe("waiting_directory");

      applyNonTerminalTaskLifecycleToCache(qc, WS_ID, "running", {
        task_id: "task-2",
        agent_id: "agent-1",
        issue_id: "issue-1",
      });
      expect(qc.getQueryData<AgentTask[]>(agentTaskSnapshotKeys.list(WS_ID))?.[0]?.status).toBe("running");
      expect(qc.getQueryData<IssueExecutionSummary[]>(issueExecutionSummaryKeys.list(WS_ID))?.[0]?.attention).toBe("none");
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe("agent:status (redaction-safe partial merge)", () => {
    it("SECURITY: preserves cached owner mcp_config, composio_toolkit_allowlist, instructions, and skills when WS broadcast is redacted", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const ownerAgent = makeAgent({ status: "idle" });
      qc.setQueryData<Agent[]>(workspaceKeys.agents(WS_ID), [ownerAgent]);
      qc.setQueryData<Agent>(workspaceKeys.agent(WS_ID, "agent-1"), ownerAgent);

      // Simulate `broadcastAgentResponse` + `agentToMap` redacted wire payload.
      applyAgentStatusToCache(qc, WS_ID, {
        agent: {
          id: "agent-1",
          status: "working",
          updated_at: "2026-01-02T00:00:00Z",
          mcp_config: null,
          mcp_config_redacted: true,
          composio_toolkit_allowlist: undefined,
          composio_toolkit_allowlist_redacted: true,
          instructions: "",
          runtime_config: { gateway: { token: "***" } },
          custom_args: [],
          // `agentToMap` omits `permission_mode` and hardcodes `skills: []`.
          skills: [],
        },
      });

      const listAgent = qc.getQueryData<Agent[]>(workspaceKeys.agents(WS_ID))![0]!;
      const detailAgent = qc.getQueryData<Agent>(workspaceKeys.agent(WS_ID, "agent-1"))!;

      for (const updated of [listAgent, detailAgent]) {
        expect(updated.status).toBe("working");
        expect(updated.updated_at).toBe("2026-01-02T00:00:00Z");
        // Owner-only / redacted fields MUST stay intact!
        expect(updated.mcp_config).toEqual(ownerAgent.mcp_config);
        expect(updated.mcp_config_redacted).toBe(false);
        expect(updated.composio_toolkit_allowlist).toEqual(["github", "linear"]);
        expect(updated.composio_toolkit_allowlist_redacted).toBe(false);
        expect(updated.instructions).toBe("Secret owner prompt instructions");
        expect(updated.runtime_config).toEqual({ gateway: { token: "real-secret-token" } });
        expect(updated.custom_args).toEqual(["--strict"]);
        expect(updated.skills).toEqual(ownerAgent.skills);
      }

      // Status actually changed (idle -> working), so working-agents + squad member-status invalidate,
      // while workspaceKeys.agents(wsId) itself is NOT invalidated.
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: workspaceKeys.agents(WS_ID) });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: workspaceWorkingAgentsKeys.all(WS_ID) });
    });

    it("skips working-agents and squad status invalidation on no-op status or {agent_id, skills} updates", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const ownerAgent = makeAgent({ status: "idle" });
      qc.setQueryData<Agent[]>(workspaceKeys.agents(WS_ID), [ownerAgent]);

      // Same status -> no working-agents invalidation.
      applyAgentStatusToCache(qc, WS_ID, {
        agent: { id: "agent-1", status: "idle", name: "Claude v2" },
      });
      expect(qc.getQueryData<Agent[]>(workspaceKeys.agents(WS_ID))![0]!.name).toBe("Claude v2");
      expect(invalidateSpy).not.toHaveBeenCalled();

      // `{ agent_id, skills }` wire shape from `handler/skill.go:2916`.
      applyAgentStatusToCache(qc, WS_ID, {
        agent_id: "agent-1",
        skills: [{ id: "sk-2", name: "Deploy", description: "Ship it", enabled: true }],
      });
      const afterSkills = qc.getQueryData<Agent[]>(workspaceKeys.agents(WS_ID))![0]!;
      expect(afterSkills.skills).toEqual([
        { id: "sk-2", name: "Deploy", description: "Ship it", enabled: true },
      ]);
      expect(afterSkills.mcp_config).toEqual(ownerAgent.mcp_config);
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("falls back to invalidating agents list if agent is missing from warm cache", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      qc.setQueryData<Agent[]>(workspaceKeys.agents(WS_ID), [makeAgent({ id: "agent-1" })]);

      applyAgentStatusToCache(qc, WS_ID, {
        agent: { id: "agent-new", status: "idle" },
      });

      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: workspaceKeys.agents(WS_ID) });
    });
  });

  describe("chat:session_read", () => {
    it("patches unread_count and has_unread in place and falls back when missing", () => {
      const session: ChatSession = {
        id: "s1",
        workspace_id: WS_ID,
        agent_id: "agent-1",
        creator_id: USER_ID,
        title: "Chat",
        status: "active",
        has_unread: true,
        unread_count: 5,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      };
      qc.setQueryData<ChatSession[]>(chatKeys.sessions(WS_ID), [session]);

      expect(applyChatSessionReadToCache(qc, WS_ID, { chat_session_id: "s1" })).toBe(true);
      expect(qc.getQueryData<ChatSession[]>(chatKeys.sessions(WS_ID))![0]).toMatchObject({
        unread_count: 0,
        has_unread: false,
      });

      expect(applyChatSessionReadToCache(qc, WS_ID, { chat_session_id: "missing" })).toBe(false);
    });
  });

  describe("issue_reaction:added/removed and subscriber:removed", () => {
    it("patches reactions and subscribers in place with deduping and zero invalidations", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const rKey = issueKeys.reactions("issue-1", WS_ID);
      const sKey = issueKeys.subscribers("issue-1", WS_ID);
      qc.setQueryData<IssueReaction[]>(rKey, []);
      qc.setQueryData<IssueSubscriber[]>(sKey, [
        { issue_id: "issue-1", user_type: "member", user_id: "u1", reason: "manual", created_at: "2026-01-01T00:00:00Z" },
        { issue_id: "issue-1", user_type: "agent", user_id: "a1", reason: "assignee", created_at: "2026-01-01T00:00:00Z" },
      ]);

      const reaction: IssueReaction = {
        id: "rx-1",
        issue_id: "issue-1",
        actor_type: "member",
        actor_id: "u1",
        emoji: "👍",
        created_at: "2026-01-01T00:00:00Z",
      };
      applyIssueReactionAddedToCache(qc, { issue_id: "issue-1", reaction });
      // Duplicate add is a no-op.
      applyIssueReactionAddedToCache(qc, { issue_id: "issue-1", reaction });
      expect(qc.getQueryData<IssueReaction[]>(rKey)).toHaveLength(1);

      applyIssueReactionRemovedToCache(qc, {
        issue_id: "issue-1",
        emoji: "👍",
        actor_type: "member",
        actor_id: "u1",
      });
      expect(qc.getQueryData<IssueReaction[]>(rKey)).toEqual([]);

      applySubscriberRemovedToCache(qc, {
        issue_id: "issue-1",
        user_type: "member",
        user_id: "u1",
      });
      expect(qc.getQueryData<IssueSubscriber[]>(sKey)?.map((s) => s.user_id)).toEqual(["a1"]);
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe("member:updated / member:removed / skill:* / pin:*", () => {
    it("patches members and skills in place", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const m1: MemberWithUser = {
        id: "m1",
        workspace_id: WS_ID,
        user_id: "u2",
        role: "member",
        created_at: "2026-01-01T00:00:00Z",
        name: "Alice",
        email: "alice@example.com",
        avatar_url: null,
      };
      qc.setQueryData<MemberWithUser[]>(workspaceKeys.members(WS_ID), [m1]);
      applyMemberUpdatedToCache(qc, WS_ID, { member: { ...m1, role: "admin" } });
      expect(qc.getQueryData<MemberWithUser[]>(workspaceKeys.members(WS_ID))![0]!.role).toBe("admin");

      applyOtherMemberRemovedToCache(qc, WS_ID, { member_id: "m1", user_id: "u2", workspace_id: WS_ID });
      expect(qc.getQueryData<MemberWithUser[]>(workspaceKeys.members(WS_ID))).toEqual([]);

      const sk1: SkillSummary = {
        id: "sk-1",
        workspace_id: WS_ID,
        name: "Lint",
        description: "Run linter",
        config: {},
        created_by: USER_ID,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        labels: [{ id: "lb-1", workspace_id: WS_ID, name: "qa", color: "#111111", created_at: "", updated_at: "" }],
      };
      qc.setQueryData<SkillSummary[]>(workspaceKeys.skills(WS_ID), [sk1]);
      applySkillCreatedOrUpdatedToCache(qc, WS_ID, {
        skill: { ...sk1, name: "Lint v2", labels: undefined, content: "ignored body", files: [] },
      });
      const updatedSkill = qc.getQueryData<SkillSummary[]>(workspaceKeys.skills(WS_ID))![0]!;
      expect(updatedSkill.name).toBe("Lint v2");
      expect(updatedSkill.labels).toEqual(sk1.labels);
      expect("content" in updatedSkill).toBe(false);

      applySkillDeletedToCache(qc, WS_ID, { skill_id: "sk-1" });
      expect(qc.getQueryData<SkillSummary[]>(workspaceKeys.skills(WS_ID))).toEqual([]);
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("patches pins in place and ignores other users' pin events", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const p1: PinnedItem = {
        id: "pin-1",
        workspace_id: WS_ID,
        user_id: USER_ID,
        item_type: "issue",
        item_id: "issue-1",
        position: 0,
        created_at: "2026-01-01T00:00:00Z",
      };
      const p2: PinnedItem = {
        id: "pin-2",
        workspace_id: WS_ID,
        user_id: USER_ID,
        item_type: "project",
        item_id: "proj-1",
        position: 1,
        created_at: "2026-01-01T00:00:00Z",
      };
      qc.setQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID), [p1]);

      // Ignore another user's pin create/delete.
      applyPinCreatedToCache(qc, WS_ID, USER_ID, { pin: { ...p2, user_id: "other-user" } }, "other-user");
      expect(qc.getQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID))).toHaveLength(1);
      applyPinDeletedToCache(qc, WS_ID, USER_ID, { item_type: "issue", item_id: "issue-1" }, "other-user");
      expect(qc.getQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID))).toHaveLength(1);

      // Own pin create, reorder, delete.
      applyPinCreatedToCache(qc, WS_ID, USER_ID, { pin: p2 }, USER_ID);
      expect(qc.getQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID))?.map((p) => p.id)).toEqual(["pin-1", "pin-2"]);

      applyPinReorderedToCache(
        qc,
        WS_ID,
        USER_ID,
        { items: [{ id: "pin-2", position: 0 }, { id: "pin-1", position: 1 }] },
        USER_ID,
      );
      expect(qc.getQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID))?.map((p) => p.id)).toEqual(["pin-2", "pin-1"]);

      applyPinDeletedToCache(qc, WS_ID, USER_ID, { item_type: "issue", item_id: "issue-1" }, USER_ID);
      expect(qc.getQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID))?.map((p) => p.id)).toEqual(["pin-2"]);
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe("label:* resource_type-scoped patching", () => {
    it("patches label list and scopes downstream invalidation strictly by resource_type", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const skillLabel: Label = {
        id: "lbl-1",
        workspace_id: WS_ID,
        resource_type: "skill",
        name: "frontend",
        color: "#3b82f6",
        usage_count: 3,
        created_at: "",
        updated_at: "",
      };
      qc.setQueryData<ListLabelsResponse>(labelKeys.list(WS_ID, "skill"), { labels: [], total: 0 });

      applyLabelCreatedToCache(qc, WS_ID, { label: skillLabel });
      expect(qc.getQueryData<ListLabelsResponse>(labelKeys.list(WS_ID, "skill"))?.labels).toEqual([skillLabel]);
      // Creating a brand new label requires zero downstream invalidations.
      expect(invalidateSpy).not.toHaveBeenCalled();

      applyLabelUpdatedToCache(qc, WS_ID, { label: { ...skillLabel, name: "ui", usage_count: undefined } });
      expect(qc.getQueryData<ListLabelsResponse>(labelKeys.list(WS_ID, "skill"))?.labels[0]).toMatchObject({
        name: "ui",
        usage_count: 3,
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: workspaceKeys.skills(WS_ID) });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: issueKeys.all(WS_ID) });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: workspaceKeys.agents(WS_ID) });

      invalidateSpy.mockClear();
      // Delete without resource_type infers "skill" from the cached list!
      applyLabelDeletedToCache(qc, WS_ID, { label_id: "lbl-1" });
      expect(qc.getQueryData<ListLabelsResponse>(labelKeys.list(WS_ID, "skill"))?.labels).toEqual([]);
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: workspaceKeys.skills(WS_ID) });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: issueKeys.all(WS_ID) });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: workspaceKeys.agents(WS_ID) });
    });
  });

  describe("property:* / project:* / autopilot:*", () => {
    it("patches property lists while preserving usage_count and invalidating Table", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const prop: IssueProperty = {
        id: "prop-1",
        workspace_id: WS_ID,
        name: "Region",
        type: "select",
        config: { options: [] },
        position: 0,
        archived: false,
        usage_count: 7,
        created_at: "",
        updated_at: "",
      };
      qc.setQueryData<ListPropertiesResponse>(propertyKeys.list(WS_ID, false), { properties: [prop], total: 1 });
      qc.setQueryData<ListPropertiesResponse>(propertyKeys.list(WS_ID, true), { properties: [prop], total: 1 });

      applyPropertyChangedToCache(qc, WS_ID, "property:updated", {
        property: { ...prop, name: "Geo", usage_count: 0 },
      });
      expect(qc.getQueryData<ListPropertiesResponse>(propertyKeys.list(WS_ID, false))?.properties[0]).toMatchObject({
        name: "Geo",
        usage_count: 7,
      });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: propertyKeys.all(WS_ID) });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: issueKeys.tableAll(WS_ID) });

      // Archiving removes from active list while keeping in includeArchived=true list.
      applyPropertyChangedToCache(qc, WS_ID, "property:updated", {
        property: { ...prop, archived: true },
      });
      expect(qc.getQueryData<ListPropertiesResponse>(propertyKeys.list(WS_ID, false))?.properties).toEqual([]);
      expect(qc.getQueryData<ListPropertiesResponse>(propertyKeys.list(WS_ID, true))?.properties[0]?.archived).toBe(true);
    });

    it("patches project create/update/delete while respecting project access boundaries", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const p1 = { id: "proj-1", workspace_id: WS_ID, title: "Alpha" } as Project;
      qc.setQueryData<ListProjectsResponse>(projectKeys.list(WS_ID), { projects: [], total: 0 });

      applyProjectCreatedToCache(qc, WS_ID, { project: p1 });
      expect(qc.getQueryData<ListProjectsResponse>(projectKeys.list(WS_ID))?.projects).toEqual([p1]);

      qc.setQueryData<Project>(projectKeys.detail(WS_ID, "proj-1"), p1);
      applyProjectUpdatedToCache(qc, WS_ID, { project: { ...p1, title: "Alpha v2" } });
      expect(qc.getQueryData<Project>(projectKeys.detail(WS_ID, "proj-1"))?.title).toBe("Alpha v2");
      expect(qc.getQueryData<ListProjectsResponse>(projectKeys.list(WS_ID))?.projects[0]?.title).toBe("Alpha v2");

      // Revoked workspace must not accept WS project injections.
      clearProtectedProjectContent(qc, WS_ID);
      qc.setQueryData<ListProjectsResponse>(projectKeys.list(WS_ID), { projects: [], total: 0 });
      applyProjectCreatedToCache(qc, WS_ID, { project: { ...p1, id: "proj-2", title: "Secret" } });
      expect(qc.getQueryData<ListProjectsResponse>(projectKeys.list(WS_ID))?.projects).toEqual([]);

      // Reset access & verify delete removes from list/detail and marks deleted.
      useProjectAccessStore.setState({ denied: {}, epochs: {}, deleted: {} });
      qc.setQueryData<ListProjectsResponse>(projectKeys.list(WS_ID), { projects: [p1], total: 1 });
      qc.setQueryData<Project>(projectKeys.detail(WS_ID, "proj-1"), p1);
      applyProjectDeletedToCache(qc, WS_ID, { project_id: "proj-1", workspace_id: WS_ID });
      expect(qc.getQueryData<Project>(projectKeys.detail(WS_ID, "proj-1"))).toBeUndefined();
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("patches autopilot scalar fields, triggers, and deletion while preserving list-only derived fields", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const ap: Autopilot = {
        id: "ap-1",
        workspace_id: WS_ID,
        title: "Daily Digest",
        description: "Prompt",
        assignee_type: "agent",
        assignee_id: "agent-1",
        status: "active",
        execution_mode: "run_only",
        issue_title_template: null,
        created_by_type: "member",
        created_by_id: USER_ID,
        last_run_at: null,
        created_at: "",
        updated_at: "",
        trigger_kinds: ["schedule"],
        next_run_at: "2026-01-02T09:00:00Z",
        last_run_status: "completed",
        can_write: true,
      };
      const trig: AutopilotTrigger = {
        id: "tr-1",
        autopilot_id: "ap-1",
        kind: "schedule",
        enabled: true,
        cron_expression: "0 9 * * *",
        timezone: "UTC",
        next_run_at: "2026-01-02T09:00:00Z",
        webhook_token: null,
        label: "Morning",
        last_fired_at: null,
        created_at: "",
        updated_at: "",
      };
      qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list(WS_ID), { autopilots: [ap], total: 1 });
      qc.setQueryData<GetAutopilotResponse>(autopilotKeys.detail(WS_ID, "ap-1"), { autopilot: ap, triggers: [trig] });

      // Update omitting list-only derived fields preserves them!
      const { trigger_kinds: _tk, next_run_at: _nr, last_run_status: _lr, can_write: _cw, ...wireAp } = ap;
      applyAutopilotUpdatedToCache(qc, WS_ID, {
        autopilot: { ...wireAp, title: "Daily Digest v2", status: "paused" },
      });
      const listAp = qc.getQueryData<ListAutopilotsResponse>(autopilotKeys.list(WS_ID))!.autopilots[0]!;
      expect(listAp.title).toBe("Daily Digest v2");
      expect(listAp.status).toBe("paused");
      expect(listAp.trigger_kinds).toEqual(["schedule"]);
      expect(listAp.next_run_at).toBe("2026-01-02T09:00:00Z");
      expect(listAp.last_run_status).toBe("completed");
      expect(listAp.can_write).toBe(true);

      // Trigger update patches detail triggers & syncs list derived fields.
      applyAutopilotUpdatedToCache(qc, WS_ID, {
        autopilot_id: "ap-1",
        trigger: { ...trig, enabled: false },
      });
      expect(qc.getQueryData<GetAutopilotResponse>(autopilotKeys.detail(WS_ID, "ap-1"))?.triggers[0]?.enabled).toBe(false);
      expect(qc.getQueryData<ListAutopilotsResponse>(autopilotKeys.list(WS_ID))?.autopilots[0]?.trigger_kinds).toEqual([]);

      // Delete removes from list and detail.
      applyAutopilotDeletedToCache(qc, WS_ID, { autopilot_id: "ap-1" });
      expect(qc.getQueryData<ListAutopilotsResponse>(autopilotKeys.list(WS_ID))?.autopilots).toEqual([]);
      expect(qc.getQueryData<GetAutopilotResponse>(autopilotKeys.detail(WS_ID, "ap-1"))).toBeUndefined();
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("preserves agent skills on runtime-unbind broadcasts carrying permission_mode + empty skills", () => {
      const ownerAgent = makeAgent({ status: "idle", runtime_bound: true });
      qc.setQueryData<Agent[]>(workspaceKeys.agents(WS_ID), [ownerAgent]);
      qc.setQueryData<Agent>(workspaceKeys.agent(WS_ID, "agent-1"), ownerAgent);

      const res = applyAgentStatusToCache(qc, WS_ID, {
        agent: {
          id: "agent-1",
          permission_mode: "public_to",
          runtime_bound: false,
          skills: [],
        },
      });

      expect(res.statusChanged).toBe(true);
      expect(qc.getQueryData<Agent[]>(workspaceKeys.agents(WS_ID))?.[0]?.skills).toEqual(ownerAgent.skills);
      expect(qc.getQueryData<Agent>(workspaceKeys.agent(WS_ID, "agent-1"))?.skills).toEqual(ownerAgent.skills);
      expect(qc.getQueryData<Agent>(workspaceKeys.agent(WS_ID, "agent-1"))?.runtime_bound).toBe(false);
    });

    it("does not mutate pins on unattributed pin:deleted / pin:reordered events", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const p1: PinnedItem = {
        id: "pin-1",
        workspace_id: WS_ID,
        user_id: USER_ID,
        item_type: "issue",
        item_id: "issue-1",
        position: 0,
        created_at: "2026-01-01T00:00:00Z",
      };
      qc.setQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID), [p1]);

      expect(applyPinDeletedToCache(qc, WS_ID, USER_ID, { item_type: "issue", item_id: "issue-1" })).toBe(false);
      expect(qc.getQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID))).toEqual([p1]);
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: pinKeys.all(WS_ID, USER_ID) });

      invalidateSpy.mockClear();
      expect(applyPinReorderedToCache(qc, WS_ID, USER_ID, { items: [{ id: "pin-1", position: 5 }] })).toBe(false);
      expect(qc.getQueryData<PinnedItem[]>(pinKeys.list(WS_ID, USER_ID))?.[0]?.position).toBe(0);
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: pinKeys.all(WS_ID, USER_ID) });
    });

    it("defers project:deleted eviction while self-initiated delete is pending, and updates list + P1 overview otherwise", () => {
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const p1 = { id: "proj-1", workspace_id: WS_ID, title: "Alpha" } as Project;
      const p2 = { id: "proj-2", workspace_id: WS_ID, title: "Beta" } as Project;
      qc.setQueryData<ListProjectsResponse>(projectKeys.list(WS_ID), { projects: [p1, p2], total: 2 });
      qc.setQueryData<Project>(projectKeys.detail(WS_ID, "proj-1"), p1);
      qc.setQueryData(projectP1Keys.overview(WS_ID, "proj-1"), { digest: "v1" });

      // project:updated refreshes only this project's P1 slice when cached.
      applyProjectUpdatedToCache(qc, WS_ID, { project: { ...p1, title: "Alpha v2" } });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: projectP1Keys.all(WS_ID, "proj-1") });
      expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: projectKeys.all(WS_ID) });
      invalidateSpy.mockClear();

      // Self-initiated pending delete must not evict caches prematurely on WS echo.
      const finishDelete = beginProjectDelete(WS_ID, "proj-1");
      try {
        applyProjectDeletedToCache(qc, WS_ID, { project_id: "proj-1", workspace_id: WS_ID });
        expect(qc.getQueryData<Project>(projectKeys.detail(WS_ID, "proj-1"))?.title).toBe("Alpha v2");
        expect(qc.getQueryData<ListProjectsResponse>(projectKeys.list(WS_ID))?.projects).toHaveLength(2);
      } finally {
        finishDelete();
      }

      // Remote delete marks deleted and keeps remaining projects in cached list.
      applyProjectDeletedToCache(qc, WS_ID, { project_id: "proj-1", workspace_id: WS_ID });
      expect(qc.getQueryData<Project>(projectKeys.detail(WS_ID, "proj-1"))).toBeUndefined();
      expect(qc.getQueryData<ListProjectsResponse>(projectKeys.list(WS_ID))).toEqual({
        projects: [p2],
        total: 1,
      });
    });
  });
});
