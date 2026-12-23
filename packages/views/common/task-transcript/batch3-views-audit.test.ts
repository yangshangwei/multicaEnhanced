// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TaskMessagePayload } from "@multica/core/types";
import { pickStageKeys } from "../../chat/components/task-status-pill";
import { buildTimeline } from "./build-timeline";

describe("Batch 3 views regressions (buildTimeline & TaskStatusPill)", () => {
  it("Item 17: buildTimeline detects mid-array message replacement even when first and last refs match", () => {
    const first: TaskMessagePayload = {
      task_id: "task-mid-update",
      issue_id: "issue-1",
      seq: 1,
      type: "thinking",
      content: "step 1",
    };
    const middleV1: TaskMessagePayload = {
      task_id: "task-mid-update",
      issue_id: "issue-1",
      seq: 2,
      type: "text",
      content: "draft middle",
      _streaming: true,
    };
    const last: TaskMessagePayload = {
      task_id: "task-mid-update",
      issue_id: "issue-1",
      seq: 3,
      type: "tool_use",
      tool: "Bash",
      input: { command: "ls" },
    };

    const items1 = buildTimeline([first, middleV1, last]);
    expect(items1[1]?.content).toBe("draft middle");

    // Replace only the middle message while keeping exact same first and last object refs.
    const middleV2: TaskMessagePayload = {
      task_id: "task-mid-update",
      issue_id: "issue-1",
      seq: 2,
      type: "text",
      content: "persisted final middle",
    };
    const items2 = buildTimeline([first, middleV2, last]);
    expect(items2[1]?.content).toBe("persisted final middle");
  });

  it("Item 21: pickStageKeys prioritizes active seq===0 retry status over older seq>0 messages", () => {
    const msgs: TaskMessagePayload[] = [
      {
        task_id: "task-retry-1",
        issue_id: "issue-1",
        seq: 0,
        type: "status",
        content: "rate limited, retrying in 5s",
        _streaming: true,
      },
      {
        task_id: "task-retry-1",
        issue_id: "issue-1",
        seq: 1,
        type: "text",
        content: "partial output before retry",
      },
    ];

    expect(pickStageKeys("running", msgs, undefined)).toEqual({
      stageKey: "retrying",
      retryReason: "rate limited, retrying in 5s",
    });
  });
});
