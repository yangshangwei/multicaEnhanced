// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { InboxItem } from "../types";
import {
  isInboxRecipientResponsible,
  resolveInboxAttention,
  resolveInboxStatusCategory,
  splitInboxAttention,
} from "./attention";

function item(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "inbox-1",
    workspace_id: "workspace-1",
    recipient_type: "member",
    recipient_id: "member-1",
    actor_type: "agent",
    actor_id: "agent-1",
    type: "new_comment",
    severity: "info",
    issue_id: "issue-1",
    title: "Review release",
    body: null,
    issue_status: "in_review",
    read: true,
    archived: false,
    created_at: "2026-12-10T08:00:00Z",
    details: null,
    ...overrides,
  };
}

describe("isInboxRecipientResponsible", () => {
  it("defaults to true when an older backend omits ownership projections", () => {
    expect(isInboxRecipientResponsible(item())).toBe(true);
  });

  it("identifies creator, assignee, and direct requests as responsible while filtering observers", () => {
    const observer = item({
      type: "status_changed",
      issue_creator_type: "member",
      issue_creator_id: "member-2",
      issue_assignee_type: "agent",
      issue_assignee_id: "agent-1",
    });
    expect(isInboxRecipientResponsible(observer)).toBe(false);

    expect(isInboxRecipientResponsible({ ...observer, issue_creator_id: "member-1" })).toBe(true);
    expect(isInboxRecipientResponsible({
      ...observer,
      issue_assignee_type: "member",
      issue_assignee_id: "member-1",
    })).toBe(true);
    expect(isInboxRecipientResponsible({ ...observer, type: "mentioned" })).toBe(true);
    expect(isInboxRecipientResponsible({ ...observer, type: "review_requested" })).toBe(true);
    expect(isInboxRecipientResponsible({ ...observer, type: "fork_decision_required" })).toBe(true);
    expect(isInboxRecipientResponsible({ ...observer, type: "agent_approval_required" })).toBe(true);
    expect(isInboxRecipientResponsible({ ...observer, type: "issue_assigned" })).toBe(true);
  });
});

