/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setApiInstance } from "../api";
import type { ApiClient } from "../api/client";
import { setCurrentWorkspace } from "../platform/workspace-storage";
import type { ListProjectResourcesResponse, ProjectResource } from "../types";
import { useProjectAccessStore } from "./access";
import { projectResourceKeys, useDeleteProjectResource } from "./resource-queries";

function createWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

const sampleResource: ProjectResource = {
  id: "res-1",
  project_id: "proj-1",
  workspace_id: "ws-1",
  resource_type: "local_directory",
  resource_ref: { local_path: "/repo/multica", daemon_id: "daemon-1" },
  label: "multica",
  position: 0,
  created_at: "2026-12-01T00:00:00Z",
  created_by: "user-1",
};

describe("useDeleteProjectResource", () => {
  let qc: QueryClient;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    useProjectAccessStore.setState({ denied: {}, epochs: {}, deleted: {} });
    setCurrentWorkspace("acme", "ws-1");
  });

  afterEach(() => {
    cleanup();
    qc.clear();
    setCurrentWorkspace(null, null);
    useProjectAccessStore.setState({ denied: {}, epochs: {}, deleted: {} });
    vi.restoreAllMocks();
  });

  it("keeps resource cached while pending and removes it only after server confirmation", async () => {
    const initial: ListProjectResourcesResponse = {
      resources: [sampleResource],
      total: 1,
    };
    const listKey = projectResourceKeys.list("ws-1", "proj-1");
    qc.setQueryData(listKey, initial);

    let resolveDelete!: () => void;
    const deleteProjectResource = vi.fn(
      () => new Promise<void>((resolve) => { resolveDelete = resolve; }),
    );
    setApiInstance({ deleteProjectResource } as unknown as ApiClient);

    const { result } = renderHook(() => useDeleteProjectResource("ws-1", "proj-1"), {
      wrapper: createWrapper(qc),
    });

    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.mutateAsync("res-1");
    });

    // Server-awaited: resource must stay in cache until the server responds.
    expect(qc.getQueryData(listKey)).toEqual(initial);

    await act(async () => {
      resolveDelete();
      await pending;
    });

    expect(deleteProjectResource).toHaveBeenCalledWith("proj-1", "res-1");
    expect(qc.getQueryData(listKey)).toEqual({ resources: [], total: 0 });
    expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true);
  });

  it("preserves cached resource when server rejects deletion", async () => {
    const initial: ListProjectResourcesResponse = {
      resources: [sampleResource],
      total: 1,
    };
    const listKey = projectResourceKeys.list("ws-1", "proj-1");
    qc.setQueryData(listKey, initial);

    let rejectDelete!: (err: Error) => void;
    setApiInstance({
      deleteProjectResource: vi.fn(
        () => new Promise<void>((_resolve, reject) => { rejectDelete = reject; }),
      ),
    } as unknown as ApiClient);

    const { result } = renderHook(() => useDeleteProjectResource("ws-1", "proj-1"), {
      wrapper: createWrapper(qc),
    });

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current.mutateAsync("res-1").catch((err) => err);
    });

    expect(qc.getQueryData(listKey)).toEqual(initial);

    await act(async () => {
      rejectDelete(new Error("internal error"));
      await pending;
    });

    expect(qc.getQueryData(listKey)).toEqual(initial);
  });
});
