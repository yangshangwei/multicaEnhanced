/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, type InfiniteData } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiClient, setApiInstance } from "../api";
import {
  clearCollaborationAccess,
  collaborationIssueAccessDenied,
  collaborationScope,
} from "./access";
import { collaborationWorkbenchOptions, useCollaborationWorkbenchTriage } from "./queries";
import type { CollaborationWorkbench } from "./schema";
import { collaborationIssueFixture } from "./test-fixtures";
import { withHumanDeliveryContract } from "./test-server";

const viewerId = "00000000-0000-4000-8000-000000000001";
const issueId = "00000000-0000-4000-8000-0000000000aa";
const auth = vi.hoisted(() => ({ user: { id: "00000000-0000-4000-8000-000000000001" } }));
vi.mock("../auth", () => ({ useAuthStore: { getState: () => auth } }));

const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  auth.user = { id: viewerId };
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function workbenchFixture(pinnedAt: string | null = null): InfiniteData<CollaborationWorkbench> {
  return {
    pages: [
      {
        items: [
          {
            id: issueId,
            title: "Private collaboration task",
            status: "in_progress",
            status_category: "in_progress",
            priority: "high",
            collaboration_revision: collaborationIssueFixture.collaboration_revision,
            updated_at: "2026-12-22T00:00:00Z",
            pinned_at: pinnedAt,
            snoozed_until: null,
            snooze_note: "",
            reminded_at: null,
            archived_at: null,
            source_workspace: collaborationIssueFixture.source_workspace,
            handler: collaborationIssueFixture.handler,
          },
        ],
        total: 1,
        next_cursor: null,
      },
    ],
    pageParams: [undefined],
  };
}

function setup(pinnedAt: string | null = null) {
  const api = new ApiClient("https://server.example");
  setApiInstance(api);
  const scope = collaborationScope(viewerId);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const currentOptions = collaborationWorkbenchOptions(client, scope, "current");
  client.setQueryData(currentOptions.queryKey, workbenchFixture(pinnedAt));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useCollaborationWorkbenchTriage(scope), { wrapper });
  return { api, scope, client, currentOptions, hook };
}

describe("useCollaborationWorkbenchTriage optimistic pin & security fences", () => {
  it("optimistically toggles pin and rolls back cleanly on transient 500 error", async () => {
    const { client, currentOptions, hook } = setup(null);
    let finish!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }))),
    );

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = hook.result.current
        .mutateAsync({ issueId, action: "pin", pinned: true })
        .catch((err) => err);
    });

    const optimistic = client.getQueryData<InfiniteData<CollaborationWorkbench>>(currentOptions.queryKey);
    expect(optimistic?.pages[0]?.items[0]?.pinned_at).not.toBeNull();

    await act(async () => {
      finish(response({ code: "internal_error" }, 500));
      await pending;
    });

    const rolledBack = client.getQueryData<InfiniteData<CollaborationWorkbench>>(currentOptions.queryKey);
    expect(rolledBack?.pages[0]?.items[0]?.pinned_at).toBeNull();
  });

  it("SECURITY REGRESSION: does NOT resurrect wiped workbench data when pin fails with 403", async () => {
    const { scope, client, currentOptions, hook } = setup(null);
    let finish!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }))),
    );

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = hook.result.current
        .mutateAsync({ issueId, action: "pin", pinned: true })
        .catch((err) => err);
    });

    expect(
      client.getQueryData<InfiniteData<CollaborationWorkbench>>(currentOptions.queryKey)?.pages[0]?.items[0]?.pinned_at,
    ).not.toBeNull();

    await act(async () => {
      finish(response({ code: "forbidden" }, 403));
      await pending;
    });

    expect(collaborationIssueAccessDenied(client, scope, issueId)).toBe(true);
    expect(client.getQueryData(currentOptions.queryKey)).toBeUndefined();
    expect(client.getQueryState(currentOptions.queryKey)?.status).toBe("error");
  });

  it("SECURITY REGRESSION: does NOT resurrect data if access was revoked or scope changed while pin was in flight", async () => {
    const { api, scope, client, currentOptions, hook } = setup(null);
    let finish!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }))),
    );

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = hook.result.current
        .mutateAsync({ issueId, action: "pin", pinned: true })
        .catch((err) => err);
    });

    // Simulate concurrent revocation + session token rotation before a transient 500 arrives.
    act(() => {
      clearCollaborationAccess(client, scope, issueId);
      api.setToken("next-session");
    });

    await act(async () => {
      finish(response({ code: "unavailable" }, 503));
      await pending;
    });

    expect(client.getQueryData(currentOptions.queryKey)).toBeUndefined();
  });

  it("keeps snooze strictly server-awaited without optimistic cache mutation", async () => {
    const { client, currentOptions, hook } = setup(null);
    let finish!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      withHumanDeliveryContract(vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }))),
    );

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = hook.result.current.mutateAsync({
        issueId,
        action: "snooze",
        snoozedUntil: "2027-01-01T09:00:00Z",
        note: "later",
      });
    });

    const whilePending = client.getQueryData<InfiniteData<CollaborationWorkbench>>(currentOptions.queryKey);
    expect(whilePending?.pages[0]?.items[0]?.snoozed_until).toBeNull();

    await act(async () => {
      finish(
        response({
          issue_id: issueId,
          pinned_at: null,
          snoozed_until: "2027-01-01T09:00:00Z",
          snooze_note: "later",
          reminded_at: null,
          archived_at: null,
        }),
      );
      await pending;
    });

    expect(client.getQueryState(currentOptions.queryKey)?.isInvalidated).toBe(true);
  });
});
