// @vitest-environment jsdom
// TanStack Query disables refetchInterval when `typeof window === "undefined"` (SSR).
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { ApiClient, ApiError, setApiInstance } from "../api";
import {
  isCollaborationRealtimeActive,
  isRealtimeConnected,
  releaseRealtimeConnectionOwner,
  setCollaborationSubscriptionDegraded,
  setRealtimeConnectionState,
} from "../realtime/connection-state";
import { bindCollaborationRealtime } from "../realtime/collaboration";
import type { WSEventType } from "../types/events";
import { CollaborationUnavailableError, collaborationKeys, collaborationScope } from "./access";
import { personalWorkMaterialsOptions } from "./personal-work-materials";
import {
  COLLABORATION_FALLBACK_POLL_MS,
  collaborationPollingInterval,
} from "./polling";
import { collaborationIssueOptions } from "./queries";
import { collaborationIssueFixture } from "./test-fixtures";
import { withHumanDeliveryContract } from "./test-server";

const actor = "00000000-0000-4000-8000-000000000001";
const issueId = "00000000-0000-4000-8000-000000000002";

vi.mock("../auth", () => ({
  useAuthStore: { getState: () => ({ user: { id: "00000000-0000-4000-8000-000000000001" } }) },
}));

const owners: object[] = [];
const degradedOwners: object[] = [];
const cleanups: (() => void)[] = [];

function trackOwner() {
  const owner = {};
  owners.push(owner);
  return owner;
}

function trackDegradedOwner() {
  const owner = {};
  degradedOwners.push(owner);
  return owner;
}

