import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { autopilotKeys } from "./queries";
import { useWorkspaceId } from "../hooks";
import type {
  AutopilotTrigger,
  CreateAutopilotRequest,
  UpdateAutopilotRequest,
  ListAutopilotsResponse,
  GetAutopilotResponse,
  CreateAutopilotFromTemplateRequest,
  CreateAutopilotTriggerRequest,
  UpdateAutopilotTriggerRequest,
} from "../types";

export function useCreateAutopilot() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: (data: CreateAutopilotRequest) => api.createAutopilot(data),
    onSuccess: (newAutopilot) => {
      // An unreadable response parses to EMPTY_AUTOPILOT; leave the list to
      // the onSettled refetch rather than inserting a row with no identity.
      if (newAutopilot.id === "") return;
      qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list(wsId), (old) =>
        old && !old.autopilots.some((a) => a.id === newAutopilot.id)
          ? { ...old, autopilots: [...old.autopilots, newAutopilot], total: old.total + 1 }
          : old,
      );
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: autopilotKeys.list(wsId) });
    },
  });
}

/**
 * Stands up an autopilot and its schedule trigger from a built-in template.
 *
 * One request, one backend transaction: unlike the hand-built pair (create the
 * autopilot, then create its trigger) there is no state in which the autopilot
 * landed and its schedule did not, so this mutation has no half-created
 * automation to clean up on failure.
 *
 * No optimistic insert. The row's server-assigned identity is what the caller
 * navigates to, and the flow leaves the picker on success — the two conditions
 * under which this repo does not patch a cache ahead of the server.
 */
export function useCreateAutopilotFromTemplate() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: (data: CreateAutopilotFromTemplateRequest) =>
      api.createAutopilotFromTemplate(data),
    onSettled: () => {
      // The list carries derived trigger columns (trigger_kinds, next_run_at)
      // the create response does not, so refetch rather than splice.
      qc.invalidateQueries({ queryKey: autopilotKeys.list(wsId) });
    },
  });
}

export function useUpdateAutopilot() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: string } & UpdateAutopilotRequest) =>
      api.updateAutopilot(id, data),
    onMutate: async ({ id, ...data }) => {
      await Promise.all([
        qc.cancelQueries({ queryKey: autopilotKeys.list(wsId) }),
        qc.cancelQueries({ queryKey: autopilotKeys.detail(wsId, id) }),
      ]);
      const prevList = qc.getQueryData<ListAutopilotsResponse>(autopilotKeys.list(wsId));
      const prevDetail = qc.getQueryData<GetAutopilotResponse>(autopilotKeys.detail(wsId, id));
      // Request shape (AutopilotSubscriberInput) lacks `created_at`, so it's
      // not assignable to the response shape. onSettled invalidates the
      // detail query and refetches the authoritative server payload.
      const { subscribers: _omitSubs, ...optimistic } = data;
      qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list(wsId), (old) =>
        old
          ? {
              ...old,
              autopilots: old.autopilots.map((a) =>
                a.id === id ? { ...a, ...optimistic } : a,
              ),
            }
          : old,
      );
      qc.setQueryData<GetAutopilotResponse>(autopilotKeys.detail(wsId, id), (old) =>
        old ? { ...old, autopilot: { ...old.autopilot, ...optimistic } } : old,
      );
      return { prevList, prevDetail, id };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevList) qc.setQueryData(autopilotKeys.list(wsId), ctx.prevList);
      if (ctx?.prevDetail) qc.setQueryData(autopilotKeys.detail(wsId, ctx.id), ctx.prevDetail);
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, vars.id) });
      qc.invalidateQueries({ queryKey: autopilotKeys.list(wsId) });
    },
  });
}

export function useDeleteAutopilot() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: (id: string) => api.deleteAutopilot(id),
    onSuccess: async (_data, id) => {
      await qc.cancelQueries({ queryKey: autopilotKeys.list(wsId) });
      qc.setQueryData<ListAutopilotsResponse>(autopilotKeys.list(wsId), (old) =>
        old
          ? {
              ...old,
              autopilots: old.autopilots.filter((a) => a.id !== id),
              total: Math.max(0, old.total - (old.autopilots.some((a) => a.id === id) ? 1 : 0)),
            }
          : old,
      );
      qc.removeQueries({ queryKey: autopilotKeys.detail(wsId, id) });
      qc.invalidateQueries({ queryKey: autopilotKeys.list(wsId) });
    },
  });
}

