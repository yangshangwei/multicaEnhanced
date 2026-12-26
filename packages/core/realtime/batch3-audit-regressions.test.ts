// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentTaskSnapshotKeys,
  issueExecutionSummaryKeys,
  workspaceWorkingAgentsKeys,
} from "../agents/queries";
import { shouldDropException } from "../analytics/exception-dedupe";
import { autopilotKeys } from "../autopilots/queries";
import {
  contiguousTaskMessageSinceSeq,
  unionTaskMessagesBySeq,
} from "../chat/queries";
import type { CollaborationScope } from "../collaboration/access";
import { invalidateSourceIssueViews } from "../collaboration/invalidation";
import { personalWorkKeys } from "../collaboration/personal-work";
import { issueKeys } from "../issues/queries";
import {
  isRecentLocalKnowledgeEcho,
  markLocalKnowledgeMutation,
  useKnowledgeViewStore,
} from "../knowledge";
import { labelKeys } from "../labels/queries";
import { clearClientSessionData } from "../platform/session-cleanup";
import {
  canAccessProject,
  clearProtectedProjectContent,
  clearWorkspaceAccessDenial,
  projectAccessEpoch,
  resetProjectAccessSession,
} from "../projects/access";
import { propertyKeys } from "../properties/queries";
import type {
  Autopilot,
  GetAutopilotResponse,
  ListAutopilotsResponse,
  SkillSummary,
  StorageAdapter,
  TaskMessagePayload,
} from "../types";
import { workspaceKeys } from "../workspace/queries";
import {
  applyAutopilotUpdatedToCache,
  applyLabelCreatedToCache,
  applyNonTerminalTaskLifecycleToCache,
  applyPropertyChangedToCache,
  applySkillCreatedOrUpdatedToCache,
  applySkillDeletedToCache,
} from "./ws-cache-patchers";

const WS_A = "ws-a";
const WS_B = "ws-b";

