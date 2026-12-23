// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AgentTask } from "@multica/core/types";
import type { TaskMessagePayload } from "@multica/core/types/events";
import { buildTimeline } from "../../../common/task-transcript/build-timeline";
import { buildSemanticStages } from "./build-execution-trace";

const BASE_TS = Date.parse("2026-12-23T00:00:00.000Z");

function buildRealisticTaskMessages(count = 500): TaskMessagePayload[] {
  const msgs: TaskMessagePayload[] = [];
  const bigChunk = "PASS src/auth/session.spec.ts (1.42s) - concurrency verified without leaks\n".repeat(55); // ~4KB
  const fakeBase64 = `data:image/png;base64,${"A".repeat(150_000)}`;

  let seq = 1;
  while (msgs.length < count) {
    const idx = msgs.length;
    const createdAt = new Date(BASE_TS + seq * 300).toISOString();

    if (idx % 5 === 0) {
      msgs.push({
        task_id: "task-bench-1",
        issue_id: "issue-bench-1",
        seq: seq++,
        type: "thinking",
        content: `Inspecting race condition branch #${idx} and validating mutex scope... `,
        created_at: createdAt,
      });
      continue;
    }

    if (idx % 5 === 1 && msgs.length + 1 < count) {
      const toolKind = idx % 3;
      const tool = toolKind === 0 ? "Bash" : toolKind === 1 ? "Edit" : "Read";
      const input =
        toolKind === 0
          ? { command: `go test -race ./internal/auth/... # run ${idx}` }
          : toolKind === 1
            ? { file_path: `server/internal/auth/session_${idx % 8}.go`, old_string: "a", new_string: "b" }
            : { file_path: `server/internal/auth/file_${idx % 12}.go` };

      msgs.push({
        task_id: "task-bench-1",
        issue_id: "issue-bench-1",
        seq: seq++,
        type: "tool_use",
        tool,
        input,
        created_at: createdAt,
      });

      const isImageOutput = idx === 101 || idx === 301;
      msgs.push({
        task_id: "task-bench-1",
        issue_id: "issue-bench-1",
        seq: seq++,
        type: "tool_result",
        tool,
        output: isImageOutput ? fakeBase64 : bigChunk,
        created_at: new Date(BASE_TS + seq * 300).toISOString(),
      });
      continue;
    }

    msgs.push({
      task_id: "task-bench-1",
      issue_id: "issue-bench-1",
      seq: seq++,
      type: "text",
      content: `Progress update segment ${idx}: verified handler isolation. `,
      created_at: createdAt,
    });
  }

  return msgs.slice(0, count);
}

const BENCH_TASK: AgentTask = {
  id: "task-bench-1",
  agent_id: "agent-1",
  runtime_id: "runtime-1",
  issue_id: "issue-bench-1",
  status: "running",
  priority: 0,
  started_at: new Date(BASE_TS).toISOString(),
  created_at: new Date(BASE_TS).toISOString(),
} as AgentTask;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[index]!;
}

describe("execution trace streaming performance benchmark", () => {
  it("measures 100 streaming flushes over a 500-message run", () => {
    const fullMessages = buildRealisticTaskMessages(500);
    // Simulate a live stream growing from 400 -> 500 messages (100 frames at 40ms cadence).
    let stream = fullMessages.slice(0, 400);
    // Warm up JIT once.
    buildSemanticStages(buildTimeline(stream), BENCH_TASK, BASE_TS + 200_000);

    const frameDurationsMs: number[] = [];
    let lastTraceStageCount = 0;

    for (let i = 400; i < 500; i += 1) {
      stream = [...stream, fullMessages[i]!];
      const t0 = performance.now();
      const items = buildTimeline(stream);
      const trace = buildSemanticStages(items, BENCH_TASK, BASE_TS + i * 350);
      const dt = performance.now() - t0;
      frameDurationsMs.push(dt);
      lastTraceStageCount = trace.stages.length;
    }

    const sorted = [...frameDurationsMs].sort((a, b) => a - b);
    const totalMs = frameDurationsMs.reduce((sum, v) => sum + v, 0);
    const avgMs = totalMs / frameDurationsMs.length;
    const p50Ms = percentile(sorted, 0.5);
    const p95Ms = percentile(sorted, 0.95);
    const maxMs = sorted[sorted.length - 1] ?? 0;

    console.log(
      `[BENCH execution-trace 500msgs x 100flushes] total=${totalMs.toFixed(2)}ms avg=${avgMs.toFixed(3)}ms p50=${p50Ms.toFixed(3)}ms p95=${p95Ms.toFixed(3)}ms max=${maxMs.toFixed(3)}ms`,
    );

    expect(lastTraceStageCount).toBeGreaterThan(0);
    expect(frameDurationsMs).toHaveLength(100);
  });
});
