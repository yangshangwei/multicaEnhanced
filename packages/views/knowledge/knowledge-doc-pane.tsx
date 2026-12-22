"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Check,
  Code2,
  Copy,
  Download,
  FileText,
  Folder,
  GitMerge,
  Hash,
  MoreHorizontal,
  Sparkles,
  Trash2,
  Type,
  X,
} from "lucide-react";
import type {
  KnowledgeDocument,
  KnowledgeDocumentKind,
  KnowledgeSourceType,
} from "@multica/core/types";
import { knowledgeDocumentDetailOptions } from "@multica/core/knowledge";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { ContentEditor, type ContentEditorRef } from "../editor/content-editor";
import { RichContent } from "../rich-content";
import { useT } from "../i18n";
import type { FlattenedFolderOption } from "./folder-tree";
import {
  buildMergedPreviewMarkdown,
  computeLineDiff,
} from "./knowledge-diff";
import {
  UNFILED_SELECT_VALUE,
  useKnowledgeDocDraft,
  type KnowledgeDocSavePayload,
} from "./use-knowledge-doc-draft";

export type KnowledgeDocEditorMode = "rich" | "source";

export interface KnowledgeDocTabItem {
  id: string;
  title: string;
}

export interface KnowledgeDocPaneProps {
  doc: KnowledgeDocument | null;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  flatFolders: readonly FlattenedFolderOption[];
  leadingSlot?: ReactNode;
  openTabs: readonly KnowledgeDocTabItem[];
  activeTabId: string | null;
  onSelectTab: (docId: string) => void;
  onCloseTab: (docId: string) => void;
  breadcrumbTrail?: string;
  isSaving: boolean;
  isPublishing: boolean;
  isMerging: boolean;
  onSave: (payload: KnowledgeDocSavePayload) => Promise<void>;
  onPublishDraft: (payload: KnowledgeDocSavePayload) => Promise<void>;
  onMergeDraft: (
    targetDocumentId: string,
    payload: KnowledgeDocSavePayload,
  ) => Promise<void>;
  onDiscardDraft: (doc: KnowledgeDocument) => void;
  onToggleArchive: () => Promise<void>;
  onRequestDelete: (doc: KnowledgeDocument) => void;
  onExport: (
    doc: Pick<KnowledgeDocument, "title" | "summary" | "tags" | "content">,
  ) => void;
}

function formatDate(iso: string): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}

