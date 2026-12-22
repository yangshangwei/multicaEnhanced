import { queryOptions } from "@tanstack/react-query";
import { api } from "../api";
import type {
  ListKnowledgeDistillationJobsParams,
  ListKnowledgeDocumentsParams,
} from "../types/knowledge";

export const knowledgeKeys = {
  all: () => ["personal-knowledge"] as const,
  folders: () => ["personal-knowledge", "folders"] as const,
  counts: () => ["personal-knowledge", "counts"] as const,
  tags: (status?: string) => ["personal-knowledge", "tags", status ?? "all"] as const,
  documents: () => ["personal-knowledge", "documents"] as const,
  documentList: (params?: ListKnowledgeDocumentsParams) =>
    [
      "personal-knowledge",
      "documents",
      {
        status: params?.status ?? "all",
        kind: params?.kind ?? "",
        scope: params?.scope ?? "all",
        source_workspace_id: params?.source_workspace_id ?? "",
        folder_id: params?.folder_id ?? "",
        tag: params?.tag ?? "",
        q: params?.q ?? "",
        limit: params?.limit ?? 50,
        offset: params?.offset ?? 0,
        include_content: params?.include_content ?? true,
      },
    ] as const,
  documentDetail: (id: string) => ["personal-knowledge", "document", id] as const,
  distillationJobsAll: () => ["personal-knowledge", "distillation-jobs"] as const,
  distillationJobs: (params?: ListKnowledgeDistillationJobsParams) =>
    [
      "personal-knowledge",
      "distillation-jobs",
      {
        status: params?.status ?? "all",
        limit: params?.limit ?? 50,
        offset: params?.offset ?? 0,
      },
    ] as const,
};

export function knowledgeFoldersOptions() {
  return queryOptions({
    queryKey: knowledgeKeys.folders(),
    queryFn: ({ signal }) => api.listKnowledgeFolders({ signal }),
    staleTime: 60_000,
  });
}

export function knowledgeCountsOptions() {
  return queryOptions({
    queryKey: knowledgeKeys.counts(),
    queryFn: ({ signal }) => api.getKnowledgeCounts({ signal }),
    staleTime: 30_000,
  });
}

export function knowledgeTagsOptions(status?: string) {
  return queryOptions({
    queryKey: knowledgeKeys.tags(status),
    queryFn: ({ signal }) => api.listKnowledgeTags(status, { signal }),
    staleTime: 60_000,
  });
}

export function knowledgeDocumentsOptions(params?: ListKnowledgeDocumentsParams) {
  return queryOptions({
    queryKey: knowledgeKeys.documentList(params),
    queryFn: ({ signal }) => api.listKnowledgeDocuments(params, { signal }),
    staleTime: 30_000,
  });
}

export function knowledgeDocumentDetailOptions(id: string) {
  return queryOptions({
    queryKey: knowledgeKeys.documentDetail(id),
    queryFn: ({ signal }) => api.getKnowledgeDocument(id, { signal }),
    enabled: Boolean(id),
    staleTime: 30_000,
  });
}

export function knowledgeDistillationJobsOptions(params?: ListKnowledgeDistillationJobsParams) {
  return queryOptions({
    queryKey: knowledgeKeys.distillationJobs(params),
    queryFn: ({ signal }) => api.listKnowledgeDistillationJobs(params, { signal }),
    staleTime: 10_000,
  });
}
