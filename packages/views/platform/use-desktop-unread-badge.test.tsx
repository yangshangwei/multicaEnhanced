import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { InboxEntry } from "@multica/core/inbox";
import { useDesktopUnreadBadge } from "./use-desktop-unread-badge";

const mockState = vi.hoisted(() => ({
  userId: "00000000-0000-4000-8000-000000000001",
  entryFn: vi.fn<() => Promise<InboxEntry>>(),
}));

vi.mock("@multica/core/collaboration", () => ({
  useCollaborationScope: () => ({
    apiScope: "api",
    server: "server",
    userId: mockState.userId,
  }),
}));

vi.mock("@multica/core/inbox", () => ({
  inboxEntryOptions: (_client: unknown, scope: { userId: string }, wsId: string | null) => ({
    queryKey: ["inbox-entry", "api", scope.userId, wsId],
    queryFn: mockState.entryFn,
    retry: false,
  }),
}));

function makeEntry(actionRequiredCount: number, unreadCount: number): InboxEntry {
  return {
    entry_version: 1,
    evaluated_at: "2026-12-21T10:00:00Z",
    account: {
      action_required_count: actionRequiredCount,
      unread_count: unreadCount,
      all_workspaces_unread_count: unreadCount,
      all_workspaces_action_required_count: actionRequiredCount,
    },
    workspace: {
      status: "not_applicable",
      workspace_id: null,
      unread_count: 0,
      active_count: 0,
      oldest_unread: null,
      newest_active: null,
    },
    collaboration: {
      status: "ready",
      unread_count: 0,
      active_count: 0,
      oldest_unread: null,
      newest_active: null,
    },
  };
}

function Harness({ wsId }: { wsId?: string | null }) {
  useDesktopUnreadBadge(wsId);
  return null;
}

describe("useDesktopUnreadBadge", () => {
  const setUnreadBadge = vi.fn();

  beforeEach(() => {
    mockState.userId = "00000000-0000-4000-8000-000000000001";
    setUnreadBadge.mockReset();
    mockState.entryFn.mockReset();
    (window as unknown as { desktopAPI?: { setUnreadBadge: typeof setUnreadBadge } }).desktopAPI = {
      setUnreadBadge,
    };
  });

  afterEach(() => {
    delete (window as unknown as { desktopAPI?: unknown }).desktopAPI;
  });

  it("mirrors account-level action_required_count to desktopAPI.setUnreadBadge", async () => {
    mockState.entryFn.mockResolvedValue(makeEntry(4, 9));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Harness wsId="00000000-0000-4000-8000-000000000002" />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(setUnreadBadge).toHaveBeenLastCalledWith(4));
  });

  it("clears the dock badge to 0 when only ordinary unread items remain", async () => {
    mockState.entryFn.mockResolvedValue(makeEntry(0, 7));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Harness wsId="00000000-0000-4000-8000-000000000002" />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockState.entryFn).toHaveBeenCalledTimes(1));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(0);
  });

  it("clears the dock badge to 0 and skips querying when signed out", () => {
    mockState.userId = "";
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Harness wsId={null} />
      </QueryClientProvider>,
    );

    expect(mockState.entryFn).not.toHaveBeenCalled();
    expect(setUnreadBadge).toHaveBeenCalledWith(0);
  });
});
