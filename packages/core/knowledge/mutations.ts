import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type {
  CreateKnowledgeDocumentRequest,
  CreateKnowledgeFolderRequest,
  DistillKnowledgeRequest,
  KnowledgeFolder,
  MergeKnowledgeDraftRequest,
  PublishKnowledgeDraftRequest,
  UpdateKnowledgeDocumentRequest,
  UpdateKnowledgeFolderRequest,
} from "../types/knowledge";
import {
  applyKnowledgeDocumentOptimisticPatch,
  beginLocalKnowledgeMutation,
  markLocalKnowledgeMutation,
  patchKnowledgeDocumentInCaches,
} from "./cache";
import { knowledgeKeys } from "./queries";

function invalidateDocumentCollections(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
  qc.invalidateQueries({ queryKey: knowledgeKeys.counts() });
  qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
  qc.invalidateQueries({ queryKey: ["personal-knowledge", "tags"] });
}

export function useCreateKnowledgeFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateKnowledgeFolderRequest) => api.createKnowledgeFolder(input),
    onSuccess: (folder) => {
      markLocalKnowledgeMutation("folder_created", folder.id);
      qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
    },
  });
}

export function useUpdateKnowledgeFolder() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async ({ id, input }: { id: string; input: UpdateKnowledgeFolderRequest }) => {
      const echoHandle = beginLocalKnowledgeMutation("folder_updated", id);
      await qc.cancelQueries({ queryKey: knowledgeKeys.folders() });
      const prevFolders = qc.getQueryData<KnowledgeFolder[]>(knowledgeKeys.folders());
      const patch: Partial<KnowledgeFolder> = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.description !== undefined) patch.description = input.description;
      if (input.position !== undefined) patch.position = input.position;
      if (input.parent_id !== undefined) patch.parent_id = input.parent_id;
      qc.setQueryData<KnowledgeFolder[]>(knowledgeKeys.folders(), (old) =>
        old ? old.map((folder) => (folder.id === id ? { ...folder, ...patch } : folder)) : old,
      );
      return { echoHandle, prevFolders };
    },
    mutationFn: ({ id, input }: { id: string; input: UpdateKnowledgeFolderRequest }) =>
      api.updateKnowledgeFolder(id, input),
    onSuccess: (folder, _vars, ctx) => {
      ctx?.echoHandle.finalize();
      if (folder?.id) {
        qc.setQueryData<KnowledgeFolder[]>(knowledgeKeys.folders(), (old) =>
          old ? old.map((item) => (item.id === folder.id ? folder : item)) : old,
        );
      }
      qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
    },
    onError: (_err, _vars, ctx) => {
      ctx?.echoHandle.cancel();
      if (ctx?.prevFolders !== undefined && qc.getQueryData(knowledgeKeys.folders()) !== undefined) {
        qc.setQueryData(knowledgeKeys.folders(), ctx.prevFolders);
      }
    },
  });
}

export function useDeleteKnowledgeFolder() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: (id) => beginLocalKnowledgeMutation("folder_deleted", id),
    mutationFn: (id: string) => api.deleteKnowledgeFolder(id),
    onSuccess: (_res, _id, echoHandle) => {
      echoHandle?.finalize();
      qc.invalidateQueries({ queryKey: knowledgeKeys.folders() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.documents() });
    },
    onError: (_err, _id, echoHandle) => {
      echoHandle?.cancel();
    },
  });
}

export function useCreateKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateKnowledgeDocumentRequest) => api.createKnowledgeDocument(input),
    onSuccess: (doc) => {
      markLocalKnowledgeMutation(
        doc.status === "draft" ? "draft_created" : "document_created",
        doc.id,
      );
      qc.setQueryData(knowledgeKeys.documentDetail(doc.id), doc);
      invalidateDocumentCollections(qc);
    },
  });
}

export function useUpdateKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: async ({ id, input }: { id: string; input: UpdateKnowledgeDocumentRequest }) => {
      const echoHandle = beginLocalKnowledgeMutation("document_updated", id);
      await Promise.all([
        qc.cancelQueries({ queryKey: knowledgeKeys.documentDetail(id) }),
        qc.cancelQueries({ queryKey: knowledgeKeys.documents() }),
      ]);
      const snapshot = applyKnowledgeDocumentOptimisticPatch(qc, id, input);
      return { echoHandle, ...snapshot };
    },
    mutationFn: ({ id, input }: { id: string; input: UpdateKnowledgeDocumentRequest }) =>
      api.updateKnowledgeDocument(id, input),
    onSuccess: (doc, _vars, ctx) => {
      ctx?.echoHandle.finalize();
      patchKnowledgeDocumentInCaches(qc, doc, ctx?.prevDoc);
    },
    onError: (_err, { id }, ctx) => {
      ctx?.echoHandle.cancel();
      const detailKey = knowledgeKeys.documentDetail(id);
      if (ctx?.prevDoc !== undefined && qc.getQueryData(detailKey) !== undefined) {
        qc.setQueryData(detailKey, ctx.prevDoc);
      }
      for (const [queryKey, prevList] of ctx?.prevLists ?? []) {
        if (qc.getQueryData(queryKey) === undefined) continue;
        qc.setQueryData(queryKey, prevList);
      }
    },
  });
}

export function useDeleteKnowledgeDocument() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: (id) => beginLocalKnowledgeMutation("document_deleted", id),
    mutationFn: (id: string) => api.deleteKnowledgeDocument(id),
    onSuccess: (_res, id, echoHandle) => {
      echoHandle?.finalize();
      qc.removeQueries({ queryKey: knowledgeKeys.documentDetail(id) });
      invalidateDocumentCollections(qc);
    },
    onError: (_err, _id, echoHandle) => {
      echoHandle?.cancel();
    },
  });
}

export function usePublishKnowledgeDraft() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: ({ id }) => beginLocalKnowledgeMutation("draft_published", id),
    mutationFn: ({ id, input }: { id: string; input?: PublishKnowledgeDraftRequest }) =>
      api.publishKnowledgeDraft(id, input),
    onSuccess: (doc, _vars, echoHandle) => {
      echoHandle?.finalize();
      qc.setQueryData(knowledgeKeys.documentDetail(doc.id), doc);
      invalidateDocumentCollections(qc);
    },
    onError: (_err, _vars, echoHandle) => {
      echoHandle?.cancel();
    },
  });
}

export function useMergeKnowledgeDraft() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: ({ input }) =>
      beginLocalKnowledgeMutation("draft_merged", input.target_document_id),
    mutationFn: ({ id, input }: { id: string; input: MergeKnowledgeDraftRequest }) =>
      api.mergeKnowledgeDraft(id, input),
    onSuccess: (merged, { id }, echoHandle) => {
      echoHandle?.finalize();
      qc.removeQueries({ queryKey: knowledgeKeys.documentDetail(id) });
      qc.setQueryData(knowledgeKeys.documentDetail(merged.id), merged);
      invalidateDocumentCollections(qc);
    },
    onError: (_err, _vars, echoHandle) => {
      echoHandle?.cancel();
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
    onMutate: () => beginLocalKnowledgeMutation("distillation_job_updated", ""),
    mutationFn: (id: string) => api.retryKnowledgeDistillationJob(id),
    onSuccess: (_job, _id, echoHandle) => {
      echoHandle?.finalize();
      qc.invalidateQueries({ queryKey: knowledgeKeys.distillationJobsAll() });
      qc.invalidateQueries({ queryKey: knowledgeKeys.counts() });
    },
    onError: (_err, _id, echoHandle) => {
      echoHandle?.cancel();
    },
  });
}
