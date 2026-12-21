import type { InboxItem, IssueStatusCategory } from "../types";

export type InboxAttentionPriority = "action_required" | "waiting";

export type InboxAttentionKind = "blocking" | "decision" | "follow_up";

export type InboxAttentionReason =
  | "approval"
  | "fork_decision"
  | "code_review"
  | "triage_assigned"
  | "blocked"
  | "failed"
  | "quick_create"
  | "follow_up"
  | "review";

/** The current reason a person should act on this inbox row now. */
export interface InboxAttention {
  priority: InboxAttentionPriority;
  kind: InboxAttentionKind;
  reason: InboxAttentionReason;
}

/** Custom statuses share the built-in workflow semantics while their catalog loads. */
export function resolveInboxStatusCategory(status: string | null, entryCategory: string | null | undefined): IssueStatusCategory | null {
  if (status === null) return null;
  if (entryCategory) return entryCategory as IssueStatusCategory;
  const aliases: Record<string, IssueStatusCategory> = {
    blocked: "blocked",
    waiting: "blocked",
    human_review: "in_review",
    review: "in_review",
    qa: "in_review",
  };
  if (aliases[status]) return aliases[status];
  const builtInCategories: readonly IssueStatusCategory[] = [
    "backlog", "todo", "in_progress", "in_review", "done", "blocked", "cancelled",
  ];
  return builtInCategories.includes(status as IssueStatusCategory) ? status as IssueStatusCategory : null;
}

/**
 * Whether the inbox recipient is responsible for acting on this issue
 * (creator, assignee, or directly requested via mention/review/assignment).
 *
 * When an older backend omits the ownership projections (`undefined`), default
 * to true so rolling deploys never silently drop actionable rows.
 */
export function isInboxRecipientResponsible(item: InboxItem): boolean {
  if (
    item.type === "mentioned"
    || item.type === "review_requested"
    || item.type === "fork_decision_required"
    || item.type === "agent_approval_required"
    || item.type === "issue_assigned"
  ) {
    return true;
  }
  const hasOwnershipProjection =
    item.issue_creator_id !== undefined || item.issue_assignee_id !== undefined;
  if (!hasOwnershipProjection) return true;

  const isCreator =
    item.issue_creator_id != null
    && item.issue_creator_id === item.recipient_id
    && (!item.issue_creator_type || item.issue_creator_type === item.recipient_type);
  const isAssignee =
    item.issue_assignee_id != null
    && item.issue_assignee_id === item.recipient_id
    && (!item.issue_assignee_type || item.issue_assignee_type === item.recipient_type);

  return isCreator || isAssignee;
}

const ACTIVE_TASK_STATUSES = new Set([
  "queued",
  "dispatched",
  "waiting_local_directory",
  "running",
]);

/** A successful later run proves an older failure no longer blocks the issue. */
export function resolveInboxAttention(
  item: InboxItem,
  category: IssueStatusCategory | null | undefined,
  latestTaskStatus: string | null | undefined,
): InboxAttention | null {
  // Issue-less pending approval always demands immediate human action.
  if (!item.issue_id && item.pending_approval_id) {
    return { priority: "action_required", kind: "blocking", reason: "approval" };
  }
  if (category === "done" || category === "cancelled") return null;
  if (item.type === "quick_create_failed") {
    return { priority: "action_required", kind: "blocking", reason: "quick_create" };
  }
  if (!item.issue_id) return null;

  // Pending high-risk approval is never suppressed by a running task.
  if (item.pending_approval_id) {
    return { priority: "action_required", kind: "blocking", reason: "approval" };
  }

  const responsible = isInboxRecipientResponsible(item);
  const isActive = Boolean(latestTaskStatus && ACTIVE_TASK_STATUSES.has(latestTaskStatus));

  // Tier 1 (blocking): Blocked & failed (suppressed while an agent is actively running).
  if (!isActive) {
    if (category === "blocked") {
      return responsible ? { priority: "action_required", kind: "blocking", reason: "blocked" } : null;
    }
    if (latestTaskStatus === "failed" || (!latestTaskStatus && item.type === "task_failed")) {
      return responsible ? { priority: "action_required", kind: "blocking", reason: "failed" } : null;
    }
  }

  // Tier 1 (decision): Live fork adoption & code review gates.
  if ((item.pending_fork_candidate_count ?? 0) > 0) {
    return responsible ? { priority: "action_required", kind: "decision", reason: "fork_decision" } : null;
  }
  if (item.pending_code_review_task_id) {
    return responsible ? { priority: "action_required", kind: "decision", reason: "code_review" } : null;
  }

  // Active running task suppresses non-decision noise, except a direct member @-mention.
  if (isActive) {
    if (item.type === "mentioned" && item.actor_type === "member") {
      return { priority: "waiting", kind: "follow_up", reason: "follow_up" };
    }
    return null;
  }

  // Fallback for older backends that omit live code-review projections (`undefined`).
  // An explicit `null` means the review has already been resolved.
  if (item.type === "review_requested" && item.pending_code_review_task_id === undefined) {
    return { priority: "action_required", kind: "decision", reason: "code_review" };
  }

  // Tier 2 (waiting): Review, follow-up & reviewer-assigned triage.
  if (category === "in_review") {
    return responsible ? { priority: "waiting", kind: "follow_up", reason: "review" } : null;
  }
  if (item.type === "mentioned") {
    return { priority: "waiting", kind: "follow_up", reason: "follow_up" };
  }
  if (item.triage_pending_for_me === true) {
    return { priority: "waiting", kind: "follow_up", reason: "triage_assigned" };
  }

  return null;
}

/**
 * Splits inbox rows into three action tiers:
 * 1. `actionRequired` — blocking anomalies + live human decisions
 * 2. `waiting` — awaiting human review, follow-up, or triage
 * 3. `other` — FYI / ordinary updates
 *
 * `actionable` preserves the combined `[...actionRequired, ...waiting]` order.
 */
export function splitInboxAttention<T extends { attention: InboxAttention | null }>(rows: readonly T[]): {
  actionRequired: T[];
  waiting: T[];
  actionable: T[];
  other: T[];
} {
  const actionRequired = rows.filter((row) => row.attention?.priority === "action_required");
  const waiting = rows.filter((row) => row.attention?.priority === "waiting");
  const other = rows.filter((row) => row.attention === null);
  return {
    actionRequired,
    waiting,
    actionable: [...actionRequired, ...waiting],
    other,
  };
}
