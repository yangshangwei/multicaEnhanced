import {
  isLoopbackUrl,
  type AIAssistFeature,
  type AIAssistListModelsResult,
  type AIAssistStreamIpcEvent,
  type AIAssistStreamStartPayload,
  type AIAssistTestResult,
} from "../../shared/ai-assist";
import {
  validateDescriptionAssistResult,
  validatePrepareDraftResult,
} from "../../shared/ai-assist-validation";

export interface ResolvedProviderTarget {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutSec: number;
  maxRetries: number;
  supportsStreaming: boolean;
}

const OPTIMIZE_SYSTEM_PROMPT =
  "You refine issue descriptions or agent instructions into clear, actionable prose. Preserve every !file[...] line, link, mention, image, inline code, and fenced code block verbatim. Return strict JSON: {\"text\": string, \"questions\": string[]}.";

const DRAFT_SYSTEM_PROMPT =
  "You structure rough notes into a crisp issue draft. Preserve every !file[...] line, link, mention, image, inline code, and fenced code block verbatim. Return strict JSON: {\"title\": string, \"description\": string, \"criteria\": [{\"text\": string, \"source\": string}]} where each source is an exact substring of the user's input.";

const RECOMMEND_SYSTEM_PROMPT =
  "You select up to 3 best-matching candidates for a task from the provided candidates list. Return strict JSON: {\"recommendations\": [{\"ref\": string, \"evidence\": string}]} where evidence is an exact substring from that candidate's description_excerpt.";

const REPAIR_MERMAID_SYSTEM_PROMPT =
  "You repair syntax errors in a Mermaid diagram while preserving its original meaning, nodes, and edges. Target renderer uses htmlLabels: false and securityLevel: \"strict\": remove HTML tags such as <br/> or <b> from labels, quote labels containing special characters (parentheses, brackets, colons, slashes), and avoid click directives. Return strict JSON: {\"chart\": string} containing only the repaired Mermaid source without markdown fences.";

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
}

