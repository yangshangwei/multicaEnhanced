import { z } from "zod";
import type {
  IssueCreatorRecommendation,
  OptimizeIssueDescriptionResponse,
  PrepareIssueDraftResponse,
  RecommendIssueCreatorsResponse,
} from "../types";
import { parseWithFallback } from "./schema";
import {
  OptimizeIssueDescriptionResponseSchema,
  PrepareIssueDraftResponseSchema,
  RecommendIssueCreatorsResponseSchema,
} from "./schemas";

export const AI_ASSIST_RECOMMEND_TIMEOUT_MS = 18_000;
export const AI_ASSIST_OPTIMIZE_TIMEOUT_MS = 48_000;
export const AI_ASSIST_DRAFT_TIMEOUT_MS = 48_000;

export type AIAssistErrorKind = "aborted" | "unavailable" | "busy" | "timeout" | "failed";

export interface ClassifiedAIAssistError {
  kind: AIAssistErrorKind;
  code?: string;
  stage: "before_output" | "after_output";
  retryable: boolean;
}

export function classifyAIAssistError(error: unknown): ClassifiedAIAssistError {
  if (error instanceof Error && error.name === "AbortError") {
    return { kind: "aborted", stage: "before_output", retryable: false };
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return { kind: "timeout", code: "ai_timeout", stage: "before_output", retryable: true };
  }
  const maybeApi = error as {
    status?: number;
    body?: { code?: string; stage?: "before_output" | "after_output"; retryable?: boolean };
  } | null;
  const status = typeof maybeApi?.status === "number" ? maybeApi.status : undefined;
  const code = typeof maybeApi?.body?.code === "string" ? maybeApi.body.code : undefined;
  const stage = maybeApi?.body?.stage === "after_output" ? "after_output" : "before_output";
  const retryable = typeof maybeApi?.body?.retryable === "boolean" ? maybeApi.body.retryable : true;

  if (status === 503 || status === 404 || code === "ai_unavailable") {
    return { kind: "unavailable", code: code ?? "ai_unavailable", stage, retryable: false };
  }
  if (status === 429 || code === "ai_busy") {
    return { kind: "busy", code: code ?? "ai_busy", stage, retryable: true };
  }
  if (
    status === 504
    || code === "ai_timeout"
    || code === "ai_first_token_timeout"
    || code === "ai_idle_timeout"
  ) {
    return { kind: "timeout", code: code ?? "ai_timeout", stage, retryable: true };
  }
  return { kind: "failed", code, stage, retryable };
}

export const AIAssistStartEventSchema = z.object({
  request_id: z.string().optional().default(""),
  source: z.enum(["server", "local", "gateway"]).optional().default("server"),
  provider_name: z.string().optional().default("server"),
  model: z.string().optional().default(""),
  streaming: z.boolean().optional().default(true),
});
export type AIAssistStartEvent = z.infer<typeof AIAssistStartEventSchema>;

export const AIAssistProgressEventSchema = z.object({
  stage: z.enum(["connecting", "generating", "verifying"]),
  elapsed_ms: z.number().nonnegative().optional().default(0),
});
export type AIAssistProgressEvent = z.infer<typeof AIAssistProgressEventSchema>;

export const AIAssistCriterionEventSchema = z.object({
  index: z.number().int().nonnegative(),
  text: z.string().refine((value) => value.trim().length > 0 && !/[\r\n\u2028\u2029]/u.test(value) && Array.from(value).length <= 500),
  source: z.string().refine((value) => value.trim().length > 0 && Array.from(value).length <= 500),
});
export type AIAssistCriterionEvent = z.infer<typeof AIAssistCriterionEventSchema>;

export const AIAssistRecommendationEventSchema = z.object({
  index: z.number().int().nonnegative(),
  actor_type: z.enum(["agent", "squad"]),
  actor_id: z.string().uuid().transform((id) => id.toLowerCase()),
  reason: z.string().refine((reason) => reason.trim().length > 0 && Array.from(reason).length <= 240),
});
export type AIAssistRecommendationEvent = z.infer<typeof AIAssistRecommendationEventSchema>;

export const AIAssistErrorEventSchema = z.object({
  code: z.string(),
  error: z.string().optional().default(""),
  retryable: z.boolean().optional().default(true),
  stage: z.enum(["before_output", "after_output"]).optional(),
});
export type AIAssistErrorEvent = z.infer<typeof AIAssistErrorEventSchema>;

