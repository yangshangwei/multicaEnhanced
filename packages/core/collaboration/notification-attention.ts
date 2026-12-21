import type { CollaborationNotification } from "./content-schema";
import { compareNotificationPosition } from "./notification-window";

export type CollaborationAttentionPriority = "action_required" | "waiting";

export type CollaborationAttentionKind = "blocking" | "decision" | "follow_up";

export type CollaborationAttentionReason =
  | "ai_failed"
  | "ai_stopped"
  | "stage_rollback_observed"
  | "information_requested"
  | "acceptance_submitted"
  | "stage_proposal"
  | "mention"
  | "assigned"
  | "transferred";

export interface CollaborationAttention {
  priority: CollaborationAttentionPriority;
  kind: CollaborationAttentionKind;
  reason: CollaborationAttentionReason;
}

export interface CollaborationNotificationGroup {
  key: string;
  /** Primary notification used for opening and anchoring this row. */
  representative: CollaborationNotification;
  /** Most recent notification in this group (drives summary and timestamp). */
  latest: CollaborationNotification;
  /** Ordered newest-first notifications belonging to this group. */
  items: CollaborationNotification[];
  notificationIds: string[];
  count: number;
  unreadCount: number;
  archived: boolean;
  canOpen: boolean;
  issueId: string | null;
  issueStatus: string | null;
  workspaceName: string | null;
  pinnedAt: string | null;
  pinRevision: number;
  snoozedUntil: string | null;
  snoozeRevision: number;
  snoozeNote: string | null;
  attention: CollaborationAttention | null;
}

const TERMINAL_STATUSES = new Set(["done", "cancelled", "completed"]);

const PRIORITY_RANK: Record<CollaborationAttentionPriority, number> = {
  action_required: 2,
  waiting: 1,
};

const KIND_RANK: Record<CollaborationAttentionKind, number> = {
  blocking: 3,
  decision: 2,
  follow_up: 1,
};

/** Terminal collaboration issues auto-downgrade out of urgent attention tiers. */
export function isTerminalCollaborationStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  return TERMINAL_STATUSES.has(status.trim().toLowerCase());
}

/**
 * Resolve the attention tier and concise reason for a single collaboration
 * notification. Denied/removed rows and terminal issues always return null.
 */
export function resolveCollaborationAttention(
  item: CollaborationNotification,
): CollaborationAttention | null {
  if (!item.can_open || item.kind === "removed") return null;
  if (isTerminalCollaborationStatus(item.issue_status)) return null;

  // Tier 1 (blocking): Blocked & anomalous execution.
  if (item.kind === "ai_failed") {
    return { priority: "action_required", kind: "blocking", reason: "ai_failed" };
  }
  if (item.kind === "ai_stopped") {
    return { priority: "action_required", kind: "blocking", reason: "ai_stopped" };
  }
  if (item.kind === "stage_rollback_observed") {
    return { priority: "action_required", kind: "blocking", reason: "stage_rollback_observed" };
  }

  // Tier 1 (decision): Explicit human decision / reply required.
  if (item.kind === "information_requested") {
    return { priority: "action_required", kind: "decision", reason: "information_requested" };
  }
  if (item.kind === "acceptance_submitted") {
    return { priority: "action_required", kind: "decision", reason: "acceptance_submitted" };
  }
  if (item.kind === "stage_proposal_created" || item.kind === "stage_proposal_revised") {
    return { priority: "action_required", kind: "decision", reason: "stage_proposal" };
  }

  // Tier 2 (waiting): Mention, assignment, or transfer.
  if (item.is_mention) {
    return { priority: "waiting", kind: "follow_up", reason: "mention" };
  }
  if (item.kind === "assigned") {
    return { priority: "waiting", kind: "follow_up", reason: "assigned" };
  }
  if (item.kind === "transferred") {
    return { priority: "waiting", kind: "follow_up", reason: "transferred" };
  }

  return null;
}

/**
 * Only readable notifications with an issue_id are merged at the issue level.
 * Denied/removed notifications remain isolated so they never leak linkage.
 */
export function collaborationNotificationGroupKey(item: CollaborationNotification): string {
  if (item.can_open && item.kind !== "removed" && item.issue_id) {
    return `issue:${item.issue_id}`;
  }
  return `item:${item.id}`;
}

function pickHigherAttention(
  current: CollaborationAttention | null,
  candidate: CollaborationAttention | null,
): CollaborationAttention | null {
  if (!candidate) return current;
  if (!current) return candidate;
  if (PRIORITY_RANK[candidate.priority] !== PRIORITY_RANK[current.priority]) {
    return PRIORITY_RANK[candidate.priority] > PRIORITY_RANK[current.priority] ? candidate : current;
  }
  return KIND_RANK[candidate.kind] > KIND_RANK[current.kind] ? candidate : current;
}

/**
 * Group collaboration notifications by issue_id (one row per readable issue),
 * keeping the highest-priority attention in the group and the latest activity
 * summary. Denied/removed rows stay standalone.
 */
export function groupCollaborationNotificationsByIssue(
  items: readonly CollaborationNotification[],
): CollaborationNotificationGroup[] {
  const buckets = new Map<string, CollaborationNotification[]>();
  for (const item of items) {
    const key = collaborationNotificationGroupKey(item);
    const group = buckets.get(key);
    if (group) {
      group.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }

  const groups: CollaborationNotificationGroup[] = [];
  for (const [key, bucket] of buckets) {
    const sorted = [...bucket].sort((a, b) => compareNotificationPosition(b, a));
    const latest = sorted[0];
    if (!latest) continue;

    const canOpen = latest.can_open && latest.kind !== "removed";
    const issueStatus = canOpen ? (sorted.find((entry) => entry.issue_status)?.issue_status ?? null) : null;
    const workspaceName = canOpen ? (sorted.find((entry) => entry.workspace_name)?.workspace_name ?? null) : null;

    let highestAttention: CollaborationAttention | null = null;
    if (canOpen && !isTerminalCollaborationStatus(issueStatus)) {
      for (const entry of sorted) {
        highestAttention = pickHigherAttention(highestAttention, resolveCollaborationAttention(entry));
      }
    }

    const unreadCount = sorted.filter((entry) => entry.read_at === null).length;
    const archived = sorted.every((entry) => entry.archived_at !== null);

    groups.push({
      key,
      representative: latest,
      latest,
      items: sorted,
      notificationIds: sorted.map((entry) => entry.id),
      count: sorted.length,
      unreadCount,
      archived,
      canOpen,
      issueId: canOpen ? latest.issue_id : null,
      issueStatus,
      workspaceName,
      pinnedAt: canOpen ? latest.pinned_at ?? null : null,
      pinRevision: canOpen ? latest.pin_revision ?? 0 : 0,
      snoozedUntil: canOpen ? latest.snoozed_until ?? null : null,
      snoozeRevision: canOpen ? latest.snooze_revision ?? 0 : 0,
      snoozeNote: canOpen ? latest.snooze_note ?? null : null,
      attention: highestAttention,
    });
  }

  return groups.sort((a, b) => compareNotificationPosition(b.latest, a.latest));
}

/**
 * Splits grouped collaboration rows into three action tiers:
 * 1. `actionRequired` — AI failure / stop / stage rollback + information requests / acceptance / proposals
 * 2. `waiting` — mentions, assignments, and transfers
 * 3. `other` — FYI / ordinary updates & terminal-status auto-downgraded issues
 */
export function splitCollaborationAttention<T extends { attention: CollaborationAttention | null }>(
  rows: readonly T[],
): {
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
