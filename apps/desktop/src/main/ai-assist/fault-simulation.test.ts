// @vitest-environment node
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { AIAssistStreamIpcEvent } from "../../shared/ai-assist";
import { AIAssistCircuitBreaker } from "./circuit-breaker";
import { executeProviderAIAssist, testProviderConnection } from "./executor";
import { executeRoutedAIAssist, type RoutedCandidate } from "./router";

interface MockServer {
  url: string;
  requests: number;
  close: () => Promise<void>;
}

const openServers: MockServer[] = [];

async function startMockLLMServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, unknown>, count: number) => void | Promise<void>,
): Promise<MockServer> {
  const state = { requests: 0 };
  const server = http.createServer(async (req, res) => {
    state.requests += 1;
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;
    let parsed: Record<string, unknown> = {};
    try {
      parsed = raw ? JSON.parse(raw) : {};
    } catch {
      parsed = {};
    }
    await handler(req, res, parsed, state.requests);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const entry: MockServer = {
    url: `http://127.0.0.1:${addr.port}/v1`,
    get requests() {
      return state.requests;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  openServers.push(entry);
  return entry;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    await srv?.close();
  }
});

const POLICY = {
  allow_local_models: true,
  allow_external_models: false,
  allowed_external_hosts: [],
};

describe("Phase 6 fault simulation matrix (real loopback HTTP)", () => {
  it("streams fragmented JSON and split multi-byte Chinese UTF-8 cleanly", async () => {
    const srv = await startMockLLMServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const jsonPayload = JSON.stringify({
        title: "支持微信和邮件邀请成员",
        description: "在成员页新增邀请入口，支持发送邮件和复制链接，邀请链接 7 天后失效。",
        criteria: [{ text: "链接 7 天后失效", source: "7 天后失效" }],
      });
      // Split across raw 7-byte chunks so multi-byte Chinese UTF-8 code points cross TCP chunks.
      const frame = Buffer.from(
        `data: ${JSON.stringify({ choices: [{ delta: { content: jsonPayload }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`,
        "utf8",
      );
      for (let i = 0; i < frame.length; i += 7) {
        res.write(frame.subarray(i, i + 7));
      }
      res.end();
    });

    const events: AIAssistStreamIpcEvent[] = [];
    await executeProviderAIAssist({
      requestId: "req-utf8",
      feature: "prepare_draft",
      provider: {
        id: "local-utf8",
        name: "Local UTF8",
        baseUrl: srv.url,
        model: "qwen-local",
        apiKey: "",
        timeoutSec: 10,
        maxRetries: 0,
        supportsStreaming: true,
      },
      input: { text: "支持发送邮件和复制链接，邀请链接 7 天后失效", mode: "manual" },
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    });

    const done = events.find((e) => e.type === "done");
    expect(done).toBeDefined();
    expect(events.some((e) => e.type === "title_delta")).toBe(true);
    expect(events.some((e) => e.type === "text_delta")).toBe(true);
    expect(events.some((e) => e.type === "criterion")).toBe(true);
    expect(done?.type === "done" && (done.payload as { title: string }).title).toBe("支持微信和邮件邀请成员");
  });

  it("rejects invalid JSON output with ai_invalid_output", async () => {
    const srv = await startMockLLMServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "{not-valid-json" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });

    const events: AIAssistStreamIpcEvent[] = [];
    await executeProviderAIAssist({
      requestId: "req-invalid",
      feature: "optimize_description",
      provider: {
        id: "local-bad",
        name: "Local Bad",
        baseUrl: srv.url,
        model: "qwen-local",
        apiKey: "",
        timeoutSec: 10,
        maxRetries: 0,
        supportsStreaming: true,
      },
      input: { text: "Weekly report", mode: "manual" },
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    });

    const err = events.find((e) => e.type === "error");
    expect(err?.type === "error" && err.payload.code).toBe("ai_invalid_output");
  });

  it.each([429, 500, 502, 503, 504])("fails over from HTTP %i primary to healthy backup", async (status) => {
    const primarySrv = await startMockLLMServer((_req, res) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Simulated ${status}` } }));
    });
    const backupSrv = await startMockLLMServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const out = JSON.stringify({ text: "Refined by backup", questions: [] });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: out }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });

    const breaker = new AIAssistCircuitBreaker();
    const candidates: RoutedCandidate[] = [
      { id: "p1", name: "Primary", baseUrl: primarySrv.url, model: "m1", timeoutSec: 10, maxRetries: 0, supportsStreaming: true },
      { id: "p2", name: "Backup", baseUrl: backupSrv.url, model: "m2", timeoutSec: 10, maxRetries: 0, supportsStreaming: true },
    ];
    const events: AIAssistStreamIpcEvent[] = [];
    await executeRoutedAIAssist({
      requestId: `req-${status}`,
      feature: "optimize_description",
      candidates,
      policy: POLICY,
      input: { text: "Original text", mode: "manual" },
      signal: new AbortController().signal,
      circuitBreaker: breaker,
      resolveApiKey: () => "",
      emit: (ev) => events.push(ev),
    });

    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && (done.payload as { text: string }).text).toBe("Refined by backup");
    expect(primarySrv.requests).toBe(1);
    expect(backupSrv.requests).toBe(1);
  });

  it("reports clear http_401 on invalid API key without pointless same-provider retries or circuit counting", async () => {
    const primarySrv = await startMockLLMServer((_req, res) => {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
    });

    const testRes = await testProviderConnection({
      baseUrl: primarySrv.url,
      model: "m1",
      apiKey: "bad-key",
      supportsStreaming: true,
    });
    expect(testRes.ok).toBe(false);
    expect(testRes.errorCode).toBe("auth_failed");

    const beforeRouted = primarySrv.requests;
    const breaker = new AIAssistCircuitBreaker();
    const events: AIAssistStreamIpcEvent[] = [];
    await executeRoutedAIAssist({
      requestId: "req-401",
      feature: "optimize_description",
      candidates: [
        { id: "p1", name: "Primary", baseUrl: primarySrv.url, model: "m1", timeoutSec: 10, maxRetries: 2, supportsStreaming: true },
      ],
      policy: POLICY,
      input: { text: "Original text", mode: "manual" },
      signal: new AbortController().signal,
      circuitBreaker: breaker,
      resolveApiKey: () => "bad-key",
      emit: (ev) => events.push(ev),
    });

    const err = events.find((e) => e.type === "error");
    expect(err?.type === "error" && err.payload.code).toBe("ai_auth_failed");
    expect(primarySrv.requests - beforeRouted).toBe(1);
    expect(breaker.getSnapshot().providers.p1?.consecutiveFailures).toBe(0);
  });

  it("emits clean error when all providers are unavailable without blocking caller", async () => {
    const srv1 = await startMockLLMServer((_req, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Down 1" } }));
    });
    const srv2 = await startMockLLMServer((_req, res) => {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Down 2" } }));
    });
    const events: AIAssistStreamIpcEvent[] = [];
    await executeRoutedAIAssist({
      requestId: "req-all-down",
      feature: "optimize_description",
      candidates: [
        { id: "p1", name: "Primary", baseUrl: srv1.url, model: "m1", timeoutSec: 10, maxRetries: 0, supportsStreaming: true },
        { id: "p2", name: "Backup", baseUrl: srv2.url, model: "m2", timeoutSec: 10, maxRetries: 0, supportsStreaming: true },
      ],
      policy: POLICY,
      input: { text: "Original text", mode: "manual" },
      signal: new AbortController().signal,
      circuitBreaker: new AIAssistCircuitBreaker(),
      resolveApiKey: () => "",
      emit: (ev) => events.push(ev),
    });
    expect(srv1.requests).toBe(1);
    expect(srv2.requests).toBe(1);
    const err = events.find((e) => e.type === "error");
    expect(err?.type === "error" && err.payload.code).toBe("ai_generation_failed");
    expect(err?.type === "error" && err.payload.stage).toBe("before_output");
  });

  it("never splices backup model output when primary drops mid-stream over real socket", async () => {
    const primarySrv = await startMockLLMServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"text":"Partial output from primary' }, finish_reason: null }] })}\n\n`);
      setTimeout(() => { res.socket?.destroy(); }, 20);
    });
    const backupSrv = await startMockLLMServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ text: "Backup text", questions: [] }) }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });

    const breaker = new AIAssistCircuitBreaker();
    const events: AIAssistStreamIpcEvent[] = [];
    await executeRoutedAIAssist({
      requestId: "req-drop",
      feature: "optimize_description",
      candidates: [
        { id: "p1", name: "Primary", baseUrl: primarySrv.url, model: "m1", timeoutSec: 10, maxRetries: 0, supportsStreaming: true },
        { id: "p2", name: "Backup", baseUrl: backupSrv.url, model: "m2", timeoutSec: 10, maxRetries: 0, supportsStreaming: true },
      ],
      policy: POLICY,
      input: { text: "Original text", mode: "manual" },
      signal: new AbortController().signal,
      circuitBreaker: breaker,
      resolveApiKey: () => "",
      emit: (ev) => events.push(ev),
    });

    expect(events.some((e) => e.type === "text_delta")).toBe(true);
    const err = events.find((e) => e.type === "error");
    expect(err?.type === "error" && err.payload.stage).toBe("after_output");
    expect(backupSrv.requests).toBe(0);
  });

  it("opens circuit after 3 failures, allows single half-open probe across concurrent windows, and auto-recovers", async () => {
    let failMode = true;
    const srv = await startMockLLMServer(async (_req, res) => {
      if (failMode) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Unavailable" } }));
        return;
      }
      await new Promise((r) => setTimeout(r, 40));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const out = JSON.stringify({ text: "Recovered output", questions: [] });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: out }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });

    let clock = 1000;
    const breaker = new AIAssistCircuitBreaker({ failureThreshold: 3, cooldownMs: 60_000, now: () => clock });
    const candidate: RoutedCandidate = {
      id: "p1",
      name: "Primary",
      baseUrl: srv.url,
      model: "m1",
      timeoutSec: 10,
      maxRetries: 0,
      supportsStreaming: true,
    };

    for (let i = 0; i < 3; i += 1) {
      await executeRoutedAIAssist({
        requestId: `fail-${i}`,
        feature: "optimize_description",
        candidates: [candidate],
        policy: POLICY,
        input: { text: "hi", mode: "manual" },
        signal: new AbortController().signal,
        circuitBreaker: breaker,
        resolveApiKey: () => "",
        emit: () => {},
        now: () => clock,
      });
    }
    expect(breaker.getSnapshot().providers.p1?.state).toBe("open");

    // Cooldown elapses -> two concurrent windows request at the same time -> only ONE probe hits upstream.
    clock += 60_000;
    failMode = false;
    const beforeProbeRequests = srv.requests;
    const evA: AIAssistStreamIpcEvent[] = [];
    const evB: AIAssistStreamIpcEvent[] = [];
    await Promise.all([
      executeRoutedAIAssist({
        requestId: "win-a",
        feature: "optimize_description",
        candidates: [candidate],
        policy: POLICY,
        input: { text: "hi", mode: "manual" },
        signal: new AbortController().signal,
        circuitBreaker: breaker,
        resolveApiKey: () => "",
        emit: (e) => evA.push(e),
        now: () => clock,
      }),
      executeRoutedAIAssist({
        requestId: "win-b",
        feature: "optimize_description",
        candidates: [candidate],
        policy: POLICY,
        input: { text: "hi", mode: "manual" },
        signal: new AbortController().signal,
        circuitBreaker: breaker,
        resolveApiKey: () => "",
        emit: (e) => evB.push(e),
        now: () => clock,
      }),
    ]);

    expect(srv.requests - beforeProbeRequests).toBe(1);
    expect(evA.some((e) => e.type === "done") || evB.some((e) => e.type === "done")).toBe(true);
    expect(breaker.getSnapshot().providers.p1?.state).toBe("closed");
    expect(breaker.getSnapshot().providers.p1?.consecutiveFailures).toBe(0);
  });

  it("honors user abort immediately without automatic retry or failover", async () => {
    const primarySrv = await startMockLLMServer(async (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      await new Promise((r) => setTimeout(r, 300));
      if (!res.destroyed) res.end();
    });
    const backupSrv = await startMockLLMServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ text: "Should not run", questions: [] }) } }] }));
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const events: AIAssistStreamIpcEvent[] = [];
    await executeRoutedAIAssist({
      requestId: "req-abort",
      feature: "optimize_description",
      candidates: [
        { id: "p1", name: "Primary", baseUrl: primarySrv.url, model: "m1", timeoutSec: 10, maxRetries: 2, supportsStreaming: true },
        { id: "p2", name: "Backup", baseUrl: backupSrv.url, model: "m2", timeoutSec: 10, maxRetries: 0, supportsStreaming: true },
      ],
      policy: POLICY,
      input: { text: "hi", mode: "manual" },
      signal: controller.signal,
      circuitBreaker: new AIAssistCircuitBreaker(),
      resolveApiKey: () => "",
      emit: (e) => events.push(e),
    });
    expect(events.some((e) => e.type === "done")).toBe(false);
    expect(primarySrv.requests).toBe(1);
    expect(backupSrv.requests).toBe(0);
  });
});
