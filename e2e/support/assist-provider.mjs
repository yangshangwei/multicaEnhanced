// Deterministic OpenAI-compatible fixture for issue-assist E2E & fault simulation.
// Supports both marker-driven scenarios (for issue-assist-flow.spec.ts) and
// dynamic control endpoints (/health, /requests, /__control, /__reset, /v1/models).
import http from "node:http";

const records = [];
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const firstQuestion = "Who writes and reads the weekly report?";
const secondQuestion = "Should reports be written manually or generated from task progress?";

const providerName = process.env.E2E_ASSIST_PROVIDER_NAME || "controlled-e2e";
const defaultModel = process.env.E2E_ASSIST_MODEL_ID || "e2e-assist-model";
const expectedApiKey = process.env.E2E_ASSIST_EXPECTED_KEY || "";

let control = {
  mode: "ok", // ok | http_401 | http_429 | http_500 | http_502 | http_503 | http_504 | invalid_json | first_token_delay | idle_stall | mid_stream_drop | utf8_split | non_stream
  firstTokenDelayMs: 0,
  chunkDelayMs: 15,
  stallMs: 4000,
  failCount: 0, // if > 0, apply failure mode for the next N requests then revert to ok
};

function prepareDraft(text) {
  if (text.includes("邀请") && text.includes("7 天后失效")) {
    const channels = ["发送邮件和复制链接", "邮件邀请和复制链接", "邮件和链接"].find((phrase) => text.includes(phrase));
    return {
      title: channels ? "支持通过邮件和链接邀请项目成员" : "设置成员邀请链接的有效期",
      description: channels ? "在项目成员页新增邀请入口，支持两种邀请方式。" : "为成员邀请链接设置有效期。",
      criteria: [
        ...(channels ? [{ text: "可通过邮件邀请，也可复制邀请链接", source: channels }] : []),
        { text: "邀请链接 7 天后失效", source: "7 天后失效" },
      ],
    };
  }
  const quote = "show completed tasks";
  return {
    title: "Build weekly team reports",
    description: "Create a weekly report for the team.",
    criteria: text.includes(quote) ? [{ text: "Include completed tasks in the report", source: quote }] : [],
  };
}

function resolveMode(source) {
  if (source.includes("E2E_ASSIST_HTTP_401")) return "http_401";
  if (source.includes("E2E_ASSIST_HTTP_429")) return "http_429";
  if (source.includes("E2E_ASSIST_HTTP_500")) return "http_500";
  if (source.includes("E2E_ASSIST_HTTP_502")) return "http_502";
  if (source.includes("E2E_ASSIST_HTTP_503")) return "http_503";
  if (source.includes("E2E_ASSIST_HTTP_504")) return "http_504";
  if (source.includes("E2E_ASSIST_FAIL")) return "invalid_json";
  if (source.includes("E2E_ASSIST_MID_STREAM_DROP")) return "mid_stream_drop";
  if (source.includes("E2E_ASSIST_IDLE_STALL")) return "idle_stall";
  if (source.includes("E2E_ASSIST_UTF8_SPLIT")) return "utf8_split";
  if (source.includes("E2E_ASSIST_NON_STREAM")) return "non_stream";
  if (source.includes("E2E_ASSIST_FIRST_TOKEN_DELAY")) return "first_token_delay";
  if (control.mode !== "ok") {
    const activeMode = control.mode;
    if (control.failCount > 0) {
      control.failCount -= 1;
      if (control.failCount === 0) control.mode = "ok";
    }
    return activeMode;
  }
  return "ok";
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => resolve(raw));
    request.on("error", reject);
  });
}

