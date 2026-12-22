export type KnowledgeDocumentStatus = "draft" | "active" | "archived";

export type KnowledgeDocumentKind = "note" | "card" | "memory";

export type KnowledgeScopeFilter = "all" | "global";

export type KnowledgeDocumentOrigin = "manual" | "distill_manual" | "distill_auto";

export type KnowledgeSourceType = "manual" | "chat" | "issue" | "code_review";

export type KnowledgeSuggestedAction = "create" | "merge";

export interface KnowledgeFolder {
  id: string;
  parent_id: string | null;
  name: string;
  description: string;
  document_count: number;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeDocument {
  id: string;
  folder_id: string | null;
  kind?: KnowledgeDocumentKind;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  status: KnowledgeDocumentStatus;
  origin: KnowledgeDocumentOrigin;
  source_type: KnowledgeSourceType;
  source_workspace_id: string | null;
  source_ref_id: string | null;
  source_title: string;
  suggested_action: KnowledgeSuggestedAction;
  suggested_target_doc_id: string | null;
  distillation_reason: string;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

export interface KnowledgeTagCount {
  tag: string;
  count: number;
}

export interface KnowledgeCounts {
  active: number;
  draft: number;
  archived: number;
  llm_configured?: boolean;
  distillation_queued?: number;
  distillation_running?: number;
  distillation_failed?: number;
}

export interface KnowledgeDistillResult {
  worthy: boolean;
  reason: string;
  suggested_action: KnowledgeSuggestedAction;
  suggested_target_doc_id?: string;
  suggested_target_title?: string;
  kind?: KnowledgeDocumentKind;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  source_type: KnowledgeSourceType;
  source_workspace_id: string;
  source_ref_id: string;
  source_title: string;
  llm_fallback: boolean;
  fallback_reason?: string;
}

export interface CreateKnowledgeFolderRequest {
  parent_id?: string | null;
  name: string;
  description?: string;
  position?: number;
}

export interface UpdateKnowledgeFolderRequest {
  parent_id?: string | null;
  name?: string;
  description?: string;
  position?: number;
}

export interface ListKnowledgeDocumentsParams {
  status?: KnowledgeDocumentStatus;
  kind?: KnowledgeDocumentKind;
  scope?: KnowledgeScopeFilter;
  source_workspace_id?: string;
  folder_id?: string;
  tag?: string;
  q?: string;
  limit?: number;
  offset?: number;
  include_content?: boolean;
}

export interface CreateKnowledgeDocumentRequest {
  folder_id?: string | null;
  kind?: KnowledgeDocumentKind;
  title: string;
  summary?: string;
  content?: string;
  tags?: string[];
  status?: KnowledgeDocumentStatus;
  origin?: KnowledgeDocumentOrigin;
  source_type?: KnowledgeSourceType;
  source_workspace_id?: string | null;
  source_ref_id?: string | null;
  source_title?: string;
  suggested_action?: KnowledgeSuggestedAction;
  suggested_target_doc_id?: string | null;
  distillation_reason?: string;
}

export interface UpdateKnowledgeDocumentRequest {
  folder_id?: string | null;
  kind?: KnowledgeDocumentKind;
  title?: string;
  summary?: string;
  content?: string;
  tags?: string[];
  status?: KnowledgeDocumentStatus;
}

export interface PublishKnowledgeDraftRequest {
  folder_id?: string | null;
  kind?: KnowledgeDocumentKind;
  title?: string;
  summary?: string;
  content?: string;
  tags?: string[];
}

export interface MergeKnowledgeDraftRequest {
  target_document_id: string;
  title?: string;
  summary?: string;
  content?: string;
  tags?: string[];
}

export interface DistillKnowledgeRequest {
  source_type: Exclude<KnowledgeSourceType, "manual">;
  source_workspace_id: string;
  source_ref_id: string;
}

export type KnowledgeDistillationJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "skipped"
  | "failed";

export type KnowledgeDistillationTriggerMode = "auto" | "manual";

export interface KnowledgeDistillationJob {
  id: string;
  source_type: KnowledgeSourceType;
  source_workspace_id: string;
  source_ref_id: string;
  source_message_count: number;
  trigger_mode: KnowledgeDistillationTriggerMode;
  status: KnowledgeDistillationJobStatus;
  result_document_id: string | null;
  error_code: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface ListKnowledgeDistillationJobsParams {
  status?: KnowledgeDistillationJobStatus;
  limit?: number;
  offset?: number;
}
