import { z } from "zod";
import type { DeliveryCompletionBinding } from "../types";
import { parseWithFallback } from "../api/schema";
import { isReservedSlug } from "../paths/reserved-slugs";
import type { IssuePriority } from "../types/issue";
import { ISSUE_PROPERTY_TYPES, parseActorRef, type IssuePropertyValue } from "../types/property";
import { CollaborationStageRefusalFieldsSchema, parseCollaborationStageRefusalFields } from "./stage-schema";
import { nonnegativeVersion, positiveVersion } from "./version";
import { CollaborationAccountSummarySchema } from "./account-schema";
import { CollaborationAIPolicySchema, CollaborationDeliverySummarySchema, CollaborationDeliveryConfirmationSchema } from "./delivery-schema";
import { CollaborationInformationBlockSchema, CollaborationInformationWorkflowSchema,
  CollaborationInformationRepairStatusOptionsSchema, CollaborationInformationRepairConfirmationSchema,
  collaborationInformationTextValid, type CollaborationInformationRepairSelection } from "./information-schema";
export { CollaborationAccountSummarySchema } from "./account-schema";

const statusCategory = z.enum(["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"]);
const legacyStatusAction = z.enum(["change_status", "complete", "cancel", "reopen", "request_information", "return_information", "submit_acceptance", "return_acceptance"]);
const statusAction = z.union([legacyStatusAction, z.literal("repair_information")]);

export type CollaborationStatusAction = z.infer<typeof statusAction>;
export type CollaborationLifecycleAction = Extract<CollaborationStatusAction, "complete" | "cancel" | "reopen">;

const accountSummary = CollaborationAccountSummarySchema;

const sourceWorkspaceSummary = z.object({
  id: z.string().uuid(),
  name: z.string().catch(""),
  identifier: z.string().catch(""),
});

export const CollaborationRecipientSchema = z.object({
  issue_id: z.string().uuid().nullable(),
  source_workspace_id: z.string().uuid(),
  recipient: accountSummary,
});

export type CollaborationRecipient = z.infer<typeof CollaborationRecipientSchema>;

/** Resolution only confirms an account; invitation and transfer remain explicit writes. */
export type CollaborationRecipientInput = {
  kind: "username" | "email" | "user_id";
  value: string;
} & (
  | { issueId: string; sourceWorkspaceId?: never }
  | { sourceWorkspaceId: string; issueId?: never }
);

/** A picker row. `external` is null when the caller may not learn source membership. */
// Keep this projection stricter than the historical account summary: a search
// row is a new, server-controlled contract, so malformed display fields are
// dropped rather than silently turned into an invented placeholder.
export const CollaborationRecipientAccountSchema = z.object({
  user_id: z.string().uuid(),
  name: z.string(),
  avatar_url: z.string(),
  external: z.boolean().nullable(),
});
export type CollaborationRecipientAccount = z.infer<typeof CollaborationRecipientAccountSchema>;

// One malformed account is dropped instead of emptying the list; a missing or
// non-array list still makes the whole page unavailable.
const recipientAccounts = z.array(z.unknown()).transform((items) => items.flatMap((item) => {
  const parsed = CollaborationRecipientAccountSchema.safeParse(item);
  return parsed.success ? [parsed.data] : [];
}));

export const CollaborationRecipientSearchSchema = z.object({
  issue_id: z.string().uuid().nullable(),
  source_workspace_id: z.string().uuid(),
  // An unknown scope gets the narrower related-only explanation.
  scope: z.enum(["directory", "related"]).catch("related"),
  source_member: z.boolean(),
  recent: recipientAccounts,
  recipients: recipientAccounts,
  next_cursor: z.string().min(1).nullable(),
}).transform((page): typeof page => {
  if (page.source_member) {
    // A source member must receive a boolean membership projection. Drop a
    // malformed null row instead of rendering an account with ambiguous scope.
    return { ...page, recent: page.recent.filter((account) => account.external !== null), recipients: page.recipients.filter((account) => account.external !== null) };
  }
  // Membership is disclosed only to source members, whatever the server sent.
  return { ...page, recent: page.recent.map((account) => ({ ...account, external: null })), recipients: page.recipients.map((account) => ({ ...account, external: null })) };
});

