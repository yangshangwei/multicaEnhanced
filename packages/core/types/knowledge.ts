export type KnowledgeDocumentStatus = "draft" | "active" | "archived";

export type KnowledgeDocumentOrigin = "manual" | "distill_manual" | "distill_auto";

export type KnowledgeSourceType = "manual" | "chat" | "issue" | "code_review";

export type KnowledgeSuggestedAction = "create" | "merge";

export interface KnowledgeFolder {
  id: string;
  parent_id: string | null;
  name: string;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeDocument {
  id: string;
  folder_id: string | null;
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
}

export interface KnowledgeDistillResult {
  worthy: boolean;
  reason: string;
  suggested_action: KnowledgeSuggestedAction;
  suggested_target_doc_id?: string;
  suggested_target_title?: string;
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
  position?: number;
}

export interface UpdateKnowledgeFolderRequest {
  parent_id?: string | null;
  name?: string;
  position?: number;
}

export interface ListKnowledgeDocumentsParams {
  status?: KnowledgeDocumentStatus;
  folder_id?: string;
  tag?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface CreateKnowledgeDocumentRequest {
  folder_id?: string | null;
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
  title?: string;
  summary?: string;
  content?: string;
  tags?: string[];
  status?: KnowledgeDocumentStatus;
}

export interface PublishKnowledgeDraftRequest {
  folder_id?: string | null;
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
