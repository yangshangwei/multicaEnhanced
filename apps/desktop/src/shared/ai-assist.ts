export const AI_ASSIST_CHANNELS = {
  getState: "ai-assist:get-state",
  updateConfig: "ai-assist:update-config",
  upsertProvider: "ai-assist:upsert-provider",
  deleteProvider: "ai-assist:delete-provider",
  reorderProviders: "ai-assist:reorder-providers",
  testProvider: "ai-assist:test-provider",
  listModels: "ai-assist:list-models",
  getHealth: "ai-assist:get-health",
  reportServerOutcome: "ai-assist:report-server-outcome",
  resetCircuit: "ai-assist:reset-circuit",
  streamStart: "ai-assist:stream-start",
  streamCancel: "ai-assist:stream-cancel",
  streamEvent: "ai-assist:stream-event",
  stateChanged: "ai-assist:state-changed",
  healthChanged: "ai-assist:health-changed",
} as const;

export const AI_ASSIST_SERVER_PROVIDER_ID = "__server__";
export const AI_ASSIST_CIRCUIT_FAILURE_THRESHOLD = 3;
export const AI_ASSIST_CIRCUIT_COOLDOWN_MS = 60_000;

export type AIAssistSourceMode = "server" | "local" | "auto";

export type AIAssistProviderKind =
  | "openai_compatible"
  | "corp_gateway"
  | "ollama"
  | "lm_studio";

export type AIAssistFeature =
  | "prepare_draft"
  | "optimize_description"
  | "recommend_creators"
  | "repair_mermaid";

export interface AIAssistDataBoundaryPolicy {
  allow_local_models: boolean;
  allow_external_models: boolean;
  allowed_external_hosts: string[];
}

export const DEFAULT_AI_ASSIST_BOUNDARY_POLICY: AIAssistDataBoundaryPolicy = {
  allow_local_models: true,
  allow_external_models: false,
  allowed_external_hosts: [],
};

export interface AIAssistProviderPublic {
  id: string;
  name: string;
  kind: AIAssistProviderKind;
  baseUrl: string;
  model: string;
  enabled: boolean;
  priority: number;
  timeoutSec: number;
  maxRetries: number;
  supportsStreaming: boolean;
  hasApiKey: boolean;
  apiKeyMask: string | null;
  updatedAt: string;
}

export interface AIAssistProviderInput {
  id?: string;
  name: string;
  kind: AIAssistProviderKind;
  baseUrl: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
  enabled?: boolean;
  priority?: number;
  timeoutSec?: number;
  maxRetries?: number;
  supportsStreaming?: boolean;
}

export type AIAssistFeatureAssignments = Partial<Record<AIAssistFeature, string>>;

export interface AIAssistConfigSnapshot {
  revision: number;
  mode: AIAssistSourceMode;
  defaultProviderId?: string | null;
  providers: AIAssistProviderPublic[];
  featureAssignments: AIAssistFeatureAssignments;
  safeStorageAvailable: boolean;
}

export interface AIAssistConfigPatch {
  mode?: AIAssistSourceMode;
  defaultProviderId?: string | null;
  featureAssignments?: Partial<Record<AIAssistFeature, string | null>>;
}

export interface AIAssistTestResult {
  ok: boolean;
  streamingVerified: boolean;
  ttftMs: number | null;
  totalMs: number;
  modelCount: number | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface AIAssistListModelsResult {
  ok: boolean;
  models: string[];
  errorCode?: string;
  errorMessage?: string;
}

export type AIAssistCircuitState = "closed" | "open" | "half_open";

export interface AIAssistProviderHealth {
  providerId: string;
  name: string;
  model: string;
  state: AIAssistCircuitState;
  consecutiveFailures: number;
  openUntil: number | null;
  halfOpenProbeInFlight: boolean;
  lastTtftMs: number | null;
  lastTotalMs: number | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorCode: string | null;
}

export interface AIAssistHealthSnapshot {
  revision: number;
  activeProviderId: string | null;
  activeProviderName: string | null;
  activeModel: string | null;
  providers: Record<string, AIAssistProviderHealth>;
}

export interface AIAssistServerOutcomeReport {
  ok: boolean;
  model?: string;
  ttftMs?: number | null;
  totalMs?: number | null;
  errorCode?: string;
}

export interface AIAssistStreamStartPayload {
  requestId: string;
  feature: AIAssistFeature;
  providerId?: string;
  excludeProviderIds?: string[];
  allowFailover?: boolean;
  policy: AIAssistDataBoundaryPolicy;
  input: {
    text: string;
    error?: string;
    title?: string;
    mode?: "manual" | "agent";
    candidates?: Array<{ ref: string; actor_type: "agent" | "squad"; description_excerpt: string }>;
  };
}

export type AIAssistStreamIpcEvent =
  | { requestId: string; type: "start"; payload: { request_id: string; source: "local" | "gateway"; provider_name: string; model: string; streaming: boolean } }
  | { requestId: string; type: "progress"; payload: { stage: "connecting" | "generating" | "verifying"; elapsed_ms: number } }
  | { requestId: string; type: "title_delta"; payload: { text: string } }
  | { requestId: string; type: "text_delta"; payload: { text: string } }
  | { requestId: string; type: "criterion"; payload: { index: number; text: string; source: string } }
  | { requestId: string; type: "recommendation"; payload: { index: number; ref: string; evidence: string } }
  | { requestId: string; type: "done"; payload: unknown }
  | { requestId: string; type: "error"; payload: { code: string; error: string; retryable: boolean; stage: "before_output" | "after_output" } };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function parseProviderHostname(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isLoopbackUrl(rawUrl: string): boolean {
  const host = parseProviderHostname(rawUrl);
  if (!host) return false;
  return LOOPBACK_HOSTS.has(host);
}

export function evaluateProviderPolicy(
  baseUrl: string,
  policy: AIAssistDataBoundaryPolicy,
): { allowed: boolean; reason?: "invalid_url" | "local_disabled" | "external_disabled" | "host_not_allowed" } {
  const host = parseProviderHostname(baseUrl);
  if (!host) return { allowed: false, reason: "invalid_url" };
  if (LOOPBACK_HOSTS.has(host)) {
    return policy.allow_local_models ? { allowed: true } : { allowed: false, reason: "local_disabled" };
  }
  const whitelist = policy.allowed_external_hosts.map((h) => h.toLowerCase().trim()).filter(Boolean);
  if (whitelist.includes(host)) {
    return { allowed: true };
  }
  if (!policy.allow_external_models) {
    return { allowed: false, reason: "external_disabled" };
  }
  if (whitelist.length > 0) {
    return { allowed: false, reason: "host_not_allowed" };
  }
  return { allowed: true };
}

export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 4) return "••••";
  return `••••••••••••${trimmed.slice(-4)}`;
}
