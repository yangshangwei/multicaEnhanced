/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setApiInstance } from "../api";
import type { ApiClient } from "../api/client";
import type { Autopilot, AutopilotTrigger, GetAutopilotResponse, ListAutopilotsResponse } from "../types";
import { useDeleteAutopilot, useUpdateAutopilot, useUpdateAutopilotTrigger } from "./mutations";
import { autopilotKeys } from "./queries";

vi.mock("../hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

function createWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

const baseAutopilot: Autopilot = {
  id: "ap-1",
  workspace_id: "ws-1",
  title: "Nightly Triage",
  description: "Check open bugs",
  assignee_type: "agent",
  assignee_id: "agent-1",
  status: "active",
  execution_mode: "run_only",
  issue_title_template: null,
  created_by_type: "member",
  created_by_id: "user-1",
  last_run_at: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const baseTrigger: AutopilotTrigger = {
  id: "tr-1",
  autopilot_id: "ap-1",
  kind: "schedule",
  enabled: true,
  cron_expression: "0 9 * * *",
  timezone: "UTC",
  next_run_at: "2026-12-24T09:00:00Z",
  webhook_token: null,
  label: "Morning run",
  last_fired_at: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

describe("autopilot mutations", () => {
  let qc: QueryClient;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });

  afterEach(() => {
    cleanup();
    qc.clear();
    vi.restoreAllMocks();
  });

  describe("useUpdateAutopilotTrigger", () => {
    it("optimistically updates trigger fields and reconciles detail and list on settle", async () => {
      const detail: GetAutopilotResponse = {
        autopilot: baseAutopilot,
        triggers: [baseTrigger],
      };
      qc.setQueryData(autopilotKeys.detail("ws-1", "ap-1"), detail);
      qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list("ws-1"), {
        autopilots: [baseAutopilot],
        total: 1,
      });

      let resolveWrite!: (value: AutopilotTrigger) => void;
      setApiInstance({
        updateAutopilotTrigger: vi.fn(
          () => new Promise<AutopilotTrigger>((resolve) => { resolveWrite = resolve; }),
        ),
      } as unknown as ApiClient);

      const { result } = renderHook(() => useUpdateAutopilotTrigger(), {
        wrapper: createWrapper(qc),
      });

      let pending!: Promise<AutopilotTrigger>;
      await act(async () => {
        pending = result.current.mutateAsync({
          autopilotId: "ap-1",
          triggerId: "tr-1",
          enabled: false,
          label: "Paused schedule",
        });
      });

      const optimistic = qc.getQueryData<GetAutopilotResponse>(autopilotKeys.detail("ws-1", "ap-1"));
      expect(optimistic?.triggers[0]?.enabled).toBe(false);
      expect(optimistic?.triggers[0]?.label).toBe("Paused schedule");
      expect(optimistic?.triggers[0]?.cron_expression).toBe("0 9 * * *");

      await act(async () => {
        resolveWrite({ ...baseTrigger, enabled: false, label: "Paused schedule" });
        await pending;
      });

      expect(qc.getQueryState(autopilotKeys.detail("ws-1", "ap-1"))?.isInvalidated).toBe(true);
      expect(qc.getQueryState(autopilotKeys.list("ws-1"))?.isInvalidated).toBe(true);
    });

    it("rolls back trigger detail cache cleanly on error", async () => {
      const detail: GetAutopilotResponse = {
        autopilot: baseAutopilot,
        triggers: [baseTrigger],
      };
      qc.setQueryData(autopilotKeys.detail("ws-1", "ap-1"), detail);

      let rejectWrite!: (err: Error) => void;
      setApiInstance({
        updateAutopilotTrigger: vi.fn(
          () => new Promise<never>((_resolve, reject) => { rejectWrite = reject; }),
        ),
      } as unknown as ApiClient);

      const { result } = renderHook(() => useUpdateAutopilotTrigger(), {
        wrapper: createWrapper(qc),
      });

      let pending!: Promise<unknown>;
      await act(async () => {
        pending = result.current
          .mutateAsync({ autopilotId: "ap-1", triggerId: "tr-1", enabled: false })
          .catch((err) => err);
      });

      expect(
        qc.getQueryData<GetAutopilotResponse>(autopilotKeys.detail("ws-1", "ap-1"))?.triggers[0]?.enabled,
      ).toBe(false);

      await act(async () => {
        rejectWrite(new Error("server failure"));
        await pending;
      });

      expect(
        qc.getQueryData<GetAutopilotResponse>(autopilotKeys.detail("ws-1", "ap-1")),
      ).toEqual(detail);
    });
  });

  describe("useUpdateAutopilot", () => {
    it("awaits cancelQueries for both list and detail before applying optimistic patch", async () => {
      const detail: GetAutopilotResponse = {
        autopilot: baseAutopilot,
        triggers: [baseTrigger],
      };
      qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list("ws-1"), {
        autopilots: [baseAutopilot],
        total: 1,
      });
      qc.setQueryData(autopilotKeys.detail("ws-1", "ap-1"), detail);

      const cancelSpy = vi.spyOn(qc, "cancelQueries");
      setApiInstance({
        updateAutopilot: vi.fn().mockResolvedValue({ ...baseAutopilot, status: "paused" }),
      } as unknown as ApiClient);

      const { result } = renderHook(() => useUpdateAutopilot(), {
        wrapper: createWrapper(qc),
      });

      await act(async () => {
        await result.current.mutateAsync({ id: "ap-1", status: "paused" });
      });

      expect(cancelSpy).toHaveBeenCalledWith({ queryKey: autopilotKeys.list("ws-1") });
      expect(cancelSpy).toHaveBeenCalledWith({ queryKey: autopilotKeys.detail("ws-1", "ap-1") });
    });
  });

  describe("useDeleteAutopilot", () => {
    it("keeps autopilot in list and detail caches while pending and removes only after server confirmation", async () => {
      const detail: GetAutopilotResponse = {
        autopilot: baseAutopilot,
        triggers: [baseTrigger],
      };
      const list: ListAutopilotsResponse = {
        autopilots: [baseAutopilot],
        total: 1,
      };
      qc.setQueryData(autopilotKeys.list("ws-1"), list);
      qc.setQueryData(autopilotKeys.detail("ws-1", "ap-1"), detail);

      let resolveDelete!: () => void;
      setApiInstance({
        deleteAutopilot: vi.fn(
          () => new Promise<void>((resolve) => { resolveDelete = resolve; }),
        ),
      } as unknown as ApiClient);

      const { result } = renderHook(() => useDeleteAutopilot(), {
        wrapper: createWrapper(qc),
      });

      let pending!: Promise<void>;
      await act(async () => {
        pending = result.current.mutateAsync("ap-1");
      });

      // Server-awaited: entity must NOT be removed optimistically while pending.
      expect(qc.getQueryData(autopilotKeys.list("ws-1"))).toEqual(list);
      expect(qc.getQueryData(autopilotKeys.detail("ws-1", "ap-1"))).toEqual(detail);

      await act(async () => {
        resolveDelete();
        await pending;
      });

      expect(qc.getQueryData(autopilotKeys.list("ws-1"))).toEqual({ autopilots: [], total: 0 });
      expect(qc.getQueryData(autopilotKeys.detail("ws-1", "ap-1"))).toBeUndefined();
      expect(qc.getQueryState(autopilotKeys.list("ws-1"))?.isInvalidated).toBe(true);
    });

    it("leaves list and detail caches intact when delete fails", async () => {
      const detail: GetAutopilotResponse = {
        autopilot: baseAutopilot,
        triggers: [baseTrigger],
      };
      const list: ListAutopilotsResponse = {
        autopilots: [baseAutopilot],
        total: 1,
      };
      qc.setQueryData(autopilotKeys.list("ws-1"), list);
      qc.setQueryData(autopilotKeys.detail("ws-1", "ap-1"), detail);

      let rejectDelete!: (err: Error) => void;
      setApiInstance({
        deleteAutopilot: vi.fn(
          () => new Promise<void>((_resolve, reject) => { rejectDelete = reject; }),
        ),
      } as unknown as ApiClient);

      const { result } = renderHook(() => useDeleteAutopilot(), {
        wrapper: createWrapper(qc),
      });

      let pending!: Promise<unknown>;
      await act(async () => {
        pending = result.current.mutateAsync("ap-1").catch((err) => err);
      });

      expect(qc.getQueryData(autopilotKeys.list("ws-1"))).toEqual(list);
      expect(qc.getQueryData(autopilotKeys.detail("ws-1", "ap-1"))).toEqual(detail);

      await act(async () => {
        rejectDelete(new Error("forbidden"));
        await pending;
      });

      expect(qc.getQueryData(autopilotKeys.list("ws-1"))).toEqual(list);
      expect(qc.getQueryData(autopilotKeys.detail("ws-1", "ap-1"))).toEqual(detail);
    });
  });
});
