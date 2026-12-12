import {
  evaluateProviderPolicy,
  type AIAssistDataBoundaryPolicy,
  type AIAssistFeature,
  type AIAssistStreamIpcEvent,
  type AIAssistStreamStartPayload,
} from "../../shared/ai-assist";
import {
  AIAssistCircuitBreaker,
  isFailoverEligibleError,
  sanitizeErrorCode,
} from "./circuit-breaker";
import { executeProviderAIAssist, type ResolvedProviderTarget } from "./executor";

export interface RoutedCandidate {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  timeoutSec: number;
  maxRetries: number;
  supportsStreaming: boolean;
}

export interface RoutedExecuteDeps {
  requestId: string;
  feature: AIAssistFeature;
  candidates: RoutedCandidate[];
  excludeProviderIds?: string[];
  allowFailover?: boolean;
  policy: AIAssistDataBoundaryPolicy;
  input: AIAssistStreamStartPayload["input"];
  signal: AbortSignal;
  circuitBreaker: AIAssistCircuitBreaker;
  resolveApiKey: (providerId: string) => string;
  emit: (event: AIAssistStreamIpcEvent) => void;
  onHealthChange?: () => void;
  executeProvider?: typeof executeProviderAIAssist;
  now?: () => number;
}

function isContentEvent(ev: AIAssistStreamIpcEvent): boolean {
  return (
    ev.type === "title_delta"
    || ev.type === "text_delta"
    || ev.type === "criterion"
    || ev.type === "recommendation"
  );
}

/**
 * Routes a desktop AI assist request across authorized, healthy candidates.
 * Automatic failover is strictly limited to failures before any content is
 * emitted to the renderer; mid-stream failures after output never splice
 * outputs across providers.
 */
export async function executeRoutedAIAssist(deps: RoutedExecuteDeps): Promise<void> {
  const now = deps.now ?? (() => Date.now());
  const runProvider = deps.executeProvider ?? executeProviderAIAssist;
  const allowFailover = deps.allowFailover !== false;
  const excluded = new Set(deps.excludeProviderIds ?? []);

  const eligible = deps.candidates.filter((item) => !excluded.has(item.id));
  const authorized = eligible.filter((item) => evaluateProviderPolicy(item.baseUrl, deps.policy).allowed);

  if (authorized.length === 0) {
    const blocked = eligible.length > 0;
    deps.emit({
      requestId: deps.requestId,
      type: "error",
      payload: {
        code: blocked ? "ai_policy_blocked" : "ai_unavailable",
        error: blocked
          ? "No authorized desktop model provider allowed by workspace policy"
          : "No enabled desktop model provider available",
        retryable: false,
        stage: "before_output",
      },
    });
    return;
  }

  let lastError: { code: string; error: string; retryable: boolean; stage: "before_output" | "after_output" } | null = null;
  let skippedByCircuit = 0;

  for (let i = 0; i < authorized.length; i += 1) {
    if (deps.signal.aborted) return;
    const candidate = authorized[i];
    const meta = { name: candidate.name, model: candidate.model };
    const acquire = deps.circuitBreaker.tryAcquire(candidate.id, meta);
    if (!acquire.allowed) {
      skippedByCircuit += 1;
      lastError = {
        code: "ai_circuit_open",
        error: acquire.reason === "probe_in_flight"
          ? "Provider recovery probe is already in progress"
          : "Provider is temporarily circuit-broken",
        retryable: true,
        stage: "before_output",
      };
      if (!allowFailover) break;
      continue;
    }
    if (acquire.isProbe) {
      deps.onHealthChange?.();
    }

    let apiKey = "";
    try {
      apiKey = deps.resolveApiKey(candidate.id);
    } catch {
      deps.circuitBreaker.releaseProbe(candidate.id);
      deps.circuitBreaker.recordFailure(candidate.id, meta, "safeStorage_unavailable", 0);
      deps.onHealthChange?.();
      lastError = {
        code: "safeStorage_unavailable",
        error: "System keychain is unavailable",
        retryable: false,
        stage: "before_output",
      };
      if (!allowFailover) break;
      continue;
    }

    const target: ResolvedProviderTarget = {
      id: candidate.id,
      name: candidate.name,
      baseUrl: candidate.baseUrl,
      model: candidate.model,
      apiKey,
      timeoutSec: candidate.timeoutSec,
      maxRetries: candidate.maxRetries,
      supportsStreaming: candidate.supportsStreaming,
    };

    const startedAt = now();
    let firstOutputAt: number | null = null;
    let emittedContent = false;
    let finishedDone = false;
    let attemptError: { code: string; error: string; retryable: boolean; stage: "before_output" | "after_output" } | null = null;

    await runProvider({
      requestId: deps.requestId,
      feature: deps.feature,
      provider: target,
      input: deps.input,
      signal: deps.signal,
      emit: (ev) => {
        if (deps.signal.aborted) return;
        if (ev.type === "error") {
          attemptError = {
            code: sanitizeErrorCode(ev.payload.code),
            error: ev.payload.error,
            retryable: ev.payload.retryable,
            stage: emittedContent ? "after_output" : ev.payload.stage,
          };
          return;
        }
        if (isContentEvent(ev)) {
          if (!emittedContent) {
            emittedContent = true;
            firstOutputAt = now();
          }
        }
        if (ev.type === "done") {
          finishedDone = true;
        }
        deps.emit(ev);
      },
    });

    const totalMs = Math.max(0, now() - startedAt);

    if (deps.signal.aborted) {
      if (acquire.isProbe) {
        deps.circuitBreaker.releaseProbe(candidate.id);
        deps.onHealthChange?.();
      }
      return;
    }

    if (finishedDone) {
      const ttftMs = firstOutputAt !== null ? Math.max(0, firstOutputAt - startedAt) : totalMs;
      deps.circuitBreaker.recordSuccess(candidate.id, meta, { ttftMs, totalMs });
      deps.onHealthChange?.();
      return;
    }

    const errPayload = attemptError ?? {
      code: "ai_generation_failed",
      error: "Provider ended without returning a valid result",
      retryable: true,
      stage: emittedContent ? ("after_output" as const) : ("before_output" as const),
    };

    deps.circuitBreaker.recordFailure(candidate.id, meta, errPayload.code, totalMs);
    deps.onHealthChange?.();
    lastError = errPayload;

    // Hard invariant: never splice outputs across models once content has been emitted.
    if (emittedContent || errPayload.stage === "after_output") {
      deps.emit({
        requestId: deps.requestId,
        type: "error",
        payload: {
          ...errPayload,
          stage: "after_output",
        },
      });
      return;
    }

    if (!allowFailover || !isFailoverEligibleError(errPayload.code)) {
      deps.emit({
        requestId: deps.requestId,
        type: "error",
        payload: errPayload,
      });
      return;
    }
  }

  if (deps.signal.aborted) return;

  deps.emit({
    requestId: deps.requestId,
    type: "error",
    payload: lastError ?? {
      code: skippedByCircuit > 0 ? "ai_circuit_open" : "ai_unavailable",
      error: skippedByCircuit > 0
        ? "All authorized AI providers are temporarily circuit-broken"
        : "No available AI provider succeeded",
      retryable: true,
      stage: "before_output",
    },
  });
}