function writeRawSseChunk(response, content) {
  const chunk = { choices: [{ delta: { content }, finish_reason: null }] };
  response.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

const server = http.createServer(async (request, response) => {
  if (request.url === "/health") {
    response.end("ok");
    return;
  }
  if (request.url === "/requests") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(records));
    return;
  }
  if (request.url === "/__reset" && request.method === "POST") {
    records.length = 0;
    control = { mode: "ok", firstTokenDelayMs: 0, chunkDelayMs: 15, stallMs: 4000, failCount: 0 };
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (request.url === "/__control" && request.method === "POST") {
    try {
      const patch = JSON.parse((await readBody(request)) || "{}");
      control = { ...control, ...patch };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true, control }));
    } catch {
      response.writeHead(400).end();
    }
    return;
  }

  if (expectedApiKey) {
    const auth = request.headers.authorization || "";
    if (auth !== `Bearer ${expectedApiKey}`) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Invalid API key", type: "invalid_request_error", code: "invalid_api_key" } }));
      return;
    }
  }

  if (request.method === "GET" && (request.url === "/v1/models" || request.url === "/models")) {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      object: "list",
      data: [
        { id: defaultModel, object: "model", owned_by: providerName },
        { id: `${defaultModel}-fast`, object: "model", owned_by: providerName },
      ],
    }));
    return;
  }

  let raw = "";
  try {
    raw = await readBody(request);
  } catch {
    response.writeHead(400).end();
    return;
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    response.writeHead(400).end();
    return;
  }

  const isChatTitle = body.messages?.some((entry) =>
    entry.role === "system" && entry.content?.startsWith("You write a very short title"));
  if (isChatTitle) {
    // Let server chat-title generation fall back silently so test-assigned
    // conversation titles are not overwritten with issue-assist JSON payloads.
    response.writeHead(501, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "Chat title generation is not mocked by assist-provider", code: "unsupported_prompt" } }));
    return;
  }

  const message = body.messages?.findLast((entry) => entry.role === "user");
  let input;
  try {
    input = JSON.parse(message?.content ?? "{}");
  } catch {
    input = { text: message?.content ?? "" };
  }
  // Tiptap escapes underscores when serializing the scenario markers.
  const source = (input.text ?? "").replaceAll("\\_", "_");
  const isDraft = body.messages?.some((entry) =>
    entry.role === "system" && entry.content?.startsWith("Prepare a task draft for the user to review."));
  const mode = resolveMode(source);
  records.push({ mode: input.mode, text: source, stream: body.stream, faultMode: mode, provider: providerName });

  const httpMatch = /^http_(\d{3})$/.exec(mode);
  if (httpMatch) {
    const status = Number(httpMatch[1]);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `Simulated HTTP ${status}`, code: mode } }));
    return;
  }

  const questions = source.includes("E2E_ASSIST_ZERO")
    ? []
    : source.includes("E2E_ASSIST_ONE") ? [firstQuestion] : [firstQuestion, secondQuestion];
  // The same disposable API can also exercise recommendation-to-submit.
  const recommendation = Array.isArray(input.candidates) && input.candidates.find(
    (candidate) => candidate.description_excerpt?.includes("Diagnose refund failures and verify fixes."),
  );
  const output = recommendation
    ? JSON.stringify({ recommendations: [{ ref: recommendation.ref, evidence: "Diagnose refund failures and verify fixes." }] })
    : mode === "invalid_json"
    ? "{invalid-json"
    : JSON.stringify(isDraft ? prepareDraft(input.text) : { text: "Build a team weekly report feature.", questions });

  if (source.includes("E2E_ASSIST_DELAY")) {
    await wait(3000);
  } else if (mode === "first_token_delay") {
    await wait(control.firstTokenDelayMs > 0 ? control.firstTokenDelayMs : 3500);
  } else if (control.firstTokenDelayMs > 0) {
    await wait(control.firstTokenDelayMs);
  }

  if (body.stream && mode !== "non_stream") {
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    if (mode === "mid_stream_drop") {
      writeRawSseChunk(response, output.slice(0, Math.min(28, output.length)));
      await wait(25);
      response.socket?.destroy();
      return;
    }
    if (mode === "idle_stall") {
      writeRawSseChunk(response, output.slice(0, Math.min(28, output.length)));
      await wait(control.stallMs);
      if (!response.destroyed) response.end();
      return;
    }
    if (mode === "utf8_split") {
      const utf8Payload = Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: output }, finish_reason: null }] })}\n\n`, "utf8");
      // Split deliberately at 5-byte boundaries to slice multi-byte Chinese UTF-8 sequences.
      for (let offset = 0; offset < utf8Payload.length; offset += 5) {
        if (response.destroyed) return;
        response.write(utf8Payload.subarray(offset, offset + 5));
        await wait(5);
      }
      const terminal = { choices: [{ delta: {}, finish_reason: "stop" }] };
      response.end(`data: ${JSON.stringify(terminal)}\n\ndata: [DONE]\n\n`);
      return;
    }
    for (let offset = 0; offset < output.length; offset += 30) {
      if (response.destroyed) return;
      writeRawSseChunk(response, output.slice(offset, offset + 30));
      await wait(control.chunkDelayMs);
    }
    const terminal = { choices: [{ delta: {}, finish_reason: "stop" }] };
    response.end(`data: ${JSON.stringify(terminal)}\n\ndata: [DONE]\n\n`);
  } else {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: output }, finish_reason: "stop" }] }));
  }
});

const port = Number(process.env.E2E_ASSIST_PROVIDER_PORT || 14592);
server.listen(port, "127.0.0.1", () => console.log(`Controlled E2E provider (${providerName}): ${port}`));
