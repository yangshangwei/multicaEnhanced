// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AIAssistStreamIpcEvent } from "../../shared/ai-assist";
import { executeProviderAIAssist, type ResolvedProviderTarget } from "./executor";

const PROVIDER: ResolvedProviderTarget = {
  id: "local-ollama",
  name: "Local Ollama",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen2.5:14b",
  apiKey: "",
  timeoutSec: 30,
  maxRetries: 0,
  supportsStreaming: false,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("executeProviderAIAssist — repair_mermaid", () => {
  it("strips accidental markdown fences and emits done with repaired chart", async () => {
    const fixedChart = 'flowchart LR\n  A["parse(input)"] --> B["Done"]';
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  chart: `\`\`\`mermaid\n${fixedChart}\n\`\`\``,
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const events: AIAssistStreamIpcEvent[] = [];
    await executeProviderAIAssist({
      requestId: "req-mermaid-1",
      feature: "repair_mermaid",
      provider: PROVIDER,
      input: { text: "flowchart LR\n  A[parse(input)] --> B[Done]", error: "Parse error" },
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.messages[0].content).toContain("htmlLabels: false");
    expect(body.messages[1].content).toContain("Parse error");

    const doneEvent = events.find((e) => e.type === "done");
    expect(doneEvent).toEqual({
      requestId: "req-mermaid-1",
      type: "done",
      payload: { chart: fixedChart },
    });
  });

  it("emits ai_invalid_output when the repaired chart is empty", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ chart: "   " }) } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const events: AIAssistStreamIpcEvent[] = [];
    await executeProviderAIAssist({
      requestId: "req-mermaid-2",
      feature: "repair_mermaid",
      provider: PROVIDER,
      input: { text: "broken", error: "Parse error" },
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    });

    const errEvent = events.find((e) => e.type === "error");
    expect(errEvent).toMatchObject({
      requestId: "req-mermaid-2",
      type: "error",
      payload: { code: "ai_invalid_output" },
    });
  });
});