export type CollaborationRecipientSearch = z.infer<typeof CollaborationRecipientSearchSchema>;

/** Lists picker candidates by name; exact identifiers still go through resolution. */
export type CollaborationRecipientSearchInput = {
  q?: string;
  cursor?: string;
  limit?: number;
  membersOnly?: boolean;
} & (
  | { issueId: string; sourceWorkspaceId?: never }
  | { sourceWorkspaceId: string; issueId?: never }
);

const labelSummary = z.object({
  id: z.string().uuid(),
  name: z.string(),
  color: z.string(),
});

const labelSummaries = z.array(labelSummary).refine(
  (items) => new Set(items.map((item) => item.id.toLowerCase())).size === items.length,
  "Label identities must be unique",
);

// Ordinary catalog schemas default missing fields and drop unsupported values.
// Editing a private issue requires a complete, unambiguous definition instead.
const propertyDefinition = z.object({
  id: z.string().uuid(),
  name: z.string(),
  type: z.enum(ISSUE_PROPERTY_TYPES),
  icon: z.string().catch(""),
  config: z.object({
    options: z.array(z.object({ id: z.string().min(1), name: z.string(), color: z.string() })).optional(),
  }),
  archived: z.boolean(),
}).refine(
  (definition) => {
    const options = definition.config.options;
    if (definition.type !== "select" && definition.type !== "multi_select") return options === undefined;
    return options !== undefined && options.length > 0 && new Set(options.map((option) => option.id)).size === options.length;
  },
  "Property options must match the definition type and have unique identities",
);

const propertyDefinitions = z.array(propertyDefinition).refine(
  (items) => new Set(items.map((item) => item.id.toLowerCase())).size === items.length,
  "Property identities must be unique",
);

export type CollaborationPropertyDefinition = z.infer<typeof propertyDefinition>;
export type CollaborationLabel = z.infer<typeof labelSummary>;

