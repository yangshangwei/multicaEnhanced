// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CollaborationNotification } from "./content-schema";
import {
  collaborationNotificationGroupKey,
  groupCollaborationNotificationsByIssue,
  isTerminalCollaborationStatus,
  resolveCollaborationAttention,
  splitCollaborationAttention,
} from "./notification-attention";

const issueA = "00000000-0000-4000-8000-000000000010";
const issueB = "00000000-0000-4000-8000-000000000020";

function makeNotification(
  overrides: Partial<CollaborationNotification> = {},
): CollaborationNotification {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    issue_id: issueA,
    event_seq: "1",
    kind: "comment_created",
    is_mention: false,
    source_kind: "issue",
    source_id: null,
    issue_title: "Collaboration task",
    issue_status: "in_progress",
    workspace_name: "Core Workspace",
    can_open: true,
    created_at: "2026-12-11T10:00:00Z",
    read_at: null,
    archived_at: null,
    ...overrides,
  };
}

describe("isTerminalCollaborationStatus", () => {
  it("recognizes done, cancelled, and completed case-insensitively", () => {
    expect(isTerminalCollaborationStatus("done")).toBe(true);
    expect(isTerminalCollaborationStatus("cancelled")).toBe(true);
    expect(isTerminalCollaborationStatus("completed")).toBe(true);
    expect(isTerminalCollaborationStatus("Done")).toBe(true);
    expect(isTerminalCollaborationStatus("in_progress")).toBe(false);
    expect(isTerminalCollaborationStatus("in_review")).toBe(false);
    expect(isTerminalCollaborationStatus(null)).toBe(false);
    expect(isTerminalCollaborationStatus(undefined)).toBe(false);
  });
});

describe("resolveCollaborationAttention", () => {
  it.each([
    ["ai_failed", "action_required", "blocking", "ai_failed"],
    ["ai_stopped", "action_required", "blocking", "ai_stopped"],
    ["stage_rollback_observed", "action_required", "blocking", "stage_rollback_observed"],
    ["information_requested", "action_required", "decision", "information_requested"],
    ["acceptance_submitted", "action_required", "decision", "acceptance_submitted"],
    ["stage_proposal_created", "action_required", "decision", "stage_proposal"],
    ["stage_proposal_revised", "action_required", "decision", "stage_proposal"],
    ["assigned", "waiting", "follow_up", "assigned"],
    ["transferred", "waiting", "follow_up", "transferred"],
  ] as const)("maps %s to priority=%s kind=%s reason=%s", (kind, priority, kindTag, reason) => {
    expect(resolveCollaborationAttention(makeNotification({ kind }))).toEqual({
      priority,
      kind: kindTag,
      reason,
    });
  });

  it("maps is_mention=true to waiting/follow_up/mention even for ordinary kinds", () => {
    expect(
      resolveCollaborationAttention(makeNotification({ kind: "comment_created", is_mention: true })),
    ).toEqual({ priority: "waiting", kind: "follow_up", reason: "mention" });
  });

  it("returns null for ordinary FYI events", () => {
    for (const kind of [
      "comment_created",
      "status_changed",
      "ai_completed",
      "information_returned",
      "stage_advanced",
      "participant_added",
    ]) {
      expect(resolveCollaborationAttention(makeNotification({ kind }))).toBeNull();
    }
  });

  it("auto-downgrades terminal issues to null regardless of event kind", () => {
    for (const status of ["done", "cancelled", "completed"]) {
      expect(
        resolveCollaborationAttention(makeNotification({ kind: "ai_failed", issue_status: status })),
      ).toBeNull();
      expect(
        resolveCollaborationAttention(
          makeNotification({ kind: "information_requested", is_mention: true, issue_status: status }),
        ),
      ).toBeNull();
    }
  });

  it("returns null for denied or removed notifications", () => {
    expect(
      resolveCollaborationAttention(
        makeNotification({ kind: "ai_failed", can_open: false, issue_title: null }),
      ),
    ).toBeNull();
    expect(
      resolveCollaborationAttention(
        makeNotification({ kind: "removed", can_open: false, issue_title: null }),
      ),
    ).toBeNull();
  });
});

