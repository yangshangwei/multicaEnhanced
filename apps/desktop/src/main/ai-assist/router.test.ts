// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AIAssistStreamIpcEvent } from "../../shared/ai-assist";
import { AIAssistCircuitBreaker } from "./circuit-breaker";
import { executeRoutedAIAssist, type RoutedCandidate } from "./router";

const POLICY = {
  allow_local_models: true,
  allow_external_models: true,
  allowed_external_hosts: [],
};

const CANDIDATES: RoutedCandidate[] = [
  {
    id: "primary",
    name: "Gateway Primary",
    baseUrl: "https://llm.corp.internal/v1",
    model: "qwen3-coder",
    timeoutSec: 30,
    maxRetries: 0,
    supportsStreaming: true,
  },
  {
    id: "backup",
    name: "Local Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:14b",
    timeoutSec: 30,
    maxRetries: 0,
    supportsStreaming: true,
  },
];

describe("executeRoutedAIAssist", () => {
  it("automatically fails over to backup when primary fails before first output", async () => {
    const breaker = new AIAssistCircuitBreaker({ failureThreshold: 3 });
    const events: AIAssistStreamIpcEvent[] = [];
    const attempted: string[] = [];

    await executeRoutedAIAssist({
      requestId: "req-1",
      feature: "optimize_description",
      candidates: CANDIDATES,
      policy: POLICY,
      input: { text: "fix login" },
      signal: new AbortController().signal,
      circuitBreaker: breaker,
      resolveApiKey: () => "",
      emit: (ev) => events.push(ev),
      executeProvider: async ({ provider, requestId, emit }) => {
        attempted.push(provider.id);
        if (provider.id === "primary") {
          emit({
            requestId,
            type: "error",
            payload: { code: "ai_first_token_timeout", error: "TTFT timeout", retryable: true, stage: "before_output" },
          });
          return;
        }
        emit({
          requestId,
          type: "start",
          payload: { request_id: requestId, source: "local", provider_name: provider.name, model: provider.model, streaming: true },
        });
        emit({ requestId, type: "text_delta", payload: { text: "Refined text" } });
        emit({ requestId, type: "done", payload: { text: "Refined text", questions: [] } });
      },
    });

    expect(attempted).toEqual(["primary", "backup"]);
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(events.find((e) => e.type === "done")).toBeTruthy();
    expect(breaker.getSnapshot().activeProviderId).toBe("backup");
    expect(breaker.getSnapshot().providers.primary?.consecutiveFailures).toBe(1);
  });

  it("never splices across providers once content has been emitted", async () => {
    const breaker = new AIAssistCircuitBreaker({ failureThreshold: 3 });
    const events: AIAssistStreamIpcEvent[] = [];
    const attempted: string[] = [];

    await executeRoutedAIAssist({
      requestId: "req-2",
      feature: "optimize_description",
      candidates: CANDIDATES,
      policy: POLICY,
      input: { text: "fix login" },
      signal: new AbortController().signal,
      circuitBreaker: breaker,
      resolveApiKey: () => "",
      emit: (ev) => events.push(ev),
      executeProvider: async ({ provider, requestId, emit }) => {
        attempted.push(provider.id);
        emit({
          requestId,
          type: "start",
          payload: { request_id: requestId, source: "gateway", provider_name: provider.name, model: provider.model, streaming: true },
        });
        emit({ requestId, type: "text_delta", payload: { text: "Partial from primary" } });
        emit({
          requestId,
          type: "error",
          payload: { code: "stream_interrupted", error: "Disconnected", retryable: true, stage: "after_output" },
        });
      },
    });

    expect(attempted).toEqual(["primary"]);
    const errEv = events.find((e) => e.type === "error");
    expect(errEv && errEv.type === "error" ? errEv.payload.stage : null).toBe("after_output");
  });

  it("skips circuit-open primary and routes directly to healthy backup", async () => {
    const clock = 5_000;
    const breaker = new AIAssistCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000, now: () => clock });
    breaker.recordFailure("primary", { name: "Gateway Primary", model: "qwen3-coder" }, "http_502");
    breaker.recordFailure("primary", { name: "Gateway Primary", model: "qwen3-coder" }, "http_502");

    const attempted: string[] = [];
    const events: AIAssistStreamIpcEvent[] = [];

    await executeRoutedAIAssist({
      requestId: "req-3",
      feature: "optimize_description",
      candidates: CANDIDATES,
      policy: POLICY,
      input: { text: "fix login" },
      signal: new AbortController().signal,
      circuitBreaker: breaker,
      resolveApiKey: () => "",
      emit: (ev) => events.push(ev),
      executeProvider: async ({ provider, requestId, emit }) => {
        attempted.push(provider.id);
        emit({ requestId, type: "text_delta", payload: { text: "From backup" } });
        emit({ requestId, type: "done", payload: { text: "From backup", questions: [] } });
      },
    });

    expect(attempted).toEqual(["backup"]);
    expect(events.some((e) => e.type === "done")).toBe(true);
  });
});
