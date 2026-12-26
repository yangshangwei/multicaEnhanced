// @vitest-environment node
import { describe, expect, it, vi, afterEach } from "vitest";
import { ApiClient } from "./client";

describe("ApiClient task messages & batch checkpoints", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("serializes since and mode=summary on listTaskMessages", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = new ApiClient("http://localhost:8080");
    await client.listTaskMessages("task-1", { workspaceId: "ws-1", since: 42, mode: "summary" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:8080/api/tasks/task-1/messages?since=42&mode=summary");
  });

  it("fetches single full task message by seq", async () => {
    const payload = { task_id: "task-1", issue_id: "issue-1", seq: 14, type: "tool_result", output: "full output" };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = new ApiClient("http://localhost:8080");
    const res = await client.getTaskMessage("task-1", 14, { workspaceId: "ws-1" });

    expect(res.output).toBe("full output");
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:8080/api/tasks/task-1/messages/14");
  });

  it("deduplicates task_ids and parses valid batch checkpoints response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          "t-1": [
            {
              id: "cp-1",
              workspace_id: "ws-1",
              task_id: "t-1",
              issue_id: "i-1",
              seq: 5,
              stage_kind: "implement",
              label: "edit",
              git_snapshot_sha: "",
              git_ref: "",
              tree_oid: "",
              base_tree_oid: "",
              changed_files_count: 1,
              summary_json: {},
              status: "context_only",
              created_at: "2026-12-23T00:00:00Z",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = new ApiClient("http://localhost:8080");
    const res = await client.listTaskCheckpointsBatch(["t-1", "t-1", "t-2"], { workspaceId: "ws-1" });

    expect(Object.keys(res)).toEqual(["t-1"]);
    expect(res["t-1"]).toHaveLength(1);
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:8080/api/task-checkpoints?task_ids=t-1%2Ct-2");
  });

  it("falls back safely on malformed batch checkpoints response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify("not-an-object"), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = new ApiClient("http://localhost:8080");
    const res = await client.listTaskCheckpointsBatch(["t-1"], { workspaceId: "ws-1" });

    expect(res).toEqual({});
  });

  it("falls back to empty array on malformed listTaskMessages response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ unexpected: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = new ApiClient("http://localhost:8080");
    const res = await client.listTaskMessages("task-1", { workspaceId: "ws-1" });

    expect(res).toEqual([]);
  });

  it("throws a controlled error on malformed getTaskMessage response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ broken: "payload" }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = new ApiClient("http://localhost:8080");
    await expect(client.getTaskMessage("task-1", 14, { workspaceId: "ws-1" })).rejects.toThrow(
      "Invalid task message response",
    );
  });

  it("skips network call when taskIds is empty", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    const client = new ApiClient("http://localhost:8080");
    const res = await client.listTaskCheckpointsBatch([], { workspaceId: "ws-1" });

    expect(res).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