const propertyValues = z.record(
  z.string().uuid(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
).refine(
  (values) => new Set(Object.keys(values).map((id) => id.toLowerCase())).size === Object.keys(values).length,
  "Property value identities must be unique",
);

const actorValue = z.string().refine((value) => {
  const reference = parseActorRef(value);
  return reference !== null && z.uuid().safeParse(reference.id).success;
}, "Actor reference must contain a member UUID");

export function collaborationPropertyValueMatchesDefinition(value: IssuePropertyValue, definition: CollaborationPropertyDefinition): boolean {
  switch (definition.type) {
    case "text":
    case "url": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "checkbox": return typeof value === "boolean";
    case "date": return z.iso.date().safeParse(value).success;
    case "select": return typeof value === "string" && definition.config.options?.some((option) => option.id === value) === true;
    case "multi_select": return Array.isArray(value) && value.length > 0 && value.every((id) => definition.config.options?.some((option) => option.id === id) === true);
    case "actor": return actorValue.safeParse(value).success;
    case "multi_actor": return Array.isArray(value) && value.every((item) => actorValue.safeParse(item).success);
    default: return false;
  }
}

export const CollaborationPropertyPatchSchema = z.record(
  z.uuid(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
).refine((values) => new Set(Object.keys(values).map((id) => id.toLowerCase())).size === Object.keys(values).length);

const sourceReference = z.object({ id: z.uuid(), name: z.string(), identifier: z.string().optional() });
const projectReference = z.object({ id: z.uuid(), name: z.string(), icon: z.string().nullable().optional() });
const iterationReference = sourceReference.extend({ revision: positiveVersion, status: z.enum(["planned", "active", "completed", "cancelled"]) });
export const CollaborationSourceOptionsSchema = z.object({
  projects: z.array(projectReference), parents: z.array(sourceReference), parents_truncated: z.boolean(),
  iterations: z.array(iterationReference), iterations_enabled: z.boolean(),
}).refine((value) => [value.projects, value.parents, value.iterations].every((items) => new Set(items.map((item) => item.id.toLowerCase())).size === items.length));
export const CollaborationSourceStructureSchema = z.object({
  issue_revision: positiveVersion, project: sourceReference.nullable(), parent_issue: sourceReference.nullable(),
  iteration: iterationReference.nullable(), stage: z.number().int().min(1).max(2147483647).nullable(),
});
export type CollaborationSourceOptions = z.infer<typeof CollaborationSourceOptionsSchema>;
export type CollaborationSourceStructure = z.infer<typeof CollaborationSourceStructureSchema>;
export const CollaborationOrdinaryChildrenSchema = z.object({
  items: z.array(z.object({
    id: z.uuid().transform((id) => id.toLowerCase()), identifier: z.string().min(1),
    title: z.string(), can_open: z.boolean(),
  })),
  source_workspace_slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .refine((slug) => !isReservedSlug(slug)).nullable(),
}).refine((children) => new Set(children.items.map((child) => child.id)).size === children.items.length &&
  children.items.every((child) => child.can_open === (children.source_workspace_slug !== null)),
"Ordinary children require unique identities and consistent source access");
export type CollaborationOrdinaryChildren = z.infer<typeof CollaborationOrdinaryChildrenSchema>;
export const CollaborationFieldCatalogSchema = z.object({
  labels: labelSummaries,
  properties: propertyDefinitions.refine((items) => items.every((item) => item.archived === false), "Editing options must be active"),
});

export const CollaborationFieldOptionsSchema = CollaborationFieldCatalogSchema.extend({
  issue_id: z.string().uuid(),
  source_workspace_id: z.string().uuid(),
  collaboration_revision: positiveVersion,
  source_options: CollaborationSourceOptionsSchema.optional(),
});

export type CollaborationFieldOptions = z.infer<typeof CollaborationFieldOptionsSchema>;

// The open top of the information request chain. A malformed present value
// makes the issue unavailable: its requester decides where a return lands.
const informationRequest = z.object({
  id: z.string().uuid(),
  requester: accountSummary,
  recipient: accountSummary,
  note: z.string().catch(""),
  // Null when the source has no valid restore target; the return is unavailable.
  return_status: z.string().min(1).nullable(),
  return_status_fallback: z.boolean(),
  created_at: z.string().datetime({ offset: true }),
  block: CollaborationInformationBlockSchema.optional(),
}).refine((value) => value.block?.state !== "complete" || collaborationInformationTextValid(value.note));

export const CollaborationIssueSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  human_delivery_version: z.literal(1).optional().catch(undefined),
  personal_work_issue_version: z.literal(1).optional().catch(undefined),
  personal_work_inputs_version: z.literal(1).optional().catch(undefined),
  ai_policy: CollaborationAIPolicySchema.nullish(),
  // Legacy ai_policy is an inert compatibility projection, not knowledge intent.
  legacy_knowledge_excluded: z.boolean().optional().default(true),
  delivery: CollaborationDeliverySummarySchema.optional(),
  // Absence on an older server is unknown, not a date-clear instruction.
  start_date: z.iso.date().nullish(),
  due_date: z.iso.date().nullish(),
  status: z.string().min(1),
  status_category: statusCategory,
  priority: z.string(),
  // Missing metadata is unknown on older servers, never an empty edit baseline.
  labels: labelSummaries.optional(),
  properties: propertyValues.optional(),
  property_definitions: propertyDefinitions.optional(),
  source_structure: CollaborationSourceStructureSchema.optional(),
  // An older server may omit this projection; absence never means no children.
  ordinary_children: CollaborationOrdinaryChildrenSchema.optional(),
  source_workspace: sourceWorkspaceSummary,
  creator: accountSummary,
  handler: accountSummary,
  collaboration_revision: positiveVersion,
  lifecycle_epoch: positiveVersion,
  realtime: z.strictObject({ event_seq: nonnegativeVersion, authority_epoch: positiveVersion }).optional(),
  write_context: z.object({
    participant_epoch: positiveVersion,
    account_epoch: positiveVersion,
  }).nullish(),
  session: z.object({
    id: z.string().uuid(),
    queue_state: z.enum(["paused", "active", "closed"]),
    control_version: positiveVersion,
  }).optional(),
  // Retired execution metadata is ignored, including malformed old projections.
  // Human writes still require the independent versioned contract below.
  execution: z.unknown().optional().transform(() => null),
  capabilities: z.object({
    reference: z.boolean(), read: z.boolean(), comment: z.boolean(),
    control_ai: z.boolean().catch(false), submit_command: z.boolean().catch(false),
    invite: z.boolean(), transfer: z.boolean(), remove_participants: z.boolean(),
    leave: z.boolean(), edit: z.boolean(), edit_source_structure: z.boolean(),
    reorder: z.boolean(), change_status: z.boolean(), complete: z.boolean(),
    cancel: z.boolean(), reopen: z.boolean(), resolve_thread: z.boolean(), react: z.boolean(),
    // Directed handoffs are explicit-true only; an older server omits them.
    request_information: z.boolean().catch(false),
    return_information: z.boolean().catch(false),
    submit_acceptance: z.boolean().catch(false),
    return_acceptance: z.boolean().optional(),
    change_ai_policy: z.boolean().optional(),
  }),
  current_information_request: informationRequest.nullish(),
  information_workflow: CollaborationInformationWorkflowSchema.optional(),
}).refine((issue) => {
  const delivery = issue.delivery;
  if (delivery === undefined) return true;
  return [delivery.current, delivery.latest].every((item) => item === null || item.issue_id === issue.id.toLowerCase() &&
    (item.lifecycle_epoch === null || BigInt(item.lifecycle_epoch) <= BigInt(issue.lifecycle_epoch))) &&
    (delivery.current === null || delivery.current.lifecycle_epoch === null || delivery.current.lifecycle_epoch === issue.lifecycle_epoch) &&
    (delivery.current === null || !["done", "cancelled"].includes(issue.status_category));
}, "Delivery must belong to this issue and lifecycle").refine((issue) => issue.ordinary_children?.items.every((child) => child.id !== issue.id.toLowerCase()) !== false,
  "An ordinary child cannot be its shared parent").refine((issue) => {
  const values = issue.properties;
  const definitions = issue.property_definitions;
  if (values === undefined || definitions === undefined) return values === undefined && definitions === undefined;
  const byId = new Map(definitions.map((definition) => [definition.id.toLowerCase(), definition]));
  const entries = Object.entries(values);
  return entries.length === definitions.length && entries.every(([id, value]) => {
    const definition = byId.get(id.toLowerCase());
    return definition !== undefined && collaborationPropertyValueMatchesDefinition(value, definition);
  });
}, "Current property values require matching definitions and value types").transform((issue) => ({
  ...issue,
  // Retired execution metadata never grants authority or blocks human reads.
  capabilities: Object.fromEntries(Object.entries(issue.capabilities).map(([key, value]) => [key,
    ["reference", "read"].includes(key) ? value : ["control_ai", "submit_command", "change_ai_policy"].includes(key) ? false : issue.human_delivery_version === 1 && value === true,
  ])) as typeof issue.capabilities,
}));