afterEach(() => {
  cleanups.splice(0).reverse().forEach((fn) => fn());
  for (const owner of degradedOwners.splice(0)) {
    setCollaborationSubscriptionDegraded(owner, false);
  }
  for (const owner of owners.splice(0)) {
    releaseRealtimeConnectionOwner(owner);
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("collaborationPollingInterval", () => {
  it("returns 15s fallback when WS is disconnected and stops when connected", () => {
    const owner = trackOwner();
    const okQuery = { state: { error: null } };

    expect(isRealtimeConnected()).toBe(false);
    expect(collaborationPollingInterval(okQuery)).toBe(COLLABORATION_FALLBACK_POLL_MS);
    expect(collaborationPollingInterval(okQuery, 30_000)).toBe(30_000);

    setRealtimeConnectionState(owner, true);
    expect(isRealtimeConnected()).toBe(true);
    expect(isCollaborationRealtimeActive()).toBe(true);
    expect(collaborationPollingInterval(okQuery)).toBe(false);

    setRealtimeConnectionState(owner, false);
    expect(isRealtimeConnected()).toBe(false);
    expect(collaborationPollingInterval(okQuery)).toBe(COLLABORATION_FALLBACK_POLL_MS);
  });

  it("retains 15s polling when a collaboration subscription degrades on an older server or lookup error", () => {
    const wsOwner = trackOwner();
    const subOwner = trackDegradedOwner();
    const okQuery = { state: { error: null } };

    setRealtimeConnectionState(wsOwner, true);
    expect(collaborationPollingInterval(okQuery)).toBe(false);

    setCollaborationSubscriptionDegraded(subOwner, true);
    expect(isRealtimeConnected()).toBe(true);
    expect(isCollaborationRealtimeActive()).toBe(false);
    expect(collaborationPollingInterval(okQuery)).toBe(COLLABORATION_FALLBACK_POLL_MS);

    setCollaborationSubscriptionDegraded(subOwner, false);
    expect(collaborationPollingInterval(okQuery)).toBe(false);
  });

  it("ignores stale owner disconnect/release after a replacement WS connects", () => {
    const oldWs = trackOwner();
    const newWs = trackOwner();
    const okQuery = { state: { error: null } };

    setRealtimeConnectionState(oldWs, true);
    setRealtimeConnectionState(newWs, true);
    setRealtimeConnectionState(oldWs, false);
    releaseRealtimeConnectionOwner(oldWs);

    expect(isRealtimeConnected()).toBe(true);
    expect(collaborationPollingInterval(okQuery)).toBe(false);
  });

  it("stops polling on CollaborationUnavailableError and definitive access denials", () => {
    expect(
      collaborationPollingInterval({ state: { error: new CollaborationUnavailableError() } }),
    ).toBe(false);

    for (const status of [401, 403, 404, 410]) {
      expect(
        collaborationPollingInterval({
          state: { error: new ApiError("denied", status, "Denied") },
        }),
      ).toBe(false);
    }

    // Transient server errors keep fallback polling when WS is disconnected.
    expect(
      collaborationPollingInterval({
        state: { error: new ApiError("unavailable", 503, "Service Unavailable") },
      }),
    ).toBe(COLLABORATION_FALLBACK_POLL_MS);

    const staleAuth = new ApiError("stale", 401, "Unauthorized", undefined, () => false);
    expect(staleAuth.isStaleAuthResponse).toBe(true);
    expect(collaborationPollingInterval({ state: { error: staleAuth } })).toBe(
      COLLABORATION_FALLBACK_POLL_MS,
    );
  });

  it("preserves gcTime: 0 on personalWorkMaterialsOptions alongside dynamic polling", () => {
    setApiInstance(new ApiClient("https://server.example"));
    const client = new QueryClient();
    cleanups.push(() => client.clear());
    const scope = collaborationScope(actor);

    const options = personalWorkMaterialsOptions(client, scope, issueId, []);
    expect(options.gcTime).toBe(0);
    expect(options.refetchInterval).toBe(collaborationPollingInterval);
  });

  it("pauses 15s polling while WS is connected, resumes on disconnect/degrade, and stops on reconnect", async () => {
    vi.useFakeTimers();
    setApiInstance(new ApiClient("https://server.example"));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    cleanups.push(() => client.clear());

    const scope = collaborationScope(actor);
    const issue = { ...collaborationIssueFixture, id: issueId };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(issue), { status: 200 }));
    vi.stubGlobal("fetch", withHumanDeliveryContract(fetchMock));

    const wsOwner = trackOwner();
    setRealtimeConnectionState(wsOwner, true);

    const handlers = new Map<WSEventType, (payload: unknown) => void>();
    let onAuthCallback: (() => void) | null = null;
    const disposeRealtime = bindCollaborationRealtime(client, scope, issueId, {
      subscribe: (event, cb) => {
        handlers.set(event, cb);
        return () => {
          handlers.delete(event);
        };
      },
      onAuthenticated: (cb) => {
        onAuthCallback = cb;
        return () => {
          onAuthCallback = null;
        };
      },
      subscribeScope: () => () => {},
      revalidateScope: () => {},
    });
    cleanups.push(disposeRealtime);

    const observer = new QueryObserver(client, collaborationIssueOptions(client, scope, issueId));
    cleanups.push(observer.subscribe(() => {}));

    // Initial mount fetch settles.
    await vi.advanceTimersByTimeAsync(0);
    const initialCalls = fetchMock.mock.calls.length;
    expect(initialCalls).toBe(1);

    // Stay quiet for 60s while WS is connected and healthy.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(initialCalls);

    // WS disconnects -> 15s fallback polling resumes automatically.
    setRealtimeConnectionState(wsOwner, false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(initialCalls + 1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(initialCalls + 2);

    // WS reconnects -> fallback polling stops again.
    setRealtimeConnectionState(wsOwner, true);
    const callsAfterReconnect = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterReconnect);

    // Non-forbidden subscribe_error (old server) -> 15s fallback polling resumes.
    handlers.get("subscribe_error")?.({ scope: "issue", id: issueId, error: "unknown_scope" });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterReconnect + 1);

    // subscribe_ack recovers push -> polling stops again (ack triggers one refreshIssue).
    handlers.get("subscribe_ack")?.({ scope: "issue", id: issueId });
    await vi.advanceTimersByTimeAsync(0);
    const callsAfterAck = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterAck);

    // Ensure scope key is still intact and authenticated callback remains wired.
    expect(client.getQueryData(collaborationKeys.issue(scope, issueId))).toBeDefined();
    expect(onAuthCallback).toBeTypeOf("function");
  });

  it("ignores subscribe_error from an obsolete collaboration scope after server switch", () => {
    setApiInstance(new ApiClient("https://server-a.example"));
    const client = new QueryClient();
    cleanups.push(() => client.clear());
    const staleScope = collaborationScope(actor);

    const wsOwner = trackOwner();
    setRealtimeConnectionState(wsOwner, true);

    const handlers = new Map<WSEventType, (payload: unknown) => void>();
    const dispose = bindCollaborationRealtime(client, staleScope, issueId, {
      subscribe: (event, cb) => {
        handlers.set(event, cb);
        return () => {
          handlers.delete(event);
        };
      },
      onAuthenticated: () => () => {},
      subscribeScope: () => () => {},
      revalidateScope: () => {},
    });
    cleanups.push(dispose);

    // Switch to replacement server before stale binding unmounts.
    setApiInstance(new ApiClient("https://server-b.example"));
    handlers.get("subscribe_error")?.({ scope: "issue", id: issueId, error: "unknown_scope" });

    expect(isCollaborationRealtimeActive()).toBe(true);
    expect(collaborationPollingInterval({ state: { error: null } })).toBe(false);
  });
});
