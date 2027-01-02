import {
  CommentRequestKeySchema, CommentWriteIdentitySchema, CommentDelegationReceiptSchema,
  ConfirmedCommentWriteSchema, ConfirmedCommentTriggerPreviewSchema,
  ConfirmedIssueCreateSchema, ConfirmedChatSessionCreateSchema, ConfirmedChatSendSchema,
  IssueWriteIdentitySchema, ChatSessionWriteIdentitySchema, ChatSendIdentitySchema, ConfirmedIssueCandidatesSchema,
} from "./selection-write-schema";
import type {
  KnowledgeFolder,
  KnowledgeDocument,
  KnowledgeTagCount,
  KnowledgeCounts,
  KnowledgeDistillResult,
  CreateKnowledgeFolderRequest,
  UpdateKnowledgeFolderRequest,
  ListKnowledgeDocumentsParams,
  CreateKnowledgeDocumentRequest,
  UpdateKnowledgeDocumentRequest,
  PublishKnowledgeDraftRequest,
  MergeKnowledgeDraftRequest,
  DistillKnowledgeRequest,
  KnowledgeDistillationJob,
  ListKnowledgeDistillationJobsParams,
} from "../types/knowledge";
import {
  KnowledgeFolderSchema,
  ListKnowledgeFoldersResponseSchema,
  KnowledgeDocumentSchema,
  ListKnowledgeDocumentsResponseSchema,
  ListKnowledgeTagsResponseSchema,
  KnowledgeCountsSchema,
  KnowledgeDistillResultSchema,
  KnowledgeDistillationJobSchema,
  ListKnowledgeDistillationJobsResponseSchema,
  EMPTY_KNOWLEDGE_COUNTS,
  EMPTY_KNOWLEDGE_DOCUMENT,
  EMPTY_KNOWLEDGE_FOLDER,
  EMPTY_KNOWLEDGE_DISTILL_RESULT,
  EMPTY_KNOWLEDGE_DISTILLATION_JOB,
} from "./schemas";
import type { CommentDelegationReceipt } from "../types/comment";
import { parseInboxEntryResponse, parseUnifiedActionableInboxResponse } from "./inbox-entry-schema";
import { parseCollaborationNotificationWindow, type CollaborationNotificationWindowRequest } from "../collaboration/notification-window";
import { OptionalFailureDiagnosticSchema } from "../task-failure/schema";
import type { FailureDiagnosticResponse } from "../task-failure/types";
import { hasBatchIssueMutation, isBatchUpdateComplete, parseBatchUpdateOutcome, validBatchCompletionOptions } from "./issue-batch-update";
import { parseIteration, IterationCapabilitiesSchema, IterationSettingsSchema, IterationListSchema, IterationDetailSchema, IterationIssuesSchema, IterationEventsSchema, IterationPreviewSchema, IterationWriteResultSchema, type IterationCreateInput, type IterationDraft, type IterationWriteInput } from "./iteration-schemas";
import { z } from "zod";
import { parseTaskKnowledgePreparation, TaskKnowledgeProtocolError, type TaskKnowledgePreparationView } from "../issues/task-knowledge-schema";
import { PersonalWorkCreationInputSchema, PersonalWorkInputsCreationInputSchema, parsePersonalWorkIssue, parsePersonalWorkSource, validatePersonalWorkInputsResult, type PersonalWorkCreationWireInput } from "../collaboration/personal-work-schema";
import {
  CompletionAuthorizationSchema, CompletionAuthorizationRequestSchema, CompletionBindingSchema,
  CompletionCandidatesSchema, CompletionPreviewInputSchema, CompletionPreviewSchema, CompletionReceiptSchema,
  completionUUID, completionRevision, completionReason, matchesCompletionAuthorization, matchesCompletionReceipt,
  type CompletionAuthorization, type CompletionAuthorizationRequest, type CompletionCandidates, type CompletionPreview,
  type CompletionPreviewInput, type CompletionWriteResult,
} from "../issues/completion-schema";
import { ConversionRequestSchema, parseConversionOptions, parseConversionMaterialsPage, parseConversionPreparation, parseConversionPreparationFiles, parseConversionResult,
  type ConversionRequest, type ConversionSection } from "../collaboration/conversion-schema";
import { parseCollaborationActivity } from "../collaboration/activity-schema";
import { CollaborationCompletionCandidatesSchema, AdminCollaborationCompletionCandidatesSchema, CollaborationCompletionPreviewInputSchema, CollaborationCompletionPreviewSchema,
  type CollaborationCompletionCandidates, type CollaborationCompletionPreviewInput, type CollaborationCompletionPreview, type CollaborationCompletionRead } from "../collaboration/completion-schema";
import { collaborationDeliveryRefusalStatus, parseCollaborationDeliveryHistory } from "../collaboration/delivery-schema";
import { CollaborationInformationCursorSchema, CollaborationInformationMetadataSchema, CollaborationInformationRepairSelectionSchema,
  CollaborationInformationTextSchema, parseCollaborationInformationHistory, parseCollaborationInformationDetail,
  parseCollaborationInformationAffected, type CollaborationInformationRepairSelection } from "../collaboration/information-schema";
import { parseCollaborationInformationExchange } from "../collaboration/information-exchange";
import { parseCollaborationRunRecords } from "../collaboration/run-records-schema";
import {
  CollaborationKnowledgeApproveRequestSchema, CollaborationKnowledgeDecisionRequestSchema, CollaborationKnowledgeProposalSchema,
  CollaborationKnowledgeProtocolError, CollaborationKnowledgeTargetSchema, knowledgePageQuery, knowledgeTargetsEqual, knowledgeReceiptRefusalStatus,
  parseCollaborationKnowledgeCandidates, parseCollaborationKnowledgeDetail, parseCollaborationKnowledgeReceipt, parseCollaborationKnowledgeTargetList,
  type CollaborationKnowledgeApproveRequest, type CollaborationKnowledgeDecisionRequest, type CollaborationKnowledgePageParams,
  type CollaborationKnowledgeProposal, type CollaborationKnowledgeReceipt, type CollaborationKnowledgeTarget,
} from "../collaboration/knowledge-schema";
import { ProjectKnowledgePolicyRequestSchema, KnowledgeAutomationRetryRequestSchema, parseProjectKnowledgePolicy,
  parseProjectKnowledgePolicyReceipt, parseKnowledgeAutomationJobs, parseKnowledgeAutomationRetryReceipt,
  type ProjectKnowledgePolicyRequest, type KnowledgeAutomationRetryRequest, type KnowledgeAutomationReceipt } from "../collaboration/knowledge-automation-schema";
import { parseCollaborationMemory, parseCollaborationMemoryReceipt, parseCollaborationMemoryVersion, parseCollaborationMemoryVersions,
  type CollaborationMemoryActionName, type CollaborationMemoryReceipt } from "../collaboration/memory-schema";
import { positiveVersion } from "../collaboration/version";
import { COLLABORATION_EXECUTION_VIEW_VERSION } from "../collaboration/execution-schema";
import { parseCollaborationParticipants } from "../collaboration/participant-schema";
import { CollaborationDiscussionSelectionSchema, parseCollaborationDiscussionReceipt, parseCollaborationIssueReactions, type CollaborationDiscussionSelection } from "../collaboration/discussion-schema";
import { CollaborationCreationInputSchema, parseCollaborationCreationOptions, parseCollaborationCreationResult, type CollaborationCreationInput } from "../collaboration/creation-schema";
import { COLLABORATION_ATTACHMENT_MAX_BYTES, CollaborationAttachmentUploadInputSchema, CollaborationAttachmentSelectionSchema,
  parseCollaborationAttachment, parseCollaborationAttachments, parseCollaborationDraftAttachments,
  parseCollaborationAttachmentDeliveryReceipt, parseCollaborationAttachmentCapability,
  type CollaborationAttachmentUploadInput, type CollaborationAttachmentSelection } from "../collaboration/attachment-schema";
import { PersonalAccessTokenListSchema, CreatePersonalAccessTokenResponseSchema } from "./personal-access-token-schemas";
import { IssueBudgetSchema, type IssueBudget } from "./issue-budget-schemas";
import {
  parseCollaborationIssue, parseCollaborationOperation, parseCollaborationWorkbench, parseCollaborationWorkbenchTriage, parseCollaborationStatusOptions, parseCollaborationRecipient, parseCollaborationRecipientSearch, parseCollaborationFieldOptions,
  type CollaborationWriteInput, type CollaborationParticipantInput, type CollaborationHandoffInput,
  type CollaborationInformationReturnInput, type CollaborationAcceptanceInput, type CollaborationAcceptanceReturnInput, type CollaborationEditInput, type CollaborationIterationInput, type CollaborationRecipientInput, type CollaborationRecipientSearchInput,
  type CollaborationStatusAction, type CollaborationLifecycleAction, type CollaborationStatusInput, type CollaborationLifecycleInput,
} from "../collaboration/schema";
import {
  parseCollaborationComments, parseCollaborationComment, parseCollaborationCommentHistory, parseCollaborationMentionTargets,
  parseCollaborationCommentReceipt, parseCollaborationNotifications,
  matchesCollaborationCommentAttachments,
  parseCollaborationNotificationReceipt, parseCollaborationNotificationBatchReceipt, type CollaborationCommentInput,
} from "../collaboration/content-schema";
import { isCollaborationNotificationView, type CollaborationNotificationView } from "../collaboration/notification-view";
import { RECOVERY_REQUEST_TIMEOUT_MS, withRequestDeadline, type ApiRequestOptions } from "./request-lifecycle";
import { collaborationStageErrorCode, hasCollaborationStageRefusalData } from "../collaboration/stage-schema";
export type { ApiRequestOptions } from "./request-lifecycle";
export type CompletionRequestOptions = ApiRequestOptions & { workspaceId: string };
export interface PasswordLoginOptions {
  rememberMe?: boolean;
}
import type { ProjectUpdateDraft, ProjectUpdateWriteInput, ProjectRiskSignal } from "../types/project-p1";
import { parseProjectP1, ProjectCapabilitiesSchema, ProjectPlanningTimezoneSchema, ProjectOverviewSchema,
  ProjectRiskPageSchema, ProjectUpdatesPageSchema, ProjectUpdateRevisionsPageSchema, ProjectUpdatePreviewSchema,
  ProjectUpdateWriteResultSchema, ProjectDeleteImpactSchema, ProjectExecutionEvidenceSchema } from "./project-p1-schemas";
import { parseAdminResourceList, parseAdminResourcePreview, parseAdminResourceResult, type AdminResourceKind, type AdminResourceUpload, type AdminResourcePublish, type AdminResourceWithdraw } from "../admin/resource-schema";
import type {
  TriageSettings, UpdateTriageSettingsInput, TriageListParams, TriageListResponse, TriageItem,
  CreateTriageItemInput, TriageItemHistory, TriageHistoryParams, TriageHistoryResponse,
  TriageActionInput, TriageActionResult, TriageBatchPreviewInput, TriageBatchPreview,
  TriageBatchInput, TriageBatchResult, TriageImportPreviewInput, TriageImportPreview,
  TriageImportCommitInput, TriageImportResult,
} from "../types/triage";
import {
  parseTriageResponse, TriageSettingsSchema, TriageItemSchema, TriageListResponseSchema,
  TriageItemHistorySchema, TriageHistoryResponseSchema, TriageActionResultSchema,
  TriageBatchPreviewSchema, TriageBatchResultSchema, TriageImportPreviewSchema,
  TriageImportResultSchema,
} from "./triage-schemas";
import { installationProofExpiry, type InstallationMetadataProofInput } from "./installation-metadata";
import { parseAdminInstallationTelemetry } from "../admin/installation-telemetry";
import { parseAdminInstallationList, parseAdminInstallationDetail, parseAdminUnassociatedRuntimes } from "../admin/installation-schemas";
import { parseAdminExecutionList, parseAdminExecution, parseAdminIssueList } from "../admin/execution-schemas";
import { parseAdminUsers, parseAdminUserDetail, parseAdminUserOperation, parseAdminUserOperations, type AdminUserFilters, type AdminAccountAction, type AdminAccountChange, type AdminRoleChange } from "../admin/user-schema";
import { parseAdminMe } from "../admin/schema";
import { AdminCollaborationChangeSchema, parseAdminCollaborationIssueList, parseAdminCollaborationDetail,
  parseAdminCollaborationCandidates, parseAdminCollaborationResult, matchesAdminCollaborationResult,
  AdminCollaborationMemoryPurgeSchema, parseAdminCollaborationMemoryVersions, parseAdminCollaborationMemoryResult, matchesAdminCollaborationMemoryResult,
  type AdminCollaborationChange, type AdminCollaborationMemoryPurge } from "../admin/collaboration-schema";
import { parseAdminAlertThresholdResult, type AdminAlertThresholdChange } from "../admin/alert-threshold-schema";
import { parseAdminAlertSilenceResult, type AdminAlertSilenceChange } from "../admin/alert-silence-schema";
import { parseAdminInbox, parseAdminInboxReview, type InboxReviewChange } from "../admin/operation-inbox-schema";
import { parseAdminOperation, parseAdminAdmissionResult, parseAdminCancellationResult } from "../admin/operation-schema";
import type { AdminAdmissionChange, AdminBatchAdmissionChange, AdminCollaborationGateChange, AdminExecutionCancellation } from "../admin/control-schema";
import { parseAdminCollaborationGate, parseAdminCollaborationGateResult } from "../admin/collaboration-gate-schema";
import { parseAdminOverview, parseAdminHealth, parseAdminSettings, parseAdminWorkspaces, parseAdminAudit } from "../admin/observability-schema";
import { parseAdminAgentDetail, parseAdminAgents } from "../admin/agent-schema";
import { parseAdminAlertDeliveries } from "../admin/alert-delivery-schema";
import { parseAdminAlert, parseAdminAlerts, parseAdminAlertResult, type AdminAlertChange } from "../admin/alert-schema";
import { configStore } from "../config";
import type {
  Issue,
  OptimizeIssueDescriptionRequest,
  OptimizeIssueDescriptionResponse,
  PrepareIssueDraftRequest,
  PrepareIssueDraftResponse,
  RecommendIssueCreatorsResponse,
  IssuePriority,
  CreateIssueRequest,
  MoveIssueRequest,
  UpdateIssueRequest,
  DeliveryCompletionHintRequest,
  DeliveryCompletionBinding,
  DeliveryCompletionHintResponse,
  BatchUpdateIssuesOptions,
  BatchUpdateIssuesResponse,
  GroupedIssuesResponse,
  ListIssuesResponse,
  SearchIssuesResponse,
  SearchProjectsResponse,
  UpdateMeRequest,
  CreateMemberRequest,
  UpdateMemberRequest,
  ListIssuesParams,
  ListGroupedIssuesParams,
  IssueTableFacetsRequest,
  IssueTableFacetsResponse,
  IssueTableGroupsRequest,
  IssueTableGroupsResponse,
  IssueTableRowsRequest,
  IssueTableRowsResponse,
  Agent,
  MikaBootstrapResponse,
  CreateAgentRequest,
  AgentBuilderRuntimeSwitch,
  AgentBuilderSession,
  AgentBuilderSessionSummary,
  StoredAgentDraft,
  UpdateAgentRequest,
  AgentEnvResponse,
  UpdateAgentEnvRequest,
  AgentTask,
  AgentActivityBucket,
  AgentRunCount,
  WorkspaceWorkingAgent,
  WorkspaceWorkingAgentMineRelation,
  WorkspaceWorkingAgentType,
  IssueExecutionSummary,
  AgentRuntime,
  RuntimeProfile,
  CreateRuntimeProfileRequest,
  UpdateRuntimeProfileRequest,
  InboxItem,
  InboxSnoozeReceipt,
  InboxPinReceipt,
  InboxWorkspaceUnread,
  IssueSubscriber,
  Comment,
  CommentTriggerPreview,
  IssueTriggerPreview,
  IssueTriggerPreviewParams,
  Reaction,
  IssueReaction,
  Workspace,
  WorkspaceRepo,
  WorkspaceMcpServer,
  MemberWithUser,
  User,
  Skill,
  SkillSummary,
  SkillTemplate,
  CommunitySkillCatalog,
  CommunitySkillDetail,
  McpServerTemplate,
  CreateSkillRequest,
  UpdateSkillRequest,
  SetAgentSkillsRequest,
  SetAgentRuntimeSkillEnabledRequest,
  PersonalAccessToken,
  CreatePersonalAccessTokenRequest,
  CreatePersonalAccessTokenResponse,
  RuntimeUsage,
  IssueUsageSummary,
  RuntimeHourlyActivity,
  RuntimeUsageByAgent,
  RuntimeUsageByHour,
  DashboardUsageDaily,
  DashboardUsageByAgent,
  DashboardAgentRunTime,
  DashboardRunTimeDaily,
  DashboardFailureDaily,
  DashboardFailureByAgent,
  RuntimeUpdate,
  RuntimeModelListRequest,
  RuntimeLocalSkillListRequest,
  CreateRuntimeLocalSkillImportRequest,
  RuntimeLocalSkillImportRequest,
  TimelineEntry,
  AssigneeFrequencyEntry,
  TaskMessagePayload,
  Attachment,
  ChatSession,
  ChatPinnedAgent,
  ChatMessage,
  ChatMessagesPage,
  ChatDraftRestoresResponse,
  ChatPendingTask,
  PrioritizeQueuedChatTaskResponse,
  PendingChatTasksResponse,
  HasPendingChatTasksResponse,
  SendChatMessageResponse,
  StartMikaOnboardingResponse,
  CancelTaskResponse,
  ForkTaskRequest,
  ForkTaskResponse,
  AdoptBranchResponse,
  TaskCheckpoint,
  Project,
  CreateProjectRequest,
  ConfigureProjectSquadRequest,
  UpdateProjectRequest,
  ListProjectsResponse,
  ProjectResource,
  CreateProjectResourceRequest,
  UpdateProjectResourceRequest,
  ListProjectResourcesResponse,
  Label,
  IssueProperty,
  IssuePropertyValue,
  CreatePropertyRequest,
  QuickAction,
  CreateQuickActionRequest,
  UpdateQuickActionRequest,
  ListQuickActionsResponse,
  UpdatePropertyRequest,
  ListPropertiesResponse,
  IssuePropertiesResponse,
  CreateLabelRequest,
  UpdateLabelRequest,
  ListLabelsResponse,
  ListIssueStatusesResponse,
  IssueStatusCategory,
  IssueStatusEntry,
  CreateIssueStatusRequest,
  UpdateIssueStatusRequest,
  IssueLabelsResponse,
  LabelResourceType,
  ResourceLabelsResponse,
  PinnedItem,
  CreatePinRequest,
  PinnedItemType,
  ReorderPinsRequest,
  Invitation,
  ShareLink,
  ShareLinkInfo,
  Autopilot,
  AutopilotTrigger,
  AutopilotRun,
  AutopilotQuotaUsage,
  CreateAutopilotRequest,
  UpdateAutopilotRequest,
  CreateAutopilotTriggerRequest,
  UpdateAutopilotTriggerRequest,
  ListAutopilotsResponse,
  AutopilotTemplate,
  CreateAutopilotFromTemplateRequest,
  CreateAutopilotFromTemplateResponse,
  CronPreviewResponse,
  GetAutopilotResponse,
  AutopilotCollaboratorsResponse,
  ListAutopilotRunsResponse,
  ListWebhookDeliveriesResponse,
  WebhookDelivery,
  NotificationPreferenceResponse,
  NotificationPreferences,
  PluginHookResult,
  PluginInstallation,
  PluginInstallationListResponse,
  PluginPackage,
  PluginPackageListResponse,
  PluginSurfaceLaunch,
  PluginInvocation,
  PluginMCPTool,
  PluginPreview,
  PluginTokenIssue,
  PluginPreviewRequest,
  PluginInstallRequest,
  PluginConfigRequest,
  GitHubPullRequest,
  ListGitHubInstallationsResponse,
  ListGitHubRepositoriesResponse,
  GitHubConnectResponse,
  ListVCSConnectionsResponse,
  ConnectVCSRequest,
  ConnectVCSResponse,
  ListLarkInstallationsResponse,
  BeginLarkInstallResponse,
  LarkInstallStatusResponse,
  RedeemLarkBindingTokenResponse,
  ComposioToolkit,
  ComposioConnection,
  ComposioConnectInitResponse,
  SlackInstallation,
  ListSlackInstallationsResponse,
  RegisterSlackBYORequest,
  RedeemSlackBindingTokenResponse,
  DingTalkInstallation,
  ListDingTalkInstallationsResponse,
  ListDingTalkGroupsResponse,
  ListDingTalkGroupsParams,
  RegisterDingTalkBYORequest,
  RedeemDingTalkBindingTokenResponse,
  WecomInstallation,
  ListWecomInstallationsResponse,
  RegisterWecomBYORequest,
  RedeemWecomBindingTokenResponse,
  TelegramInstallation,
  ListTelegramInstallationsResponse,
  RegisterTelegramRequest,
  RedeemTelegramBindingTokenResponse,
  Squad,
  SquadMember,
  SquadMemberStatusListResponse,
  BillingBalance,
  BillingTransactionsPage,
  BillingBatchesPage,
  BillingTopupsPage,
  BillingPriceTier,
  CreateBillingCheckoutSessionRequest,
  CreateBillingCheckoutSessionResponse,
  BillingCheckoutSessionStatus,
  CreateBillingPortalSessionResponse,
  WorkspaceSubscriptionSummary,
  IssueLimitUsage,
  WorkspaceSubscriptionPrices,
  CreateWorkspaceSubscriptionCheckoutRequest,
  CreateWorkspaceSubscriptionCheckoutResponse,
  WorkspaceSubscriptionSeatReconcileResult,
  PreviewWorkspaceSeatPurchaseRequest,
  WorkspaceSeatPurchasePreview,
  PurchaseWorkspaceSeatsRequest,
  PurchaseWorkspaceSeatsResponse,
  CreateWorkspaceSubscriptionPortalResponse,
  SourceContextPreview,
  CreateCommentSubIssueManualRequest,
  CreateCommentSubIssueAgentRequest,
  CreateCommentSubIssueRequest,
} from "../types";
import type {
  AgentApproval,
  AgentRoleTemplate,
  ApprovalStatus,
  CreateAgentFromTemplateRequest,
  CreateSquadFromTemplateRequest,
  SquadTemplate,
  StaffedSquad,
} from "../types/agent-template";
import type { OnboardingCompletionPath } from "../onboarding/types";
import type {
  CreateFeedbackResponse,
  FeedbackContext,
  FeedbackKind,
} from "../feedback/types";
import type {
  CloudRuntimeNode,
  CreateCloudRuntimeNodeRequest,
  ListCloudRuntimeNodesParams,
} from "../runtimes/cloud-runtime";
import type { DocsManifest, DocsPage, DocsSearchIndex } from "../docs/types";
import type { ChangelogFeed } from "../changelog/types";
import { parseChangelog } from "../changelog/schema";
import {
  DocsManifestSchema,
  DocsPageSchema,
  DocsSearchIndexSchema,
  EMPTY_DOCS_MANIFEST,
  EMPTY_DOCS_PAGE,
  EMPTY_DOCS_SEARCH_INDEX,
} from "../docs/schema";
import { type Logger, noopLogger } from "../logger";
import { createRequestId, createSafeId } from "../utils";
import { getCurrentSlug, getCurrentWsId } from "../platform/workspace-storage";
import { parseWithFallback } from "./schema";
import { parseIssueExecutionSummaries } from "./execution-summary-schema";
import {
  parseCreateOrUpdateTaskCodeReviewPRResponse,
  parseTaskCodeReviewComment,
  parseTaskCodeReviewFileDiff,
  parseTaskCodeReviewPRContext,
  parseTaskCodeReviewRounds,
  parseTaskCodeReviewSubmitResult,
  parseTaskCodeReviewSummary,
} from "./code-review-schemas";
import {
  parseIssueSourceSelection,
  parseSourceFileContent,
  parseSourceGitBranchesResponse,
  parseSourceGitCommitsResponse,
  parseSourceGitDiff,
  parseSourceInspection,
  parseSourceSearchResponse,
  parseSourceTreeResponse,
} from "./source-code-schemas";
import type {
  SourceFileContent,
  SourceGitBranchesResponse,
  SourceGitCommitsResponse,
  SourceGitDiff,
  SourceInspection,
  SourceSearchResponse,
  SourceTreeResponse,
} from "../types/source-code";
import type {
  CodeReviewDiffScope,
  CreateOrUpdateTaskCodeReviewPRRequest,
  CreateOrUpdateTaskCodeReviewPRResponse,
  CreateTaskCodeReviewCommentRequest,
  SubmitTaskCodeReviewRequest,
  TaskCodeReviewComment,
  TaskCodeReviewFileDiff,
  TaskCodeReviewPRContext,
  TaskCodeReviewRoundsResponse,
  TaskCodeReviewSubmitResult,
  TaskCodeReviewSummary,
  UpdateTaskCodeReviewCommentRequest,
} from "../types/code-review";
import {
  getAIAssistPlatformAdapter,
  type AIAssistServerPolicyResponse,
  type CreatorRecommendationCatalogResponse,
  type RepairMermaidRequest,
  type RepairMermaidResponse,
} from "./ai-assist-adapter";
import {
  AI_ASSIST_DRAFT_TIMEOUT_MS,
  AI_ASSIST_OPTIMIZE_TIMEOUT_MS,
  AI_ASSIST_RECOMMEND_TIMEOUT_MS,
  AIAssistStreamError,
  readOptimizeDescriptionStream,
  readPrepareDraftStream,
  readRecommendCreatorsStream,
} from "./ai-assist-stream";
import { OptimizeIssueDescriptionResponseSchema, PrepareIssueDraftResponseSchema, RecommendIssueCreatorsResponseSchema, RepairMermaidResponseSchema } from "./schemas";
import {
  AgentListSchema,
  AgentSchema,
  EMPTY_AGENT,
  AgentApprovalListResponseSchema,
  AgentApprovalSchema,
  AgentRoleTemplateListResponseSchema,
  AgentTaskListSchema,
  AttachmentResponseSchema,
  CancelTaskResponseSchema,
  ForkTaskResponseSchema,
  AdoptBranchResponseSchema,
  TaskCheckpointListSchema,
  EMPTY_TASK_CHECKPOINTS,
  TaskCheckpointBatchMapSchema,
  EMPTY_TASK_CHECKPOINT_BATCH_MAP,
  ChatDraftRestoresResponseSchema,
  ChatMessageListSchema,
  ChatMessagesPageSchema,
  ChatPendingTaskSchema,
  ChatSessionListSchema,
  ChatSessionSchema,
  PrioritizeQueuedChatTaskResponseSchema,
  SendChatMessageResponseSchema,
  StartMikaOnboardingResponseSchema,
  ChildIssuesResponseSchema,
  ChildIssueProgressResponseSchema,
  CommentsListSchema,
  CommentTriggerPreviewSchema,
  IssueTriggerPreviewSchema,
  ConfirmedIssueTriggerPreviewSchema,
  AgentRuntimeListSchema,
  CloudRuntimeNodeListSchema,
  CloudRuntimeNodeSchema,
  AgentBuilderRuntimeSwitchSchema,
  AgentBuilderSessionSchema,
  AgentBuilderSessionListSchema,
  EMPTY_AGENT_BUILDER_SESSION_LIST,
  agentBuilderRuntimeSwitchFallback,
  DashboardAgentRunTimeListSchema,
  DashboardRunTimeDailyListSchema,
  DashboardFailureDailyListSchema,
  DashboardFailureByAgentListSchema,
  DashboardUsageByAgentListSchema,
  DashboardUsageDailyListSchema,
  EMPTY_APP_CONFIG,
  EMPTY_ATTACHMENT,
  EMPTY_CHAT_MESSAGE_LIST,
  EMPTY_CHAT_PENDING_TASK,
  EMPTY_CHAT_SESSION,
  EMPTY_CHAT_SESSION_LIST,
  EMPTY_PRIORITIZE_QUEUED_CHAT_TASK_RESPONSE,
  EMPTY_CLOUD_RUNTIME_NODE,
  EMPTY_CLOUD_RUNTIME_NODE_LIST,
  EMPTY_AGENT_BUILDER_SESSION,
  EMPTY_GROUPED_ISSUES_RESPONSE,
  EMPTY_ISSUE_TABLE_FACETS_RESPONSE,
  EMPTY_ISSUE_TABLE_GROUPS_RESPONSE,
  EMPTY_ISSUE_TABLE_ROWS_RESPONSE,
  EMPTY_LIST_ISSUES_RESPONSE,
  EMPTY_SQUAD,
  EMPTY_AGENT_APPROVAL,
  EMPTY_AGENT_APPROVAL_LIST,
  EMPTY_AGENT_ROLE_TEMPLATE_LIST,
  EMPTY_SQUAD_LIST,
  EMPTY_SQUAD_TEMPLATE_LIST,
  EMPTY_STAFFED_SQUAD,
  EMPTY_SQUAD_MEMBER_STATUS_LIST,
  EMPTY_TIMELINE_ENTRIES,
  EMPTY_USER,
  EMPTY_LOGIN_RESPONSE,
  EMPTY_LIST_WEBHOOK_DELIVERIES_RESPONSE,
  EMPTY_WEBHOOK_DELIVERY,
  AppConfigSchema,
  MemberWithUserSchema,
  type AppConfigResponse,
  LoginResponseSchema,
  GroupedIssuesResponseSchema,
  IssueTableFacetsResponseSchema,
  IssueTableGroupsResponseSchema,
  IssueTableRowsResponseSchema,
  ListAutopilotsResponseSchema,
  EMPTY_LIST_AUTOPILOTS_RESPONSE,
  AutopilotSchema,
  EMPTY_AUTOPILOT,
  AutopilotRunSchema,
  AutopilotQuotaUsageSchema,
  AutopilotTemplateListResponseSchema,
  EMPTY_AUTOPILOT_TEMPLATE_LIST,
  CreateAutopilotFromTemplateResponseSchema,
  EMPTY_CREATE_AUTOPILOT_FROM_TEMPLATE_RESPONSE,
  FALLBACK_AUTOPILOT_RUN,
  CronPreviewResponseSchema,
  UNREADABLE_CRON_PREVIEW_RESPONSE,
  ListIssuesResponseSchema,
  CreateIssueResponseSchema,
  DeliveryCompletionHintResponseSchema,
  IssueSchema,
  AgentTaskSchema,
  SourceContextPreviewSchema,
  CommentSubIssueTaskResponseSchema,
  ListWebhookDeliveriesResponseSchema,
  RuntimeHourlyActivityListSchema,
  RuntimeUsageByAgentListSchema,
  RuntimeUsageByHourListSchema,
  RuntimeUsageListSchema,
  SearchIssuesResponseSchema,
  SearchProjectsResponseSchema,
  ProjectSchema,
  ListProjectsResponseSchema,
  ListProjectResourcesResponseSchema,
  SquadSchema,
  SquadListSchema,
  SquadMemberListSchema,
  SquadTemplateListResponseSchema,
  StaffedSquadSchema,
  SquadMemberStatusListResponseSchema,
  SubscribersListSchema,
  TimelineEntriesSchema,
  UserSchema,
  WebhookDeliveryResponseSchema,
  BillingBalanceSchema,
  BillingTransactionsPageSchema,
  BillingBatchesPageSchema,
  BillingTopupsPageSchema,
  BillingPriceTierListSchema,
  CreateBillingCheckoutSessionResponseSchema,
  BillingCheckoutSessionStatusSchema,
  CreateBillingPortalSessionResponseSchema,
  WorkspaceSubscriptionSummarySchema,
  IssueLimitUsageSchema,
  WorkspaceSubscriptionPricesSchema,
  CreateWorkspaceSubscriptionCheckoutResponseSchema,
  WorkspaceSubscriptionSeatReconcileResultSchema,
  WorkspaceSeatPurchasePreviewSchema,
  PurchaseWorkspaceSeatsResponseSchema,
  CreateWorkspaceSubscriptionPortalResponseSchema,
  DingTalkInstallationSchema,
  ListDingTalkInstallationsResponseSchema,
  ListDingTalkGroupsResponseSchema,
  RedeemDingTalkBindingTokenResponseSchema,
  EMPTY_DINGTALK_INSTALLATION,
  EMPTY_LIST_DINGTALK_INSTALLATIONS_RESPONSE,
  EMPTY_LIST_DINGTALK_GROUPS_RESPONSE,
  EMPTY_REDEEM_DINGTALK_BINDING_TOKEN_RESPONSE,
  WecomInstallationSchema,
  ListWecomInstallationsResponseSchema,
  RedeemWecomBindingTokenResponseSchema,
  EMPTY_WECOM_INSTALLATION,
  EMPTY_LIST_WECOM_INSTALLATIONS_RESPONSE,
  EMPTY_REDEEM_WECOM_BINDING_TOKEN_RESPONSE,
  TelegramInstallationSchema,
  ListTelegramInstallationsResponseSchema,
  RedeemTelegramBindingTokenResponseSchema,
  EMPTY_TELEGRAM_INSTALLATION,
  EMPTY_LIST_TELEGRAM_INSTALLATIONS_RESPONSE,
  EMPTY_REDEEM_TELEGRAM_BINDING_TOKEN_RESPONSE,
  EMPTY_BILLING_BALANCE,
  EMPTY_BILLING_TRANSACTIONS_PAGE,
  EMPTY_BILLING_BATCHES_PAGE,
  EMPTY_BILLING_TOPUPS_PAGE,
  EMPTY_BILLING_PRICE_TIER_LIST,
  EMPTY_CREATE_BILLING_CHECKOUT_SESSION_RESPONSE,
  EMPTY_BILLING_CHECKOUT_SESSION_STATUS,
  EMPTY_CREATE_BILLING_PORTAL_SESSION_RESPONSE,
  EMPTY_CANCEL_TASK_RESPONSE,
  EMPTY_CHAT_DRAFT_RESTORES,
  CreateFeedbackResponseSchema,
  EMPTY_CREATE_FEEDBACK_RESPONSE,
  InboxUnreadSummarySchema,
  EMPTY_INBOX_UNREAD_SUMMARY,
  InboxItemListSchema,
  InboxSnoozeReceiptSchema,
  InboxPinReceiptSchema,
  EMPTY_INBOX_ITEMS,
  NotificationPreferenceResponseSchema,
  EMPTY_NOTIFICATION_PREFERENCE_RESPONSE,
  LabelSchema,
  ListLabelsResponseSchema,
  ListIssueStatusesResponseSchema,
  IssueStatusEntrySchema,
  IssuePropertySchema,
  ListPropertiesResponseSchema,
  IssuePropertiesResponseSchema,
  QuickActionSchema,
  ListQuickActionsResponseSchema,
  QuickActionRenderSchema,
  EMPTY_QUICK_ACTION,
  EMPTY_LIST_QUICK_ACTIONS_RESPONSE,
  CommentSchema,
  EMPTY_COMMENT,
  EMPTY_ISSUE_PROPERTY,
  EMPTY_LIST_PROPERTIES_RESPONSE,
  EMPTY_ISSUE_PROPERTIES_RESPONSE,
  EMPTY_ISSUE_PULL_REQUESTS_RESPONSE,
  IssuePullRequestsResponseSchema,
  ResourceLabelsResponseSchema,
  EMPTY_LABEL,
  EMPTY_LIST_LABELS_RESPONSE,
  EMPTY_LIST_ISSUE_STATUSES_RESPONSE,
  EMPTY_ISSUE_STATUS_ENTRY,
  EMPTY_RESOURCE_LABELS_RESPONSE,
  GitHubConnectResponseSchema,
  ListGitHubInstallationsResponseSchema,
  ListGitHubRepositoriesResponseSchema,
  EMPTY_GITHUB_CONNECT_RESPONSE,
  EMPTY_LIST_GITHUB_INSTALLATIONS_RESPONSE,
  ListVCSConnectionsResponseSchema,
  EMPTY_LIST_VCS_CONNECTIONS_RESPONSE,
  EMPTY_LIST_GITHUB_REPOSITORIES_RESPONSE,
  RuntimeModelListRequestSchema,
  MALFORMED_RUNTIME_MODEL_LIST_REQUEST,
  SkillSchema,
  SkillListSchema,
  SkillTemplateListResponseSchema,
  McpServerTemplateListResponseSchema,
  EMPTY_SKILL,
  EMPTY_SKILL_LIST,
  EMPTY_SKILL_TEMPLATE_LIST,
  SkillImportResultSchema,
  EMPTY_SKILL_IMPORT_RESULT,
  IssueViewSchema,
  IssueViewListSchema,
  IssueViewPreferenceSchema,
  EMPTY_ISSUE_VIEW_PREFERENCE,
  EMPTY_PLUGIN_INSTALLATION,
  EMPTY_WORKSPACE_MCP_SERVER,
  EMPTY_PLUGIN_INSTALLATION_LIST,
  EMPTY_PLUGIN_PREVIEW,
  EMPTY_PLUGIN_PACKAGE,
  EMPTY_PLUGIN_PACKAGE_LIST,
  EMPTY_PLUGIN_SURFACE_LAUNCH,
  PluginHookResultSchema,
  PluginInstallationListResponseSchema,
  PluginPackageListResponseSchema,
  PluginPackageSchema,
  PluginSurfaceLaunchSchema,
  PluginInvocationListSchema,
  PluginMCPToolListSchema,
  PluginTokenIssueSchema,
  PluginInstallationSchema,
  PluginPreviewSchema,
  WorkspaceMcpServerListSchema,
  WorkspaceMcpServerSchema,
  ShareLinkSchema,
  ShareLinkListResponseSchema,
  ShareLinkInfoSchema,
  JoinShareLinkResponseSchema,
  EMPTY_SHARE_LINK,
  EMPTY_SHARE_LINK_INFO,
  EMPTY_JOIN_SHARE_LINK_RESPONSE,
  TaskMessagePayloadSchema,
  TaskMessageListSchema,
  type IssueView,
  type IssueViewPreference,
  type CreateIssueViewRequest,
} from "./schemas";

/** Identifies the calling client to the server.
 *  Sent on every HTTP request as X-Client-Platform / X-Client-Version /
 *  X-Client-OS so the backend can log, gate, or split metrics by client.
 *  See server/internal/middleware/client.go for the receiving end. */
export interface ApiClientIdentity {
  /** Logical client kind. Server expects: "web" | "desktop" | "cli" | "daemon". */
  platform?: string;
  /** Client/app version string (e.g. "0.1.0", git tag, commit). */
  version?: string;
  /** Coarse operating-system bucket (for example "macos", "windows", or "linux"). */
  os?: string;
}

export interface ApiClientOptions {
  logger?: Logger;
  onUnauthorized?: () => void;
  /** Identifies the client to the server. Sent as X-Client-* headers. */
  identity?: ApiClientIdentity;
}

export interface SkillRequestOptions {
  workspaceId?: string;
  signal?: AbortSignal;
}

export interface ClientRuntimeSnapshot {
  probe_result: "success" | "error";
  runtime_count?: number;
  provider_summary?: Record<string, number>;
  online_count?: number;
  offline_count?: number;
}

export interface ClientUsageRequest {
  install_id: string;
  runtime?: ClientRuntimeSnapshot;
}

export interface LoginResponse {
  token: string;
  user: User;
}

// Error bodies vary by endpoint. A wrongly typed field drops only that field.
const ApiErrorBodySchema = z.object({
  error: z.string().optional().catch(undefined),
  recovery: z.string().optional().catch(undefined),
}).passthrough();

export class ApiError extends Error {
  readonly status: number;
  readonly statusText: string;
  // Raw decoded JSON body (when the server returned one). Carries structured
  // error fields like `code` so callers can branch on machine-readable
  // identifiers instead of pattern-matching the human-readable message.
  readonly body?: unknown;

  constructor(
    message: string,
    status: number,
    statusText: string,
    body?: unknown,
    private readonly isAuthResponseCurrent?: () => boolean,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.statusText = statusText;
    this.body = body;
  }

  // Check when consumed: a login may finish while the error body is parsed
  // or while the rejection propagates to the caller.
  get isStaleAuthResponse(): boolean {
    return this.isAuthResponseCurrent?.() === false;
  }
}

/** A batch can commit a prefix even when the request returns an error. */
export class BatchUpdateError extends ApiError {
  readonly outcomeUnknown: boolean;

  constructor(
    message: string,
    readonly outcome?: BatchUpdateIssuesResponse,
    source?: ApiError,
  ) {
    super(message, source?.status ?? 0, source?.statusText ?? "Unconfirmed batch update",
      source?.body, source ? () => !source.isStaleAuthResponse : undefined, source?.retryAfterSeconds);
    this.name = "BatchUpdateError";
    this.outcomeUnknown = outcome?.results === undefined || outcome.results.some((item) => item.state === "unknown");
  }
}

/** A successful write may have committed, but its response cannot identify it. */
export class SkillCreationUnconfirmedError extends Error {
  constructor() {
    super("Skill creation could not be confirmed from the server response.");
    this.name = "SkillCreationUnconfirmedError";
  }
}

/** Selection confirmations opt into strict identity/response checks. */
export interface ConfirmedWriteRequestOptions {
  workspaceId?: string;
  signal?: AbortSignal;
  requireValidResult?: boolean;
  /** Capture getSessionScope() before asynchronous preview or preparation. */
  sessionScope?: string;
}

export interface CommentWriteRequestOptions extends ConfirmedWriteRequestOptions {
  idempotencyKey?: string;
}

/** The write may have committed; callers must retain the draft and never auto-POST. */
export class WriteResponseUnconfirmedError extends Error {
  constructor(readonly entityId?: string, readonly taskId?: string) {
    super("Write result could not be confirmed from the server response.");
    this.name = "WriteResponseUnconfirmedError";
  }
}

export class CommentWriteUnconfirmedError extends WriteResponseUnconfirmedError {
  constructor(readonly issueId: string, readonly commentId?: string) {
    super(commentId);
    this.name = "CommentWriteUnconfirmedError";
  }
}

function workspaceRequestInit(options?: { workspaceId?: string; signal?: AbortSignal }): RequestInit {
  return {
    signal: options?.signal,
    // The server resolves a slug before a UUID. Clear the ambient slug when
    // targeting a captured workspace, including recovery after a tab switch.
    headers: options?.workspaceId === undefined ? undefined : {
      "X-Workspace-ID": options.workspaceId,
      "X-Workspace-Slug": "",
    },
  };
}

function collaborationExecutionReadPath(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}execution_view_version=${COLLABORATION_EXECUTION_VIEW_VERSION}`;
}

function sameResourceIdentity(actual: string, expected: string): boolean {
  if (actual === expected) return true;
  // UUID parsers accept uppercase/compact references and return canonical
  // strings. Compare their identities, while keeping opaque IDs exact.
  const normalize = (value: string) => value
    .replace(/^urn:uuid:/i, "")
    .replace(/^\{(.+)\}$/, "$1")
    .replaceAll("-", "")
    .toLowerCase();
  const canonical = normalize(actual);
  return /^[0-9a-f]{32}$/.test(canonical) && canonical === normalize(expected);
}

function matchesTriageItem(item: TriageItem, workspaceId: string, reference?: string): boolean {
  return sameResourceIdentity(item.issue.workspace_id, workspaceId) && (
    reference === undefined || sameResourceIdentity(item.issue.id, reference) ||
    (/^[a-z0-9]{1,10}-[0-9]+$/i.test(reference) && item.issue.identifier.toLowerCase() === reference.toLowerCase())
  );
}

/** A response may be partial, but may not widen or duplicate the user's selection. */
function matchesTriageSelection(actual: readonly string[], selected: readonly string[]): boolean {
  const seen = new Set<string>();
  return actual.every(id => {
    const requested = selected.find(candidate => sameResourceIdentity(id, candidate));
    if (requested === undefined || seen.has(requested)) return false;
    seen.add(requested);
    return true;
  });
}

function assertAgentConversationStartersWriteSupported(data: {
  conversation_starters?: unknown;
}): void {
  if (
    Object.prototype.hasOwnProperty.call(data, "conversation_starters") &&
    !configStore.getState().agentConversationStartersSupported
  ) {
    throw new Error(
      "This server version does not support agent conversation starters. Update the server before saving them.",
    );
  }
}

// errorCode extracts the stable `code` a handler attaches to a failure
// (writeErrorCode), so a caller can render its own localized sentence instead
// of toasting the server's English one. Returns undefined for a non-ApiError,
// or a server that did not send one — the caller then falls back to
// err.message, which is what every endpoint that has not adopted this yet
// produces.
export function errorCode(err: unknown): string | undefined {
  if (err instanceof ApiError && err.body && typeof err.body === "object") {
    const code = (err.body as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return undefined;
}

/** Workspace middleware intentionally conceals revoked membership as a qualified 404. */
export function isIterationAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && ([401, 403].includes(error.status) ||
    (error.status === 404 && errorCode(error) === "workspace_access_denied"));
}

// dispatchReasonCode extracts the stable, machine-readable admission reason
// (MUL-4525) from a blocked-trigger error's structured body, when present. UI
// callers localize a blocked/partial trigger from this code instead of pattern
// matching the human-readable message. Returns undefined for non-ApiErrors or
// bodies without a reason_code (older servers), so callers fall back to their
// generic failure toast.
export function dispatchReasonCode(err: unknown): string | undefined {
  if (err instanceof ApiError && err.body && typeof err.body === "object") {
    const code = (err.body as { reason_code?: unknown }).reason_code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return undefined;
}

// clientErrorMessage returns the server's message only when it is a CLIENT
// error (4xx). Handlers write those for the user — "autopilot is not active",
// "Idempotency-Key is too long" — so they are worth rendering. A 5xx message is
// internal detail (Go error chains, pgx table/constraint names, internal ids)
// that must never reach a toast (MUL-6472), and a non-ApiError is a transport
// failure whose message ("Failed to fetch") says nothing a user can act on.
// Both return undefined so the caller falls back to its own localized sentence.
export function clientErrorMessage(err: unknown): string | undefined {
  if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
    return err.message || undefined;
  }
  return undefined;
}

// Thrown by getAttachmentTextContent when the server refuses to inline a
// file because it exceeds the 2 MB cap. UI maps to a "too large, please
// download" affordance with the Download CTA still available.
export class PreviewTooLargeError extends Error {
  constructor() {
    super("attachment too large for inline preview");
    this.name = "PreviewTooLargeError";
  }
}

// Thrown by getAttachmentTextContent when the server's text whitelist
// rejects the content type. Normally the client's isPreviewable() guard
// catches this earlier, but the two whitelists can drift — surfacing the
// 415 as a typed error makes the drift visible.
export class PreviewUnsupportedError extends Error {
  constructor() {
    super("attachment type not supported for inline preview");
    this.name = "PreviewUnsupportedError";
  }
}

function remapSkillImportError(err: unknown): unknown {
  if (!(err instanceof ApiError) || !err.body || typeof err.body !== "object") {
    return err;
  }
  const body = err.body as { reason?: unknown; error?: unknown };
  const reason = typeof body.reason === "string" && body.reason ? body.reason : "";
  const error = typeof body.error === "string" && body.error ? body.error : "";
  const message = reason || error;
  if (!message || message === err.message) return err;
  return new ApiError(message, err.status, err.statusText, err.body, () => !err.isStaleAuthResponse);
}

function skillFromImportResult(raw: unknown, endpoint: string): Skill {
  const result = parseWithFallback(
    raw,
    SkillImportResultSchema,
    EMPTY_SKILL_IMPORT_RESULT,
    { endpoint },
  );
  if (
    (result.status === "created" || result.status === "updated") &&
    result.skill
  ) {
    const skill = parseWithFallback(result.skill, SkillSchema, EMPTY_SKILL, {
      endpoint,
    });
    if (skill.id) return skill;
  }
  throw new Error(result.reason || "Import failed");
}

/**
 * Advertised in X-Client-Capabilities so the server knows this client can
 * recover a cancelled prompt from the durable draft-restore row (#5219).
 * Must stay in sync with protocol.AppCapabilityChatDraftRestoreV1.
 */
export const CHAT_DRAFT_RESTORE_CAPABILITY = "chat-draft-restore-v1";

// Must stay in sync with protocol.AppCapabilityCollaborationDiscussionActivityV1.
const COLLABORATION_DISCUSSION_ACTIVITY_CAPABILITY = "collaboration-discussion-activity-v1";

/**
 * Body shared by both unsubscribe endpoints: an omitted target means "the
 * caller", which the server resolves from the request actor.
 */
function subscriberTarget(
  userId?: string,
  userType?: string,
): Record<string, string> {
  const body: Record<string, string> = {};
  if (userId) body.user_id = userId;
  if (userType) body.user_type = userType;
  return body;
}

/**
 * Per-call override for the workspace a request targets.
 *
 * `authHeaders()` normally stamps `X-Workspace-Slug` from the global
 * current-workspace singleton, and the server resolves the workspace from that
 * header BEFORE any `workspace_id` query param. Anything that acts on a
 * workspace the user is not currently "in" — notably the create-workspace flow,
 * which provisions a workspace it has not navigated to yet — must say so
 * explicitly, or a concurrent writer of that singleton silently redirects the
 * write to the wrong workspace.
 */
function workspaceHeader(
  slug?: string,
): Record<string, string> | undefined {
  return slug ? { "X-Workspace-Slug": slug } : undefined;
}

function dingTalkGroupSearch(params: ListDingTalkGroupsParams): string {
  const search = new URLSearchParams();
  if (params.activity) search.set("activity", params.activity);
  if (params.installationId) search.set("installation_id", params.installationId);
  if (params.offset !== undefined) search.set("offset", String(params.offset));
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  const encoded = search.toString();
  return encoded ? `?${encoded}` : "";
}

const InboxBatchReceiptSchema = z.object({
  count: z.number().int().nonnegative(),
  undo_token: z.string().uuid().optional(),
});

export class ApiClient {
  private baseUrl: string;
  private token: string | null = null;
  /**
   * Monotonic counter of credential changes: every login, logout and session
   * teardown bumps it. Request paths that can react to a 401 capture the
   * epoch their headers were built under and hand it back, so a 401 answering
   * a request sent under a superseded credential cannot tear down the session
   * that replaced it (2026-09-06 audit, finding 3).
   */
  private authEpoch = 0;
  private endpointEpoch = 0;
  private endpointFrozen = false;
  private humanDeliveryScope: string | null = null;
  private endpointController = new AbortController();

  invalidateSession(): void {
    this.endpointFrozen = true;
    this.endpointEpoch += 1;
    this.endpointController.abort();
    this.endpointController = new AbortController();
    this.credentialEpoch += 1;
    this.setToken(null);
  }
  // Unlike authEpoch's 401 deduplication, this tracks credential replacement.
  // Rejecting the same session twice must still allow device-auth recovery.
  private credentialEpoch = 0;
  private installationMetadata: { proof: string; expiresAt: number; epoch: number } | null = null;
  private logger: Logger;
  private options: ApiClientOptions;

  constructor(baseUrl: string, options?: ApiClientOptions) {
    this.baseUrl = baseUrl;
    this.options = options ?? {};
    this.logger = options?.logger ?? noopLogger;
  }

  getSessionScope(): string {
    return `${this.endpointEpoch}:${this.credentialEpoch}`;
  }

  private assertCapturedSession(scope?: string): void {
    if (scope !== undefined && scope !== this.getSessionScope()) {
      throw new DOMException("Request identity changed", "AbortError");
    }
  }

  private async fetchCollaborationVersionedRead<T>(path: string, options: RequestInit | undefined, read: (path: string) => Promise<T>): Promise<T> {
    const scope = this.getSessionScope();
    const authEpoch = this.authEpoch;
    try { return await read(path); }
    catch (error) {
      const queryStart = path.indexOf("?");
      const query = new URLSearchParams(queryStart < 0 ? "" : path.slice(queryStart + 1));
      if ((options?.method ?? "GET").toUpperCase() !== "GET" || query.getAll("execution_view_version").length !== 1 ||
        query.get("execution_view_version") !== String(COLLABORATION_EXECUTION_VIEW_VERSION) || !(error instanceof ApiError) || error.status !== 400 ||
        !z.object({ code: z.enum(["invalid_records_query", "invalid_resource_scope", "invalid_resource_offer_query"]) }).safeParse(error.body).success) throw error;
      if (scope !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Collaboration request superseded", "AbortError");
      options?.signal?.throwIfAborted();
      // Installed pre-v6 servers reject this extra query parameter. Retry one
      // read with its original scope; writes and malformed responses never retry.
      query.delete("execution_view_version");
      return read(`${path.slice(0, queryStart)}${query.size ? `?${query}` : ""}`);
    }
  }

  private async fetchCollaboration(path: string, options?: RequestInit, expectedStatus?: number | readonly number[], maxJSONBytes?: number): Promise<unknown> {
    const scope = this.getSessionScope();
    const authEpoch = this.authEpoch;
    try {
      let data: unknown;
      if (maxJSONBytes !== undefined) data = await this.fetchCollaborationVersionedRead(path, options, async (candidate) => {
        const response = await this.fetchRaw(candidate, { ...options, extraHeaders: { "Content-Type": "application/json" } });
        const bytes = await response.arrayBuffer();
        return bytes.byteLength <= maxJSONBytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;
      });
      else if (expectedStatus === undefined) data = await this.fetchCollaborationVersionedRead(path, options, (candidate) => this.fetch<unknown>(candidate, options));
      else {
        const response = await this.fetchRaw(path, { ...options, extraHeaders: { "Content-Type": "application/json" } });
        data = (typeof expectedStatus === "number" ? response.status === expectedStatus : expectedStatus.includes(response.status)) ? await response.json() : undefined;
      }
      if (scope !== this.getSessionScope() || authEpoch !== this.authEpoch) {
        throw new DOMException("Collaboration request superseded", "AbortError");
      }
      options?.signal?.throwIfAborted();
      return data;
    } catch (error) {
      if (scope !== this.getSessionScope()) {
        throw new DOMException("Collaboration request superseded", "AbortError");
      }
      options?.signal?.throwIfAborted();
      // JSON parser errors can contain response text. Let the schema produce
      // a redacted unavailable result without exposing that private content.
      if (error instanceof SyntaxError) return undefined;
      throw error;
    }
  }

  private async fetchCollaborationOptionalHistory(path: string, options?: RequestInit, maxJSONBytes?: number): Promise<unknown> {
    try { return await this.fetchCollaboration(path, options, undefined, maxJSONBytes); }
    catch (error) {
      // Older servers may have no history route. Only the object's structured
      // not_found response establishes access loss; an absent route is unavailable.
      if (error instanceof ApiError && error.status === 404 && !z.object({ code: z.literal("not_found") }).safeParse(error.body).success) return undefined;
      throw error;
    }
  }

  async getCollaborationIssue(id: string, options?: ApiRequestOptions) {
    const raw = await withRequestDeadline(
      { ...options, timeoutMs: options?.timeoutMs ?? RECOVERY_REQUEST_TIMEOUT_MS },
      this.endpointController.signal,
      (signal) => this.fetchCollaboration(collaborationExecutionReadPath(`/api/collaboration/issues/${encodeURIComponent(id)}`), { signal }),
    );
    const issue = parseCollaborationIssue(raw);
    return issue && sameResourceIdentity(issue.id, id) ? issue : null;
  }

  async getPersonalWorkIssue(id: string, options?: { signal?: AbortSignal }) {
    return parsePersonalWorkIssue(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/my-work-issue`, options));
  }

  async getPersonalWorkCreation(id: string, requestId: string, options?: { signal?: AbortSignal }) {
    const result = parsePersonalWorkIssue(await this.fetchCollaborationRecovery(`/api/collaboration/issues/${encodeURIComponent(id)}/my-work-issue/operations/${encodeURIComponent(requestId)}`, options));
    if (result?.inputs_receipt) return validatePersonalWorkInputsResult(result, id, requestId);
    return result && result.state !== "create" && result.request_id === requestId.toLowerCase() ? result : null;
  }

  async getPersonalWorkSource(workspaceId: string, issueId: string, options?: { signal?: AbortSignal }) {
    return parsePersonalWorkSource(await this.fetchCollaboration(`/api/issues/${encodeURIComponent(issueId)}/my-collaboration`, workspaceRequestInit({ workspaceId, ...options })));
  }

  async createPersonalWorkIssue(id: string, value: PersonalWorkCreationWireInput, inputsVersion?: 1) {
    const input = inputsVersion === 1 ? PersonalWorkInputsCreationInputSchema.parse(value) : PersonalWorkCreationInputSchema.parse(value);
    const session = this.getSessionScope();
    const issue = await this.getCollaborationIssue(id);
    if (session !== this.getSessionScope()) throw new DOMException("Collaboration session changed", "AbortError");
    if (issue?.human_delivery_version !== 1 || issue.personal_work_issue_version !== 1) {
      throw new ApiError("Server upgrade required for personal work issues", 409, "Conflict", { code: "personal_work_issue_upgrade_required" });
    }
    if (inputsVersion === 1 && issue.personal_work_inputs_version !== 1) {
      throw new ApiError("Server upgrade required for personal work inputs", 409, "Conflict", { code: "personal_work_inputs_upgrade_required" });
    }
    const result = parsePersonalWorkIssue(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/my-work-issue`, {
      method: "POST", body: JSON.stringify(input), ...(inputsVersion === 1 ? { headers: { "X-Multica-Personal-Work-Inputs-Version": "1" } } : {}),
    }, inputsVersion === 1 ? [200, 201] : undefined));
    if (inputsVersion === 1 && (!validatePersonalWorkInputsResult(result, issue.id, input.request_id) || result?.inputs_receipt?.outcome !== "created")) return null;
    return result && result.state !== "create" && result.request_id === input.request_id &&
      (result.state !== "available" || result.work_issue.workspace_id === input.target_workspace_id) ? result : null;
  }

  async getCollaborationConversionOptions(workspaceId: string, issueId: string, options?: ApiRequestOptions) {
    const result = parseConversionOptions(await this.fetchCollaboration(`/api/issues/${encodeURIComponent(issueId)}/collaboration-conversion/options`, workspaceRequestInit({ workspaceId, ...options })));
    return result && result.source_workspace_id === workspaceId.toLowerCase() && result.issue_id === issueId.toLowerCase() ? result : null;
  }

  async getCollaborationConversionMaterials(workspaceId: string, issueId: string, snapshotToken: string, section: ConversionSection, cursor?: string, options?: ApiRequestOptions) {
    const query = new URLSearchParams({ snapshot_token: snapshotToken, section });
    if (cursor) query.set("cursor", cursor);
    const result = parseConversionMaterialsPage(await this.fetchCollaboration(`/api/issues/${encodeURIComponent(issueId)}/collaboration-conversion/materials?${query}`, workspaceRequestInit({ workspaceId, ...options })));
    return result && result.source_workspace_id === workspaceId.toLowerCase() && result.issue_id === issueId.toLowerCase() && result.snapshot_token === snapshotToken && result.section === section && result.next_cursor !== cursor ? result : null;
  }

  async getCollaborationConversionPreparation(workspaceId: string, issueId: string, preparationId: string, options?: ApiRequestOptions) {
    const result = parseConversionPreparation(await this.fetchCollaboration(`/api/issues/${encodeURIComponent(issueId)}/collaboration-conversion/preparations/${encodeURIComponent(preparationId)}`, workspaceRequestInit({ workspaceId, ...options })));
    return result && result.source_workspace_id === workspaceId.toLowerCase() && result.issue_id === issueId.toLowerCase() && result.preparation_id === preparationId.toLowerCase() ? result : null;
  }

  async getCollaborationConversionPreparationFiles(workspaceId: string, issueId: string, preparationId: string, cursor?: string, options?: ApiRequestOptions) {
    const query = new URLSearchParams();
    if (cursor) query.set("cursor", cursor);
    const result = parseConversionPreparationFiles(await this.fetchCollaboration(`/api/issues/${encodeURIComponent(issueId)}/collaboration-conversion/preparations/${encodeURIComponent(preparationId)}/files${query.size ? `?${query}` : ""}`, workspaceRequestInit({ workspaceId, ...options })));
    return result && result.source_workspace_id === workspaceId.toLowerCase() && result.issue_id === issueId.toLowerCase() && result.preparation_id === preparationId.toLowerCase() && result.next_cursor !== cursor ? result : null;
  }

  async getCollaborationConversionFile(workspaceId: string, issueId: string, preparationId: string, attachmentId: string, options?: ApiRequestOptions) {
    const scope = this.getSessionScope();
    const epoch = this.authEpoch;
    const response = await this.fetchRaw(`/api/issues/${encodeURIComponent(issueId)}/collaboration-conversion/preparations/${encodeURIComponent(preparationId)}/files/${encodeURIComponent(attachmentId)}/content`, workspaceRequestInit({ workspaceId, ...options }));
    const result = await response.blob();
    options?.signal?.throwIfAborted();
    if (scope !== this.getSessionScope() || epoch !== this.authEpoch) throw new DOMException("Conversion file superseded", "AbortError");
    return result;
  }

  private async conversionOperationResponse(path: string, init: RequestInit, recovery: boolean) {
    const scope = this.getSessionScope();
    const epoch = this.authEpoch;
    let raw: unknown;
    let status: number;
    try {
      const response = await this.fetchRaw(path, init);
      status = response.status;
      raw = await response.json();
    } catch (error) {
      if (scope !== this.getSessionScope() || epoch !== this.authEpoch) throw new DOMException("Conversion result superseded", "AbortError");
      init.signal?.throwIfAborted();
      if (!(error instanceof ApiError) || error.isStaleAuthResponse || ![400, 404, 409].includes(error.status)) throw error;
      raw = error.body;
      status = error.status;
    }
    if (scope !== this.getSessionScope() || epoch !== this.authEpoch) throw new DOMException("Conversion result superseded", "AbortError");
    init.signal?.throwIfAborted();
    const result = parseConversionResult(raw);
    if (!result) return null;
    if (!("outcome" in result)) return result.code === "operation_incomplete" && status === 202 || recovery && result.code === "operation_not_found" && status === 404 ? result : null;
    if (recovery) return status === 200 ? result : null;
    if (result.outcome === "rejected") return status === (result.code === "invalid_request" ? 400 : 409) ? result : null;
    return status === 200 || status === 201 && result.operation_kind === "preparation_create" ? result : null;
  }

  async getCollaborationConversionResult(workspaceId: string, issueId: string, requestId: string, options?: ApiRequestOptions) {
    const result = await this.conversionOperationResponse(`/api/issues/${encodeURIComponent(issueId)}/collaboration-conversion/operations/${encodeURIComponent(requestId)}/result`, workspaceRequestInit({ workspaceId, ...options }), true);
    return result && result.request_id === requestId.toLowerCase() && result.source_workspace_id === workspaceId.toLowerCase() && result.issue_id === issueId.toLowerCase() ? result : null;
  }

  async postCollaborationConversion(workspaceId: string, issueId: string, requestId: string, request: ConversionRequest, options?: ApiRequestOptions) {
    const value = ConversionRequestSchema.parse(request);
    const base = `/api/issues/${encodeURIComponent(issueId)}/collaboration-conversion`;
    const path = value.kind === "conversion_commit" ? base : value.kind === "preparation_create" ? `${base}/preparations` : `${base}/preparations/${encodeURIComponent(value.preparationId)}/${value.kind === "preparation_advance" ? "advance" : "cancel"}`;
    return this.conversionOperationResponse(path, { ...workspaceRequestInit({ workspaceId, ...options }), method: "POST", body: JSON.stringify(value.input), headers: { ...workspaceRequestInit({ workspaceId }).headers, "Content-Type": "application/json", "Idempotency-Key": requestId } }, false);
  }

  async getCollaborationCreation(sourceWorkspaceId: string, requestId: string, options?: { signal?: AbortSignal }) {
    const query = new URLSearchParams({ source_workspace_id: sourceWorkspaceId });
    const raw = await this.fetchCollaborationRecovery(collaborationExecutionReadPath(`/api/collaboration/creations/${encodeURIComponent(requestId)}?${query}`), options);
    const issue = parseCollaborationIssue(raw);
    return issue && sameResourceIdentity(issue.source_workspace.id, sourceWorkspaceId) ? issue : null;
  }

  async getCollaborationCreationResult(sourceWorkspaceId: string, requestId: string, options?: { signal?: AbortSignal }) {
    const query = new URLSearchParams({ source_workspace_id: sourceWorkspaceId });
    const scope = this.getSessionScope();
    const authEpoch = this.authEpoch;
    let raw: unknown;
    try {
      const response = await this.fetchRaw(`/api/collaboration/creations/${encodeURIComponent(requestId)}/result?${query}`, { signal: options?.signal });
      // Only the completed-result contract proves rejection. An accepted or
      // otherwise unexpected successful response cannot retire a request.
      raw = response.status === 200 ? await response.json() : undefined;
    } catch (error) {
      if (scope !== this.getSessionScope()) throw new DOMException("Collaboration result superseded", "AbortError");
      options?.signal?.throwIfAborted();
      if (!(error instanceof SyntaxError) && !(error instanceof ApiError && error.status === 404)) throw error;
    }
    if (scope !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Collaboration result superseded", "AbortError");
    options?.signal?.throwIfAborted();
    const result = parseCollaborationCreationResult(raw);
    return result && result.request_id === requestId && sameResourceIdentity(result.source_workspace_id, sourceWorkspaceId) ? result : null;
  }

  private async fetchCollaborationRecovery(path: string, options?: { signal?: AbortSignal }): Promise<unknown> {
    try { return await this.fetchCollaborationOptionalHistory(path, { signal: options?.signal }); }
    catch (error) {
      // No receipt proves neither failure nor access loss. Keep the original intent.
      if (error instanceof ApiError && error.status === 404 &&
        z.object({ code: z.enum(["not_found", "operation_not_found"]) }).safeParse(error.body).success) return null;
      throw error;
    }
  }

  async getCollaborationCreationOptions(sourceWorkspaceId?: string, options?: { signal?: AbortSignal; parentSearch?: string; projectId?: string }) {
    const query = new URLSearchParams();
    if (sourceWorkspaceId) query.set("source_workspace_id", sourceWorkspaceId);
    if (sourceWorkspaceId && options?.parentSearch) query.set("parent_search", options.parentSearch);
    if (options?.projectId !== undefined) {
      if (!sourceWorkspaceId) throw new TypeError("A selected project requires its source workspace");
      z.uuid().parse(options.projectId);
      query.set("project_id", options.projectId);
    }
    const suffix = query.size ? `?${query}` : "";
    const result = parseCollaborationCreationOptions(await this.fetchCollaboration(`/api/collaboration/creation-options${suffix}`, { signal: options?.signal }));
    const observation = result?.stage_policy_observation;
    return result && (sourceWorkspaceId ? result.source !== null && sameResourceIdentity(result.source.id, sourceWorkspaceId) : result.source === null) &&
      (observation === undefined || (observation.source_workspace_id === null ? !sourceWorkspaceId : sameResourceIdentity(observation.source_workspace_id, sourceWorkspaceId ?? "")) &&
        (options?.projectId ? observation.state === "known" && sameResourceIdentity(observation.project_id, options.projectId) : observation.state === "not_selected")) ? result : null;
  }

  async createCollaborationIssue(requestId: string, input: CollaborationCreationInput, options?: { signal?: AbortSignal }) {
    const body = CollaborationCreationInputSchema.parse(input);
    const result = parseCollaborationIssue(await this.fetchCollaboration("/api/collaboration/issues", {
      method: "POST", body: JSON.stringify(body), headers: { "Idempotency-Key": requestId }, signal: options?.signal,
    }));
    return result && sameResourceIdentity(result.source_workspace.id, body.source_workspace_id) ? result : null;
  }

  async uploadCollaborationAttachment(input: CollaborationAttachmentUploadInput, requestId: string, file: File, options?: { signal?: AbortSignal }) {
    const context = CollaborationAttachmentUploadInputSchema.parse(input);
    if (file.size > COLLABORATION_ATTACHMENT_MAX_BYTES) throw new TypeError("Collaboration attachment is too large");
    const body = new FormData();
    for (const [key, value] of Object.entries(context)) body.set(key, value);
    body.set("file", file);
    const scope = this.getSessionScope();
    let raw: unknown;
    try {
      const response = await this.fetchRaw("/api/collaboration/attachments/drafts", {
        method: "POST", body, headers: { "Idempotency-Key": requestId }, signal: options?.signal,
      });
      raw = await response.json();
    } catch (error) {
      if (scope !== this.getSessionScope()) throw new DOMException("Collaboration upload superseded", "AbortError");
      options?.signal?.throwIfAborted();
      if (error instanceof ApiError && error.status === 404 && !z.object({ code: z.string() }).safeParse(error.body).success) return null;
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (scope !== this.getSessionScope()) throw new DOMException("Collaboration upload superseded", "AbortError");
    options?.signal?.throwIfAborted();
    const result = parseCollaborationAttachment(raw);
    return result && result.draft_id === context.draft_id &&
      (!("source_workspace_id" in context) || result.source_workspace_id === context.source_workspace_id && result.intended_issue_id === null) &&
      (!("issue_id" in context) || result.intended_issue_id === context.issue_id && (result.issue_id === null || result.issue_id === context.issue_id)) ? result : null;
  }

  async getCollaborationAttachmentUpload(draftId: string, requestId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationAttachment(await this.fetchCollaborationRecovery(`/api/collaboration/attachments/drafts/${encodeURIComponent(draftId)}/operations/${encodeURIComponent(requestId)}`, options));
    return result && result.draft_id !== null && sameResourceIdentity(result.draft_id, draftId) ? result : null;
  }

  async getCollaborationDraftAttachments(draftId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationDraftAttachments(await this.fetchCollaborationOptionalHistory(`/api/collaboration/attachments/drafts/${encodeURIComponent(draftId)}`, { signal: options?.signal }));
    return result && sameResourceIdentity(result.draft_id, draftId) ? result : null;
  }

  async deleteCollaborationDraftAttachment(draftId: string, attachmentId: string, options?: { signal?: AbortSignal }) {
    z.uuid().parse(draftId);
    z.uuid().parse(attachmentId);
    const scope = this.getSessionScope();
    const authEpoch = this.authEpoch;
    let response: Response;
    try {
      response = await this.fetchRaw(`/api/collaboration/attachments/drafts/${encodeURIComponent(draftId)}/${encodeURIComponent(attachmentId)}`, {
        method: "DELETE", signal: options?.signal,
      });
    } catch (error) {
      if (scope !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Collaboration deletion superseded", "AbortError");
      options?.signal?.throwIfAborted();
      throw error;
    }
    if (scope !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Collaboration deletion superseded", "AbortError");
    options?.signal?.throwIfAborted();
    // This endpoint has no JSON receipt. Only its documented 204 confirms deletion.
    return response.status === 204 ? true : null;
  }

  async getCollaborationAttachments(issueId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationAttachments(await this.fetchCollaborationOptionalHistory(`/api/collaboration/issues/${encodeURIComponent(issueId)}/attachments`, { signal: options?.signal }));
    return result && sameResourceIdentity(result.issue_id, issueId) ? result : null;
  }

  async getCollaborationAttachment(issueId: string, attachmentId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationAttachment(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(issueId)}/attachments/${encodeURIComponent(attachmentId)}`, { signal: options?.signal }));
    return result && result.issue_id !== null && sameResourceIdentity(result.issue_id, issueId) && sameResourceIdentity(result.id, attachmentId) ? result : null;
  }

  async getCollaborationAttachmentBytes(issueId: string, attachmentId: string, intent: "content" | "download" = "content", options?: { signal?: AbortSignal }) {
    const scope = this.getSessionScope();
    try {
      const response = await this.fetchRaw(`/api/collaboration/issues/${encodeURIComponent(issueId)}/attachments/${encodeURIComponent(attachmentId)}/${intent}`, { signal: options?.signal });
      const length = response.headers.get("content-length");
      if (length && (!/^\d+$/.test(length) || Number(length) > COLLABORATION_ATTACHMENT_MAX_BYTES)) return null;
      const value = await response.blob();
      if (scope !== this.getSessionScope()) throw new DOMException("Collaboration content superseded", "AbortError");
      options?.signal?.throwIfAborted();
      return value.size <= COLLABORATION_ATTACHMENT_MAX_BYTES ? value : null;
    } catch (error) {
      if (scope !== this.getSessionScope()) throw new DOMException("Collaboration content superseded", "AbortError");
      options?.signal?.throwIfAborted();
      throw error;
    }
  }

  async getCollaborationAttachmentCapability(issueId: string, attachmentId: string, version: string, intent: "content" | "download", options?: { signal?: AbortSignal }) {
    const raw = await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(issueId)}/attachments/${encodeURIComponent(attachmentId)}/capabilities`, {
      method: "POST", body: JSON.stringify({ intent }), signal: options?.signal,
    });
    return parseCollaborationAttachmentCapability(raw, this.baseUrl || (typeof window !== "undefined" ? window.location.origin : ""), issueId, attachmentId, version);
  }

  async deliverCollaborationAttachments(issueId: string, requestId: string, input: CollaborationAttachmentSelection, options?: { signal?: AbortSignal }) {
    const body = CollaborationAttachmentSelectionSchema.parse(input);
    const result = parseCollaborationAttachmentDeliveryReceipt(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(issueId)}/attachments/deliver`, {
      method: "POST", body: JSON.stringify(body), headers: { "Idempotency-Key": requestId }, signal: options?.signal,
    }));
    return result && sameResourceIdentity(result.issue_id, issueId) && result.attachment_ids.length === body.attachment_ids.length &&
      result.attachment_ids.every((id) => body.attachment_ids.includes(id)) ? result : null;
  }

  async getCollaborationAttachmentDeliveryOperation(issueId: string, requestId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationAttachmentDeliveryReceipt(await this.fetchCollaborationRecovery(`/api/collaboration/issues/${encodeURIComponent(issueId)}/attachments/operations/${encodeURIComponent(requestId)}`, options));
    return result && sameResourceIdentity(result.issue_id, issueId) ? result : null;
  }

  async resolveCollaborationRecipient(input: CollaborationRecipientInput, options?: { signal?: AbortSignal }) {
    const { issueId, sourceWorkspaceId, kind, value } = input;
    if (!((typeof issueId === "string" && sourceWorkspaceId === undefined) ||
      (typeof sourceWorkspaceId === "string" && issueId === undefined))) {
      throw new TypeError("Recipient lookup requires exactly one context");
    }
    const raw = await this.fetchCollaboration("/api/collaboration/recipients/resolve", {
      method: "POST",
      signal: options?.signal,
      body: JSON.stringify({ kind, value, issue_id: issueId, source_workspace_id: sourceWorkspaceId }),
    });
    const result = parseCollaborationRecipient(raw);
    if (!result) return null;
    if (kind === "user_id" && !sameResourceIdentity(result.recipient.user_id, value.trim())) return null;
    const matchesScope = issueId !== undefined
      ? result.issue_id !== null && sameResourceIdentity(result.issue_id, issueId)
      : sourceWorkspaceId !== undefined && result.issue_id === null && sameResourceIdentity(result.source_workspace_id, sourceWorkspaceId);
    return matchesScope ? result : null;
  }

  async searchCollaborationRecipients(input: CollaborationRecipientSearchInput, options?: { signal?: AbortSignal }) {
    const { issueId, sourceWorkspaceId, cursor } = input;
    const q = (input.q ?? "").trim();
    const limit = input.limit ?? 30;
    const membersOnly = input.membersOnly === true;
    if (!((typeof issueId === "string" && sourceWorkspaceId === undefined) ||
      (typeof sourceWorkspaceId === "string" && issueId === undefined))) {
      throw new TypeError("Recipient search requires exactly one context");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (cursor !== undefined && (typeof cursor !== "string" || cursor === ""))) {
      throw new TypeError("Invalid collaboration recipient search");
    }
    // An older server has no search route; only a structured not_found is access loss.
    const result = parseCollaborationRecipientSearch(await this.fetchCollaborationOptionalHistory("/api/collaboration/recipients/search", {
      method: "POST",
      signal: options?.signal,
      body: JSON.stringify({ issue_id: issueId, source_workspace_id: sourceWorkspaceId, q, cursor, limit, members_only: membersOnly }),
    }));
    if (!result) return null;
    const matchesScope = issueId !== undefined
      ? result.issue_id !== null && sameResourceIdentity(result.issue_id, issueId)
      : sourceWorkspaceId !== undefined && result.issue_id === null && sameResourceIdentity(result.source_workspace_id, sourceWorkspaceId);
    if (!matchesScope || result.recipients.length > limit || (cursor !== undefined && result.next_cursor === cursor)) return null;
    if (!membersOnly) return q === "" && cursor === undefined ? result : { ...result, recent: [] };
    // Members-only lists never offer an external or undisclosed account.
    const member = (account: { external: boolean | null }) => account.external === false;
    return { ...result, recent: q === "" && cursor === undefined ? result.recent.filter(member) : [], recipients: result.recipients.filter(member),
      next_cursor: result.source_member ? result.next_cursor : null };
  }

  async getCollaborationWorkbench(params: { view?: "current" | "participating"; filter?: "active" | "snoozed" | "archived"; cursor?: string; limit?: number } = {}, options?: { signal?: AbortSignal }) {
    const query = new URLSearchParams({ view: params.view ?? "current" });
    if (params.filter && params.filter !== "active") query.set("filter", params.filter);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.cursor !== undefined) query.set("cursor", params.cursor);
    const raw = await this.fetchCollaboration(`/api/me/workbench?${query}`, { signal: options?.signal });
    return parseCollaborationWorkbench(raw);
  }

  async setCollaborationWorkbenchPin(issueId: string, pinned: boolean) {
    const raw = await this.fetchCollaboration(`/api/me/workbench/issues/${encodeURIComponent(issueId)}/pin`, {
      method: "PUT",
      body: JSON.stringify({ pinned }),
    });
    const parsed = parseCollaborationWorkbenchTriage(raw);
    if (!parsed || !sameResourceIdentity(parsed.issue_id, issueId)) {
      throw new Error("Invalid collaboration workbench pin response");
    }
    return parsed;
  }

  async snoozeCollaborationWorkbenchIssue(issueId: string, data: { snoozed_until: string; note?: string }) {
    const raw = await this.fetchCollaboration(`/api/me/workbench/issues/${encodeURIComponent(issueId)}/snooze`, {
      method: "POST",
      body: JSON.stringify(data.note ? { snoozed_until: data.snoozed_until, note: data.note } : { snoozed_until: data.snoozed_until }),
    });
    const parsed = parseCollaborationWorkbenchTriage(raw);
    if (!parsed || !sameResourceIdentity(parsed.issue_id, issueId)) {
      throw new Error("Invalid collaboration workbench snooze response");
    }
    return parsed;
  }

  async unsnoozeCollaborationWorkbenchIssue(issueId: string) {
    const raw = await this.fetchCollaboration(`/api/me/workbench/issues/${encodeURIComponent(issueId)}/unsnooze`, {
      method: "POST",
    });
    const parsed = parseCollaborationWorkbenchTriage(raw);
    if (!parsed || !sameResourceIdentity(parsed.issue_id, issueId)) {
      throw new Error("Invalid collaboration workbench unsnooze response");
    }
    return parsed;
  }

  async setCollaborationWorkbenchArchive(issueId: string, archived: boolean) {
    const raw = await this.fetchCollaboration(`/api/me/workbench/issues/${encodeURIComponent(issueId)}/archive`, {
      method: "PUT",
      body: JSON.stringify({ archived }),
    });
    const parsed = parseCollaborationWorkbenchTriage(raw);
    if (!parsed || !sameResourceIdentity(parsed.issue_id, issueId)) {
      throw new Error("Invalid collaboration workbench archive response");
    }
    return parsed;
  }

  async getCollaborationComments(id: string, params: { cursor?: string; limit?: number; maxBytes?: number } = {}, options?: { signal?: AbortSignal }) {
    const query = new URLSearchParams({ limit: String(params.limit ?? 100) });
    if (params.cursor) query.set("cursor", params.cursor);
    if (params.maxBytes !== undefined) query.set("max_bytes", String(params.maxBytes));
    const result = parseCollaborationComments(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/comments?${query}`, { signal: options?.signal }));
    return result && sameResourceIdentity(result.issue_id, id) && (result.protocol_version === undefined ||
      result.max_bytes === params.maxBytes && result.returned! <= (params.limit ?? 100) && result.next_cursor !== params.cursor) ? result : null;
  }

  async getCollaborationActivity(id: string, params: { cursor?: string; limit?: number } = {}, options?: { signal?: AbortSignal }) {
    const query = new URLSearchParams({ limit: String(params.limit ?? 50) });
    if (params.cursor) query.set("cursor", params.cursor);
    const result = parseCollaborationActivity(await this.fetchCollaborationOptionalHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/activity?${query}`, {
      signal: options?.signal, headers: { "X-Client-Capabilities": COLLABORATION_DISCUSSION_ACTIVITY_CAPABILITY },
    }));
    return result && sameResourceIdentity(result.issue_id, id) ? result : null;
  }

  async getCollaborationRunRecords(id: string, runId: string, params: { cursor?: string; limit?: number } = {}, options?: { signal?: AbortSignal }) {
    const limit = params.limit ?? 50;
    if (![id, runId].every((value) => z.uuid().safeParse(value).success) || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (params.cursor !== undefined && !z.string().min(1).max(1024).safeParse(params.cursor).success)) {
      throw new TypeError("Invalid collaboration records query");
    }
    const query = new URLSearchParams({ limit: String(limit) });
    if (params.cursor !== undefined) query.set("cursor", params.cursor);
    const result = parseCollaborationRunRecords(await this.fetchCollaborationOptionalHistory(
      collaborationExecutionReadPath(`/api/collaboration/issues/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/records?${query}`),
      { signal: options?.signal, cache: "no-store" },
    ));
    return result && sameResourceIdentity(result.issue_id, id) && sameResourceIdentity(result.run.id, runId) &&
      result.items.length <= limit && result.next_cursor !== params.cursor ? result : null;
  }

  async getCollaborationComment(id: string, commentId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationComment(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, { signal: options?.signal }));
    return result && sameResourceIdentity(result.issue_id, id) && sameResourceIdentity(result.id, commentId) ? result : null;
  }

  async getCollaborationCommentHistory(id: string, commentId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationCommentHistory(await this.fetchCollaborationOptionalHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}/history`, { signal: options?.signal }));
    return result && sameResourceIdentity(result.issue_id, id) && result.comment_id !== null && sameResourceIdentity(result.comment_id, commentId) ? result : null;
  }

  async getCollaborationCommentOperation(id: string, requestId: string, options?: { signal?: AbortSignal }) {
    try {
      const result = parseCollaborationCommentReceipt(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/comments/operations/${encodeURIComponent(requestId)}`, { signal: options?.signal }, 200));
      return result && sameResourceIdentity(result.issue_id, id) ? result : null;
    } catch (error) {
      // This actor/key lookup runs before object access checks. A missing
      // receipt is uncertainty about this write, not revocation of the issue.
      if (error instanceof ApiError && error.status === 404 &&
        z.object({ code: z.enum(["not_found", "operation_not_found"]) }).safeParse(error.body).success) return null;
      throw error;
    }
  }

  async getCollaborationMentionTargets(id: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationMentionTargets(await this.fetchCollaboration(collaborationExecutionReadPath(`/api/collaboration/issues/${encodeURIComponent(id)}/mention-targets`), { signal: options?.signal }));
    return result && sameResourceIdentity(result.issue_id, id) ? result : null;
  }

  async createCollaborationComment(id: string, requestId: string, input: CollaborationCommentInput, options?: { signal?: AbortSignal }) {
    let result;
    try {
      result = parseCollaborationCommentReceipt(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/comments`, {
        method: "POST", signal: options?.signal, headers: { "Idempotency-Key": requestId }, body: JSON.stringify(input),
      }));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 410 || error.isStaleAuthResponse ||
        !z.object({ code: z.literal("collaboration_ai_removed") }).safeParse(error.body).success) throw error;
      // A route refusal alone cannot settle a previously unknown request. Read
      // this actor's durable receipt using its original key before retiring it.
      result = await this.getCollaborationCommentOperation(id, requestId, options);
      if (!result || result.code !== "collaboration_ai_removed" || result.status !== 410) throw error;
    }
    return result && sameResourceIdentity(result.issue_id, id) && (result.status === 410 || matchesCollaborationCommentAttachments(result, input.attachment_ids)) ? result : null;
  }

  async editCollaborationComment(id: string, commentId: string, requestId: string, input: { content: string; expected_comment_revision: string; draft_id?: string; attachment_ids?: string[] }, options?: { signal?: AbortSignal }) {
    const result = await this.writeCollaborationCommentChange(`/api/collaboration/issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, {
      method: "PATCH", signal: options?.signal, headers: { "Idempotency-Key": requestId }, body: JSON.stringify(input),
    });
    return result && sameResourceIdentity(result.issue_id, id) && result.comment_id !== null && sameResourceIdentity(result.comment_id, commentId) && (result.status >= 400 || matchesCollaborationCommentAttachments(result, input.attachment_ids)) ? result : null;
  }

  async deleteCollaborationComment(id: string, commentId: string, requestId: string, revision: string, options?: { signal?: AbortSignal }) {
    const result = await this.writeCollaborationCommentChange(`/api/collaboration/issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, {
      method: "DELETE", signal: options?.signal, headers: { "Idempotency-Key": requestId }, body: JSON.stringify({ expected_comment_revision: revision }),
    });
    return result && sameResourceIdentity(result.issue_id, id) && result.comment_id !== null && sameResourceIdentity(result.comment_id, commentId) ? result : null;
  }

  private async writeCollaborationCommentChange(path: string, options: RequestInit) {
    try { return parseCollaborationCommentReceipt(await this.fetchCollaboration(path, options, 200)); }
    catch (error) {
      // A persisted author/version refusal does not revoke the caller's read access.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        const result = parseCollaborationCommentReceipt(error.body);
        if (result && result.status === error.status) return result;
      }
      throw error;
    }
  }

  async getCollaborationIssueReactions(id: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationIssueReactions(await this.fetchCollaborationOptionalHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/reactions`, { signal: options?.signal }));
    return result && sameResourceIdentity(result.issue_id, id) ? result : null;
  }

  async changeCollaborationDiscussion(id: string, requestId: string, input: CollaborationDiscussionSelection, options?: { signal?: AbortSignal }) {
    const selection = CollaborationDiscussionSelectionSchema.parse(input);
    const target = selection.commentId === null ? "" : `/comments/${encodeURIComponent(selection.commentId)}`;
    const action = "emoji" in selection ? `/reactions/${encodeURIComponent(selection.emoji)}` : `/${selection.action}`;
    let result;
    try {
      result = parseCollaborationDiscussionReceipt(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}${target}${action}`, {
        method: selection.action === "remove_reaction" ? "DELETE" : "POST", signal: options?.signal, headers: { "Idempotency-Key": requestId },
      }, 200));
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      result = parseCollaborationDiscussionReceipt(error.body);
      if (!result || result.status !== error.status) throw error;
    }
    return result && sameResourceIdentity(result.issue_id, id) && result.request_id === requestId && result.comment_id === selection.commentId && result.action === selection.action && result.emoji === ("emoji" in selection ? selection.emoji : null) ? result : null;
  }

  async getCollaborationDiscussionOperation(id: string, requestId: string, options?: { signal?: AbortSignal }) {
    try {
      const result = parseCollaborationDiscussionReceipt(await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/discussion/operations/${encodeURIComponent(requestId)}`, { signal: options?.signal }, 200));
      return result && sameResourceIdentity(result.issue_id, id) && result.request_id === requestId ? result : null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && z.object({ code: z.enum(["operation_not_found", "not_found"]) }).safeParse(error.body).success) return null;
      throw error;
    }
  }

  /** Knowledge uses optional routes, but a structured denial is never unsupported. */
  private async fetchCollaborationKnowledge(path: string, options: RequestInit = {}, recovery = false, protocolVersion: 1 | 2 = 2): Promise<unknown> {
    const session = this.getSessionScope(), authEpoch = this.authEpoch;
    return withRequestDeadline({ signal: options.signal ?? undefined, timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS }, this.endpointController.signal, async (signal) => {
      try {
        const response = await this.fetchRaw(path, { ...options, signal, cache: "no-store",
          extraHeaders: { "Content-Type": "application/json", "X-Multica-Knowledge-Version": String(protocolVersion) } });
        const raw: unknown = await response.json();
        if (session !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Knowledge request superseded", "AbortError");
        signal.throwIfAborted();
        if (response.status !== 200 && !(options.method === "POST" && path.endsWith("/knowledge-candidates") && response.status === 201)) throw new CollaborationKnowledgeProtocolError();
        return raw;
      }
      catch (error) {
        if (session !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Knowledge request superseded", "AbortError");
        signal.throwIfAborted();
        if (error instanceof SyntaxError) throw new CollaborationKnowledgeProtocolError();
        if (error instanceof ApiError && error.status === 404) {
          if (recovery && z.object({ code: z.literal("operation_not_found") }).safeParse(error.body).success) return undefined;
          if (!z.object({ code: z.string() }).safeParse(error.body).success) return undefined;
        }
        throw error;
      }
    });
  }

  async getTaskKnowledgePreparation(workspaceId: string, issueId: string, taskId: string, options?: { signal?: AbortSignal }): Promise<TaskKnowledgePreparationView | null> {
    const workspace = z.uuid().parse(workspaceId).toLowerCase();
    const task = z.uuid().parse(taskId).toLowerCase();
    const path = `/api/issues/${encodeURIComponent(issueId)}/tasks/${task}/knowledge-preparation`;
    const session = this.getSessionScope(), authEpoch = this.authEpoch;
    return withRequestDeadline({ signal: options?.signal, timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS }, this.endpointController.signal, async (signal) => {
      try {
        const response = await this.fetchRaw(path, { ...workspaceRequestInit({ workspaceId: workspace, signal }), cache: "no-store" });
        const raw: unknown = await response.json();
        if (session !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Knowledge request superseded", "AbortError");
        signal.throwIfAborted();
        if (response.status !== 200) throw new TaskKnowledgeProtocolError();
        return parseTaskKnowledgePreparation(raw, task);
      } catch (error) {
        if (session !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Knowledge request superseded", "AbortError");
        signal.throwIfAborted();
        if (error instanceof SyntaxError) throw new TaskKnowledgeProtocolError();
        if (error instanceof ApiError && error.status === 404 && !z.object({ code: z.string() }).safeParse(error.body).success) return null;
        throw error;
      }
    });
  }

  async getCollaborationKnowledgeCandidates(issueId: string, params: CollaborationKnowledgePageParams = {}, options?: { signal?: AbortSignal }) {
    const id = z.uuid().parse(issueId).toLowerCase();
    const result = parseCollaborationKnowledgeCandidates(await this.fetchCollaborationKnowledge(
      `/api/collaboration/issues/${encodeURIComponent(id)}/knowledge-candidates?${knowledgePageQuery(params)}`, options));
    if (result && (result.issue_id !== id || result.items.length > (params.limit ?? 20) ||
      result.next_cursor !== null && (result.next_cursor === params.cursor || result.items.length === 0))) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async getCollaborationKnowledgeCandidate(candidateId: string, options?: { signal?: AbortSignal }) {
    const id = z.uuid().parse(candidateId).toLowerCase();
    const result = parseCollaborationKnowledgeDetail(await this.fetchCollaborationKnowledge(`/api/collaboration/knowledge-candidates/${id}`, options));
    if (result && result.candidate.candidate_id !== id) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async getCollaborationKnowledgeTarget(target: CollaborationKnowledgeTarget, params: CollaborationKnowledgePageParams = {}, options?: { signal?: AbortSignal }) {
    const input = CollaborationKnowledgeTargetSchema.parse(target);
    const path = input.kind === "project" ? `/api/projects/${input.project_id}/knowledge` : `/api/workspaces/${input.workspace_id}/knowledge`;
    const result = parseCollaborationKnowledgeTargetList(await this.fetchCollaborationKnowledge(`${path}?${knowledgePageQuery(params)}`,
      workspaceRequestInit({ workspaceId: input.workspace_id, signal: options?.signal })));
    if (result && (!knowledgeTargetsEqual(result.target, input) || result.items.length > (params.limit ?? 20) ||
      result.next_cursor !== null && (result.next_cursor === params.cursor || result.items.length === 0))) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async proposeCollaborationKnowledge(issueId: string, request: CollaborationKnowledgeProposal, options?: { signal?: AbortSignal }) {
    const id = z.uuid().parse(issueId).toLowerCase();
    const input = CollaborationKnowledgeProposalSchema.parse(request);
    if (!input.sources.every((source) => source.issue_id === id)) throw new TypeError("Knowledge sources must belong to the source issue");
    return this.writeCollaborationKnowledge(`/api/collaboration/issues/${id}/knowledge-candidates`, input.candidate_id, "propose", input, options);
  }

  async approveCollaborationKnowledge(candidateId: string, request: CollaborationKnowledgeApproveRequest, options?: { signal?: AbortSignal }) {
    return this.decideCollaborationKnowledge(candidateId, "approve", CollaborationKnowledgeApproveRequestSchema.parse(request), options);
  }

  async rejectCollaborationKnowledge(candidateId: string, request: CollaborationKnowledgeDecisionRequest, options?: { signal?: AbortSignal }) {
    return this.decideCollaborationKnowledge(candidateId, "reject", CollaborationKnowledgeDecisionRequestSchema.parse(request), options);
  }

  async withdrawCollaborationKnowledge(candidateId: string, request: CollaborationKnowledgeDecisionRequest, options?: { signal?: AbortSignal }) {
    return this.decideCollaborationKnowledge(candidateId, "withdraw", CollaborationKnowledgeDecisionRequestSchema.parse(request), options);
  }

  /** Candidate-only recovery is deliberately independent of current source/target membership. */
  async getCollaborationKnowledgeOperation(candidateId: string, requestId: string, options?: { signal?: AbortSignal; protocolVersion?: 1 | 2 }) {
    const id = z.uuid().parse(candidateId).toLowerCase();
    const key = z.uuid().parse(requestId).toLowerCase();
    const result = parseCollaborationKnowledgeReceipt(await this.fetchCollaborationKnowledge(
      `/api/collaboration/knowledge-candidates/${id}/operations/${key}`, { signal: options?.signal }, true, options?.protocolVersion ?? 2));
    if (result && (result.candidate_id !== id || result.request_id !== key)) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  private decideCollaborationKnowledge(candidateId: string, action: "approve" | "reject" | "withdraw",
    input: CollaborationKnowledgeApproveRequest | CollaborationKnowledgeDecisionRequest, options?: { signal?: AbortSignal }) {
    const id = z.uuid().parse(candidateId).toLowerCase();
    return this.writeCollaborationKnowledge(`/api/collaboration/knowledge-candidates/${id}/${action}`, id, action, input, options);
  }

  private async writeCollaborationKnowledge(path: string, candidateId: string, action: CollaborationKnowledgeReceipt["action"],
    input: CollaborationKnowledgeProposal | CollaborationKnowledgeApproveRequest | CollaborationKnowledgeDecisionRequest,
    options?: { signal?: AbortSignal }): Promise<CollaborationKnowledgeReceipt | null> {
    let result: CollaborationKnowledgeReceipt | null;
    let refusalStatus: number | undefined;
    try {
      result = parseCollaborationKnowledgeReceipt(await this.fetchCollaborationKnowledge(path, {
        method: "POST", body: JSON.stringify(input), headers: { "Idempotency-Key": input.request_id }, signal: options?.signal,
      }, false, input.protocol_version));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500 ||
        !z.object({ protocol_version: z.union([z.literal(1), z.literal(2)]), candidate_id: z.string() }).safeParse(error.body).success) throw error;
      result = parseCollaborationKnowledgeReceipt(error.body);
      refusalStatus = error.status;
    }
    if (result && (result.protocol_version !== input.protocol_version || result.candidate_id !== candidateId || result.request_id !== input.request_id || result.action !== action)) throw new CollaborationKnowledgeProtocolError();
    if (result && knowledgeReceiptRefusalStatus(result.code) !== refusalStatus) throw new CollaborationKnowledgeProtocolError();
    if (result?.code === `knowledge_${action === "propose" ? "proposed" : action === "approve" ? "approved" : action === "reject" ? "rejected" : "withdrawn"}`) {
      if ("expected_state_revision" in input && result.state_revision !== String(BigInt(input.expected_state_revision) + 1n)) throw new CollaborationKnowledgeProtocolError();
      if (action === "approve" && "expected_version" in input && (result.version !== input.expected_version ||
        result.target_knowledge_revision === undefined || result.target_knowledge_revision === "0")) throw new CollaborationKnowledgeProtocolError();
    }
    return result;
  }

  async getProjectKnowledgePolicy(workspaceId: string, projectId: string, options?: { signal?: AbortSignal }) {
    const ws = z.uuid().parse(workspaceId).toLowerCase(), id = z.uuid().parse(projectId).toLowerCase();
    const result = parseProjectKnowledgePolicy(await this.fetchCollaborationKnowledge(`/api/projects/${id}/knowledge-policy`,
      workspaceRequestInit({ workspaceId: ws, signal: options?.signal })));
    if (result && (result.project_id !== id || result.workspace_id !== ws)) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async updateProjectKnowledgePolicy(workspaceId: string, projectId: string, request: ProjectKnowledgePolicyRequest, options?: { signal?: AbortSignal }) {
    const ws = z.uuid().parse(workspaceId).toLowerCase(), id = z.uuid().parse(projectId).toLowerCase();
    const input = ProjectKnowledgePolicyRequestSchema.parse(request);
    const result = await this.writeKnowledgeAutomation(`/api/projects/${id}/knowledge-policy`,
      { ...workspaceRequestInit({ workspaceId: ws, signal: options?.signal }), method: "PUT", body: JSON.stringify(input) }, parseProjectKnowledgePolicyReceipt);
    if (result && (result.project_id !== id || result.request_id !== input.request_id ||
      result.code === "knowledge_policy_updated" && result.revision !== String(BigInt(input.expected_revision) + 1n))) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async getProjectKnowledgePolicyOperation(projectId: string, requestId: string, options?: { signal?: AbortSignal }) {
    const id = z.uuid().parse(projectId).toLowerCase(), request = z.uuid().parse(requestId).toLowerCase();
    const result = parseProjectKnowledgePolicyReceipt(await this.fetchCollaborationKnowledge(`/api/projects/${id}/knowledge-policy/operations/${request}`, options, true));
    if (result && (result.project_id !== id || result.request_id !== request)) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async getCollaborationKnowledgeJobs(issueId: string, options?: { signal?: AbortSignal }) {
    const id = z.uuid().parse(issueId).toLowerCase();
    const result = parseKnowledgeAutomationJobs(await this.fetchCollaborationKnowledge(`/api/collaboration/issues/${id}/knowledge-jobs`, options));
    if (result && result.issue_id !== id) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async retryCollaborationKnowledgeJob(issueId: string, jobId: string, request: KnowledgeAutomationRetryRequest, options?: { signal?: AbortSignal }) {
    const issue = z.uuid().parse(issueId).toLowerCase(), job = z.uuid().parse(jobId).toLowerCase();
    const input = KnowledgeAutomationRetryRequestSchema.parse(request);
    const result = await this.writeKnowledgeAutomation(`/api/collaboration/issues/${issue}/knowledge-jobs/${job}/retry`,
      { method: "POST", body: JSON.stringify(input), signal: options?.signal }, parseKnowledgeAutomationRetryReceipt);
    if (result && (result.issue_id !== issue || result.job_id !== job || result.request_id !== input.request_id ||
      result.code === "knowledge_job_retried" && result.revision !== String(BigInt(input.expected_revision) + 1n))) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  async getCollaborationKnowledgeJobOperation(issueId: string, jobId: string, requestId: string, options?: { signal?: AbortSignal }) {
    const issue = z.uuid().parse(issueId).toLowerCase(), job = z.uuid().parse(jobId).toLowerCase(), request = z.uuid().parse(requestId).toLowerCase();
    const result = parseKnowledgeAutomationRetryReceipt(await this.fetchCollaborationKnowledge(
      `/api/collaboration/issues/${issue}/knowledge-jobs/${job}/operations/${request}`, options, true));
    if (result && (result.issue_id !== issue || result.job_id !== job || result.request_id !== request)) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  private async writeKnowledgeAutomation<T extends KnowledgeAutomationReceipt>(path: string, init: RequestInit, parse: (value: unknown) => T | null): Promise<T | null> {
    let result: T | null;
    let status = 200;
    try { result = parse(await this.fetchCollaborationKnowledge(path, init)); }
    catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409 || !z.object({ protocol_version: z.literal(2) }).safeParse(error.body).success) throw error;
      result = parse(error.body); status = error.status;
    }
    if (result && status !== (result.code === "knowledge_policy_updated" || result.code === "knowledge_job_retried" ? 200 : 409)) throw new CollaborationKnowledgeProtocolError();
    return result;
  }

  // Shared context ("memory") reads use the optional-route path: an older server
  // without the route is unavailable, and only a structured denial clears access.
  async getCollaborationMemory(id: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationMemory(await this.fetchCollaborationOptionalHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/memory`, { signal: options?.signal, cache: "no-store" }));
    return result && sameResourceIdentity(result.issue_id, id) ? result : null;
  }

  async getCollaborationMemoryVersions(id: string, params: { cursor?: string; limit?: number } = {}, options?: { signal?: AbortSignal }) {
    const limit = params.limit ?? 50;
    if (!z.uuid().safeParse(id).success || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (params.cursor !== undefined && !positiveVersion.safeParse(params.cursor).success)) throw new TypeError("Invalid shared-context history query");
    const query = new URLSearchParams({ limit: String(limit) });
    if (params.cursor !== undefined) query.set("cursor", params.cursor);
    const result = parseCollaborationMemoryVersions(await this.fetchCollaborationOptionalHistory(
      `/api/collaboration/issues/${encodeURIComponent(id)}/memory/versions?${query}`, { signal: options?.signal, cache: "no-store" }));
    // A page continues strictly below its cursor; anything else is a forged or cyclic page.
    return result && sameResourceIdentity(result.issue_id, id) && result.items.length <= limit &&
      (params.cursor === undefined || result.items.every((item) => BigInt(item.version) < BigInt(params.cursor!))) ? result : null;
  }

  async getCollaborationMemoryVersion(id: string, version: string, options?: { signal?: AbortSignal }) {
    if (!positiveVersion.safeParse(version).success) throw new TypeError("Invalid shared-context version");
    // A missing version is a structured memory_version_not_found, which this
    // optional-route reader treats as unavailable rather than issue denial.
    const result = parseCollaborationMemoryVersion(await this.fetchCollaborationOptionalHistory(
      `/api/collaboration/issues/${encodeURIComponent(id)}/memory/versions/${encodeURIComponent(version)}`, { signal: options?.signal, cache: "no-store" }));
    return result && sameResourceIdentity(result.issue_id, id) && result.version === version ? result : null;
  }

  async updateCollaborationMemory(id: string, requestId: string, input: { expected_version: string; content: string }, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationMemory(id, requestId, "memory_update", `/api/collaboration/issues/${encodeURIComponent(id)}/memory`,
      { method: "PUT", body: JSON.stringify({ expected_version: input.expected_version, content: input.content }), signal: options?.signal });
  }

  async restoreCollaborationMemoryVersion(id: string, requestId: string, version: string, input: { expected_version: string }, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationMemory(id, requestId, "memory_restore", `/api/collaboration/issues/${encodeURIComponent(id)}/memory/versions/${encodeURIComponent(version)}/restore`,
      { method: "POST", body: JSON.stringify({ expected_version: input.expected_version }), signal: options?.signal });
  }

  async purgeCollaborationMemoryVersion(id: string, requestId: string, version: string, input: { reason: string }, options?: { signal?: AbortSignal }) {
    const result = await this.writeCollaborationMemory(id, requestId, "memory_purge", `/api/collaboration/issues/${encodeURIComponent(id)}/memory/versions/${encodeURIComponent(version)}/purge`,
      { method: "POST", body: JSON.stringify({ reason: input.reason }), signal: options?.signal });
    return result && (result.version === null || result.version === version) ? result : null;
  }

  /** The original-key result is content-free and readable after access loss. */
  async getCollaborationMemoryOperation(id: string, requestId: string, options?: { signal?: AbortSignal }) {
    const result = parseCollaborationMemoryReceipt(await this.fetchCollaborationRecovery(
      `/api/collaboration/issues/${encodeURIComponent(id)}/memory/operations/${encodeURIComponent(requestId)}`, options));
    return result && sameResourceIdentity(result.issue_id, id) && result.request_id === requestId ? result : null;
  }

  private async writeCollaborationMemory(id: string, requestId: string, action: CollaborationMemoryActionName, path: string, init: RequestInit): Promise<CollaborationMemoryReceipt | null> {
    let result: CollaborationMemoryReceipt | null;
    try {
      result = parseCollaborationMemoryReceipt(await this.fetchCollaboration(path, { ...init, headers: { "Idempotency-Key": requestId } }, 200));
      if (result?.status !== 200) return null;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // Sealed refusals keep HTTP status equal to the receipt status. They do not
      // revoke the caller's read access; a plain role/access error still does.
      const receipt = error.status >= 400 && error.status < 500 ? parseCollaborationMemoryReceipt(error.body) : null;
      if (!receipt || receipt.status !== error.status) {
        // A bodyless 404 is an absent route on an older server, not issue denial.
        if (error.status === 404 && !z.object({ code: z.string() }).safeParse(error.body).success) return null;
        throw error;
      }
      result = receipt;
    }
    return result && sameResourceIdentity(result.issue_id, id) && result.request_id === requestId && result.action === action ? result : null;
  }

  async getInboxEntry(params: { workspaceId?: string } = {}, options?: { signal?: AbortSignal }) {
    if (params.workspaceId !== undefined && !z.uuid().safeParse(params.workspaceId).success) throw new TypeError("Invalid inbox workspace");
    const query = new URLSearchParams();
    if (params.workspaceId) query.set("workspace_id", params.workspaceId.toLowerCase());
    return parseInboxEntryResponse(await this.fetchCollaboration(`/api/me/inbox-entry${query.size ? `?${query}` : ""}`, { signal: options?.signal }), params.workspaceId);
  }

  async getAccountActionableInbox(options?: { signal?: AbortSignal }) {
    return parseUnifiedActionableInboxResponse(
      await this.fetchCollaboration("/api/me/inbox/actionable", { signal: options?.signal }),
    );
  }

  async getCollaborationNotifications(params: { cursor?: string; view?: CollaborationNotificationView; includeArchived?: boolean } & CollaborationNotificationWindowRequest = {}, options?: { signal?: AbortSignal }) {
    const modes = [params.anchor, params.position, params.newerCursor, params.cursor].filter((value) => value !== undefined);
    const isWindow = params.anchor !== undefined || params.position !== undefined || params.newerCursor !== undefined || params.cursor?.startsWith("ni1.") === true;
    if (modes.length > 1 || params.view !== undefined && (!isCollaborationNotificationView(params.view) || params.includeArchived !== undefined) ||
      isWindow && (params.view === undefined || params.includeArchived !== undefined)) throw new TypeError("Invalid collaboration notification view");
    const query = new URLSearchParams({ limit: "50" });
    if (params.cursor !== undefined) query.set("cursor", params.cursor);
    if (params.anchor !== undefined) query.set("anchor", params.anchor);
    if (params.position !== undefined) query.set("position", params.position);
    if (params.newerCursor !== undefined) query.set("newer_cursor", params.newerCursor);
    if (params.view !== undefined) query.set("view", params.view);
    if (params.includeArchived === true) query.set("include_archived", "true");
    const view = params.view ?? (params.includeArchived === true ? undefined : "all");
    const raw = await this.fetchCollaboration(`/api/me/collaboration-notifications?${query}`, { signal: options?.signal });
    return isWindow && view !== undefined ? parseCollaborationNotificationWindow(raw, view, params) : parseCollaborationNotifications(raw, view);
  }

  async updateCollaborationNotification(id: string, action: "read" | "archive" | "unarchive", options?: { signal?: AbortSignal }) {
    const result = parseCollaborationNotificationReceipt(await this.fetchCollaboration(`/api/me/collaboration-notifications/${encodeURIComponent(id)}/${action}`, { method: "POST", signal: options?.signal }));
    return result && sameResourceIdentity(result.id, id) ? result : null;
  }

  async updateCollaborationIssueNotifications(issueId: string, action: "read" | "archive" | "unarchive", options?: { signal?: AbortSignal }) {
    return parseCollaborationNotificationBatchReceipt(
      await this.fetchCollaboration(`/api/me/collaboration-notifications/issues/${encodeURIComponent(issueId)}/${action}`, { method: "POST", signal: options?.signal }),
    );
  }

  async setCollaborationIssueInboxPin(
    issueId: string,
    data: { pinned: boolean; expected_revision: number },
    options?: { signal?: AbortSignal },
  ): Promise<InboxPinReceipt> {
    if (!z.uuid().safeParse(issueId).success || !Number.isInteger(data.expected_revision) || data.expected_revision < 0) {
      throw new TypeError("Invalid collaboration issue pin request");
    }
    const raw = await this.fetchCollaboration(`/api/me/collaboration-notifications/issues/${encodeURIComponent(issueId)}/pin`, {
      method: "PUT", body: JSON.stringify(data), signal: options?.signal,
    });
    const receipt = parseWithFallback<InboxPinReceipt | null>(raw, InboxPinReceiptSchema, null, {
      endpoint: "PUT /api/me/collaboration-notifications/issues/:issueId/pin", redact: true,
    });
    if (!receipt || receipt.group_kind !== "issue" || !sameResourceIdentity(receipt.group_id, issueId) ||
      receipt.pin_revision <= data.expected_revision || (receipt.pinned_at !== null) !== data.pinned) {
      throw new Error("Invalid collaboration issue pin response");
    }
    return receipt;
  }

  async snoozeCollaborationIssue(
    issueId: string,
    data: { snoozed_until: string; expected_revision: number; note?: string },
    options?: { signal?: AbortSignal },
  ): Promise<InboxSnoozeReceipt> {
    if (!z.uuid().safeParse(issueId).success || !Number.isInteger(data.expected_revision) || data.expected_revision < 0 ||
      !z.iso.datetime({ offset: true }).safeParse(data.snoozed_until).success) {
      throw new TypeError("Invalid collaboration issue snooze request");
    }
    const body: { snoozed_until: string; expected_revision: number; note?: string } = {
      snoozed_until: data.snoozed_until, expected_revision: data.expected_revision,
    };
    if (data.note !== undefined && data.note.trim() !== "") body.note = data.note.trim();
    return this.writeCollaborationIssueSnooze(issueId, "snooze", body, options);
  }

  async unsnoozeCollaborationIssue(
    issueId: string,
    data: { expected_revision: number },
    options?: { signal?: AbortSignal },
  ): Promise<InboxSnoozeReceipt> {
    if (!z.uuid().safeParse(issueId).success || !Number.isInteger(data.expected_revision) || data.expected_revision < 0) {
      throw new TypeError("Invalid collaboration issue unsnooze request");
    }
    return this.writeCollaborationIssueSnooze(issueId, "unsnooze", data, options);
  }

  async undoCollaborationIssueSnooze(
    issueId: string,
    data: { undo_token: string },
    options?: { signal?: AbortSignal },
  ): Promise<InboxSnoozeReceipt> {
    if (!z.uuid().safeParse(issueId).success || data.undo_token.trim() === "") {
      throw new TypeError("Invalid collaboration issue snooze undo request");
    }
    return this.writeCollaborationIssueSnooze(issueId, "snooze/undo", data, options);
  }

  private async writeCollaborationIssueSnooze(
    issueId: string,
    action: "snooze" | "unsnooze" | "snooze/undo",
    data: Record<string, string | number>,
    options?: { signal?: AbortSignal },
  ): Promise<InboxSnoozeReceipt> {
    const raw = await this.fetchCollaboration(
      `/api/me/collaboration-notifications/issues/${encodeURIComponent(issueId)}/${action}`,
      { method: "POST", body: JSON.stringify(data), signal: options?.signal },
    );
    const receipt = parseWithFallback<InboxSnoozeReceipt | null>(raw, InboxSnoozeReceiptSchema, null, {
      endpoint: `POST /api/me/collaboration-notifications/issues/:issueId/${action}`, redact: true,
    });
    if (!receipt || receipt.group_kind !== "issue" || !sameResourceIdentity(receipt.group_id, issueId) || receipt.revision <= 0) {
      throw new Error("Invalid collaboration issue snooze response");
    }
    if (action !== "snooze/undo" && (
      typeof data.expected_revision !== "number" || receipt.revision <= data.expected_revision
    )) {
      throw new Error("Invalid collaboration issue snooze response");
    }
    if (action === "snooze") {
      const requestedUntil = data.snoozed_until;
      const returnedUntil = receipt.snoozed_until;
      const fraction = (value: string) => value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1]?.replace(/0+$/, "") ?? "";
      if (typeof requestedUntil !== "string" || returnedUntil === null ||
        Date.parse(returnedUntil) !== Date.parse(requestedUntil) || fraction(returnedUntil) !== fraction(requestedUntil)) {
        throw new Error("Invalid collaboration issue snooze response");
      }
    } else if (action === "unsnooze" && (
      receipt.snoozed_until !== null || receipt.reminded_at === null || !Number.isFinite(Date.parse(receipt.reminded_at))
    )) {
      throw new Error("Invalid collaboration issue snooze response");
    }
    return receipt;
  }

  async markAllCollaborationNotificationsRead(options?: { signal?: AbortSignal }) {
    return parseCollaborationNotificationBatchReceipt(
      await this.fetchCollaboration("/api/me/collaboration-notifications/read-all", { method: "POST", signal: options?.signal }),
    );
  }

  async archiveReadCollaborationNotifications(options?: { signal?: AbortSignal }) {
    return parseCollaborationNotificationBatchReceipt(
      await this.fetchCollaboration("/api/me/collaboration-notifications/archive-read", { method: "POST", signal: options?.signal }),
    );
  }

  private async writeCollaborationOperation(
    path: string,
    input: CollaborationWriteInput,
    fields: {
      target_user_id?: string; purpose?: string; note?: string; information_request_id?: string; expected_status?: string;
      basis?: string; submission_id?: string; draft_id?: string; attachment_ids?: string[]; source_comment_id?: string;
      action?: CollaborationLifecycleAction; status?: string; status_options_version?: string;
      title?: string; description?: string; start_date?: string | null; due_date?: string | null;
      priority?: CollaborationEditInput["priority"]; label_ids?: CollaborationEditInput["labelIds"]; properties?: CollaborationEditInput["properties"];
      project_id?: string | null; parent_issue_id?: string | null; stage?: number | null;
      current_iteration_id?: string | null; expected_revision?: string; expected_iteration_revision?: string; iteration_reason?: string; allow_completed?: boolean;
      completion?: DeliveryCompletionBinding;
      unblock_condition?: string; estimated_resolution_at?: string; information_repair?: CollaborationInformationRepairSelection;
    },
    options?: { signal?: AbortSignal },
    method: "POST" | "PATCH" | "PUT" = "POST",
  ) {
    const raw = await this.fetchCollaborationWorkflow(path, {
      method,
      signal: options?.signal,
      headers: { "Idempotency-Key": input.requestId },
      body: JSON.stringify({
        expected_collaboration_revision: input.expectedCollaborationRevision,
        expected_lifecycle_epoch: input.expectedLifecycleEpoch,
        expected_participant_epoch: input.expectedParticipantEpoch,
        expected_account_epoch: input.expectedAccountEpoch,
        ...fields,
      }),
    });
    return parseCollaborationOperation(raw);
  }

  async addCollaborationParticipant(id: string, input: CollaborationParticipantInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/participants`, input, {
      target_user_id: input.targetUserId,
    }, options);
  }

  async createCollaborationHandoff(id: string, input: CollaborationHandoffInput, options?: { signal?: AbortSignal }) {
    if (input.purpose === "transfer" && ("expectedStatus" in input || "statusOptionsVersion" in input)) {
      throw new TypeError("Transfer does not accept status confirmation fields");
    }
    if (input.purpose === "transfer" && ("unblockCondition" in input || "estimatedResolutionAt" in input || "informationRepair" in input)) {
      throw new TypeError("Transfer does not accept information metadata");
    }
    if (input.purpose !== "information_repair" && "informationRepair" in input ||
      input.purpose === "information_repair" && ("unblockCondition" in input || "estimatedResolutionAt" in input)) {
      throw new TypeError("Information repair and block metadata are separate request kinds");
    }
    const metadata = input.purpose === "information" && (input.unblockCondition !== undefined || input.estimatedResolutionAt !== undefined)
      ? CollaborationInformationMetadataSchema.parse({ unblock_condition: input.unblockCondition, estimated_resolution_at: input.estimatedResolutionAt }) : {};
    if (Object.keys(metadata).length > 0 || input.purpose === "information_repair") CollaborationInformationTextSchema.parse(input.note);
    const repair = input.purpose === "information_repair" ? CollaborationInformationRepairSelectionSchema.parse(input.informationRepair) : undefined;
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/handoffs`, input, {
      target_user_id: input.targetUserId,
      purpose: input.purpose,
      note: input.note,
      ...(input.purpose !== "transfer" ? { expected_status: input.expectedStatus, status_options_version: input.statusOptionsVersion } : {}),
      ...metadata,
      ...(repair ? { information_repair: repair } : {}),
    }, options);
  }

  private informationHistoryQuery(params: { limit?: number; cursor?: string }) {
    const limit = params.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new TypeError("Information history limit must be from 1 to 50");
    const query = new URLSearchParams({ limit: String(limit) });
    if (params.cursor !== undefined) query.set("cursor", CollaborationInformationCursorSchema.parse(params.cursor));
    return { query, limit };
  }

  private fetchCollaborationInformationHistory(path: string, options?: { signal?: AbortSignal }) {
    return withRequestDeadline({ ...options, timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS }, this.endpointController.signal,
      (signal) => this.fetchCollaborationOptionalHistory(path, { signal, cache: "no-store" }, 65_536));
  }

  async getCollaborationInformationHistory(id: string, params: { limit?: number; cursor?: string } = {}, options?: { signal?: AbortSignal }) {
    const { query, limit } = this.informationHistoryQuery(params);
    const page = parseCollaborationInformationHistory(await this.fetchCollaborationInformationHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/handoffs?${query}`, options));
    return page && sameResourceIdentity(page.issue_id, id) && page.items.length <= limit ? page : null;
  }

  async getCollaborationInformationHandoff(id: string, handoffId: string, options?: { signal?: AbortSignal }) {
    const detail = parseCollaborationInformationDetail(await this.fetchCollaborationInformationHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/handoffs/${encodeURIComponent(handoffId)}`, options));
    return detail && sameResourceIdentity(detail.issue_id, id) && sameResourceIdentity(detail.item.handoff_id, handoffId) ? detail : null;
  }

  async getCollaborationInformationExchange(id: string, handoffId?: string | null, options?: { signal?: AbortSignal }) {
    const query = new URLSearchParams();
    if (handoffId != null) query.set("handoff_id", handoffId);
    const path = `/api/collaboration/issues/${encodeURIComponent(id)}/information-exchange${query.size ? `?${query}` : ""}`;
    const data = await withRequestDeadline({ ...options, timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS }, this.endpointController.signal,
      (signal) => this.fetchCollaborationOptionalHistory(path, { signal, cache: "no-store" }, 262_144));
    const exchange = parseCollaborationInformationExchange(data);
    return exchange && sameResourceIdentity(exchange.issue_id, id) &&
      (handoffId == null || exchange.selected_handoff_id !== null && sameResourceIdentity(exchange.selected_handoff_id, handoffId)) ? exchange : null;
  }

  async getCollaborationInformationRepairAffected(id: string, repairId: string, params: { limit?: number; cursor?: string } = {}, options?: { signal?: AbortSignal }) {
    const { query, limit } = this.informationHistoryQuery(params);
    const page = parseCollaborationInformationAffected(await this.fetchCollaborationInformationHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/handoffs/${encodeURIComponent(repairId)}/superseded-requests?${query}`, options));
    return page && sameResourceIdentity(page.issue_id, id) && sameResourceIdentity(page.repair_handoff_id, repairId) && page.items.length <= limit ? page : null;
  }

  /** The recipient comes from the request on the server, never from the client. */
  async returnCollaborationInformation(id: string, input: CollaborationInformationReturnInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/information-returns`, input, {
      information_request_id: input.informationRequestId,
      expected_status: input.expectedStatus,
      status_options_version: input.statusOptionsVersion,
      note: input.note,
    }, options);
  }

  async returnCollaborationAcceptance(id: string, input: CollaborationAcceptanceReturnInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/acceptance-returns`, input, {
      submission_id: input.submissionId, target_user_id: input.targetUserId, note: input.note,
      expected_status: input.expectedStatus, status_options_version: input.statusOptionsVersion,
    }, options);
  }

  async getCollaborationDeliveryHistory(id: string, params: { limit?: number; cursor?: string } = {}, options?: { signal?: AbortSignal }) {
    z.uuid().parse(id);
    const query = z.strictObject({ limit: z.number().int().min(1).max(100).optional(), cursor: z.string().min(1).max(512).optional() }).parse(params);
    const search = new URLSearchParams();
    if (query.limit !== undefined) search.set("limit", String(query.limit));
    if (query.cursor !== undefined) search.set("cursor", query.cursor);
    const raw = await this.fetchCollaborationOptionalHistory(`/api/collaboration/issues/${encodeURIComponent(id)}/acceptance-submissions${search.size ? `?${search}` : ""}`, { signal: options?.signal });
    const page = parseCollaborationDeliveryHistory(raw);
    return page && sameResourceIdentity(page.issue_id, id) && page.items.length <= (query.limit ?? 50) && page.next_cursor !== query.cursor ? page : null;
  }

  /** Hands the stage result to the creator. It never completes the issue. */
  async submitCollaborationAcceptance(id: string, input: CollaborationAcceptanceInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/acceptance-submissions`, input, {
      expected_status: input.expectedStatus,
      status_options_version: input.statusOptionsVersion,
      note: input.note,
      basis: input.basis,
      draft_id: input.draftId,
      attachment_ids: input.attachmentIds,
      source_comment_id: input.sourceCommentId,
    }, options);
  }

  async removeCollaborationParticipant(id: string, userId: string, input: CollaborationWriteInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/participants/${encodeURIComponent(userId)}/remove`, input, {}, options);
  }

  async leaveCollaborationIssue(id: string, input: CollaborationWriteInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/leave`, input, {}, options);
  }

  async getCollaborationOperation(id: string, requestId: string, options?: { signal?: AbortSignal }) {
    const raw = await this.fetchCollaborationWorkflow(`/api/collaboration/issues/${encodeURIComponent(id)}/operations/${encodeURIComponent(requestId)}`, { signal: options?.signal });
    const result = parseCollaborationOperation(raw);
    if (!result && hasCollaborationStageRefusalData(raw)) throw new Error("Collaboration stage refusal is unavailable");
    return result;
  }

  private async fetchCollaborationWorkflow(path: string, options?: RequestInit): Promise<unknown> {
    try { return await this.fetchCollaboration(path, options); }
    catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (options?.method === "POST" && !error.isStaleAuthResponse && [403, 404].includes(error.status) &&
        typeof error.body === "object" && error.body !== null && Object.hasOwn(error.body, "status") && Object.hasOwn(error.body, "collaboration_revision")) {
        const receipt = parseCollaborationOperation(error.body);
        // A committed role/file refusal carries its own status and revision.
        // It does not establish loss of the caller's independent issue access.
        if (receipt?.status === error.status && receipt.delivery_confirmation === undefined &&
          collaborationDeliveryRefusalStatus(receipt.code) === error.status) return receipt;
        // A malformed declared receipt proves neither the outcome nor access loss.
        return undefined;
      }
      if (![401, 403, 404, 410].includes(error.status)) {
        const receipt = parseCollaborationOperation(error.body);
        if (receipt?.status === error.status) return receipt;
        // Older workflow writers omit status. Preserve only the validated
        // receipt for their error contract, never the raw private HTTP body.
        if (receipt) throw new ApiError("Collaboration workflow request failed", error.status, error.statusText, receipt, () => !error.isStaleAuthResponse, error.retryAfterSeconds);
      }
      throw new ApiError("Collaboration workflow request failed", error.status, error.statusText, undefined, () => !error.isStaleAuthResponse, error.retryAfterSeconds);
    }
  }

  /** Optional participant projection retains the issue's independent read basis. */
  private async fetchCollaborationParticipants(
    path: string, options?: RequestInit,
  ): Promise<{ body: unknown; status: number }> {
    const scope = this.getSessionScope();
    const authEpoch = this.authEpoch;
    try {
      const response = await this.fetchCollaborationVersionedRead(path, options,
        (candidate) => this.fetchRaw(candidate, { ...options, extraHeaders: { "Content-Type": "application/json" } }));
      const body: unknown = await response.json();
      if (scope !== this.getSessionScope() || authEpoch !== this.authEpoch) {
        throw new DOMException("Collaboration request superseded", "AbortError");
      }
      options?.signal?.throwIfAborted();
      return { body, status: response.status };
    } catch (error) {
      if (scope !== this.getSessionScope()) throw new DOMException("Collaboration request superseded", "AbortError");
      options?.signal?.throwIfAborted();
      // Syntax errors may embed private response text; never expose it.
      if (error instanceof SyntaxError) return { body: undefined, status: 0 };
      if (!(error instanceof ApiError)) throw error;
      // Optional resource scope can be absent without losing the issue's read
      // basis. Only an explicit object denial clears the protected issue cache.
      if (error.status === 404 && !z.object({ code: z.literal("not_found") }).safeParse(error.body).success) {
        return { body: undefined, status: error.status };
      }
      throw new ApiError("Collaboration participants request failed", error.status, error.statusText, undefined, () => !error.isStaleAuthResponse, error.retryAfterSeconds);
    }
  }

  async getCollaborationParticipants(id: string, options?: { signal?: AbortSignal }) {
    if (!z.uuid().safeParse(id).success) throw new TypeError("Invalid collaboration issue");
    const raw = await this.fetchCollaborationParticipants(`/api/collaboration/issues/${encodeURIComponent(id)}/participants`, { signal: options?.signal });
    const result = parseCollaborationParticipants(raw.body);
    return result?.issue_id === id.toLowerCase() ? result : null;
  }

  async getCollaborationStatusOptions(id: string, action: CollaborationStatusAction, options?: { signal?: AbortSignal }) {
    const query = new URLSearchParams({ action });
    const raw = await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/status-options?${query}`, { signal: options?.signal });
    const statusOptions = parseCollaborationStatusOptions(raw);
    return statusOptions?.action === action ? statusOptions : null;
  }

  async getCollaborationFieldOptions(id: string, options?: { signal?: AbortSignal; parentSearch?: string }) {
    const suffix = options?.parentSearch ? `?${new URLSearchParams({ parent_search: options.parentSearch })}` : "";
    const raw = await this.fetchCollaboration(`/api/collaboration/issues/${encodeURIComponent(id)}/field-options${suffix}`, { signal: options?.signal });
    const fieldOptions = parseCollaborationFieldOptions(raw);
    return fieldOptions && sameResourceIdentity(fieldOptions.issue_id, id) ? fieldOptions : null;
  }

  async changeCollaborationStatus(id: string, input: CollaborationStatusInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}`, input, {
      status: input.status,
      status_options_version: input.statusOptionsVersion,
    }, options, "PATCH");
  }

  async editCollaborationIssue(id: string, input: CollaborationEditInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}`, input, {
      title: input.title,
      description: input.description,
      start_date: input.startDate,
      due_date: input.dueDate,
      priority: input.priority,
      label_ids: input.labelIds,
      properties: input.properties,
      project_id: input.projectId,
      parent_issue_id: input.parentIssueId,
      stage: input.stage,
    }, options, "PATCH");
  }

  async changeCollaborationIteration(id: string, input: CollaborationIterationInput, options?: { signal?: AbortSignal }) {
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/iteration`, input, {
      current_iteration_id: input.iterationId, expected_revision: input.expectedIssueRevision,
      expected_iteration_revision: input.expectedIterationRevision, iteration_reason: input.iterationReason,
      allow_completed: input.allowCompleted,
    }, options, "PUT");
  }

  async changeCollaborationLifecycle(id: string, input: CollaborationLifecycleInput, options?: { signal?: AbortSignal }) {
    const completion = input.completion === undefined ? undefined : CompletionBindingSchema.parse(input.completion);
    if (completion && (input.action !== "complete" || completion.operation_id !== input.requestId)) throw new Error("Completion operation identity mismatch");
    return this.writeCollaborationOperation(`/api/collaboration/issues/${encodeURIComponent(id)}/lifecycle`, input, {
      action: input.action,
      status: input.status,
      status_options_version: input.statusOptionsVersion,
      submission_id: input.submissionId,
      note: input.note,
      basis: input.basis,
      draft_id: input.draftId,
      attachment_ids: input.attachmentIds,
      source_comment_id: input.sourceCommentId,
      completion,
    }, options);
  }

  private async readCollaborationCompletion<T>(path: string, schema: z.ZodType<T>, init: RequestInit): Promise<CollaborationCompletionRead<T>> {
    try {
      const value = parseWithFallback<T | null>(await this.fetchCollaboration(path, { ...init, cache: "no-store" }), schema, null, { endpoint: path.split("?", 1)[0]!, redact: true });
      return value === null ? { state: "unavailable", code: null } : { state: "available", value };
    } catch (error) {
      if (!(error instanceof ApiError) || error.isStaleAuthResponse) throw error;
      const code = collaborationStageErrorCode(error.body);
      if ((error.status === 404 || error.status === 405) && code === null) return { state: "unavailable", code: null };
      if (error.status === 403 || error.status === 404) return { state: "denied" };
      if ([400, 405, 409, 503].includes(error.status)) return { state: "unavailable", code };
      throw error;
    }
  }

  async listCollaborationCompletionCandidates(issueId: string, sourceIssueId: string, params: { limit?: number; cursor?: string } = {}, options: { admin?: boolean; signal?: AbortSignal } = {}): Promise<CollaborationCompletionRead<CollaborationCompletionCandidates>> {
    completionUUID.parse(issueId); completionUUID.parse(sourceIssueId);
    const page = z.strictObject({ limit: z.number().int().min(1).max(50).optional(), cursor: z.string().min(1).max(2048).optional() }).parse(params);
    const query = new URLSearchParams({ source_issue_id: sourceIssueId, limit: String(page.limit ?? 20) });
    if (page.cursor) query.set("cursor", page.cursor);
    const result = await this.readCollaborationCompletion(`/api/${options.admin ? "admin/" : ""}collaboration/issues/${issueId}/delivery-evidence/candidates?${query}`,
      options.admin ? AdminCollaborationCompletionCandidatesSchema : CollaborationCompletionCandidatesSchema, { signal: options.signal });
    if (result.state !== "available") return result;
    const value = result.value;
    return value.issue_id === issueId && value.source_issue_id === sourceIssueId && value.items.length <= (page.limit ?? 20) &&
      (value.next_cursor === null || value.next_cursor !== page.cursor) ? result : { state: "unavailable", code: null };
  }

  async previewCollaborationCompletion(issueId: string, input: CollaborationCompletionPreviewInput, options: { admin?: boolean; signal?: AbortSignal } = {}): Promise<CollaborationCompletionRead<CollaborationCompletionPreview>> {
    completionUUID.parse(issueId);
    const body = CollaborationCompletionPreviewInputSchema.parse(input);
    if (body.target.issue_id !== issueId || (body.target.kind === "collaboration_admin") !== (options.admin === true)) throw new Error("Completion target scope mismatch");
    const result = await this.readCollaborationCompletion(`/api/${options.admin ? "admin/" : ""}collaboration/issues/${issueId}/delivery-evidence/completion-preview`, CollaborationCompletionPreviewSchema,
      { method: "POST", signal: options.signal, body: JSON.stringify(body) });
    if (result.state !== "available") return result;
    const value = result.value;
    return value.issue_id === issueId && value.issue_revision === body.target.expected_issue_revision && value.source_issue_id === body.source_issue_id && value.target_status === body.target.target_status &&
      (value.observation === null || value.observation.approval_id === body.approval_id) &&
      (value.authorization_binding === null || JSON.stringify(value.authorization_binding.target) === JSON.stringify(body.target)) ? result : { state: "unavailable", code: null };
  }

  async getAdminMe(options?: { signal?: AbortSignal }) {
    const raw = await this.fetch<unknown>("/api/admin/me", { signal: options?.signal });
    return parseAdminMe(raw);
  }

  private adminCollaborationPageQuery(params: { limit?: number; cursor?: string } = {}) {
    const query = z.strictObject({ limit: z.number().int().min(1).max(100).optional(), cursor: z.uuid().optional() }).parse(params);
    const search = new URLSearchParams();
    if (query.limit !== undefined) search.set("limit", String(query.limit));
    if (query.cursor) search.set("cursor", query.cursor);
    return search.size ? `?${search}` : "";
  }

  async getAdminCollaborationIssues(params: { limit?: number; cursor?: string } = {}, options?: { signal?: AbortSignal }) {
    return parseAdminCollaborationIssueList(await this.fetch<unknown>(`/api/admin/collaboration/issues${this.adminCollaborationPageQuery(params)}`, { signal: options?.signal }));
  }

  async getAdminCollaborationIssue(id: string, options?: { signal?: AbortSignal }) {
    z.uuid().parse(id);
    const result = parseAdminCollaborationDetail(await this.fetch<unknown>(`/api/admin/collaboration/issues/${encodeURIComponent(id)}`, { signal: options?.signal }));
    return result?.issueId === id.toLowerCase() ? result : null;
  }

  async getAdminCollaborationCandidates(id: string, params: { limit?: number; cursor?: string } = {}, options?: { signal?: AbortSignal }) {
    z.uuid().parse(id);
    const result = parseAdminCollaborationCandidates(await this.fetch<unknown>(`/api/admin/collaboration/issues/${encodeURIComponent(id)}/reopen-candidates${this.adminCollaborationPageQuery(params)}`, { signal: options?.signal }));
    return result?.issueId === id.toLowerCase() ? result : null;
  }

  async changeAdminCollaborationLifecycle(id: string, body: AdminCollaborationChange, key: string) {
    z.uuid().parse(id);
    z.uuid().parse(key);
    const input = AdminCollaborationChangeSchema.parse(body);
    if (input.completion && input.completion.operation_id !== key) throw new Error("Completion operation identity mismatch");
    const raw = await this.fetch<unknown>(`/api/admin/collaboration/issues/${encodeURIComponent(id)}/lifecycle`, {
      method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ action: input.action,
        expected_collaboration_revision: input.expectedCollaborationRevision, expected_status: input.expectedStatus,
        target_status: input.targetStatus, status_options_version: input.statusOptionsVersion, reason: input.reason,
        successor_user_id: input.successorUserId, completion: input.completion }),
    });
    const result = parseAdminCollaborationResult(raw);
    return result && matchesAdminCollaborationResult(result, id, key, input) ? result : null;
  }

  async getAdminCollaborationMemoryVersions(id: string, params: { limit?: number; cursor?: string } = {}, options?: { signal?: AbortSignal }) {
    z.uuid().parse(id);
    const query = z.strictObject({ limit: z.number().int().min(1).max(100).optional(), cursor: positiveVersion.optional() }).parse(params);
    const search = new URLSearchParams();
    if (query.limit !== undefined) search.set("limit", String(query.limit));
    if (query.cursor) search.set("cursor", query.cursor);
    const result = parseAdminCollaborationMemoryVersions(await this.fetch<unknown>(
      `/api/admin/collaboration/issues/${encodeURIComponent(id)}/memory/versions${search.size ? `?${search}` : ""}`, { signal: options?.signal }));
    return result?.issueId === id.toLowerCase() ? result : null;
  }

  async purgeAdminCollaborationMemoryVersion(id: string, body: AdminCollaborationMemoryPurge, key: string) {
    z.uuid().parse(id);
    z.uuid().parse(key);
    const input = AdminCollaborationMemoryPurgeSchema.parse(body);
    const result = parseAdminCollaborationMemoryResult(await this.fetch<unknown>(
      `/api/admin/collaboration/issues/${encodeURIComponent(id)}/memory/versions/${encodeURIComponent(input.version)}/purge`, {
        method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ reason: input.reason }),
      }));
    return result && matchesAdminCollaborationMemoryResult(result, id, key, input) ? result : null;
  }

  /** The shared administration operation GET returns the purge-specific result shape. */
  async getAdminCollaborationMemoryOperation(id: string, key: string, options?: { signal?: AbortSignal }) {
    z.uuid().parse(id);
    z.uuid().parse(key);
    const result = parseAdminCollaborationMemoryResult(await this.fetch<unknown>(`/api/admin/collaboration/issues/${encodeURIComponent(id)}/operations/${encodeURIComponent(key)}`, { signal: options?.signal }));
    return result && matchesAdminCollaborationMemoryResult(result, id, key) ? result : null;
  }

  async getAdminCollaborationOperation(id: string, key: string, options?: { signal?: AbortSignal }) {
    z.uuid().parse(id);
    z.uuid().parse(key);
    const result = parseAdminCollaborationResult(await this.fetch<unknown>(`/api/admin/collaboration/issues/${encodeURIComponent(id)}/operations/${encodeURIComponent(key)}`, { signal: options?.signal }));
    return result && matchesAdminCollaborationResult(result, id, key) ? result : null;
  }

  async getAdminResources(kind: AdminResourceKind, options?: { signal?: AbortSignal }) {
    return parseAdminResourceList(await this.fetch<unknown>(`/api/admin/resources?${new URLSearchParams({ kind })}`, { signal: options?.signal }));
  }

  private async adminResourceMultipart(path: string, body: FormData, operationId?: string, signal?: AbortSignal): Promise<unknown> {
    const endpointEpoch = this.endpointEpoch;
    const authEpoch = this.authEpoch;
    const response = await this.fetchRaw(path, { method: "POST", body, signal, headers: operationId ? { "Idempotency-Key": operationId } : undefined });
    const raw: unknown = await response.json();
    if (endpointEpoch !== this.endpointEpoch || authEpoch !== this.authEpoch) throw new Error("Admin session changed");
    return raw;
  }

  async previewAdminResource(kind: AdminResourceKind, input: AdminResourceUpload, options?: { signal?: AbortSignal }) {
    const body = new FormData();
    body.append("file", input.file, input.filename);
    body.append("key", input.key);
    return parseAdminResourcePreview(await this.adminResourceMultipart(`/api/admin/resources/${encodeURIComponent(kind)}/preview`, body, undefined, options?.signal));
  }

  async publishAdminResource(kind: AdminResourceKind, input: AdminResourcePublish, operationId: string) {
    const body = new FormData();
    body.append("file", input.file, input.filename);
    body.append("preview_digest", input.previewDigest);
    body.append("expected_version", input.expectedVersion ?? "");
    body.append("reason", input.reason);
    return parseAdminResourceResult(await this.adminResourceMultipart(`/api/admin/resources/${encodeURIComponent(kind)}/${encodeURIComponent(input.key)}/publish`, body, operationId));
  }

  async withdrawAdminResource(kind: AdminResourceKind, key: string, input: AdminResourceWithdraw, operationId: string) {
    return parseAdminResourceResult(await this.fetch<unknown>(`/api/admin/resources/${encodeURIComponent(kind)}/${encodeURIComponent(key)}/withdraw`, {
      method: "POST", headers: { "Idempotency-Key": operationId }, body: JSON.stringify({ expected_version: input.expectedVersion, reason: input.reason }),
    }));
  }

  async getAdminResourceOperation(operationId: string, options?: { signal?: AbortSignal }) {
    return parseAdminResourceResult(await this.fetch<unknown>(`/api/admin/resources/operations/${encodeURIComponent(operationId)}`, { signal: options?.signal }));
  }

  async getAdminTasks(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminExecutionList(await this.fetch<unknown>(`/api/admin/tasks?${params}`, { signal: options?.signal }));
  }

  async getAdminTask(id: string, options?: { signal?: AbortSignal }) {
    return parseAdminExecution(await this.fetch<unknown>(`/api/admin/tasks/${encodeURIComponent(id)}`, { signal: options?.signal }));
  }

  async getAdminIssues(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminIssueList(await this.fetch<unknown>(`/api/admin/issues?${params}`, { signal: options?.signal }));
  }

  async getAdminUsers(filters: AdminUserFilters = {}, options?: { signal?: AbortSignal }) {
    const params = new URLSearchParams();
    const values = { q: filters.q, status: filters.status, role: filters.role, time_from: filters.timeFrom, time_to: filters.timeTo, cursor: filters.cursor, limit: filters.limit, timezone: filters.timezone };
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== "") params.set(key, String(value));
    }
    return parseAdminUsers(await this.fetch<unknown>(`/api/admin/users?${params}`, { signal: options?.signal }));
  }

  async getAdminUser(id: string, options?: { signal?: AbortSignal }) {
    return parseAdminUserDetail(await this.fetch<unknown>(`/api/admin/users/${encodeURIComponent(id)}`, { signal: options?.signal }));
  }

  async changeAdminAccount(id: string, action: AdminAccountAction, body: AdminAccountChange, key: string) {
    return parseAdminUserOperation(await this.fetch<unknown>(`/api/admin/users/${encodeURIComponent(id)}/${action}`, {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({ expected_auth_version: body.expectedAuthVersion, reason: body.reason, password: body.password, temporary_password: body.temporaryPassword, username: body.username }),
    }));
  }

  async changeAdminRole(id: string, body: AdminRoleChange, key: string) {
    return parseAdminUserOperation(await this.fetch<unknown>(`/api/admin/users/${encodeURIComponent(id)}/role`, {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({ role: body.role, expected_role: body.expectedRole, expected_auth_version: body.expectedAuthVersion, reason: body.reason, password: body.password }),
    }));
  }

  async getAdminInbox(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminInbox(await this.fetch<unknown>(`/api/admin/operation-inbox?${params}`, { signal: options?.signal }));
  }

  async changeAdminInboxReview(id: string, body: InboxReviewChange, key: string) {
    return parseAdminInboxReview(await this.fetch<unknown>(`/api/admin/operation-inbox/${encodeURIComponent(id)}/${body.action}`, {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({ expected_version: body.expectedVersion, expected_review_id: body.expectedReviewId, reason: body.reason,
        recipient_id: body.recipientId, handoff_note: body.handoffNote }),
    }));
  }

  async getAdminOperations(key: string, options?: { signal?: AbortSignal }) {
    const params = new URLSearchParams({ idempotency_key: key });
    return parseAdminUserOperations(await this.fetch<unknown>(`/api/admin/operations?${params}`, { signal: options?.signal }));
  }

  async getAdminOperation(id: string, options?: { signal?: AbortSignal }) {
    return parseAdminOperation(await this.fetch<unknown>(`/api/admin/operations/${encodeURIComponent(id)}`, { signal: options?.signal }));
  }

  async getAdminOverview(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminOverview(await this.fetch<unknown>(`/api/admin/overview?${params}`, { signal: options?.signal }));
  }

  async getAdminAlertDeliveries(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminAlertDeliveries(await this.fetch<unknown>(`/api/admin/alert-deliveries?${params}`, { signal: options?.signal }));
  }

  async getAdminAlerts(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminAlerts(await this.fetch<unknown>(`/api/admin/alerts?${params}`, { signal: options?.signal }));
  }

  async getAdminAlert(id: string, options?: { signal?: AbortSignal }) {
    return parseAdminAlert(await this.fetch<unknown>(`/api/admin/alerts/${encodeURIComponent(id)}`, { signal: options?.signal }));
  }

  async changeAdminAlert(id: string, body: AdminAlertChange, key: string) {
    return parseAdminAlertResult(await this.fetch<unknown>(`/api/admin/alerts/${encodeURIComponent(id)}/${body.action}`, {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({ expected_version: body.expectedVersion, reason: body.reason,
        ...(body.action === "assign" ? { assignee_id: body.assigneeId } : {}),
        ...(body.action === "close" ? { resolution_code: body.resolutionCode, related_task_id: body.relatedTaskId } : {}),
      }),
    }));
  }

  async getAdminAgents(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminAgents(await this.fetch<unknown>(`/api/admin/agents?${params}`, { signal: options?.signal }));
  }

  async getAdminAgent(id: string, params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminAgentDetail(await this.fetch<unknown>(`/api/admin/agents/${encodeURIComponent(id)}?${params}`, { signal: options?.signal }));
  }

  async getAdminWorkspaces(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminWorkspaces(await this.fetch<unknown>(`/api/admin/workspaces?${params}`, { signal: options?.signal }));
  }

  async getAdminAudit(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminAudit(await this.fetch<unknown>(`/api/admin/audit?${params}`, { signal: options?.signal }));
  }

  async getAdminHealth(options?: { signal?: AbortSignal }) {
    return parseAdminHealth(await this.fetch<unknown>("/api/admin/health", { signal: options?.signal }));
  }

  async getAdminSettings(options?: { signal?: AbortSignal }) {
    return parseAdminSettings(await this.fetch<unknown>("/api/admin/settings", { signal: options?.signal }));
  }

  async changeAdminAlertThresholds(organizationId: string, body: AdminAlertThresholdChange, key: string) {
    return parseAdminAlertThresholdResult(await this.fetch<unknown>("/api/admin/alert-thresholds", {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({
        organization_id: organizationId, expected_version: body.expectedVersion,
        queue_minutes: body.queueMinutes, run_minutes: body.runMinutes, offline_minutes: body.offlineMinutes, reason: body.reason,
      }),
    }));
  }

  async changeAdminAlertSilence(organizationId: string, body: AdminAlertSilenceChange, key: string) {
    return parseAdminAlertSilenceResult(await this.fetch<unknown>("/api/admin/alert-silences", {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({
        organization_id: organizationId, expected_version: body.expectedVersion, rule: body.rule,
        duration_minutes: body.durationMinutes, reason: body.reason,
      }),
    }));
  }

  async getAdminCollaborationGate(options?: { signal?: AbortSignal }) {
    return parseAdminCollaborationGate(await this.fetch<unknown>("/api/admin/collaboration/gate", { signal: options?.signal }));
  }

  async changeAdminCollaborationGate(body: AdminCollaborationGateChange, key: string) {
    return parseAdminCollaborationGateResult(await this.fetch<unknown>("/api/admin/collaboration/gate", {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({ action: body.action, reason: body.reason,
         }),
    }));
  }

  async changeAdminAdmission(id: string, body: AdminAdmissionChange | AdminBatchAdmissionChange, key: string) {
    return parseAdminAdmissionResult(await this.fetch<unknown>(`/api/admin/installations/${encodeURIComponent(id)}/admission`, {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({
        admission: body.admission, expected_admission_version: body.expectedAdmissionVersion, reason: body.reason,
        batch_item: "batchItem" in body ? { actor_id: body.batchItem.actorId, group: body.batchItem.group } : undefined,
      }),
    }));
  }

  async cancelAdminExecution(id: string, body: AdminExecutionCancellation, key: string) {
    return parseAdminCancellationResult(await this.fetch<unknown>(`/api/admin/tasks/${encodeURIComponent(id)}/cancel`, {
      method: "POST", headers: { "Idempotency-Key": key },
      body: JSON.stringify({ reason: body.reason, expected_execution_fence: { runtime_id: body.expectedExecutionFence.runtimeId, dispatched_at: body.expectedExecutionFence.dispatchedAt, target_version: body.expectedExecutionFence.targetVersion } }),
    }));
  }

  setInstallationMetadataProof(value: InstallationMetadataProofInput | null): boolean {
    if (value === null) { this.installationMetadata = null; return true; }
    if (this.endpointFrozen || !value.userId || !/^[1-9][0-9]*$/.test(value.authVersion)) return false;
    try {
      if (new URL(value.serverUrl).toString().replace(/\/$/, "") !== new URL(this.baseUrl).toString().replace(/\/$/, "")) return false;
    } catch { return false; }
    const expiresAt = installationProofExpiry(value.proof);
    if (expiresAt === null || expiresAt <= Date.now()) return false;
    this.installationMetadata = { proof: value.proof, expiresAt, epoch: this.credentialEpoch };
    return true;
  }

  async getAdminInstallations(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminInstallationList(await this.fetch<unknown>(`/api/admin/installations?${params}`, { signal: options?.signal }));
  }

  async getAdminInstallationTelemetry(id: string, params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminInstallationTelemetry(await this.fetch<unknown>(`/api/admin/installations/${encodeURIComponent(id)}/telemetry?${params}`, { signal: options?.signal }));
  }

  async getAdminInstallation(id: string, options?: { signal?: AbortSignal }) {
    return parseAdminInstallationDetail(await this.fetch<unknown>(`/api/admin/installations/${encodeURIComponent(id)}`, { signal: options?.signal }));
  }

  async getAdminUnassociatedRuntimes(params: URLSearchParams, options?: { signal?: AbortSignal }) {
    return parseAdminUnassociatedRuntimes(await this.fetch<unknown>(`/api/admin/installations/unassociated?${params}`, { signal: options?.signal }));
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setToken(token: string | null) {
    if (token !== null || this.token !== null) this.credentialEpoch += 1;
    this.token = token;
    this.bumpAuthEpoch();
  }

  /** Marks the active credential as changed, so requests still in flight
   *  under the previous one stop speaking for the session. */
  private bumpAuthEpoch(): void {
    this.authEpoch += 1;
    this.installationMetadata = null;
  }

  private readCsrfToken(): string | null {
    if (typeof document === "undefined") return null;
    const match = document.cookie
      .split("; ")
      .find((c) => c.startsWith("multica_csrf="));
    return match ? match.split("=")[1] ?? null : null;
  }

  private authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;
    const slug = getCurrentSlug();
    if (slug) headers["X-Workspace-Slug"] = slug;
    const csrf = this.options.identity?.platform === "desktop" ? null : this.readCsrfToken();
    if (csrf) headers["X-CSRF-Token"] = csrf;
    const id = this.options.identity;
    if (id?.platform) headers["X-Client-Platform"] = id.platform;
    if (id?.version) headers["X-Client-Version"] = id.version;
    if (id?.os) headers["X-Client-OS"] = id.os;
    return headers;
  }

  private handleUnauthorized(sentEpoch: number) {
    // A 401 only ends the session whose credential it answered. When the
    // epoch has moved, a newer login already replaced the credential this
    // request was sent under, so the rejection speaks about the old session
    // and must leave the current one — token, user, callback — untouched.
    if (sentEpoch !== this.authEpoch) return;
    this.token = null;
    this.bumpAuthEpoch();
    // Workspace id is owned by the URL-driven workspace-storage singleton
    // (set by [workspaceSlug]/layout.tsx). On 401, the auth flow navigates
    // to /login which leaves the workspace route, and the next workspace
    // entry will overwrite the id. No clear needed here.
    this.options.onUnauthorized?.();
  }

  private async parseErrorMessage(res: Response, fallback: string): Promise<string> {
    try {
      const data = await res.json() as { error?: string };
      if (typeof data.error === "string" && data.error) return data.error;
    } catch {
      // Ignore non-JSON error bodies.
    }
    return fallback;
  }

  // Reads the response body once for both human-readable error message and
  // structured fields. The Response stream can only be consumed once, so
  // both pieces have to come from a single read.
  private async parseErrorBody(res: Response, fallback: string): Promise<{ message: string; body: unknown }> {
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return { message: fallback, body: undefined };
    }
    const parsed = parseWithFallback<z.infer<typeof ApiErrorBodySchema>>(data, ApiErrorBodySchema, {}, { endpoint: "api-error-body", redact: true });
    // Delivery refusals put the actionable step in `recovery`; their `error` is the bare code.
    const message = parsed.recovery?.trim() || parsed.error || fallback;
    return { message, body: data };
  }

  private async requireHumanDelivery(signal?: AbortSignal): Promise<void> {
    const scope = this.getSessionScope();
    if (this.humanDeliveryScope === scope) return;
    const response = await this.fetchRaw("/api/collaboration/creation-options", { signal, cache: "no-store" });
    const contract = z.object({ human_delivery_version: z.literal(1) }).safeParse(await response.json());
    if (scope !== this.getSessionScope()) throw new DOMException("Collaboration session changed", "AbortError");
    if (!contract.success) throw new ApiError("Server upgrade required for human collaboration", 409, "Conflict", { code: "collaboration_server_upgrade_required" });
    this.humanDeliveryScope = scope;
  }

  // Sends the request with the standard headers (auth, CSRF, request id,
  // client identity) and runs the shared error path (401 → handleUnauthorized,
  // structured ApiError, status-aware log level). Returns the raw Response so
  // callers can decide how to decode the body — JSON for the typed `fetch<T>`
  // path, plain text for the attachment-preview proxy, etc.
  private async fetchRaw(
    path: string,
    init?: RequestInit & { extraHeaders?: Record<string, string> },
  ): Promise<Response> {
    if (this.endpointFrozen) throw new Error("Server session is switching; reload to continue");
    const endpointEpoch = this.endpointEpoch;
    const rid = createRequestId();
    const start = Date.now();
    const method = init?.method ?? "GET";
    if (/^\/api\/(?:collaboration|admin\/collaboration)(?:[/?]|$)/.test(path) && !["GET", "HEAD"].includes(method.toUpperCase()) &&
      !/^\/api\/collaboration\/recipients\/(?:search|resolve)$/.test(path)) {
      await this.requireHumanDelivery(init?.signal ?? undefined);
    }
    const collaborationRequest = path.startsWith("/api/collaboration/") || /^\/api\/me\/(?:workbench|collaboration-notifications|inbox-entry|inbox\/actionable)(?:[/?]|$)/.test(path);
    const sourceIssueRequest = /^\/api\/(?:issues|delivery-completion-authorizations|admin\/collaboration\/issues\/[^/?]+\/delivery-evidence)(?:[/?]|$)/.test(path);
    // Target knowledge stays workspace-scoped for headers, but its cursor and
    // server error text need the same private logging boundary as source reads.
    const targetKnowledgeRequest = /^\/api\/(?:projects|workspaces)\/[^/?]+\/knowledge(?:-policy)?(?:[/?]|$)/.test(path);
    const issueBudgetRequest = /^\/api\/issue-budgets(?:[/?]|$)/.test(path);
    const adminAgentsRequest = /^\/api\/admin\/agents(?:[/?]|$)/.test(path);
    const logPath = collaborationRequest || sourceIssueRequest || targetKnowledgeRequest || adminAgentsRequest ? path.split("?", 1)[0] : path;

    // Captured where the headers are built: this is the credential the
    // request speaks for, and the 401 handler below compares it against the
    // credential that is current when the answer lands.
    const sentEpoch = this.authEpoch;
    const sentCredentialEpoch = this.credentialEpoch;
    const headers: Record<string, string> = {
      "X-Request-ID": rid,
      ...this.authHeaders(),
      ...(init?.extraHeaders ?? {}),
      ...((init?.headers as Record<string, string>) ?? {}),
    };

    if (path.startsWith("/api/admin/") || collaborationRequest || /^\/api\/projects\/[^/?]+\/knowledge-policy\/operations\//.test(path)) {
      for (const name of Object.keys(headers)) {
        if (["x-workspace-id", "x-workspace-slug"].includes(name.toLowerCase())) delete headers[name];
      }
    }

    const metadata = this.installationMetadata;
    if (metadata && metadata.epoch === this.credentialEpoch && metadata.expiresAt > Date.now() &&
      ["POST", "PUT", "PATCH"].includes(method.toUpperCase()) && path.startsWith("/api/") &&
      !/^\/api\/(?:admin|daemon|installations|tokens|me)(?:[/?]|$)/.test(path)) {
      headers["X-Installation-Proof"] = metadata.proof;
    }

    this.logger.info(`→ ${method} ${logPath}`, { rid });

    const signal = init?.signal ? AbortSignal.any([init.signal, this.endpointController.signal]) : this.endpointController.signal;
    signal.throwIfAborted();
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      signal,
      credentials: this.options.identity?.platform === "desktop" ? "omit" : "include",
      redirect: "error",
    });

    if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
    signal.throwIfAborted();
    if (!res.ok) {
      const passwordAttempt = path === "/auth/login" || path === "/api/me/password/change";
      if (res.status === 401 && !passwordAttempt) this.handleUnauthorized(sentEpoch);
      const { message, body } = await this.parseErrorBody(res, `API error: ${res.status} ${res.statusText}`);
      if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
      signal.throwIfAborted();
      const invalidPassword = passwordAttempt &&
        body !== null && typeof body === "object" && "code" in body && body.code === "invalid_credentials";
      if (res.status === 401 && passwordAttempt && !invalidPassword) this.handleUnauthorized(sentEpoch);
      // Older servers report a missing session user as 404. This exact identity
      // response is terminal; missing routes/resources and outages are not.
      const missingSessionUser = method === "GET" && path === "/api/me" &&
        res.status === 404 && message === "user not found";
      if (missingSessionUser) this.handleUnauthorized(sentEpoch);
      const status = missingSessionUser ? 401 : res.status;
      // Session rejection has a recovery path; console.error would open the
      // development error overlay while the application returns to sign-in.
      const logLevel = status === 401 || status === 404 ? "warn" : "error";
      this.logger[logLevel](`← ${status} ${logPath}`, { rid, duration: `${Date.now() - start}ms`, error: issueBudgetRequest ? "Budget request failed" : collaborationRequest ? "Collaboration request failed" : sourceIssueRequest ? "Issue request failed" : targetKnowledgeRequest ? "Knowledge request failed" : adminAgentsRequest ? "Agent directory request failed" : path.startsWith("/api/admin/resources") ? "Resource request failed" : message });
      throw new ApiError(
        message,
        status,
        missingSessionUser ? "Unauthorized" : res.statusText,
        body,
        status === 401
          ? () => sentCredentialEpoch === this.credentialEpoch
          : undefined,
        /^\d+$/.test(res.headers.get("Retry-After") ?? "") ? Number(res.headers.get("Retry-After")) : undefined,
      );
    }

    this.logger.info(`← ${res.status} ${logPath}`, { rid, duration: `${Date.now() - start}ms` });
    return res;
  }

  private async fetch<T>(path: string, init?: RequestInit): Promise<T> {
    const endpointEpoch = this.endpointEpoch;
    const res = await this.fetchRaw(path, {
      ...init,
      extraHeaders: { "Content-Type": "application/json" },
    });
    // Handle 204 No Content
    if (res.status === 204) {
      return undefined as T;
    }
    let data: unknown;
    try {
      data = await res.json();
    } catch (error) {
      // JSON syntax errors can quote source issue bodies before schema redaction.
      if (/^\/api\/(?:issues|delivery-completion-authorizations|admin\/collaboration\/issues\/[^/?]+\/delivery-evidence)(?:[/?]|$)/.test(path) && error instanceof SyntaxError) {
        throw new Error("Issue response could not be decoded");
      }
      throw error;
    }
    if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
    init?.signal?.throwIfAborted();
    return data as T;
  }

  private fetchBounded<T>(path: string, init?: RequestInit, options?: ApiRequestOptions): Promise<T> {
    return withRequestDeadline(options, this.endpointController.signal, signal => this.fetch<T>(path, { ...init, signal }));
  }

  private async passwordSession(path: string, body: Record<string, string | boolean>): Promise<LoginResponse> {
    const epoch = this.authEpoch;
    const raw = await this.fetch<unknown>(path, {
      method: "POST", body: JSON.stringify(body), redirect: "error",
    });
    if (epoch !== this.authEpoch) throw new Error("Authentication attempt superseded");
    const response = parseWithFallback<LoginResponse>(raw, LoginResponseSchema, EMPTY_LOGIN_RESPONSE, { endpoint: `POST ${path}`, redact: true });
    if (!response.token.trim() || !response.user.id.trim()) throw new Error("Authentication returned an unusable session");
    this.bumpAuthEpoch();
    this.credentialEpoch += 1;
    return response;
  }

  passwordLogin(username: string, password: string, options?: PasswordLoginOptions) {
    const body: Record<string, string | boolean> = { username, password };
    if (typeof options?.rememberMe === "boolean") {
      body.remember_me = options.rememberMe;
    }
    return this.passwordSession("/auth/login", body);
  }
  registerPassword(username: string, password: string, name: string) {
    return this.passwordSession("/auth/register", { username, password, name });
  }
  setupPassword(username: string, password: string, name: string) {
    return this.passwordSession("/api/me/password/setup", { username, password, name });
  }
  changePassword(current_password: string, new_password: string) {
    return this.passwordSession("/api/me/password/change", { current_password, new_password });
  }

  // Auth
  async sendCode(email: string): Promise<void> {
    await this.fetch("/auth/send-code", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
  }

  async verifyCode(email: string, code: string): Promise<LoginResponse> {
    const response = await this.fetch<LoginResponse>("/auth/verify-code", {
      method: "POST",
      body: JSON.stringify({ email, code }),
    });
    // A successful login replaces the credential: a fresh HttpOnly cookie in
    // cookie mode, or a token the caller passes to setToken in bearer mode.
    // Bumped here because cookie-mode logins never pass through setToken, and
    // requests still in flight under the old credential are now stale.
    this.bumpAuthEpoch();
    this.credentialEpoch += 1;
    return response;
  }

  async googleLogin(code: string, redirectUri: string): Promise<LoginResponse> {
    const response = await this.fetch<LoginResponse>("/auth/google", {
      method: "POST",
      body: JSON.stringify({ code, redirect_uri: redirectUri }),
    });
    // Same credential rotation as verifyCode, for the Google sign-in path.
    this.bumpAuthEpoch();
    this.credentialEpoch += 1;
    return response;
  }

  /**
   * Exchange a stable device id for a session. Only deployments that declare
   * `device_auth_available` in /api/config accept this; everywhere else it is
   * a 403, which is why callers read that flag first instead of probing.
   */
  async deviceLogin(deviceId: string, deviceName?: string, options?: ApiRequestOptions): Promise<LoginResponse> {
    const scope = this.getSessionScope();
    const raw = await this.fetchBounded<unknown>("/auth/device", {
      method: "POST",
      body: JSON.stringify({ device_id: deviceId, device_name: deviceName ?? "" }),
    }, options);
    options?.signal?.throwIfAborted();
    if (scope !== this.getSessionScope()) throw new DOMException("Authentication attempt superseded", "AbortError");
    // Same credential rotation as verifyCode, for the intranet device path.
    this.bumpAuthEpoch();
    this.credentialEpoch += 1;
    return parseWithFallback<LoginResponse>(raw, LoginResponseSchema, EMPTY_LOGIN_RESPONSE, {
      endpoint: "POST /auth/device",
    });
  }

  async logout(): Promise<void> {
    this.credentialEpoch += 1;
    await this.fetch("/auth/logout", { method: "POST" });
  }

  async issueCliToken(): Promise<{ token: string }> {
    return this.fetch("/api/cli-token", { method: "POST" });
  }

  async getMe(options?: ApiRequestOptions): Promise<User> {
    const raw = await this.fetchBounded<unknown>("/api/me", undefined, options);
    const user = parseWithFallback(raw, UserSchema, EMPTY_USER, {
      endpoint: "GET /api/me", redact: true,
    });
    if (!user.id.trim()) throw new Error("Identity response is unusable");
    return user;
  }

  async markOnboardingComplete(payload?: {
    completion_path?: OnboardingCompletionPath;
    workspace_id?: string;
  }): Promise<User> {
    const raw = await this.fetch<unknown>("/api/me/onboarding/complete", {
      method: "POST",
      body: payload ? JSON.stringify(payload) : undefined,
    });
    return parseWithFallback(raw, UserSchema, EMPTY_USER, {
      endpoint: "POST /api/me/onboarding/complete",
    });
  }

  async patchOnboarding(payload: {
    questionnaire?: Record<string, unknown>;
  }): Promise<User> {
    const raw = await this.fetch<unknown>("/api/me/onboarding", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return parseWithFallback(raw, UserSchema, EMPTY_USER, {
      endpoint: "PATCH /api/me/onboarding",
    });
  }

  async updateMe(data: UpdateMeRequest): Promise<User> {
    const raw = await this.fetch<unknown>("/api/me", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, UserSchema, EMPTY_USER, {
      endpoint: "PATCH /api/me",
    });
  }

  // Issues
  async listIssues(params?: ListIssuesParams, options?: ConfirmedWriteRequestOptions): Promise<ListIssuesResponse> {
    const search = new URLSearchParams();
    if (params?.limit) search.set("limit", String(params.limit));
    if (params?.offset) search.set("offset", String(params.offset));
    if (params?.workspace_id) search.set("workspace_id", params.workspace_id);
    if (params?.q?.trim()) search.set("q", params.q.trim());
    if (params?.status) search.set("status", params.status);
    if (params?.statuses?.length) search.set("statuses", params.statuses.join(","));
    // issueListOptions pages one bucket per category; without this every
    // bucket fetched the same unfiltered first page.
    if (params?.status_category) search.set("status_category", params.status_category);
    if (params?.status_categories?.length) search.set("status_categories", params.status_categories.join(","));
    if (params?.priority) search.set("priority", params.priority);
    if (params?.priorities?.length) search.set("priorities", params.priorities.join(","));
    if (params?.assignee_id) search.set("assignee_id", params.assignee_id);
    if (params?.assignee_ids?.length) search.set("assignee_ids", params.assignee_ids.join(","));
    if (params?.assignee_types?.length) search.set("assignee_types", params.assignee_types.join(","));
    if (params?.external_collaborators === true) search.set("external_collaborators", "true");
    if (params?.creator_id) search.set("creator_id", params.creator_id);
    if (params?.project_id) search.set("project_id", params.project_id);
    if (params?.assignee_filters?.length) {
      search.set("assignee_filters", params.assignee_filters.map((f) => `${f.type}:${f.id}`).join(","));
    }
    if (params?.include_no_assignee) search.set("include_no_assignee", "true");
    if (params?.creator_filters?.length) {
      search.set("creator_filters", params.creator_filters.map((f) => `${f.type}:${f.id}`).join(","));
    }
    if (params?.project_ids?.length) search.set("project_ids", params.project_ids.join(","));
    if (params?.include_no_project) search.set("include_no_project", "true");
    if (params?.include_no_iteration) search.set("include_no_iteration", "true");
    // Presence with an empty array intentionally means no selected iterations.
    if (params?.iteration_ids) search.set("iteration_ids", params.iteration_ids.join(","));
    if (params?.label_ids?.length) search.set("label_ids", params.label_ids.join(","));
    if (params?.top_level_only) search.set("top_level_only", "true");
    // No `.length` guard on purpose: an empty ids array must still send
    // `ids=` — the server treats a PRESENT-but-empty list as an empty window
    // (nothing running), while an absent param means no restriction.
    if (params?.ids) search.set("ids", params.ids.join(","));
    if (params?.involves_user_id) search.set("involves_user_id", params.involves_user_id);
    if (params?.metadata && Object.keys(params.metadata).length > 0) {
      search.set("metadata", JSON.stringify(params.metadata));
    }
    if (params?.properties && Object.keys(params.properties).length > 0) {
      search.set("properties", JSON.stringify(params.properties));
    }
    if (params?.open_only) search.set("open_only", "true");
    if (params?.scheduled) search.set("scheduled", "true");
    if (params?.date_field) search.set("date_field", params.date_field);
    if (params?.date_start) search.set("date_start", params.date_start);
    if (params?.date_end) search.set("date_end", params.date_end);
    if (params?.sort_by) search.set("sort", params.sort_by);
    if (params?.sort_direction) search.set("direction", params.sort_direction);
    // An ids facet can carry hundreds of UUIDs (agents-working filter) —
    // enough to blow the ~8 KB request-line cap of common reverse proxies.
    // Route those windows through the POST twin, which takes the SAME
    // key/value pairs as a JSON body.
    if (params?.ids) {
      const raw = await this.fetch<unknown>("/api/issues/query", {
        ...workspaceRequestInit({ workspaceId: params?.workspace_id, ...options }),
        method: "POST",
        body: JSON.stringify(Object.fromEntries(search)),
      });
      return parseWithFallback(raw, ListIssuesResponseSchema, EMPTY_LIST_ISSUES_RESPONSE, {
        endpoint: "POST /api/issues/query", redact: true,
      });
    }
    const path = `/api/issues?${search}`;
    const raw = await this.fetch<unknown>(path, workspaceRequestInit({ workspaceId: params?.workspace_id, ...options }));
    if (options?.requireValidResult) {
      const result = parseWithFallback<ListIssuesResponse | null>(raw, ConfirmedIssueCandidatesSchema, null, { endpoint: "GET /api/issues", redact: true });
      if (!result) throw new Error("Issue candidates could not be confirmed");
      return result;
    }
    return parseWithFallback(raw, ListIssuesResponseSchema, EMPTY_LIST_ISSUES_RESPONSE, {
      endpoint: "GET /api/issues", redact: true,
    });
  }

  async listGroupedIssues(params: ListGroupedIssuesParams): Promise<GroupedIssuesResponse> {
    const search = new URLSearchParams({ group_by: params.group_by });
    if (params.limit) search.set("limit", String(params.limit));
    if (params.offset) search.set("offset", String(params.offset));
    if (params.workspace_id) search.set("workspace_id", params.workspace_id);
    if (params.statuses?.length) search.set("statuses", params.statuses.join(","));
    if (params.priorities?.length) search.set("priorities", params.priorities.join(","));
    if (params.assignee_types?.length) search.set("assignee_types", params.assignee_types.join(","));
    if (params.external_collaborators === true) search.set("external_collaborators", "true");
    if (params.assignee_id) search.set("assignee_id", params.assignee_id);
    if (params.assignee_ids?.length) search.set("assignee_ids", params.assignee_ids.join(","));
    if (params.creator_id) search.set("creator_id", params.creator_id);
    if (params.project_id) search.set("project_id", params.project_id);
    if (params.involves_user_id) search.set("involves_user_id", params.involves_user_id);
    if (params.metadata && Object.keys(params.metadata).length > 0) {
      search.set("metadata", JSON.stringify(params.metadata));
    }
    if (params.properties && Object.keys(params.properties).length > 0) {
      search.set("properties", JSON.stringify(params.properties));
    }
    if (params.assignee_filters?.length) {
      search.set("assignee_filters", params.assignee_filters.map((f) => `${f.type}:${f.id}`).join(","));
    }
    if (params.include_no_assignee) search.set("include_no_assignee", "true");
    if (params.creator_filters?.length) {
      search.set("creator_filters", params.creator_filters.map((f) => `${f.type}:${f.id}`).join(","));
    }
    if (params.project_ids?.length) search.set("project_ids", params.project_ids.join(","));
    if (params.include_no_project) search.set("include_no_project", "true");
    if (params.label_ids?.length) search.set("label_ids", params.label_ids.join(","));
    if (params.group_assignee_type) search.set("group_assignee_type", params.group_assignee_type);
    if (params.group_assignee_id) search.set("group_assignee_id", params.group_assignee_id);
    if (params.date_field) search.set("date_field", params.date_field);
    if (params.date_start) search.set("date_start", params.date_start);
    if (params.date_end) search.set("date_end", params.date_end);
    if (params.sort_by) search.set("sort", params.sort_by);
    if (params.sort_direction) search.set("direction", params.sort_direction);
    const raw = await this.fetch<unknown>(`/api/issues/grouped?${search}`);
    return parseWithFallback(raw, GroupedIssuesResponseSchema, EMPTY_GROUPED_ISSUES_RESPONSE, {
      endpoint: "GET /api/issues/grouped", redact: true,
    });
  }

  async listIssueTableGroups(params: IssueTableGroupsRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueTableGroupsResponse> {
    const raw = await this.fetch<unknown>("/api/issues/table/groups", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(params),
    });
    return parseWithFallback(
      raw,
      IssueTableGroupsResponseSchema,
      EMPTY_ISSUE_TABLE_GROUPS_RESPONSE,
      { endpoint: "POST /api/issues/table/groups", redact: true },
    );
  }

  async listIssueTableRows(params: IssueTableRowsRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueTableRowsResponse> {
    const raw = await this.fetch<unknown>("/api/issues/table/rows", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(params),
    });
    return parseWithFallback(
      raw,
      IssueTableRowsResponseSchema,
      EMPTY_ISSUE_TABLE_ROWS_RESPONSE,
      { endpoint: "POST /api/issues/table/rows", redact: true },
    );
  }

  async listIssueTableFacets(params: IssueTableFacetsRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueTableFacetsResponse> {
    const raw = await this.fetch<unknown>("/api/issues/table/facets", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(params),
    });
    return parseWithFallback(
      raw,
      IssueTableFacetsResponseSchema,
      EMPTY_ISSUE_TABLE_FACETS_RESPONSE,
      { endpoint: "POST /api/issues/table/facets", redact: true },
    );
  }

  async searchIssues(params: { q: string; limit?: number; offset?: number; include_closed?: boolean; workspaceId?: string; signal?: AbortSignal }): Promise<SearchIssuesResponse> {
    const search = new URLSearchParams({ q: params.q });
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    if (params.offset !== undefined) search.set("offset", String(params.offset));
    if (params.include_closed) search.set("include_closed", "true");
    const raw = await this.fetch<unknown>(
      `/api/issues/search?${search}`,
      workspaceRequestInit(params),
    );
    const result = parseWithFallback<SearchIssuesResponse | null>(raw, SearchIssuesResponseSchema, null, {
      endpoint: "GET /api/issues/search", redact: true,
    });
    if (!result) throw new Error("Invalid issues search response");
    return result;
  }

  async searchProjects(params: { q: string; limit?: number; offset?: number; include_closed?: boolean; workspaceId?: string; signal?: AbortSignal }): Promise<SearchProjectsResponse> {
    const search = new URLSearchParams({ q: params.q });
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    if (params.offset !== undefined) search.set("offset", String(params.offset));
    if (params.include_closed) search.set("include_closed", "true");
    const raw = await this.fetch<unknown>(
      `/api/projects/search?${search}`,
      workspaceRequestInit(params),
    );
    const result = parseWithFallback<SearchProjectsResponse | null>(raw, SearchProjectsResponseSchema, null, {
      endpoint: "GET /api/projects/search", redact: true,
    });
    if (!result) throw new Error("Invalid projects search response");
    return result;
  }

  // Triage commands require an explicit workspace, including retries after navigation.
  async getTriageSettings(wsId: string, options?: { signal?: AbortSignal }): Promise<TriageSettings> {
    try {
      const raw = await this.fetch<unknown>("/api/triage/settings", workspaceRequestInit({ workspaceId: wsId, ...options }));
      return parseTriageResponse(raw, TriageSettingsSchema, "GET /api/triage/settings");
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return {
        supported: false, enabled: false, acceptance_status: "todo", require_priority: false,
        responsibility_mode: "none", responsibility_member_id: null, revision: 0,
      };
      throw error;
    }
  }

  async updateTriageSettings(wsId: string, input: UpdateTriageSettingsInput, options?: { signal?: AbortSignal }): Promise<TriageSettings> {
    const raw = await this.fetch<unknown>(`/api/triage/settings`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "PUT", body: JSON.stringify(input),
    });
    return parseTriageResponse(raw, TriageSettingsSchema, "PUT /api/triage/settings");
  }

  async listTriageItems(wsId: string, params: TriageListParams = {}, options?: { signal?: AbortSignal }): Promise<TriageListResponse> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) search.set(key, String(value));
    }
    const raw = await this.fetch<unknown>(`/api/triage/items?${search}`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
    });
    return parseTriageResponse<TriageListResponse>(raw, TriageListResponseSchema, "GET /api/triage/items", result => result.items.every(item => matchesTriageItem(item, wsId)));
  }

  async getTriageItem(wsId: string, id: string, options?: { signal?: AbortSignal }): Promise<TriageItem> {
    const raw = await this.fetch<unknown>(`/api/triage/items/${encodeURIComponent(id)}`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
    });
    return parseTriageResponse<TriageItem>(raw, TriageItemSchema, "GET /api/triage/items/:id", item => matchesTriageItem(item, wsId, id));
  }

  async createTriageItem(wsId: string, input: CreateTriageItemInput, options?: { signal?: AbortSignal }): Promise<TriageItem> {
    const raw = await this.fetch<unknown>(`/api/triage/items`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "POST", body: JSON.stringify(input),
    });
    return parseTriageResponse<TriageItem>(raw, TriageItemSchema, "POST /api/triage/items", item => matchesTriageItem(item, wsId));
  }

  async getTriageItemHistory(wsId: string, id: string, options?: { signal?: AbortSignal }): Promise<TriageItemHistory> {
    const raw = await this.fetch<unknown>(`/api/triage/items/${encodeURIComponent(id)}/history`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
    });
    const result = parseTriageResponse<TriageItemHistory>(raw, TriageItemHistorySchema, "GET /api/triage/items/:id/history");
    // History entries carry UUIDs, so resolve a human identifier only if needed.
    let expectedId = id;
    if (result.events.some(event => !sameResourceIdentity(event.issue_id, id)) && /^[a-z0-9]{1,10}-[0-9]+$/i.test(id)) {
      expectedId = (await this.getTriageItem(wsId, id, options)).issue.id;
    }
    if (!result.events.every(event => sameResourceIdentity(event.issue_id, expectedId))) {
      throw new Error("GET /api/triage/items/:id/history returned a malformed triage response");
    }
    return result;
  }

  async listTriageHistory(wsId: string, params: TriageHistoryParams = {}, options?: { signal?: AbortSignal }): Promise<TriageHistoryResponse> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) search.set(key, String(value));
    }
    const raw = await this.fetch<unknown>(`/api/triage/history?${search}`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
    });
    return parseTriageResponse(raw, TriageHistoryResponseSchema, "GET /api/triage/history");
  }

  async performTriageAction(wsId: string, id: string, input: TriageActionInput, options?: { signal?: AbortSignal }): Promise<TriageActionResult> {
    const raw = await this.fetch<unknown>(`/api/triage/items/${encodeURIComponent(id)}/actions`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "POST", body: JSON.stringify(input),
    });
    return parseTriageResponse<TriageActionResult>(raw, TriageActionResultSchema, "POST /api/triage/items/:id/actions", result => matchesTriageItem(result.item, wsId, id) && result.action.action === input.action);
  }

  async retryTriageExecution(wsId: string, actionId: string, options?: { signal?: AbortSignal }): Promise<TriageActionResult> {
    const raw = await this.fetch<unknown>(`/api/triage/actions/${encodeURIComponent(actionId)}/retry-execution`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "POST", body: JSON.stringify({}),
    });
    return parseTriageResponse<TriageActionResult>(raw, TriageActionResultSchema, "POST /api/triage/actions/:actionId/retry-execution", result => matchesTriageItem(result.item, wsId) && sameResourceIdentity(result.action.id, actionId));
  }

  async previewTriageBatch(wsId: string, input: TriageBatchPreviewInput, options?: { signal?: AbortSignal }): Promise<TriageBatchPreview> {
    const raw = await this.fetch<unknown>(`/api/triage/batch/preview`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "POST", body: JSON.stringify(input),
    });
    return parseTriageResponse<TriageBatchPreview>(raw, TriageBatchPreviewSchema, "POST /api/triage/batch/preview", result =>
      matchesTriageSelection(result.items.map(row => row.issue_id), input.items.map(row => row.issue_id)) &&
      result.items.every(row => input.items.some(selected => sameResourceIdentity(selected.issue_id, row.issue_id) && selected.expected_revision === row.expected_revision)),
    );
  }

  async commitTriageBatch(wsId: string, input: TriageBatchInput, options?: { signal?: AbortSignal }): Promise<TriageBatchResult> {
    const raw = await this.fetch<unknown>(`/api/triage/batch`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "POST", body: JSON.stringify(input),
    });
    return parseTriageResponse<TriageBatchResult>(raw, TriageBatchResultSchema, "POST /api/triage/batch", result =>
      matchesTriageSelection(result.results.map(row => row.issue_id), input.items.map(row => row.issue_id)) &&
      result.results.every(row => !row.result || (matchesTriageItem(row.result.item, wsId, row.issue_id) &&
        input.items.some(selected => sameResourceIdentity(selected.issue_id, row.issue_id) && selected.action === row.result?.action.action))),
    );
  }

  async previewTriageImport(wsId: string, input: TriageImportPreviewInput, options?: { signal?: AbortSignal }): Promise<TriageImportPreview> {
    const raw = await this.fetch<unknown>(`/api/triage/imports/preview`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "POST", body: JSON.stringify(input),
    });
    return parseTriageResponse(raw, TriageImportPreviewSchema, "POST /api/triage/imports/preview");
  }

  async getTriageImport(wsId: string, id: string, options?: { signal?: AbortSignal }): Promise<TriageImportPreview> {
    const raw = await this.fetch<unknown>(`/api/triage/imports/${encodeURIComponent(id)}`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
    });
    return parseTriageResponse<TriageImportPreview>(raw, TriageImportPreviewSchema, "GET /api/triage/imports/:id", result => sameResourceIdentity(result.batch_id, id));
  }

  async commitTriageImport(wsId: string, id: string, input: TriageImportCommitInput, options?: { signal?: AbortSignal }): Promise<TriageImportResult> {
    const raw = await this.fetch<unknown>(`/api/triage/imports/${encodeURIComponent(id)}/commit`, {
      ...workspaceRequestInit({ workspaceId: wsId, ...options }),
      method: "POST", body: JSON.stringify(input),
    });
    return parseTriageResponse<TriageImportResult>(raw, TriageImportResultSchema, "POST /api/triage/imports/:id/commit", result =>
      sameResourceIdentity(result.batch_id, id) && matchesTriageSelection(result.results.map(row => String(row.row_number)), input.rows.map(row => String(row.row_number))),
    );
  }

  async downloadTriageFailures(wsId: string, id: string, options?: { signal?: AbortSignal }): Promise<Blob> {
    const epoch = this.endpointEpoch;
    const response = await this.fetchRaw(`/api/triage/imports/${encodeURIComponent(id)}/failures`, workspaceRequestInit({ workspaceId: wsId, ...options }));
    if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("text/csv")) {
      throw new Error("Triage failure download returned malformed CSV content");
    }
    const blob = await response.blob();
    if (epoch !== this.endpointEpoch) throw new Error("Server session changed");
    return blob;
  }

  /**
   * Fetch one issue by UUID **or** by bare identifier ("MUL-123"): the server
   * resolves `PREFIX-NUMBER` against the workspace's own prefix through the
   * unique `(workspace_id, number)` index, and 404s on a wrong prefix or a
   * missing number.
   *
   * `signal` is optional so cancel-on-unmount callers (identifier autolink
   * resolution) can abort an in-flight lookup the same way search does.
   *
   * The 2xx body is validated, not cast. A single issue is not a list: there
   * is no safe-empty shape to degrade to, and the identifier-autolink caller
   * caches this result for 5 minutes, so a field-missing or type-drifted 200
   * must not become a truthy issue with an `undefined` id. Like createIssue,
   * an unusable body fails the call — and it fails with a plain Error, never
   * an ApiError 404, so `issueIdentifierOptions` propagates it instead of
   * caching it as "no such issue".
   */
  async getIssue(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Issue> {
    const raw = await this.fetch<unknown>(
      `/api/issues/${encodeURIComponent(id)}`,
      workspaceRequestInit(options),
    );
    const issue = parseWithFallback<Issue | null>(raw, IssueSchema, null, {
      endpoint: "GET /api/issues/:id", redact: true,
    });
    if (!issue) {
      // The schema warning identifies the endpoint without logging issue data.
      throw new Error("GET /api/issues/:id returned a malformed issue");
    }
    return issue;
  }

  /**
   * The budget of a root issue, as `GET /api/issue-budgets/{rootId}` answers.
   *
   * `null` means the server answered 2xx with something that is not a budget:
   * a missing or mistyped field, a body that is not JSON, or no body. There
   * is no safe-empty budget to degrade to: an object of zeros would read as
   * "nothing spent", and a guessed state as one the server gave. A refusal
   * (403 `budget_forbidden`, 404 `not_found`) is not `null`; it stays an
   * ApiError with its status and body.
   */
  async getIssueBudget(rootId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueBudget | null> {
    let raw: unknown;
    try {
      raw = await this.fetch<unknown>(
        `/api/issue-budgets/${encodeURIComponent(rootId)}`,
        workspaceRequestInit(options),
      );
    } catch (error) {
      // A 2xx body that is not JSON is a malformed answer like any other. The
      // syntax error is dropped: its message can quote the answer.
      if (!(error instanceof SyntaxError)) throw error;
      raw = undefined;
    }
    return parseWithFallback<IssueBudget | null>(raw, IssueBudgetSchema, null, {
      endpoint: "GET /api/issue-budgets/:id", redact: true,
    });
  }

  async getAIAssistPolicy(
    options: { workspaceId: string; signal?: AbortSignal },
  ): Promise<AIAssistServerPolicyResponse> {
    return this.fetch<AIAssistServerPolicyResponse>("/api/issues/ai-assist-policy", {
      ...workspaceRequestInit(options),
      method: "GET",
    });
  }

  async fetchCreatorRecommendationCatalog(
    text: string,
    options: { workspaceId: string; signal?: AbortSignal },
  ): Promise<CreatorRecommendationCatalogResponse> {
    return this.fetch<CreatorRecommendationCatalogResponse>("/api/issues/recommend-creators/catalog", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }

  async verifyCreatorRecommendations(
    body: { catalog_token: string; candidates: Array<{ ref: string; evidence: string }> },
    options: { workspaceId: string; signal?: AbortSignal },
  ): Promise<RecommendIssueCreatorsResponse> {
    const raw = await this.fetch<RecommendIssueCreatorsResponse>("/api/issues/recommend-creators/verify", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(body),
    });
    const result = parseWithFallback<RecommendIssueCreatorsResponse | null>(
      raw,
      RecommendIssueCreatorsResponseSchema,
      null,
      { endpoint: "POST /api/issues/recommend-creators/verify", redact: true },
    );
    if (!result) {
      throw new ApiError("Invalid creator recommendation response", 502, "Bad Gateway", { code: "ai_invalid_output" });
    }
    return result;
  }

  async recommendIssueCreators(
    text: string,
    options: {
      workspaceId: string;
      signal?: AbortSignal;
      timeoutMs?: number;
      preferAlternate?: boolean;
      onStart?: (event: import("./ai-assist-stream").AIAssistStartEvent) => void;
      onProgress?: (event: import("./ai-assist-stream").AIAssistProgressEvent) => void;
      onRecommendation?: (event: import("./ai-assist-stream").AIAssistRecommendationEvent) => void;
    },
  ): Promise<RecommendIssueCreatorsResponse> {
    const runServer = () => {
      const endpointEpoch = this.endpointEpoch;
      return withRequestDeadline(
        { signal: options.signal, timeoutMs: options.timeoutMs ?? AI_ASSIST_RECOMMEND_TIMEOUT_MS },
        this.endpointController.signal,
        async (streamSignal) => {
          const response = await this.fetchRaw("/api/issues/recommend-creators", {
            ...workspaceRequestInit({ workspaceId: options.workspaceId, signal: streamSignal }),
            extraHeaders: { "Content-Type": "application/json", Accept: "text/event-stream" },
            method: "POST",
            body: JSON.stringify({ text }),
          });
          if (response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() === "text/event-stream") {
            try {
              const result = await readRecommendCreatorsStream(response, {
                signal: streamSignal,
                onStart: options.onStart,
                onProgress: options.onProgress,
                onRecommendation: options.onRecommendation,
              });
              if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
              return result;
            } catch (error) {
              if (error instanceof AIAssistStreamError) {
                throw new ApiError(error.message, 502, "Bad Gateway", { code: error.code, stage: error.stage, retryable: error.retryable });
              }
              throw error;
            }
          }
          let raw: unknown;
          try {
            raw = await response.json();
          } catch (error) {
            if (error instanceof SyntaxError) throw new Error("Issue response could not be decoded");
            throw error;
          }
          if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
          streamSignal.throwIfAborted();
          const result = parseWithFallback<RecommendIssueCreatorsResponse | null>(
            raw, RecommendIssueCreatorsResponseSchema, null,
            { endpoint: "POST /api/issues/recommend-creators", redact: true },
          );
          if (!result) {
            throw new ApiError("Invalid creator recommendation response", 502, "Bad Gateway", { code: "ai_invalid_output" });
          }
          return result;
        },
      );
    };
    const adapter = getAIAssistPlatformAdapter();
    if (adapter?.recommendIssueCreators) {
      return adapter.recommendIssueCreators(text, { ...options, serverFallback: runServer });
    }
    return runServer();
  }

  async prepareIssueDraft(
    { text, title, mode }: PrepareIssueDraftRequest,
    options: {
      workspaceId: string;
      signal?: AbortSignal;
      timeoutMs?: number;
      preferAlternate?: boolean;
      onStart?: (event: import("./ai-assist-stream").AIAssistStartEvent) => void;
      onProgress?: (event: import("./ai-assist-stream").AIAssistProgressEvent) => void;
      onTitle?: (title: string) => void;
      onDescription?: (description: string) => void;
      onCriterion?: (criterion: import("./ai-assist-stream").AIAssistCriterionEvent) => void;
    },
  ): Promise<PrepareIssueDraftResponse> {
    const runServer = () => {
      const endpointEpoch = this.endpointEpoch;
      return withRequestDeadline(
        { signal: options.signal, timeoutMs: options.timeoutMs ?? AI_ASSIST_DRAFT_TIMEOUT_MS },
        this.endpointController.signal,
        async (streamSignal) => {
          const response = await this.fetchRaw("/api/issues/prepare-draft", {
            ...workspaceRequestInit({ workspaceId: options.workspaceId, signal: streamSignal }),
            extraHeaders: { "Content-Type": "application/json", Accept: "text/event-stream" },
            method: "POST",
            body: JSON.stringify({ text, title, mode }),
          });
          if (response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() === "text/event-stream") {
            try {
              const result = await readPrepareDraftStream(response, {
                sourceText: text,
                signal: streamSignal,
                onStart: options.onStart,
                onProgress: options.onProgress,
                onTitle: options.onTitle,
                onDescription: options.onDescription,
                onCriterion: options.onCriterion,
              });
              if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
              return result;
            } catch (error) {
              if (error instanceof AIAssistStreamError) {
                throw new ApiError(error.message, 502, "Bad Gateway", { code: error.code, stage: error.stage, retryable: error.retryable });
              }
              throw error;
            }
          }
          let raw: unknown;
          try {
            raw = await response.json();
          } catch (error) {
            if (error instanceof SyntaxError) throw new Error("Issue response could not be decoded");
            throw error;
          }
          if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
          streamSignal.throwIfAborted();
          const result = parseWithFallback<PrepareIssueDraftResponse | null>(
            raw, PrepareIssueDraftResponseSchema, null,
            { endpoint: "POST /api/issues/prepare-draft", redact: true },
          );
          if (!result || result.criteria.some(({ source }) => !text.includes(source))) {
            throw new ApiError("Invalid issue draft response", 502, "Bad Gateway", { code: "ai_invalid_output" });
          }
          return result;
        },
      );
    };
    const adapter = getAIAssistPlatformAdapter();
    if (adapter?.prepareIssueDraft) {
      return adapter.prepareIssueDraft({ text, title, mode }, { ...options, serverFallback: runServer });
    }
    return runServer();
  }

  async optimizeIssueDescription(
    data: OptimizeIssueDescriptionRequest,
    options: {
      workspaceId: string;
      signal?: AbortSignal;
      timeoutMs?: number;
      preferAlternate?: boolean;
      onStart?: (event: import("./ai-assist-stream").AIAssistStartEvent) => void;
      onProgress?: (event: import("./ai-assist-stream").AIAssistProgressEvent) => void;
      onText?: (text: string) => void;
    },
  ): Promise<OptimizeIssueDescriptionResponse> {
    const runServer = () => {
      const endpointEpoch = this.endpointEpoch;
      return withRequestDeadline(
        { signal: options.signal, timeoutMs: options.timeoutMs ?? AI_ASSIST_OPTIMIZE_TIMEOUT_MS },
        this.endpointController.signal,
        async (streamSignal) => {
          const response = await this.fetchRaw("/api/issues/optimize-description", {
            ...workspaceRequestInit({ workspaceId: options.workspaceId, signal: streamSignal }),
            extraHeaders: { "Content-Type": "application/json", Accept: "text/event-stream" },
            method: "POST",
            body: JSON.stringify(data),
          });
          if (response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() === "text/event-stream") {
            try {
              const result = await readOptimizeDescriptionStream(response, {
                signal: streamSignal,
                onStart: options.onStart,
                onProgress: options.onProgress,
                onText: options.onText,
              });
              if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
              return result;
            } catch (error) {
              if (error instanceof AIAssistStreamError) {
                throw new ApiError(error.message, 502, "Bad Gateway", { code: error.code, stage: error.stage, retryable: error.retryable });
              }
              throw error;
            }
          }
          // An older API may still return its validated JSON response to an SSE request.
          let raw: unknown;
          try {
            raw = await response.json();
          } catch (error) {
            if (error instanceof SyntaxError) throw new Error("Issue response could not be decoded");
            throw error;
          }
          if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
          streamSignal.throwIfAborted();
          const result = parseWithFallback<OptimizeIssueDescriptionResponse | null>(
            raw, OptimizeIssueDescriptionResponseSchema, null,
            { endpoint: "POST /api/issues/optimize-description", redact: true },
          );
          if (!result) {
            throw new ApiError("Invalid optimization response", 502, "Bad Gateway", { code: "ai_invalid_output" });
          }
          return result;
        },
      );
    };
    const adapter = getAIAssistPlatformAdapter();
    if (adapter?.optimizeIssueDescription) {
      return adapter.optimizeIssueDescription(data, { ...options, serverFallback: runServer });
    }
    return runServer();
  }

  async repairMermaid(
    data: RepairMermaidRequest,
    options?: {
      workspaceId?: string;
      signal?: AbortSignal;
      timeoutMs?: number;
    },
  ): Promise<RepairMermaidResponse> {
    const runServer = () => {
      const endpointEpoch = this.endpointEpoch;
      return withRequestDeadline(
        { signal: options?.signal, timeoutMs: options?.timeoutMs ?? AI_ASSIST_OPTIMIZE_TIMEOUT_MS },
        this.endpointController.signal,
        async (requestSignal) => {
          const raw = await this.fetch<unknown>("/api/issues/repair-mermaid", {
            ...workspaceRequestInit({ workspaceId: options?.workspaceId, signal: requestSignal }),
            method: "POST",
            body: JSON.stringify(data),
          });
          if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
          requestSignal.throwIfAborted();
          const result = parseWithFallback<RepairMermaidResponse | null>(
            raw,
            RepairMermaidResponseSchema,
            null,
            { endpoint: "POST /api/issues/repair-mermaid", redact: true },
          );
          if (!result) {
            throw new ApiError("Invalid Mermaid repair response", 502, "Bad Gateway", { code: "ai_invalid_output" });
          }
          return result;
        },
      );
    };
    const adapter = getAIAssistPlatformAdapter();
    if (adapter?.repairMermaid) {
      return adapter.repairMermaid(data, { ...options, serverFallback: runServer });
    }
    return runServer();
  }

  async createIssue(data: CreateIssueRequest, options?: ConfirmedWriteRequestOptions): Promise<Issue> {
    this.assertCapturedSession(options?.sessionScope);
    const scope = this.getSessionScope();
    // Parse through a schema (not a raw cast): the create modal keys its
    // label-attach compatibility fallback off `labels` being absent vs a
    // validated Label[], so an unvalidated wrong shape must not slip through.
    // Unlike list endpoints, a create that returns an unusable body is a
    // FAILED mutation, not a safe-empty read: fall back to null and reject so
    // the modal keeps the draft and shows a failure toast instead of a blank
    // "created" card pointing at an empty issue id. parseWithFallback already
    // logs only the endpoint. Existing modal callers keep their localized
    // failure message; confirmation callers retain unconfirmed identity.
    const raw = await this.fetch<unknown>("/api/issues", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
    if (options?.requireValidResult) this.assertCapturedSession(scope);
    const issue = parseWithFallback<Issue | null>(raw,
      options?.requireValidResult ? ConfirmedIssueCreateSchema : CreateIssueResponseSchema, null, {
      endpoint: "POST /api/issues", redact: true,
    });
    if (options?.requireValidResult && (!issue ||
      (options.workspaceId !== undefined && !sameResourceIdentity(issue.workspace_id, options.workspaceId)))) {
      const identity = parseWithFallback<z.infer<typeof IssueWriteIdentitySchema> | null>(raw, IssueWriteIdentitySchema, null,
        { endpoint: "POST /api/issues identity", redact: true });
      throw new WriteResponseUnconfirmedError(identity &&
        (options.workspaceId === undefined || sameResourceIdentity(identity.workspace_id, options.workspaceId)) ? identity.id : undefined);
    }
    if (!issue) {
      throw new Error();
    }
    return issue;
  }

  async quickCreateIssue(data: {
    agent_id?: string;
    squad_id?: string;
    prompt: string;
    priority?: IssuePriority;
    due_date?: string;
    project_id?: string | null;
    parent_issue_id?: string | null;
    attachment_ids?: string[];
  }, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{ task_id: string }> {
    return this.fetch("/api/issues/quick-create", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async getCommentSubIssuePreview(anchorCommentId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<SourceContextPreview> {
    const raw = await this.fetch<unknown>(`/api/comments/${anchorCommentId}/sub-issue-preview`, workspaceRequestInit(options));
    const preview = parseWithFallback<SourceContextPreview | null>(
      raw,
      SourceContextPreviewSchema,
      null,
      { endpoint: "GET /api/comments/:id/sub-issue-preview" },
    );
    if (!preview) throw new Error("Invalid source context preview response");
    return preview;
  }

  async createCommentSubIssue(
    anchorCommentId: string,
    data: CreateCommentSubIssueManualRequest,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<Issue>;
  async createCommentSubIssue(
    anchorCommentId: string,
    data: CreateCommentSubIssueAgentRequest,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<{ task_id: string }>;
  async createCommentSubIssue(
    anchorCommentId: string,
    data: CreateCommentSubIssueRequest,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<Issue | { task_id: string }> {
    try {
      const raw = await this.fetch<unknown>(`/api/comments/${anchorCommentId}/sub-issues`, {
        ...workspaceRequestInit(options),
        method: "POST",
        body: JSON.stringify(data),
      });
      if (data.mode === "manual") {
        const issue = parseWithFallback<Issue | null>(raw, CreateIssueResponseSchema, null, {
          endpoint: "POST /api/comments/:id/sub-issues (manual)",
        });
        if (!issue) throw new Error("Invalid sub-issue response");
        return issue;
      }
      const task = parseWithFallback<{ task_id: string } | null>(
        raw,
        CommentSubIssueTaskResponseSchema,
        null,
        { endpoint: "POST /api/comments/:id/sub-issues (agent)" },
      );
      if (!task) throw new Error("Invalid quick-create response");
      return task;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
        throw new ApiError(
          "Source-context sub-issues require a newer server",
          error.status,
          error.statusText,
          { code: "source_context_server_unsupported" },
        );
      }
      throw error;
    }
  }

  async createFeedback(data: {
    message: string;
    url?: string;
    workspace_id?: string;
    kind?: FeedbackKind;
    context?: FeedbackContext;
  }): Promise<CreateFeedbackResponse> {
    const raw = await this.fetch<unknown>("/api/feedback", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, CreateFeedbackResponseSchema, EMPTY_CREATE_FEEDBACK_RESPONSE, {
      endpoint: "POST /api/feedback",
    });
  }

  async upsertClientUsage(data: ClientUsageRequest): Promise<void> {
    await this.fetch("/api/client-usage", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateIssue(id: string, data: UpdateIssueRequest, options?: { workspaceId: string }): Promise<Issue> {
    return this.fetch(`/api/issues/${id}`, {
      ...workspaceRequestInit(options),
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  private async completionRequest<T>(path: string, schema: z.ZodType, init: RequestInit, options: CompletionRequestOptions, collaborationWrite = false): Promise<T> {
    completionUUID.parse(options.workspaceId);
    const session = this.getSessionScope(), authEpoch = this.authEpoch;
    if (collaborationWrite) {
      await withRequestDeadline({ timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS, ...options }, this.endpointController.signal, signal => this.requireHumanDelivery(signal));
      if (session !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Completion session changed", "AbortError");
    }
    const workspace = workspaceRequestInit(options);
    const raw = await this.fetchBounded<unknown>(path, {
      ...init, cache: "no-store", headers: { ...workspace.headers, ...init.headers },
    }, { timeoutMs: RECOVERY_REQUEST_TIMEOUT_MS, ...options });
    if (session !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Completion session changed", "AbortError");
    const value = parseWithFallback<T | null>(raw, schema, null, { endpoint: path.split("?", 1)[0]!, redact: true });
    if (value === null) throw this.invalidCompletionResponse();
    return value;
  }

  private invalidCompletionResponse(): ApiError {
    return new ApiError("Completion response could not be verified", 502, "Bad Gateway", { code: "invalid_delivery_completion_response" });
  }

  async listDeliveryCompletionCandidates(issueId: string, params: { limit?: number; cursor?: string } = {}, options: CompletionRequestOptions): Promise<CompletionCandidates> {
    completionUUID.parse(issueId);
    const parsed = z.strictObject({ limit: z.number().int().min(1).max(50).optional(), cursor: z.string().min(1).optional() }).parse(params);
    const query = new URLSearchParams();
    if (parsed.limit !== undefined) query.set("limit", String(parsed.limit));
    if (parsed.cursor !== undefined) query.set("cursor", parsed.cursor);
    const value = await this.completionRequest<CompletionCandidates>(`/api/issues/${issueId}/delivery-evidence/candidates${query.size ? `?${query}` : ""}`, CompletionCandidatesSchema, {}, options);
    if (value.issue_id !== issueId) throw this.invalidCompletionResponse();
    return value;
  }

  async previewDeliveryCompletion(issueId: string, input: CompletionPreviewInput, options: CompletionRequestOptions): Promise<CompletionPreview> {
    completionUUID.parse(issueId);
    const body = CompletionPreviewInputSchema.parse(input);
    const value = await this.completionRequest<CompletionPreview>(`/api/issues/${issueId}/delivery-evidence/completion-preview`, CompletionPreviewSchema, { method: "POST", body: JSON.stringify(body) }, options);
    if (value.issue_id !== issueId || value.issue_revision !== body.expected_issue_revision || value.target_status !== body.target_status ||
      (value.observation && value.observation.approval_id !== body.approval_id) ||
      (value.authorization_binding && value.authorization_binding.source_workspace_id !== options.workspaceId)) throw this.invalidCompletionResponse();
    return value;
  }

  async createDeliveryCompletionAuthorization(requestKey: string, input: CompletionAuthorizationRequest, options: CompletionRequestOptions): Promise<CompletionAuthorization> {
    completionUUID.parse(requestKey);
    const body = CompletionAuthorizationRequestSchema.parse(input);
    if (body.source_workspace_id !== options.workspaceId) throw new Error("Completion workspace mismatch");
    const value = await this.completionRequest<CompletionAuthorization>("/api/delivery-completion-authorizations", CompletionAuthorizationSchema,
      { method: "POST", headers: { "Idempotency-Key": requestKey }, body: JSON.stringify(body) }, options, body.target.kind !== "ordinary");
    if (!matchesCompletionAuthorization(value, body)) throw this.invalidCompletionResponse();
    return value;
  }

  async getDeliveryCompletionAuthorization(authorizationId: string, options: CompletionRequestOptions): Promise<CompletionAuthorization> {
    completionUUID.parse(authorizationId);
    const value = await this.completionRequest<CompletionAuthorization>(`/api/delivery-completion-authorizations/${authorizationId}`, CompletionAuthorizationSchema, {}, options);
    if (value.authorization_id !== authorizationId) throw this.invalidCompletionResponse();
    return value;
  }

  async getDeliveryCompletionAuthorizationByKey(requestKey: string, options: CompletionRequestOptions): Promise<CompletionAuthorization> {
    completionUUID.parse(requestKey);
    const query = new URLSearchParams({ workspace_id: completionUUID.parse(options.workspaceId) });
    return this.completionRequest(`/api/delivery-completion-authorizations/by-request-key/${requestKey}?${query}`, CompletionAuthorizationSchema, {}, options);
  }

  async revokeDeliveryCompletionAuthorization(authorizationId: string, requestKey: string, reason: string, options: CompletionRequestOptions & { targetKind: CompletionAuthorizationRequest["target"]["kind"] }): Promise<CompletionAuthorization> {
    completionUUID.parse(authorizationId); completionUUID.parse(requestKey);
    const value = await this.completionRequest<CompletionAuthorization>(`/api/delivery-completion-authorizations/${authorizationId}/revocations`, CompletionAuthorizationSchema,
      { method: "POST", headers: { "Idempotency-Key": requestKey }, body: JSON.stringify({ reason: completionReason.parse(reason) }) }, options, options.targetKind !== "ordinary");
    if (value.authorization_id !== authorizationId) throw this.invalidCompletionResponse();
    return value;
  }

  async getDeliveryCompletionIssue(issueId: string, options: CompletionRequestOptions): Promise<Issue> {
    completionUUID.parse(issueId);
    const value = await this.completionRequest<Issue>(`/api/issues/${issueId}`, IssueSchema.extend({ id: completionUUID, workspace_id: completionUUID, revision: completionRevision }).strip(), {}, options);
    if (value.id !== issueId || value.workspace_id !== options.workspaceId) throw this.invalidCompletionResponse();
    return value;
  }

  async submitDeliveryCompletion(issueId: string, input: { status: string; completion: DeliveryCompletionBinding }, options: CompletionRequestOptions): Promise<CompletionWriteResult> {
    completionUUID.parse(issueId);
    const body = z.strictObject({ status: z.string().min(1), completion: CompletionBindingSchema }).parse(input);
    const schema = IssueSchema.extend({ id: completionUUID, workspace_id: completionUUID, revision: completionRevision, completion_receipt: CompletionReceiptSchema }).strip();
    const value = await this.completionRequest<Issue & { completion_receipt: z.infer<typeof CompletionReceiptSchema> }>(`/api/issues/${issueId}`, schema,
      { method: "PUT", body: JSON.stringify(body) }, options);
    if (value.id !== issueId || value.workspace_id !== options.workspaceId || !matchesCompletionReceipt(value.completion_receipt, issueId, body.status, body.completion) ||
      value.revision === undefined || value.revision < value.completion_receipt.completed_revision) throw this.invalidCompletionResponse();
    const { completion_receipt, ...issue } = value;
    return { issue, receipt: completion_receipt };
  }

  /**
   * Read the current, non-authorizing completion hint for one issue. The
   * response is deliberately parsed into public facts only; a private
   * evaluation object from a newer server is stripped by the schema.
   */
  async getDeliveryCompletionHint(
    issueId: string,
    input: DeliveryCompletionHintRequest,
    options?: ApiRequestOptions & { workspaceId?: string },
  ): Promise<DeliveryCompletionHintResponse> {
    // Construct the wire shape explicitly so a JavaScript caller cannot add
    // fields or smuggle a private evaluation key through an object cast.
    const body: DeliveryCompletionHintRequest = {
      expected_issue_revision: input.expected_issue_revision,
      target_status: input.target_status,
      evaluation_key: null,
    };
    const raw = await this.fetchBounded<unknown>(
      `/api/issues/${encodeURIComponent(issueId)}/delivery-evidence/completion-hint`,
      {
        ...workspaceRequestInit(options),
        method: "POST",
        body: JSON.stringify(body),
        cache: "no-store",
      },
      options,
    );
    const parsed = parseWithFallback<DeliveryCompletionHintResponse | null>(
      raw,
      DeliveryCompletionHintResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/delivery-evidence/completion-hint", redact: true },
    );
    if (!parsed) {
      throw new ApiError(
        "Invalid completion hint response",
        502,
        "Bad Gateway",
        { code: "invalid_delivery_completion_hint_response" },
      );
    }
    return parsed;
  }

  async moveIssue(id: string, data: MoveIssueRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Issue> {
    return this.fetch(`/api/issues/${id}/move`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async listChildIssues(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{ issues: Issue[] }> {
    const raw = await this.fetch<unknown>(`/api/issues/${id}/children`, workspaceRequestInit(options));
    return parseWithFallback(raw, ChildIssuesResponseSchema, { issues: [] }, {
      endpoint: "GET /api/issues/:id/children", redact: true,
    });
  }

  /** Batched variant — returns children for multiple parents in one request.
   *  Avoids an N-request fan-out in Swimlane (one per visible parent lane).
   *  parentIds must be non-empty; pass a sorted, deduplicated list so the
   *  React Query cache key is stable across renders. */
  async listChildrenByParents(parentIds: string[], options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{ issues: Issue[] }> {
    const raw = await this.fetch<unknown>(
      `/api/issues/children?parent_ids=${parentIds.join(",")}`, workspaceRequestInit(options));
    return parseWithFallback(raw, ChildIssuesResponseSchema, { issues: [] }, {
      endpoint: "GET /api/issues/children", redact: true,
    });
  }

  async getChildIssueProgress(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{
    progress: { parent_issue_id: string; total: number; done: number }[];
  }> {
    const raw = await this.fetch<unknown>("/api/issues/child-progress", workspaceRequestInit(options));
    return parseWithFallback(
      raw,
      ChildIssueProgressResponseSchema,
      { progress: [] },
      { endpoint: "GET /api/issues/child-progress" },
    );
  }

  async getIssueLimitUsage(): Promise<IssueLimitUsage | null> {
    const raw = await this.fetch<unknown>("/api/issues/limit-usage");
    if (raw == null) return null;
    return parseWithFallback<IssueLimitUsage | null>(
      raw,
      IssueLimitUsageSchema,
      null,
      { endpoint: "GET /api/issues/limit-usage" },
    );
  }

  async deleteIssue(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/issues/${id}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  async batchUpdateIssues(issueIds: string[], updates: UpdateIssueRequest, options?: BatchUpdateIssuesOptions, request?: { workspaceId?: string; signal?: AbortSignal }): Promise<BatchUpdateIssuesResponse> {
    if (!validBatchCompletionOptions(issueIds, updates, options)) {
      throw new ApiError("Invalid per-issue completion bindings", 400, "Bad Request", { code: "invalid_batch_update_request" });
    }
    const requestedIds = [...issueIds];
    const hasMutation = hasBatchIssueMutation(updates);
    let raw: unknown;
    try {
      raw = await this.fetch<unknown>("/api/issues/batch-update", {
        ...workspaceRequestInit(request),
        method: "POST",
        redirect: "error",
        body: JSON.stringify({ issue_ids: requestedIds, updates, ...options }),
      });
    } catch (error) {
      const source = error instanceof ApiError ? error : undefined;
      const outcome = source ? parseBatchUpdateOutcome(source.body, requestedIds, hasMutation) : undefined;
      throw new BatchUpdateError(source?.message ?? "Batch update could not be confirmed. Refresh before continuing.", outcome, source);
    }
    const outcome = parseBatchUpdateOutcome(raw, requestedIds, hasMutation);
    if (outcome === undefined) throw new BatchUpdateError("Batch update could not be confirmed. Refresh before continuing.");
    if (!isBatchUpdateComplete(outcome, requestedIds.length, hasMutation)) {
      throw new BatchUpdateError("Batch update was incomplete. Refresh before continuing.", outcome);
    }
    return outcome;
  }

  async batchDeleteIssues(issueIds: string[], options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{ deleted: number }> {
    return this.fetch("/api/issues/batch-delete", { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ issue_ids: issueIds }),
    });
  }

  // Comments
  async listComments(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Comment[]> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/comments`, workspaceRequestInit(options));
    return parseWithFallback(raw, CommentsListSchema, [], {
      endpoint: "GET /api/issues/:id/comments",
    });
  }

  async createComment(
    issueId: string,
    content: string,
    type?: string,
    parentId?: string,
    attachmentIds?: string[],
    suppressAgentIds?: string[],
    options?: CommentWriteRequestOptions,
  ): Promise<Comment> {
    this.assertCapturedSession(options?.sessionScope);
    const scope = this.getSessionScope();
    const key = options?.idempotencyKey;
    if (key !== undefined) {
      CommentRequestKeySchema.parse(key);
      if (attachmentIds?.length) throw new TypeError("Keyed comments do not support attachments");
      if (!options?.workspaceId) throw new TypeError("Keyed comments require a captured workspace");
    }
    const init = workspaceRequestInit(options);
    const raw = await this.fetch<unknown>(`/api/issues/${encodeURIComponent(issueId)}/comments`, {
      ...init,
      headers: { ...init.headers, ...(key !== undefined ? { "Idempotency-Key": key } : {}) },
      method: "POST",
      body: JSON.stringify({
        content,
        type: type ?? "comment",
        ...(parentId ? { parent_id: parentId } : {}),
        ...(attachmentIds?.length ? { attachment_ids: attachmentIds } : {}),
        ...(suppressAgentIds?.length ? { suppress_agent_ids: suppressAgentIds } : {}),
      }),
    });
    if (!options?.requireValidResult && key === undefined) {
      return parseWithFallback(raw, CommentSchema, EMPTY_COMMENT, { endpoint: "POST /api/issues/:id/comments", redact: true });
    }
    this.assertCapturedSession(scope);
    const expected = (value: { issue_id: string; content: string; type: string; parent_id: string | null }) =>
      sameResourceIdentity(value.issue_id, issueId) && value.content === content &&
      value.type === (type ?? "comment") && value.parent_id === (parentId || null);
    const comment = parseWithFallback<Comment | null>(raw, ConfirmedCommentWriteSchema, null, {
      endpoint: "POST /api/issues/:id/comments", redact: true,
    });
    if (!comment || !expected(comment) || (key !== undefined && comment.delegation_receipt?.key !== key)) {
      const known = parseWithFallback<import("zod").infer<typeof CommentWriteIdentitySchema> | null>(
        raw, CommentWriteIdentitySchema, null, { endpoint: "POST /api/issues/:id/comments identity", redact: true });
      throw new CommentWriteUnconfirmedError(issueId, known && expected(known) ? known.id : undefined);
    }
    return comment;
  }

  async getCommentDelegationReceipt(
    issueId: string,
    key: string,
    options: { workspaceId: string; signal?: AbortSignal; sessionScope?: string; commentId?: string },
  ): Promise<CommentDelegationReceipt> {
    CommentRequestKeySchema.parse(key);
    this.assertCapturedSession(options.sessionScope);
    const scope = this.getSessionScope();
    const raw = await this.fetch<unknown>(
      `/api/issues/${encodeURIComponent(issueId)}/delegation-receipts/${encodeURIComponent(key)}`,
      { ...workspaceRequestInit(options), cache: "no-store" },
    );
    this.assertCapturedSession(scope);
    const receipt = parseWithFallback<CommentDelegationReceipt | null>(raw, CommentDelegationReceiptSchema, null, {
      endpoint: "GET /api/issues/:id/delegation-receipts/:key", redact: true,
    });
    // The wire has no issue_id. The captured workspace/path and server authority
    // bind it to the issue; never manufacture an issue identity from a receipt.
    if (!receipt || receipt.key !== key || (options.commentId !== undefined && receipt.comment_id !== options.commentId)) {
      throw new Error("Comment delegation receipt could not be confirmed");
    }
    return receipt;
  }

  async previewCommentTriggers(
    issueId: string, content: string, parentId?: string, editingCommentId?: string,
    options?: ConfirmedWriteRequestOptions,
  ): Promise<CommentTriggerPreview> {
    this.assertCapturedSession(options?.sessionScope);
    const scope = this.getSessionScope();
    const raw = await this.fetch<unknown>(`/api/issues/${encodeURIComponent(issueId)}/comments/trigger-preview`, {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({
        content,
        ...(parentId ? { parent_id: parentId } : {}),
        ...(editingCommentId ? { editing_comment_id: editingCommentId } : {}),
      }),
    });
    if (options?.requireValidResult) {
      this.assertCapturedSession(scope);
      const result = parseWithFallback<CommentTriggerPreview | null>(raw, ConfirmedCommentTriggerPreviewSchema, null, {
        endpoint: "POST /api/issues/:id/comments/trigger-preview", redact: true,
      });
      if (!result) throw new Error("Comment trigger preview could not be confirmed");
      return result;
    }
    return parseWithFallback(raw, CommentTriggerPreviewSchema, { agents: [] }, {
      endpoint: "POST /api/issues/:id/comments/trigger-preview", redact: true,
    });
  }

  /** Dry-run the unified run-enqueue predicate for a prospective issue write
   *  (create / single assign / single status / batch). Returns the runs that
   *  would start; no side effect. The four entry points consult this instead
   *  of re-implementing the rule (MUL-3375). */
  async previewIssueTrigger(params: IssueTriggerPreviewParams, options?: { workspaceId: string; signal?: AbortSignal; requireValidResult?: boolean }): Promise<IssueTriggerPreview> {
    const raw = await this.fetch<unknown>("/api/issues/preview-trigger", {
      ...(options ? workspaceRequestInit(options) : {}),
      method: "POST",
      body: JSON.stringify({
        ...(params.issueIds?.length ? { issue_ids: params.issueIds } : {}),
        ...(params.isCreate ? { is_create: true } : {}),
        ...(params.assigneeType ? { assignee_type: params.assigneeType } : {}),
        ...(params.assigneeId ? { assignee_id: params.assigneeId } : {}),
        ...(params.status ? { status: params.status } : {}),
      }),
    });
    if (options?.requireValidResult) {
      const preview = parseWithFallback<IssueTriggerPreview | null>(raw, ConfirmedIssueTriggerPreviewSchema, null, {
        endpoint: "POST /api/issues/preview-trigger",
      });
      // A single creation cannot both trigger and be blocked. Batch previews may
      // legitimately contain different outcomes, so keep their existing scope.
      if (!preview || (params.isCreate && preview.triggers.length > 0 && (preview.blocked?.length ?? 0) > 0)) {
        throw new Error("Issue trigger preview could not be confirmed");
      }
      return preview;
    }
    return parseWithFallback(raw, IssueTriggerPreviewSchema, { triggers: [], total_count: 0 }, {
      endpoint: "POST /api/issues/preview-trigger",
    });
  }

  async listTimeline(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<TimelineEntry[]> {
    const raw = await this.fetch<unknown>(
      `/api/issues/${issueId}/timeline`, workspaceRequestInit(options));
    return parseWithFallback(raw, TimelineEntriesSchema, EMPTY_TIMELINE_ENTRIES, {
      endpoint: "GET /api/issues/:id/timeline",
    });
  }

  async getAssigneeFrequency(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<AssigneeFrequencyEntry[]> {
    return this.fetch("/api/assignee-frequency", workspaceRequestInit(options));
  }

  async updateComment(commentId: string, content: string, attachmentIds?: string[], suppressAgentIds?: string[], contentBase?: string, expectedRevision?: number, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Comment> {
    return this.fetch(`/api/comments/${commentId}`, { ...workspaceRequestInit(options),
      method: "PUT",
      body: JSON.stringify({
        content,
        attachment_ids: attachmentIds,
        ...(suppressAgentIds?.length ? { suppress_agent_ids: suppressAgentIds } : {}),
        ...(contentBase !== undefined ? { content_base: contentBase } : {}),
        ...(expectedRevision !== undefined ? { expected_revision: expectedRevision } : {}),
      }),
    });
  }

  async deleteComment(commentId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/comments/${commentId}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  async resolveComment(commentId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Comment> {
    return this.fetch(`/api/comments/${commentId}/resolve`, { ...workspaceRequestInit(options), method: "POST" });
  }

  async unresolveComment(commentId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Comment> {
    return this.fetch(`/api/comments/${commentId}/resolve`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  async addReaction(commentId: string, emoji: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Reaction> {
    return this.fetch(`/api/comments/${commentId}/reactions`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ emoji }),
    });
  }

  async removeReaction(commentId: string, emoji: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/comments/${commentId}/reactions`, { ...workspaceRequestInit(options),
      method: "DELETE",
      body: JSON.stringify({ emoji }),
    });
  }

  async addIssueReaction(issueId: string, emoji: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueReaction> {
    return this.fetch(`/api/issues/${issueId}/reactions`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ emoji }),
    });
  }

  async removeIssueReaction(issueId: string, emoji: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/issues/${issueId}/reactions`, { ...workspaceRequestInit(options),
      method: "DELETE",
      body: JSON.stringify({ emoji }),
    });
  }

  // Subscribers
  async listIssueSubscribers(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueSubscriber[]> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/subscribers`, workspaceRequestInit(options));
    return parseWithFallback(raw, SubscribersListSchema, [], {
      endpoint: "GET /api/issues/:id/subscribers",
    });
  }

  async subscribeToIssue(issueId: string, userId?: string, userType?: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    const body: Record<string, string> = {};
    if (userId) body.user_id = userId;
    if (userType) body.user_type = userType;
    await this.fetch(`/api/issues/${issueId}/subscribe`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async unsubscribeFromIssue(
    issueId: string,
    userId?: string,
    userType?: string,
    options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/issues/${issueId}/unsubscribe`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(subscriberTarget(userId, userType)),
    });
  }

  /**
   * Leaves this issue and every descendant, and keeps future children of the
   * tree from re-subscribing the user — the escape hatch for an agent-built
   * tree that keeps growing (MUL-5483).
   *
   * Deliberately its own endpoint rather than a `subtree` flag on
   * `unsubscribeFromIssue`. Web/desktop staging ships on merge while the
   * backend is deployed by hand, so this client regularly runs against an
   * older server; one that predates the feature would ignore an unknown body
   * field, unsubscribe only the root, and still answer 200. A distinct path
   * 404s there, which surfaces as a failed mutation instead of a silent lie.
   */
  async unsubscribeFromIssueSubtree(
    issueId: string,
    userId?: string,
    userType?: string,
    options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/issues/${issueId}/unsubscribe/subtree`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(subscriberTarget(userId, userType)),
    });
  }

  // Agents
  async listAgents(params?: { workspace_id?: string; include_archived?: boolean }, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Agent[]> {
    const search = new URLSearchParams();
    if (params?.workspace_id) search.set("workspace_id", params.workspace_id);
    if (params?.include_archived) search.set("include_archived", "true");
    const raw = await this.fetch<unknown>(`/api/agents?${search}`, workspaceRequestInit(options));
    return parseWithFallback(raw, AgentListSchema, [] as Agent[], { endpoint: "GET /api/agents", redact: true });
  }

  async getAgent(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Agent> {
    const raw = await this.fetch<unknown>(`/api/agents/${id}`, workspaceRequestInit(options));
    return parseWithFallback(raw, AgentSchema, EMPTY_AGENT, { endpoint: "GET /api/agents/:id", redact: true });
  }

  async createAgent(data: CreateAgentRequest): Promise<Agent> {
    assertAgentConversationStartersWriteSupported(data);
    const raw = await this.fetch<unknown>("/api/agents", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, AgentSchema, EMPTY_AGENT, { endpoint: "POST /api/agents", redact: true });
  }

  /**
   * The built-in role templates a person can staff an agent from.
   *
   * Workspace-independent — templates ship with the backend binary — so the
   * result is safe to cache for the session. `language` only selects the
   * localized label and description; instructions remain the canonical
   * template body, independent of the viewer's UI language.
   */
  async listAgentRoleTemplates(language?: string): Promise<AgentRoleTemplate[]> {
    const query = language ? `?language=${encodeURIComponent(language)}` : "";
    const raw = await this.fetch<unknown>(`/api/agents/templates${query}`);
    return parseWithFallback(
      raw,
      AgentRoleTemplateListResponseSchema,
      { templates: EMPTY_AGENT_ROLE_TEMPLATE_LIST },
      { endpoint: "GET /api/agents/templates" },
    ).templates as AgentRoleTemplate[];
  }

  /**
   * Creates an ordinary workspace agent from a role template.
   *
   * The request carries no instructions, autonomy level or skills: those come
   * from the template on the backend, so a client cannot claim a role's
   * provenance while supplying its own prompt.
   */
  async createAgentFromTemplate(
    data: CreateAgentFromTemplateRequest,
  ): Promise<Agent> {
    const raw = await this.fetch<unknown>("/api/agents/from-template", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, AgentSchema, EMPTY_AGENT, { endpoint: "POST /api/agents/from-template", redact: true });
  }

  /** The built-in squad templates, with their rosters. */
  async listSquadTemplates(language?: string): Promise<SquadTemplate[]> {
    const query = language ? `?language=${encodeURIComponent(language)}` : "";
    const raw = await this.fetch<unknown>(`/api/squads/templates${query}`);
    return parseWithFallback(
      raw,
      SquadTemplateListResponseSchema,
      { templates: EMPTY_SQUAD_TEMPLATE_LIST },
      { endpoint: "GET /api/squads/templates" },
    ).templates as SquadTemplate[];
  }

  /**
   * Staffs a squad from a template: creates the roster agents that do not exist
   * yet, the squad, and its membership, in one backend transaction.
   *
   * An agent the workspace already has for a role is REUSED as it stands — the
   * returned id lists say which, and the caller should tell the user, because a
   * reused agent keeps whatever the workspace already changed about it.
   */
  async createSquadFromTemplate(
    data: CreateSquadFromTemplateRequest,
  ): Promise<StaffedSquad> {
    const raw = await this.fetch<unknown>("/api/squads/from-template", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, StaffedSquadSchema, EMPTY_STAFFED_SQUAD, {
      endpoint: "POST /api/squads/from-template",
    }) as StaffedSquad;
  }

  /**
   * The workspace's approval queue for high-risk agent actions.
   *
   * A person sees every request; an agent calling this sees only its own. The
   * backend decides which, from the credential — there is no parameter for it.
   */
  async listAgentApprovals(params?: {
    status?: ApprovalStatus;
    limit?: number;
  }): Promise<AgentApproval[]> {
    const query = new URLSearchParams();
    if (params?.status) query.set("status", params.status);
    if (params?.limit) query.set("limit", String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const raw = await this.fetch<unknown>(`/api/agent-approvals${suffix}`);
    return parseWithFallback(
      raw,
      AgentApprovalListResponseSchema,
      { approvals: EMPTY_AGENT_APPROVAL_LIST },
      { endpoint: "GET /api/agent-approvals" },
    ).approvals as AgentApproval[];
  }

  async getAgentApproval(
    id: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<AgentApproval> {
    const raw = await this.fetch<unknown>(
      `/api/agent-approvals/${id}`,
      options ? workspaceRequestInit(options) : undefined,
    );
    return parseWithFallback(raw, AgentApprovalSchema, EMPTY_AGENT_APPROVAL, {
      endpoint: "GET /api/agent-approvals/:id",
    }) as AgentApproval;
  }

  /**
   * Records a person's decision. Rejected for machine credentials on the
   * backend — this is the one write in the approval flow an agent can never
   * perform, and the reason the mechanism is worth having.
   */
  async decideAgentApproval(
    id: string,
    data: { decision: "approve" | "reject"; note?: string },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<AgentApproval> {
    const raw = await this.fetch<unknown>(
      `/api/agent-approvals/${id}/decision`,
      { ...workspaceRequestInit(options), method: "POST", body: JSON.stringify(data) },
    );
    return parseWithFallback(raw, AgentApprovalSchema, EMPTY_AGENT_APPROVAL, {
      endpoint: "POST /api/agent-approvals/:id/decision",
    }) as AgentApproval;
  }

  /** Withdraws a request whose plan no longer applies. */
  async cancelAgentApproval(
    id: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<AgentApproval> {
    const raw = await this.fetch<unknown>(`/api/agent-approvals/${id}/cancel`, {
      ...workspaceRequestInit(options),
      method: "POST",
    });
    return parseWithFallback(raw, AgentApprovalSchema, EMPTY_AGENT_APPROVAL, {
      endpoint: "POST /api/agent-approvals/:id/cancel",
    }) as AgentApproval;
  }

  /**
   * Provisions the workspace's built-in Chief of Staff, or returns the
   * existing one.
   *
   * Only a runtime and a language are sent: name, description, avatar,
   * permissions, and the system instruction layer are server constants, so a
   * client cannot mint an agent that would claim them. The server is also the
   * idempotency boundary — calling twice yields the same agent.
   */
  async createMikaAgent(
    data: {
      runtime_id: string;
      language: "en" | "zh";
      /** Empty means "whatever the runtime defaults to". */
      model?: string;
      /** Label for the onboarding conversation, used only if this call is the
       *  one that creates it. The session's identity is the member and Mika,
       *  never this string — it is localized. */
      session_title?: string;
    },
    workspaceSlug?: string,
  ): Promise<MikaBootstrapResponse> {
    return this.fetch("/api/agents/mika", {
      method: "POST",
      headers: workspaceHeader(workspaceSlug),
      body: JSON.stringify(data),
    });
  }

  async createAgentBuilderSession(data: {
    runtime_id: string;
    model?: string;
  }): Promise<AgentBuilderSession> {
    const raw = await this.fetch<unknown>("/api/agent-builder/sessions", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(
      raw,
      AgentBuilderSessionSchema,
      EMPTY_AGENT_BUILDER_SESSION,
      { endpoint: "POST /api/agent-builder/sessions" },
    );
  }

  /**
   * The caller's unfinished agent-creation conversations.
   *
   * Builder sessions are hidden from every chat list (their carrier agent is
   * `kind = 'system'`), so this is the only route back to one. A 404 means the
   * backend predates the endpoint: degrade to "no drafts" instead of erroring
   * the Agents page, exactly as listChatDraftRestores does.
   */
  async listAgentBuilderSessions(): Promise<AgentBuilderSessionSummary[]> {
    let raw: unknown;
    try {
      raw = await this.fetch<unknown>("/api/agent-builder/sessions");
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return [];
      throw err;
    }
    return parseWithFallback(
      raw,
      AgentBuilderSessionListSchema,
      EMPTY_AGENT_BUILDER_SESSION_LIST,
      { endpoint: "GET /api/agent-builder/sessions" },
    ).sessions;
  }

  /**
   * Stores the configuration a creation conversation has arrived at, including
   * edits the user typed but has not sent. Whole-object last-write-wins: one
   * conversation has one editor, so a field-level merge could only reconstruct
   * a state nobody saw. Read back through `listAgentBuilderSessions`.
   */
  async saveAgentBuilderDraft(
    sessionId: string,
    draft: StoredAgentDraft,
  ): Promise<void> {
    await this.fetch(`/api/agent-builder/sessions/${sessionId}/draft`, {
      method: "PUT",
      body: JSON.stringify({ draft }),
    });
  }

  /** Rebinds a live builder conversation to another runtime. Callers must not
   *  show the new runtime as selected until this resolves — the whole point is
   *  that the UI's runtime and the executing runtime agree.
   *
   *  A non-2xx throws before we get here and nothing was committed. Reaching the
   *  parse means the server bound `data.runtime_id`, so that is the fallback for
   *  an unparseable body — see agentBuilderRuntimeSwitchFallback. */
  async switchAgentBuilderRuntime(
    sessionId: string,
    data: { runtime_id: string },
  ): Promise<AgentBuilderRuntimeSwitch> {
    const raw = await this.fetch<unknown>(
      `/api/agent-builder/sessions/${sessionId}/runtime`,
      { method: "PATCH", body: JSON.stringify(data) },
    );
    return parseWithFallback(
      raw,
      AgentBuilderRuntimeSwitchSchema,
      agentBuilderRuntimeSwitchFallback(data.runtime_id),
      { endpoint: "PATCH /api/agent-builder/sessions/{id}/runtime" },
    );
  }

  async updateAgent(id: string, data: UpdateAgentRequest): Promise<Agent> {
    assertAgentConversationStartersWriteSupported(data);
    const raw = await this.fetch<unknown>(`/api/agents/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, AgentSchema, EMPTY_AGENT, { endpoint: "PUT /api/agents/:id", redact: true });
  }

  async archiveAgent(id: string): Promise<Agent> {
    return this.fetch(`/api/agents/${id}/archive`, { method: "POST" });
  }

  /**
   * Returns the plaintext `custom_env` map for an agent. Admits the
   * agent's owner or a workspace owner/admin (MUL-5438); calls from
   * agent-actor sessions get a 403. Every successful call writes an
   * `agent_env_revealed` activity_log row server-side. MUL-2600.
   */
  async getAgentEnv(id: string): Promise<AgentEnvResponse> {
    return this.fetch(`/api/agents/${id}/env`);
  }

  /**
   * Replaces an agent's `custom_env` wholesale. Values equal to
   * `"****"` are preserved server-side (the **** guard) so a partial
   * UI edit doesn't overwrite real secrets with the masked
   * placeholder. Admits the agent's owner or a workspace owner/admin
   * (MUL-5438); agent actors get a 403. Every successful call writes an
   * `agent_env_updated` activity_log row. MUL-2600.
   */
  async updateAgentEnv(id: string, data: UpdateAgentEnvRequest): Promise<AgentEnvResponse> {
    return this.fetch(`/api/agents/${id}/env`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  async restoreAgent(id: string): Promise<Agent> {
    return this.fetch(`/api/agents/${id}/restore`, { method: "POST" });
  }

  // Bulk-cancel every active task (queued/dispatched/running) for the agent.
  // Permission: agent owner or workspace admin/owner. Server returns the
  // count of cancelled rows; broadcasts task:cancelled for each so other
  // surfaces can clear their live cards.
  async cancelAgentTasks(id: string): Promise<{ cancelled: number }> {
    return this.fetch(`/api/agents/${id}/cancel-tasks`, { method: "POST" });
  }

  async listRuntimes(
    params?: { workspace_id?: string; owner?: "me" },
    workspaceSlug?: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<AgentRuntime[]> {
    const search = new URLSearchParams();
    if (params?.workspace_id) search.set("workspace_id", params.workspace_id);
    if (params?.owner) search.set("owner", params.owner);
    // workspace_id alone is not enough: the server resolves the workspace from
    // the slug header first, so a caller listing another workspace's runtimes
    // must override the header too.
    const raw = await this.fetch<unknown>(`/api/runtimes?${search}`, {
      ...workspaceRequestInit(options),
      headers: options?.workspaceId === undefined
        ? workspaceHeader(workspaceSlug)
        : workspaceRequestInit(options).headers,
    });
    const runtimes = parseWithFallback<AgentRuntime[] | null>(
      raw,
      AgentRuntimeListSchema,
      null,
      { endpoint: "GET /api/runtimes" },
    );
    // A genuine empty list establishes the Add a computer baseline. Treating
    // an invalid response as [] would incorrectly report existing computers
    // as newly connected after the next successful refresh.
    if (runtimes === null) throw new Error("Invalid runtime inventory response");
    return runtimes;
  }

  async listCloudRuntimeNodes(
    params?: ListCloudRuntimeNodesParams,
  ): Promise<CloudRuntimeNode[]> {
    const search = new URLSearchParams();
    if (params?.limit !== undefined) search.set("limit", String(params.limit));
    if (params?.offset !== undefined) search.set("offset", String(params.offset));
    const query = search.toString();
    const raw = await this.fetch<unknown>(
      `/api/cloud-runtime/nodes${query ? `?${query}` : ""}`,
    );
    return parseWithFallback(
      raw,
      CloudRuntimeNodeListSchema,
      EMPTY_CLOUD_RUNTIME_NODE_LIST,
      { endpoint: "GET /api/cloud-runtime/nodes" },
    );
  }

  async createCloudRuntimeNode(
    data: CreateCloudRuntimeNodeRequest,
  ): Promise<CloudRuntimeNode> {
    const res = await this.fetchRaw("/api/cloud-runtime/nodes", {
      method: "POST",
      body: JSON.stringify(data),
      extraHeaders: { "Content-Type": "application/json" },
    });
    const raw = await res.json() as unknown;
    return parseWithFallback(
      raw,
      CloudRuntimeNodeSchema,
      EMPTY_CLOUD_RUNTIME_NODE,
      { endpoint: "POST /api/cloud-runtime/nodes" },
    );
  }

  async deleteCloudRuntimeNode(instanceId: string): Promise<void> {
    await this.fetchRaw("/api/cloud-runtime/nodes", {
      method: "DELETE",
      body: JSON.stringify({ instance_id: instanceId }),
      extraHeaders: { "Content-Type": "application/json" },
    });
  }

  // ---------------------------------------------------------------------
  // Cloud Billing — proxies to multica-cloud /api/v1/billing/*. The
  // multica-api server stamps X-User-ID and forwards bytes; everything
  // here is upstream-shaped. See packages/core/types/billing.ts for the
  // response field documentation.
  // ---------------------------------------------------------------------

  async getCloudBillingBalance(): Promise<BillingBalance> {
    const raw = await this.fetch<unknown>("/api/cloud-billing/balance");
    return parseWithFallback(raw, BillingBalanceSchema, EMPTY_BILLING_BALANCE, {
      endpoint: "GET /api/cloud-billing/balance",
    });
  }

  async listCloudBillingTransactions(
    params?: { page?: number; page_size?: number },
  ): Promise<BillingTransactionsPage> {
    const search = new URLSearchParams();
    if (params?.page !== undefined) search.set("page", String(params.page));
    if (params?.page_size !== undefined) search.set("page_size", String(params.page_size));
    const query = search.toString();
    const raw = await this.fetch<unknown>(
      `/api/cloud-billing/transactions${query ? `?${query}` : ""}`,
    );
    return parseWithFallback(
      raw,
      BillingTransactionsPageSchema,
      EMPTY_BILLING_TRANSACTIONS_PAGE,
      { endpoint: "GET /api/cloud-billing/transactions" },
    );
  }

  async listCloudBillingBatches(
    params?: { page?: number; page_size?: number },
  ): Promise<BillingBatchesPage> {
    const search = new URLSearchParams();
    if (params?.page !== undefined) search.set("page", String(params.page));
    if (params?.page_size !== undefined) search.set("page_size", String(params.page_size));
    const query = search.toString();
    const raw = await this.fetch<unknown>(
      `/api/cloud-billing/batches${query ? `?${query}` : ""}`,
    );
    return parseWithFallback(
      raw,
      BillingBatchesPageSchema,
      EMPTY_BILLING_BATCHES_PAGE,
      { endpoint: "GET /api/cloud-billing/batches" },
    );
  }

  async listCloudBillingTopups(
    params?: { page?: number; page_size?: number },
  ): Promise<BillingTopupsPage> {
    const search = new URLSearchParams();
    if (params?.page !== undefined) search.set("page", String(params.page));
    if (params?.page_size !== undefined) search.set("page_size", String(params.page_size));
    const query = search.toString();
    const raw = await this.fetch<unknown>(
      `/api/cloud-billing/topups${query ? `?${query}` : ""}`,
    );
    return parseWithFallback(
      raw,
      BillingTopupsPageSchema,
      EMPTY_BILLING_TOPUPS_PAGE,
      { endpoint: "GET /api/cloud-billing/topups" },
    );
  }

  async listCloudBillingPriceTiers(): Promise<BillingPriceTier[]> {
    const raw = await this.fetch<unknown>("/api/cloud-billing/price-tiers");
    return parseWithFallback(
      raw,
      BillingPriceTierListSchema,
      EMPTY_BILLING_PRICE_TIER_LIST,
      { endpoint: "GET /api/cloud-billing/price-tiers" },
    );
  }

  async createCloudBillingCheckoutSession(
    data: CreateBillingCheckoutSessionRequest,
  ): Promise<CreateBillingCheckoutSessionResponse> {
    const res = await this.fetchRaw("/api/cloud-billing/checkout-sessions", {
      method: "POST",
      body: JSON.stringify(data),
      extraHeaders: { "Content-Type": "application/json" },
    });
    const raw = (await res.json()) as unknown;
    return parseWithFallback(
      raw,
      CreateBillingCheckoutSessionResponseSchema,
      EMPTY_CREATE_BILLING_CHECKOUT_SESSION_RESPONSE,
      { endpoint: "POST /api/cloud-billing/checkout-sessions" },
    );
  }

  async getCloudBillingCheckoutSession(
    sessionId: string,
  ): Promise<BillingCheckoutSessionStatus> {
    // Stripe session ids are `cs_<base62>` so they're URL-safe by
    // construction; encodeURIComponent is paranoia for the case where a
    // future Stripe format change adds a non-alphanumeric character. The
    // server has its own allow-list rejection for unsafe ids.
    const raw = await this.fetch<unknown>(
      `/api/cloud-billing/checkout-sessions/${encodeURIComponent(sessionId)}`,
    );
    return parseWithFallback(
      raw,
      BillingCheckoutSessionStatusSchema,
      EMPTY_BILLING_CHECKOUT_SESSION_STATUS,
      { endpoint: "GET /api/cloud-billing/checkout-sessions/{sessionId}" },
    );
  }

  async createCloudBillingPortalSession(): Promise<CreateBillingPortalSessionResponse> {
    const res = await this.fetchRaw("/api/cloud-billing/portal-sessions", {
      method: "POST",
      // Body is intentionally absent — the upstream endpoint requires no
      // payload today. fetchRaw with no body skips the Content-Type
      // default; that's fine because there's nothing to declare.
    });
    const raw = (await res.json()) as unknown;
    return parseWithFallback(
      raw,
      CreateBillingPortalSessionResponseSchema,
      EMPTY_CREATE_BILLING_PORTAL_SESSION_RESPONSE,
      { endpoint: "POST /api/cloud-billing/portal-sessions" },
    );
  }

  // ---------------------------------------------------------------------
  // Workspace subscriptions — the server resolves the workspace from the
  // authenticated request context, so no caller names one.
  //
  // Two distinct failure paths, both of which a caller must render as
  // "unavailable" and neither of which may look like Free:
  //
  //   - non-2xx (older cloud without the route, 403, 503) throws ApiError from
  //     `fetch`, so a React Query caller sees `isError`;
  //   - a 2xx body that does not match the contract returns null here.
  // ---------------------------------------------------------------------

  async getWorkspaceSubscriptionSummary(): Promise<WorkspaceSubscriptionSummary | null> {
    const raw = await this.fetch<unknown>("/api/cloud-subscriptions/summary");
    return parseWithFallback<WorkspaceSubscriptionSummary | null>(
      raw,
      WorkspaceSubscriptionSummarySchema,
      null,
      { endpoint: "GET /api/cloud-subscriptions/summary" },
    );
  }

  async getWorkspaceSubscriptionPrices(): Promise<WorkspaceSubscriptionPrices | null> {
    const raw = await this.fetch<unknown>("/api/cloud-subscriptions/prices");
    return parseWithFallback<WorkspaceSubscriptionPrices | null>(
      raw,
      WorkspaceSubscriptionPricesSchema,
      null,
      { endpoint: "GET /api/cloud-subscriptions/prices" },
    );
  }

  async createWorkspaceSubscriptionCheckout(
    data: CreateWorkspaceSubscriptionCheckoutRequest,
  ): Promise<CreateWorkspaceSubscriptionCheckoutResponse | null> {
    const res = await this.fetchRaw(
      "/api/cloud-subscriptions/checkout-sessions",
      {
        method: "POST",
        body: JSON.stringify({
          interval: data.interval,
          idempotency_key: data.idempotencyKey,
        }),
        extraHeaders: {
          "Content-Type": "application/json",
          "Idempotency-Key": data.idempotencyKey,
        },
      },
    );
    const raw = (await res.json()) as unknown;
    return parseWithFallback<CreateWorkspaceSubscriptionCheckoutResponse | null>(
      raw,
      CreateWorkspaceSubscriptionCheckoutResponseSchema,
      null,
      { endpoint: "POST /api/cloud-subscriptions/checkout-sessions" },
    );
  }

  async reconcileWorkspaceSubscriptionSeats(): Promise<
    WorkspaceSubscriptionSeatReconcileResult | null
  > {
    const res = await this.fetchRaw("/api/cloud-subscriptions/seats/reconcile", {
      method: "POST",
    });
    const raw = (await res.json()) as unknown;
    return parseWithFallback<WorkspaceSubscriptionSeatReconcileResult | null>(
      raw,
      WorkspaceSubscriptionSeatReconcileResultSchema,
      null,
      { endpoint: "POST /api/cloud-subscriptions/seats/reconcile" },
    );
  }

  async previewWorkspaceSeatPurchase(
    data: PreviewWorkspaceSeatPurchaseRequest,
  ): Promise<WorkspaceSeatPurchasePreview | null> {
    const res = await this.fetchRaw(
      "/api/cloud-subscriptions/seats/purchase-preview",
      {
        method: "POST",
        body: JSON.stringify({ additional_seats: data.additionalSeats }),
        extraHeaders: { "Content-Type": "application/json" },
      },
    );
    const raw = (await res.json()) as unknown;
    return parseWithFallback<WorkspaceSeatPurchasePreview | null>(
      raw,
      WorkspaceSeatPurchasePreviewSchema,
      null,
      { endpoint: "POST /api/cloud-subscriptions/seats/purchase-preview" },
    );
  }

  async purchaseWorkspaceSeats(
    data: PurchaseWorkspaceSeatsRequest,
  ): Promise<PurchaseWorkspaceSeatsResponse | null> {
    const res = await this.fetchRaw(
      "/api/cloud-subscriptions/seats/purchases",
      {
        method: "POST",
        body: JSON.stringify({
          additional_seats: data.additionalSeats,
          expected_current_seats: data.expectedCurrentSeats,
          expected_purchase_version: data.expectedPurchaseVersion,
          accepted_proration_amount: data.acceptedProrationAmount,
          currency: data.currency,
          idempotency_key: data.idempotencyKey,
        }),
        extraHeaders: {
          "Content-Type": "application/json",
          "Idempotency-Key": data.idempotencyKey,
        },
      },
    );
    const raw = (await res.json()) as unknown;
    return parseWithFallback<PurchaseWorkspaceSeatsResponse | null>(
      raw,
      PurchaseWorkspaceSeatsResponseSchema,
      null,
      { endpoint: "POST /api/cloud-subscriptions/seats/purchases" },
    );
  }

  async createWorkspaceSubscriptionPortal(
    idempotencyKey: string,
  ): Promise<CreateWorkspaceSubscriptionPortalResponse | null> {
    const res = await this.fetchRaw("/api/cloud-subscriptions/portal-sessions", {
      method: "POST",
      extraHeaders: { "Idempotency-Key": idempotencyKey },
    });
    const raw = (await res.json()) as unknown;
    return parseWithFallback<CreateWorkspaceSubscriptionPortalResponse | null>(
      raw,
      CreateWorkspaceSubscriptionPortalResponseSchema,
      null,
      { endpoint: "POST /api/cloud-subscriptions/portal-sessions" },
    );
  }

  async deleteRuntime(runtimeId: string): Promise<void> {
    await this.fetch(`/api/runtimes/${runtimeId}`, { method: "DELETE" });
  }

  // Confirmed variant of deleteRuntime. The strict DELETE refuses with
  // structured 409 (`code: "runtime_has_active_agents"`, body carries the
  // blocking agents) when active agents are bound; the front-end then opens
  // the confirmation dialog and submits the user-confirmed active agent set
  // here. Server compares the snapshot to the live set inside the transaction
  // and refuses with `code: "runtime_delete_plan_changed"` (same shape, fresh
  // `active_agents`) if they don't match — caller should re-render the agent
  // list and force the user to re-confirm.
  //
  // The agents are UNBOUND, not archived or deleted (MUL-5559): they keep their
  // configuration, chats and task history and need a new runtime to run again.
  // `agents_archived` is the server's deprecated mirror of `agents_unbound`,
  // kept because installed clients read it; prefer `agents_unbound`.
  async unbindAgentsAndDeleteRuntime(
    runtimeId: string,
    expectedActiveAgentIds: string[],
  ): Promise<{
    status: string;
    agents_unbound?: number;
    agents_archived?: number;
    tasks_cancelled: number;
    autopilots_paused?: number;
  }> {
    return this.fetch(`/api/runtimes/${runtimeId}/unbind-agents-and-delete`, {
      method: "POST",
      body: JSON.stringify({ expected_active_agent_ids: expectedActiveAgentIds }),
    });
  }

  async updateRuntime(
    runtimeId: string,
    patch: {
      visibility?: "private" | "public";
      /**
       * Custom display name. Pass an empty string to clear it (the server
       * reverts to the default name). Omit to leave it unchanged — a JSON
       * `null` is treated as "unchanged", not "clear". See MUL-4217.
       */
      custom_name?: string;
      /** Apply custom_name to every runtime on the same machine. */
      apply_to_machine?: boolean;
    },
  ): Promise<AgentRuntime> {
    return this.fetch(`/api/runtimes/${runtimeId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }

  // ---------------------------------------------------------------------
  // Custom runtime profiles (MUL-3284). All workspace-scoped: the caller
  // passes the workspace id the same way the runtimes list resolves it.
  // ---------------------------------------------------------------------

  async listRuntimeProfiles(workspaceId: string): Promise<RuntimeProfile[]> {
    const res = await this.fetch<{ runtime_profiles?: RuntimeProfile[] }>(
      `/api/workspaces/${workspaceId}/runtime-profiles`,
    );
    return res.runtime_profiles ?? [];
  }

  async getRuntimeProfile(
    workspaceId: string,
    profileId: string,
  ): Promise<RuntimeProfile> {
    return this.fetch(
      `/api/workspaces/${workspaceId}/runtime-profiles/${profileId}`,
    );
  }

  async createRuntimeProfile(
    workspaceId: string,
    body: CreateRuntimeProfileRequest,
  ): Promise<RuntimeProfile> {
    return this.fetch(`/api/workspaces/${workspaceId}/runtime-profiles`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async updateRuntimeProfile(
    workspaceId: string,
    profileId: string,
    patch: UpdateRuntimeProfileRequest,
  ): Promise<RuntimeProfile> {
    return this.fetch(
      `/api/workspaces/${workspaceId}/runtime-profiles/${profileId}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
  }

  async deleteRuntimeProfile(
    workspaceId: string,
    profileId: string,
  ): Promise<void> {
    await this.fetch(
      `/api/workspaces/${workspaceId}/runtime-profiles/${profileId}`,
      { method: "DELETE" },
    );
  }

  async getRuntimeUsage(
    runtimeId: string,
    params?: { days?: number; tz?: string },
  ): Promise<RuntimeUsage[]> {
    const search = new URLSearchParams();
    if (params?.days) search.set("days", String(params.days));
    // `tz` drives the calendar-day boundary for the trend chart (Viewing
    // layer). Caller-supplied; the backend falls back to user.timezone /
    // UTC if omitted.
    if (params?.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(
      `/api/runtimes/${runtimeId}/usage?${search}`,
    );
    return parseWithFallback<RuntimeUsage[]>(raw, RuntimeUsageListSchema, [], {
      endpoint: "GET /api/runtimes/:id/usage",
    });
  }

  async getRuntimeTaskActivity(
    runtimeId: string,
    params?: { tz?: string },
  ): Promise<RuntimeHourlyActivity[]> {
    // Hour-of-day heatmap follows the viewer's tz, like the other reports on
    // this page. Pass the viewer's IANA zone so the server buckets correctly.
    const search = new URLSearchParams();
    if (params?.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(
      `/api/runtimes/${runtimeId}/activity?${search}`,
    );
    return parseWithFallback<RuntimeHourlyActivity[]>(
      raw,
      RuntimeHourlyActivityListSchema,
      [],
      { endpoint: "GET /api/runtimes/:id/activity" },
    );
  }

  async getRuntimeUsageByAgent(
    runtimeId: string,
    params?: { days?: number; tz?: string },
  ): Promise<RuntimeUsageByAgent[]> {
    const search = new URLSearchParams();
    if (params?.days) search.set("days", String(params.days));
    if (params?.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(
      `/api/runtimes/${runtimeId}/usage/by-agent?${search}`,
    );
    return parseWithFallback<RuntimeUsageByAgent[]>(
      raw,
      RuntimeUsageByAgentListSchema,
      [],
      { endpoint: "GET /api/runtimes/:id/usage/by-agent" },
    );
  }

  async getRuntimeUsageByHour(
    runtimeId: string,
    params?: { days?: number; tz?: string },
  ): Promise<RuntimeUsageByHour[]> {
    const search = new URLSearchParams();
    if (params?.days) search.set("days", String(params.days));
    if (params?.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(
      `/api/runtimes/${runtimeId}/usage/by-hour?${search}`,
    );
    return parseWithFallback<RuntimeUsageByHour[]>(
      raw,
      RuntimeUsageByHourListSchema,
      [],
      { endpoint: "GET /api/runtimes/:id/usage/by-hour" },
    );
  }

  // ---------------------------------------------------------------------------
  // Workspace dashboard — three independent rollups for `/{slug}/dashboard`.
  // Each accepts an optional `project_id` to narrow the scope to one project.
  // Cost is computed client-side from the model pricing table (same contract
  // as the per-runtime endpoints above).
  // ---------------------------------------------------------------------------

  async getDashboardUsageDaily(
    params: { days?: number; project_id?: string | null; tz?: string },
  ): Promise<DashboardUsageDaily[]> {
    const search = new URLSearchParams();
    if (params.days) search.set("days", String(params.days));
    if (params.project_id) search.set("project_id", params.project_id);
    if (params.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(`/api/dashboard/usage/daily?${search}`);
    return parseWithFallback<DashboardUsageDaily[]>(
      raw,
      DashboardUsageDailyListSchema,
      [],
      { endpoint: "GET /api/dashboard/usage/daily" },
    );
  }

  async getDashboardUsageByAgent(
    params: { days?: number; project_id?: string | null; tz?: string },
  ): Promise<DashboardUsageByAgent[]> {
    const search = new URLSearchParams();
    if (params.days) search.set("days", String(params.days));
    if (params.project_id) search.set("project_id", params.project_id);
    if (params.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(`/api/dashboard/usage/by-agent?${search}`);
    return parseWithFallback<DashboardUsageByAgent[]>(
      raw,
      DashboardUsageByAgentListSchema,
      [],
      { endpoint: "GET /api/dashboard/usage/by-agent" },
    );
  }

  async getDashboardAgentRunTime(
    params: { days?: number; project_id?: string | null; tz?: string },
  ): Promise<DashboardAgentRunTime[]> {
    const search = new URLSearchParams();
    if (params.days) search.set("days", String(params.days));
    if (params.project_id) search.set("project_id", params.project_id);
    // `tz` aligns the "last N days" cutoff with the viewer's calendar,
    // matching the per-agent token card.
    if (params.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(`/api/dashboard/agent-runtime?${search}`);
    return parseWithFallback<DashboardAgentRunTime[]>(
      raw,
      DashboardAgentRunTimeListSchema,
      [],
      { endpoint: "GET /api/dashboard/agent-runtime" },
    );
  }

  async getDashboardRunTimeDaily(
    params: { days?: number; project_id?: string | null; tz?: string },
  ): Promise<DashboardRunTimeDaily[]> {
    const search = new URLSearchParams();
    if (params.days) search.set("days", String(params.days));
    if (params.project_id) search.set("project_id", params.project_id);
    // `tz` cuts the day buckets in the viewer's calendar so Time / Tasks
    // align with the Cost / Tokens charts.
    if (params.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(`/api/dashboard/runtime/daily?${search}`);
    return parseWithFallback<DashboardRunTimeDaily[]>(
      raw,
      DashboardRunTimeDailyListSchema,
      [],
      { endpoint: "GET /api/dashboard/runtime/daily" },
    );
  }

  async getDashboardFailuresDaily(
    params: { days?: number; project_id?: string | null; tz?: string },
  ): Promise<DashboardFailureDaily[]> {
    const search = new URLSearchParams();
    if (params.days) search.set("days", String(params.days));
    if (params.project_id) search.set("project_id", params.project_id);
    // `tz` cuts the day buckets in the viewer's calendar so the Errors chart
    // shares an x-axis with the other four metrics.
    if (params.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(`/api/dashboard/failures/daily?${search}`);
    return parseWithFallback<DashboardFailureDaily[]>(
      raw,
      DashboardFailureDailyListSchema,
      [],
      { endpoint: "GET /api/dashboard/failures/daily" },
    );
  }

  async getDashboardFailuresByAgent(
    params: { days?: number; project_id?: string | null; tz?: string },
  ): Promise<DashboardFailureByAgent[]> {
    const search = new URLSearchParams();
    if (params.days) search.set("days", String(params.days));
    if (params.project_id) search.set("project_id", params.project_id);
    if (params.tz) search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(`/api/dashboard/failures/by-agent?${search}`);
    return parseWithFallback<DashboardFailureByAgent[]>(
      raw,
      DashboardFailureByAgentListSchema,
      [],
      { endpoint: "GET /api/dashboard/failures/by-agent" },
    );
  }

  async initiateUpdate(
    runtimeId: string,
    targetVersion: string,
  ): Promise<RuntimeUpdate> {
    return this.fetch(`/api/runtimes/${runtimeId}/update`, {
      method: "POST",
      body: JSON.stringify({ target_version: targetVersion }),
    });
  }

  async getUpdateResult(
    runtimeId: string,
    updateId: string,
  ): Promise<RuntimeUpdate> {
    return this.fetch(`/api/runtimes/${runtimeId}/update/${updateId}`);
  }

  // Both discovery endpoints feed a UI state machine (poll while
  // pending/running, then render or fail), so the response is validated rather
  // than cast: an unparseable body degrades to an explicit "failed" record that
  // shows the discovery error and keeps manual model entry usable, instead of a
  // fabricated empty catalog or an endless spinner (MUL-5444).
  async initiateListModels(
    runtimeId: string,
    options: { force?: boolean } = {},
  ): Promise<RuntimeModelListRequest> {
    const query = options.force === true ? "?force=true" : "";
    const raw = await this.fetch<unknown>(
      `/api/runtimes/${runtimeId}/models${query}`,
      {
        method: "POST",
      },
    );
    return parseWithFallback<RuntimeModelListRequest>(
      raw,
      RuntimeModelListRequestSchema,
      { ...MALFORMED_RUNTIME_MODEL_LIST_REQUEST, runtime_id: runtimeId },
      { endpoint: "POST /api/runtimes/{id}/models" },
    );
  }

  async getListModelsResult(
    runtimeId: string,
    requestId: string,
  ): Promise<RuntimeModelListRequest> {
    const raw = await this.fetch<unknown>(
      `/api/runtimes/${runtimeId}/models/${requestId}`,
    );
    return parseWithFallback<RuntimeModelListRequest>(
      raw,
      RuntimeModelListRequestSchema,
      {
        ...MALFORMED_RUNTIME_MODEL_LIST_REQUEST,
        id: requestId,
        runtime_id: runtimeId,
      },
      { endpoint: "GET /api/runtimes/{id}/models/{requestId}" },
    );
  }

  async initiateListLocalSkills(
    runtimeId: string,
  ): Promise<RuntimeLocalSkillListRequest> {
    return this.fetch(`/api/runtimes/${runtimeId}/local-skills`, {
      method: "POST",
    });
  }

  async getListLocalSkillsResult(
    runtimeId: string,
    requestId: string,
  ): Promise<RuntimeLocalSkillListRequest> {
    return this.fetch(`/api/runtimes/${runtimeId}/local-skills/${requestId}`);
  }

  async initiateImportLocalSkill(
    runtimeId: string,
    data: CreateRuntimeLocalSkillImportRequest,
  ): Promise<RuntimeLocalSkillImportRequest> {
    return this.fetch(`/api/runtimes/${runtimeId}/local-skills/import`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async getImportLocalSkillResult(
    runtimeId: string,
    requestId: string,
  ): Promise<RuntimeLocalSkillImportRequest> {
    return this.fetch(`/api/runtimes/${runtimeId}/local-skills/import/${requestId}`);
  }

  async listAgentTasks(agentId: string): Promise<AgentTask[]> {
    return this.fetch(`/api/agents/${agentId}/tasks`);
  }

  // Workspace-scoped agent task snapshot: every active task
  // (queued/dispatched/running) plus each agent's most recent terminal task.
  // Powers the front-end's "active wins, else latest terminal" presence
  // derivation; one fetch backs every per-agent presence read in the app.
  // Workspace is resolved server-side from an explicit request scope or the
  // active workspace slug when this endpoint is used on a workspace route.
  async getAgentTaskSnapshot(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<AgentTask[]> {
    return this.fetch(`/api/agent-task-snapshot`, workspaceRequestInit(options));
  }

  /**
   * Compact per-issue live progress projection for board cards and list rows.
   * Gracefully degrades to an empty list when talking to older servers that
   * predate this endpoint.
   */
  async getIssueExecutionSummaries(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueExecutionSummary[]> {
    try {
      const raw = await this.fetch<unknown>(`/api/issue-execution-summaries`, workspaceRequestInit(options));
      return parseIssueExecutionSummaries(raw);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return [];
      }
      throw error;
    }
  }

  // Independent workspace-level projection. Unlike the task snapshot, this
  // already deduplicates running agents and returns only the display fields
  // consumers need. Callers may narrow the projection by task source and, for
  // issue work, the authenticated member's My Issues relation.
  // `parentIssueId` narrows the projection to that issue's direct children,
  // which is how the sub-issue header on issue detail reads the same source
  // as the Issues list header. The server rejects combining it with `scope`,
  // so callers pass one or the other.
  async getWorkspaceWorkingAgents(
    type?: WorkspaceWorkingAgentType,
    mineRelation?: WorkspaceWorkingAgentMineRelation,
    parentIssueId?: string,
  ): Promise<WorkspaceWorkingAgent[]> {
    const search = new URLSearchParams();
    if (type) search.set("type", type);
    if (mineRelation) {
      search.set("scope", "mine");
      search.set("relation", mineRelation);
    } else if (parentIssueId) {
      search.set("parent", parentIssueId);
    }
    const query = search.toString();
    return this.fetch(`/api/working-agents${query ? `?${query}` : ""}`);
  }

  // Per-agent daily activity for the last 30 days, anchored on
  // completed_at. One workspace-wide fetch backs both the Agents-list
  // sparkline (uses trailing 7 buckets) and the agent detail "Last 30
  // days" panel (uses all 30).
  async getWorkspaceAgentActivity30d(): Promise<AgentActivityBucket[]> {
    return this.fetch(`/api/agent-activity-30d`);
  }

  // Per-agent 30-day total run count for the Agents-list RUNS column.
  async getWorkspaceAgentRunCounts(): Promise<AgentRunCount[]> {
    return this.fetch(`/api/agent-run-counts`);
  }

  async getActiveTasksForIssue(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{ tasks: AgentTask[] }> {
    return this.fetch(`/api/issues/${issueId}/active-task`, workspaceRequestInit(options));
  }

  async getFailureDiagnostic(taskId: string, workspaceId: string, signal?: AbortSignal): Promise<FailureDiagnosticResponse> {
    const session = this.getSessionScope();
    const authEpoch = this.authEpoch;
    const raw = await this.fetch<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/failure-diagnostic`, { ...workspaceRequestInit({ workspaceId, signal }), cache: "no-store" });
    if (session !== this.getSessionScope() || authEpoch !== this.authEpoch) throw new DOMException("Diagnostic request superseded", "AbortError");
    const schema = z.object({
      task_id: z.string(), status: z.string(), failure_reason: z.string().nullish(),
      completed_at: z.string().nullish(), diagnostic: OptionalFailureDiagnosticSchema.transform((value) => value ?? null),
      task: AgentTaskSchema,
    });
    const result = parseWithFallback<FailureDiagnosticResponse | null>(raw, schema, null, { endpoint: "GET /api/tasks/:id/failure-diagnostic", redact: true });
    if (!result || result.task_id !== taskId || result.task.id !== taskId) throw new Error("Invalid failure diagnostic response");
    return result;
  }

  async listTaskMessages(
    taskId: string,
    options?: {
      workspaceId?: string;
      signal?: AbortSignal;
      since?: number;
      mode?: "summary" | "full";
    },
  ): Promise<TaskMessagePayload[]> {
    const params = new URLSearchParams();
    if (options?.since !== undefined && options.since > 0) {
      params.set("since", String(options.since));
    }
    if (options?.mode === "summary") {
      params.set("mode", "summary");
    }
    const qs = params.toString();
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/messages${qs ? `?${qs}` : ""}`,
      workspaceRequestInit(options),
    );
    return parseWithFallback<TaskMessagePayload[]>(
      raw,
      TaskMessageListSchema,
      [],
      { endpoint: "GET /api/tasks/:id/messages" },
    );
  }

  async getTaskMessage(
    taskId: string,
    seq: number,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<TaskMessagePayload> {
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/messages/${encodeURIComponent(String(seq))}`,
      workspaceRequestInit(options),
    );
    const parsed = parseWithFallback<TaskMessagePayload | null>(
      raw,
      TaskMessagePayloadSchema,
      null,
      { endpoint: "GET /api/tasks/:id/messages/:seq" },
    );
    if (!parsed) {
      throw new Error("Invalid task message response");
    }
    return parsed;
  }

  async getTaskCodeReview(
    taskId: string,
    options?: {
      workspaceId?: string;
      signal?: AbortSignal;
      scope?: CodeReviewDiffScope;
    },
  ): Promise<TaskCodeReviewSummary> {
    const query =
      options?.scope && options.scope !== "round"
        ? `?scope=${encodeURIComponent(options.scope)}`
        : "";
    const raw = await this.fetch<unknown>(
      `/api/tasks/${taskId}/code-review${query}`,
      workspaceRequestInit(options),
    );
    return parseTaskCodeReviewSummary(raw, taskId, "GET /api/tasks/:id/code-review");
  }

  async listIssueCodeReviewRounds(
    issueId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<TaskCodeReviewRoundsResponse> {
    const raw = await this.fetch<unknown>(
      `/api/issues/${issueId}/code-review-rounds`,
      workspaceRequestInit(options),
    );
    return parseTaskCodeReviewRounds(
      raw,
      issueId,
      "GET /api/issues/:id/code-review-rounds",
    );
  }

  async getTaskCodeReviewFileDiff(
    taskId: string,
    fileId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<TaskCodeReviewFileDiff> {
    const raw = await this.fetch<unknown>(
      `/api/tasks/${taskId}/code-review/files/${fileId}`,
      workspaceRequestInit(options),
    );
    return parseTaskCodeReviewFileDiff(
      raw,
      fileId,
      "GET /api/tasks/:id/code-review/files/:fileId",
    );
  }

  async createTaskCodeReviewComment(
    taskId: string,
    data: CreateTaskCodeReviewCommentRequest,
    options?: { workspaceId?: string },
  ): Promise<TaskCodeReviewComment> {
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/code-review/comments`,
      {
        ...workspaceRequestInit(options),
        method: "POST",
        body: JSON.stringify(data),
      },
    );
    return parseTaskCodeReviewComment(
      raw,
      taskId,
      "POST /api/tasks/:id/code-review/comments",
    );
  }

  async updateTaskCodeReviewComment(
    taskId: string,
    commentId: string,
    data: UpdateTaskCodeReviewCommentRequest,
    options?: { workspaceId?: string },
  ): Promise<TaskCodeReviewComment> {
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/code-review/comments/${encodeURIComponent(commentId)}`,
      {
        ...workspaceRequestInit(options),
        method: "PATCH",
        body: JSON.stringify(data),
      },
    );
    return parseTaskCodeReviewComment(
      raw,
      taskId,
      "PATCH /api/tasks/:id/code-review/comments/:commentId",
    );
  }

  async deleteTaskCodeReviewComment(
    taskId: string,
    commentId: string,
    options?: { workspaceId?: string },
  ): Promise<void> {
    await this.fetch<void>(
      `/api/tasks/${encodeURIComponent(taskId)}/code-review/comments/${encodeURIComponent(commentId)}`,
      {
        ...workspaceRequestInit(options),
        method: "DELETE",
      },
    );
  }

  async submitTaskCodeReview(
    taskId: string,
    data: SubmitTaskCodeReviewRequest,
    options?: { workspaceId?: string },
  ): Promise<TaskCodeReviewSubmitResult> {
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/code-review/submit`,
      {
        ...workspaceRequestInit(options),
        method: "POST",
        body: JSON.stringify(data),
      },
    );
    return parseTaskCodeReviewSubmitResult(
      raw,
      taskId,
      "POST /api/tasks/:id/code-review/submit",
    );
  }

  async getTaskCodeReviewPRContext(
    taskId: string,
    options?: {
      workspaceId?: string;
      signal?: AbortSignal;
      repoPath?: string;
    },
  ): Promise<TaskCodeReviewPRContext> {
    const query = options?.repoPath
      ? `?repo_path=${encodeURIComponent(options.repoPath)}`
      : "";
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/code-review/pr-context${query}`,
      workspaceRequestInit(options),
    );
    return parseTaskCodeReviewPRContext(
      raw,
      "GET /api/tasks/:id/code-review/pr-context",
    );
  }

  async createOrUpdateTaskCodeReviewPR(
    taskId: string,
    data: CreateOrUpdateTaskCodeReviewPRRequest,
    options?: { workspaceId?: string },
  ): Promise<CreateOrUpdateTaskCodeReviewPRResponse> {
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/code-review/pull-request`,
      {
        ...workspaceRequestInit(options),
        method: "POST",
        body: JSON.stringify(data),
      },
    );
    return parseCreateOrUpdateTaskCodeReviewPRResponse(
      raw,
      "POST /api/tasks/:id/code-review/pull-request",
    );
  }

  async getIssueSourceSelection(
    issueId: string,
    options: { workspaceId: string; signal?: AbortSignal },
  ) {
    const raw = await this.fetch<unknown>(
      `/api/issues/${encodeURIComponent(issueId)}/source-selection`,
      workspaceRequestInit(options),
    );
    return parseIssueSourceSelection(raw);
  }

  async inspectProjectResourceCode(
    projectId: string,
    resourceId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<SourceInspection> {
    const raw = await this.fetch<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceId)}/code/inspect`,
      workspaceRequestInit(options),
    );
    return parseSourceInspection(raw, resourceId, "github_repo");
  }

  async listProjectResourceCodeTree(
    projectId: string,
    resourceId: string,
    params?: { path?: string; ref?: string },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<SourceTreeResponse> {
    const qs = new URLSearchParams();
    if (params?.path) qs.set("path", params.path);
    if (params?.ref) qs.set("ref", params.ref);
    const suffix = qs.size ? `?${qs}` : "";
    const raw = await this.fetch<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceId)}/code/tree${suffix}`,
      workspaceRequestInit(options),
    );
    return parseSourceTreeResponse(raw, params?.path ?? "");
  }

  async getProjectResourceCodeFile(
    projectId: string,
    resourceId: string,
    params: { path: string; ref?: string },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<SourceFileContent> {
    const qs = new URLSearchParams({ path: params.path });
    if (params.ref) qs.set("ref", params.ref);
    const raw = await this.fetch<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceId)}/code/file?${qs}`,
      workspaceRequestInit(options),
    );
    return parseSourceFileContent(raw, params.path);
  }

  async searchProjectResourceCode(
    projectId: string,
    resourceId: string,
    params: { q: string; ref?: string; mode?: "filename" | "content" },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<SourceSearchResponse> {
    const qs = new URLSearchParams({ q: params.q });
    if (params.ref) qs.set("ref", params.ref);
    if (params.mode && params.mode !== "filename") qs.set("mode", params.mode);
    const raw = await this.fetch<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceId)}/code/search?${qs}`,
      workspaceRequestInit(options),
    );
    return parseSourceSearchResponse(raw, params.q);
  }

  async listProjectResourceCodeBranches(
    projectId: string,
    resourceId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<SourceGitBranchesResponse> {
    const raw = await this.fetch<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceId)}/code/branches`,
      workspaceRequestInit(options),
    );
    return parseSourceGitBranchesResponse(raw);
  }

  async listProjectResourceCodeCommits(
    projectId: string,
    resourceId: string,
    params?: { ref?: string; limit?: number },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<SourceGitCommitsResponse> {
    const qs = new URLSearchParams();
    if (params?.ref) qs.set("ref", params.ref);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.size ? `?${qs}` : "";
    const raw = await this.fetch<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceId)}/code/commits${suffix}`,
      workspaceRequestInit(options),
    );
    return parseSourceGitCommitsResponse(raw);
  }

  async getProjectResourceCodeDiff(
    projectId: string,
    resourceId: string,
    params?: { ref?: string; base?: string; path?: string },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<SourceGitDiff> {
    const qs = new URLSearchParams();
    if (params?.ref) qs.set("ref", params.ref);
    if (params?.base) qs.set("base", params.base);
    if (params?.path) qs.set("path", params.path);
    const suffix = qs.size ? `?${qs}` : "";
    const raw = await this.fetch<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceId)}/code/diff${suffix}`,
      workspaceRequestInit(options),
    );
    return parseSourceGitDiff(raw, "");
  }

  async listTasksByIssue(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<AgentTask[]> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/task-runs`, workspaceRequestInit(options));
    return parseWithFallback<AgentTask[]>(raw, AgentTaskListSchema, [], {
      endpoint: "GET /api/issues/:id/task-runs",
    });
  }

  async getIssueUsage(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueUsageSummary> {
    return this.fetch(`/api/issues/${issueId}/usage`, workspaceRequestInit(options));
  }

  async cancelTask(issueId: string, taskId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<AgentTask> {
    return this.fetch(`/api/issues/${issueId}/tasks/${taskId}/cancel`, { ...workspaceRequestInit(options),
      method: "POST",
    });
  }

  async rerunIssue(issueId: string, taskId?: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<AgentTask> {
    return this.fetch(`/api/issues/${issueId}/rerun`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(taskId ? { task_id: taskId } : {}),
    });
  }

  async forkTask(
    issueId: string,
    taskId: string,
    body: ForkTaskRequest,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ForkTaskResponse> {
    const raw = await this.fetch<unknown>(
      `/api/issues/${encodeURIComponent(issueId)}/tasks/${encodeURIComponent(taskId)}/fork`,
      {
        ...workspaceRequestInit(options),
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    const parsed = parseWithFallback<ForkTaskResponse | null>(
      raw,
      ForkTaskResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/tasks/:taskId/fork" },
    );
    if (!parsed) throw new Error("Invalid fork task response");
    return parsed;
  }

  async adoptTaskBranch(
    issueId: string,
    taskId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<AdoptBranchResponse> {
    const raw = await this.fetch<unknown>(
      `/api/issues/${encodeURIComponent(issueId)}/tasks/${encodeURIComponent(taskId)}/adopt-branch`,
      {
        ...workspaceRequestInit(options),
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    const parsed = parseWithFallback<AdoptBranchResponse | null>(
      raw,
      AdoptBranchResponseSchema,
      null,
      { endpoint: "POST /api/issues/:id/tasks/:taskId/adopt-branch" },
    );
    if (!parsed) throw new Error("Invalid adopt branch response");
    return parsed;
  }

  async listTaskCheckpoints(
    taskId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<TaskCheckpoint[]> {
    const raw = await this.fetch<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/checkpoints`,
      workspaceRequestInit(options),
    );
    return parseWithFallback<TaskCheckpoint[]>(
      raw,
      TaskCheckpointListSchema,
      EMPTY_TASK_CHECKPOINTS,
      { endpoint: "GET /api/tasks/:taskId/checkpoints" },
    );
  }

  async listTaskCheckpointsBatch(
    taskIds: readonly string[],
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<Record<string, TaskCheckpoint[]>> {
    const uniqueIds = [...new Set(taskIds.map((id) => id.trim()).filter(Boolean))].slice(0, 100);
    if (uniqueIds.length === 0) return EMPTY_TASK_CHECKPOINT_BATCH_MAP;
    const params = new URLSearchParams({ task_ids: uniqueIds.join(",") });
    const raw = await this.fetch<unknown>(
      `/api/task-checkpoints?${params.toString()}`,
      workspaceRequestInit(options),
    );
    return parseWithFallback<Record<string, TaskCheckpoint[]>>(
      raw,
      TaskCheckpointBatchMapSchema,
      EMPTY_TASK_CHECKPOINT_BATCH_MAP,
      { endpoint: "GET /api/task-checkpoints" },
    );
  }

  async retrySourceContextQuickCreate(taskId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<AgentTask> {
    const raw = await this.fetch<unknown>(`/api/tasks/${taskId}/retry-source-context`, { ...workspaceRequestInit(options),
      method: "POST",
    });
    const task = parseWithFallback<AgentTask | null>(raw, AgentTaskSchema, null, {
      endpoint: "POST /api/tasks/:id/retry-source-context",
    });
    if (!task) throw new Error("Invalid source-context retry response");
    return task;
  }

  // Inbox
  async listInbox(options?: { workspaceId?: string }): Promise<InboxItem[]> {
    const raw = await this.fetch<unknown>("/api/inbox", workspaceRequestInit(options));
    return parseWithFallback(raw, InboxItemListSchema, EMPTY_INBOX_ITEMS, {
      endpoint: "GET /api/inbox",
    });
  }

  async markInboxRead(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<InboxItem> {
    return this.fetch(`/api/inbox/${id}/read`, { ...workspaceRequestInit(options), method: "POST" });
  }

  async markInboxUnread(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<InboxItem> {
    return this.fetch(`/api/inbox/${id}/unread`, { ...workspaceRequestInit(options), method: "POST" });
  }

  async archiveInbox(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<InboxItem> {
    return this.fetch(`/api/inbox/${id}/archive`, { ...workspaceRequestInit(options), method: "POST" });
  }

  // Archived notifications, backing the inbox's "Archived" sub-view. Capped
  // server-side (no pagination in v1). Schema-guarded so a contract drift
  // renders an empty archive instead of taking the inbox down with it.
  async listArchivedInbox(options?: { workspaceId?: string }): Promise<InboxItem[]> {
    const raw = await this.fetch<unknown>("/api/inbox/archived", workspaceRequestInit(options));
    return parseWithFallback(raw, InboxItemListSchema, EMPTY_INBOX_ITEMS, {
      endpoint: "GET /api/inbox/archived",
    });
  }

  async unarchiveInbox(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<InboxItem> {
    return this.fetch(`/api/inbox/${id}/unarchive`, { ...workspaceRequestInit(options), method: "POST" });
  }

  async listSnoozedInbox(options?: { workspaceId?: string }): Promise<InboxItem[]> {
    const raw = await this.fetch<unknown>("/api/inbox/snoozed", workspaceRequestInit(options));
    const items = parseWithFallback<InboxItem[] | null>(raw, InboxItemListSchema, null, {
      endpoint: "GET /api/inbox/snoozed",
      redact: true,
    });
    if (!items) throw new Error("Invalid snoozed inbox response");
    return items;
  }

  async snoozeInboxItem(
    id: string,
    data: { snoozed_until: string; expected_revision: number; note?: string },
    options?: { workspaceId?: string },
  ): Promise<InboxSnoozeReceipt> {
    const payload: Record<string, string | number> = {
      snoozed_until: data.snoozed_until,
      expected_revision: data.expected_revision,
    };
    if (data.note !== undefined && data.note.trim() !== "") {
      payload.note = data.note.trim();
    }
    return this.writeInboxSnooze(id, "snooze", payload, options);
  }

  async listMyIssueReminders(
    options?: { workspaceId?: string },
  ): Promise<{ reminders: import("../types").IssueReminder[] }> {
    const raw = await this.fetch<{ reminders?: import("../types").IssueReminder[] }>(
      "/api/issues/reminders",
      workspaceRequestInit(options),
    );
    return { reminders: Array.isArray(raw?.reminders) ? raw.reminders : [] };
  }

  async setIssueReminder(
    issueId: string,
    remindAt: string,
    options?: { workspaceId?: string; note?: string },
  ): Promise<import("../types").IssueReminder> {
    const body: { remind_at: string; note?: string } = { remind_at: remindAt };
    if (options?.note !== undefined) {
      body.note = options.note.trim();
    }
    return this.fetch<import("../types").IssueReminder>(
      `/api/issues/${encodeURIComponent(issueId)}/reminder`,
      {
        ...workspaceRequestInit(options),
        method: "PUT",
        body: JSON.stringify(body),
      },
    );
  }

  async clearIssueReminder(
    issueId: string,
    options?: { workspaceId?: string },
  ): Promise<void> {
    await this.fetch<void>(
      `/api/issues/${encodeURIComponent(issueId)}/reminder`,
      {
        ...workspaceRequestInit(options),
        method: "DELETE",
      },
    );
  }

  async setInboxPin(
    id: string,
    data: { pinned: boolean; expected_revision: number },
    options: { workspaceId: string; issueId: string | null },
  ): Promise<InboxPinReceipt> {
    const raw = await this.fetch<unknown>(`/api/inbox/${encodeURIComponent(id)}/pin`, {
      ...workspaceRequestInit(options),
      method: "PUT",
      body: JSON.stringify(data),
    });
    const receipt = parseWithFallback<InboxPinReceipt | null>(raw, InboxPinReceiptSchema, null, {
      endpoint: "PUT /api/inbox/:id/pin",
      redact: true,
    });
    if (!receipt ||
      receipt.workspace_id !== options.workspaceId ||
      receipt.group_kind !== (options.issueId ? "issue" : "item") ||
      receipt.group_id !== (options.issueId ?? id) ||
      receipt.pin_revision <= data.expected_revision ||
      (receipt.pinned_at !== null) !== data.pinned) {
      throw new Error("Invalid inbox pin response");
    }
    return receipt;
  }

  async unsnoozeInboxItem(
    id: string,
    data: { expected_revision: number },
    options?: { workspaceId?: string },
  ): Promise<InboxSnoozeReceipt> {
    return this.writeInboxSnooze(id, "unsnooze", data, options);
  }

  async undoInboxSnooze(
    id: string,
    data: { undo_token: string },
    options?: { workspaceId?: string },
  ): Promise<InboxSnoozeReceipt> {
    return this.writeInboxSnooze(id, "snooze/undo", data, options);
  }

  private async writeInboxSnooze(
    id: string,
    action: "snooze" | "unsnooze" | "snooze/undo",
    data: Record<string, string | number>,
    options?: { workspaceId?: string },
  ): Promise<InboxSnoozeReceipt> {
    const raw = await this.fetch<unknown>(`/api/inbox/${encodeURIComponent(id)}/${action}`, {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
    const receipt = parseWithFallback<InboxSnoozeReceipt | null>(raw, InboxSnoozeReceiptSchema, null, {
      endpoint: `POST /api/inbox/:id/${action}`,
      redact: true,
    });
    if (!receipt || receipt.revision <= 0 || (options?.workspaceId !== undefined && receipt.workspace_id !== options.workspaceId)) {
      throw new Error("Invalid inbox snooze response");
    }
    if (action !== "snooze/undo" && (
      typeof data.expected_revision !== "number" || !(receipt.revision > data.expected_revision)
    )) {
      throw new Error("Invalid inbox snooze response");
    }
    if (action === "snooze") {
      const requestedUntil = data.snoozed_until;
      const returnedUntil = receipt.snoozed_until;
      // Date keeps milliseconds; normalized fractions also preserve the
      // exact RFC3339 instant when a response contains finer precision.
      const fraction = (value: string) => value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1]?.replace(/0+$/, "") ?? "";
      if (typeof requestedUntil !== "string" || returnedUntil === null ||
        Date.parse(returnedUntil) !== Date.parse(requestedUntil) || fraction(returnedUntil) !== fraction(requestedUntil)) {
        throw new Error("Invalid inbox snooze response");
      }
    } else if (action === "unsnooze" && (
      receipt.snoozed_until !== null || receipt.reminded_at === null || !Number.isFinite(Date.parse(receipt.reminded_at))
    )) {
      throw new Error("Invalid inbox snooze response");
    }
    return receipt;
  }

  async getUnreadInboxCount(): Promise<{ count: number }> {
    return this.fetch("/api/inbox/unread-count");
  }

  // Cross-workspace unread summary: one entry per workspace the user belongs
  // to that has unread inbox items. Backs the workspace-switcher dot for
  // OTHER workspaces. Schema-guarded so a contract drift hides the dot rather
  // than crashing the sidebar.
  async getInboxUnreadSummary(options?: { workspaceId: string }): Promise<InboxWorkspaceUnread[]> {
    const raw = await this.fetch<unknown>("/api/inbox/unread-summary", workspaceRequestInit(options));
    return parseWithFallback(raw, InboxUnreadSummarySchema, EMPTY_INBOX_UNREAD_SUMMARY, {
      endpoint: "GET /api/inbox/unread-summary",
    });
  }

  async markAllInboxRead(options?: { workspaceId: string }): Promise<{ count: number }> {
    return this.fetch("/api/inbox/mark-all-read", { ...workspaceRequestInit(options), method: "POST" });
  }

  async archiveInboxBatch(
    action: "archive-all" | "archive-all-read" | "archive-completed",
    workspaceId: string,
  ) {
    return this.writeInboxBatch(action, workspaceId);
  }

  async undoInboxBatchArchive(token: string, workspaceId: string) {
    return this.writeInboxBatch(`archive-batches/${encodeURIComponent(token)}/undo`, workspaceId);
  }

  private async writeInboxBatch(action: string, workspaceId: string) {
    const raw = await this.fetch<unknown>(`/api/inbox/${action}`, {
      ...workspaceRequestInit({ workspaceId }), method: "POST",
    });
    const receipt = parseWithFallback<{ count: number; undo_token?: string } | null>(
      raw, InboxBatchReceiptSchema, null, { endpoint: "POST /api/inbox/:batch-action", redact: true },
    );
    if (!receipt) throw new Error("Invalid inbox batch response");
    return receipt;
  }

  // Notification preferences
  //
  // `workspaceSlug` overrides the default `X-Workspace-Slug` header (which
  // follows the active workspace) so a caller can read a SPECIFIC workspace's
  // preferences — e.g. honoring the mute setting of the workspace an inbox
  // notification came from while the user is viewing a different one (#3766).
  async getNotificationPreferences(workspaceSlug?: string): Promise<NotificationPreferenceResponse> {
    const raw = await this.fetch<unknown>(
      "/api/notification-preferences",
      workspaceSlug ? { headers: { "X-Workspace-Slug": workspaceSlug } } : undefined,
    );
    return parseWithFallback(
      raw,
      NotificationPreferenceResponseSchema,
      EMPTY_NOTIFICATION_PREFERENCE_RESPONSE,
      { endpoint: "GET /api/notification-preferences" },
    );
  }

  async updateNotificationPreferences(
    preferences: NotificationPreferences,
    workspaceSlug?: string,
  ): Promise<NotificationPreferenceResponse> {
    const raw = await this.fetch<unknown>("/api/notification-preferences", {
      method: "PATCH",
      headers: workspaceHeader(workspaceSlug),
      body: JSON.stringify({ preferences }),
    });
    return parseWithFallback(
      raw,
      NotificationPreferenceResponseSchema,
      EMPTY_NOTIFICATION_PREFERENCE_RESPONSE,
      { endpoint: "PATCH /api/notification-preferences" },
    );
  }

  // App Config
  async getConfig(options?: ApiRequestOptions): Promise<AppConfigResponse> {
    const raw = await this.fetchBounded<unknown>("/api/config", undefined, options);
    return parseWithFallback<AppConfigResponse>(raw, AppConfigSchema, EMPTY_APP_CONFIG, {
      endpoint: "GET /api/config",
    });
  }

  // Workspaces
  async listWorkspaces(options?: ApiRequestOptions): Promise<Workspace[]> {
    return this.fetchBounded("/api/workspaces", undefined, options);
  }

  async getWorkspace(id: string): Promise<Workspace> {
    return this.fetch(`/api/workspaces/${id}`);
  }

  async createWorkspace(data: { name: string; slug: string; description?: string; context?: string; issue_prefix?: string }): Promise<Workspace> {
    return this.fetch("/api/workspaces", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateWorkspace(id: string, data: { name?: string; description?: string; context?: string; settings?: Record<string, unknown>; repos?: WorkspaceRepo[]; issue_prefix?: string; avatar_url?: string }): Promise<Workspace> {
    return this.fetch(`/api/workspaces/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async listPluginInstallations(workspaceId: string): Promise<PluginInstallationListResponse> {
    let raw: unknown;
    try {
      raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return EMPTY_PLUGIN_INSTALLATION_LIST;
      throw error;
    }
    return parseWithFallback(raw, PluginInstallationListResponseSchema, EMPTY_PLUGIN_INSTALLATION_LIST, {
      endpoint: "GET /api/workspaces/{id}/plugins",
    });
  }

  /**
   * The workspace's MCP server library. The response carries identity and
   * transport only — the stored entries are write-only server-side, so there
   * is nothing here to redact.
   */
  async listWorkspaceMcpServers(workspaceId: string): Promise<WorkspaceMcpServer[]> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/mcp-servers?mcp_source_version=1`);
    return parseWithFallback(raw, WorkspaceMcpServerListSchema, [] as WorkspaceMcpServer[], {
      endpoint: "GET /api/workspaces/{id}/mcp-servers",
    });
  }

  /**
   * Public MCP recipes in the reader's language. Deployment entries carry only
   * display metadata and input definitions; creation resolves config server-side.
   */
  async listMcpServerTemplates(
    workspaceId: string,
    language?: string,
    signal?: AbortSignal,
  ): Promise<McpServerTemplate[]> {
    const query = language ? `?language=${encodeURIComponent(language)}` : "";
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/mcp-servers/templates${query}`,
      workspaceRequestInit({ workspaceId, signal }),
    );
    const catalog = parseWithFallback<{ templates: McpServerTemplate[] } | null>(
      raw,
      McpServerTemplateListResponseSchema,
      null,
      { endpoint: "GET /api/workspaces/{id}/mcp-servers/templates", redact: true },
    );
    if (!catalog) throw new Error("MCP catalog response could not be read. Try refreshing the catalog.");
    return catalog.templates;
  }

  /**
   * Adds a server to the library. It is assigned to NO agent — an agent gets
   * it only through addAgentMcpServer.
   */
  async createWorkspaceMcpServer(
    workspaceId: string,
    name: string,
    config: Record<string, unknown>,
  ): Promise<WorkspaceMcpServer> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/mcp-servers?mcp_source_version=1`, {
      method: "POST",
      body: JSON.stringify({ name, config }),
    });
    return parseWithFallback(raw, WorkspaceMcpServerSchema, EMPTY_WORKSPACE_MCP_SERVER, {
      endpoint: "POST /api/workspaces/{id}/mcp-servers",
    });
  }

  /** Creates an unassigned copy of a server-owned recipe, without accepting config. */
  async createWorkspaceMcpServerFromTemplate(
    workspaceId: string,
    name: string,
    templateKey: string,
    templateVersion: string,
    templateInputs?: Record<string, string>,
    templateSource = "builtin",
  ): Promise<WorkspaceMcpServer> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/mcp-servers?mcp_source_version=1`,
      {
        ...workspaceRequestInit({ workspaceId }),
        method: "POST",
        body: JSON.stringify({ name, template_source: templateSource, template_key: templateKey, template_version: templateVersion, template_inputs: templateInputs }),
      },
    );
    const server = parseWithFallback(raw, WorkspaceMcpServerSchema, EMPTY_WORKSPACE_MCP_SERVER, {
      endpoint: "POST /api/workspaces/{id}/mcp-servers",
    });
    if (!server.id.trim() || server.workspace_id !== workspaceId ||
        server.template_source !== templateSource ||
        server.template_key !== templateKey || server.template_version !== templateVersion) {
      throw new Error("MCP server creation could not be confirmed. Refresh the workspace library before retrying.");
    }
    return server;
  }

  /**
   * Renames a library entry, replaces its configuration, or both. Agents keep
   * their assignment across a rename because assignments key off the id.
   */
  async updateWorkspaceMcpServer(
    workspaceId: string,
    serverId: string,
    update: { name?: string; config?: Record<string, unknown> },
  ): Promise<WorkspaceMcpServer> {
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}?mcp_source_version=1`,
      { method: "PUT", body: JSON.stringify(update) },
    );
    return parseWithFallback(raw, WorkspaceMcpServerSchema, EMPTY_WORKSPACE_MCP_SERVER, {
      endpoint: "PUT /api/workspaces/{id}/mcp-servers/{serverId}",
    });
  }

  /** Removes a library entry and every assignment to it. */
  async deleteWorkspaceMcpServer(workspaceId: string, serverId: string): Promise<void> {
    await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/mcp-servers/${encodeURIComponent(serverId)}`,
      { method: "DELETE" },
    );
  }

  /** The workspace MCP servers assigned to this agent, with their toggles. */
  async listAgentMcpServers(agentId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<WorkspaceMcpServer[]> {
    const raw = await this.fetch<unknown>(`/api/agents/${agentId}/mcp-servers?mcp_source_version=1`, workspaceRequestInit(options));
    return parseWithFallback(raw, WorkspaceMcpServerListSchema, [] as WorkspaceMcpServer[], {
      endpoint: "GET /api/agents/{id}/mcp-servers",
    });
  }

  /**
   * Gives one workspace server to this agent. Every write returns the
   * resulting assignment list, so the client never has to guess the state.
   */
  async addAgentMcpServer(agentId: string, serverId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<WorkspaceMcpServer[]> {
    const raw = await this.fetch<unknown>(`/api/agents/${agentId}/mcp-servers?mcp_source_version=1`, {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ server_id: serverId }),
    });
    return parseWithFallback(raw, WorkspaceMcpServerListSchema, [] as WorkspaceMcpServer[], {
      endpoint: "POST /api/agents/{id}/mcp-servers",
    });
  }

  async setAgentMcpServerEnabled(
    agentId: string,
    serverId: string,
    enabled: boolean,
  ): Promise<WorkspaceMcpServer[]> {
    const raw = await this.fetch<unknown>(
      `/api/agents/${agentId}/mcp-servers/${encodeURIComponent(serverId)}/enabled?mcp_source_version=1`,
      { method: "PUT", body: JSON.stringify({ enabled }) },
    );
    return parseWithFallback(raw, WorkspaceMcpServerListSchema, [] as WorkspaceMcpServer[], {
      endpoint: "PUT /api/agents/{id}/mcp-servers/{serverId}/enabled",
    });
  }

  async removeAgentMcpServer(agentId: string, serverId: string): Promise<WorkspaceMcpServer[]> {
    const raw = await this.fetch<unknown>(
      `/api/agents/${agentId}/mcp-servers/${encodeURIComponent(serverId)}?mcp_source_version=1`,
      { method: "DELETE" },
    );
    return parseWithFallback(raw, WorkspaceMcpServerListSchema, [] as WorkspaceMcpServer[], {
      endpoint: "DELETE /api/agents/{id}/mcp-servers/{serverId}",
    });
  }

  /** Everything published into this workspace, with its versions. */
  async listPluginPackages(workspaceId: string): Promise<PluginPackageListResponse> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins/packages`);
    return parseWithFallback(raw, PluginPackageListResponseSchema, EMPTY_PLUGIN_PACKAGE_LIST, {
      endpoint: "GET /api/workspaces/{id}/plugins/packages",
    });
  }

  /**
   * Publishes an artifact bundle: a zip holding the manifest and every file it
   * names. This is the whole publishing path — a plugin author needs no server
   * of their own, and nothing about a published version changes afterwards.
   *
   * Not routed through `this.fetch`, for the same reason uploadFile is not: the
   * browser has to set the multipart boundary itself.
   */
  async publishPluginPackage(workspaceId: string, bundle: File): Promise<PluginPackage> {
    if (this.endpointFrozen) throw new Error("Server session is switching; reload to continue");
    const endpointEpoch = this.endpointEpoch;
    const formData = new FormData();
    formData.append("bundle", bundle);

    // Epoch captured where the headers are built, so a 401 answering this
    // multipart upload can be checked against the credential it was sent
    // under — see fetchRaw.
    const sentEpoch = this.authEpoch;
    const headers = this.authHeaders();
    const res = await fetch(`${this.baseUrl}/api/workspaces/${workspaceId}/plugins/packages`, {
      method: "POST",
      headers,
      body: formData,
      credentials: this.options.identity?.platform === "desktop" ? "omit" : "include",
      redirect: "error",
      signal: this.endpointController.signal,
    });
    if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
    if (!res.ok) {
      if (res.status === 401) this.handleUnauthorized(sentEpoch);
      const message = await this.parseErrorMessage(res, `Publishing failed: ${res.status}`);
      if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
      throw new Error(message);
    }
    const raw = (await res.json()) as unknown;
    if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
    return parseWithFallback(raw, PluginPackageSchema, EMPTY_PLUGIN_PACKAGE, {
      endpoint: "POST /api/workspaces/{id}/plugins/packages",
    });
  }

  /**
   * Publishes from a directory the operator hosts (MULTICA_PLUGIN_DIR) — the
   * development channel, so iterating on a surface does not mean zipping and
   * uploading after every edit. It still produces an immutable version.
   */
  async publishLocalPluginPackage(workspaceId: string, name: string): Promise<PluginPackage> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins/packages/local`, {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    return parseWithFallback(raw, PluginPackageSchema, EMPTY_PLUGIN_PACKAGE, {
      endpoint: "POST /api/workspaces/{id}/plugins/packages/local",
    });
  }

  async deletePluginPackage(workspaceId: string, packageId: string): Promise<void> {
    await this.fetch<void>(`/api/workspaces/${workspaceId}/plugins/packages/${packageId}`, { method: "DELETE" });
  }

  /** Mint one hosted document URL and its single-use bridge proof. */
  async getPluginSurfaceLaunch(workspaceId: string, installationId: string, surfaceKey: string): Promise<PluginSurfaceLaunch> {
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/plugins/${installationId}/surfaces/${encodeURIComponent(surfaceKey)}/launch`,
    );
    return parseWithFallback(raw, PluginSurfaceLaunchSchema, EMPTY_PLUGIN_SURFACE_LAUNCH, {
      endpoint: "GET /api/workspaces/{id}/plugins/{installationId}/surfaces/{surfaceKey}/launch",
    });
  }

  /**
   * Step one of the two-step install. Nothing is written: the response is what
   * the consent screen shows before an installation exists.
   */
  async previewPlugin(workspaceId: string, request: PluginPreviewRequest): Promise<PluginPreview> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins/preview`, {
      method: "POST",
      body: JSON.stringify(request),
    });
    return parseWithFallback(raw, PluginPreviewSchema, EMPTY_PLUGIN_PREVIEW, {
      endpoint: "POST /api/workspaces/{id}/plugins/preview",
    });
  }

  async installPlugin(workspaceId: string, request: PluginInstallRequest): Promise<PluginInstallation> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins`, {
      method: "POST",
      body: JSON.stringify(request),
    });
    return parseWithFallback(raw, PluginInstallationSchema, EMPTY_PLUGIN_INSTALLATION, {
      endpoint: "POST /api/workspaces/{id}/plugins",
    });
  }

  async configurePlugin(workspaceId: string, installationId: string, request: PluginConfigRequest): Promise<PluginInstallation> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins/${installationId}/config`, {
      method: "PUT",
      body: JSON.stringify(request),
    });
    return parseWithFallback(raw, PluginInstallationSchema, EMPTY_PLUGIN_INSTALLATION, {
      endpoint: "PUT /api/workspaces/{id}/plugins/{installationId}/config",
    });
  }

  async setPluginEnabled(workspaceId: string, installationId: string, enabled: boolean): Promise<PluginInstallation> {
    const action = enabled ? "enable" : "disable";
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins/${installationId}/${action}`, {
      method: "POST",
    });
    return parseWithFallback(raw, PluginInstallationSchema, EMPTY_PLUGIN_INSTALLATION, {
      endpoint: `POST /api/workspaces/{id}/plugins/{installationId}/${action}`,
    });
  }

  /**
   * Performs one Action API call on behalf of a plugin surface.
   *
   * The surface has no credential — it asked the host over postMessage, and
   * this re-issues the call on the signed-in user's session. The installation
   * travels in a header the iframe cannot set for itself; the server derives
   * the workspace from it rather than trusting anything the client sends.
   */
  async callPluginAction(
    installationId: string,
    request: { method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; path: string; body?: unknown; issueId?: string },
  ): Promise<unknown> {
    const query = request.path === "/context" && request.issueId
      ? `?issue_id=${encodeURIComponent(request.issueId)}`
      : "";
    return this.fetch<unknown>(`/api/plugin-bridge/v1${request.path}${query}`, {
      method: request.method,
      headers: { "X-Multica-Plugin-Installation": installationId },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
    });
  }

  /**
   * Invokes one hook on behalf of a person.
   *
   * `ui` comes from a button inside a surface, `manual` from the issue actions
   * menu or the command palette. Both block this request and only this request:
   * somebody is waiting for the answer. The `event` trigger never comes through
   * here — the host dispatches it, so no client can ask for one and inherit an
   * identity that is supposed to be the plugin's.
   */
  async invokePluginHook(
    installationId: string,
    hookKey: string,
    request: { trigger: "ui" | "manual"; issueId?: string; input?: unknown },
  ): Promise<PluginHookResult> {
    const raw = await this.fetch<unknown>(`/api/plugin-bridge/v1/hooks/${encodeURIComponent(hookKey)}`, {
      method: "POST",
      headers: { "X-Multica-Plugin-Installation": installationId },
      body: JSON.stringify({ trigger: request.trigger, issue_id: request.issueId, input: request.input }),
    });
    return parseWithFallback(raw, PluginHookResultSchema, {
      status: "ok",
      hook_key: hookKey,
      trigger: request.trigger,
      latency_ms: 0,
      attempts: 1,
    }, { endpoint: "POST /api/plugin-bridge/v1/hooks/{key}" });
  }

  async listPluginInvocations(workspaceId: string, installationId: string): Promise<PluginInvocation[]> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins/${installationId}/invocations`);
    return parseWithFallback(raw, PluginInvocationListSchema, { invocations: [] }, {
      endpoint: "GET /api/workspaces/{id}/plugins/{installationId}/invocations",
    }).invocations;
  }

  async rotatePluginToken(workspaceId: string, installationId: string): Promise<PluginTokenIssue> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/plugins/${installationId}/token`, {
      method: "POST",
    });
    return parseWithFallback(raw, PluginTokenIssueSchema, { token: "", signing_secret: "" }, {
      endpoint: "POST /api/workspaces/{id}/plugins/{installationId}/token",
    });
  }

  async revokePluginToken(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/plugins/${installationId}/token`, { method: "DELETE" });
  }

  /**
   * Lists what an `mcp`-transport hook's server currently offers.
   *
   * Read-only: discovering a tool adopts nothing. approvePluginMCPTools is the
   * grant, which is the difference from an `http` hook — that one declares a
   * single endpoint in a manifest an administrator already read, while an MCP
   * server decides its own tool list at runtime and can change it later.
   */
  async listPluginMCPTools(workspaceId: string, installationId: string, hookKey: string): Promise<PluginMCPTool[]> {
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/plugins/${installationId}/mcp/${encodeURIComponent(hookKey)}/tools`,
    );
    return parseWithFallback(raw, PluginMCPToolListSchema, { tools: [] }, {
      endpoint: "GET /api/workspaces/{id}/plugins/{installationId}/mcp/{hookKey}/tools",
    }).tools;
  }

  /**
   * Pins the approved tool set for one hook.
   *
   * `tools` is the COMPLETE set, not a delta — removing one is the same request
   * shape as adding one, so there is no way to think you revoked something and
   * have it stay. An empty array withdraws the hook entirely.
   */
  async approvePluginMCPTools(
    workspaceId: string,
    installationId: string,
    hookKey: string,
    tools: string[],
  ): Promise<PluginInstallation> {
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/plugins/${installationId}/mcp/${encodeURIComponent(hookKey)}/tools`,
      { method: "PUT", body: JSON.stringify({ tools }) },
    );
    return parseWithFallback(raw, PluginInstallationSchema, EMPTY_PLUGIN_INSTALLATION, {
      endpoint: "PUT /api/workspaces/{id}/plugins/{installationId}/mcp/{hookKey}/tools",
    });
  }

  async uninstallPlugin(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/plugins/${installationId}`, {
      method: "DELETE",
    });
  }

  // Members
  async listMembers(workspaceId: string): Promise<MemberWithUser[]> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/members`);
    return parseWithFallback<MemberWithUser[]>(raw, MemberWithUserSchema.array(), [], {
      endpoint: "GET /api/workspaces/{id}/members", redact: true,
    });
  }

  async createMember(workspaceId: string, data: CreateMemberRequest): Promise<Invitation> {
    return this.fetch(`/api/workspaces/${workspaceId}/members`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateMember(workspaceId: string, memberId: string, data: UpdateMemberRequest): Promise<MemberWithUser> {
    return this.fetch(`/api/workspaces/${workspaceId}/members/${memberId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async deleteMember(workspaceId: string, memberId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/members/${memberId}`, {
      method: "DELETE",
    });
  }

  async leaveWorkspace(workspaceId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/leave`, {
      method: "POST",
    });
  }

  // Invitations
  async listWorkspaceInvitations(workspaceId: string): Promise<Invitation[]> {
    return this.fetch(`/api/workspaces/${workspaceId}/invitations`);
  }

  async revokeInvitation(workspaceId: string, invitationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/invitations/${invitationId}`, {
      method: "DELETE",
    });
  }

  async listMyInvitations(): Promise<Invitation[]> {
    return this.fetch("/api/invitations");
  }

  async getInvitation(invitationId: string): Promise<Invitation> {
    return this.fetch(`/api/invitations/${invitationId}`);
  }

  async acceptInvitation(invitationId: string): Promise<MemberWithUser> {
    return this.fetch(`/api/invitations/${invitationId}/accept`, {
      method: "POST",
    });
  }

  async declineInvitation(invitationId: string): Promise<void> {
    await this.fetch(`/api/invitations/${invitationId}/decline`, {
      method: "POST",
    });
  }

  async createShareLink(workspaceId: string, data: { role?: string; expires_in?: number; max_uses?: number }): Promise<ShareLink> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/share-links`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, ShareLinkSchema, EMPTY_SHARE_LINK, {
      endpoint: "POST /api/workspaces/{id}/share-links",
    });
  }

  async listShareLinks(workspaceId: string): Promise<ShareLink[]> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/share-links`);
    return parseWithFallback(raw, ShareLinkListResponseSchema, [], {
      endpoint: "GET /api/workspaces/{id}/share-links",
    });
  }

  async revokeShareLink(workspaceId: string, linkId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/share-links/${linkId}`, {
      method: "DELETE",
    });
  }

  async joinByShareLink(code: string): Promise<{ member: MemberWithUser; workspace_id: string; workspace_slug: string }> {
    const raw = await this.fetch<unknown>("/api/share-links/join", {
      method: "POST",
      body: JSON.stringify({ code }),
    });
    return parseWithFallback(raw, JoinShareLinkResponseSchema, EMPTY_JOIN_SHARE_LINK_RESPONSE, {
      endpoint: "POST /api/share-links/join",
    });
  }

  async getShareLinkInfo(code: string): Promise<ShareLinkInfo> {
    const raw = await this.fetch<unknown>(`/api/share-links/${encodeURIComponent(code)}`);
    return parseWithFallback(raw, ShareLinkInfoSchema, EMPTY_SHARE_LINK_INFO, {
      endpoint: "GET /api/share-links/{code}",
    });
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}`, {
      method: "DELETE",
    });
  }

  // Skills
  async listSkillTemplates(workspaceId: string, signal?: AbortSignal): Promise<SkillTemplate[]> {
    const raw = await this.fetch<unknown>(
      "/api/skills/templates",
      workspaceRequestInit({ workspaceId, signal }),
    );
    return parseWithFallback(
      raw,
      SkillTemplateListResponseSchema,
      { templates: EMPTY_SKILL_TEMPLATE_LIST },
      { endpoint: "GET /api/skills/templates" },
    ).templates;
  }

  async listCommunitySkillCatalog(
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<CommunitySkillCatalog> {
    return this.fetch<CommunitySkillCatalog>(
      "/api/skills/community-catalog",
      workspaceRequestInit({ workspaceId, signal }),
    );
  }

  async getCommunitySkillDetail(
    workspaceId: string,
    repoId: string,
    skillSlug: string,
    signal?: AbortSignal,
  ): Promise<CommunitySkillDetail> {
    return this.fetch<CommunitySkillDetail>(
      `/api/skills/community-catalog/${encodeURIComponent(repoId)}/${encodeURIComponent(skillSlug)}`,
      workspaceRequestInit({ workspaceId, signal }),
    );
  }

  async listSkills(options?: SkillRequestOptions): Promise<SkillSummary[]> {
    const raw = await this.fetch<unknown>("/api/skills", workspaceRequestInit(options));
    return parseWithFallback(raw, SkillListSchema, EMPTY_SKILL_LIST, {
      endpoint: "GET /api/skills",
    });
  }

  async getSkill(id: string, options?: SkillRequestOptions): Promise<Skill> {
    const raw = await this.fetch<unknown>(`/api/skills/${id}`, workspaceRequestInit(options));
    return parseWithFallback(raw, SkillSchema, EMPTY_SKILL, {
      endpoint: "GET /api/skills/:id",
    });
  }

  async createSkill(data: CreateSkillRequest, options?: SkillRequestOptions): Promise<Skill> {
    const workspaceId = options?.workspaceId ?? getCurrentWsId();
    const response = await this.fetchRaw("/api/skills", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
      extraHeaders: { "Content-Type": "application/json" },
    });
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw new SkillCreationUnconfirmedError();
    }
    const skill = parseWithFallback(raw, SkillSchema, EMPTY_SKILL, {
      endpoint: "POST /api/skills",
    });
    if (
      !skill.id.trim() || !skill.workspace_id.trim() ||
      (workspaceId !== null && skill.workspace_id !== workspaceId)
    ) {
      throw new SkillCreationUnconfirmedError();
    }
    return skill;
  }

  async updateSkill(id: string, data: UpdateSkillRequest): Promise<Skill> {
    return this.fetch(`/api/skills/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  async deleteSkill(id: string): Promise<void> {
    await this.fetch(`/api/skills/${id}`, { method: "DELETE" });
  }

  async importSkill(
    data: {
      url: string;
      on_conflict?: "fail" | "overwrite" | "rename" | "skip";
    },
    options?: ApiRequestOptions,
  ): Promise<Skill> {
    const raw = await withRequestDeadline(
      options,
      this.endpointController.signal,
      (signal) =>
        this.fetch<unknown>("/api/skills/import", {
          method: "POST",
          body: JSON.stringify(data),
          signal,
        }),
    );
    if (raw && typeof raw === "object" && "status" in raw) {
      return skillFromImportResult(raw, "POST /api/skills/import");
    }
    return raw as Skill;
  }

  /**
   * Imports a skill from a local .skill / .zip archive. Not routed through
   * `this.fetch`: the browser has to set the multipart boundary itself.
   *
   * The archive path always returns a structured `{ status, skill, reason }`
   * body. Created/updated responses yield the skill; anything else throws
   * with the server's reason (or `error`) so the dialog can show it.
   */
  async importSkillArchive(
    file: File,
    onConflict?: "fail" | "overwrite" | "rename" | "skip",
  ): Promise<Skill> {
    const formData = new FormData();
    formData.append("file", file, file.name || "skill.zip");
    if (onConflict) formData.append("on_conflict", onConflict);

    let res: Response;
    try {
      res = await this.fetchRaw("/api/skills/import", {
        method: "POST",
        body: formData,
      });
    } catch (err) {
      throw remapSkillImportError(err);
    }

    const raw = (await res.json()) as unknown;
    return skillFromImportResult(raw, "POST /api/skills/import");
  }

  // Re-downloads the skill from its stored config.origin source, replacing
  // name/description/content/files in place while preserving the skill id and
  // its agent bindings.
  async refreshSkill(id: string): Promise<Skill> {
    const raw = await this.fetch<unknown>(`/api/skills/${id}/refresh`, {
      method: "POST",
    });
    return parseWithFallback(raw, SkillSchema, EMPTY_SKILL, {
      endpoint: "POST /api/skills/:id/refresh",
    });
  }

  async listAgentSkills(agentId: string): Promise<SkillSummary[]> {
    return this.fetch(`/api/agents/${agentId}/skills`);
  }

  async setAgentSkills(agentId: string, data: SetAgentSkillsRequest): Promise<void> {
    await this.fetch(`/api/agents/${agentId}/skills`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  // Incremental attach: POST /skills/add only inserts the given ids (the
  // server upserts with ON CONFLICT DO NOTHING), so callers don't need to
  // read the agent's current skill set first.
  async addAgentSkills(agentId: string, data: SetAgentSkillsRequest): Promise<void> {
    await this.fetch(`/api/agents/${agentId}/skills/add`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

	async setAgentSkillEnabled(agentId: string, skillId: string, enabled: boolean): Promise<void> {
		await this.fetch(`/api/agents/${agentId}/skills/${skillId}/enabled`, {
			method: "PUT",
			body: JSON.stringify({ enabled }),
		});
	}

  async setAgentRuntimeSkillEnabled(
    agentId: string,
    data: SetAgentRuntimeSkillEnabledRequest,
  ): Promise<void> {
    await this.fetch(`/api/agents/${agentId}/runtime-skills/enabled`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

	async removeAgentSkill(agentId: string, skillId: string): Promise<void> {
		await this.fetch(`/api/agents/${agentId}/skills/${skillId}`, {
			method: "DELETE",
		});
	}

  // Personal Access Tokens
  async listPersonalAccessTokens(): Promise<PersonalAccessToken[]> {
    const raw = await this.fetch<unknown>("/api/tokens").catch((error: unknown) => {
      // JSON syntax errors may include raw credential text in their message.
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    const tokens = parseWithFallback<PersonalAccessToken[] | null>(raw, PersonalAccessTokenListSchema, null, {
      endpoint: "GET /api/tokens", redact: true,
    });
    if (tokens === null) throw new Error("Invalid API token list response");
    return tokens;
  }

  async createPersonalAccessToken(data: CreatePersonalAccessTokenRequest): Promise<CreatePersonalAccessTokenResponse> {
    const raw = await this.fetch<unknown>("/api/tokens", {
      method: "POST",
      body: JSON.stringify(data),
    }).catch((error: unknown) => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    const token = parseWithFallback<CreatePersonalAccessTokenResponse | null>(raw, CreatePersonalAccessTokenResponseSchema, null, {
      endpoint: "POST /api/tokens", redact: true,
    });
    if (token === null) {
      throw new ApiError("Invalid API token creation response", 502, "Bad Gateway", { code: "invalid_personal_access_token" });
    }
    return token;
  }

  async revokePersonalAccessToken(id: string): Promise<void> {
    await this.fetch(`/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  // File Upload & Attachments
  async uploadFile(
    file: File,
    opts?: { issueId?: string; commentId?: string; chatSessionId?: string; workspaceId?: string },
    // Optional abort signal so a module-level upload coordinator (MUL-5181)
    // can cancel an in-flight upload on logout. When aborted, `fetch` rejects
    // with an AbortError, which the coordinator distinguishes from a real
    // failure via `signal.aborted` / `err.name === "AbortError"`.
    signal?: AbortSignal,
  ): Promise<Attachment> {
    if (this.endpointFrozen) throw new Error("Server session is switching; reload to continue");
    const endpointEpoch = this.endpointEpoch;
    const formData = new FormData();
    formData.append("file", file);
    if (opts?.issueId) formData.append("issue_id", opts.issueId);
    if (opts?.commentId) formData.append("comment_id", opts.commentId);
    if (opts?.chatSessionId) formData.append("chat_session_id", opts.chatSessionId);

    const rid = createRequestId();
    const start = Date.now();
    this.logger.info("→ POST /api/upload-file", { rid });

    // Epoch captured where the headers are built, so a 401 answering this
    // multipart upload can be checked against the credential it was sent
    // under — see fetchRaw.
    const sentEpoch = this.authEpoch;
    const headers = { ...this.authHeaders(), ...workspaceRequestInit(opts).headers };
    const res = await fetch(`${this.baseUrl}/api/upload-file`, {
      method: "POST",
      headers,
      body: formData,
      credentials: this.options.identity?.platform === "desktop" ? "omit" : "include",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, this.endpointController.signal]) : this.endpointController.signal,
    });

    if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
    if (!res.ok) {
      if (res.status === 401) this.handleUnauthorized(sentEpoch);
      const message = await this.parseErrorMessage(res, `Upload failed: ${res.status}`);
      if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
      this.logger.error(`← ${res.status} /api/upload-file`, { rid, duration: `${Date.now() - start}ms`, error: message });
      throw new Error(message);
    }

    this.logger.info(`← ${res.status} /api/upload-file`, { rid, duration: `${Date.now() - start}ms` });
    const raw = (await res.json()) as unknown;
    if (endpointEpoch !== this.endpointEpoch) throw new Error("Server session changed");
    return parseWithFallback(raw, AttachmentResponseSchema, EMPTY_ATTACHMENT, {
      endpoint: "POST /api/upload-file",
    });
  }

  // Chat Sessions
  async listChatSessions(
    params?: { status?: string },
    workspaceOrOptions?: string | { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ChatSession[]> {
    const query = params?.status ? `?status=${params.status}` : "";
    const init = typeof workspaceOrOptions === "string"
      ? { headers: workspaceHeader(workspaceOrOptions) }
      : workspaceRequestInit(workspaceOrOptions);
    const raw: unknown = await this.fetch(`/api/chat/sessions${query}`, init);
    return parseWithFallback(raw, ChatSessionListSchema, EMPTY_CHAT_SESSION_LIST, {
      endpoint: "GET /api/chat/sessions",
    });
  }

  async getChatSession(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ChatSession> {
    const raw: unknown = await this.fetch(`/api/chat/sessions/${id}`, workspaceRequestInit(options));
    return parseWithFallback(raw, ChatSessionSchema, EMPTY_CHAT_SESSION, {
      endpoint: "GET /api/chat/sessions/:id",
    });
  }

  async createChatSession(
    data: {
      agent_id: string;
      title?: string;
      project_id?: string | null;
    },
    workspaceSlug?: string,
    options?: ConfirmedWriteRequestOptions,
  ): Promise<ChatSession> {
    this.assertCapturedSession(options?.sessionScope);
    const scope = this.getSessionScope();
    const raw = await this.fetch<unknown>("/api/chat/sessions", {
      ...workspaceRequestInit(options),
      method: "POST",
      headers: { ...workspaceHeader(workspaceSlug), ...workspaceRequestInit(options).headers },
      body: JSON.stringify(data),
    });
    if (options?.requireValidResult) this.assertCapturedSession(scope);
    const session = parseWithFallback<ChatSession | null>(raw,
      options?.requireValidResult ? ConfirmedChatSessionCreateSchema : ChatSessionSchema, null,
      { endpoint: "POST /api/chat/sessions", redact: true });
    if (!session || (options?.requireValidResult &&
      (!sameResourceIdentity(session.agent_id, data.agent_id) ||
        (session.project_id ?? null) !== (data.project_id ?? null) ||
        (options.workspaceId !== undefined && !sameResourceIdentity(session.workspace_id, options.workspaceId))))) {
      const identity = parseWithFallback<z.infer<typeof ChatSessionWriteIdentitySchema> | null>(raw, ChatSessionWriteIdentitySchema, null,
        { endpoint: "POST /api/chat/sessions identity", redact: true });
      throw new WriteResponseUnconfirmedError(identity && sameResourceIdentity(identity.agent_id, data.agent_id) &&
        (options?.workspaceId === undefined || sameResourceIdentity(identity.workspace_id, options.workspaceId)) ? identity.id : undefined);
    }
    return session;
  }

  async deleteChatSession(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/chat/sessions/${id}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  // Refresh the quick-action suggestions for a session's latest assistant turn.
  // Fire-and-forget: the server enqueues a background regeneration pass and the
  // refreshed pills arrive over the chat:quick_actions realtime event, so the
  // caller anchors its pending placeholder on the turn it already knows rather
  // than on this response.
  // Refresh the quick actions for the given assistant turn. Sends the message
  // id the caller is refreshing so the server can atomically confirm it is still
  // the session's latest turn (409 otherwise) — that keeps the client's pending
  // marker aligned with the turn chat:quick_actions will resolve, with no
  // response reconciliation needed even under a WS-before-HTTP race (MUL-5149).
  async regenerateChatQuickActions(
    sessionId: string,
    messageId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<void> {
    await this.fetch(`/api/chat/sessions/${sessionId}/quick-actions/regenerate`, {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ message_id: messageId }),
    });
  }

  async updateChatSession(
    id: string,
    data: { title: string } | { project_id: string | null },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ChatSession> {
    return this.fetch(`/api/chat/sessions/${id}`, {
      ...workspaceRequestInit(options),
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async setChatSessionPinned(
    id: string,
    pinned: boolean,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ChatSession> {
    return this.fetch(`/api/chat/sessions/${id}/pin`, {
      ...workspaceRequestInit(options),
      method: "PATCH",
      body: JSON.stringify({ pinned }),
    });
  }

  async setChatSessionArchived(
    id: string,
    archived: boolean,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ChatSession> {
    return this.fetch(`/api/chat/sessions/${id}/archive`, {
      ...workspaceRequestInit(options),
      method: "PATCH",
      body: JSON.stringify({ archived }),
    });
  }

  async snoozeChatSession(
    id: string,
    data: { snoozed_until: string; note?: string },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ChatSession> {
    const raw: unknown = await this.fetch(`/api/chat/sessions/${id}/snooze`, {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, ChatSessionSchema, EMPTY_CHAT_SESSION, {
      endpoint: "POST /api/chat/sessions/:id/snooze",
    });
  }

  async unsnoozeChatSession(
    id: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ChatSession> {
    const raw: unknown = await this.fetch(`/api/chat/sessions/${id}/unsnooze`, {
      ...workspaceRequestInit(options),
      method: "POST",
    });
    return parseWithFallback(raw, ChatSessionSchema, EMPTY_CHAT_SESSION, {
      endpoint: "POST /api/chat/sessions/:id/unsnooze",
    });
  }

  // Quick-agent bar: per-user pinned agents.
  async listChatPinnedAgents(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ChatPinnedAgent[]> {
    return this.fetch("/api/chat/pinned-agents", workspaceRequestInit(options));
  }

  async pinChatAgent(agentId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ChatPinnedAgent> {
    return this.fetch("/api/chat/pinned-agents", {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ agent_id: agentId }),
    });
  }

  async unpinChatAgent(agentId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/chat/pinned-agents/${agentId}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  async listChatMessages(sessionId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ChatMessage[]> {
    const raw: unknown = await this.fetch(`/api/chat/sessions/${sessionId}/messages`, workspaceRequestInit(options));
    return parseWithFallback(raw, ChatMessageListSchema, EMPTY_CHAT_MESSAGE_LIST, {
      endpoint: "GET /api/chat/sessions/:id/messages",
    });
  }

  async listChatMessagesPage(
    sessionId: string,
    params: { before?: { created_at: string; id: string } | null; limit?: number } = {},
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ChatMessagesPage> {
    const limit = params.limit ?? 50;
    const query = new URLSearchParams({ limit: String(limit) });
    if (params.before) {
      query.set("before_created_at", params.before.created_at);
      query.set("before_id", params.before.id);
    }
    try {
      const raw: unknown = await this.fetch(
        `/api/chat/sessions/${sessionId}/messages/page?${query.toString()}`,
        workspaceRequestInit(options),
      );
      return parseWithFallback(
        raw,
        ChatMessagesPageSchema,
        { messages: [], limit, has_more: false, next_cursor: null },
        {
          endpoint: "GET /api/chat/sessions/:id/messages/page",
        },
      );
    } catch (err) {
      // Deployment-order compatibility: a backend deployed before this endpoint
      // existed returns 404 for the unknown route. Fall back to the legacy
      // full-list endpoint so chat never white-screens regardless of whether
      // the server or the client deploys first. Only the initial (cursorless)
      // page falls back — the legacy endpoint returns every message at once, so
      // the fallback page reports has_more: false and there is no follow-up
      // request to translate. A 404 on a cursor request is an unexpected state
      // and propagates instead of duplicating the whole list.
      if (err instanceof ApiError && err.status === 404 && !params.before) {
        const messages = await this.listChatMessages(sessionId, options);
        return { messages, limit, has_more: false, next_cursor: null };
      }
      throw err;
    }
  }

  async sendChatMessage(
    sessionId: string,
    content: string,
    attachmentIds?: string[],
    options?: ConfirmedWriteRequestOptions,
  ): Promise<SendChatMessageResponse> {
    this.assertCapturedSession(options?.sessionScope);
    const scope = this.getSessionScope();
    const body: {
      content: string;
      attachment_ids?: string[];
    } = { content };
    if (attachmentIds && attachmentIds.length > 0) {
      body.attachment_ids = attachmentIds;
    }
    const raw = await this.fetch<unknown>(`/api/chat/sessions/${sessionId}/messages`, {
      ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(body),
    });
    if (options?.requireValidResult) this.assertCapturedSession(scope);
    const response = parseWithFallback<SendChatMessageResponse | null>(
      raw,
      options?.requireValidResult ? ConfirmedChatSendSchema : SendChatMessageResponseSchema,
      null,
      { endpoint: "POST /api/chat/sessions/:id/messages", redact: true },
    );
    if (!response) {
      if (options?.requireValidResult) {
        const identity = parseWithFallback<z.infer<typeof ChatSendIdentitySchema> | null>(raw, ChatSendIdentitySchema, null,
          { endpoint: "POST /api/chat/sessions/:id/messages identity", redact: true });
        throw new WriteResponseUnconfirmedError(identity?.message_id, identity?.task_id);
      }
      throw new Error("invalid send chat message response");
    }
    return response;
  }

  async startMikaOnboarding(
    sessionId: string,
    data: {
      language: "en" | "zh";
    },
    workspaceSlug?: string,
  ): Promise<StartMikaOnboardingResponse> {
    const raw = await this.fetch<unknown>(`/api/chat/sessions/${sessionId}/onboarding`, {
      method: "POST",
      headers: workspaceHeader(workspaceSlug),
      body: JSON.stringify(data),
    });
    return parseWithFallback(
      raw,
      StartMikaOnboardingResponseSchema,
      { started: false },
      { endpoint: "POST /api/chat/sessions/:id/onboarding" },
    );
  }

  async getPendingChatTask(sessionId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ChatPendingTask> {
    const raw = await this.fetch<unknown>(`/api/chat/sessions/${sessionId}/pending-task`, workspaceRequestInit(options));
    return parseWithFallback(raw, ChatPendingTaskSchema, EMPTY_CHAT_PENDING_TASK, {
      endpoint: "GET /api/chat/sessions/:id/pending-task",
    });
  }

  async prioritizeQueuedChatTask(
    sessionId: string,
    taskId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<PrioritizeQueuedChatTaskResponse> {
    const raw = await this.fetch<unknown>(
      `/api/chat/sessions/${sessionId}/queued-tasks/${taskId}/prioritize`,
      { ...workspaceRequestInit(options), method: "POST" },
    );
    return parseWithFallback(
      raw,
      PrioritizeQueuedChatTaskResponseSchema,
      EMPTY_PRIORITIZE_QUEUED_CHAT_TASK_RESPONSE,
      { endpoint: "POST /api/chat/sessions/:id/queued-tasks/:taskId/prioritize" },
    );
  }

  async clearQueuedChatTasks(sessionId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/chat/sessions/${sessionId}/queued-tasks`, {
      ...workspaceRequestInit(options),
      method: "DELETE",
    });
  }

  /**
   * Pending deferred-cancellation draft restores for a session (#5219).
   * A 404 means the backend predates the endpoint — treat as "nothing
   * pending" so older servers never error the composer.
   */
  async listChatDraftRestores(sessionId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ChatDraftRestoresResponse> {
    let raw: unknown;
    try {
      raw = await this.fetch<unknown>(`/api/chat/sessions/${sessionId}/draft-restores`, workspaceRequestInit(options));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return { restores: [] };
      }
      throw err;
    }
    return parseWithFallback(raw, ChatDraftRestoresResponseSchema, EMPTY_CHAT_DRAFT_RESTORES, {
      endpoint: "GET /api/chat/sessions/{id}/draft-restores",
    });
  }

  /** Idempotent consume — deleting an already-consumed restore is a 204 no-op. */
  async consumeChatDraftRestore(sessionId: string, restoreId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/chat/sessions/${sessionId}/draft-restores/${restoreId}`, {
      ...workspaceRequestInit(options),
      method: "DELETE",
    });
  }

  async listPendingChatTasks(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<PendingChatTasksResponse> {
    return this.fetch(`/api/chat/pending-tasks`, workspaceRequestInit(options));
  }

  async hasAnyPendingChatTasks(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<HasPendingChatTasksResponse> {
    return this.fetch(`/api/chat/pending-tasks/has-any`, workspaceRequestInit(options));
  }

  async markChatSessionRead(sessionId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/chat/sessions/${sessionId}/read`, { ...workspaceRequestInit(options), method: "POST" });
  }

  // Advertises the durable draft-restore capability (#5219). The server only
  // defers the empty-transcript judgment — and therefore only withholds the
  // synchronous restore from the response — for clients that send this; without
  // it we would be treated as a pre-#5219 client and get the legacy behaviour.
  async cancelTaskById(
    taskId: string,
    options?: { queuedAction?: "edit" | "remove"; sessionId?: string; workspaceId?: string; signal?: AbortSignal },
  ): Promise<CancelTaskResponse> {
    const params = new URLSearchParams();
    if (options?.queuedAction) {
      if (!options.sessionId) throw new Error("sessionId is required for queued-only cancellation");
      params.set("expected_status", "queued");
      params.set("chat_session_id", options.sessionId);
      params.set("queue_action", options.queuedAction);
    }
    const query = params.size > 0 ? `?${params}` : "";
    const wsInit = workspaceRequestInit(options);
    const raw = await this.fetch<unknown>(`/api/tasks/${taskId}/cancel${query}`, {
      ...wsInit,
      method: "POST",
      headers: { ...wsInit.headers, "X-Client-Capabilities": CHAT_DRAFT_RESTORE_CAPABILITY },
    });
    return parseWithFallback(raw, CancelTaskResponseSchema, EMPTY_CANCEL_TASK_RESPONSE, {
      endpoint: "POST /api/tasks/{taskId}/cancel",
    });
  }

  async listAttachments(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Attachment[]> {
    return this.fetch(`/api/issues/${issueId}/attachments`, workspaceRequestInit(options));
  }

  // Fetches a fresh attachment metadata record. The server re-signs
  // `download_url` on every call (30 min expiry), so the click-time
  // download flow uses this endpoint to avoid handing the user a stale
  // signed URL cached in TanStack Query.
  async getAttachment(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Attachment> {
    const raw = await this.fetch<unknown>(`/api/attachments/${id}`, workspaceRequestInit(options));
    return parseWithFallback(raw, AttachmentResponseSchema, EMPTY_ATTACHMENT, {
      endpoint: "GET /api/attachments/{id}",
    });
  }

  async deleteAttachment(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/attachments/${id}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  // Fetches the raw bytes of a text-previewable attachment.
  //
  // The endpoint sidesteps CloudFront CORS (not configured on the CDN) and
  // bypasses Content-Disposition: attachment for the `text/*` family, both
  // of which would otherwise prevent the renderer from getting the body.
  // The server always replies with `text/plain; charset=utf-8` for safety;
  // the original MIME ships back in the `X-Original-Content-Type` header so
  // the preview dispatcher can choose between markdown / html / plain code.
  //
  // Routes through `fetchRaw` so it inherits the standard auth headers,
  // 401 → handleUnauthorized recovery, request-id logging, and ApiError
  // shape. 413 / 415 are translated to typed `Preview*Error` instances so
  // the modal can render specific fallbacks instead of generic failure.
  async getAttachmentTextContent(
    id: string,
    options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{ text: string; originalContentType: string }> {
    let res: Response;
    try {
      res = await this.fetchRaw(`/api/attachments/${id}/content`, workspaceRequestInit(options));
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 413) throw new PreviewTooLargeError();
        if (err.status === 415) throw new PreviewUnsupportedError();
      }
      throw err;
    }
    return {
      text: await res.text(),
      originalContentType: res.headers.get("X-Original-Content-Type") ?? "",
    };
  }

  // Fetches the raw bytes of an attachment through the unified download
  // endpoint.
  //
  // This is the last-resort inline-media path for deployments where the
  // server has no natively-loadable URL to offer. `GET /api/attachments/{id}`
  // only upgrades `download_url` to a signed storage URL under CloudFront
  // signing or presign mode; in **proxy** mode (self-hosted MinIO or any
  // storage endpoint on an internal host, which the default `auto` mode
  // classifies as proxy) it returns the auth-gated API path again. Clients
  // that cannot ride the session cookie on a native `<img>` resource fetch —
  // Desktop's file:// renderer, the mobile webview, split-origin web — get
  // the bytes here and render them from an object URL instead.
  //
  // Routes through `fetchRaw` so it inherits the standard auth headers,
  // 401 → handleUnauthorized recovery, request-id logging and ApiError shape.
  // Callers must only reach for this once the metadata refresh has shown
  // there is no signed URL: in the other modes the endpoint 302s to storage,
  // where CORS is not configured for a JS fetch.
  async getAttachmentBlob(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Blob> {
    const res = await this.fetchRaw(`/api/attachments/${id}/download`, workspaceRequestInit(options));
    return res.blob();
  }

  private async iterationRequest<T extends { workspace_id: string }>(wsId: string, path: string, schema: z.ZodType<T>, options?: { signal?: AbortSignal; method?: string; body?: unknown }) {
    const raw = await this.fetch<unknown>(`/api/workspaces/${encodeURIComponent(wsId)}/${path}`, {
      ...workspaceRequestInit({ workspaceId: wsId, signal: options?.signal }),
      ...(options?.method ? { method: options.method } : {}),
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    const parsed = parseIteration(raw, schema, wsId);
    const body = options?.body;
    if (body && typeof body === "object" && "request_id" in body && "request_id" in parsed && parsed.request_id !== body.request_id) throw new Error("Invalid iteration receipt identity");
    if (path.startsWith("iteration-operations/") && "request_id" in parsed && parsed.request_id !== decodeURIComponent(path.slice("iteration-operations/".length))) throw new Error("Invalid iteration receipt identity");
    if (path.startsWith("iterations/")) {
      const expectedId = decodeURIComponent(path.split(/[/?]/)[1] ?? "");
      const identity = z.object({ iteration_id: z.string().optional(), iteration: z.object({ id: z.string() }).optional() }).parse(parsed);
      if ((identity.iteration_id && identity.iteration_id !== expectedId) || (identity.iteration && identity.iteration.id !== expectedId)) throw new Error("Invalid iteration resource identity");
    }
    return parsed;
  }
  async getIterationCapabilities(wsId: string, options?: { signal?: AbortSignal }) {
    try { return await this.iterationRequest(wsId, "iteration-capabilities", IterationCapabilitiesSchema, options); }
    catch (error) {
      if (isIterationAccessDenied(error) || !(error instanceof ApiError) || error.status !== 404) throw error;
      const raw = await this.fetch<unknown>(`/api/workspaces/${encodeURIComponent(wsId)}`, workspaceRequestInit({ workspaceId: wsId, signal: options?.signal }));
      const workspace = parseWithFallback<{ id: string } | null>(raw, z.object({ id: z.string().uuid() }), null, { endpoint: "iteration-capabilities workspace" });
      if (!workspace || workspace.id !== wsId) throw new Error("Workspace access could not be confirmed");
      return null;
    }
  }
  getIterationSettings(wsId: string, options?: { signal?: AbortSignal }) { return this.iterationRequest(wsId, "iteration-settings", IterationSettingsSchema, options); }
  enableIterations(wsId: string, body: { request_id: string; expected_revision: number; confirmed_timezone: string }) { return this.iterationRequest(wsId, "iteration-settings/enable", IterationWriteResultSchema, { method: "POST", body }); }
  listIterations(wsId: string, params: Record<string, string> = {}, options?: { signal?: AbortSignal }) { return this.iterationRequest(wsId, `iterations?${new URLSearchParams(params)}`, IterationListSchema, options); }
  getIteration(wsId: string, id: string, options?: { signal?: AbortSignal }) { return this.iterationRequest(wsId, `iterations/${encodeURIComponent(id)}`, IterationDetailSchema, options); }
  getIterationIssues(wsId: string, id: string, params: Record<string, string> = {}, options?: { signal?: AbortSignal }) { return this.iterationRequest(wsId, `iterations/${encodeURIComponent(id)}/issues?${new URLSearchParams(params)}`, IterationIssuesSchema, options); }
  getIterationEvents(wsId: string, id: string, params: Record<string, string> = {}, options?: { signal?: AbortSignal }) { return this.iterationRequest(wsId, `iterations/${encodeURIComponent(id)}/events?${new URLSearchParams(params)}`, IterationEventsSchema, options); }
  createIteration(wsId: string, body: IterationCreateInput) { return this.iterationRequest(wsId, "iterations", IterationWriteResultSchema, { method: "POST", body }); }
  updateIteration(wsId: string, id: string, body: { request_id: string; expected_revision: number; fields: Partial<Omit<IterationCreateInput, "request_id" | "confirmed_timezone">>; reason: string }) { return this.iterationRequest(wsId, `iterations/${encodeURIComponent(id)}`, IterationWriteResultSchema, { method: "PUT", body }); }
  previewIteration(wsId: string, body: IterationDraft) { return this.iterationRequest(wsId, "iteration-previews", IterationPreviewSchema, { method: "POST", body }); }
  applyIterationOperation(wsId: string, body: IterationWriteInput) { return this.iterationRequest(wsId, "iteration-operations", IterationWriteResultSchema, { method: "POST", body }); }
  getIterationOperation(wsId: string, requestId: string) { return this.iterationRequest(wsId, `iteration-operations/${encodeURIComponent(requestId)}`, IterationWriteResultSchema); }

  // Project management responses retain strict identity and completeness.
  private async projectP1<T>(wsId: string, projectId: string, suffix: string, schema: z.ZodType<T>,
    options?: { signal?: AbortSignal; method?: string; body?: unknown }) {
    const raw = await this.fetch<unknown>(`/api/projects/${encodeURIComponent(projectId)}${suffix}`, {
      ...workspaceRequestInit({ workspaceId: wsId, signal: options?.signal }),
      ...(options?.method ? { method: options.method } : {}),
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    return parseProjectP1(raw, schema, wsId, projectId);
  }

  async getProjectCapabilities(wsId: string, options?: { signal?: AbortSignal }) {
    try {
      const raw = await this.fetch<unknown>(`/api/workspaces/${encodeURIComponent(wsId)}/project-capabilities`,
        workspaceRequestInit({ workspaceId: wsId, signal: options?.signal }));
      return parseProjectP1(raw, ProjectCapabilitiesSchema, wsId);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      // A missing workspace must never look like an older server capability.
      const workspace = await this.fetch<unknown>(`/api/workspaces/${encodeURIComponent(wsId)}`,
        workspaceRequestInit({ workspaceId: wsId, signal: options?.signal }));
      const parsed = parseWithFallback<Workspace | null>(workspace, z.object({ id: z.string().uuid() }).loose(), null, { endpoint: "project-capabilities workspace" });
      if (!parsed || parsed.id !== wsId) throw new Error("Workspace access could not be confirmed");
      return null;
    }
  }
  async getProjectPlanningTimezone(wsId: string, options?: { signal?: AbortSignal }) {
    const raw = await this.fetch<unknown>(`/api/workspaces/${encodeURIComponent(wsId)}/planning-timezone`, workspaceRequestInit({ workspaceId: wsId, signal: options?.signal }));
    return parseProjectP1(raw, ProjectPlanningTimezoneSchema, wsId);
  }
  async updateProjectPlanningTimezone(wsId: string, planningTimezone: string | null) {
    const raw = await this.fetch<unknown>(`/api/workspaces/${encodeURIComponent(wsId)}/planning-timezone`, {
      ...workspaceRequestInit({ workspaceId: wsId }), method: "PUT", body: JSON.stringify({ planning_timezone: planningTimezone }),
    });
    return parseProjectP1(raw, ProjectPlanningTimezoneSchema, wsId);
  }
  getProjectOverview(wsId: string, id: string, options?: { signal?: AbortSignal }) {
    return this.projectP1(wsId, id, "/overview", ProjectOverviewSchema, options);
  }
  getProjectRiskIssues(wsId: string, id: string, params: { signal: ProjectRiskSignal; cursor?: string; version?: string; limit?: number }, options?: { signal?: AbortSignal }) {
    const search = new URLSearchParams({ signal: params.signal });
    if (params.cursor) search.set("cursor", params.cursor);
    if (params.version) search.set("snapshot_version", params.version);
    if (params.limit) search.set("limit", String(params.limit));
    return this.projectP1(wsId, id, `/health/issues?${search}`, ProjectRiskPageSchema, options);
  }
  listProjectUpdates(wsId: string, id: string, cursor?: string, options?: { signal?: AbortSignal }) {
    return this.projectP1(wsId, id, `/updates${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, ProjectUpdatesPageSchema, options);
  }
  listProjectUpdateRevisions(wsId: string, id: string, updateId: string, cursor?: string, options?: { signal?: AbortSignal }) {
    return this.projectP1(wsId, id, `/updates/${encodeURIComponent(updateId)}/revisions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, ProjectUpdateRevisionsPageSchema, options);
  }
  previewProjectUpdate(wsId: string, id: string, draft: ProjectUpdateDraft) {
    return this.projectP1(wsId, id, "/updates/preview", ProjectUpdatePreviewSchema, { method: "POST", body: draft });
  }
  createProjectUpdate(wsId: string, id: string, input: ProjectUpdateWriteInput) {
    return this.projectP1(wsId, id, "/updates", ProjectUpdateWriteResultSchema, { method: "POST", body: input });
  }
  correctProjectUpdate(wsId: string, id: string, updateId: string, input: ProjectUpdateWriteInput) {
    return this.projectP1(wsId, id, `/updates/${encodeURIComponent(updateId)}`, ProjectUpdateWriteResultSchema, { method: "PUT", body: input });
  }
  async getProjectExecutionEvidence(wsId: string, id: string, updateId: string, revision: number, taskId: string, options?: { signal?: AbortSignal }) {
    const result = await this.projectP1(wsId, id, `/updates/${encodeURIComponent(updateId)}/revisions/${revision}/executions/${encodeURIComponent(taskId)}`, ProjectExecutionEvidenceSchema, options);
    if (result.update_id !== updateId || result.revision !== revision || result.task.id !== taskId) throw new Error("Execution evidence identity mismatch");
    return result;
  }
  getProjectDeleteImpact(wsId: string, id: string, options?: { signal?: AbortSignal }) {
    return this.projectP1(wsId, id, "/delete-impact", ProjectDeleteImpactSchema, options);
  }

  // Projects
  private parseProjectResponse(raw: unknown, endpoint: string, workspaceId?: string, id?: string): Project {
    const project = parseWithFallback<Project | null>(raw, ProjectSchema, null, { endpoint });
    if (!project || (workspaceId !== undefined && !sameResourceIdentity(project.workspace_id, workspaceId)) ||
      (id !== undefined && !sameResourceIdentity(project.id, id))) {
      throw new Error(`${endpoint} returned an invalid project response`);
    }
    return project;
  }

  async listProjects(
    params?: { status?: string },
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ListProjectsResponse> {
    const search = new URLSearchParams();
    if (params?.status) search.set("status", params.status);
    const raw = await this.fetch<unknown>(`/api/projects?${search}`, workspaceRequestInit(options));
    const result = parseWithFallback<ListProjectsResponse>(raw, ListProjectsResponseSchema, { projects: [], total: 0 }, {
      endpoint: "GET /api/projects",
    });
    if (options?.workspaceId && result.projects.some((project) => !sameResourceIdentity(project.workspace_id, options.workspaceId!))) {
      throw new Error("GET /api/projects returned a different workspace");
    }
    return result;
  }

  async getProject(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Project> {
    const raw = await this.fetch<unknown>(`/api/projects/${encodeURIComponent(id)}`, workspaceRequestInit(options));
    return this.parseProjectResponse(raw, "GET /api/projects/:id", options?.workspaceId, id);
  }

  async createProject(data: CreateProjectRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Project> {
    const raw = await this.fetch<unknown>("/api/projects", {
      ...workspaceRequestInit(options), method: "POST", body: JSON.stringify(data),
    });
    return this.parseProjectResponse(raw, "POST /api/projects", options?.workspaceId);
  }

  async updateProject(id: string, data: UpdateProjectRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Project> {
    const raw = await this.fetch<unknown>(`/api/projects/${encodeURIComponent(id)}`, {
      ...workspaceRequestInit(options), method: "PUT", body: JSON.stringify(data),
    });
    return this.parseProjectResponse(raw, "PUT /api/projects/:id", options?.workspaceId, id);
  }

  async configureProjectSquad(
    id: string,
    data: ConfigureProjectSquadRequest,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<Project> {
    const raw = await this.fetch<unknown>(`/api/projects/${encodeURIComponent(id)}/execution-squad`, {
      ...workspaceRequestInit(options), method: "PUT", body: JSON.stringify(data),
    });
    return this.parseProjectResponse(raw, "PUT /api/projects/:id/execution-squad", options?.workspaceId, id);
  }

  async configureProjectSquads(
    id: string,
    squads: ConfigureProjectSquadRequest[],
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<Project> {
    const raw = await this.fetch<unknown>(`/api/projects/${encodeURIComponent(id)}/execution-squads`, {
      ...workspaceRequestInit(options), method: "PUT", body: JSON.stringify({ squads }),
    });
    return this.parseProjectResponse(raw, "PUT /api/projects/:id/execution-squads", options?.workspaceId, id);
  }

  async deleteProject(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/projects/${encodeURIComponent(id)}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  // Project resources
  async listProjectResources(
    projectId: string,
    options?: { workspaceId?: string; signal?: AbortSignal },
  ): Promise<ListProjectResourcesResponse> {
    const raw = await this.fetch<unknown>(`/api/projects/${encodeURIComponent(projectId)}/resources`, workspaceRequestInit(options));
    const result = parseWithFallback<ListProjectResourcesResponse | null>(raw, ListProjectResourcesResponseSchema, null, {
      endpoint: "GET /api/projects/:id/resources",
    });
    if (!result || result.resources.some((resource) =>
      !sameResourceIdentity(resource.project_id, projectId) ||
      (options?.workspaceId !== undefined && !sameResourceIdentity(resource.workspace_id, options.workspaceId)))) {
      throw new Error("GET /api/projects/:id/resources returned an invalid resource list");
    }
    return result;
  }

  async createProjectResource(
    projectId: string,
    data: CreateProjectResourceRequest,
  ): Promise<ProjectResource> {
    return this.fetch(`/api/projects/${projectId}/resources`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateProjectResource(
    projectId: string,
    resourceId: string,
    data: UpdateProjectResourceRequest,
  ): Promise<ProjectResource> {
    return this.fetch(`/api/projects/${projectId}/resources/${resourceId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  async deleteProjectResource(
    projectId: string,
    resourceId: string,
  ): Promise<void> {
    await this.fetch(`/api/projects/${projectId}/resources/${resourceId}`, {
      method: "DELETE",
    });
  }

  // Labels
  async listLabels(resourceType: LabelResourceType = "issue", options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ListLabelsResponse> {
    const raw = await this.fetch<unknown>(`/api/labels?resource_type=${resourceType}`, workspaceRequestInit(options));
    return parseWithFallback(raw, ListLabelsResponseSchema, EMPTY_LIST_LABELS_RESPONSE, {
      endpoint: "GET /api/labels",
    });
  }

  async getLabel(id: string): Promise<Label> {
    const raw = await this.fetch<unknown>(`/api/labels/${id}`);
    return parseWithFallback(raw, LabelSchema, EMPTY_LABEL, {
      endpoint: "GET /api/labels/{id}",
    });
  }

  async createLabel(data: CreateLabelRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Label> {
    const raw = await this.fetch<unknown>(`/api/labels`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, LabelSchema, EMPTY_LABEL, {
      endpoint: "POST /api/labels",
    });
  }

  async updateLabel(id: string, data: UpdateLabelRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Label> {
    const raw = await this.fetch<unknown>(`/api/labels/${id}`, { ...workspaceRequestInit(options),
      method: "PUT",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, LabelSchema, EMPTY_LABEL, {
      endpoint: "PUT /api/labels/{id}",
    });
  }

  async deleteLabel(id: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/labels/${id}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  // Issue status catalog (MUL-6243). Reads are open to any workspace member;
  // the mutations below are owner/admin only and return 403 otherwise.
  async listIssueStatuses(includeArchived = false, options?: { workspaceId: string; signal?: AbortSignal }): Promise<ListIssueStatusesResponse> {
    const query = includeArchived ? "?include_archived=true" : "";
    const raw = await this.fetch<unknown>(`/api/issue-statuses${query}`, workspaceRequestInit(options));
    return parseWithFallback(raw, ListIssueStatusesResponseSchema, EMPTY_LIST_ISSUE_STATUSES_RESPONSE, {
      endpoint: "GET /api/issue-statuses",
    });
  }

  async createIssueStatus(data: CreateIssueStatusRequest): Promise<IssueStatusEntry> {
    const raw = await this.fetch<unknown>(`/api/issue-statuses`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, IssueStatusEntrySchema, EMPTY_ISSUE_STATUS_ENTRY, {
      endpoint: "POST /api/issue-statuses",
    });
  }

  async updateIssueStatus(id: string, data: UpdateIssueStatusRequest): Promise<IssueStatusEntry> {
    const raw = await this.fetch<unknown>(`/api/issue-statuses/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, IssueStatusEntrySchema, EMPTY_ISSUE_STATUS_ENTRY, {
      endpoint: "PATCH /api/issue-statuses/{id}",
    });
  }

  /**
   * Rewrites one category's custom-status order in a single server-side
   * statement. Not expressible as a sequence of `updateIssueStatus` calls: a
   * row rejected mid-sequence would leave the earlier rows already reordered
   * while the caller sees a failure. (MUL-6243)
   */
  async reorderIssueStatuses(
    category: IssueStatusCategory,
    ids: string[],
  ): Promise<ListIssueStatusesResponse> {
    const raw = await this.fetch<unknown>(`/api/issue-statuses/reorder`, {
      method: "PATCH",
      body: JSON.stringify({ category, ids }),
    });
    return parseWithFallback(raw, ListIssueStatusesResponseSchema, EMPTY_LIST_ISSUE_STATUSES_RESPONSE, {
      endpoint: "PATCH /api/issue-statuses/reorder",
    });
  }

  /**
   * Archives a custom status, retiring it from future use. Issues already on it
   * keep it and keep behaving as their category prescribes; only new
   * assignments are refused. Built-in statuses return 403.
   */
  async archiveIssueStatus(id: string): Promise<IssueStatusEntry> {
    const raw = await this.fetch<unknown>(`/api/issue-statuses/${id}`, { method: "DELETE" });
    return parseWithFallback(raw, IssueStatusEntrySchema, EMPTY_ISSUE_STATUS_ENTRY, {
      endpoint: "DELETE /api/issue-statuses/{id}",
    });
  }

  // Custom issue properties
  async listProperties(includeArchived = false, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<ListPropertiesResponse> {
    const suffix = includeArchived ? "?include_archived=true" : "";
    let raw: unknown;
    try {
      raw = await this.fetch<unknown>(`/api/properties${suffix}`, workspaceRequestInit(options));
    } catch (error) {
      // A backend predating custom properties 404s here (e.g. after a
      // server-only rollback). Treat it as an empty catalog: the property
      // UI sections disappear and the active-catalog reconciliation strips
      // persisted property sorts/filters, so no property params ever reach
      // the old server. Other errors keep normal query-error semantics.
      if (error instanceof Error && "status" in error && (error as { status?: number }).status === 404) {
        return EMPTY_LIST_PROPERTIES_RESPONSE;
      }
      throw error;
    }
    return parseWithFallback(raw, ListPropertiesResponseSchema, EMPTY_LIST_PROPERTIES_RESPONSE, {
      endpoint: "GET /api/properties",
    });
  }

  /**
   * Quick actions catalog — one projection for every caller.
   *
   * The server hides nothing beyond `private` ownership; whether the caller
   * may RUN an action is answered by runQuickAction, not here. There is
   * deliberately no "runnable only" mode: filtering the sidebar by permission
   * made two people looking at one issue see different sidebars with no
   * explanation.
   *
   * A backend predating quick actions 404s here; treat that as an empty
   * catalog so the sidebar section and settings tab simply do not render.
   */
  async listQuickActions(opts?: { includeArchived?: boolean; workspaceId?: string; signal?: AbortSignal }): Promise<ListQuickActionsResponse> {
    const suffix = opts?.includeArchived === true ? "?include_archived=true" : "";
    let raw: unknown;
    try {
      raw = await this.fetch<unknown>(`/api/quick-actions${suffix}`, workspaceRequestInit(opts));
    } catch (error) {
      if (error instanceof Error && "status" in error && (error as { status?: number }).status === 404) {
        return EMPTY_LIST_QUICK_ACTIONS_RESPONSE;
      }
      throw error;
    }
    return parseWithFallback(raw, ListQuickActionsResponseSchema, EMPTY_LIST_QUICK_ACTIONS_RESPONSE, {
      endpoint: "GET /api/quick-actions",
    });
  }

  async createQuickAction(data: CreateQuickActionRequest): Promise<QuickAction> {
    const raw = await this.fetch<unknown>(`/api/quick-actions`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, QuickActionSchema, EMPTY_QUICK_ACTION, {
      endpoint: "POST /api/quick-actions",
    });
  }

  async updateQuickAction(id: string, data: UpdateQuickActionRequest): Promise<QuickAction> {
    const raw = await this.fetch<unknown>(`/api/quick-actions/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, QuickActionSchema, EMPTY_QUICK_ACTION, {
      endpoint: "PATCH /api/quick-actions/{id}",
    });
  }

  async deleteQuickAction(id: string): Promise<void> {
    await this.fetch<void>(`/api/quick-actions/${id}`, { method: "DELETE" });
  }

  /**
   * Run a quick action against one issue. The response is a Comment carrying
   * `trigger_outcomes` — the same shape POST /comments returns — so callers
   * reuse one result handler and inherit `queued` / `coalesced` / `deferred` /
   * `blocked` instead of a parallel vocabulary that would drift.
   */
  async runQuickAction(issueId: string, quickActionId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Comment> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/quick-actions/${quickActionId}/run`, { ...workspaceRequestInit(options),
      method: "POST",
    });
    return parseWithFallback(raw, CommentSchema, EMPTY_COMMENT, {
      endpoint: "POST /api/issues/{id}/quick-actions/{quickActionId}/run",
    });
  }

  /**
   * What a quick action WOULD post, without posting it. Backs the composer
   * hand-off (⌥-click and the `/` menu) so the user can edit before sending.
   * Returns "" when the response cannot be read — callers must treat an empty
   * string as "insert nothing" rather than clearing the composer.
   */
  async renderQuickAction(issueId: string, quickActionId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<string> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/quick-actions/${quickActionId}/render`, { ...workspaceRequestInit(options),
      method: "POST",
    });
    const parsed = parseWithFallback(raw, QuickActionRenderSchema, { content: "" }, {
      endpoint: "POST /api/issues/{id}/quick-actions/{quickActionId}/render",
    });
    return parsed.content;
  }

  async createProperty(data: CreatePropertyRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueProperty> {
    const raw = await this.fetch<unknown>(`/api/properties`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, IssuePropertySchema, EMPTY_ISSUE_PROPERTY, {
      endpoint: "POST /api/properties",
    });
  }

  async updateProperty(id: string, data: UpdatePropertyRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueProperty> {
    const raw = await this.fetch<unknown>(`/api/properties/${id}`, { ...workspaceRequestInit(options),
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, IssuePropertySchema, EMPTY_ISSUE_PROPERTY, {
      endpoint: "PATCH /api/properties/{id}",
    });
  }

  async setIssueProperty(issueId: string, propertyId: string, value: IssuePropertyValue, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssuePropertiesResponse> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/properties/${propertyId}`, { ...workspaceRequestInit(options),
      method: "PUT",
      body: JSON.stringify({ value }),
    });
    return parseWithFallback(raw, IssuePropertiesResponseSchema, EMPTY_ISSUE_PROPERTIES_RESPONSE, {
      endpoint: "PUT /api/issues/{id}/properties/{propertyId}",
    });
  }

  async unsetIssueProperty(issueId: string, propertyId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssuePropertiesResponse> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/properties/${propertyId}`, { ...workspaceRequestInit(options),
      method: "DELETE",
    });
    return parseWithFallback(raw, IssuePropertiesResponseSchema, EMPTY_ISSUE_PROPERTIES_RESPONSE, {
      endpoint: "DELETE /api/issues/{id}/properties/{propertyId}",
    });
  }

  async listLabelsForIssue(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueLabelsResponse> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/labels`, workspaceRequestInit(options));
    return parseWithFallback(raw, ResourceLabelsResponseSchema, EMPTY_RESOURCE_LABELS_RESPONSE, {
      endpoint: "GET /api/issues/{id}/labels",
    });
  }

  async attachLabel(issueId: string, labelId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueLabelsResponse> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/labels`, { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify({ label_id: labelId }),
    });
    return parseWithFallback(raw, ResourceLabelsResponseSchema, EMPTY_RESOURCE_LABELS_RESPONSE, {
      endpoint: "POST /api/issues/{id}/labels",
    });
  }

  async detachLabel(issueId: string, labelId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<IssueLabelsResponse> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/labels/${labelId}`, { ...workspaceRequestInit(options),
      method: "DELETE",
    });
    return parseWithFallback(raw, ResourceLabelsResponseSchema, EMPTY_RESOURCE_LABELS_RESPONSE, {
      endpoint: "DELETE /api/issues/{id}/labels/{labelId}",
    });
  }

  async listLabelsForResource(
    resourceType: "agent" | "skill",
    resourceId: string,
  ): Promise<ResourceLabelsResponse> {
    const raw = await this.fetch<unknown>(`/api/${resourceType === "agent" ? "agents" : "skills"}/${resourceId}/labels`);
    return parseWithFallback(raw, ResourceLabelsResponseSchema, EMPTY_RESOURCE_LABELS_RESPONSE, {
      endpoint: `GET /api/${resourceType === "agent" ? "agents" : "skills"}/{id}/labels`,
    });
  }

  async attachLabelToResource(
    resourceType: "agent" | "skill",
    resourceId: string,
    labelId: string,
  ): Promise<ResourceLabelsResponse> {
    const raw = await this.fetch<unknown>(`/api/${resourceType === "agent" ? "agents" : "skills"}/${resourceId}/labels`, {
      method: "POST",
      body: JSON.stringify({ label_id: labelId }),
    });
    return parseWithFallback(raw, ResourceLabelsResponseSchema, EMPTY_RESOURCE_LABELS_RESPONSE, {
      endpoint: `POST /api/${resourceType === "agent" ? "agents" : "skills"}/{id}/labels`,
    });
  }

  async detachLabelFromResource(
    resourceType: "agent" | "skill",
    resourceId: string,
    labelId: string,
  ): Promise<ResourceLabelsResponse> {
    const raw = await this.fetch<unknown>(`/api/${resourceType === "agent" ? "agents" : "skills"}/${resourceId}/labels/${labelId}`, {
      method: "DELETE",
    });
    return parseWithFallback(raw, ResourceLabelsResponseSchema, EMPTY_RESOURCE_LABELS_RESPONSE, {
      endpoint: `DELETE /api/${resourceType === "agent" ? "agents" : "skills"}/{id}/labels/{labelId}`,
    });
  }

  // Saved issue views (MUL-4796). Responses go through zod so installed
  // desktop builds survive backend drift; a malformed list degrades to []
  // (selector shows only built-ins) rather than blanking the page.
  async listIssueViews(params: {
    scope_type: string;
    scope_id?: string | null;
  }): Promise<IssueView[]> {
    const qs = new URLSearchParams({ scope_type: params.scope_type });
    if (params.scope_id) qs.set("scope_id", params.scope_id);
    const raw = await this.fetch<unknown>(`/api/issue-views?${qs.toString()}`);
    return parseWithFallback(raw, IssueViewListSchema, [], {
      endpoint: "GET /api/issue-views",
    });
  }

  async createIssueView(data: CreateIssueViewRequest): Promise<IssueView | null> {
    const raw = await this.fetch<unknown>("/api/issue-views", {
      method: "POST",
      body: JSON.stringify(data),
    });
    // null fallback: the create itself succeeded server-side; a response we
    // cannot parse must not crash the dialog — callers refetch the list.
    return parseWithFallback(raw, IssueViewSchema.nullable(), null, {
      endpoint: "POST /api/issue-views",
    });
  }

  async updateIssueView(
    id: string,
    data: {
      name?: string;
      visibility?: "private" | "workspace";
      scope_variant?: string | null;
      query?: Record<string, unknown>;
      display?: Record<string, unknown>;
      expected_revision: number;
    },
  ): Promise<IssueView | null> {
    const raw = await this.fetch<unknown>(`/api/issue-views/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, IssueViewSchema.nullable(), null, {
      endpoint: "PATCH /api/issue-views/{id}",
    });
  }

  async getIssueView(id: string): Promise<IssueView | null> {
    const raw = await this.fetch<unknown>(`/api/issue-views/${id}`);
    return parseWithFallback(raw, IssueViewSchema.nullable(), null, {
      endpoint: "GET /api/issue-views/{id}",
    });
  }

  async deleteIssueView(id: string): Promise<void> {
    await this.fetch(`/api/issue-views/${id}`, { method: "DELETE" });
  }

  async getIssueViewPreference(params: {
    scope_type: string;
    scope_id?: string | null;
  }): Promise<IssueViewPreference> {
    const qs = new URLSearchParams({ scope_type: params.scope_type });
    if (params.scope_id) qs.set("scope_id", params.scope_id);
    const raw = await this.fetch<unknown>(`/api/issue-view-preferences?${qs.toString()}`);
    return parseWithFallback(raw, IssueViewPreferenceSchema, EMPTY_ISSUE_VIEW_PREFERENCE, {
      endpoint: "GET /api/issue-view-preferences",
    });
  }

  async putIssueViewPreference(data: {
    scope_type: string;
    scope_id?: string | null;
    prefs: { hidden: string[]; order: string[] };
  }): Promise<IssueViewPreference> {
    const raw = await this.fetch<unknown>("/api/issue-view-preferences", {
      method: "PUT",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, IssueViewPreferenceSchema, EMPTY_ISSUE_VIEW_PREFERENCE, {
      endpoint: "PUT /api/issue-view-preferences",
    });
  }

  // Pins
  async listPins(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<PinnedItem[]> {
    // include=view is the capability opt-in: the server withholds view pins
    // from clients that don't declare support (old builds treated any
    // non-issue pin as a project pin and auto-deleted it on 404).
    return this.fetch("/api/pins?include=view", workspaceRequestInit(options));
  }

  async createPin(data: CreatePinRequest, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<PinnedItem> {
    return this.fetch("/api/pins", { ...workspaceRequestInit(options),
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async deletePin(itemType: PinnedItemType, itemId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<void> {
    await this.fetch(`/api/pins/${itemType}/${itemId}`, { ...workspaceRequestInit(options), method: "DELETE" });
  }

  async reorderPins(data: ReorderPinsRequest): Promise<void> {
    await this.fetch("/api/pins/reorder", {
      method: "PUT",
      body: JSON.stringify(data),
    });
  }

  // Squads
  async listSquads(options?: { workspaceId?: string; signal?: AbortSignal }): Promise<Squad[]> {
    const raw = await this.fetch<unknown>(`/api/squads`, workspaceRequestInit(options));
    return parseWithFallback(raw, SquadListSchema, EMPTY_SQUAD_LIST, {
      endpoint: "GET /api/squads",
    }) as Squad[];
  }

  async getSquad(id: string): Promise<Squad> {
    const raw = await this.fetch<unknown>(`/api/squads/${id}`);
    return parseWithFallback(raw, SquadSchema, EMPTY_SQUAD, {
      endpoint: "GET /api/squads/:id",
    }) as Squad;
  }

  async createSquad(data: { name: string; description?: string; leader_id: string; avatar_url?: string }): Promise<Squad> {
    const raw = await this.fetch<unknown>("/api/squads", { method: "POST", body: JSON.stringify(data) });
    return parseWithFallback(raw, SquadSchema, EMPTY_SQUAD, {
      endpoint: "POST /api/squads",
    }) as Squad;
  }

  async updateSquad(id: string, data: { name?: string; description?: string; instructions?: string; expected_instructions?: string; expected_updated_at?: string; leader_id?: string; avatar_url?: string }): Promise<Squad> {
    const raw = await this.fetch<unknown>(`/api/squads/${id}`, { method: "PUT", body: JSON.stringify(data) });
    return parseWithFallback(raw, SquadSchema, EMPTY_SQUAD, {
      endpoint: "PUT /api/squads/:id",
    }) as Squad;
  }

  async deleteSquad(id: string): Promise<void> {
    await this.fetch(`/api/squads/${id}`, { method: "DELETE" });
  }

  async listSquadMembers(squadId: string): Promise<SquadMember[]> {
    const raw = await this.fetch<unknown>(`/api/squads/${squadId}/members`);
    const members = parseWithFallback<SquadMember[] | null>(raw, SquadMemberListSchema, null, {
      endpoint: "GET /api/squads/:id/members",
    });
    // A failed roster read must remain retryable. Returning [] would make a
    // selected-squad filter silently claim that the squad has no agents.
    if (members === null) throw new Error("Unable to read squad members");
    return members;
  }

  async addSquadMember(squadId: string, data: { member_type: string; member_id: string; role?: string }): Promise<SquadMember> {
    return this.fetch(`/api/squads/${squadId}/members`, { method: "POST", body: JSON.stringify(data) });
  }

  async removeSquadMember(squadId: string, data: { member_type: string; member_id: string }): Promise<void> {
    await this.fetch(`/api/squads/${squadId}/members`, { method: "DELETE", body: JSON.stringify(data) });
  }

  async updateSquadMemberRole(squadId: string, data: { member_type: string; member_id: string; role: string }): Promise<SquadMember> {
    return this.fetch(`/api/squads/${squadId}/members/role`, { method: "PATCH", body: JSON.stringify(data) });
  }

  // Per-squad members status snapshot: one row per member with derived
  // working/idle/offline/unstable plus the issues each agent is currently
  // running. Parsed with a lenient schema so a new server-side status
  // value or extra field can't white-screen the Squad page (#2143).
  async getSquadMemberStatus(squadId: string): Promise<SquadMemberStatusListResponse> {
    const raw = await this.fetch<unknown>(`/api/squads/${squadId}/members/status`);
    return parseWithFallback(raw, SquadMemberStatusListResponseSchema, EMPTY_SQUAD_MEMBER_STATUS_LIST, {
      endpoint: "GET /api/squads/:id/members/status",
    }) as SquadMemberStatusListResponse;
  }

  // Autopilots
  async listAutopilots(params?: { status?: string }): Promise<ListAutopilotsResponse> {
    const search = new URLSearchParams();
    if (params?.status) search.set("status", params.status);
    const raw = await this.fetch<unknown>(`/api/autopilots?${search}`);
    return parseWithFallback(
      raw,
      ListAutopilotsResponseSchema,
      EMPTY_LIST_AUTOPILOTS_RESPONSE as ListAutopilotsResponse,
      { endpoint: "GET /api/autopilots" },
    );
  }

  async getAutopilot(id: string): Promise<GetAutopilotResponse> {
    return this.fetch(`/api/autopilots/${id}`);
  }

  async createAutopilot(data: CreateAutopilotRequest): Promise<Autopilot> {
    const raw = await this.fetch<unknown>("/api/autopilots", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(raw, AutopilotSchema, EMPTY_AUTOPILOT, {
      endpoint: "POST /api/autopilots",
    });
  }

  /**
   * The built-in autopilot templates a person can stand an automation up from.
   *
   * Workspace-independent — templates ship with the backend binary — so the
   * result is safe to cache for the session. `language` only selects the
   * localized title, description and category label; the prompt retains the
   * canonical Chinese template body, independently of the viewer's UI language.
   */
  async listAutopilotTemplates(language?: string): Promise<AutopilotTemplate[]> {
    const query = language ? `?language=${encodeURIComponent(language)}` : "";
    const raw = await this.fetch<unknown>(`/api/autopilots/templates${query}`);
    return parseWithFallback(
      raw,
      AutopilotTemplateListResponseSchema,
      { templates: EMPTY_AUTOPILOT_TEMPLATE_LIST },
      { endpoint: "GET /api/autopilots/templates" },
    ).templates as AutopilotTemplate[];
  }

  /**
   * Creates an ordinary autopilot and its schedule trigger from a template, in
   * one backend transaction.
   *
   * The request carries no title, prompt, cadence or execution mode: those come
   * from the template on the backend, so a client cannot claim a template's
   * provenance while supplying its own prompt. Both rows come back because the
   * automation either exists with its schedule or does not exist at all.
   */
  async createAutopilotFromTemplate(
    data: CreateAutopilotFromTemplateRequest,
  ): Promise<CreateAutopilotFromTemplateResponse> {
    const raw = await this.fetch<unknown>("/api/autopilots/from-template", {
      method: "POST",
      body: JSON.stringify(data),
    });
    return parseWithFallback(
      raw,
      CreateAutopilotFromTemplateResponseSchema,
      EMPTY_CREATE_AUTOPILOT_FROM_TEMPLATE_RESPONSE,
      { endpoint: "POST /api/autopilots/from-template" },
    );
  }

  async updateAutopilot(id: string, data: UpdateAutopilotRequest): Promise<Autopilot> {
    return this.fetch(`/api/autopilots/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async deleteAutopilot(id: string): Promise<void> {
    await this.fetch(`/api/autopilots/${id}`, { method: "DELETE" });
  }

  // Grant a workspace member explicit write access to the autopilot. Both
  // grant and revoke return the full updated collaborator list so callers can
  // refresh without a second round-trip.
  async grantAutopilotAccess(id: string, userId: string): Promise<AutopilotCollaboratorsResponse> {
    return this.fetch(`/api/autopilots/${id}/collaborators`, {
      method: "POST",
      body: JSON.stringify({ user_id: userId }),
    });
  }

  async revokeAutopilotAccess(id: string, userId: string): Promise<AutopilotCollaboratorsResponse> {
    return this.fetch(`/api/autopilots/${id}/collaborators/${userId}`, {
      method: "DELETE",
    });
  }

  async triggerAutopilot(id: string): Promise<AutopilotRun> {
    // Manual "run now" usually returns a run, including downstream admission
    // failures. Quota rejection is the exception and returns 429. The UI
    // handles both paths without presenting a false-success toast.
    const raw = await this.fetch<unknown>(`/api/autopilots/${id}/trigger`, {
      method: "POST",
      headers: { "Idempotency-Key": createSafeId() },
    });
    return parseWithFallback(raw, AutopilotRunSchema, FALLBACK_AUTOPILOT_RUN, {
      endpoint: "POST /api/autopilots/:id/trigger",
    });
  }

  async getAutopilotQuotaUsage(): Promise<AutopilotQuotaUsage> {
    const raw = await this.fetch<unknown>("/api/autopilots/usage");
    return parseWithFallback(
      raw,
      AutopilotQuotaUsageSchema,
      {
        action: "off",
        used: null,
        reserved: null,
        total: null,
        limit: null,
        reached: null,
        period_start: null,
        period_end: null,
        reset_at: null,
        blocked_counts: null,
      },
      { endpoint: "GET /api/autopilots/usage" },
    );
  }

  async listAutopilotRuns(id: string, params?: { limit?: number; offset?: number }): Promise<ListAutopilotRunsResponse> {
    const search = new URLSearchParams();
    if (params?.limit) search.set("limit", params.limit.toString());
    if (params?.offset) search.set("offset", params.offset.toString());
    return this.fetch(`/api/autopilots/${id}/runs?${search}`);
  }

  // Returns a single run including its full trigger_payload. List responses
  // omit trigger_payload to keep them small (a webhook envelope can be
  // up to 256 KiB × limit rows), so the detail view fetches via this route.
  async getAutopilotRun(autopilotId: string, runId: string): Promise<AutopilotRun> {
    return this.fetch(`/api/autopilots/${autopilotId}/runs/${runId}`);
  }

  async createAutopilotTrigger(autopilotId: string, data: CreateAutopilotTriggerRequest): Promise<AutopilotTrigger> {
    return this.fetch(`/api/autopilots/${autopilotId}/triggers`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateAutopilotTrigger(autopilotId: string, triggerId: string, data: UpdateAutopilotTriggerRequest): Promise<AutopilotTrigger> {
    return this.fetch(`/api/autopilots/${autopilotId}/triggers/${triggerId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async deleteAutopilotTrigger(autopilotId: string, triggerId: string): Promise<void> {
    await this.fetch(`/api/autopilots/${autopilotId}/triggers/${triggerId}`, { method: "DELETE" });
  }

  async cronPreview(params: { expr: string; tz: string }): Promise<CronPreviewResponse> {
    const search = new URLSearchParams();
    search.set("expr", params.expr);
    search.set("tz", params.tz);
    const raw = await this.fetch<unknown>(`/api/autopilots/cron-preview?${search}`);
    return parseWithFallback(
      raw,
      CronPreviewResponseSchema,
      UNREADABLE_CRON_PREVIEW_RESPONSE,
      { endpoint: "GET /api/autopilots/cron-preview" },
    );
  }

  async rotateAutopilotTriggerWebhookToken(
    autopilotId: string,
    triggerId: string,
  ): Promise<AutopilotTrigger> {
    return this.fetch(
      `/api/autopilots/${autopilotId}/triggers/${triggerId}/rotate-webhook-token`,
      { method: "POST" },
    );
  }

  // Webhook deliveries — list is slim (no raw_body / selected_headers /
  // response_body); detail returns the full row. Both responses are parsed
  // through a lenient schema so an unknown server-side `status` /
  // `signature_status` value degrades to a generic row instead of dropping
  // the whole list.
  async listAutopilotDeliveries(
    autopilotId: string,
    params?: { limit?: number; offset?: number },
  ): Promise<ListWebhookDeliveriesResponse> {
    const search = new URLSearchParams();
    if (params?.limit) search.set("limit", params.limit.toString());
    if (params?.offset) search.set("offset", params.offset.toString());
    const raw = await this.fetch<unknown>(
      `/api/autopilots/${autopilotId}/deliveries?${search}`,
    );
    return parseWithFallback(
      raw,
      ListWebhookDeliveriesResponseSchema,
      EMPTY_LIST_WEBHOOK_DELIVERIES_RESPONSE,
      { endpoint: "GET /api/autopilots/:id/deliveries" },
    );
  }

  async getAutopilotDelivery(
    autopilotId: string,
    deliveryId: string,
  ): Promise<WebhookDelivery> {
    const raw = await this.fetch<unknown>(
      `/api/autopilots/${autopilotId}/deliveries/${deliveryId}`,
    );
    return parseWithFallback(
      raw,
      WebhookDeliveryResponseSchema,
      { ...EMPTY_WEBHOOK_DELIVERY, id: deliveryId, autopilot_id: autopilotId },
      { endpoint: "GET /api/autopilots/:id/deliveries/:deliveryId" },
    );
  }

  // Replay creates a NEW delivery row referencing the original via
  // `replayed_from_delivery_id`. Server rejects replays of
  // signature-invalid / rejected deliveries with 400 — the UI keeps the
  // button disabled for those rows, but the server is the source of truth.
  async replayAutopilotDelivery(
    autopilotId: string,
    deliveryId: string,
  ): Promise<WebhookDelivery> {
    const raw = await this.fetch<unknown>(
      `/api/autopilots/${autopilotId}/deliveries/${deliveryId}/replay`,
      { method: "POST", headers: { "Idempotency-Key": createSafeId() } },
    );
    return parseWithFallback(
      raw,
      WebhookDeliveryResponseSchema,
      { ...EMPTY_WEBHOOK_DELIVERY, autopilot_id: autopilotId },
      { endpoint: "POST /api/autopilots/:id/deliveries/:deliveryId/replay" },
    );
  }

  // GitHub integration
  async getGitHubConnectURL(
    workspaceId: string,
    returnTo?: "github" | "repositories",
  ): Promise<GitHubConnectResponse> {
    const search = new URLSearchParams();
    if (returnTo) search.set("return_to", returnTo);
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/github/connect${suffix}`,
    );
    return parseWithFallback(
      raw,
      GitHubConnectResponseSchema,
      EMPTY_GITHUB_CONNECT_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/github/connect" },
    );
  }

  async listGitHubInstallations(workspaceId: string): Promise<ListGitHubInstallationsResponse> {
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/github/installations`,
    );
    return parseWithFallback(
      raw,
      ListGitHubInstallationsResponseSchema,
      EMPTY_LIST_GITHUB_INSTALLATIONS_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/github/installations" },
    );
  }

  async listGitHubInstallationRepositories(
    workspaceId: string,
    installationId: string,
    params: { page?: number; per_page?: number } = {},
  ): Promise<ListGitHubRepositoriesResponse> {
    const search = new URLSearchParams();
    if (params.page !== undefined) search.set("page", String(params.page));
    if (params.per_page !== undefined) search.set("per_page", String(params.per_page));
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/github/installations/${installationId}/repositories${suffix}`,
    );
    return parseWithFallback(
      raw,
      ListGitHubRepositoriesResponseSchema,
      EMPTY_LIST_GITHUB_REPOSITORIES_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/github/installations/:installationId/repositories" },
    );
  }

  async deleteGitHubInstallation(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/github/installations/${installationId}`, {
      method: "DELETE",
    });
  }

  async listIssuePullRequests(issueId: string, options?: { workspaceId?: string; signal?: AbortSignal }): Promise<{ pull_requests: GitHubPullRequest[] }> {
    const raw = await this.fetch<unknown>(`/api/issues/${issueId}/pull-requests`, workspaceRequestInit(options));
    return parseWithFallback(
      raw,
      IssuePullRequestsResponseSchema,
      EMPTY_ISSUE_PULL_REQUESTS_RESPONSE,
      { endpoint: "GET /api/issues/:id/pull-requests" },
    );
  }

  // VCS integration (Forgejo / Gitea / GitLab)
  async listVCSConnections(workspaceId: string): Promise<ListVCSConnectionsResponse> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/vcs/connections`);
    return parseWithFallback(
      raw,
      ListVCSConnectionsResponseSchema,
      EMPTY_LIST_VCS_CONNECTIONS_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/vcs/connections" },
    );
  }

  async connectVCS(
    workspaceId: string,
    body: ConnectVCSRequest,
  ): Promise<ConnectVCSResponse> {
    return this.fetch(`/api/workspaces/${workspaceId}/vcs/connections`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async deleteVCSConnection(workspaceId: string, connectionId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/vcs/connections/${connectionId}`, {
      method: "DELETE",
    });
  }

  async rotateVCSWebhook(
    workspaceId: string,
    connectionId: string,
  ): Promise<ConnectVCSResponse> {
    return this.fetch(
      `/api/workspaces/${workspaceId}/vcs/connections/${connectionId}/rotate-webhook`,
      { method: "POST" },
    );
  }

  // Lark integration
  async listLarkInstallations(workspaceId: string): Promise<ListLarkInstallationsResponse> {
    return this.fetch(`/api/workspaces/${workspaceId}/lark/installations`);
  }

  async beginLarkInstall(
    workspaceId: string,
    agentId: string,
    region: "feishu" | "lark",
  ): Promise<BeginLarkInstallResponse> {
    // The user picks the cloud explicitly in the UI ("Bind to Feishu"
    // vs "Bind to Lark"), and the backend POSTs the device-flow `begin`
    // against the corresponding accounts host (accounts.feishu.cn vs
    // accounts.larksuite.com) so the QR renders against the right
    // cloud up front. Empty / omitted region still resolves to Feishu
    // server-side (RegionOrDefault) — we surface region as a required
    // arg here so every call site is forced to make a deliberate
    // choice rather than silently defaulting to mainland.
    const search = new URLSearchParams({ agent_id: agentId, region });
    return this.fetch(`/api/workspaces/${workspaceId}/lark/install/begin?${search.toString()}`, {
      method: "POST",
    });
  }

  async getLarkInstallStatus(workspaceId: string, sessionId: string): Promise<LarkInstallStatusResponse> {
    return this.fetch(`/api/workspaces/${workspaceId}/lark/install/${sessionId}/status`);
  }

  async deleteLarkInstallation(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/lark/installations/${installationId}`, {
      method: "DELETE",
    });
  }

  async redeemLarkBindingToken(token: string): Promise<RedeemLarkBindingTokenResponse> {
    return this.fetch(`/api/lark/binding/redeem`, {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  }

  // Composio integration (MUL-3720). All routes are user-scoped (a connection
  // belongs to a user, not a workspace), so none take a workspaceId.

  /** The project's connectable Composio toolkits (those with an enabled auth
   * config). Since MUL-4009 the backend filters out non-connectable toolkits,
   * so every entry has `connectable: true`. A resolver/upstream failure is a
   * 502 rather than an empty list. */
  async listComposioToolkits(): Promise<ComposioToolkit[]> {
    return this.fetch(`/api/integrations/composio/toolkits`);
  }

  /** The caller's active Composio connections. */
  async listComposioConnections(): Promise<ComposioConnection[]> {
    return this.fetch(`/api/integrations/composio/connections`);
  }

  /** Starts a hosted Composio connect flow for a toolkit and returns the
   * redirect URL the browser should be sent to. */
  async beginComposioConnect(toolkitSlug: string): Promise<ComposioConnectInitResponse> {
    return this.fetch(`/api/integrations/composio/connect/init`, {
      method: "POST",
      body: JSON.stringify({ toolkit_slug: toolkitSlug }),
    });
  }

  /** Disconnects a Composio connection the caller owns. */
  async deleteComposioConnection(connectionId: string): Promise<void> {
    await this.fetch(`/api/integrations/composio/connections/${connectionId}`, {
      method: "DELETE",
    });
  }

  // Slack integration (MUL-3666)
  async listSlackInstallations(workspaceId: string): Promise<ListSlackInstallationsResponse> {
    return this.fetch(`/api/workspaces/${workspaceId}/slack/installations`);
  }

  // registerSlackBYO performs a bring-your-own-app install: the admin pastes the
  // bot token (xoxb-) + app-level token (xapp-) of the Slack app they created,
  // and the backend validates + persists it, returning the new installation.
  async registerSlackBYO(
    workspaceId: string,
    agentId: string,
    body: RegisterSlackBYORequest,
  ): Promise<SlackInstallation> {
    const search = new URLSearchParams({ agent_id: agentId });
    return this.fetch(`/api/workspaces/${workspaceId}/slack/install/byo?${search.toString()}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async deleteSlackInstallation(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/slack/installations/${installationId}`, {
      method: "DELETE",
    });
  }

  async redeemSlackBindingToken(token: string): Promise<RedeemSlackBindingTokenResponse> {
    return this.fetch(`/api/slack/binding/redeem`, {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  }

  // DingTalk integration
  async listDingTalkInstallations(
    workspaceId: string,
  ): Promise<ListDingTalkInstallationsResponse> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/dingtalk/installations`);
    return parseWithFallback(
      raw,
      ListDingTalkInstallationsResponseSchema,
      EMPTY_LIST_DINGTALK_INSTALLATIONS_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/dingtalk/installations" },
    );
  }

  async listDingTalkGroups(
    workspaceId: string,
    params: ListDingTalkGroupsParams = {},
  ): Promise<ListDingTalkGroupsResponse> {
    let raw: unknown;
    try {
      const search = dingTalkGroupSearch(params);
      raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/dingtalk/groups${search}`);
    } catch (error) {
      // Installed clients can be newer than the server they reconnect to. A
      // backend predating group discovery 404s this additive endpoint. The
      // first admin-only version returns 403 to members; both mean this client
      // cannot use the workspace inventory, while real failures stay visible.
      if (
        error instanceof ApiError &&
        (error.status === 404 || error.status === 403)
      ) {
        return EMPTY_LIST_DINGTALK_GROUPS_RESPONSE;
      }
      throw error;
    }
    return parseWithFallback(
      raw,
      ListDingTalkGroupsResponseSchema,
      EMPTY_LIST_DINGTALK_GROUPS_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/dingtalk/groups" },
    );
  }

  async listAgentDingTalkGroups(
    agentId: string,
    params: ListDingTalkGroupsParams = {},
  ): Promise<ListDingTalkGroupsResponse> {
    let raw: unknown;
    try {
      const search = dingTalkGroupSearch(params);
      raw = await this.fetch<unknown>(`/api/agents/${agentId}/dingtalk/groups${search}`);
    } catch (error) {
      // Keep installed clients compatible with servers that predate agent-
      // scoped group discovery. Authorization failures must remain visible.
      if (error instanceof ApiError && error.status === 404) {
        return EMPTY_LIST_DINGTALK_GROUPS_RESPONSE;
      }
      throw error;
    }
    return parseWithFallback(
      raw,
      ListDingTalkGroupsResponseSchema,
      EMPTY_LIST_DINGTALK_GROUPS_RESPONSE,
      { endpoint: "GET /api/agents/:id/dingtalk/groups" },
    );
  }

  async forgetDingTalkGroup(
    workspaceId: string,
    installationId: string,
    conversationId: string,
  ): Promise<void> {
    await this.fetch(
      `/api/workspaces/${workspaceId}/dingtalk/installations/${installationId}/groups/${encodeURIComponent(conversationId)}`,
      { method: "DELETE" },
    );
  }

  // registerDingTalkBYO performs a bring-your-own-app install: the agent owner
  // or a workspace owner/admin pastes the AppKey (client id) + AppSecret
  // (client secret) of the DingTalk Stream-mode robot they created, and the
  // backend validates + persists it, returning the new installation.
  async registerDingTalkBYO(
    workspaceId: string,
    agentId: string,
    body: RegisterDingTalkBYORequest,
  ): Promise<DingTalkInstallation> {
    const search = new URLSearchParams({ agent_id: agentId });
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/dingtalk/install/byo?${search.toString()}`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    return parseWithFallback(raw, DingTalkInstallationSchema, EMPTY_DINGTALK_INSTALLATION, {
      endpoint: "POST /api/workspaces/:id/dingtalk/install/byo",
    });
  }

  async deleteDingTalkInstallation(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/dingtalk/installations/${installationId}`, {
      method: "DELETE",
    });
  }

  async redeemDingTalkBindingToken(
    token: string,
  ): Promise<RedeemDingTalkBindingTokenResponse> {
    const raw = await this.fetch<unknown>(`/api/dingtalk/binding/redeem`, {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    return parseWithFallback(
      raw,
      RedeemDingTalkBindingTokenResponseSchema,
      EMPTY_REDEEM_DINGTALK_BINDING_TOKEN_RESPONSE,
      { endpoint: "POST /api/dingtalk/binding/redeem" },
    );
  }
  // WeCom smart-bot ("智能机器人" / aibot) integration. The bot dials a
  // WebSocket long connection to wss://openws.work.weixin.qq.com and stays
  // authenticated with (bot_id, secret); no public callback URL is required.
  // These three methods drive the Settings-page BYO Connect dialog + list +
  // disconnect only — the inbound WebSocket loop runs entirely server-side.
  async listWecomInstallations(workspaceId: string): Promise<ListWecomInstallationsResponse> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/wecom/installations`);
    return parseWithFallback(
      raw,
      ListWecomInstallationsResponseSchema,
      EMPTY_LIST_WECOM_INSTALLATIONS_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/wecom/installations" },
    );
  }

  // registerWecomBYO performs a bring-your-own-app install: the admin pastes
  // the bot id and long-connection secret from the WeCom admin console,
  // and the backend seals the secret with MULTICA_WECOM_SECRET_KEY before
  // persisting, returning the new installation.
  async registerWecomBYO(
    workspaceId: string,
    agentId: string,
    body: RegisterWecomBYORequest,
  ): Promise<WecomInstallation> {
    const search = new URLSearchParams({ agent_id: agentId });
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/wecom/install/byo?${search.toString()}`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    return parseWithFallback(raw, WecomInstallationSchema, EMPTY_WECOM_INSTALLATION, {
      endpoint: "POST /api/workspaces/:id/wecom/install/byo",
    });
  }

  async deleteWecomInstallation(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/wecom/installations/${installationId}`, {
      method: "DELETE",
    });
  }

  // redeemWecomBindingToken binds the WeCom aibot userid carried by the
  // token to the logged-in Multica user. Called by the /wecom/bind redeem
  // page after the user clicks through the "link your Multica account"
  // prompt the bot sent in WeCom. Status codes:
  //   410 Gone      → invalid / expired / already consumed
  //   409 Conflict  → the WeCom user is already bound to a different user
  //   403 Forbidden → the logged-in user is not a workspace member
  async redeemWecomBindingToken(token: string): Promise<RedeemWecomBindingTokenResponse> {
    const raw = await this.fetch<unknown>(`/api/wecom/binding/redeem`, {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    return parseWithFallback(
      raw,
      RedeemWecomBindingTokenResponseSchema,
      EMPTY_REDEEM_WECOM_BINDING_TOKEN_RESPONSE,
      { endpoint: "POST /api/wecom/binding/redeem" },
    );
  }

  async listTelegramInstallations(
    workspaceId: string,
  ): Promise<ListTelegramInstallationsResponse> {
    const raw = await this.fetch<unknown>(`/api/workspaces/${workspaceId}/telegram/installations`);
    return parseWithFallback(
      raw,
      ListTelegramInstallationsResponseSchema,
      EMPTY_LIST_TELEGRAM_INSTALLATIONS_RESPONSE,
      { endpoint: "GET /api/workspaces/:id/telegram/installations" },
    );
  }

  async registerTelegramBot(
    workspaceId: string,
    agentId: string,
    body: RegisterTelegramRequest,
  ): Promise<TelegramInstallation> {
    const search = new URLSearchParams({ agent_id: agentId });
    const raw = await this.fetch<unknown>(
      `/api/workspaces/${workspaceId}/telegram/install?${search.toString()}`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    return parseWithFallback(raw, TelegramInstallationSchema, EMPTY_TELEGRAM_INSTALLATION, {
      endpoint: "POST /api/workspaces/:id/telegram/install",
    });
  }

  async deleteTelegramInstallation(workspaceId: string, installationId: string): Promise<void> {
    await this.fetch(`/api/workspaces/${workspaceId}/telegram/installations/${installationId}`, {
      method: "DELETE",
    });
  }

  async redeemTelegramBindingToken(token: string): Promise<RedeemTelegramBindingTokenResponse> {
    const raw = await this.fetch<unknown>(`/api/telegram/binding/redeem`, {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    return parseWithFallback(
      raw,
      RedeemTelegramBindingTokenResponseSchema,
      EMPTY_REDEEM_TELEGRAM_BINDING_TOKEN_RESPONSE,
      { endpoint: "POST /api/telegram/binding/redeem" },
    );
  }

  /** Cumulative release history served by the configured deployment. */
  async getChangelog(): Promise<ChangelogFeed> {
    return parseChangelog(await this.fetch<unknown>("/api/changelog"));
  }

  /**
   * Navigation manifest for the documentation embedded in the API binary.
   *
   * A deployment older than the in-app docs feature has no such route and
   * answers 404, which surfaces here as an ApiError — the caller treats that as
   * "this backend has no in-app docs" rather than as a failure to report.
   */
  async getDocsManifest(): Promise<DocsManifest> {
    const raw = await this.fetch<unknown>("/api/docs/manifest");
    return parseWithFallback(raw, DocsManifestSchema, EMPTY_DOCS_MANIFEST, {
      endpoint: "GET /api/docs/manifest",
    });
  }

  async getDocsPage(slug: string): Promise<DocsPage> {
    const search = new URLSearchParams({ slug });
    const raw = await this.fetch<unknown>(`/api/docs/page?${search.toString()}`);
    return parseWithFallback(raw, DocsPageSchema, EMPTY_DOCS_PAGE, {
      endpoint: "GET /api/docs/page",
    });
  }

  async getDocsSearchIndex(): Promise<DocsSearchIndex> {
    const raw = await this.fetch<unknown>("/api/docs/search-index");
    return parseWithFallback(raw, DocsSearchIndexSchema, EMPTY_DOCS_SEARCH_INDEX, {
      endpoint: "GET /api/docs/search-index",
    });
  }

  /**
   * Absolute URL for an image a documentation page references.
   *
   * Absolute because the desktop renderer is served from file://, where the
   * root-relative `/images/docs/x.webp` written in the markdown source cannot
   * resolve. The endpoint is unauthenticated for the same reason (see
   * ServeDocsAsset), so this is a plain URL rather than a fetch.
   *
   * `assetPath` is the manifest-relative path (`images/docs/x.webp`); each
   * segment is encoded so a space or CJK character in a filename survives,
   * while the separators stay separators.
   */
  docsAssetUrl(assetPath: string): string {
    const encoded = assetPath
      .split("/")
      .filter(Boolean)
      .map(encodeURIComponent)
      .join("/");
    return `${this.baseUrl}/api/docs/assets/${encoded}`;
  }

  // --- Personal cross-workspace knowledge base ---

  async listKnowledgeFolders(options?: ApiRequestOptions): Promise<KnowledgeFolder[]> {
    const raw = await this.fetch<unknown>("/api/me/knowledge/folders", options);
    const parsed = parseWithFallback(raw, ListKnowledgeFoldersResponseSchema, { folders: [] }, {
      endpoint: "GET /api/me/knowledge/folders",
    });
    return parsed.folders;
  }

  async createKnowledgeFolder(input: CreateKnowledgeFolderRequest): Promise<KnowledgeFolder> {
    const raw = await this.fetch<unknown>("/api/me/knowledge/folders", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return parseWithFallback(raw, KnowledgeFolderSchema, EMPTY_KNOWLEDGE_FOLDER, {
      endpoint: "POST /api/me/knowledge/folders",
    });
  }

  async updateKnowledgeFolder(id: string, input: UpdateKnowledgeFolderRequest): Promise<KnowledgeFolder> {
    const raw = await this.fetch<unknown>(`/api/me/knowledge/folders/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    return parseWithFallback(raw, KnowledgeFolderSchema, EMPTY_KNOWLEDGE_FOLDER, {
      endpoint: "PATCH /api/me/knowledge/folders/{id}",
    });
  }

  async deleteKnowledgeFolder(id: string): Promise<void> {
    await this.fetch<unknown>(`/api/me/knowledge/folders/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  async listKnowledgeDocuments(
    params?: ListKnowledgeDocumentsParams,
    options?: ApiRequestOptions,
  ): Promise<KnowledgeDocument[]> {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.kind) qs.set("kind", params.kind);
    if (params?.scope && params.scope !== "all") qs.set("scope", params.scope);
    if (params?.source_workspace_id) qs.set("source_workspace_id", params.source_workspace_id);
    if (params?.folder_id) qs.set("folder_id", params.folder_id);
    if (params?.tag) qs.set("tag", params.tag);
    if (params?.q) qs.set("q", params.q);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    if (params?.include_content !== undefined) {
      qs.set("include_content", params.include_content ? "true" : "false");
    }
    const query = qs.toString();
    const raw = await this.fetch<unknown>(
      `/api/me/knowledge/documents${query ? `?${query}` : ""}`,
      options,
    );
    const parsed = parseWithFallback(
      raw,
      ListKnowledgeDocumentsResponseSchema,
      { documents: [], has_more: false },
      { endpoint: "GET /api/me/knowledge/documents" },
    );
    return parsed.documents;
  }

  async getKnowledgeDocument(id: string, options?: ApiRequestOptions): Promise<KnowledgeDocument> {
    const raw = await this.fetch<unknown>(
      `/api/me/knowledge/documents/${encodeURIComponent(id)}`,
      options,
    );
    return parseWithFallback(raw, KnowledgeDocumentSchema, EMPTY_KNOWLEDGE_DOCUMENT, {
      endpoint: "GET /api/me/knowledge/documents/{id}",
    });
  }

  async createKnowledgeDocument(input: CreateKnowledgeDocumentRequest): Promise<KnowledgeDocument> {
    const raw = await this.fetch<unknown>("/api/me/knowledge/documents", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return parseWithFallback(raw, KnowledgeDocumentSchema, EMPTY_KNOWLEDGE_DOCUMENT, {
      endpoint: "POST /api/me/knowledge/documents",
    });
  }

  async updateKnowledgeDocument(id: string, input: UpdateKnowledgeDocumentRequest): Promise<KnowledgeDocument> {
    const raw = await this.fetch<unknown>(`/api/me/knowledge/documents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    return parseWithFallback(raw, KnowledgeDocumentSchema, EMPTY_KNOWLEDGE_DOCUMENT, {
      endpoint: "PATCH /api/me/knowledge/documents/{id}",
    });
  }

  async deleteKnowledgeDocument(id: string): Promise<void> {
    await this.fetch<unknown>(`/api/me/knowledge/documents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  async publishKnowledgeDraft(
    id: string,
    input: PublishKnowledgeDraftRequest = {},
  ): Promise<KnowledgeDocument> {
    const raw = await this.fetch<unknown>(
      `/api/me/knowledge/documents/${encodeURIComponent(id)}/publish`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return parseWithFallback(raw, KnowledgeDocumentSchema, EMPTY_KNOWLEDGE_DOCUMENT, {
      endpoint: "POST /api/me/knowledge/documents/{id}/publish",
    });
  }

  async mergeKnowledgeDraft(
    id: string,
    input: MergeKnowledgeDraftRequest,
  ): Promise<KnowledgeDocument> {
    const raw = await this.fetch<unknown>(
      `/api/me/knowledge/documents/${encodeURIComponent(id)}/merge`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return parseWithFallback(raw, KnowledgeDocumentSchema, EMPTY_KNOWLEDGE_DOCUMENT, {
      endpoint: "POST /api/me/knowledge/documents/{id}/merge",
    });
  }

  async listKnowledgeTags(status?: string, options?: ApiRequestOptions): Promise<KnowledgeTagCount[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    const raw = await this.fetch<unknown>(`/api/me/knowledge/tags${qs}`, options);
    const parsed = parseWithFallback(raw, ListKnowledgeTagsResponseSchema, { tags: [] }, {
      endpoint: "GET /api/me/knowledge/tags",
    });
    return parsed.tags;
  }

  async getKnowledgeCounts(options?: ApiRequestOptions): Promise<KnowledgeCounts> {
    const raw = await this.fetch<unknown>("/api/me/knowledge/counts", options);
    return parseWithFallback(raw, KnowledgeCountsSchema, EMPTY_KNOWLEDGE_COUNTS, {
      endpoint: "GET /api/me/knowledge/counts",
    });
  }

  async distillKnowledge(input: DistillKnowledgeRequest): Promise<KnowledgeDistillResult> {
    const raw = await this.fetch<unknown>("/api/me/knowledge/distill", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return parseWithFallback(raw, KnowledgeDistillResultSchema, EMPTY_KNOWLEDGE_DISTILL_RESULT, {
      endpoint: "POST /api/me/knowledge/distill",
    });
  }

  async listKnowledgeDistillationJobs(
    params?: ListKnowledgeDistillationJobsParams,
    options?: ApiRequestOptions,
  ): Promise<KnowledgeDistillationJob[]> {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const query = qs.toString();
    const raw = await this.fetch<unknown>(
      `/api/me/knowledge/distillation-jobs${query ? `?${query}` : ""}`,
      options,
    );
    const parsed = parseWithFallback(
      raw,
      ListKnowledgeDistillationJobsResponseSchema,
      { jobs: [] },
      { endpoint: "GET /api/me/knowledge/distillation-jobs" },
    );
    return parsed.jobs;
  }

  async retryKnowledgeDistillationJob(id: string): Promise<KnowledgeDistillationJob> {
    const raw = await this.fetch<unknown>(
      `/api/me/knowledge/distillation-jobs/${encodeURIComponent(id)}/retry`,
      { method: "POST" },
    );
    return parseWithFallback(
      raw,
      KnowledgeDistillationJobSchema,
      EMPTY_KNOWLEDGE_DISTILLATION_JOB,
      { endpoint: "POST /api/me/knowledge/distillation-jobs/{id}/retry" },
    );
  }
}
