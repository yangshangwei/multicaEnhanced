import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import { CollaborationAccountSummarySchema } from "./schema";
import { CollaborationExecutionViewVersionSchema, CollaborationTargetHoldReasonSchema } from "./execution-schema";
import { positiveVersion } from "./version";
import { collaborationAttachmentIds } from "./attachment-schema";
import { collaborationTextByteLength } from "./text-limits";
import { CollaborationTestSubjectSchema } from "./stage-test-subject-schema";
import { COLLABORATION_NOTIFICATION_VIEWS, type CollaborationNotificationView } from "./notification-view";

const uuid = z.uuid().transform((value) => value.toLowerCase());
const informationRequestId = uuid.refine((value) => value !== "00000000-0000-0000-0000-000000000000");
const timestamp = z.iso.datetime({ offset: true });
const targetResult = z.object({
  target_id: uuid.nullable(), kind: z.enum(["agent", "squad"]), resource_id: uuid,
  target_epoch: positiveVersion.optional(), config_version: positiveVersion.optional(),
  hold_reason: CollaborationTargetHoldReasonSchema.nullable(), hold_version: positiveVersion.nullable(),
  state: z.enum(["waiting", "blocked", "suppressed"]), code: z.string().min(1),
  waiting_reason: z.string().optional(), command_id: uuid.nullable(), command_sequence: positiveVersion.optional(),
  // Multiple immutable comment inputs may belong to one pending batch.
  channel_id: uuid.nullish().transform((value) => value ?? null),
  batch_id: uuid.nullish().transform((value) => value ?? null),
  // Additive v2 data: old ordinary queues omit it; joined inputs require proof
  // of their actual group below and never receive this null fallback.
  group_id: uuid.nullish().transform((value) => value ?? null),
}).refine((value) => value.target_id === null
  ? value.hold_version === null && value.hold_reason === null
  : value.hold_version !== null && value.target_epoch !== undefined && value.config_version !== undefined)
  .refine((value) => value.code === "command_joined_squad"
    ? value.state === "waiting" && value.waiting_reason === "joined_squad" && value.group_id !== null && value.command_id !== null && value.command_sequence !== undefined && value.channel_id !== null && value.batch_id !== null && value.target_id !== null
    : value.group_id === null)
  .refine((value) => value.code !== "collaboration_client_upgrade_required" ||
    value.state === "blocked" && value.command_id === null && value.command_sequence === undefined);
const uniqueTargets = <T extends { kind: string; resource_id: string }>(items: T[]) => new Set(items.map((item) => `${item.kind}:${item.resource_id}`)).size === items.length;

export const CollaborationCommentSchema = z.object({
  id: uuid, issue_id: uuid, author_type: z.string(), author: CollaborationAccountSummarySchema.nullable(),
  author_agent: z.object({ agent_id: uuid, name: z.string() }).nullish().catch(null).transform((value) => value ?? null),
  content: z.string(), type: z.string(), parent_id: uuid.nullable(), comment_revision: positiveVersion,
  information_request_id: informationRequestId.nullable().optional(),
  attachment_ids: collaborationAttachmentIds.nullish().transform((value) => value ?? []),
  created_at: timestamp, updated_at: timestamp, deleted_at: timestamp.nullable(), resolved_at: timestamp.nullable(),
  resolved_by: CollaborationAccountSummarySchema.nullable(), can_edit: z.boolean(), can_resolve: z.boolean(),
  reactions: z.array(z.object({ emoji: z.string(), count: z.number().int().nonnegative().safe(), viewer_reacted: z.boolean() })),
  trust: z.literal("data_only").optional(),
  author_authority: z.object({ role: z.string().min(1), can_submit_command: z.boolean(), evaluated_at: timestamp }).optional(),
  content_state: z.enum(["complete", "omitted", "deleted"]).optional(),
  content_bytes: z.number().int().nonnegative().safe().optional(),
  content_ref: z.string().optional(), omission_reason: z.literal("byte_budget").optional(),
}).refine((value) => {
  if (value.content_state === undefined) return value.content_ref === undefined && value.omission_reason === undefined;
  if (value.trust !== "data_only" || !value.author_authority || value.content_bytes === undefined) return false;
  if (value.content_state === "omitted") return value.content === "" && value.can_edit === false && value.omission_reason === "byte_budget" &&
    value.content_ref === `/api/collaboration/issues/${value.issue_id}/comments/${value.id}`;
  return value.omission_reason === undefined && value.content_bytes === collaborationTextByteLength(value.content) &&
    (value.content_state !== "deleted" || value.deleted_at !== null && value.content === "");
}).transform((value) => ({ ...value, author_agent: value.author_type === "agent" ? value.author_agent : null }));
export const CollaborationCommentsSchema = z.object({
  issue_id: uuid, items: z.array(CollaborationCommentSchema), next_cursor: z.string().max(512).nullable(),
  protocol_version: z.literal(1).optional(), total: z.number().int().nonnegative().safe().optional(),
  returned: z.number().int().min(0).max(100).optional(), bytes: z.number().int().positive().optional(),
  max_bytes: z.number().int().min(4096).max(1048576).optional(), truncated: z.boolean().optional(),
  truncation_reasons: z.array(z.enum(["more_comments", "byte_budget"])).optional(),
}).refine((value) => value.items.every((item) => item.issue_id === value.issue_id) && new Set(value.items.map((item) => item.id)).size === value.items.length)
  .refine((value) => {
    if (value.protocol_version === undefined) return value.items.every((item) => item.content_state !== "omitted");
    return value.total !== undefined && value.total >= value.items.length && value.returned === value.items.length &&
      value.bytes !== undefined && value.max_bytes !== undefined && value.bytes <= value.max_bytes && value.truncation_reasons !== undefined &&
      value.truncated === (value.next_cursor !== null || value.items.some((item) => item.content_state === "omitted")) &&
      (value.next_cursor === null || value.items.length > 0) && value.items.every((item) => item.content_state !== undefined);
  });

