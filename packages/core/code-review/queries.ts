import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "../api";
import { githubKeys } from "../github/queries";
import { inboxKeys } from "../inbox/queries";
import { issueKeys } from "../issues/queries";
import type {
  CodeReviewDiffScope,
  CreateOrUpdateTaskCodeReviewPRRequest,
  CreateTaskCodeReviewCommentRequest,
  SubmitTaskCodeReviewRequest,
  UpdateTaskCodeReviewCommentRequest,
} from "../types/code-review";

export const codeReviewKeys = {
  all: (wsId: string) => ["code-review", wsId] as const,
  taskRoot: (wsId: string, taskId: string) =>
    ["code-review", wsId, taskId] as const,
  detail: (wsId: string, taskId: string, scope: CodeReviewDiffScope = "round") =>
    ["code-review", wsId, taskId, "summary", scope] as const,
  fileDiff: (wsId: string, taskId: string, fileId: string) =>
    ["code-review", wsId, taskId, "file", fileId] as const,
  prContext: (wsId: string, taskId: string, repoPath = "") =>
    ["code-review", wsId, taskId, "pr-context", repoPath] as const,
  issueRounds: (wsId: string, issueId: string) =>
    ["code-review", wsId, "issue-rounds", issueId] as const,
};

export function taskCodeReviewOptions(
  wsId: string,
  taskId: string,
  scope: CodeReviewDiffScope = "round",
) {
  return queryOptions({
    queryKey: codeReviewKeys.detail(wsId, taskId, scope),
    queryFn: ({ signal }) =>
      api.getTaskCodeReview(taskId, { workspaceId: wsId, signal, scope }),
    staleTime: 10_000,
  });
}

export function issueCodeReviewRoundsOptions(wsId: string, issueId: string) {
  return queryOptions({
    queryKey: codeReviewKeys.issueRounds(wsId, issueId),
    queryFn: ({ signal }) =>
      api.listIssueCodeReviewRounds(issueId, { workspaceId: wsId, signal }),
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
  options?: {
    enabled?: boolean;
    refetchInterval?: number | false;
    scope?: CodeReviewDiffScope;
  },
) {
  const scope = options?.scope ?? "round";
  return useQuery({
    ...taskCodeReviewOptions(wsId, taskId ?? "", scope),
    enabled: Boolean(wsId && taskId) && (options?.enabled ?? true),
    refetchInterval: options?.refetchInterval,
  });
}

export function useIssueCodeReviewRounds(
  wsId: string,
  issueId: string | null | undefined,
  options?: { enabled?: boolean; refetchInterval?: number | false },
) {
  return useQuery({
    ...issueCodeReviewRoundsOptions(wsId, issueId ?? ""),
    enabled: Boolean(wsId && issueId) && (options?.enabled ?? true),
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

export function useCreateTaskCodeReviewComment(
  wsId: string,
  taskId: string,
  issueId?: string,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateTaskCodeReviewCommentRequest) =>
      api.createTaskCodeReviewComment(taskId, data, { workspaceId: wsId }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.taskRoot(wsId, taskId),
      });
      if (issueId) {
        void qc.invalidateQueries({
          queryKey: codeReviewKeys.issueRounds(wsId, issueId),
        });
      }
    },
  });
}

export function useUpdateTaskCodeReviewComment(
  wsId: string,
  taskId: string,
  issueId?: string,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      commentId,
      data,
      targetTaskId,
    }: {
      commentId: string;
      data: UpdateTaskCodeReviewCommentRequest;
      targetTaskId?: string;
    }) =>
      api.updateTaskCodeReviewComment(targetTaskId ?? taskId, commentId, data, {
        workspaceId: wsId,
      }),
    onSuccess: (_result, variables) => {
      const effectiveTaskId = variables.targetTaskId ?? taskId;
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.taskRoot(wsId, effectiveTaskId),
      });
      if (effectiveTaskId !== taskId) {
        void qc.invalidateQueries({
          queryKey: codeReviewKeys.taskRoot(wsId, taskId),
        });
      }
      if (issueId) {
        void qc.invalidateQueries({
          queryKey: codeReviewKeys.issueRounds(wsId, issueId),
        });
      }
    },
  });
}

export function useDeleteTaskCodeReviewComment(
  wsId: string,
  taskId: string,
  issueId?: string,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      api.deleteTaskCodeReviewComment(taskId, commentId, { workspaceId: wsId }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.taskRoot(wsId, taskId),
      });
      if (issueId) {
        void qc.invalidateQueries({
          queryKey: codeReviewKeys.issueRounds(wsId, issueId),
        });
      }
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
        queryKey: codeReviewKeys.taskRoot(wsId, taskId),
      });
      if (issueId) {
        void qc.invalidateQueries({
          queryKey: codeReviewKeys.issueRounds(wsId, issueId),
        });
      }
      void qc.invalidateQueries({ queryKey: inboxKeys.all(wsId) });
      void qc.invalidateQueries({ queryKey: ["inbox-entry"] });
      void qc.invalidateQueries({ queryKey: ["inbox-actionable"] });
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

export function taskCodeReviewPRContextOptions(
  wsId: string,
  taskId: string,
  repoPath = "",
) {
  return queryOptions({
    queryKey: codeReviewKeys.prContext(wsId, taskId, repoPath),
    queryFn: ({ signal }) =>
      api.getTaskCodeReviewPRContext(taskId, {
        workspaceId: wsId,
        signal,
        repoPath: repoPath || undefined,
      }),
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function useTaskCodeReviewPRContext(
  wsId: string,
  taskId: string | null | undefined,
  options?: { enabled?: boolean; repoPath?: string },
) {
  const repoPath = options?.repoPath ?? "";
  return useQuery({
    ...taskCodeReviewPRContextOptions(wsId, taskId ?? "", repoPath),
    enabled: Boolean(wsId && taskId) && (options?.enabled ?? true),
  });
}

export function useCreateOrUpdateTaskCodeReviewPR(
  wsId: string,
  taskId: string,
  issueId?: string,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateOrUpdateTaskCodeReviewPRRequest) =>
      api.createOrUpdateTaskCodeReviewPR(taskId, data, { workspaceId: wsId }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: codeReviewKeys.taskRoot(wsId, taskId),
      });
      if (issueId) {
        void qc.invalidateQueries({
          queryKey: codeReviewKeys.issueRounds(wsId, issueId),
        });
        void qc.invalidateQueries({
          queryKey: githubKeys.pullRequests(issueId),
        });
        void qc.invalidateQueries({
          queryKey: issueKeys.detail(wsId, issueId),
        });
      }
    },
  });
}
