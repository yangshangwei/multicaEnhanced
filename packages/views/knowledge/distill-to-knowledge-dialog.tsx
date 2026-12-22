"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  BookOpen,
  GitMerge,
  Info,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type {
  KnowledgeDocumentKind,
  KnowledgeSourceType,
  KnowledgeSuggestedAction,
} from "@multica/core/types";
import { api } from "@multica/core/api";
import {
  knowledgeDocumentsOptions,
  knowledgeFoldersOptions,
  useCreateKnowledgeDocument,
  useDistillKnowledge,
  useUpdateKnowledgeDocument,
} from "@multica/core/knowledge";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Badge } from "@multica/ui/components/ui/badge";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { useT } from "../i18n";
import {
  buildKnowledgeFolderTree,
  flattenKnowledgeFolderOptions,
} from "./folder-tree";

export interface DistillToKnowledgeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceType: Exclude<KnowledgeSourceType, "manual">;
  sourceWorkspaceId: string;
  sourceRefId: string;
  onSaved?: (documentId: string) => void;
}

const UNFILED_VALUE = "__unfiled__";
const MAX_KNOWLEDGE_CONTENT_BYTES = 128 * 1024;

export function DistillToKnowledgeDialog({
  open,
  onOpenChange,
  sourceType,
  sourceWorkspaceId,
  sourceRefId,
  onSaved,
}: DistillToKnowledgeDialogProps) {
  const { t } = useT("knowledge");
  const distill = useDistillKnowledge();
  const createDoc = useCreateKnowledgeDocument();
  const updateDoc = useUpdateKnowledgeDocument();

  const { data: foldersData } = useQuery({
    ...knowledgeFoldersOptions(),
    enabled: open,
  });
  const { data: activeDocsData } = useQuery({
    ...knowledgeDocumentsOptions({
      status: "active",
      include_content: false,
      limit: 200,
    }),
    enabled: open,
  });

  const folderOptions = useMemo(() => {
    const tree = buildKnowledgeFolderTree(foldersData ?? []);
    return flattenKnowledgeFolderOptions(tree);
  }, [foldersData]);

  const folderSelectItems = useMemo(() => {
    const map: Record<string, string> = {
      [UNFILED_VALUE]: t(($) => $.editor.folder_none),
    };
    for (const opt of folderOptions) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [folderOptions, t]);

  const kindSelectItems = useMemo<Record<KnowledgeDocumentKind, string>>(
    () => ({
      note: t(($) => $.kind.note),
      card: t(($) => $.kind.card),
      memory: t(($) => $.kind.memory),
    }),
    [t],
  );

  const [action, setAction] = useState<KnowledgeSuggestedAction>("create");
  const [targetDocId, setTargetDocId] = useState<string>("");
  const [suggestedTargetTitle, setSuggestedTargetTitle] = useState<string>("");
  const [folderId, setFolderId] = useState<string>(UNFILED_VALUE);
  const [kind, setKind] = useState<KnowledgeDocumentKind>("note");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [rationale, setRationale] = useState("");
  const [sourceTitle, setSourceTitle] = useState("");
  const [llmFallback, setLlmFallback] = useState(false);

  const activeDocs = useMemo(() => activeDocsData ?? [], [activeDocsData]);
  const targetDocSelectItems = useMemo(() => {
    const map: Record<string, string> = {};
    for (const doc of activeDocs) {
      map[doc.id] = doc.title || t(($) => $.list.untitled);
    }
    if (targetDocId && !map[targetDocId] && suggestedTargetTitle) {
      map[targetDocId] = suggestedTargetTitle;
    }
    return map;
  }, [activeDocs, suggestedTargetTitle, t, targetDocId]);

  const triggeredKeyRef = useRef<string | null>(null);

  const runDistill = () => {
    distill.mutate(
      {
        source_type: sourceType,
        source_workspace_id: sourceWorkspaceId,
        source_ref_id: sourceRefId,
      },
      {
        onSuccess: (res) => {
          setKind(res.kind ?? "note");
          setTitle(res.title);
          setSummary(res.summary);
          setContent(res.content);
          setTags(res.tags);
          setRationale(res.reason);
          setSourceTitle(res.source_title);
          setLlmFallback(res.llm_fallback);
          if (
            res.suggested_action === "merge" &&
            res.suggested_target_doc_id
          ) {
            setAction("merge");
            setTargetDocId(res.suggested_target_doc_id);
            setSuggestedTargetTitle(res.suggested_target_title ?? "");
          } else {
            setAction("create");
            setTargetDocId("");
            setSuggestedTargetTitle("");
          }
        },
      },
    );
  };

  useEffect(() => {
    if (!open) {
      triggeredKeyRef.current = null;
      return;
    }
    const key = `${sourceType}:${sourceWorkspaceId}:${sourceRefId}`;
    if (triggeredKeyRef.current === key) return;
    triggeredKeyRef.current = key;
    setFolderId(UNFILED_VALUE);
    setKind("note");
    setTagDraft("");
    runDistill();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sourceType, sourceWorkspaceId, sourceRefId]);

  const sourceLabel = useMemo(() => {
    if (sourceType === "chat") return t(($) => $.source.chat);
    if (sourceType === "issue") return t(($) => $.source.issue);
    return t(($) => $.source.code_review);
  }, [sourceType, t]);

  const handleAddTag = () => {
    const cleaned = tagDraft.trim().toLowerCase();
    if (!cleaned) return;
    if (!tags.includes(cleaned)) {
      setTags((prev) => [...prev, cleaned]);
    }
    setTagDraft("");
  };

  const handleRemoveTag = (tag: string) => {
    setTags((prev) => prev.filter((item) => item !== tag));
  };

  const handleSave = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      toast.error(t(($) => $.distill.title_required));
      return;
    }

    if (action === "merge") {
      if (!targetDocId) {
        toast.error(t(($) => $.distill.target_required));
        return;
      }
      try {
        // Always fetch the latest full target document before merging because
        // the dropdown list uses lightweight catalog rows (`include_content=false`)
        // and to avoid overwriting recent remote edits.
        const targetDoc = await api.getKnowledgeDocument(targetDocId);
        const baseContent = targetDoc.content.trim();
        const addContent = content.trim();
        let mergedContent = baseContent;
        if (addContent) {
          if (!baseContent) {
            mergedContent = addContent;
          } else if (!baseContent.includes(addContent)) {
            mergedContent = `${baseContent}\n\n---\n\n${addContent}`;
          }
        }
        if (
          new TextEncoder().encode(mergedContent).length >
          MAX_KNOWLEDGE_CONTENT_BYTES
        ) {
          toast.error(t(($) => $.errors.merge_failed));
          return;
        }
        const mergedTags = Array.from(
          new Set([...(targetDoc.tags ?? []), ...tags]),
        );
        const mergedSummary = targetDoc.summary.trim()
          ? targetDoc.summary
          : summary.trim();
        const updated = await updateDoc.mutateAsync({
          id: targetDocId,
          input: {
            title: targetDoc.title || trimmedTitle,
            summary: mergedSummary,
            content: mergedContent,
            tags: mergedTags,
          },
        });
        toast.success(t(($) => $.distill.merged_toast));
        onSaved?.(updated.id);
        onOpenChange(false);
      } catch {
        toast.error(t(($) => $.errors.merge_failed));
      }
      return;
    }

    try {
      const created = await createDoc.mutateAsync({
        folder_id: folderId === UNFILED_VALUE ? null : folderId,
        kind,
        title: trimmedTitle,
        summary: summary.trim(),
        content: content.trim(),
        tags,
        status: "active",
        origin: "distill_manual",
        source_type: sourceType,
        source_workspace_id: sourceWorkspaceId,
        source_ref_id: sourceRefId,
        source_title: sourceTitle,
        distillation_reason: rationale,
      });
      toast.success(t(($) => $.distill.saved_toast));
      onSaved?.(created.id);
      onOpenChange(false);
    } catch {
      toast.error(t(($) => $.errors.create_failed));
    }
  };

  const isSaving = createDoc.isPending || updateDoc.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-2xl"
        closeLabel={t(($) => $.distill.cancel)}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookOpen className="size-4 text-brand" aria-hidden="true" />
            <span>{t(($) => $.distill.dialog_title)}</span>
          </DialogTitle>
          <DialogDescription>
            {t(($) => $.distill.dialog_description)}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4 py-1">
          {distill.isPending ? (
            <div className="space-y-3 py-4" role="status" aria-live="polite">
              <p className="text-body text-muted-foreground">
                {t(($) => $.distill.loading, { source: sourceLabel })}
              </p>
              <Skeleton className="h-9 w-2/3" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : distill.isError ? (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-border bg-page-canvas p-4">
              <div className="flex items-center gap-2 text-body font-medium text-foreground">
                <AlertCircle
                  className="size-4 text-destructive-foreground"
                  aria-hidden="true"
                />
                <span>{t(($) => $.distill.error_title)}</span>
              </div>
              <p className="text-caption text-muted-foreground">
                {distill.error instanceof Error && distill.error.message
                  ? distill.error.message
                  : t(($) => $.distill.error_fallback)}
              </p>
              <Button variant="outline" size="sm" onClick={runDistill}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {t(($) => $.distill.retry)}
              </Button>
            </div>
          ) : (
            <>
              {llmFallback && (
                <div className="flex items-start gap-2 rounded-lg border border-border bg-page-canvas px-3 py-2.5 text-caption text-foreground">
                  <Info
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span>{t(($) => $.distill.fallback_notice)}</span>
                </div>
              )}

              {rationale && !llmFallback && (
                <div className="rounded-lg border border-border bg-page-canvas px-3 py-2">
                  <span className="text-micro font-medium text-muted-foreground">
                    {t(($) => $.distill.rationale_label)}
                  </span>
                  <p className="mt-0.5 text-caption text-foreground">
                    {rationale}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={action === "create" ? "brandSubtle" : "outline"}
                  onClick={() => setAction("create")}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  {t(($) => $.distill.action_create)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={action === "merge" ? "brandSubtle" : "outline"}
                  disabled={activeDocs.length === 0}
                  onClick={() => setAction("merge")}
                >
                  <GitMerge className="size-3.5" aria-hidden="true" />
                  {t(($) => $.distill.action_merge)}
                </Button>
              </div>

              {action === "merge" ? (
                <div className="space-y-1.5">
                  <label className="text-label font-medium text-foreground">
                    {t(($) => $.distill.target_note_label)}
                  </label>
                  <Select
                    items={targetDocSelectItems}
                    value={targetDocId || null}
                    onValueChange={(value) => setTargetDocId(value ?? "")}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue
                        placeholder={t(($) => $.distill.target_note_placeholder)}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {activeDocs.map((doc) => (
                        <SelectItem key={doc.id} value={doc.id}>
                          {doc.title || t(($) => $.list.untitled)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-label font-medium text-foreground">
                      {t(($) => $.distill.folder_label)}
                    </label>
                    <Select
                      items={folderSelectItems}
                      value={folderId}
                      onValueChange={(value) =>
                        setFolderId(value ?? UNFILED_VALUE)
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={UNFILED_VALUE}>
                          {t(($) => $.editor.folder_none)}
                        </SelectItem>
                        {folderOptions.map((opt) => (
                          <SelectItem key={opt.id} value={opt.id}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-label font-medium text-foreground">
                      {t(($) => $.kind.label)}
                    </label>
                    <Select
                      items={kindSelectItems}
                      value={kind}
                      onValueChange={(value) => {
                        if (
                          value === "note" ||
                          value === "card" ||
                          value === "memory"
                        ) {
                          setKind(value);
                        }
                      }}
                    >
                      <SelectTrigger
                        aria-label={t(($) => $.kind.label)}
                        className="w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="note">
                          {t(($) => $.kind.note)}
                        </SelectItem>
                        <SelectItem value="card">
                          {t(($) => $.kind.card)}
                        </SelectItem>
                        <SelectItem value="memory">
                          {t(($) => $.kind.memory)}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="distill-kb-title"
                  className="text-label font-medium text-foreground"
                >
                  {t(($) => $.distill.title_label)}
                </label>
                <Input
                  id="distill-kb-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t(($) => $.editor.title_placeholder)}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="distill-kb-summary"
                  className="text-label font-medium text-foreground"
                >
                  {t(($) => $.distill.summary_label)}
                </label>
                <Input
                  id="distill-kb-summary"
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder={t(($) => $.editor.summary_placeholder)}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="distill-kb-tags"
                  className="text-label font-medium text-foreground"
                >
                  {t(($) => $.distill.tags_label)}
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {tags.map((tag) => (
                    <Badge
                      key={tag}
                      variant="secondary"
                      className="gap-1 pr-1 text-caption"
                    >
                      <span>#{tag}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(tag)}
                        className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                        aria-label={t(($) => $.editor.remove_tag, { tag })}
                      >
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                  <Input
                    id="distill-kb-tags"
                    value={tagDraft}
                    onChange={(e) => setTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    onBlur={handleAddTag}
                    placeholder={t(($) => $.editor.add_tag_placeholder)}
                    className="h-7 w-44 text-caption"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="distill-kb-content"
                  className="text-label font-medium text-foreground"
                >
                  {t(($) => $.distill.content_label)}
                </label>
                <Textarea
                  id="distill-kb-content"
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={10}
                  className="font-mono text-label leading-relaxed"
                  placeholder={t(($) => $.editor.content_placeholder)}
                />
              </div>
            </>
          )}
        </DialogBody>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSaving}
          >
            {t(($) => $.distill.cancel)}
          </Button>
          <Button
            type="button"
            variant="default"
            onClick={handleSave}
            disabled={distill.isPending || distill.isError || isSaving}
          >
            {isSaving
              ? t(($) => $.distill.saving)
              : action === "merge"
                ? t(($) => $.distill.save_merge)
                : t(($) => $.distill.save_create)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