export type CollaborationIssue = z.infer<typeof CollaborationIssueSchema>;

export const CollaborationWorkbenchSchema = z.object({
  items: z.array(z.object({
    id: z.string().uuid(), title: z.string(), status: z.string(),
    status_category: z.string(), priority: z.string(),
    collaboration_revision: positiveVersion,
    updated_at: z.string().datetime({ offset: true }),
    pinned_at: z.string().datetime({ offset: true }).nullish().transform((value) => value ?? null),
    snoozed_until: z.string().datetime({ offset: true }).nullish().transform((value) => value ?? null),
    snooze_note: z.string().nullish().transform((value) => value ?? ""),
    reminded_at: z.string().datetime({ offset: true }).nullish().transform((value) => value ?? null),
    archived_at: z.string().datetime({ offset: true }).nullish().transform((value) => value ?? null),
    source_workspace: sourceWorkspaceSummary,
    handler: accountSummary,
  })),
  total: z.number().int().nonnegative().safe(),
  snoozed_count: z.number().int().nonnegative().safe().optional(),
  archived_count: z.number().int().nonnegative().safe().optional(),
  next_cursor: z.string().max(512).nullable(),
});

export type CollaborationWorkbench = z.infer<typeof CollaborationWorkbenchSchema>;

export const CollaborationWorkbenchTriageSchema = z.object({
  issue_id: z.string().uuid(),
  pinned_at: z.string().datetime({ offset: true }).nullable(),
  snoozed_until: z.string().datetime({ offset: true }).nullable(),
  snooze_note: z.string().nullish().transform((value) => value ?? ""),
  reminded_at: z.string().datetime({ offset: true }).nullable(),
  archived_at: z.string().datetime({ offset: true }).nullable(),
});

