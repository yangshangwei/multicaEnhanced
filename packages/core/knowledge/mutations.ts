import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type {
  CreateKnowledgeDocumentRequest,
  CreateKnowledgeFolderRequest,
  DistillKnowledgeRequest,
  MergeKnowledgeDraftRequest,
  PublishKnowledgeDraftRequest,
  UpdateKnowledgeDocumentRequest,
  UpdateKnowledgeFolderRequest,
} from "../types/knowledge";
import { knowledgeKeys } from "./queries";

function invalidatePersonalKnowledge(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: knowledgeKeys.all() });
}

export function useCreateKnowledgeFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateKnowledgeFolderRequest) => api.createKnowledgeFolder(input),
    onSuccess: () => invalidatePersonalKnowledge(qc),
  });
}

export function useUpdateKnowledgeFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateKnowledgeFolderRequest }) =>
      api.updateKnowledgeFolder(id, input),
    onSuccess: () => invalidatePersonalKnowledge(qc),
  });
}

export function useDeleteKnowledgeFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteKnowledgeFolder(id),
    onSuccess: () => invalidatePersonalKnowledge(qc),
  });
}

export function useCreateKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateKnowledgeDocumentRequest) => api.createKnowledgeDocument(input),
    onSuccess: (doc) => {
      qc.setQueryData(knowledgeKeys.documentDetail(doc.id), doc);
      invalidatePersonalKnowledge(qc);
    },
  });
}

export function useUpdateKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateKnowledgeDocumentRequest }) =>
      api.updateKnowledgeDocument(id, input),
    onSuccess: (doc) => {
      qc.setQueryData(knowledgeKeys.documentDetail(doc.id), doc);
      invalidatePersonalKnowledge(qc);
    },
  });
}

export function useDeleteKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteKnowledgeDocument(id),
    onSuccess: (_, id) => {
      qc.removeQueries({ queryKey: knowledgeKeys.documentDetail(id) });
      invalidatePersonalKnowledge(qc);
    },
  });
}

export function usePublishKnowledgeDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input?: PublishKnowledgeDraftRequest }) =>
      api.publishKnowledgeDraft(id, input),
    onSuccess: (doc) => {
      qc.setQueryData(knowledgeKeys.documentDetail(doc.id), doc);
      invalidatePersonalKnowledge(qc);
    },
  });
}

export function useMergeKnowledgeDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: MergeKnowledgeDraftRequest }) =>
      api.mergeKnowledgeDraft(id, input),
    onSuccess: (merged, { id }) => {
      qc.removeQueries({ queryKey: knowledgeKeys.documentDetail(id) });
      qc.setQueryData(knowledgeKeys.documentDetail(merged.id), merged);
      invalidatePersonalKnowledge(qc);
    },
  });
}

export function useDistillKnowledge() {
  return useMutation({
    mutationFn: (input: DistillKnowledgeRequest) => api.distillKnowledge(input),
  });
}

export function useRetryKnowledgeDistillationJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.retryKnowledgeDistillationJob(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["personal-knowledge", "distillation-jobs"] });
      invalidatePersonalKnowledge(qc);
    },
  });
}
