import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { inboxKeys } from "../inbox/queries";
import { issueKeys } from "../issues/queries";
import type {
  AdoptBranchResponse,
  ForkTaskRequest,
  ForkTaskResponse,
} from "../types";
import { agentTaskSnapshotKeys, issueExecutionSummaryKeys } from "./queries";

export interface ForkTaskMutationInput {
  issueId: string;
  taskId: string;
  body: ForkTaskRequest;
}

export interface AdoptBranchMutationInput {
  issueId: string;
  taskId: string;
}

export function useForkTaskMutation(wsId: string) {
  const queryClient = useQueryClient();
  return useMutation<ForkTaskResponse, Error, ForkTaskMutationInput>({
    mutationFn: ({ issueId, taskId, body }) =>
      api.forkTask(issueId, taskId, body, { workspaceId: wsId }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: issueKeys.tasks(variables.issueId, wsId),
      });
      void queryClient.invalidateQueries({
        queryKey: agentTaskSnapshotKeys.all(wsId),
      });
      void queryClient.invalidateQueries({
        queryKey: issueExecutionSummaryKeys.all(wsId),
      });
    },
  });
}

export function useAdoptBranchMutation(wsId: string) {
  const queryClient = useQueryClient();
  return useMutation<AdoptBranchResponse, Error, AdoptBranchMutationInput>({
    mutationFn: ({ issueId, taskId }) =>
      api.adoptTaskBranch(issueId, taskId, { workspaceId: wsId }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: issueKeys.tasks(variables.issueId, wsId),
      });
      void queryClient.invalidateQueries({
        queryKey: agentTaskSnapshotKeys.all(wsId),
      });
      void queryClient.invalidateQueries({
        queryKey: issueExecutionSummaryKeys.all(wsId),
      });
      void queryClient.invalidateQueries({ queryKey: inboxKeys.all(wsId) });
      void queryClient.invalidateQueries({ queryKey: ["inbox-entry"] });
      void queryClient.invalidateQueries({ queryKey: ["inbox-actionable"] });
    },
  });
}
