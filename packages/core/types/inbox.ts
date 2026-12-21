import type { IssuePriority, IssueStatus } from "./issue";

export type InboxSeverity = "action_required" | "attention" | "info";

export type InboxItemType =
  | "iteration"
  | "triage"
  | "project_update"
  | "issue_assigned"
  | "issue_reminder"
  | "issue_subscribed"
  | "unassigned"
  | "assignee_changed"
  | "status_changed"
  | "priority_changed"
  | "start_date_changed"
  | "due_date_changed"
  | "new_comment"
  | "mentioned"
  | "review_requested"
  | "fork_decision_required"
  | "agent_approval_required"
  | "task_completed"
  | "task_failed"
  | "agent_blocked"
  | "agent_completed"
  | "reaction_added"
  | "quick_create_done"
  | "quick_create_failed"
  // Quick create whose outcome could not be verified. Distinct from
  // quick_create_failed because it must NOT be rendered with failure framing:
  // the issue may actually have been created.
  | "quick_create_unconfirmed";

/**
 * One workspace's unread inbox count in the cross-workspace summary
 * (`GET /api/inbox/unread-summary`). The sidebar uses this to light a dot on
 * the workspace switcher when a workspace OTHER than the active one has
 * unread items.
 */
export interface InboxWorkspaceUnread {
  workspace_id: string;
  count: number;
}

export interface InboxItem {
  failure_diagnostic_summary?: import("../task-failure/types").FailureDiagnosticSummary | null;
  id: string;
  workspace_id: string;
  recipient_type: "member" | "agent";
  recipient_id: string;
  actor_type: "member" | "agent" | "system" | null;
  actor_id: string | null;
  type: InboxItemType;
  severity: InboxSeverity;
  issue_id: string | null;
  title: string;
  body: string | null;
  issue_status: IssueStatus | null;
  /** Latest non-cancelled execution status for the linked issue; absent on older APIs. */
  issue_latest_task_status?: string | null;
  /** Creator/assignee projections for responsibility-aware attention filtering; absent on older APIs. */
  issue_creator_type?: string | null;
  issue_creator_id?: string | null;
  issue_assignee_type?: string | null;
  issue_assignee_id?: string | null;
  /**
   * Current priority of the linked issue. Optional so an installed Desktop
   * client remains compatible with an older backend that predates this Inbox
   * projection; null also covers notifications without a linked issue.
   */
  issue_priority?: IssuePriority | null;
  read: boolean;
  archived: boolean;
  created_at: string;
  details: Record<string, string> | null;
  /** Personal group state; absent fields preserve older backend responses. */
  snoozed_until?: string | null;
  snooze_revision?: number;
  reminded_at?: string | null;
  reminder_reason?: string | null;
  snooze_note?: string | null;
  /** Personal group pin; optional for older backend projections. */
  pinned_at?: string | null;
  pin_revision?: number;
  /** Live HITL gate projections; optional for older backend responses. */
  pending_code_review_task_id?: string | null;
  pending_code_review_files?: number | null;
  pending_code_review_additions?: number | null;
  pending_code_review_deletions?: number | null;
  pending_fork_candidate_count?: number | null;
  pending_fork_root_task_id?: string | null;
  pending_approval_id?: string | null;
  pending_approval_risk_class?: string | null;
  pending_approval_summary?: string | null;
  triage_pending_for_me?: boolean | null;
}

export interface InboxPinReceipt {
  workspace_id: string;
  group_kind: "issue" | "item";
  group_id: string;
  pinned_at: string | null;
  pin_revision: number;
}

export interface InboxSnoozeReceipt {
  workspace_id: string;
  group_kind: "issue" | "item";
  group_id: string;
  revision: number;
  snoozed_until: string | null;
  reminded_at: string | null;
  reminder_reason?: string | null;
  snooze_note?: string | null;
  undo_token?: string | null;
}
