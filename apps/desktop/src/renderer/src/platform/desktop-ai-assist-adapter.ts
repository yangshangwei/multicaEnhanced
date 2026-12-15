import {
  api,
  ApiError,
  classifyAIAssistError,
  registerAIAssistPlatformAdapter,
  type AIAssistCriterionEvent,
  type AIAssistProgressEvent,
  type AIAssistStartEvent,
} from "@multica/core/api";
import type {
  OptimizeIssueDescriptionResponse,
  PrepareIssueDraftResponse,
  RecommendIssueCreatorsResponse,
} from "@multica/core/types";
import {
  AI_ASSIST_SERVER_PROVIDER_ID,
  DEFAULT_AI_ASSIST_BOUNDARY_POLICY,
  type AIAssistConfigSnapshot,
  type AIAssistDataBoundaryPolicy,
  type AIAssistFeature,
  type AIAssistStreamIpcEvent,
} from "../../../shared/ai-assist";

async function fetchEffectivePolicy(workspaceId: string, signal?: AbortSignal): Promise<AIAssistDataBoundaryPolicy> {
  try {
    const res = await api.getAIAssistPolicy({ workspaceId, signal });
    return res.policy;
  } catch {
    return DEFAULT_AI_ASSIST_BOUNDARY_POLICY;
  }
}

function isServerCircuitOpen(openUntil: number | null | undefined, state: string | undefined): boolean {
  return state === "open" && typeof openUntil === "number" && openUntil > Date.now();
}

function runDesktopIpcStream<T>(
  feature: AIAssistFeature,
  policy: AIAssistDataBoundaryPolicy,
  input: {
    text: string;
    error?: string;
    title?: string;
    mode?: "manual" | "agent";
    candidates?: Array<{ ref: string; actor_type: "agent" | "squad"; description_excerpt: string }>;
  },
  options: {
    signal?: AbortSignal;
    excludeProviderIds?: string[];
    allowFailover?: boolean;
    onStart?: (event: AIAssistStartEvent) => void;
    onProgress?: (event: AIAssistProgressEvent) => void;
    onTitle?: (title: string) => void;
    onDescription?: (description: string) => void;
    onText?: (text: string) => void;
    onCriterion?: (criterion: AIAssistCriterionEvent) => void;
    onRecommendation?: (rec: { index: number; ref: string; evidence: string }) => void;
  },
): Promise<T> {
  const bridge = window.desktopAPI?.aiAssist;
  if (!bridge) {
    return Promise.reject(new ApiError("Desktop AI assist unavailable", 503, "Service Unavailable", { code: "ai_unavailable" }));
  }
  const requestId = `ai-${Number(new Date())}-${Math.random().toString(36).slice(2, 10)}`;
  let accTitle = "";
  let accDesc = "";
  let accText = "";

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      unsub();
      options.signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      void bridge.streamCancel(requestId);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const unsub = bridge.onStreamEvent((ev: AIAssistStreamIpcEvent) => {
      if (ev.requestId !== requestId || settled) return;
      switch (ev.type) {
        case "start":
          options.onStart?.(ev.payload);
          break;
        case "progress":
          options.onProgress?.(ev.payload);
          break;
        case "title_delta":
          accTitle += ev.payload.text;
          options.onTitle?.(accTitle);
          break;
        case "text_delta":
          if (feature === "prepare_draft") {
            accDesc += ev.payload.text;
            options.onDescription?.(accDesc);
          } else {
            accText += ev.payload.text;
            options.onText?.(accText);
          }
          break;
        case "criterion":
          options.onCriterion?.(ev.payload);
          break;
        case "recommendation":
          options.onRecommendation?.(ev.payload);
          break;
        case "done":
          settled = true;
          cleanup();
          resolve(ev.payload as T);
          break;
        case "error":
          settled = true;
          cleanup();
          reject(new ApiError(ev.payload.error, 502, "Bad Gateway", {
            code: ev.payload.code,
            stage: ev.payload.stage,
            retryable: ev.payload.retryable,
          }));
          break;
      }
    });

    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    void bridge.streamStart({
      requestId,
      feature,
      excludeProviderIds: options.excludeProviderIds,
      allowFailover: options.allowFailover ?? true,
      policy,
      input,
    }).catch((err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
  });
}