export type CollaborationWorkbenchTriage = z.infer<typeof CollaborationWorkbenchTriageSchema>;

export const LegacyCollaborationStatusOptionsSchema = z.object({
  action: legacyStatusAction,
  status_options_version: z.string().regex(/^[a-f0-9]{64}$/),
  default_status: z.string().min(1),
  options: z.array(z.object({
    key: z.string().min(1),
    name: z.string(),
    category: statusCategory,
  })).min(1),
}).refine(
  (value) => value.options.some((option) => option.key === value.default_status),
  "Default status must be an available option",
).refine(
  (value) => new Set(value.options.map((option) => option.key)).size === value.options.length,
  "Status option keys must be unique",
).refine(
  (value) => value.options.every((option) => {
    switch (value.action) {
      case "complete": return option.category === "done";
      case "cancel": return option.category === "cancelled";
      case "request_information": return option.category === "blocked";
      case "submit_acceptance": return option.category === "in_review";
      case "return_acceptance": return option.category === "in_progress";
      case "return_information":
        return option.category !== "done" && option.category !== "cancelled";
      case "change_status":
      case "reopen": return option.category !== "done" && option.category !== "cancelled" && option.category !== "in_review";
      default: return false;
    }
  }),
  "Status category must match the action",
).refine(
  (value) => !["request_information", "return_information", "submit_acceptance", "return_acceptance"].includes(value.action) || value.options.length === 1,
  "A directed handoff has exactly one prescribed status",
);
export const CollaborationStatusOptionsSchema = z.union([LegacyCollaborationStatusOptionsSchema, CollaborationInformationRepairStatusOptionsSchema]);

export type CollaborationStatusOptions = z.infer<typeof CollaborationStatusOptionsSchema>;

export const CollaborationOperationSchema = z.object({
  ...CollaborationStageRefusalFieldsSchema.shape,
  stage_confirmation: z.never().optional(),
  status: z.number().int().min(200).max(599).optional(),
  code: z.string().refine((value) => value.trim().length > 0, "Operation code must not be empty"),
  collaboration_revision: positiveVersion,
  status_options: CollaborationStatusOptionsSchema.nullish(),
  delivery_confirmation: CollaborationDeliveryConfirmationSchema.optional(),
  information_repair_confirmation: CollaborationInformationRepairConfirmationSchema.optional(),
}).refine((value) => parseCollaborationStageRefusalFields(value, value.code) !== null &&
  ((value.code !== "stage_incomplete" && value.code !== "stage_policy_exit_required") || value.status === 409 && value.delivery_confirmation === undefined),
  "Stage refusals require their exact status and content-free evidence shape")
  .refine((value) => value.code === "information_repaired"
    ? value.information_repair_confirmation !== undefined && value.delivery_confirmation === undefined && (value.status === undefined || value.status < 300)
    : value.information_repair_confirmation === undefined,
  "Only a confirmed information repair carries its exact content-free confirmation");

export type CollaborationOperation = z.infer<typeof CollaborationOperationSchema>;

/** Capture these versions and the request ID once for the original intent. */
export interface CollaborationWriteInput {
  requestId: string;
  expectedCollaborationRevision: string;
  expectedLifecycleEpoch: string;
  expectedParticipantEpoch: string;
  expectedAccountEpoch: string;
}

export interface CollaborationParticipantInput extends CollaborationWriteInput {
  targetUserId: string;
}

/** An ordinary transfer and an information request have different effects. */
export type CollaborationHandoffPurpose = "transfer" | "information" | "information_repair";

/** Preserve both values from the action options shown for this exact intent. */
export interface CollaborationDirectedStatusInput {
  expectedStatus: string;
  statusOptionsVersion: string;
}

export type CollaborationHandoffInput = CollaborationParticipantInput & { note: string } & (
  | { purpose: "transfer" }
  | ({ purpose: "information"; unblockCondition?: string; estimatedResolutionAt?: string } & CollaborationDirectedStatusInput)
  | ({ purpose: "information_repair"; informationRepair: CollaborationInformationRepairSelection } & CollaborationDirectedStatusInput)
);

