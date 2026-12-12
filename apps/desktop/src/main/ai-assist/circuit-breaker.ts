import {
  AI_ASSIST_CIRCUIT_COOLDOWN_MS,
  AI_ASSIST_CIRCUIT_FAILURE_THRESHOLD,
  AI_ASSIST_SERVER_PROVIDER_ID,
  type AIAssistHealthSnapshot,
  type AIAssistProviderHealth,
} from "../../shared/ai-assist";

export interface ProviderMeta {
  name: string;
  model: string;
}

export type CircuitAcquireResult =
  | { allowed: true; isProbe: boolean }
  | { allowed: false; reason: "circuit_open" | "probe_in_flight"; remainingMs: number };

type InternalProviderHealth = AIAssistProviderHealth;

const NON_CIRCUIT_ERROR_CODES = new Set([
  "aborted",
  "ai_policy_blocked",
  "ai_auth_failed",
  "safeStorage_unavailable",
  "http_400",
  "http_401",
  "http_403",
  "invalid_request",
]);

/**
 * Returns true when an error code indicates a provider availability or runtime
 * failure that should count toward circuit-breaker tripping.
 * Authentication, authorization, policy blocks, and user cancellations never trip.
 */
export function isCircuitCountableError(code: string): boolean {
  const normalized = code.trim();
  if (!normalized) return true;
  return !NON_CIRCUIT_ERROR_CODES.has(normalized);
}

/**
 * Returns true when an error code is safe to retry or failover to another
 * provider (before any output has been emitted to the user).
 */
export function isFailoverEligibleError(code: string): boolean {
  const normalized = code.trim();
  if (normalized === "aborted" || normalized === "invalid_request") return false;
  return true;
}

/**
 * Returns true when retrying the exact same provider makes sense.
 * Auth/permission/bad-request errors should not retry the same provider.
 */
export function isSameProviderRetryable(code: string): boolean {
  const normalized = code.trim();
  if (!normalized) return false;
  if (NON_CIRCUIT_ERROR_CODES.has(normalized)) return false;
  return true;
}

export function sanitizeErrorCode(raw: string | undefined | null): string {
  const firstToken = (raw ?? "").trim().split(/[\s=]+/)[0] ?? "";
  const cleaned = firstToken.replace(/[^a-zA-Z0-9_:-]/g, "").slice(0, 48);
  return cleaned || "ai_generation_failed";
}

