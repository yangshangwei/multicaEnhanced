import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "../api";
import { issueKeys } from "../issues/queries";
import type {
  CreateTaskCodeReviewCommentRequest,
  SubmitTaskCodeReviewRequest,
  UpdateTaskCodeReviewCommentRequest,
} from "../types/code-review";

export const codeReviewKeys = {
  all: (wsId: string) => ["code-review", wsId] as const,
  taskRoot: (wsId: string, taskId: string) =>
    ["code-review", wsId, taskId] as const,
  detail: (wsId: string, taskId: string) =>
    ["code-review", wsId, taskId, "summary"] as const,
  fileDiff: (wsId: string, taskId: string, fileId: string) =>
    ["code-review", wsId, taskId, "file", fileId] as const,
};

export function taskCodeReviewOptions(wsId: string, taskId: string) {
  return queryOptions({
    queryKey: codeReviewKeys.detail(wsId, taskId),
    queryFn: ({ signal }) =>
      api.getTaskCodeReview(taskId, { workspaceId: wsId, signal }),
    staleTime: 10_000,
  });
}

export function taskCodeReviewFileDiffOptions(
  wsId: string,
  taskId: string,
  fileId: string,
) {
  return queryOptions({
    queryKey: codeReviewKeys.fileDiff(wsId, taskId, fileId),
    queryFn: ({ signal }) =>
      api.getTaskCodeReviewFileDiff(taskId, fileId, {
        workspaceId: wsId,
        signal,
      }),
    staleTime: 30_000,
  });
}

export function useTaskCodeReview(
  wsId: string,
  taskId: string | null | undefined,
  options?: { enabled?: boolean; refetchInterval?: number | false },
) {
  return useQuery({
    ...taskCodeReviewOptions(wsId, taskId ?? ""),
    enabled: Boolean(wsId && taskId) && (options?.enabled ?? true),
    refetchInterval: options?.refetchInterval,
  });
}

export function useTaskCodeReviewFileDiff(
  wsId: string,
  taskId: string | null | undefined,
  fileId: string | null | undefined,
  options?: { enabled?: boolean },
) {
  return useQuery({
    ...taskCodeReviewFileDiffOptions(wsId, taskId ?? "", fileId ?? ""),
    enabled:
      Boolean(wsId && taskId && fileId) && (options?.enabled ?? true),
  });
}

export function useCreateTaskCodeReviewComment(wsId: string, taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateTaskCodeReviewCommentRequest) =>
      api.createTaskCodeReviewComment(taskId, data, { workspaceId: wsId }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.detail(wsId, taskId),
      });
    },
  });
}

export function useUpdateTaskCodeReviewComment(wsId: string, taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      commentId,
      data,
    }: {
      commentId: string;
      data: UpdateTaskCodeReviewCommentRequest;
    }) =>
      api.updateTaskCodeReviewComment(taskId, commentId, data, {
        workspaceId: wsId,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.detail(wsId, taskId),
      });
    },
  });
}

export function useDeleteTaskCodeReviewComment(wsId: string, taskId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      api.deleteTaskCodeReviewComment(taskId, commentId, { workspaceId: wsId }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.detail(wsId, taskId),
      });
    },
  });
}

export function useSubmitTaskCodeReview(
  wsId: string,
  taskId: string,
  issueId?: string,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: SubmitTaskCodeReviewRequest) =>
      api.submitTaskCodeReview(taskId, data, { workspaceId: wsId }),
    onSuccess: (result) => {
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.detail(wsId, taskId),
      });
      if (issueId && result.issue_comment_id) {
        void qc.invalidateQueries({
          queryKey: issueKeys.timeline(issueId, wsId),
        });
        void qc.invalidateQueries({
          queryKey: issueKeys.detail(wsId, issueId),
        });
      }
    },
  });
}