export function installDesktopAIAssistAdapter(): () => void {
  if (typeof window === "undefined" || !window.desktopAPI?.aiAssist) {
    return () => {};
  }
  const bridge = window.desktopAPI.aiAssist;
  let cachedSnapshot: AIAssistConfigSnapshot | null = null;
  let lastProviderIdByFeature: Partial<Record<AIAssistFeature, string>> = {};

  const refreshCache = (snap: AIAssistConfigSnapshot) => {
    cachedSnapshot = snap;
  };
  void bridge.getState().then(refreshCache).catch(() => {});
  const unsubState = bridge.onStateChange(refreshCache);

  async function runServerTracked<T>(
    feature: AIAssistFeature,
    run: (trackers: {
      onStart: (ev: AIAssistStartEvent) => void;
      onOutput: () => void;
    }) => Promise<T>,
  ): Promise<T> {
    const startedAt = Date.now();
    let model = "server";
    let firstOutputAt: number | null = null;
    lastProviderIdByFeature[feature] = AI_ASSIST_SERVER_PROVIDER_ID;
    try {
      const result = await run({
        onStart: (ev) => {
          if (ev.model) model = ev.model;
        },
        onOutput: () => {
          if (firstOutputAt === null) firstOutputAt = Date.now();
        },
      });
      const totalMs = Math.max(0, Date.now() - startedAt);
      const ttftMs = firstOutputAt !== null ? Math.max(0, firstOutputAt - startedAt) : totalMs;
      void bridge.reportServerOutcome({ ok: true, model, ttftMs, totalMs }).catch(() => {});
      return result;
    } catch (err) {
      const classified = classifyAIAssistError(err);
      if (classified.kind !== "aborted") {
        const totalMs = Math.max(0, Date.now() - startedAt);
        void bridge.reportServerOutcome({
          ok: false,
          model,
          totalMs,
          errorCode: classified.code ?? classified.kind,
        }).catch(() => {});
      }
      throw err;
    }
  }

  async function shouldSkipServer(mode: AIAssistConfigSnapshot["mode"], preferAlternate?: boolean): Promise<boolean> {
    if (mode === "local") return true;
    if (preferAlternate) return true;
    if (mode === "server") return false;
    try {
      const health = await bridge.getHealth();
      const serverHealth = health.providers[AI_ASSIST_SERVER_PROVIDER_ID];
      return isServerCircuitOpen(serverHealth?.openUntil, serverHealth?.state);
    } catch {
      return false;
    }
  }

  const unregister = registerAIAssistPlatformAdapter({
    canSwitchService() {
      if (!cachedSnapshot) return false;
      const enabledCount = cachedSnapshot.providers.filter((p) => p.enabled).length;
      if (cachedSnapshot.mode === "local") return enabledCount >= 2;
      return enabledCount >= 1;
    },

    canRepairMermaid() {
      return true;
    },

    async repairMermaid(request, options) {
      const state = await bridge.getState();
      refreshCache(state);
      const hasEnabledLocal = state.providers.some((p) => p.enabled);

      if (state.mode === "server") {
        return runServerTracked("repair_mermaid", () => options.serverFallback());
      }

      const runLocal = async () => {
        const policy = options.workspaceId
          ? await fetchEffectivePolicy(options.workspaceId, options.signal)
          : DEFAULT_AI_ASSIST_BOUNDARY_POLICY;
        return runDesktopIpcStream<{ chart: string }>(
          "repair_mermaid",
          policy,
          { text: request.chart, error: request.error },
          { signal: options.signal },
        );
      };

      if (await shouldSkipServer(state.mode)) {
        if (hasEnabledLocal) return runLocal();
        return runServerTracked("repair_mermaid", () => options.serverFallback());
      }

      // Auto mode: prefer server API first, failover to local provider when server fails or is unconfigured.
      try {
        return await runServerTracked("repair_mermaid", () => options.serverFallback());
      } catch (err) {
        const classified = classifyAIAssistError(err);
        if (
          !hasEnabledLocal
          || classified.kind === "aborted"
          || (!classified.retryable && classified.kind !== "unavailable")
        ) {
          throw err;
        }
        return runLocal();
      }
    },

    async optimizeIssueDescription(data, options) {
      const state = await bridge.getState();
      refreshCache(state);
      const hasEnabledLocal = state.providers.some((p) => p.enabled);
      if (state.mode === "server" && !options.preferAlternate) {
        return runServerTracked("optimize_description", () => options.serverFallback());
      }

      const runLocal = async () => {
        const policy = await fetchEffectivePolicy(options.workspaceId, options.signal);
        const exclude = options.preferAlternate && lastProviderIdByFeature.optimize_description
          && lastProviderIdByFeature.optimize_description !== AI_ASSIST_SERVER_PROVIDER_ID
          ? [lastProviderIdByFeature.optimize_description]
          : undefined;
        return runDesktopIpcStream<OptimizeIssueDescriptionResponse>("optimize_description", policy, data, {
          ...options,
          excludeProviderIds: exclude,
          onStart: (ev) => {
            lastProviderIdByFeature.optimize_description = ev.provider_name;
            options.onStart?.(ev);
          },
        });
      };

      if (await shouldSkipServer(state.mode, options.preferAlternate)) {
        if (hasEnabledLocal) return runLocal();
        return runServerTracked("optimize_description", () => options.serverFallback());
      }

      // Auto mode: prefer server, failover to local only before first output.
      let emitted = false;
      try {
        return await runServerTracked("optimize_description", ({ onOutput }) =>
          api.optimizeIssueDescription === undefined
            ? options.serverFallback()
            : options.serverFallback().then((res) => {
              onOutput();
              return res;
            }),
        );
      } catch (err) {
        const classified = classifyAIAssistError(err);
        if (
          emitted
          || !hasEnabledLocal
          || classified.kind === "aborted"
          || classified.stage === "after_output"
          || !classified.retryable
        ) {
          throw err;
        }
        emitted = true;
        return runLocal();
      }
    },

    async prepareIssueDraft(data, options) {
      const state = await bridge.getState();
      refreshCache(state);
      const hasEnabledLocal = state.providers.some((p) => p.enabled);
      if (state.mode === "server" && !options.preferAlternate) {
        return runServerTracked("prepare_draft", () => options.serverFallback());
      }

      const runLocal = async () => {
        const policy = await fetchEffectivePolicy(options.workspaceId, options.signal);
        const exclude = options.preferAlternate && lastProviderIdByFeature.prepare_draft
          && lastProviderIdByFeature.prepare_draft !== AI_ASSIST_SERVER_PROVIDER_ID
          ? [lastProviderIdByFeature.prepare_draft]
          : undefined;
        return runDesktopIpcStream<PrepareIssueDraftResponse>("prepare_draft", policy, data, {
          ...options,
          excludeProviderIds: exclude,
          onStart: (ev) => {
            lastProviderIdByFeature.prepare_draft = ev.provider_name;
            options.onStart?.(ev);
          },
        });
      };

      if (await shouldSkipServer(state.mode, options.preferAlternate)) {
        if (hasEnabledLocal) return runLocal();
        return runServerTracked("prepare_draft", () => options.serverFallback());
      }

      try {
        return await runServerTracked("prepare_draft", () => options.serverFallback());
      } catch (err) {
        const classified = classifyAIAssistError(err);
        if (
          !hasEnabledLocal
          || classified.kind === "aborted"
          || classified.stage === "after_output"
          || !classified.retryable
        ) {
          throw err;
        }
        return runLocal();
      }
    },

    async recommendIssueCreators(text, options) {
      const state = await bridge.getState();
      refreshCache(state);
      const hasEnabledLocal = state.providers.some((p) => p.enabled);
      if (state.mode === "server" && !options.preferAlternate) {
        return runServerTracked("recommend_creators", () => options.serverFallback());
      }

      const runLocalWithServerVerify = async (): Promise<RecommendIssueCreatorsResponse> => {
        const policy = await fetchEffectivePolicy(options.workspaceId, options.signal);
        const catalog = await api.fetchCreatorRecommendationCatalog(text, {
          workspaceId: options.workspaceId,
          signal: options.signal,
        });
        if (catalog.candidates.length === 0) {
          return { recommendations: [] };
        }
        const exclude = options.preferAlternate && lastProviderIdByFeature.recommend_creators
          && lastProviderIdByFeature.recommend_creators !== AI_ASSIST_SERVER_PROVIDER_ID
          ? [lastProviderIdByFeature.recommend_creators]
          : undefined;
        const raw = await runDesktopIpcStream<{ candidates: Array<{ ref: string; evidence: string }> }>(
          "recommend_creators",
          policy,
          { text, candidates: catalog.candidates },
          {
            signal: options.signal,
            excludeProviderIds: exclude,
            onStart: (ev) => {
              lastProviderIdByFeature.recommend_creators = ev.provider_name;
              options.onStart?.(ev);
            },
            onProgress: options.onProgress,
          },
        );
        options.onProgress?.({ stage: "verifying", elapsed_ms: 0 });
        return api.verifyCreatorRecommendations(
          { catalog_token: catalog.catalog_token, candidates: raw.candidates },
          { workspaceId: options.workspaceId, signal: options.signal },
        );
      };

      if (await shouldSkipServer(state.mode, options.preferAlternate)) {
        if (hasEnabledLocal) return runLocalWithServerVerify();
        return runServerTracked("recommend_creators", () => options.serverFallback());
      }

      try {
        return await runServerTracked("recommend_creators", () => options.serverFallback());
      } catch (err) {
        const classified = classifyAIAssistError(err);
        if (
          !hasEnabledLocal
          || classified.kind === "aborted"
          || classified.stage === "after_output"
          || !classified.retryable
        ) {
          throw err;
        }
        return runLocalWithServerVerify();
      }
    },
  });

  return () => {
    unsubState();
    lastProviderIdByFeature = {};
    unregister();
  };
}