export function KnowledgeDocPane({
  doc,
  isLoading,
  isError,
  onRetry,
  flatFolders,
  leadingSlot,
  openTabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  breadcrumbTrail,
  isSaving,
  isPublishing,
  isMerging,
  onSave,
  onPublishDraft,
  onMergeDraft,
  onDiscardDraft,
  onToggleArchive,
  onRequestDelete,
  onExport,
}: KnowledgeDocPaneProps) {
  const { t } = useT("knowledge");
  const [editorMode, setEditorMode] = useState<KnowledgeDocEditorMode>("rich");
  const [showMergeDiff, setShowMergeDiff] = useState(false);
  const editorRef = useRef<ContentEditorRef | null>(null);
  const unmountingRef = useRef(false);

  const {
    kind,
    setKind,
    title,
    setTitle,
    summary,
    setSummary,
    content,
    setContent,
    tags,
    setTags,
    tagInput,
    setTagInput,
    folderId,
    setFolderId,
    copiedRef,
    isDirty,
    folderSelectItems,
    buildPayload,
    handleManualSave,
    handleAddTag,
    handleCopyMention,
  } = useKnowledgeDocDraft({
    doc,
    flatFolders,
    onSave,
  });

  const latestSaveContextRef = useRef({
    content,
    buildPayload,
    onSave,
  });
  latestSaveContextRef.current = {
    content,
    buildPayload,
    onSave,
  };

  useEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
    };
  }, []);

  const flushEditorMarkdown = useCallback((): string => {
    if (editorMode === "rich") {
      const pending = editorRef.current?.flushPendingUpdate?.();
      if (typeof pending === "string") {
        setContent(pending);
        return pending;
      }
    }
    return content;
  }, [content, editorMode, setContent]);

  const handleSaveNow = useCallback(async () => {
    if (editorMode === "rich") {
      const pending = editorRef.current?.flushPendingUpdate?.();
      if (typeof pending === "string" && pending !== content) {
        setContent(pending);
        await onSave({ ...buildPayload(), content: pending });
        return;
      }
    }
    await handleManualSave();
  }, [buildPayload, content, editorMode, handleManualSave, onSave, setContent]);

  // Reset diff drawer when switching documents.
  const currentDocId = doc?.id ?? "";
  useEffect(() => {
    setShowMergeDiff(false);
  }, [currentDocId]);

  const suggestedTargetId =
    doc?.status === "draft" && doc.suggested_target_doc_id
      ? doc.suggested_target_doc_id
      : "";

  const { data: suggestedTargetDoc, isError: suggestedTargetError } = useQuery({
    ...knowledgeDocumentDetailOptions(suggestedTargetId),
    enabled: Boolean(suggestedTargetId),
  });

  const mergeDiff = useMemo(() => {
    if (!suggestedTargetDoc) return null;
    const mergedPreview = buildMergedPreviewMarkdown(
      suggestedTargetDoc.content,
      content,
    );
    return computeLineDiff(suggestedTargetDoc.content, mergedPreview, 2);
  }, [content, suggestedTargetDoc]);

  const kindSelectItems = useMemo<Record<KnowledgeDocumentKind, string>>(
    () => ({
      note: t(($) => $.kind.note),
      card: t(($) => $.kind.card),
      memory: t(($) => $.kind.memory),
    }),
    [t],
  );

  const sourceLabel = (sourceType: KnowledgeSourceType): string => {
    switch (sourceType) {
      case "chat":
        return t(($) => $.source.chat);
      case "issue":
        return t(($) => $.source.issue);
      case "code_review":
        return t(($) => $.source.code_review);
      default:
        return t(($) => $.source.manual);
    }
  };

  // Global keyboard shortcuts inside the active document pane:
  // Cmd/Ctrl+S saves immediately; Cmd/Ctrl+Shift+M toggles WYSIWYG vs Source.
  useEffect(() => {
    if (!doc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveNow();
        return;
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "m" &&
        doc.status !== "archived"
      ) {
        e.preventDefault();
        setEditorMode((prev) => (prev === "rich" ? "source" : "rich"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [doc, handleSaveNow]);

  if (isLoading && !doc) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-surface">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          {leadingSlot}
          <Skeleton className="h-4 w-48" />
        </div>
        <div className="mx-auto w-full max-w-[72ch] space-y-4 px-6 py-8">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
      </div>
    );
  }

  if (isError || !doc) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-surface">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          {leadingSlot}
          <span className="text-label font-medium text-muted-foreground">
            {t(($) => $.page.title)}
          </span>
        </div>
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-sm space-y-3 rounded-xl border border-border bg-page-canvas p-5 text-center">
            <p className="text-body text-muted-foreground">
              {t(($) => $.errors.load_failed)}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              {t(($) => $.errors.retry)}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const isDraft = doc.status === "draft";
  const isArchived = doc.status === "archived";

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Single 48px Precision Header (DESIGN.md aligned) */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          {leadingSlot}

          {openTabs.length > 0 ? (
            <div
              role="tablist"
              aria-label={t(($) => $.workspace.open_tabs_label)}
              className="flex min-w-0 items-center gap-1"
            >
              {openTabs.map((tab) => {
                const isActive = tab.id === activeTabId;
                const tabTitle = tab.title || t(($) => $.list.untitled);
                return (
                  <div
                    key={tab.id}
                    role="presentation"
                    className={cn(
                      "group flex h-8 max-w-48 shrink-0 items-center gap-1 rounded-md border px-2 text-caption transition-colors",
                      isActive
                        ? "border-surface-border bg-surface-selected font-semibold text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => onSelectTab(tab.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left focus-visible:outline-none"
                    >
                      <FileText
                        className={cn(
                          "size-3 shrink-0",
                          isActive ? "text-brand" : "text-faint-foreground",
                        )}
                        aria-hidden="true"
                      />
                      <span className="truncate">{tabTitle}</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(tab.id);
                      }}
                      aria-label={t(($) => $.workspace.close_tab, {
                        title: tabTitle,
                      })}
                      className={cn(
                        "inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        isActive
                          ? "opacity-80 hover:opacity-100"
                          : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                      )}
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
              <FileText className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
              <span className="truncate">
                {breadcrumbTrail || title || t(($) => $.list.untitled)}
              </span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!isArchived && (
            <span className="hidden text-caption text-muted-foreground tabular-nums lg:inline">
              {isSaving
                ? t(($) => $.editor.saving)
                : isDirty
                  ? t(($) => $.editor.unsaved_changes)
                  : t(($) => $.editor.saved)}
            </span>
          )}

          {!isArchived && isDirty && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={isSaving}
              onClick={() => void handleSaveNow()}
              className="h-7 px-2.5 text-caption"
            >
              {t(($) => $.editor.save_changes)}
            </Button>
          )}

          {isArchived ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void onToggleArchive()}
              className="h-7 gap-1 px-2.5 text-caption"
            >
              <ArchiveRestore className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.editor.restore)}</span>
            </Button>
          ) : (
            <div
              role="group"
              aria-label={t(($) => $.editor.toggle_source_hint)}
              title={t(($) => $.editor.toggle_source_hint)}
              className="inline-flex h-7 items-center rounded-md border border-border bg-page-canvas p-0.5"
            >
              <button
                type="button"
                aria-pressed={editorMode === "rich"}
                onClick={() => setEditorMode("rich")}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-sm px-2 text-caption font-medium transition-colors",
                  editorMode === "rich"
                    ? "bg-surface text-foreground shadow-[var(--surface-shadow)]"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Type className="size-3" aria-hidden="true" />
                <span>{t(($) => $.editor.mode_rich)}</span>
              </button>
              <button
                type="button"
                aria-pressed={editorMode === "source"}
                onClick={() => setEditorMode("source")}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-sm px-2 text-caption font-medium transition-colors",
                  editorMode === "source"
                    ? "bg-surface text-foreground shadow-[var(--surface-shadow)]"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Code2 className="size-3" aria-hidden="true" />
                <span>{t(($) => $.editor.mode_source)}</span>
              </button>
            </div>
          )}

          {doc.status === "active" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => void handleCopyMention()}
              aria-label={t(($) => $.editor.copy_reference)}
              title={t(($) => $.editor.copy_reference)}
              className="text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            >
              {copiedRef ? (
                <Check className="size-4 text-success-foreground" aria-hidden="true" />
              ) : (
                <Copy className="size-4" aria-hidden="true" />
              )}
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() =>
              onExport({
                title: title || doc.title || t(($) => $.list.untitled),
                summary,
                tags,
                content: flushEditorMarkdown(),
              })
            }
            aria-label={t(($) => $.editor.export_markdown)}
            title={t(($) => $.editor.export_markdown)}
            className="text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          >
            <Download className="size-4" aria-hidden="true" />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t(($) => $.card.actions_label, {
                    name: title || doc.title || t(($) => $.list.untitled),
                  })}
                  className="text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                />
              }
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {!isDraft && (
                <>
                  <DropdownMenuItem onClick={() => void onToggleArchive()}>
                    {isArchived ? (
                      <>
                        <ArchiveRestore className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.editor.restore)}</span>
                      </>
                    ) : (
                      <>
                        <Archive className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.editor.archive)}</span>
                      </>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem
                variant="destructive"
                onClick={() => onRequestDelete(doc)}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.editor.delete)}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Scrollable Reading / Editing Canvas */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-chat-launcher">
        <div className="mx-auto w-full max-w-[72ch] space-y-5 px-5 py-6 sm:px-8 sm:py-8">
          {/* Pending Distillation Draft Banner + Line-Level Diff Preview */}
          {isDraft && (
            <section
              aria-label={t(($) => $.draft_review.banner_title)}
              className="space-y-3 rounded-xl border border-border bg-page-canvas p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Sparkles
                      className="size-3.5 shrink-0 text-brand"
                      aria-hidden="true"
                    />
                    <span className="text-label font-semibold text-foreground">
                      {t(($) => $.draft_review.banner_title)}
                    </span>
                    <Badge variant="secondary" className="text-micro">
                      {t(($) => $.draft_review.origin_prefix, {
                        source: sourceLabel(doc.source_type),
                      })}
                    </Badge>
                    {doc.source_title && (
                      <span className="truncate text-caption text-muted-foreground">
                        · {doc.source_title}
                      </span>
                    )}
                  </div>
                  {doc.distillation_reason && (
                    <p className="text-caption text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {t(($) => $.draft_review.reason_label)}:{" "}
                      </span>
                      {doc.distillation_reason}
                    </p>
                  )}
                </div>
              </div>

              {suggestedTargetId && suggestedTargetError && (
                <p className="text-caption text-warning-foreground">
                  {t(($) => $.draft_review.target_missing)}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={isPublishing || isMerging}
                  onClick={() => {
                    const currentContent = flushEditorMarkdown();
                    void onPublishDraft({
                      ...buildPayload(),
                      content: currentContent,
                    });
                  }}
                  className="h-8 gap-1.5"
                >
                  <Check className="size-3.5" aria-hidden="true" />
                  <span>
                    {isPublishing
                      ? t(($) => $.draft_review.publishing)
                      : t(($) => $.draft_review.publish)}
                  </span>
                </Button>

                {suggestedTargetId && suggestedTargetDoc && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isPublishing || isMerging}
                      onClick={() => {
                        const currentContent = flushEditorMarkdown();
                        void onMergeDraft(suggestedTargetId, {
                          ...buildPayload(),
                          content: currentContent,
                        });
                      }}
                      className="h-8 gap-1.5"
                    >
                      <GitMerge className="size-3.5" aria-hidden="true" />
                      <span>
                        {isMerging
                          ? t(($) => $.draft_review.merging)
                          : t(($) => $.draft_review.merge, {
                              target: suggestedTargetDoc.title,
                            })}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowMergeDiff((v) => !v)}
                      className="h-8 text-caption text-muted-foreground"
                    >
                      {showMergeDiff
                        ? t(($) => $.draft_review.hide_target_preview)
                        : t(($) => $.draft_review.show_target_preview)}
                    </Button>
                  </>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isPublishing || isMerging}
                  onClick={() => onDiscardDraft(doc)}
                  className="ml-auto h-8 text-destructive hover:text-destructive"
                >
                  {t(($) => $.draft_review.discard)}
                </Button>
              </div>

              {showMergeDiff && suggestedTargetDoc && mergeDiff && (
                <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-caption font-semibold text-foreground">
                      {t(($) => $.draft_review.target_preview_heading, {
                        target: suggestedTargetDoc.title,
                      })}
                    </div>
                    {mergeDiff.addedCount > 0 && (
                      <Badge
                        variant="outline"
                        className="border-success/30 bg-success/10 text-micro text-success-foreground tabular-nums"
                      >
                        {t(($) => $.draft_review.diff_added_summary, {
                          count: mergeDiff.addedCount,
                        })}
                      </Badge>
                    )}
                  </div>

                  {mergeDiff.lines.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      {t(($) => $.draft_review.diff_no_changes)}
                    </p>
                  ) : (
                    <div
                      data-testid="knowledge-merge-diff"
                      className="max-h-64 overflow-y-auto rounded-md border border-border bg-page-canvas font-mono text-caption leading-5"
                    >
                      {mergeDiff.lines.map((line, index) => {
                        if (line.kind === "hunk") {
                          return (
                            <div
                              key={`hunk-${index}`}
                              className="border-y border-border bg-muted/60 px-3 py-1 text-micro text-muted-foreground"
                            >
                              {t(($) => $.draft_review.diff_unchanged_lines, {
                                count: line.collapsedCount ?? 0,
                              })}
                            </div>
                          );
                        }
                        return (
                          <div
                            key={`${line.kind}-${index}`}
                            className={cn(
                              "flex gap-2 whitespace-pre-wrap break-words px-3 py-0.5",
                              line.kind === "added" &&
                                "bg-success/10 text-success-foreground",
                              line.kind === "removed" &&
                                "bg-destructive/10 text-destructive-foreground",
                              line.kind === "context" && "text-muted-foreground",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className="w-3 shrink-0 select-none text-center font-semibold"
                            >
                              {line.kind === "added"
                                ? "+"
                                : line.kind === "removed"
                                  ? "-"
                                  : " "}
                            </span>
                            <span className="min-w-0 flex-1">
                              {line.text || "\u00a0"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Document Title */}
          <input
            type="text"
            value={title}
            disabled={isArchived}
            maxLength={240}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t(($) => $.editor.title_placeholder)}
            className="w-full border-none bg-transparent text-display-sm font-semibold text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-default"
          />

          {/* Compact Single-Line Metadata Row */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border pb-3 text-caption text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <Select
                value={kind}
                disabled={isArchived}
                items={kindSelectItems}
                onValueChange={(val) => {
                  if (val === "note" || val === "card" || val === "memory") {
                    setKind(val);
                  }
                }}
              >
                <SelectTrigger
                  aria-label={t(($) => $.kind.label)}
                  className="h-7 w-auto min-w-24 border-transparent bg-page-canvas px-2 text-caption hover:border-border"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="note">{t(($) => $.kind.note)}</SelectItem>
                  <SelectItem value="card">{t(($) => $.kind.card)}</SelectItem>
                  <SelectItem value="memory">
                    {t(($) => $.kind.memory)}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-1.5">
              <Folder className="size-3.5 shrink-0 text-faint-foreground" aria-hidden="true" />
              <Select
                value={folderId}
                disabled={isArchived}
                items={folderSelectItems}
                onValueChange={(val) => {
                  if (val) setFolderId(val);
                }}
              >
                <SelectTrigger
                  aria-label={t(($) => $.editor.folder_label)}
                  className="h-7 w-auto min-w-28 max-w-52 border-transparent bg-page-canvas px-2 text-caption hover:border-border"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNFILED_SELECT_VALUE}>
                    {t(($) => $.editor.folder_none)}
                  </SelectItem>
                  {flatFolders.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {tags.map((tag) => (
                <Badge
                  key={tag}
                  variant="secondary"
                  className="h-6 gap-1 px-2 text-caption font-normal"
                >
                  <span>#{tag}</span>
                  {!isArchived && (
                    <button
                      type="button"
                      onClick={() =>
                        setTags((prev) => prev.filter((item) => item !== tag))
                      }
                      aria-label={t(($) => $.editor.remove_tag, { tag })}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  )}
                </Badge>
              ))}
              {!isArchived && (
                <div className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 focus-within:bg-page-canvas">
                  <Hash
                    className="size-3 shrink-0 text-faint-foreground"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    onBlur={handleAddTag}
                    placeholder={t(($) => $.editor.add_tag_placeholder)}
                    className="w-28 bg-transparent text-caption text-foreground placeholder:text-muted-foreground focus:w-36 focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div className="ml-auto flex items-center gap-2 tabular-nums">
              {doc.source_type !== "manual" && (
                <Badge variant="outline" className="h-5 px-1.5 text-micro font-normal">
                  {sourceLabel(doc.source_type)}
                </Badge>
              )}
              <span>
                {t(($) => $.editor.meta_updated, {
                  time: formatDate(doc.updated_at),
                })}
              </span>
            </div>
          </div>

          {/* Inline Summary */}
          <input
            type="text"
            value={summary}
            disabled={isArchived}
            maxLength={1000}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={t(($) => $.editor.summary_placeholder)}
            className="w-full border-none bg-transparent text-body text-muted-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-default"
          />

          {/* Main Body: Tiptap WYSIWYG (default) or Markdown Source (Cmd+Shift+M) */}
          {isArchived ? (
            <div className="min-h-48 pt-1">
              {content.trim() ? (
                <RichContent content={content} />
              ) : (
                <p className="text-body text-muted-foreground">
                  {t(($) => $.workspace.empty_content_hint)}
                </p>
              )}
            </div>
          ) : editorMode === "rich" ? (
            <div className="min-h-[380px] pt-1" data-testid="knowledge-rich-editor">
              <ContentEditor
                ref={editorRef}
                key={doc.id}
                value={content}
                onUpdate={(markdown) => {
                  if (unmountingRef.current) {
                    const latest = latestSaveContextRef.current;
                    if (markdown !== latest.content) {
                      void latest
                        .onSave({ ...latest.buildPayload(), content: markdown })
                        .catch(() => undefined);
                    }
                    return;
                  }
                  setContent(markdown);
                }}
                placeholder={t(($) => $.editor.content_placeholder)}
                showBubbleMenu
                flushPendingOnUnmount
                className="min-h-[380px]"
              />
            </div>
          ) : (
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={t(($) => $.editor.content_placeholder)}
              className="min-h-[420px] resize-y rounded-lg border border-border bg-page-canvas/50 p-4 font-mono text-label leading-6 shadow-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
            />
          )}
        </div>
      </div>
    </div>
  );
}
