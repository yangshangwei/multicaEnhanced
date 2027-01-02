// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "../api";
import { setCurrentWorkspace } from "../platform/workspace-storage";

afterEach(() => { vi.unstubAllGlobals(); setCurrentWorkspace(null, null); });

it("parses the admin endpoint before returning permission data", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ role: "super_admin" }), { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  expect(await new ApiClient("https://admin.example").getAdminMe({ signal: controller.signal })).toBeNull();
  expect(fetch).toHaveBeenCalledWith("https://admin.example/api/admin/me", expect.objectContaining({ credentials: "include", signal: expect.any(AbortSignal) }));
});

it("retains the forbidden status for the independent admin guard", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Forbidden", code: "admin_forbidden" }), { status: 403 })));
  await expect(new ApiClient("").getAdminMe()).rejects.toMatchObject({ status: 403 });
});

it("never inherits workspace routing headers even when a stale route mirror exists", async () => {
  setCurrentWorkspace("previous-workspace", "previous-id");
  const fetch = vi.fn().mockResolvedValue(new Response("null", { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  const api = new ApiClient("https://admin.example");
  api.setToken("human-session");
  await api.getAdminMe();
  const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
  expect(headers.get("Authorization")).toBe("Bearer human-session");
  expect(headers.has("X-Workspace-Slug")).toBe(false);
  expect(headers.has("X-Workspace-ID")).toBe(false);
});

it("uses the agent endpoints with an encoded ID and fails closed on malformed payloads", async () => {
  const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ agent: { name: "PRIVATE" } })));
  vi.stubGlobal("fetch", fetch);
  const client = new ApiClient("https://admin.example");
  const filters = new URLSearchParams({ timezone: "Asia/Shanghai" });
  expect(await client.getAdminAgents(filters)).toBeNull();
  expect(await client.getAdminAgent("id/other", filters)).toBeNull();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "https://admin.example/api/admin/agents?timezone=Asia%2FShanghai",
    "https://admin.example/api/admin/agents/id%2Fother?timezone=Asia%2FShanghai",
  ]);
});

it("keeps agent search terms, cursors and response errors out of request logs", async () => {
  const log = vi.fn();
  const client = new ApiClient("https://admin.example", { logger: { debug: log, info: log, warn: log, error: log } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "PRIVATE-diagnostic" }, { status: 400 })));
  await expect(client.getAdminAgents(new URLSearchParams({ q: "PRIVATE-name", cursor: "PRIVATE-cursor" }))).rejects.toMatchObject({ status: 400 });
  expect(log.mock.calls[0]?.[0]).toContain("/api/admin/agents");
  expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE");
});
