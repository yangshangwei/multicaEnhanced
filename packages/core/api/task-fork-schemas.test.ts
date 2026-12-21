// @vitest-environment node
import { describe, expect, it } from "vitest";
import type {
  AdoptBranchResponse,
  AgentTask,
  ForkTaskResponse,
  TaskCheckpoint,
} from "../types";
import { parseWithFallback } from "./schema";
import {
  AdoptBranchResponseSchema,
  AgentTaskSchema,
  EMPTY_TASK_CHECKPOINTS,
  ForkTaskResponseSchema,
  TaskCheckpointListSchema,
} from "./schemas";

describe("Fork & Adopt task response schemas", () => {
  const validTask = {
    id: "task-fork-1",
    agent_id: "agent-1",
    runtime_id: "rt-1",
    issue_id: "issue-1",
    status: "queued",
    priority: 1,
    dispatched_at: null,
    started_at: null,
    completed_at: null,
    result: null,
    error: null,
    created_at: "2026-12-21T10:00:00Z",
    forked_from_task_id: "task-root-1",
    fork_root_task_id: "task-root-1",
    fork_branch_label: "Fork #1",
    steering_prompt: "Use distributed Redis lock",
    fork_base_commit: "a".repeat(40),
    fork_base_branch: "agent/coder/mul-412",
    branch_adoption_state: "candidate",
    adopted_at: null,
  };

  it("parses valid fork and adopt responses with full lineage metadata", () => {
    const forkParsed = parseWithFallback<ForkTaskResponse | null>(
      {
        task: validTask,
        source_task: { ...validTask, id: "task-root-1", status: "completed" },
        cancelled_task_id: "task-active-1",
      },
      ForkTaskResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/tasks/:taskId/fork" },
    );
    expect(forkParsed).not.toBeNull();
    expect(forkParsed?.task.forked_from_task_id).toBe("task-root-1");
    expect(forkParsed?.task.fork_branch_label).toBe("Fork #1");
    expect(forkParsed?.cancelled_task_id).toBe("task-active-1");

    const adoptParsed = parseWithFallback<AdoptBranchResponse | null>(
      {
        adopted_task: {
          ...validTask,
          branch_adoption_state: "adopted",
          adopted_at: "2026-12-21T10:05:00Z",
        },
        archived_task_ids: ["task-root-1", "task-fork-2"],
      },
      AdoptBranchResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/tasks/:taskId/adopt-branch" },
    );
    expect(adoptParsed).not.toBeNull();
    expect(adoptParsed?.adopted_task.branch_adoption_state).toBe("adopted");
    expect(adoptParsed?.archived_task_ids).toEqual(["task-root-1", "task-fork-2"]);
  });

  it("degrades malformed optional fork fields without dropping the task row", () => {
    const parsed = parseWithFallback<AgentTask | null>(
      {
        ...validTask,
        fork_branch_label: 12345,
        steering_prompt: { nested: true },
        branch_adoption_state: ["bad"],
        adopted_at: 999999,
      },
      AgentTaskSchema,
      null,
      { endpoint: "GET /api/issues/:id/task-runs" },
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe("task-fork-1");
    expect(parsed?.fork_branch_label).toBeUndefined();
    expect(parsed?.steering_prompt).toBeUndefined();
    expect(parsed?.branch_adoption_state).toBeUndefined();
    expect(parsed?.adopted_at).toBeUndefined();
  });

  it("returns fallback null on completely malformed fork or adopt payloads", () => {
    const badFork = parseWithFallback<ForkTaskResponse | null>(
      { unexpected: true },
      ForkTaskResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/tasks/:taskId/fork" },
    );
    expect(badFork).toBeNull();

    const badAdopt = parseWithFallback<AdoptBranchResponse | null>(
      "not-an-object",
      AdoptBranchResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/tasks/:taskId/adopt-branch" },
    );
    expect(badAdopt).toBeNull();

    // Malformed archived_task_ids array degrades to empty array when adopted_task is valid
    const partialAdopt = parseWithFallback<AdoptBranchResponse | null>(
      {
        adopted_task: validTask,
        archived_task_ids: "not-an-array",
      },
      AdoptBranchResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/tasks/:taskId/adopt-branch" },
    );
    expect(partialAdopt).not.toBeNull();
    expect(partialAdopt?.archived_task_ids).toEqual([]);
  });

  it("parses valid task checkpoints and degrades malformed payloads safely", () => {
    const valid = parseWithFallback<TaskCheckpoint[]>(
      [
        {
          id: "cp-1",
          workspace_id: "ws-1",
          task_id: "task-1",
          issue_id: "issue-1",
          seq: 14,
          stage_kind: "explore",
          label: "Explore complete",
          git_snapshot_sha: "a".repeat(40),
          git_ref: "refs/multica/checkpoints/task-1/14",
          changed_files_count: 2,
          status: "available",
          created_at: "2026-12-21T10:00:00Z",
        },
      ],
      TaskCheckpointListSchema,
      EMPTY_TASK_CHECKPOINTS,
      { endpoint: "GET /api/tasks/:taskId/checkpoints" },
    );
    expect(valid).toHaveLength(1);
    expect(valid[0]?.seq).toBe(14);
    expect(valid[0]?.stage_kind).toBe("explore");

    const malformed = parseWithFallback<TaskCheckpoint[]>(
      { notAnArray: true },
      TaskCheckpointListSchema,
      EMPTY_TASK_CHECKPOINTS,
      { endpoint: "GET /api/tasks/:taskId/checkpoints" },
    );
    expect(malformed).toEqual([]);

    const partialDrift = parseWithFallback<TaskCheckpoint[]>(
      [
        {
          id: "cp-drift",
          workspace_id: null,
          task_id: null,
          seq: "bad",
          status: 123,
          created_at: null,
        },
      ],
      TaskCheckpointListSchema,
      EMPTY_TASK_CHECKPOINTS,
      { endpoint: "GET /api/tasks/:taskId/checkpoints" },
    );
    expect(partialDrift).toHaveLength(1);
    expect(partialDrift[0]).toMatchObject({
      id: "cp-drift",
      workspace_id: "",
      task_id: "",
      seq: 0,
      status: "context_only",
      created_at: "",
    });
  });
});