export const CollaborationCommentHistorySchema = z.object({
  issue_id: uuid, comment_id: uuid,
  items: z.array(z.object({
    event_id: uuid, event_seq: positiveVersion, kind: z.enum(["comment_created", "comment_edited", "comment_deleted"]),
    actor: CollaborationAccountSummarySchema.nullable(), created_at: timestamp, comment_revision: positiveVersion,
    before: z.string().nullable(), after: z.string(),
    before_attachment_ids: collaborationAttachmentIds.nullish(), after_attachment_ids: collaborationAttachmentIds.nullish(),
  })),
}).refine((value) => new Set(value.items.map((item) => item.event_id)).size === value.items.length &&
  new Set(value.items.map((item) => item.event_seq)).size === value.items.length);

export const CollaborationMentionTargetsSchema = z.object({
  execution_view_version: CollaborationExecutionViewVersionSchema.optional(),
  protocol_version: z.literal(2), issue_id: uuid, participants: z.array(CollaborationAccountSummarySchema), can_submit_commands: z.boolean(),
  targets: z.array(z.object({
    target_id: uuid, kind: z.enum(["agent", "squad"]), resource_id: uuid, name: z.string(),
    target_epoch: positiveVersion, config_version: positiveVersion, queue_state: z.enum(["active", "paused"]),
    hold_reason: CollaborationTargetHoldReasonSchema.nullable(), hold_version: positiveVersion,
    waiting_reason: z.string(), execution_available: z.literal(false),
  })).refine(uniqueTargets),
}).refine((value) => new Set(value.participants.map((item) => item.user_id.toLowerCase())).size === value.participants.length && new Set(value.targets.map((item) => item.target_id)).size === value.targets.length);

const commentReceipt = z.object({
  status: z.number().int(), code: z.string().min(1), protocol_version: z.literal(2),
  request_id: uuid.optional(), action: z.string().optional(),
  issue_id: uuid, comment_id: uuid, comment_revision: positiveVersion, event_id: uuid.nullish(), event_seq: positiveVersion.nullish(),
  information_request_id: informationRequestId.nullable().optional(),
  targets: z.array(targetResult).refine(uniqueTargets),
  attachment_ids: collaborationAttachmentIds.optional(),
}).refine((value) => {
  if (value.status >= 400) {
    const expectedStatus: Record<string, number> = { stale_comment_revision: 409, comment_deleted: 409, forbidden: 403, not_found: 404, invalid_comment_request: 400 };
    return value.status === expectedStatus[value.code] &&
      value.request_id !== undefined && (value.action === "edit_comment" || value.action === "delete_comment") &&
      (value.code !== "invalid_comment_request" || value.action === "edit_comment") &&
      value.event_id == null && value.event_seq == null && value.targets.length === 0;
  }
  if (value.code === "unchanged") {
    return value.status === 200 && value.event_id == null && value.event_seq == null && value.targets.length === 0;
  }
  return value.event_id != null && value.event_seq != null && value.targets.every((item) => item.state === "waiting" ? item.target_id !== null && item.command_id !== null && item.command_sequence !== undefined : item.command_id === null);
});

// Retirement is a durable outcome without a fabricated comment or revision.
const removedCommentReceipt = z.object({
  protocol_version: z.literal(2), issue_id: uuid, status: z.literal(410), code: z.literal("collaboration_ai_removed"),
  request_id: uuid.optional(), action: z.string().optional(), comment_id: z.null(), comment_revision: z.never().optional(),
  event_id: z.null().optional(), event_seq: z.never().optional(), targets: z.array(z.never()).length(0),
  attachment_ids: z.never().optional(),
});
export const CollaborationCommentReceiptSchema = z.union([removedCommentReceipt, commentReceipt]);