describe("resolveInboxAttention", () => {
  it("does not depend on a loaded custom status catalog for known action states", () => {
    expect(resolveInboxStatusCategory("human_review", undefined)).toBe("in_review");
    expect(resolveInboxStatusCategory("blocked", undefined)).toBe("blocked");
    expect(resolveInboxStatusCategory("shipped", "done")).toBe("done");
    expect(resolveInboxStatusCategory("todo", "todo")).toBe("todo");
    expect(resolveInboxStatusCategory("new_custom_status", undefined)).toBeNull();
  });

  it("keeps a blocked task actionable after reading, while its workflow is still waiting", () => {
    expect(resolveInboxAttention(item(), "blocked", null)).toEqual({
      priority: "action_required",
      kind: "blocking",
      reason: "blocked",
    });
  });

  it.each(["queued", "dispatched", "waiting_local_directory", "running"])(
    "does not ask for immediate human action while a blocked issue has a %s run",
    (status) => {
      expect(resolveInboxAttention(item(), "blocked", status)).toBeNull();
    },
  );

  it("uses the server-projected latest run so a later success clears an older failure", () => {
    expect(resolveInboxAttention(item(), "todo", "completed")).toBeNull();
    expect(resolveInboxAttention(item({ type: "task_failed" }), "todo", "completed")).toBeNull();
  });

  it("shows a current failure and hides queued or running work", () => {
    expect(resolveInboxAttention(item(), "in_progress", "failed")).toEqual({
      priority: "action_required",
      kind: "blocking",
      reason: "failed",
    });
    expect(resolveInboxAttention(item(), "in_progress", "running")).toBeNull();
    expect(resolveInboxAttention(item(), "todo", "queued")).toBeNull();
  });

  it("does not keep completed or cancelled work in the action queue", () => {
    expect(resolveInboxAttention(item({ type: "task_failed" }), "done", "failed")).toBeNull();
    expect(resolveInboxAttention(item({ type: "task_failed" }), "cancelled", null)).toBeNull();
    expect(resolveInboxAttention(item({ type: "mentioned" }), "done", "completed")).toBeNull();
    expect(resolveInboxAttention(item({ pending_code_review_task_id: "task-1" }), "done", "completed")).toBeNull();
    expect(resolveInboxAttention(item({ pending_fork_candidate_count: 2 }), "cancelled", "completed")).toBeNull();
  });

  it("uses an explicit failure notification when an older backend omits the latest run", () => {
    expect(resolveInboxAttention(item({ type: "task_failed" }), "in_progress", undefined)).toEqual({
      priority: "action_required",
      kind: "blocking",
      reason: "failed",
    });
  });

  it("elevates live approval, fork, and code review gates into action_required with proper precedence", () => {
    // Issue-less approval stays actionable even with no issue_id.
    expect(
      resolveInboxAttention(
        item({
          type: "agent_approval_required",
          issue_id: null,
          issue_status: null,
          pending_approval_id: "approval-1",
        }),
        null,
        null,
      ),
    ).toEqual({
      priority: "action_required",
      kind: "blocking",
      reason: "approval",
    });

    // Pending approval beats blocked, fork, code review, and active running tasks.
    expect(
      resolveInboxAttention(
        item({
          pending_approval_id: "approval-2",
          pending_fork_candidate_count: 2,
          pending_code_review_task_id: "task-1",
        }),
        "blocked",
        "running",
      ),
    ).toEqual({
      priority: "action_required",
      kind: "blocking",
      reason: "approval",
    });

    // Pending fork decision beats code review and stays visible even while another task runs.
    expect(
      resolveInboxAttention(
        item({
          pending_fork_candidate_count: 2,
          pending_code_review_task_id: "task-1",
        }),
        "in_progress",
        "running",
      ),
    ).toEqual({
      priority: "action_required",
      kind: "decision",
      reason: "fork_decision",
    });

    // Pending code review lands in action_required decision tier.
    expect(
      resolveInboxAttention(
        item({
          pending_code_review_task_id: "task-1",
          pending_code_review_files: 3,
        }),
        "in_progress",
        "completed",
      ),
    ).toEqual({
      priority: "action_required",
      kind: "decision",
      reason: "code_review",
    });
  });

  it("falls back to code_review when review_requested omits the live projection, but downgrades when explicitly null", () => {
    expect(
      resolveInboxAttention(item({ type: "review_requested" }), "in_progress", "completed"),
    ).toEqual({
      priority: "action_required",
      kind: "decision",
      reason: "code_review",
    });
    expect(
      resolveInboxAttention(
        item({ type: "review_requested", pending_code_review_task_id: null }),
        "in_progress",
        "completed",
      ),
    ).toBeNull();
  });

  it("elevates reviewer-assigned pending triage into waiting", () => {
    expect(
      resolveInboxAttention(
        item({ type: "triage", triage_pending_for_me: true }),
        "todo",
        null,
      ),
    ).toEqual({
      priority: "waiting",
      kind: "follow_up",
      reason: "triage_assigned",
    });
    expect(
      resolveInboxAttention(
        item({ type: "triage", triage_pending_for_me: false }),
        "todo",
        null,
      ),
    ).toBeNull();
  });

  it("treats in_review issues as waiting for review when responsible and no live code review gate is active", () => {
    expect(resolveInboxAttention(item({ type: "status_changed" }), "in_review", "completed")).toEqual({
      priority: "waiting",
      kind: "follow_up",
      reason: "review",
    });
    expect(resolveInboxAttention(item({ type: "new_comment" }), "in_review", null)).toEqual({
      priority: "waiting",
      kind: "follow_up",
      reason: "review",
    });
    expect(
      resolveInboxAttention(
        item({ type: "review_requested", pending_code_review_task_id: null }),
        "in_review",
        "completed",
      ),
    ).toEqual({
      priority: "waiting",
      kind: "follow_up",
      reason: "review",
    });
  });

  it("keeps observer-only in_review, blocked, fork, and code review notifications out of the action tiers", () => {
    const observer = item({
      type: "status_changed",
      issue_creator_type: "member",
      issue_creator_id: "member-2",
      issue_assignee_type: "agent",
      issue_assignee_id: "agent-1",
    });
    expect(resolveInboxAttention(observer, "in_review", "completed")).toBeNull();
    expect(resolveInboxAttention(observer, "blocked", null)).toBeNull();
    expect(resolveInboxAttention(observer, "in_progress", "failed")).toBeNull();
    expect(resolveInboxAttention({ ...observer, pending_fork_candidate_count: 2 }, "in_progress", "completed")).toBeNull();
    expect(resolveInboxAttention({ ...observer, pending_code_review_task_id: "task-1" }, "in_progress", "completed")).toBeNull();
  });

  it("places in-progress @mentions into the waiting follow-up tier", () => {
    expect(resolveInboxAttention(item({ type: "mentioned" }), "in_progress", "completed")).toEqual({
      priority: "waiting",
      kind: "follow_up",
      reason: "follow_up",
    });
    expect(resolveInboxAttention(item({ type: "mentioned" }), "in_progress", null)).toEqual({
      priority: "waiting",
      kind: "follow_up",
      reason: "follow_up",
    });
    expect(resolveInboxAttention(
      item({ type: "mentioned", actor_type: "member", actor_id: "member-2" }),
      "in_progress",
      "running",
    )).toEqual({
      priority: "waiting",
      kind: "follow_up",
      reason: "follow_up",
    });
  });

  it("keeps quick-create failures actionable without an issue", () => {
    expect(resolveInboxAttention(item({ type: "quick_create_failed", issue_id: null }), null, null)).toEqual({
      priority: "action_required",
      kind: "blocking",
      reason: "quick_create",
    });
    expect(resolveInboxAttention(item({ type: "quick_create_failed" }), "done", null)).toBeNull();
  });
});

describe("splitInboxAttention", () => {
  it("splits rows into actionRequired, waiting, and other tiers with actionRequired ahead of waiting", () => {
    const rows = [
      { id: "a", attention: null },
      { id: "b", attention: { priority: "waiting" as const, kind: "follow_up" as const, reason: "review" as const } },
      { id: "c", attention: null },
      { id: "d", attention: { priority: "action_required" as const, kind: "blocking" as const, reason: "failed" as const } },
      { id: "e", attention: { priority: "action_required" as const, kind: "decision" as const, reason: "code_review" as const } },
    ];
    const split = splitInboxAttention(rows);
    expect(split.actionRequired.map((row) => row.id)).toEqual(["d", "e"]);
    expect(split.waiting.map((row) => row.id)).toEqual(["b"]);
    expect(split.actionable.map((row) => row.id)).toEqual(["d", "e", "b"]);
    expect(split.other.map((row) => row.id)).toEqual(["a", "c"]);
  });
});