function extractIncrementalStringField(raw: string, fieldName: string): string {
  const keyToken = `"${fieldName}"`;
  const keyIdx = raw.indexOf(keyToken);
  if (keyIdx < 0) return "";
  const colonIdx = raw.indexOf(":", keyIdx + keyToken.length);
  if (colonIdx < 0) return "";
  let i = colonIdx + 1;
  while (i < raw.length && /\s/.test(raw[i] ?? "")) i++;
  if (raw[i] !== "\"") return "";
  i++;
  let out = "";
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "\"") break;
    if (ch === "\\") {
      if (i + 1 >= raw.length) break;
      const esc = raw[i + 1];
      if (esc === "n") { out += "\n"; i += 2; continue; }
      if (esc === "r") { out += "\r"; i += 2; continue; }
      if (esc === "t") { out += "\t"; i += 2; continue; }
      if (esc === "\"" || esc === "\\" || esc === "/") { out += esc; i += 2; continue; }
      if (esc === "u") {
        if (i + 6 > raw.length) break;
        const code = Number.parseInt(raw.slice(i + 2, i + 6), 16);
        if (!Number.isNaN(code)) out += String.fromCharCode(code);
        i += 6;
        continue;
      }
      out += esc;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export async function fetchProviderModels(args: {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}): Promise<AIAssistListModelsResult> {
  const url = `${normalizeBaseUrl(args.baseUrl)}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.timeoutMs ?? 10_000);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: buildAuthHeaders(args.apiKey),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        models: [],
        errorCode: `http_${res.status}`,
        errorMessage: `HTTP ${res.status}`,
      };
    }
    const parsed = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = Array.isArray(parsed?.data)
      ? parsed.data.map((m) => (typeof m?.id === "string" ? m.id.trim() : "")).filter(Boolean)
      : [];
    return { ok: true, models: Array.from(new Set(ids)).sort() };
  } catch (err) {
    return {
      ok: false,
      models: [],
      errorCode: "connection_failed",
      errorMessage: err instanceof Error ? err.message : "Connection failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testProviderConnection(args: {
  baseUrl: string;
  model: string;
  apiKey: string;
  supportsStreaming: boolean;
  timeoutMs?: number;
}): Promise<AIAssistTestResult> {
  const startedAt = Number(new Date());
  let ttftMs: number | null = null;
  let modelCount: number | null = null;

  const modelsRes = await fetchProviderModels({
    baseUrl: args.baseUrl,
    apiKey: args.apiKey,
    timeoutMs: 8_000,
  });
  if (modelsRes.ok) {
    modelCount = modelsRes.models.length;
  }

  const url = `${normalizeBaseUrl(args.baseUrl)}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: buildAuthHeaders(args.apiKey),
      body: JSON.stringify({
        model: args.model,
        stream: args.supportsStreaming,
        max_tokens: 16,
        temperature: 0,
        messages: [
          { role: "system", content: "Reply with JSON {\"ok\":true}." },
          { role: "user", content: "ping" },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        streamingVerified: false,
        ttftMs: null,
        totalMs: Number(new Date()) - startedAt,
        modelCount,
        errorCode: res.status === 401 || res.status === 403 ? "auth_failed" : `http_${res.status}`,
        errorMessage: `HTTP ${res.status}`,
      };
    }
    let streamingVerified = false;
    if (args.supportsStreaming && res.body && res.headers.get("content-type")?.includes("text/event-stream")) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const text = decoder.decode(value, { stream: true });
          if (text.includes("data:")) {
            if (ttftMs === null) ttftMs = Number(new Date()) - startedAt;
            streamingVerified = true;
            break;
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } else {
      await res.text();
      ttftMs = Number(new Date()) - startedAt;
    }
    return {
      ok: true,
      streamingVerified,
      ttftMs,
      totalMs: Number(new Date()) - startedAt,
      modelCount,
    };
  } catch (err) {
    return {
      ok: false,
      streamingVerified: false,
      ttftMs,
      totalMs: Number(new Date()) - startedAt,
      modelCount,
      errorCode: "connection_failed",
      errorMessage: err instanceof Error ? err.message : "Connection failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function executeProviderAIAssist(args: {
  requestId: string;
  feature: AIAssistFeature;
  provider: ResolvedProviderTarget;
  input: AIAssistStreamStartPayload["input"];
  signal: AbortSignal;
  emit: (event: AIAssistStreamIpcEvent) => void;
}): Promise<void> {
  const { requestId, feature, provider, input, signal, emit } = args;
  const source: "local" | "gateway" = isLoopbackUrl(provider.baseUrl) ? "local" : "gateway";
  const startedAt = Number(new Date());
  let emittedOutput = false;

  const systemPrompt =
    feature === "prepare_draft" ? DRAFT_SYSTEM_PROMPT
    : feature === "recommend_creators" ? RECOMMEND_SYSTEM_PROMPT
    : feature === "repair_mermaid" ? REPAIR_MERMAID_SYSTEM_PROMPT
    : OPTIMIZE_SYSTEM_PROMPT;

  const userPayload =
    feature === "recommend_creators"
      ? JSON.stringify({ text: input.text, candidates: input.candidates ?? [] })
      : feature === "repair_mermaid"
        ? JSON.stringify({ chart: input.text, error: input.error ?? "" })
        : JSON.stringify({ text: input.text, title: input.title, mode: input.mode ?? "manual" });

  const totalTimeoutMs = Math.max(5_000, provider.timeoutSec * 1000);
  const firstTokenTimeoutMs = feature === "recommend_creators" ? 8_000 : 15_000;
  const idleTimeoutMs = feature === "recommend_creators" ? 10_000 : 15_000;

  const totalController = new AbortController();
  let timeoutReason: "first_token" | "idle" | "total" | null = null;
  const onParentAbort = () => {
    totalController.abort();
  };
  if (signal.aborted) {
    totalController.abort();
  } else {
    signal.addEventListener("abort", onParentAbort, { once: true });
  }

  const totalTimer = setTimeout(() => {
    timeoutReason = "total";
    totalController.abort();
  }, totalTimeoutMs);

  let firstTokenTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timeoutReason = "first_token";
    totalController.abort();
  }, firstTokenTimeoutMs);
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    clearTimeout(totalTimer);
    if (firstTokenTimer) { clearTimeout(firstTokenTimer); firstTokenTimer = null; }
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  };

  const markTokenReceived = () => {
    if (firstTokenTimer) {
      clearTimeout(firstTokenTimer);
      firstTokenTimer = null;
    }
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timeoutReason = "idle";
      totalController.abort();
    }, idleTimeoutMs);
  };

  emit({
    requestId,
    type: "start",
    payload: {
      request_id: requestId,
      source,
      provider_name: provider.name,
      model: provider.model,
      streaming: provider.supportsStreaming,
    },
  });

  try {
    const url = `${normalizeBaseUrl(provider.baseUrl)}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers: buildAuthHeaders(provider.apiKey),
      body: JSON.stringify({
        model: provider.model,
        stream: provider.supportsStreaming,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPayload },
        ],
      }),
      signal: totalController.signal,
    });

    if (!res.ok) {
      const code = res.status === 401 || res.status === 403
        ? "ai_auth_failed"
        : res.status === 429
          ? "ai_busy"
          : "ai_generation_failed";
      emit({
        requestId,
        type: "error",
        payload: {
          code,
          error: `Provider returned HTTP ${res.status}`,
          retryable: res.status === 429 || res.status >= 500,
          stage: "before_output",
        },
      });
      return;
    }

    let rawContent = "";
    let sentTitleLen = 0;
    let sentBodyLen = 0;

    if (provider.supportsStreaming && res.body && res.headers.get("content-type")?.includes("text/event-stream")) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let lineBuffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          lineBuffer += decoder.decode(value, { stream: true });
          const lines = lineBuffer.split(/\r?\n/);
          lineBuffer = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const payloadStr = trimmed.slice(5).trim();
            if (!payloadStr || payloadStr === "[DONE]") continue;
            let chunk: { choices?: Array<{ delta?: { content?: string } }> } | null = null;
            try {
              chunk = JSON.parse(payloadStr) as { choices?: Array<{ delta?: { content?: string } }> };
            } catch {
              continue;
            }
            const delta = chunk?.choices?.[0]?.delta?.content;
            if (typeof delta !== "string" || delta.length === 0) continue;
            markTokenReceived();
            rawContent += delta;

            if (feature === "optimize_description") {
              const currentText = extractIncrementalStringField(rawContent, "text");
              if (currentText.length > sentBodyLen) {
                const diff = currentText.slice(sentBodyLen);
                sentBodyLen = currentText.length;
                emittedOutput = true;
                emit({ requestId, type: "text_delta", payload: { text: diff } });
              }
            } else if (feature === "prepare_draft") {
              const currentTitle = extractIncrementalStringField(rawContent, "title");
              if (currentTitle.length > sentTitleLen) {
                const diff = currentTitle.slice(sentTitleLen);
                sentTitleLen = currentTitle.length;
                emittedOutput = true;
                emit({ requestId, type: "title_delta", payload: { text: diff } });
              }
              const currentDesc = extractIncrementalStringField(rawContent, "description");
              if (currentDesc.length > sentBodyLen) {
                const diff = currentDesc.slice(sentBodyLen);
                sentBodyLen = currentDesc.length;
                emittedOutput = true;
                emit({ requestId, type: "text_delta", payload: { text: diff } });
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const jsonBody = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      rawContent = jsonBody?.choices?.[0]?.message?.content ?? "";
      markTokenReceived();
    }

    clearTimers();
    const cleaned = stripCodeFences(rawContent);
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      emit({
        requestId,
        type: "error",
        payload: {
          code: "ai_invalid_output",
          error: "Model returned invalid JSON",
          retryable: !emittedOutput,
          stage: emittedOutput ? "after_output" : "before_output",
        },
      });
      return;
    }

    if (feature === "optimize_description") {
      const obj = parsed as { text?: unknown; questions?: unknown };
      const result = {
        text: typeof obj?.text === "string" ? obj.text : "",
        questions: Array.isArray(obj?.questions)
          ? obj.questions.filter((q): q is string => typeof q === "string")
          : [],
      };
      if (!validateDescriptionAssistResult(input.text, result)) {
        emit({
          requestId,
          type: "error",
          payload: {
            code: "ai_invalid_output",
            error: "Model output failed protected markdown validation",
            retryable: !emittedOutput,
            stage: emittedOutput ? "after_output" : "before_output",
          },
        });
        return;
      }
      emit({ requestId, type: "done", payload: result });
      return;
    }

    if (feature === "prepare_draft") {
      const obj = parsed as { title?: unknown; description?: unknown; criteria?: unknown };
      const criteria = Array.isArray(obj?.criteria)
        ? obj.criteria
            .filter((c): c is { text: string; source: string } =>
              Boolean(c) && typeof (c as { text?: unknown }).text === "string" && typeof (c as { source?: unknown }).source === "string",
            )
            .map((c) => ({ text: c.text.trim(), source: c.source.trim() }))
        : [];
      const result = {
        title: typeof obj?.title === "string" ? obj.title.trim() : "",
        description: typeof obj?.description === "string" ? obj.description : "",
        criteria,
      };
      if (!validatePrepareDraftResult(input.text, result)) {
        emit({
          requestId,
          type: "error",
          payload: {
            code: "ai_invalid_output",
            error: "Draft output failed markdown or attribution validation",
            retryable: !emittedOutput,
            stage: emittedOutput ? "after_output" : "before_output",
          },
        });
        return;
      }
      criteria.forEach((c, index) => {
        emit({ requestId, type: "criterion", payload: { index, text: c.text, source: c.source } });
      });
      emit({ requestId, type: "done", payload: result });
      return;
    }

    if (feature === "repair_mermaid") {
      const obj = parsed as { chart?: unknown };
      const rawChart = typeof obj?.chart === "string" ? obj.chart.trim() : "";
      const chart = rawChart
        .replace(/^```(?:mermaid)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      if (!chart) {
        emit({
          requestId,
          type: "error",
          payload: {
            code: "ai_invalid_output",
            error: "Model output did not include a repaired Mermaid chart",
            retryable: !emittedOutput,
            stage: emittedOutput ? "after_output" : "before_output",
          },
        });
        return;
      }
      emit({ requestId, type: "done", payload: { chart } });
      return;
    }

    // recommend_creators: return ref + evidence pairs for mandatory server-side verification.
    const obj = parsed as { recommendations?: unknown };
    const candidates = Array.isArray(obj?.recommendations)
      ? obj.recommendations
          .filter((r): r is { ref: string; evidence: string } =>
            Boolean(r) && typeof (r as { ref?: unknown }).ref === "string" && typeof (r as { evidence?: unknown }).evidence === "string",
          )
          .map((r) => ({ ref: r.ref.trim(), evidence: r.evidence.trim() }))
      : [];
    emit({
      requestId,
      type: "progress",
      payload: { stage: "verifying", elapsed_ms: Number(new Date()) - startedAt },
    });
    emit({ requestId, type: "done", payload: { candidates } });
  } catch (err) {
    clearTimers();
    if (signal.aborted) {
      return;
    }
    const code =
      timeoutReason === "first_token" ? "ai_first_token_timeout"
      : timeoutReason === "idle" ? "ai_idle_timeout"
      : timeoutReason === "total" ? "ai_timeout"
      : "ai_generation_failed";
    emit({
      requestId,
      type: "error",
      payload: {
        code,
        error: err instanceof Error ? err.message : "Model request failed",
        retryable: !emittedOutput,
        stage: emittedOutput ? "after_output" : "before_output",
      },
    });
  } finally {
    clearTimers();
    signal.removeEventListener("abort", onParentAbort);
  }
}
