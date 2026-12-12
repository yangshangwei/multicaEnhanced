// @vitest-environment node
import { describe, expect, it } from "vitest";
import { AIAssistCircuitBreaker, isCircuitCountableError, sanitizeErrorCode } from "./circuit-breaker";

describe("AIAssistCircuitBreaker", () => {
  it("opens after 3 consecutive countable failures and recovers via single half-open probe", () => {
    let clock = 10_000;
    const breaker = new AIAssistCircuitBreaker({ failureThreshold: 3, cooldownMs: 60_000, now: () => clock });
    const meta = { name: "Gateway", model: "qwen3-coder" };

    expect(breaker.tryAcquire("p1", meta)).toEqual({ allowed: true, isProbe: false });
    breaker.recordFailure("p1", meta, "ai_first_token_timeout", 15_000);
    breaker.recordFailure("p1", meta, "ai_busy", 200);
    expect(breaker.getSnapshot().providers.p1?.state).toBe("closed");

    breaker.recordFailure("p1", meta, "http_502", 400);
    const openSnap = breaker.getSnapshot();
    expect(openSnap.providers.p1?.state).toBe("open");
    expect(openSnap.providers.p1?.consecutiveFailures).toBe(3);
    expect(openSnap.providers.p1?.openUntil).toBe(70_000);

    // Blocked during cooldown.
    clock = 40_000;
    const blocked = breaker.tryAcquire("p1", meta);
    expect(blocked).toEqual({ allowed: false, reason: "circuit_open", remainingMs: 30_000 });

    // After 60s cooldown, first caller acquires the single half-open probe lock.
    clock = 70_000;
    expect(breaker.tryAcquire("p1", meta)).toEqual({ allowed: true, isProbe: true });
    // Concurrent second window is blocked while probe is in flight.
    expect(breaker.tryAcquire("p1", meta)).toEqual({ allowed: false, reason: "probe_in_flight", remainingMs: 0 });

    // Probe succeeds -> circuit closes and failure count resets.
    clock = 70_450;
    breaker.recordSuccess("p1", meta, { ttftMs: 410, totalMs: 450 });
    const recovered = breaker.getSnapshot();
    expect(recovered.providers.p1?.state).toBe("closed");
    expect(recovered.providers.p1?.consecutiveFailures).toBe(0);
    expect(recovered.providers.p1?.lastTtftMs).toBe(410);
    expect(recovered.activeProviderId).toBe("p1");
  });

  it("re-opens immediately if a half-open probe fails, and releases lock on abort", () => {
    let clock = 1_000;
    const breaker = new AIAssistCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000, now: () => clock });
    const meta = { name: "Local", model: "qwen2.5:14b" };

    breaker.recordFailure("p2", meta, "connection_failed");
    breaker.recordFailure("p2", meta, "connection_failed");
    expect(breaker.getSnapshot().providers.p2?.state).toBe("open");

    clock = 61_000;
    expect(breaker.tryAcquire("p2", meta)).toEqual({ allowed: true, isProbe: true });
    // User aborts probe -> lock released without re-opening.
    breaker.releaseProbe("p2");
    expect(breaker.tryAcquire("p2", meta)).toEqual({ allowed: true, isProbe: true });

    // Probe fails -> immediately re-opens for another 60s.
    clock = 62_000;
    breaker.recordFailure("p2", meta, "connection_failed");
    expect(breaker.getSnapshot().providers.p2?.state).toBe("open");
    expect(breaker.getSnapshot().providers.p2?.openUntil).toBe(122_000);

    // Manual reset restores closed state.
    expect(breaker.reset("p2")).toBe(true);
    expect(breaker.getSnapshot().providers.p2?.state).toBe("closed");
  });

  it("does not trip circuit on auth failures or policy blocks and sanitizes error codes", () => {
    const breaker = new AIAssistCircuitBreaker({ failureThreshold: 2 });
    expect(isCircuitCountableError("ai_auth_failed")).toBe(false);
    expect(isCircuitCountableError("ai_policy_blocked")).toBe(false);
    expect(isCircuitCountableError("aborted")).toBe(false);
    expect(isCircuitCountableError("ai_first_token_timeout")).toBe(true);

    for (let i = 0; i < 4; i++) {
      breaker.recordFailure("p3", { name: "AuthBad", model: "m" }, "ai_auth_failed");
    }
    expect(breaker.getSnapshot().providers.p3?.state).toBe("closed");
    expect(breaker.getSnapshot().providers.p3?.lastErrorCode).toBe("ai_auth_failed");
    expect(sanitizeErrorCode("http_401 secret=sk-12345")).toBe("http_401");
    expect(sanitizeErrorCode("ai_timeout=12345")).toBe("ai_timeout");
  });
});