export interface CollaborationInformationReturnInput extends CollaborationWriteInput, CollaborationDirectedStatusInput {
  informationRequestId: string;
  note: string;
}

export interface CollaborationResultInput {
  note: string;
  basis: string;
  draftId?: string;
  attachmentIds?: string[];
  sourceCommentId?: string;
}
export interface CollaborationAcceptanceInput extends CollaborationWriteInput, CollaborationDirectedStatusInput, CollaborationResultInput {}
export interface CollaborationAcceptanceReturnInput extends CollaborationWriteInput, CollaborationDirectedStatusInput {
  submissionId: string;
  targetUserId: string;
  note: string;
}

/** Omit untouched fields. Dates clear with null/empty; metadata null preserves. */
export interface CollaborationEditInput extends CollaborationWriteInput {
  title?: string;
  description?: string;
  startDate?: string | null;
  dueDate?: string | null;
  priority?: IssuePriority | null;
  /** Replaces the complete label set; [] clears it, null preserves it. */
  labelIds?: string[] | null;
  /** A per-definition patch; null at a key clears it, outer null preserves all. */
  properties?: Record<string, IssuePropertyValue | null> | null;
  projectId?: string | null;
  parentIssueId?: string | null;
  stage?: number | null;
}

export interface CollaborationIterationInput extends CollaborationWriteInput {
  iterationId: string | null;
  expectedIssueRevision: string;
  expectedIterationRevision?: string;
  iterationReason: string;
  allowCompleted?: boolean;
}

export interface CollaborationStatusInput extends CollaborationWriteInput {
  status: string;
  statusOptionsVersion: string;
}

export interface CollaborationLifecycleInput extends CollaborationStatusInput {
  action: CollaborationLifecycleAction;
  submissionId?: string;
  note?: string;
  basis?: string;
  draftId?: string;
  attachmentIds?: string[];
  sourceCommentId?: string;
  completion?: DeliveryCompletionBinding;
}

/** Null means unavailable, never an ordinary issue or an empty successful list. */
export function parseCollaborationIssue(data: unknown): CollaborationIssue | null {
  return parseWithFallback<CollaborationIssue | null>(data, CollaborationIssueSchema, null, {
    endpoint: "GET collaboration issue",
    redact: true,
  });
}

export function parseCollaborationWorkbench(data: unknown): CollaborationWorkbench | null {
  return parseWithFallback<CollaborationWorkbench | null>(data, CollaborationWorkbenchSchema, null, {
    endpoint: "GET account workbench",
    redact: true,
  });
}

export function parseCollaborationWorkbenchTriage(data: unknown): CollaborationWorkbenchTriage | null {
  return parseWithFallback<CollaborationWorkbenchTriage | null>(data, CollaborationWorkbenchTriageSchema, null, {
    endpoint: "collaboration workbench triage",
    redact: true,
  });
}

/** A missing receipt leaves the original request unconfirmed, never successful. */
export function parseCollaborationOperation(data: unknown): CollaborationOperation | null {
  return parseWithFallback<CollaborationOperation | null>(data, CollaborationOperationSchema, null, {
    endpoint: "collaboration operation",
    redact: true,
  });
}

export function parseCollaborationStatusOptions(data: unknown): CollaborationStatusOptions | null {
  return parseWithFallback<CollaborationStatusOptions | null>(data, CollaborationStatusOptionsSchema, null, {
    endpoint: "collaboration status options",
    redact: true,
  });
}

export function parseCollaborationRecipient(data: unknown): CollaborationRecipient | null {
  return parseWithFallback<CollaborationRecipient | null>(data, CollaborationRecipientSchema, null, {
    endpoint: "collaboration recipient resolution",
    redact: true,
  });
}

export function parseCollaborationRecipientSearch(data: unknown): CollaborationRecipientSearch | null {
  return parseWithFallback<CollaborationRecipientSearch | null>(data, CollaborationRecipientSearchSchema, null, {
    endpoint: "collaboration recipient search",
    redact: true,
  });
}

export function parseCollaborationFieldOptions(data: unknown): CollaborationFieldOptions | null {
  return parseWithFallback<CollaborationFieldOptions | null>(data, CollaborationFieldOptionsSchema, null, {
    endpoint: "collaboration field options",
    redact: true,
  });
}