describe("Batch 3 core realtime, access, cleanup, and cache regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Item 16: applyNonTerminalTaskLifecycleToCache refreshes active projections and missing execution summaries", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    qc.setQueryData(issueKeys.tasks("issue-1"), []);
    qc.setQueryData(issueExecutionSummaryKeys.list(WS_A), []);
    qc.setQueryData(workspaceWorkingAgentsKeys.list(WS_A), []);
    qc.setQueryData(issueKeys.commentTriggerPreview("issue-1"), []);
    qc.setQueryData(workspaceKeys.squadMemberStatus(WS_A, "sq-1"), []);

    applyNonTerminalTaskLifecycleToCache(qc, WS_A, "running", {
      task_id: "task-1",
      issue_id: "issue-1",
      agent_id: "agent-1",
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: issueKeys.tasks("issue-1") });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: issueExecutionSummaryKeys.list(WS_A) });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: workspaceWorkingAgentsKeys.all(WS_A) });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: issueKeys.commentTriggerPreviewAll() });
    expect(qc.getQueryState(workspaceKeys.squadMemberStatus(WS_A, "sq-1"))?.isInvalidated).toBe(true);
  });

  it("Item 18: contiguousTaskMessageSinceSeq returns cursor only for gap-free 1..N persisted sequences", () => {
    const mk = (seq: number, streaming = false): TaskMessagePayload => ({
      task_id: "t-1",
      issue_id: "i-1",
      seq,
      type: "text",
      content: `m${seq}`,
      ...(streaming ? { _streaming: true as const } : {}),
    });

    expect(contiguousTaskMessageSinceSeq([])).toBeUndefined();
    expect(contiguousTaskMessageSinceSeq([mk(1), mk(2), mk(3)])).toBe(3);
    // Disconnect hole (missing seq 3) must force a full backfill (undefined).
    expect(contiguousTaskMessageSinceSeq([mk(1), mk(2), mk(4)])).toBeUndefined();
    // Missing initial seq 1 must force a full backfill.
    expect(contiguousTaskMessageSinceSeq([mk(2), mk(3)])).toBeUndefined();
    // Streaming drafts do not advance the persisted cursor.
    expect(contiguousTaskMessageSinceSeq([mk(1), mk(2), mk(3, true)])).toBe(2);
    expect(contiguousTaskMessageSinceSeq([mk(1, true)])).toBeUndefined();
  });

  it("Item 19: clearWorkspaceAccessDenial restores access and increments epoch on workspace re-entry", () => {
    const qc = new QueryClient();
    resetProjectAccessSession(qc);
    clearProtectedProjectContent(qc, WS_A);
    clearProtectedProjectContent(qc, WS_B);

    expect(canAccessProject(WS_A)).toBe(false);
    expect(canAccessProject(WS_B)).toBe(false);
    const epochBefore = projectAccessEpoch(WS_A);

    clearWorkspaceAccessDenial(WS_A);

    expect(canAccessProject(WS_A)).toBe(true);
    expect(canAccessProject(WS_B)).toBe(false);
    expect(projectAccessEpoch(WS_A)).not.toBe(epochBefore);
    resetProjectAccessSession(qc);
  });

  it("Item 21: skill patchers refresh/remove detail query and unionTaskMessagesBySeq clears seq:0 retry status", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const removeSpy = vi.spyOn(qc, "removeQueries");
    qc.setQueryData<SkillSummary[]>(workspaceKeys.skills(WS_A), []);
    qc.setQueryData([...workspaceKeys.skills(WS_A), "sk-1"], { id: "sk-1", name: "Old" });

    applySkillCreatedOrUpdatedToCache(qc, WS_A, {
      skill: {
        id: "sk-1",
        workspace_id: WS_A,
        name: "Deploy",
        description: "desc",
      } as SkillSummary,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: [...workspaceKeys.skills(WS_A), "sk-1"],
    });

    applySkillDeletedToCache(qc, WS_A, { skill_id: "sk-1" });
    expect(removeSpy).toHaveBeenCalledWith({
      queryKey: [...workspaceKeys.skills(WS_A), "sk-1"],
    });

    const base: TaskMessagePayload[] = [
      { task_id: "t-1", issue_id: "i-1", seq: 0, type: "status", content: "retrying 429", _streaming: true },
      { task_id: "t-1", issue_id: "i-1", seq: 1, type: "text", content: "hello" },
    ];
    const merged = unionTaskMessagesBySeq(base, [
      { task_id: "t-1", issue_id: "i-1", seq: 2, type: "text", content: "resumed" },
    ]);
    expect(merged.some((m) => m.seq === 0)).toBe(false);
    expect(merged.map((m) => m.seq)).toEqual([1, 2]);
  });

  it("Item 23: cross-workspace entity patchers drop mismatched workspace_id and invalidateSourceIssueViews covers personalWorkKeys.source", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    qc.setQueryData(workspaceKeys.skills(WS_A), []);
    qc.setQueryData(labelKeys.list(WS_A, "issue"), { labels: [], total: 0 });
    qc.setQueryData(propertyKeys.list(WS_A, false), { properties: [], total: 0 });
    qc.setQueryData(agentTaskSnapshotKeys.list(WS_A), []);

    expect(
      applySkillCreatedOrUpdatedToCache(qc, WS_A, {
        skill: { id: "sk-b", workspace_id: WS_B, name: "Foreign" } as SkillSummary,
      }),
    ).toBe(false);
    expect(
      applyLabelCreatedToCache(qc, WS_A, {
        label: { id: "lbl-b", workspace_id: WS_B, name: "Foreign", color: "#fff", resource_type: "issue", created_at: "", updated_at: "" },
      }),
    ).toBe(false);
    expect(
      applyPropertyChangedToCache(qc, WS_A, "property:created", {
        property: { id: "prop-b", workspace_id: WS_B, name: "Foreign", key: "foreign", type: "text", position: 0, archived: false, created_at: "", updated_at: "" } as never,
      }),
    ).toBe(false);
    applyNonTerminalTaskLifecycleToCache(qc, WS_A, "running", {
      task_id: "task-b",
      workspace_id: WS_B,
      agent_id: "agent-b",
    });

    expect(qc.getQueryData(workspaceKeys.skills(WS_A))).toEqual([]);
    expect(qc.getQueryData(agentTaskSnapshotKeys.list(WS_A))).toEqual([]);

    const scope: CollaborationScope = { server: "https://example.test", apiScope: "https://example.test", userId: "user-1" };
    const sourceKey = personalWorkKeys.source(scope, WS_A, "issue-9");
    qc.setQueryData(sourceKey, { status: "active" });
    invalidateSourceIssueViews(qc, WS_A, "issue-9");
    expect(qc.getQueryState(sourceKey)?.isInvalidated).toBe(true);
    expect(invalidateSpy).toHaveBeenCalled();
  });

  it("Item 24b: Shape 4 autopilot collaborator change invalidates list and auto-pause preserves cached subscribers", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const existingSub = { user_type: "member" as const, user_id: "u-1", created_at: "2026-01-01T00:00:00Z" };
    const cachedAutopilot: Autopilot = {
      id: "ap-1",
      workspace_id: WS_A,
      title: "Nightly",
      description: null,
      project_id: null,
      assignee_type: "agent",
      assignee_id: "a-1",
      status: "active",
      pause_reason: null,
      execution_mode: "run_only",
      issue_title_template: null,
      created_by_type: "member",
      created_by_id: "u-1",
      last_run_at: null,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      subscribers: [existingSub],
    };

    qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list(WS_A), {
      autopilots: [cachedAutopilot],
      total: 1,
    });
    qc.setQueryData<GetAutopilotResponse>(autopilotKeys.detail(WS_A, "ap-1"), {
      autopilot: cachedAutopilot,
      triggers: [],
    });

    // Auto-pause broadcast with empty subscribers: [] must not wipe cached subscribers.
    applyAutopilotUpdatedToCache(qc, WS_A, {
      autopilot: {
        ...cachedAutopilot,
        status: "paused",
        pause_reason: "runtime_deleted",
        subscribers: [],
      },
    });
    expect(qc.getQueryData<GetAutopilotResponse>(autopilotKeys.detail(WS_A, "ap-1"))?.autopilot.subscribers).toEqual([existingSub]);

    // Shape 4 collaborator change invalidates BOTH detail and list.
    applyAutopilotUpdatedToCache(qc, WS_A, { autopilot_id: "ap-1" });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: autopilotKeys.detail(WS_A, "ap-1") });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: autopilotKeys.list(WS_A) });
  });

  it("Item 25: clearClientSessionData resets knowledge view store/storage/echoes and exception-dedupe uses StorageAdapter", () => {
    const qc = new QueryClient();
    const map = new Map<string, string>([["multica_knowledge_view", '{"viewMode":"list"}']]);
    const adapter: StorageAdapter = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => { map.set(k, v); },
      removeItem: (k) => { map.delete(k); },
      keys: () => [...map.keys()],
    };

    useKnowledgeViewStore.getState().setViewMode("list");
    markLocalKnowledgeMutation("document_updated", "doc-123");

    clearClientSessionData(qc, adapter);

    expect(useKnowledgeViewStore.getState().viewMode).toBe("grid");
    expect(map.has("multica_knowledge_view")).toBe(false);
    expect(isRecentLocalKnowledgeEcho({ action: "document_updated", document_id: "doc-123" })).toBe(false);

    // exception-dedupe works purely through StorageAdapter (no raw sessionStorage required in node).
    const props = { $exception_type: "TypeError", $exception_message: "boom" };
    expect(shouldDropException(props, adapter)).toBe(false);
    expect(shouldDropException(props, adapter)).toBe(false);
    expect(shouldDropException(props, adapter)).toBe(false);
    expect(shouldDropException(props, adapter)).toBe(true);
  });
});
