export {
  ApiClient,
  ApiError,
  SkillCreationUnconfirmedError,
  WriteResponseUnconfirmedError,
  CommentWriteUnconfirmedError,
  clientErrorMessage,
  dispatchReasonCode,
  errorCode,
  isIterationAccessDenied,
  PreviewTooLargeError,
  PreviewUnsupportedError,
} from "./client";
export type {
  ApiClientOptions,
  ApiRequestOptions,
  PasswordLoginOptions,
  ConfirmedWriteRequestOptions,
  CommentWriteRequestOptions,
  SkillRequestOptions,
  ClientRuntimeSnapshot,
  ClientUsageRequest,
} from "./client";
export { parseWithFallback, setSchemaLogger } from "./schema";
export type { ParseOptions } from "./schema";
export { DuplicateIssueErrorBodySchema } from "./schemas";
export type { DuplicateIssueErrorBody } from "./schemas";
export { WSClient } from "./ws-client";

import type { ApiClient as ApiClientType } from "./client";

/** Module-level singleton — set once at app boot via `setApiInstance()`. */
let _api: ApiClientType | null = null;

export function setApiInstance(instance: ApiClientType) {
  _api = instance;
}

/** Returns the shared ApiClient singleton. Throws if not yet initialised. */
export function getApi(): ApiClientType {
  if (!_api) throw new Error("ApiClient not initialised — call setApiInstance() first");
  return _api;
}

/**
 * Convenience re-export: a proxy that forwards every property access to the
 * singleton so existing call-sites (`api.listIssues(...)`) keep working.
 */
export const api = new Proxy({} as ApiClientType, {
  get(_target, prop, receiver) {
    // Allow property inspection (HMR/React Refresh) before initialisation
    if (!_api) return undefined;
    const value = Reflect.get(_api, prop, receiver);
    return typeof value === "function" ? value.bind(_api) : value;
  },
});

export type { InstallationMetadataProofInput } from "./installation-metadata";
export {
  AI_ASSIST_DRAFT_TIMEOUT_MS,
  AI_ASSIST_OPTIMIZE_TIMEOUT_MS,
  AI_ASSIST_RECOMMEND_TIMEOUT_MS,
  AIAssistStreamError,
  classifyAIAssistError,
} from "./ai-assist-stream";
export type {
  AIAssistCriterionEvent,
  AIAssistErrorKind,
  AIAssistProgressEvent,
  AIAssistRecommendationEvent,
  AIAssistStartEvent,
  ClassifiedAIAssistError,
} from "./ai-assist-stream";
import {
  getAIAssistPlatformAdapter,
  type RepairMermaidRequest,
  type RepairMermaidResponse,
} from "./ai-assist-adapter";

export function canRepairMermaidWithAIAssist(): boolean {
  const adapter = getAIAssistPlatformAdapter();
  if (adapter?.canRepairMermaid) return adapter.canRepairMermaid();
  return Boolean(_api);
}

export function repairMermaidWithAIAssist(
  request: RepairMermaidRequest,
  options?: { workspaceId?: string; signal?: AbortSignal },
): Promise<RepairMermaidResponse> {
  if (_api) {
    return _api.repairMermaid(request, options);
  }
  const adapter = getAIAssistPlatformAdapter();
  if (adapter?.repairMermaid) {
    return adapter.repairMermaid(request, {
      ...options,
      serverFallback: () => Promise.reject(new Error("API client is not initialized")),
    });
  }
  return Promise.reject(new Error("Mermaid AI repair is unavailable on this platform"));
}

export {
  canSwitchAIAssistService,
  getAIAssistPlatformAdapter,
  registerAIAssistPlatformAdapter,
} from "./ai-assist-adapter";
export type {
  AIAssistDataBoundaryPolicy,
  AIAssistPlatformAdapter,
  AIAssistServerPolicyResponse,
  CreatorRecommendationCatalogCandidate,
  CreatorRecommendationCatalogResponse,
  RepairMermaidRequest,
  RepairMermaidResponse,
} from "./ai-assist-adapter";
