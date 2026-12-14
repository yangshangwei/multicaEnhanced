// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { ApiClient, setApiInstance } from "../api";
import { getCurrentSlug, getCurrentWsId, setCurrentWorkspace } from "../platform/workspace-storage";
import type { Agent, Workspace } from "../types";
import { agentDetailOptions, agentListOptions, squadListOptions, workspaceBySlugOptions } from "./queries";

function makeWorkspace(slug: string): Workspace {
  return {
    id: `id-${slug}`,
    name: slug,
    slug,
    description: null,
    context: null,
    settings: {},
    repos: [],
    issue_prefix: slug.toUpperCase(),
    avatar_url: null,
    created_at: "",
    updated_at: "",
  };
}

describe("workspaceBySlugOptions", () => {
  const workspaces = [makeWorkspace("acme")];

  it("selects a matching workspace", () => {
    expect(workspaceBySlugOptions("acme").select?.(workspaces)).toEqual(
      workspaces[0],
    );
  });

  it("returns null after an authoritative list omits the slug", () => {
    expect(workspaceBySlugOptions("missing").select?.(workspaces)).toBeNull();
  });
});

describe("agentListOptions", () => {
  it("polls only while projected runtime availability can age offline", () => {
    const options = agentListOptions("ws-1");
    const interval = options.refetchInterval;
    expect(typeof interval).toBe("function");
    if (typeof interval !== "function") return;

    const queryState = (data: Agent[]) =>
      interval({ state: { status: "success", data } } as never);

    expect(
      queryState([{ runtime_availability: "online" } as Agent]),
    ).toBe(30_000);
    expect(
      queryState([{ runtime_availability: "unstable" } as Agent]),
    ).toBe(30_000);
    expect(
      queryState([{ runtime_availability: "offline" } as Agent]),
    ).toBe(false);
    expect(
      queryState([{ runtime_availability: undefined } as Agent]),
    ).toBe(false);
    expect(
      queryState([
        {
          archived_at: "2026-09-04T00:00:00Z",
          runtime_availability: "online",
        } as Agent,
      ]),
    ).toBe(false);
    expect(queryState([])).toBe(false);
  });
});

it("does not crash assignment discovery polling on malformed agent collections", () => {
  const interval = agentListOptions("ws-1").refetchInterval;
  if (typeof interval !== "function") throw new Error("Expected interval callback");
  for (const data of [null, {}, "invalid", [null]]) {
    expect(interval({ state: { data } } as never)).toBe(false);
  }
});

describe("cross-workspace discovery transport", () => {
  const targetId = "00000000-0000-4000-8000-000000000003";
  const clients: QueryClient[] = [];
  const catalogs = [
    { name: "agents", options: agentListOptions },
    { name: "squads", options: squadListOptions },
  ];
  afterEach(() => {
    for (const client of clients.splice(0)) client.clear();
    setCurrentWorkspace(null, null);
    vi.unstubAllGlobals();
  });
  function client() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    clients.push(queryClient);
    setApiInstance(new ApiClient("https://server.example"));
    return queryClient;
  }

  it.each([null, "source-a"])("scopes inbox agent details to the notification workspace with ambient %s", async (slug) => {
    setCurrentWorkspace(slug, slug ? "source-a-id" : null);
    const fetcher = vi.fn().mockResolvedValue(new Response("{}", { status: 403 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(client().fetchQuery(agentDetailOptions(targetId, "agent-1"))).rejects.toMatchObject({ status: 403 });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(new URL(url).pathname).toBe("/api/agents/agent-1");
    expect(new Headers(init.headers).get("X-Workspace-ID")).toBe(targetId);
    expect(new Headers(init.headers).get("X-Workspace-Slug")).toBe("");
    expect(getCurrentSlug()).toBe(slug);
    expect(getCurrentWsId()).toBe(slug ? "source-a-id" : null);
  });

  it.each(catalogs)("loads cold $name in target B with ambient A or no ambient workspace", async ({ name, options }) => {
    for (const ambientSlug of ["source-a", null]) {
      setCurrentWorkspace(ambientSlug, ambientSlug ? "source-a-id" : null);
      const fetcher = vi.fn().mockResolvedValue(new Response("[]"));
      vi.stubGlobal("fetch", fetcher);
      await client().fetchQuery<unknown>({ queryKey: options(targetId).queryKey, queryFn: options(targetId).queryFn });
      expect(fetcher).toHaveBeenCalledOnce();
      const [url, init] = fetcher.mock.calls[0]!;
      expect(new URL(url).pathname).toBe(`/api/${name}`);
      expect(new Headers(init.headers).get("X-Workspace-ID")).toBe(targetId);
      expect(new Headers(init.headers).get("X-Workspace-Slug")).toBe("");
      expect(getCurrentSlug()).toBe(ambientSlug);
      expect(getCurrentWsId()).toBe(ambientSlug ? "source-a-id" : null);
    }
  });

  it.each(catalogs)("cancels the actual $name request and retains other workspace data on denial", async ({ options }) => {
    const fetcher = vi.fn().mockImplementation(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const queryClient = client();
    const target = options(targetId);
    const result = queryClient.fetchQuery<unknown>({ queryKey: target.queryKey, queryFn: target.queryFn }).catch(() => undefined);
    const signal = fetcher.mock.calls[0]?.[1].signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    await queryClient.cancelQueries({ queryKey: target.queryKey, exact: true });
    expect(signal.aborted).toBe(true);
    await result;

    fetcher.mockResolvedValue(new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }));
    queryClient.setQueryData(target.queryKey, []);
    queryClient.setQueryData(options("source-a-id").queryKey, []);
    await expect(queryClient.fetchQuery<unknown>({ queryKey: target.queryKey, queryFn: target.queryFn, staleTime: 0 })).rejects.toMatchObject({ status: 403 });
    expect(queryClient.getQueryData(target.queryKey)).toBeUndefined();
    expect(queryClient.getQueryData(options("source-a-id").queryKey)).toEqual([]);
  });
});
