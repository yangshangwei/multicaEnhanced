// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, classifyAIAssistError } from "./index";
import { setSchemaLogger } from "./schema";
import { noopLogger } from "../logger";

const encode = new TextEncoder();
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function sseResponse(frames: string[]) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const item of frames) controller.enqueue(encode.encode(item));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setSchemaLogger(noopLogger);
});

describe("unified AI assist SSE streams", () => {
  it("streams prepareIssueDraft title, description, criteria, and validated done", async () => {
    const source = "邀请链接 7 天后失效。";
    const done = {
      title: "邀请成员",
      description: "生成邀请链接。",
      criteria: [{ text: "链接有效期 7 天", source: "7 天后失效" }],
    };
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(sseResponse([
      frame("start", { request_id: "req-1", source: "server", provider_name: "server", model: "gpt-5.6-luna", streaming: true }),
      frame("title_delta", { text: "邀请" }),
      frame("title_delta", { text: "成员" }),
      frame("text_delta", { text: "生成" }),
      frame("text_delta", { text: "邀请链接。" }),
      frame("criterion", { index: 0, text: "链接有效期 7 天", source: "7 天后失效" }),
      frame("criterion", { index: 1, text: "未归因项", source: "不存在的原文" }),
      frame("done", done),
    ])));

    const onStart = vi.fn();
    const onTitle = vi.fn();
    const onDescription = vi.fn();
    const onCriterion = vi.fn();
    const result = await new ApiClient("https://api.test").prepareIssueDraft(
      { text: source, mode: "agent" },
      { workspaceId: "ws-1", onStart, onTitle, onDescription, onCriterion },
    );

    expect(result).toEqual(done);
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ source: "server", model: "gpt-5.6-luna", streaming: true }));
    expect(onTitle.mock.calls).toEqual([["邀请"], ["邀请成员"]]);
    expect(onDescription.mock.calls).toEqual([["生成"], ["生成邀请链接。"]]);
    expect(onCriterion).toHaveBeenCalledTimes(1);
    expect(onCriterion).toHaveBeenCalledWith({ index: 0, text: "链接有效期 7 天", source: "7 天后失效" });
  });

  it("streams recommendIssueCreators items, verifying progress, and validated done", async () => {
    const id = "019ec09d-6222-722b-bdfa-427b105d80be";
    const done = { recommendations: [{ actor_type: "agent" as const, actor_id: id, reason: "Diagnose refund failures." }] };
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(sseResponse([
      frame("start", { request_id: "req-2", source: "server", provider_name: "server", model: "gpt-5.6-luna", streaming: true }),
      frame("recommendation", { index: 0, actor_type: "agent", actor_id: id.toUpperCase(), reason: "Diagnose refund failures." }),
      frame("progress", { stage: "verifying", elapsed_ms: 320 }),
      frame("done", done),
    ])));

    const onStart = vi.fn();
    const onProgress = vi.fn();
    const onRecommendation = vi.fn();
    const result = await new ApiClient("https://api.test").recommendIssueCreators("Fix refund", {
      workspaceId: "ws-1",
      onStart,
      onProgress,
      onRecommendation,
    });

    expect(result).toEqual(done);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith({ stage: "verifying", elapsed_ms: 320 });
    expect(onRecommendation).toHaveBeenCalledWith({ index: 0, actor_type: "agent", actor_id: id, reason: "Diagnose refund failures." });
  });

  it("treats session invalidation mid-stream as AbortError instead of 502", async () => {
    let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controllerRef = controller;
        controller.enqueue(encode.encode(frame("text_delta", { text: "partial" })));
      },
    }), { headers: { "Content-Type": "text/event-stream" } })));

    const client = new ApiClient("https://api.test");
    const onText = vi.fn(() => {
      client.invalidateSession();
      try { controllerRef.close(); } catch { /* already canceled */ }
    });
    await expect(client.optimizeIssueDescription({ text: "hello", mode: "manual" }, {
      workspaceId: "ws-1",
      onText,
    })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts with TimeoutError when client request deadline expires", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    })));

    const client = new ApiClient("https://api.test");
    await expect(client.recommendIssueCreators("stuck request", {
      workspaceId: "ws-1",
      timeoutMs: 25,
    })).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("classifies timeout, busy, unavailable, aborted, and after_output errors", () => {
    expect(classifyAIAssistError(new DOMException("Aborted", "AbortError"))).toMatchObject({ kind: "aborted", retryable: false });
    expect(classifyAIAssistError(new DOMException("Timed out", "TimeoutError"))).toMatchObject({ kind: "timeout", code: "ai_timeout", retryable: true });
    expect(classifyAIAssistError(new ApiError("busy", 429, "Too Many Requests", { code: "ai_busy" }))).toMatchObject({ kind: "busy", code: "ai_busy" });
    expect(classifyAIAssistError(new ApiError("unavail", 502, "Bad Gateway", { code: "ai_unavailable" }))).toMatchObject({ kind: "unavailable", retryable: false });
    expect(classifyAIAssistError(new ApiError("idle", 502, "Bad Gateway", { code: "ai_idle_timeout", stage: "after_output" }))).toMatchObject({
      kind: "timeout",
      code: "ai_idle_timeout",
      stage: "after_output",
    });
  });
});
