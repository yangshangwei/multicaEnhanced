import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "../api";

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