export const CollaborationCommentInputSchema = z.object({
  execution_view_version: CollaborationExecutionViewVersionSchema.optional(),
  information_request_id: informationRequestId.nullable().optional(),
  content: z.string().trim().min(1), parent_id: uuid.nullable(), suppressed_target_ids: z.array(uuid),
  draft_id: uuid.optional(), attachment_ids: collaborationAttachmentIds.optional(),
  expected_lifecycle_epoch: positiveVersion,
  expected_participant_epoch: positiveVersion.nullable(), expected_account_epoch: positiveVersion.nullable(),
  target_versions: z.array(z.object({ target_id: uuid, expected_target_epoch: positiveVersion, expected_config_version: positiveVersion })),
  test_subject: CollaborationTestSubjectSchema.optional(),
}).refine((input) => input.test_subject === undefined || input.execution_view_version === 6 && input.expected_participant_epoch !== null &&
  input.expected_account_epoch !== null && input.target_versions.length > 0);
export type CollaborationCommentInput = z.infer<typeof CollaborationCommentInputSchema>;

export const CollaborationNotificationSchema = z.object({
  id: uuid, issue_id: uuid.nullable(), event_seq: positiveVersion, kind: z.string(), is_mention: z.boolean(),
  source_kind: z.enum(["issue", "comment", "body"]), source_id: uuid.nullable(), issue_title: z.string().nullable(),
  workspace_id: uuid.nullish().catch(undefined),
  issue_status: z.string().min(1).nullish().catch(undefined),
  workspace_name: z.string().min(1).nullish().catch(undefined),
  // Personal pin/snooze state is additive: a malformed field is dropped, and a
  // stale or missing revision is answered by the server's 409 conflict.
  pinned_at: timestamp.nullish().catch(undefined), pin_revision: z.number().int().nonnegative().optional().catch(undefined),
  snoozed_until: timestamp.nullish().catch(undefined), snooze_revision: z.number().int().nonnegative().optional().catch(undefined),
  snooze_note: z.string().max(200).nullish().catch(undefined),
  // Additive so installed clients can keep opening the issue without run support.
  run_id: uuid.optional(),
  information_handoff_id: uuid.refine((value) => value !== "00000000-0000-0000-0000-000000000000").nullish().catch(undefined),
  information_preview: z.string().refine((value) => Array.from(value).length <= 240).nullish().catch(undefined),
  can_open: z.boolean(), created_at: timestamp, read_at: timestamp.nullable(), archived_at: timestamp.nullable(),
}).refine((value) => value.kind !== "removed" || value.can_open === false)
  .refine((value) => value.can_open ? value.issue_id !== null && value.issue_title !== null && (value.source_kind !== "comment" || value.source_id !== null) : value.issue_title === null && value.source_kind === "issue" && value.source_id === null)
  .refine((value) => value.run_id === undefined || (value.can_open && !value.is_mention &&
    value.source_kind === "issue" && value.source_id === null && ["ai_completed", "ai_failed", "ai_stopped"].includes(value.kind)))
  .transform(({ information_handoff_id, information_preview, issue_status, workspace_name, workspace_id,
    pinned_at, pin_revision, snoozed_until, snooze_revision, snooze_note, ...value }) => ({ ...value,
    ...(value.can_open && value.kind !== "removed" && issue_status ? { issue_status } : {}),
    ...(value.can_open && value.kind !== "removed" && workspace_id ? { workspace_id } : {}),
    ...(value.can_open && value.kind !== "removed" && workspace_name ? { workspace_name } : {}),
    ...(value.can_open && value.kind !== "removed" ? {
      ...(pinned_at !== undefined ? { pinned_at } : {}),
      ...(pin_revision !== undefined ? { pin_revision } : {}),
      ...(snoozed_until !== undefined ? { snoozed_until } : {}),
      ...(snooze_revision !== undefined ? { snooze_revision } : {}),
      ...(snooze_note !== undefined ? { snooze_note } : {}),
    } : {}),
    ...(information_handoff_id && value.can_open && !value.is_mention && value.source_kind === "issue" && value.source_id === null &&
      value.run_id === undefined && ["information_requested", "information_returned"].includes(value.kind)
      ? { information_handoff_id, ...(information_preview != null ? { information_preview } : {}) } : {}),
  }));
