import { z } from "zod";
import { parseWithFallback } from "../api/schema";
import { adminReasonSchema, adminVersionSchema } from "./control-schema";
import { observationInstant, observationPage } from "./observability-schema";
import { adminOperationSchema, operationConfirmation, operationState } from "./operation-schema";

export const inboxCategories = ["pending", "overdue", "unavailable", "failed"] as const;
export const inboxReviewActions = ["claim", "handoff", "review", "offer", "accept", "return"] as const;
export const inboxProgress = ["unclaimed", ...inboxReviewActions] as const;
export const inboxReviewChangeSchema = z.object({
  action: z.enum(inboxReviewActions), expectedVersion: adminVersionSchema, expectedReviewId: z.uuid().nullable(), reason: adminReasonSchema,
  recipientId: z.uuid().optional(), handoffNote: adminReasonSchema.optional(),
}).refine(input => input.action === "offer"
  ? !!input.recipientId && !!input.handoffNote
  : input.recipientId === undefined && input.handoffNote === undefined);
export type InboxReviewChange = z.output<typeof inboxReviewChangeSchema>;

const item = z.object({
  id: z.uuid(), category: z.enum([...inboxCategories, "confirmed"]), version: adminVersionSchema,
  target_id: z.uuid(), target_kind: z.string(), installation_id: z.uuid().nullable(),
  kind: z.string(), state: operationState, confirmation: operationConfirmation, result_code: z.string(),
  accepted_at: observationInstant, ack_deadline: observationInstant.nullable(),
  actor_name: z.string().nullable(), own_operation: z.boolean(),
  review: z.enum(inboxProgress), review_id: z.uuid().nullable(),
  handoff_peer_name: z.string().nullish(), handoff_note: adminReasonSchema.nullish(),
  reviewer_name: z.string().nullable(), reviewed_at: observationInstant.nullable(), allowed_actions: z.array(z.enum(inboxReviewActions)),
}).refine(value => (value.review === "unclaimed") === (value.review_id === null)).transform(value => ({
  id: value.id, category: value.category, version: value.version,
  targetId: value.target_id, targetKind: value.target_kind, installationId: value.installation_id,
  kind: value.kind, state: value.state, confirmation: value.confirmation, resultCode: value.result_code,
  acceptedAt: value.accepted_at, ackDeadline: value.ack_deadline,
  actorName: value.actor_name, ownOperation: value.own_operation,
  review: value.review, reviewId: value.review_id, reviewerName: value.reviewer_name,
  handoffPeerName: value.handoff_peer_name ?? null, handoffNote: value.handoff_note ?? null,
  reviewedAt: value.reviewed_at, allowedActions: value.allowed_actions,
}));
const page = z.object({ ...observationPage, items: z.array(item).max(100) }).transform(value => ({
  scope: value.scope, asOf: value.as_of, dataQuality: value.data_quality, nextCursor: value.next_cursor, items: value.items,
}));
const result = z.object({ operation: adminOperationSchema, target: z.object({ id: z.uuid() }) });
export type AdminInboxItem = z.output<typeof item>;
export const parseAdminInbox = (value: unknown) => parseWithFallback<z.output<typeof page> | null>(value, page, null, { endpoint: "GET /api/admin/operation-inbox", redact: true });
export const parseAdminInboxReview = (value: unknown) => parseWithFallback<z.output<typeof result> | null>(value, result, null, { endpoint: "POST /api/admin/operation-inbox/:id/:action", redact: true });