export function useTriggerAutopilot() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: (id: string) => api.triggerAutopilot(id),
    onSettled: (_data, _err, id) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.runs(wsId, id) });
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, id) });
    },
  });
}

export function useGrantAutopilotAccess() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ autopilotId, userId }: { autopilotId: string; userId: string }) =>
      api.grantAutopilotAccess(autopilotId, userId),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, vars.autopilotId) });
    },
  });
}

export function useRevokeAutopilotAccess() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ autopilotId, userId }: { autopilotId: string; userId: string }) =>
      api.revokeAutopilotAccess(autopilotId, userId),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, vars.autopilotId) });
    },
  });
}

export function useCreateAutopilotTrigger() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ autopilotId, ...data }: { autopilotId: string } & CreateAutopilotTriggerRequest) =>
      api.createAutopilotTrigger(autopilotId, data),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, vars.autopilotId) });
    },
  });
}

export function useUpdateAutopilotTrigger() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ autopilotId, triggerId, ...data }: { autopilotId: string; triggerId: string } & UpdateAutopilotTriggerRequest) =>
      api.updateAutopilotTrigger(autopilotId, triggerId, data),
    onMutate: async ({ autopilotId, triggerId, ...data }) => {
      const detailKey = autopilotKeys.detail(wsId, autopilotId);
      await qc.cancelQueries({ queryKey: detailKey });
      const prevDetail = qc.getQueryData<GetAutopilotResponse>(detailKey);
      const patch: Partial<AutopilotTrigger> = {};
      if (data.enabled !== undefined) patch.enabled = data.enabled;
      if (data.cron_expression !== undefined) patch.cron_expression = data.cron_expression;
      if (data.timezone !== undefined) patch.timezone = data.timezone;
      if (data.label !== undefined) patch.label = data.label;
      if (data.event_filters !== undefined) patch.event_filters = data.event_filters;
      qc.setQueryData<GetAutopilotResponse>(detailKey, (old) =>
        old
          ? {
              ...old,
              triggers: old.triggers.map((t) =>
                t.id === triggerId ? { ...t, ...patch } : t,
              ),
            }
          : old,
      );
      return { prevDetail, autopilotId };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevDetail) {
        qc.setQueryData(autopilotKeys.detail(wsId, ctx.autopilotId), ctx.prevDetail);
      }
    },
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, vars.autopilotId) });
      qc.invalidateQueries({ queryKey: autopilotKeys.list(wsId) });
    },
  });
}

export function useDeleteAutopilotTrigger() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ autopilotId, triggerId }: { autopilotId: string; triggerId: string }) =>
      api.deleteAutopilotTrigger(autopilotId, triggerId),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, vars.autopilotId) });
    },
  });
}

export function useRotateAutopilotTriggerWebhookToken() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ autopilotId, triggerId }: { autopilotId: string; triggerId: string }) =>
      api.rotateAutopilotTriggerWebhookToken(autopilotId, triggerId),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.detail(wsId, vars.autopilotId) });
    },
  });
}

// Replay re-dispatches a previously-recorded delivery. The server creates
// a new delivery row (with `replayed_from_delivery_id`) and synchronously
// kicks off a new autopilot run. We invalidate both deliveries and runs so
// the new delivery and any resulting run show up immediately.
export function useReplayAutopilotDelivery() {
  const qc = useQueryClient();
  const wsId = useWorkspaceId();
  return useMutation({
    mutationFn: ({ autopilotId, deliveryId }: { autopilotId: string; deliveryId: string }) =>
      api.replayAutopilotDelivery(autopilotId, deliveryId),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: autopilotKeys.deliveries(wsId, vars.autopilotId) });
      qc.invalidateQueries({ queryKey: autopilotKeys.runs(wsId, vars.autopilotId) });
    },
  });
}