export function matchesCollaborationNotificationView(
  item: { read_at: string | null; archived_at: string | null; snoozed_until?: string | null },
  view: CollaborationNotificationView | undefined,
): boolean {
  switch (view) {
    case "unread": return item.archived_at === null && item.read_at === null && item.snoozed_until == null;
    case "all": return item.archived_at === null && item.snoozed_until == null;
    case "snoozed": return item.archived_at === null && item.snoozed_until != null;
    case "archived": return item.archived_at !== null;
    default: return true;
  }
}
export function validPinnedNotificationRepresentatives(
  items: readonly z.infer<typeof CollaborationNotificationSchema>[] | undefined,
  view: CollaborationNotificationView | undefined,
): boolean {
  if (items === undefined) return true;
  return items.length <= 50 && items.every((item) =>
    item.can_open && item.kind !== "removed" && item.issue_id !== null && item.archived_at === null &&
    item.pinned_at != null && item.snoozed_until == null &&
    matchesCollaborationNotificationView(item, view)) &&
    new Set(items.map((item) => item.issue_id)).size === items.length;
}
export const CollaborationNotificationsSchema = z.object({
  items: z.array(CollaborationNotificationSchema), unread_count: z.number().int().nonnegative().safe(), next_cursor: z.string().max(2048).nullable(),
  pinned_items: z.array(CollaborationNotificationSchema).max(50).optional(),
  view: z.enum(COLLABORATION_NOTIFICATION_VIEWS).optional(),
  window_version: z.literal(1).optional(), anchor_id: uuid.nullable().optional(),
  position_cursor: z.string().min(1).max(2048).optional(), newer_cursor: z.string().max(2048).nullable().optional(),
}).refine((value) => value.items.every((item) => matchesCollaborationNotificationView(item, value.view)) &&
  validPinnedNotificationRepresentatives(value.pinned_items, value.view));
export const CollaborationNotificationReceiptSchema = z.object({ id: uuid, read_at: timestamp.nullable(), archived_at: timestamp.nullable() });
export const CollaborationNotificationBatchReceiptSchema = z.object({
  updated_count: z.number().int().nonnegative().safe(),
  unread_count: z.number().int().nonnegative().safe(),
});

function parse<T>(data: unknown, schema: z.ZodType<T>, endpoint: string): T | null {
  return parseWithFallback<T | null>(data, schema, null, { endpoint, redact: true });
}
export const parseCollaborationComments = (data: unknown) => parse(data, CollaborationCommentsSchema, "collaboration comments");
export const parseCollaborationComment = (data: unknown) => parse(data, CollaborationCommentSchema, "collaboration comment");
export const parseCollaborationCommentHistory = (data: unknown) => parse(data, CollaborationCommentHistorySchema, "collaboration comment history");
export const parseCollaborationMentionTargets = (data: unknown) => parse(data, CollaborationMentionTargetsSchema, "collaboration mention targets");
export const parseCollaborationCommentReceipt = (data: unknown) => parse(data, CollaborationCommentReceiptSchema, "collaboration comment receipt");
export function parseCollaborationNotifications(data: unknown, requestedView?: CollaborationNotificationView) {
  // Old servers ignore new filters, including when returning an empty page.
  // Only All shares the legacy unarchived selection and can omit its marker.
  const schema = requestedView === undefined ? CollaborationNotificationsSchema : CollaborationNotificationsSchema.refine((value) =>
    (value.view === requestedView || requestedView === "all" && value.view === undefined) &&
    value.items.every((item) => matchesCollaborationNotificationView(item, requestedView)) &&
    validPinnedNotificationRepresentatives(value.pinned_items, requestedView));
  return parse(data, schema, "collaboration notifications");
}
export const parseCollaborationNotificationReceipt = (data: unknown) => parse(data, CollaborationNotificationReceiptSchema, "collaboration notification receipt");
export const parseCollaborationNotificationBatchReceipt = (data: unknown) => parse(data, CollaborationNotificationBatchReceiptSchema, "collaboration notification batch receipt");
export type CollaborationComment = z.infer<typeof CollaborationCommentSchema>;
export type CollaborationComments = z.infer<typeof CollaborationCommentsSchema>;
export type CollaborationMentionTargets = z.infer<typeof CollaborationMentionTargetsSchema>;
export type CollaborationCommentReceipt = z.infer<typeof CollaborationCommentReceiptSchema>;
export function matchesCollaborationCommentAttachments(receipt: CollaborationCommentReceipt, expected: string[] | undefined): boolean {
  if (expected === undefined) return true;
  const actual = receipt.attachment_ids ?? [];
  return actual.length === expected.length && actual.every((id) => expected.includes(id));
}
export type CollaborationNotification = z.infer<typeof CollaborationNotificationSchema>;
export type CollaborationNotifications = z.infer<typeof CollaborationNotificationsSchema>;
export type CollaborationNotificationBatchReceipt = z.infer<typeof CollaborationNotificationBatchReceiptSchema>;