export class AIAssistStreamError extends Error {
  constructor(
    readonly code = "ai_invalid_output",
    readonly stage: "before_output" | "after_output" = "before_output",
    readonly retryable = true,
  ) {
    // Neither model output nor server-supplied messages belong in diagnostics.
    super("AI optimization stream failed");
    this.name = "IssueDescriptionStreamError";
  }
}

export interface AIAssistStreamCommonOptions {
  signal?: AbortSignal;
  onStart?: (event: AIAssistStartEvent) => void;
  onProgress?: (event: AIAssistProgressEvent) => void;
}

export interface PrepareDraftStreamOptions extends AIAssistStreamCommonOptions {
  sourceText: string;
  onTitle?: (title: string) => void;
  onDescription?: (description: string) => void;
  onCriterion?: (criterion: AIAssistCriterionEvent) => void;
}

export interface RecommendCreatorsStreamOptions extends AIAssistStreamCommonOptions {
  onRecommendation?: (recommendation: AIAssistRecommendationEvent) => void;
}

export interface OptimizeDescriptionStreamOptions extends AIAssistStreamCommonOptions {
  onText?: (text: string) => void;
}

const DeltaPayloadSchema = z.object({ text: z.string() });

async function readSSEStream<T>(
  response: Response,
  endpoint: string,
  doneSchema: z.ZodType<T>,
  handlers: {
    signal?: AbortSignal;
    onStart?: (event: AIAssistStartEvent) => void;
    onProgress?: (event: AIAssistProgressEvent) => void;
    onEvent?: (event: string, data: unknown) => void;
    validateDone?: (result: T) => boolean;
  },
): Promise<T> {
  if (!response.body) throw new AIAssistStreamError();
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const checkAbort = () => {
    if (!handlers.signal?.aborted) return;
    const reason = handlers.signal.reason;
    if (reason instanceof Error && reason.name === "TimeoutError") {
      throw reason;
    }
    throw new DOMException("Aborted", "AbortError");
  };
  handlers.signal?.addEventListener("abort", cancel, { once: true });
  let buffer = "";
  let event = "";
  let dataLines: string[] = [];
  let eventSize = 0;
  let totalBytes = 0;
  let emittedOutput = false;

  const markEmitted = () => {
    emittedOutput = true;
  };

  const dispatch = (): T | undefined => {
    checkAbort();
    if (!dataLines.length || !event) return;
    const knownEvents = ["start", "progress", "title_delta", "text_delta", "criterion", "recommendation", "done", "error"];
    if (!knownEvents.includes(event)) return;
    let data: unknown;
    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      throw new AIAssistStreamError("ai_invalid_output", emittedOutput ? "after_output" : "before_output");
    }
    if (event === "start") {
      const parsed = parseWithFallback<AIAssistStartEvent | null>(data, AIAssistStartEventSchema, null, { endpoint, redact: true });
      if (parsed) {
        checkAbort();
        handlers.onStart?.(parsed);
      }
      return;
    }
    if (event === "progress") {
      const parsed = parseWithFallback<AIAssistProgressEvent | null>(data, AIAssistProgressEventSchema, null, { endpoint, redact: true });
      if (parsed) {
        checkAbort();
        handlers.onProgress?.(parsed);
      }
      return;
    }
    if (event === "error") {
      const parsed = parseWithFallback<AIAssistErrorEvent | null>(data, AIAssistErrorEventSchema, null, { endpoint, redact: true });
      if (!parsed) throw new AIAssistStreamError("ai_invalid_output", emittedOutput ? "after_output" : "before_output");
      throw new AIAssistStreamError(parsed.code, parsed.stage ?? (emittedOutput ? "after_output" : "before_output"), parsed.retryable);
    }
    if (event === "done") {
      const parsed = parseWithFallback<T | null>(data, doneSchema, null, { endpoint, redact: true });
      if (!parsed || (handlers.validateDone && !handlers.validateDone(parsed))) {
        throw new AIAssistStreamError("ai_invalid_output", emittedOutput ? "after_output" : "before_output");
      }
      return parsed;
    }
    markEmitted();
    checkAbort();
    handlers.onEvent?.(event, data);
    return;
  };

  try {
    for (;;) {
      checkAbort();
      const chunk = await reader.read();
      checkAbort();
      if (chunk.done) {
        throw new AIAssistStreamError("ai_invalid_output", emittedOutput ? "after_output" : "before_output");
      }
      totalBytes += chunk.value.byteLength;
      if (totalBytes > 2 * 1024 * 1024) {
        throw new AIAssistStreamError("ai_invalid_output", emittedOutput ? "after_output" : "before_output");
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        eventSize += line.length;
        if (eventSize > 256 * 1024) {
          throw new AIAssistStreamError("ai_invalid_output", emittedOutput ? "after_output" : "before_output");
        }
        if (!line) {
          const result = dispatch();
          if (result !== undefined) return result;
          event = "";
          dataLines = [];
          eventSize = 0;
        } else if (line.startsWith("event:")) {
          event = line.slice(6).replace(/^ /, "");
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
        }
      }
      if (buffer.length + eventSize > 256 * 1024) {
        throw new AIAssistStreamError("ai_invalid_output", emittedOutput ? "after_output" : "before_output");
      }
    }
  } catch (error) {
    checkAbort();
    if (error instanceof AIAssistStreamError) throw error;
    throw new AIAssistStreamError("ai_generation_failed", emittedOutput ? "after_output" : "before_output");
  } finally {
    handlers.signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

/** Decode optimize-description SSE stream. Only done is adoptable. */
export async function readOptimizeDescriptionStream(
  response: Response,
  options: OptimizeDescriptionStreamOptions = {},
): Promise<OptimizeIssueDescriptionResponse> {
  let text = "";
  const endpoint = "POST /api/issues/optimize-description stream";
  return readSSEStream(response, endpoint, OptimizeIssueDescriptionResponseSchema, {
    signal: options.signal,
    onStart: options.onStart,
    onProgress: options.onProgress,
    onEvent: (event, data) => {
      if (event !== "text_delta") return;
      const parsed = parseWithFallback<z.infer<typeof DeltaPayloadSchema> | null>(data, DeltaPayloadSchema, null, { endpoint, redact: true });
      if (!parsed) throw new AIAssistStreamError();
      text += parsed.text;
      if (text.length > 120000) throw new AIAssistStreamError();
      options.onText?.(text);
    },
  });
}

/** Decode prepare-draft SSE stream. Only validated done is adoptable. */
export async function readPrepareDraftStream(
  response: Response,
  options: PrepareDraftStreamOptions,
): Promise<PrepareIssueDraftResponse> {
  let title = "";
  let description = "";
  const endpoint = "POST /api/issues/prepare-draft stream";
  return readSSEStream(response, endpoint, PrepareIssueDraftResponseSchema, {
    signal: options.signal,
    onStart: options.onStart,
    onProgress: options.onProgress,
    onEvent: (event, data) => {
      if (event === "title_delta") {
        const parsed = parseWithFallback<z.infer<typeof DeltaPayloadSchema> | null>(data, DeltaPayloadSchema, null, { endpoint, redact: true });
        if (!parsed) throw new AIAssistStreamError();
        title += parsed.text;
        if (title.length > 2000) throw new AIAssistStreamError();
        options.onTitle?.(title);
        return;
      }
      if (event === "text_delta") {
        const parsed = parseWithFallback<z.infer<typeof DeltaPayloadSchema> | null>(data, DeltaPayloadSchema, null, { endpoint, redact: true });
        if (!parsed) throw new AIAssistStreamError();
        description += parsed.text;
        if (description.length > 120000) throw new AIAssistStreamError();
        options.onDescription?.(description);
        return;
      }
      if (event === "criterion") {
        const parsed = parseWithFallback<AIAssistCriterionEvent | null>(data, AIAssistCriterionEventSchema, null, { endpoint, redact: true });
        if (!parsed || !options.sourceText.includes(parsed.source)) return;
        options.onCriterion?.(parsed);
      }
    },
    validateDone: (result) => !result.criteria.some(({ source }) => !options.sourceText.includes(source)),
  });
}

/** Decode recommend-creators SSE stream. Only TOCTOU-verified done is adoptable. */
export async function readRecommendCreatorsStream(
  response: Response,
  options: RecommendCreatorsStreamOptions = {},
): Promise<RecommendIssueCreatorsResponse> {
  const endpoint = "POST /api/issues/recommend-creators stream";
  const seen = new Set<string>();
  return readSSEStream(response, endpoint, RecommendIssueCreatorsResponseSchema, {
    signal: options.signal,
    onStart: options.onStart,
    onProgress: options.onProgress,
    onEvent: (event, data) => {
      if (event !== "recommendation") return;
      const parsed = parseWithFallback<AIAssistRecommendationEvent | null>(data, AIAssistRecommendationEventSchema, null, { endpoint, redact: true });
      if (!parsed) return;
      const key = `${parsed.actor_type}:${parsed.actor_id}`;
      if (seen.has(key) || seen.size >= 3) return;
      seen.add(key);
      options.onRecommendation?.(parsed);
    },
  });
}

export type ProvisionalRecommendation = IssueCreatorRecommendation;
