import type {
  OptimizeIssueDescriptionRequest,
  OptimizeIssueDescriptionResponse,
  PrepareIssueDraftRequest,
  PrepareIssueDraftResponse,
  RecommendIssueCreatorsResponse,
} from "../types";
import type {
  AIAssistCriterionEvent,
  AIAssistProgressEvent,
  AIAssistRecommendationEvent,
  AIAssistStartEvent,
} from "./ai-assist-stream";

export interface AIAssistDataBoundaryPolicy {
  allow_local_models: boolean;
  allow_external_models: boolean;
  allowed_external_hosts: string[];
}

export interface AIAssistServerPolicyResponse {
  server_enabled: boolean;
  policy: AIAssistDataBoundaryPolicy;
}

export interface CreatorRecommendationCatalogCandidate {
  ref: string;
  actor_type: "agent" | "squad";
  description_excerpt: string;
}

export interface CreatorRecommendationCatalogResponse {
  candidates: CreatorRecommendationCatalogCandidate[];
  catalog_token: string;
}

export interface RepairMermaidRequest {
  chart: string;
  error: string;
}

export interface RepairMermaidResponse {
  chart: string;
}

export interface AIAssistPlatformAdapter {
  /** Returns true when at least one alternate desktop provider can be switched to. */
  canSwitchService?: () => boolean;

  /** Returns true when AI assist can attempt Mermaid syntax repair. */
  canRepairMermaid?: () => boolean;

  repairMermaid?: (
    request: RepairMermaidRequest,
    options: {
      workspaceId?: string;
      signal?: AbortSignal;
      serverFallback: () => Promise<RepairMermaidResponse>;
    },
  ) => Promise<RepairMermaidResponse>;

  optimizeIssueDescription?: (
    request: OptimizeIssueDescriptionRequest,
    options: {
      workspaceId: string;
      signal?: AbortSignal;
      timeoutMs?: number;
      preferAlternate?: boolean;
      onStart?: (event: AIAssistStartEvent) => void;
      onProgress?: (event: AIAssistProgressEvent) => void;
      onText?: (text: string) => void;
      serverFallback: () => Promise<OptimizeIssueDescriptionResponse>;
    },
  ) => Promise<OptimizeIssueDescriptionResponse>;

  prepareIssueDraft?: (
    request: PrepareIssueDraftRequest,
    options: {
      workspaceId: string;
      signal?: AbortSignal;
      timeoutMs?: number;
      preferAlternate?: boolean;
      onStart?: (event: AIAssistStartEvent) => void;
      onProgress?: (event: AIAssistProgressEvent) => void;
      onTitle?: (title: string) => void;
      onDescription?: (description: string) => void;
      onCriterion?: (criterion: AIAssistCriterionEvent) => void;
      serverFallback: () => Promise<PrepareIssueDraftResponse>;
    },
  ) => Promise<PrepareIssueDraftResponse>;

  recommendIssueCreators?: (
    text: string,
    options: {
      workspaceId: string;
      signal?: AbortSignal;
      timeoutMs?: number;
      preferAlternate?: boolean;
      onStart?: (event: AIAssistStartEvent) => void;
      onProgress?: (event: AIAssistProgressEvent) => void;
      onRecommendation?: (event: AIAssistRecommendationEvent) => void;
      serverFallback: () => Promise<RecommendIssueCreatorsResponse>;
    },
  ) => Promise<RecommendIssueCreatorsResponse>;
}

let activeAdapter: AIAssistPlatformAdapter | null = null;

export function registerAIAssistPlatformAdapter(adapter: AIAssistPlatformAdapter | null): () => void {
  activeAdapter = adapter;
  return () => {
    if (activeAdapter === adapter) activeAdapter = null;
  };
}

export function getAIAssistPlatformAdapter(): AIAssistPlatformAdapter | null {
  return activeAdapter;
}

export function canSwitchAIAssistService(): boolean {
  return activeAdapter?.canSwitchService?.() ?? false;
}