export class AIAssistCircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, InternalProviderHealth>();
  private revision = 1;
  private activeProviderId: string | null = null;
  private activeProviderName: string | null = null;
  private activeModel: string | null = null;

  constructor(options?: {
    failureThreshold?: number;
    cooldownMs?: number;
    now?: () => number;
  }) {
    this.failureThreshold = Math.max(1, options?.failureThreshold ?? AI_ASSIST_CIRCUIT_FAILURE_THRESHOLD);
    this.cooldownMs = Math.max(1_000, options?.cooldownMs ?? AI_ASSIST_CIRCUIT_COOLDOWN_MS);
    this.now = options?.now ?? (() => Date.now());
  }

  private ensureEntry(providerId: string, meta?: ProviderMeta): InternalProviderHealth {
    const existing = this.entries.get(providerId);
    if (existing) {
      if (meta?.name) existing.name = meta.name;
      if (meta?.model) existing.model = meta.model;
      return existing;
    }
    const created: InternalProviderHealth = {
      providerId,
      name: meta?.name ?? (providerId === AI_ASSIST_SERVER_PROVIDER_ID ? "Server" : providerId),
      model: meta?.model ?? "",
      state: "closed",
      consecutiveFailures: 0,
      openUntil: null,
      halfOpenProbeInFlight: false,
      lastTtftMs: null,
      lastTotalMs: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastErrorCode: null,
    };
    this.entries.set(providerId, created);
    return created;
  }

  /**
   * Checks whether a request may proceed against the given provider.
   * Enforces a single in-flight probe lock during half-open recovery so multiple
   * windows cannot trigger a probe storm simultaneously.
   */
  tryAcquire(providerId: string, meta?: ProviderMeta): CircuitAcquireResult {
    const entry = this.ensureEntry(providerId, meta);
    const current = this.now();

    if (entry.state === "closed") {
      return { allowed: true, isProbe: false };
    }

    if (entry.state === "open") {
      const openUntil = entry.openUntil ?? 0;
      if (current < openUntil) {
        return { allowed: false, reason: "circuit_open", remainingMs: Math.max(0, openUntil - current) };
      }
      // Cooldown elapsed: transition to half-open and claim the single probe lock.
      entry.state = "half_open";
      entry.openUntil = null;
      entry.halfOpenProbeInFlight = true;
      this.revision += 1;
      return { allowed: true, isProbe: true };
    }

    // Already half_open.
    if (entry.halfOpenProbeInFlight) {
      return { allowed: false, reason: "probe_in_flight", remainingMs: 0 };
    }
    entry.halfOpenProbeInFlight = true;
    this.revision += 1;
    return { allowed: true, isProbe: true };
  }

  /** Releases a half-open probe lock when the request was aborted by the user. */
  releaseProbe(providerId: string): void {
    const entry = this.entries.get(providerId);
    if (!entry || !entry.halfOpenProbeInFlight) return;
    entry.halfOpenProbeInFlight = false;
    this.revision += 1;
  }

  recordSuccess(
    providerId: string,
    meta: ProviderMeta | undefined,
    metrics: { ttftMs?: number | null; totalMs?: number | null },
  ): void {
    const entry = this.ensureEntry(providerId, meta);
    const current = this.now();
    entry.state = "closed";
    entry.consecutiveFailures = 0;
    entry.openUntil = null;
    entry.halfOpenProbeInFlight = false;
    entry.lastErrorCode = null;
    if (typeof metrics.ttftMs === "number" && Number.isFinite(metrics.ttftMs)) {
      entry.lastTtftMs = Math.max(0, Math.round(metrics.ttftMs));
    }
    if (typeof metrics.totalMs === "number" && Number.isFinite(metrics.totalMs)) {
      entry.lastTotalMs = Math.max(0, Math.round(metrics.totalMs));
    }
    entry.lastSuccessAt = new Date(current).toISOString();
    this.activeProviderId = providerId;
    this.activeProviderName = entry.name;
    this.activeModel = entry.model;
    this.revision += 1;
  }

  recordFailure(
    providerId: string,
    meta: ProviderMeta | undefined,
    errorCode: string,
    totalMs?: number | null,
  ): void {
    const entry = this.ensureEntry(providerId, meta);
    const current = this.now();
    const safeCode = sanitizeErrorCode(errorCode);
    const wasHalfOpen = entry.state === "half_open";
    entry.halfOpenProbeInFlight = false;
    entry.lastFailureAt = new Date(current).toISOString();
    entry.lastErrorCode = safeCode;
    if (typeof totalMs === "number" && Number.isFinite(totalMs)) {
      entry.lastTotalMs = Math.max(0, Math.round(totalMs));
    }

    if (isCircuitCountableError(safeCode)) {
      entry.consecutiveFailures += 1;
      if (wasHalfOpen || entry.consecutiveFailures >= this.failureThreshold) {
        entry.state = "open";
        entry.openUntil = current + this.cooldownMs;
      }
    }
    this.revision += 1;
  }

  /** Manually resets a provider's circuit breaker back to healthy closed state. */
  reset(providerId: string): boolean {
    const entry = this.entries.get(providerId);
    if (!entry) return false;
    entry.state = "closed";
    entry.consecutiveFailures = 0;
    entry.openUntil = null;
    entry.halfOpenProbeInFlight = false;
    entry.lastErrorCode = null;
    this.revision += 1;
    return true;
  }

  /** Prunes deleted providers while keeping the virtual server entry. */
  pruneUnknown(knownProviderIds: Set<string>): void {
    let removed = false;
    for (const id of this.entries.keys()) {
      if (id !== AI_ASSIST_SERVER_PROVIDER_ID && !knownProviderIds.has(id)) {
        this.entries.delete(id);
        removed = true;
      }
    }
    if (this.activeProviderId && this.activeProviderId !== AI_ASSIST_SERVER_PROVIDER_ID && !knownProviderIds.has(this.activeProviderId)) {
      this.activeProviderId = null;
      this.activeProviderName = null;
      this.activeModel = null;
      removed = true;
    }
    if (removed) this.revision += 1;
  }

  getSnapshot(): AIAssistHealthSnapshot {
    const current = this.now();
    const providers: Record<string, AIAssistProviderHealth> = {};
    for (const [id, entry] of this.entries.entries()) {
      const effectiveState =
        entry.state === "open" && entry.openUntil !== null && current >= entry.openUntil
          ? "half_open"
          : entry.state;
      providers[id] = {
        ...entry,
        state: effectiveState,
        openUntil: effectiveState === "open" ? entry.openUntil : null,
      };
    }
    return {
      revision: this.revision,
      activeProviderId: this.activeProviderId,
      activeProviderName: this.activeProviderName,
      activeModel: this.activeModel,
      providers,
    };
  }
}