describe("groupCollaborationNotificationsByIssue", () => {
  it("merges readable notifications by issue_id, keeps highest attention and latest summary", () => {
    const olderFailed = makeNotification({
      id: "00000000-0000-4000-8000-000000000001",
      issue_id: issueA,
      kind: "ai_failed",
      created_at: "2026-12-11T09:00:00Z",
    });
    const middleWaiting = makeNotification({
      id: "00000000-0000-4000-8000-000000000002",
      issue_id: issueA,
      kind: "information_requested",
      created_at: "2026-12-11T09:30:00Z",
    });
    const newestComment = makeNotification({
      id: "00000000-0000-4000-8000-000000000003",
      issue_id: issueA,
      kind: "comment_created",
      created_at: "2026-12-11T10:00:00Z",
      read_at: "2026-12-11T10:05:00Z",
    });

    const groups = groupCollaborationNotificationsByIssue([
      olderFailed,
      newestComment,
      middleWaiting,
    ]);
    expect(groups).toHaveLength(1);
    const group = groups[0]!;
    expect(group.key).toBe(`issue:${issueA}`);
    expect(group.latest.id).toBe(newestComment.id);
    expect(group.count).toBe(3);
    expect(group.unreadCount).toBe(2);
    expect(group.attention).toEqual({
      priority: "action_required",
      kind: "blocking",
      reason: "ai_failed",
    });
    expect(group.issueStatus).toBe("in_progress");
    expect(group.workspaceName).toBe("Core Workspace");
  });

  it("downgrades the entire group when the issue status is terminal", () => {
    const failed = makeNotification({
      id: "00000000-0000-4000-8000-000000000001",
      issue_id: issueA,
      kind: "ai_failed",
      issue_status: "done",
      created_at: "2026-12-11T09:00:00Z",
    });
    const mention = makeNotification({
      id: "00000000-0000-4000-8000-000000000002",
      issue_id: issueA,
      kind: "comment_created",
      is_mention: true,
      issue_status: "done",
      created_at: "2026-12-11T10:00:00Z",
    });
    const [group] = groupCollaborationNotificationsByIssue([failed, mention]);
    expect(group?.attention).toBeNull();
  });

  it("never merges denied or removed notifications with each other or readable rows", () => {
    const denied1 = makeNotification({
      id: "00000000-0000-4000-8000-000000000001",
      issue_id: issueA,
      can_open: false,
      issue_title: null,
      issue_status: undefined,
      workspace_name: undefined,
      created_at: "2026-12-11T09:00:00Z",
    });
    const denied2 = makeNotification({
      id: "00000000-0000-4000-8000-000000000002",
      issue_id: issueA,
      kind: "removed",
      can_open: false,
      issue_title: null,
      issue_status: undefined,
      workspace_name: undefined,
      created_at: "2026-12-11T10:00:00Z",
    });
    expect(collaborationNotificationGroupKey(denied1)).toBe(`item:${denied1.id}`);
    expect(collaborationNotificationGroupKey(denied2)).toBe(`item:${denied2.id}`);
    const groups = groupCollaborationNotificationsByIssue([denied1, denied2]);
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => !g.canOpen && g.issueId === null && g.attention === null)).toBe(true);
  });

  it("splits grouped notifications into actionRequired, waiting, and other tiers", () => {
    const blocking = makeNotification({
      id: "00000000-0000-4000-8000-000000000001",
      issue_id: issueA,
      kind: "stage_rollback_observed",
      created_at: "2026-12-11T10:05:00Z",
    });
    const decision = makeNotification({
      id: "00000000-0000-4000-8000-000000000002",
      issue_id: issueB,
      kind: "acceptance_submitted",
    });
    const waiting = makeNotification({
      id: "00000000-0000-4000-8000-000000000004",
      issue_id: "00000000-0000-4000-8000-000000000040",
      kind: "assigned",
    });
    const other = makeNotification({
      id: "00000000-0000-4000-8000-000000000003",
      issue_id: "00000000-0000-4000-8000-000000000030",
      kind: "ai_completed",
    });
    const split = splitCollaborationAttention(
      groupCollaborationNotificationsByIssue([blocking, decision, waiting, other]),
    );
    expect(split.actionRequired.map((g) => g.latest.id)).toEqual([blocking.id, decision.id]);
    expect(split.waiting.map((g) => g.latest.id)).toEqual([waiting.id]);
    expect(split.other.map((g) => g.latest.id)).toEqual([other.id]);
    expect(split.actionable).toHaveLength(3);
  });
});
