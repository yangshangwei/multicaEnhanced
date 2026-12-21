"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BookOpen,
  Check,
  Copy,
  Eye,
  GitMerge,
  Menu,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  knowledgePath,
  type AccountKnowledgeDestination,
  type KnowledgeTab,
} from "@multica/core/paths";
import type {
  KnowledgeDocument,
  KnowledgeDocumentStatus,
  KnowledgeSourceType,
} from "@multica/core/types";
import {
  knowledgeCountsOptions,
  knowledgeDocumentDetailOptions,
  knowledgeDocumentsOptions,
  knowledgeFoldersOptions,
  knowledgeTagsOptions,
  useCreateKnowledgeDocument,
  useDeleteKnowledgeDocument,
  useMergeKnowledgeDraft,
  usePublishKnowledgeDraft,
  useUpdateKnowledgeDocument,
} from "@multica/core/knowledge";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import { Button } from "@multica/ui/components/ui/button";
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
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@multica/ui/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { useOptionalNavigation } from "../navigation";
import { RichContent } from "../rich-content";
import { useT } from "../i18n";
import {
  buildKnowledgeFolderTree,
  flattenKnowledgeFolderOptions,
} from "./folder-tree";
import { KnowledgeFolderRail } from "./folder-rail";

const UNFILED_SELECT_VALUE = "__unfiled__";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function tabToStatus(tab: KnowledgeTab): KnowledgeDocumentStatus {
  if (tab === "drafts") return "draft";
  if (tab === "archived") return "archived";
  return "active";
}

function formatShortDate(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function sanitizeMentionLabel(title: string): string {
  return title.replaceAll("[", "(").replaceAll("]", ")").trim() || "Knowledge";
}

export interface KnowledgePageProps {
  destination: AccountKnowledgeDestination;
}

export function KnowledgePage({ destination }: KnowledgePageProps) {
  const { t } = useT("knowledge");
  const navigation = useOptionalNavigation();

  const [fallbackState, setFallbackState] = useState<{
    tab: KnowledgeTab;
    docId: string | null;
    folderId: string | null;
    tag: string | null;
  }>({
    tab: destination.knowledgeTab,
    docId: destination.knowledgeDocId,
    folderId: destination.knowledgeFolderId,
    tag: destination.knowledgeTag,
  });

  useEffect(() => {
    setFallbackState({
      tab: destination.knowledgeTab,
      docId: destination.knowledgeDocId,
      folderId: destination.knowledgeFolderId,
      tag: destination.knowledgeTag,
    });
  }, [
    destination.knowledgeTab,
    destination.knowledgeDocId,
    destination.knowledgeFolderId,
    destination.knowledgeTag,
  ]);

  const activeTab = fallbackState.tab;
  const activeFolderId = fallbackState.folderId;
  const activeTag = fallbackState.tag;
  const selectedDocId = fallbackState.docId;

  const navigateKnowledge = useCallback(
    (next: {
      tab?: KnowledgeTab;
      docId?: string | null;
      folderId?: string | null;
      tag?: string | null;
    }) => {
      const merged = {
        tab: next.tab !== undefined ? next.tab : activeTab,
        docId: next.docId !== undefined ? next.docId : selectedDocId,
        folderId:
          next.folderId !== undefined ? next.folderId : activeFolderId,
        tag: next.tag !== undefined ? next.tag : activeTag,
      };
      setFallbackState(merged);
      if (!navigation) return;
      const safeDocId =
        merged.docId && UUID_PATTERN.test(merged.docId) ? merged.docId : null;
      const safeFolderId =
        merged.folderId === "unfiled" ||
        (merged.folderId && UUID_PATTERN.test(merged.folderId))
          ? merged.folderId
          : null;
      navigation.replace(
        knowledgePath({
          knowledgeTab: merged.tab,
          knowledgeDocId: safeDocId,
          knowledgeFolderId: safeFolderId,
          knowledgeTag: merged.tag,
        }),
      );
    },
    [activeFolderId, activeTab, activeTag, navigation, selectedDocId],
  );

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [mobileRailOpen, setMobileRailOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const status = tabToStatus(activeTab);

  const { data: countsData } = useQuery(knowledgeCountsOptions());
  const { data: foldersData } = useQuery(knowledgeFoldersOptions());
  const { data: tagsData } = useQuery(knowledgeTagsOptions(status));
  const {
    data: docsData,
    isLoading: docsLoading,
    isError: docsError,
    refetch: refetchDocs,
  } = useQuery(
    knowledgeDocumentsOptions({
      status,
      folder_id: activeTab === "all" && activeFolderId ? activeFolderId : undefined,
      tag: activeTag ?? undefined,
      q: debouncedQuery || undefined,
      limit: 200,
    }),
  );

  const documents = useMemo(() => docsData ?? [], [docsData]);
  const counts = countsData ?? { active: 0, draft: 0, archived: 0 };
  const folderTree = useMemo(
    () => buildKnowledgeFolderTree(foldersData ?? []),
    [foldersData],
  );
  const flatFolders = useMemo(
    () => flattenKnowledgeFolderOptions(folderTree),
    [folderTree],
  );

  const { data: detailDoc } = useQuery({
    ...knowledgeDocumentDetailOptions(selectedDocId ?? ""),
    enabled: Boolean(selectedDocId),
  });

  const selectedDoc: KnowledgeDocument | null = useMemo(() => {
    if (!selectedDocId) return null;
    if (detailDoc && detailDoc.id === selectedDocId) return detailDoc;
    return documents.find((doc) => doc.id === selectedDocId) ?? null;
  }, [detailDoc, documents, selectedDocId]);

  const createDoc = useCreateKnowledgeDocument();
  const updateDoc = useUpdateKnowledgeDocument();
  const deleteDoc = useDeleteKnowledgeDocument();
  const publishDraft = usePublishKnowledgeDraft();
  const mergeDraft = useMergeKnowledgeDraft();

  const handleCreateNote = async () => {
    try {
      const folderId =
        activeTab === "all" && activeFolderId && activeFolderId !== "unfiled"
          ? activeFolderId
          : null;
      const created = await createDoc.mutateAsync({
        folder_id: folderId,
        title: t(($) => $.list.untitled),
        summary: "",
        content: "",
        tags: activeTag ? [activeTag] : [],
        status: "active",
        origin: "manual",
        source_type: "manual",
      });
      navigateKnowledge({ tab: "all", docId: created.id });
    } catch {
      toast.error(t(($) => $.errors.create_failed));
    }
  };

  const sourceLabel = useCallback(
    (source: KnowledgeSourceType) => {
      if (source === "chat") return t(($) => $.source.chat);
      if (source === "issue") return t(($) => $.source.issue);
      if (source === "code_review") return t(($) => $.source.code_review);
      return t(($) => $.source.manual);
    },
    [t],
  );

  const currentScopeTitle = useMemo(() => {
    if (activeTab === "drafts") return t(($) => $.nav.drafts);
    if (activeTab === "archived") return t(($) => $.nav.archived);
    if (activeFolderId === "unfiled") return t(($) => $.nav.unfiled);
    if (activeFolderId) {
      const found = flatFolders.find((item) => item.id === activeFolderId);
      if (found) return found.name;
    }
    return t(($) => $.nav.all_notes);
  }, [activeFolderId, activeTab, flatFolders, t]);

  const hasActiveFilters = Boolean(debouncedQuery || activeFolderId || activeTag);

  const railNode = (
    <KnowledgeFolderRail
      activeTab={activeTab}
      activeFolderId={activeFolderId}
      activeTag={activeTag}
      counts={counts}
      folderTree={folderTree}
      tags={tagsData ?? []}
      onSelectTab={(tab) =>
        navigateKnowledge({ tab, folderId: null, tag: null, docId: null })
      }
      onSelectFolder={(folderId) =>
        navigateKnowledge({ tab: "all", folderId, docId: null })
      }
      onSelectTag={(tag) => navigateKnowledge({ tag, docId: null })}
      onCloseMobileSheet={() => setMobileRailOpen(false)}
    />
  );

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-surface">
      <aside className="hidden w-[220px] shrink-0 flex-col border-r border-border lg:flex">
        {railNode}
      </aside>

      <Sheet open={mobileRailOpen} onOpenChange={setMobileRailOpen}>
        <SheetContent
          side="left"
          className="w-[260px] gap-0 p-0"
          showMaximizeButton={false}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t(($) => $.page.title)}</SheetTitle>
          </SheetHeader>
          {railNode}
        </SheetContent>
      </Sheet>

      <section
        aria-label={currentScopeTitle}
        className={cn(
          "flex min-h-0 w-full shrink-0 flex-col border-r border-border bg-page-canvas lg:w-[304px]",
          selectedDocId ? "hidden lg:flex" : "flex",
        )}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="max-lg:min-h-11 max-lg:min-w-11 lg:hidden"
              onClick={() => setMobileRailOpen(true)}
              aria-label={t(($) => $.nav.open_navigation)}
            >
              <Menu className="size-4" />
            </Button>
            <h2 className="truncate text-label font-semibold text-foreground">
              {currentScopeTitle}
            </h2>
            {activeTag && (
              <Badge
                variant="outline"
                className="h-5 gap-1 border-brand/30 bg-brand/10 px-1.5 text-micro text-brand"
              >
                <span>#{activeTag}</span>
                <button
                  type="button"
                  onClick={() => navigateKnowledge({ tag: null })}
                  aria-label={t(($) => $.nav.clear_tag_filter)}
                >
                  <X className="size-2.5" />
                </button>
              </Badge>
            )}
          </div>

          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={handleCreateNote}
            disabled={createDoc.isPending}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>{t(($) => $.list.new_note)}</span>
          </Button>
        </div>

        <div className="shrink-0 border-b border-border px-3 py-2">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t(($) => $.list.search_placeholder)}
              className="h-8 bg-surface pr-7 pl-8 text-label"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                className="absolute right-2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                aria-label={t(($) => $.list.clear_search)}
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-2 pb-chat-launcher">
          {docsLoading ? (
            <div className="space-y-2 p-1" role="status">
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-16 w-full rounded-lg" />
            </div>
          ) : docsError ? (
            <div className="space-y-3 rounded-lg border border-border bg-surface p-4 text-center">
              <p className="text-caption text-muted-foreground">
                {t(($) => $.errors.load_failed)}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => refetchDocs()}
              >
                {t(($) => $.errors.retry)}
              </Button>
            </div>
          ) : documents.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-surface text-muted-foreground">
                {activeTab === "drafts" ? (
                  <Sparkles className="size-4" aria-hidden="true" />
                ) : (
                  <BookOpen className="size-4" aria-hidden="true" />
                )}
              </div>
              <p className="mt-3 text-label font-medium text-foreground">
                {hasActiveFilters
                  ? t(($) => $.list.empty_search_title)
                  : activeTab === "drafts"
                    ? t(($) => $.list.empty_drafts_title)
                    : activeTab === "archived"
                      ? t(($) => $.list.empty_archived_title)
                      : t(($) => $.list.empty_active_title)}
              </p>
              <p className="mt-1.5 text-caption text-muted-foreground">
                {hasActiveFilters
                  ? t(($) => $.list.empty_search_description)
                  : activeTab === "drafts"
                    ? t(($) => $.list.empty_drafts_description)
                    : activeTab === "archived"
                      ? t(($) => $.list.empty_archived_description)
                      : t(($) => $.list.empty_active_description)}
              </p>
              <div className="mt-4">
                {hasActiveFilters ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchInput("");
                      navigateKnowledge({
                        folderId: null,
                        tag: null,
                        docId: null,
                      });
                    }}
                  >
                    {t(($) => $.list.reset_filters)}
                  </Button>
                ) : activeTab === "all" ? (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={handleCreateNote}
                    disabled={createDoc.isPending}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {t(($) => $.list.new_note)}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <ul className="space-y-1">
              {documents.map((doc) => {
                const isSelected = doc.id === selectedDocId;
                return (
                  <li key={doc.id}>
                    <button
                      type="button"
                      onClick={() => navigateKnowledge({ docId: doc.id })}
                      className={cn(
                        "flex w-full flex-col gap-1 rounded-lg px-2.5 py-2.5 text-left transition-colors",
                        isSelected
                          ? "bg-surface-selected text-surface-selected-foreground"
                          : "text-foreground hover:bg-surface-hover",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-1 text-label font-medium text-foreground">
                          {doc.title || t(($) => $.list.untitled)}
                        </span>
                        <span className="shrink-0 text-micro text-muted-foreground tabular-nums">
                          {formatShortDate(doc.updated_at)}
                        </span>
                      </div>

                      {doc.summary && (
                        <p className="line-clamp-2 text-caption text-muted-foreground">
                          {doc.summary}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {doc.status === "draft" ? (
                          <>
                            <Badge
                              variant="outline"
                              className="h-4.5 px-1.5 text-micro font-normal"
                            >
                              {sourceLabel(doc.source_type)}
                            </Badge>
                            {doc.suggested_action === "merge" ? (
                              <Badge
                                variant="outline"
                                className="h-4.5 border-brand/30 bg-brand/10 px-1.5 text-micro font-medium text-brand"
                              >
                                {t(($) => $.list.badge_merge_suggested)}
                              </Badge>
                            ) : (
                              <Badge
                                variant="secondary"
                                className="h-4.5 px-1.5 text-micro font-normal"
                              >
                                {t(($) => $.list.badge_new_suggested)}
                              </Badge>
                            )}
                          </>
                        ) : (
                          doc.tags.slice(0, 2).map((tag) => (
                            <span
                              key={tag}
                              className="text-micro text-muted-foreground"
                            >
                              #{tag}
                            </span>
                          ))
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <main
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col bg-surface",
          selectedDocId ? "flex" : "hidden lg:flex",
        )}
      >
        {selectedDoc ? (
          <KnowledgeDocumentEditorPane
            key={selectedDoc.id}
            doc={selectedDoc}
            flatFolders={flatFolders}
            sourceLabel={sourceLabel(selectedDoc.source_type)}
            onBack={() => navigateKnowledge({ docId: null })}
            onSave={async (input) => {
              await updateDoc.mutateAsync({ id: selectedDoc.id, input });
            }}
            onToggleArchive={async () => {
              const nextStatus: KnowledgeDocumentStatus =
                selectedDoc.status === "archived" ? "active" : "archived";
              try {
                await updateDoc.mutateAsync({
                  id: selectedDoc.id,
                  input: { status: nextStatus },
                });
                navigateKnowledge({
                  tab: nextStatus === "archived" ? "archived" : "all",
                  docId: selectedDoc.id,
                });
              } catch {
                toast.error(t(($) => $.errors.save_failed));
              }
            }}
            onDelete={async () => {
              try {
                await deleteDoc.mutateAsync(selectedDoc.id);
                if (selectedDoc.status === "draft") {
                  toast.success(t(($) => $.draft_review.discarded_toast));
                }
                navigateKnowledge({ docId: null });
              } catch {
                toast.error(t(($) => $.errors.delete_failed));
              }
            }}
            onPublishDraft={async (draftPayload) => {
              try {
                const published = await publishDraft.mutateAsync({
                  id: selectedDoc.id,
                  input: draftPayload,
                });
                toast.success(t(($) => $.draft_review.published_toast));
                navigateKnowledge({ tab: "all", docId: published.id });
              } catch {
                toast.error(t(($) => $.errors.publish_failed));
              }
            }}
            onMergeDraft={async (targetDocumentId, draftPayload) => {
              try {
                const merged = await mergeDraft.mutateAsync({
                  id: selectedDoc.id,
                  input: {
                    target_document_id: targetDocumentId,
                    ...draftPayload,
                  },
                });
                toast.success(t(($) => $.draft_review.merged_toast));
                navigateKnowledge({ tab: "all", docId: merged.id });
              } catch {
                toast.error(t(($) => $.errors.merge_failed));
              }
            }}
            isMutating={{
              saving: updateDoc.isPending,
              deleting: deleteDoc.isPending,
              publishing: publishDraft.isPending,
              merging: mergeDraft.isPending,
            }}
          />
        ) : (
          <div className="flex flex-1 flex-col">
            <div className="h-12 shrink-0 border-b border-border" />
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center pb-chat-launcher">
              <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-page-canvas text-muted-foreground">
                <BookOpen className="size-5" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-title-sm font-medium text-foreground">
                {t(($) => $.editor.empty_selection_title)}
              </h2>
              <p className="mt-1.5 max-w-md text-body text-muted-foreground">
                {t(($) => $.editor.empty_selection_description)}
              </p>
              <Button
                type="button"
                variant="default"
                className="mt-5"
                onClick={handleCreateNote}
                disabled={createDoc.isPending}
              >
                <Plus className="size-4" aria-hidden="true" />
                {t(($) => $.list.new_note)}
              </Button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

interface KnowledgeDocumentEditorPaneProps {
  doc: KnowledgeDocument;
  flatFolders: ReturnType<typeof flattenKnowledgeFolderOptions>;
  sourceLabel: string;
  onBack: () => void;
  onSave: (input: {
    folder_id?: string | null;
    title?: string;
    summary?: string;
    content?: string;
    tags?: string[];
  }) => Promise<void>;
  onToggleArchive: () => Promise<void>;
  onDelete: () => Promise<void>;
  onPublishDraft: (payload: {
    folder_id?: string | null;
    title?: string;
    summary?: string;
    content?: string;
    tags?: string[];
  }) => Promise<void>;
  onMergeDraft: (
    targetDocumentId: string,
    payload: {
      title?: string;
      summary?: string;
      content?: string;
      tags?: string[];
    },
  ) => Promise<void>;
  isMutating: {
    saving: boolean;
    deleting: boolean;
    publishing: boolean;
    merging: boolean;
  };
}

function KnowledgeDocumentEditorPane({
  doc,
  flatFolders,
  sourceLabel,
  onBack,
  onSave,
  onToggleArchive,
  onDelete,
  onPublishDraft,
  onMergeDraft,
  isMutating,
}: KnowledgeDocumentEditorPaneProps) {
  const { t } = useT("knowledge");
  const [title, setTitle] = useState(doc.title);
  const [summary, setSummary] = useState(doc.summary);
  const [content, setContent] = useState(doc.content);
  const [tags, setTags] = useState<string[]>(doc.tags);
  const [tagInput, setTagInput] = useState("");
  const [folderId, setFolderId] = useState<string>(
    doc.folder_id ?? UNFILED_SELECT_VALUE,
  );
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [showTargetPreview, setShowTargetPreview] = useState(false);
  const [copiedRef, setCopiedRef] = useState(false);

  const isDirty =
    title !== doc.title ||
    summary !== doc.summary ||
    content !== doc.content ||
    (folderId === UNFILED_SELECT_VALUE ? null : folderId) !== doc.folder_id ||
    tags.join("\0") !== doc.tags.join("\0");

  const buildPayload = useCallback(
    () => ({
      folder_id: folderId === UNFILED_SELECT_VALUE ? null : folderId,
      title: title.trim() || t(($) => $.list.untitled),
      summary: summary.trim(),
      content,
      tags,
    }),
    [content, folderId, summary, t, tags, title],
  );

  const handleManualSave = useCallback(async () => {
    if (!isDirty) return;
    try {
      await onSave(buildPayload());
    } catch {
      toast.error(t(($) => $.errors.save_failed));
    }
  }, [buildPayload, isDirty, onSave, t]);

  const autosaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isDirty) return;
    autosaveTimerRef.current = window.setTimeout(() => {
      void handleManualSave();
    }, 1000);
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
      }
    };
  }, [isDirty, handleManualSave]);

  const folderSelectItems = useMemo(() => {
    const map: Record<string, string> = {
      [UNFILED_SELECT_VALUE]: t(($) => $.editor.folder_none),
    };
    for (const opt of flatFolders) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [flatFolders, t]);

  const suggestedTargetId =
    doc.status === "draft" && doc.suggested_action === "merge"
      ? doc.suggested_target_doc_id
      : null;

  const {
    data: suggestedTargetDoc,
    isError: suggestedTargetMissing,
  } = useQuery({
    ...knowledgeDocumentDetailOptions(suggestedTargetId ?? ""),
    enabled: Boolean(suggestedTargetId),
    retry: false,
  });

  const handleAddTag = () => {
    const cleaned = tagInput.trim().toLowerCase();
    if (!cleaned) return;
    if (!tags.includes(cleaned)) {
      setTags((prev) => [...prev, cleaned]);
    }
    setTagInput("");
  };

  const handleCopyMention = async () => {
    const label = sanitizeMentionLabel(title || doc.title);
    const md = `[@${label}](mention://knowledge/${doc.id})`;
    const ok = await copyText(md);
    if (ok) {
      setCopiedRef(true);
      toast.success(t(($) => $.editor.reference_copied));
      window.setTimeout(() => setCopiedRef(false), 1800);
    }
  };

  return (
    <>
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="max-lg:min-h-11 max-lg:min-w-11 lg:hidden"
            onClick={onBack}
            aria-label={t(($) => $.list.back_to_list)}
          >
            <ArrowLeft className="size-4" />
          </Button>

          <Select
            items={folderSelectItems}
            value={folderId}
            onValueChange={(value) => setFolderId(value ?? UNFILED_SELECT_VALUE)}
          >
            <SelectTrigger
              size="sm"
              className="max-w-48"
              aria-label={t(($) => $.editor.folder_label)}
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

          <span className="hidden text-caption text-muted-foreground sm:inline">
            {isMutating.saving
              ? t(($) => $.editor.saving)
              : isDirty
                ? t(($) => $.editor.unsaved_changes)
                : t(($) => $.editor.saved)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isDirty && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleManualSave}
              disabled={isMutating.saving}
            >
              {t(($) => $.editor.save_changes)}
            </Button>
          )}

          <div
            role="group"
            className="inline-flex items-center rounded-lg border border-border bg-page-canvas p-0.5"
          >
            <Button
              type="button"
              size="xs"
              variant={mode === "edit" ? "secondary" : "ghost"}
              onClick={() => setMode("edit")}
            >
              <Pencil className="size-3" aria-hidden="true" />
              <span>{t(($) => $.editor.mode_edit)}</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mode === "preview" ? "secondary" : "ghost"}
              onClick={() => setMode("preview")}
            >
              <Eye className="size-3" aria-hidden="true" />
              <span>{t(($) => $.editor.mode_preview)}</span>
            </Button>
          </div>

          {doc.status === "active" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={handleCopyMention}
              aria-label={t(($) => $.editor.copy_reference)}
              title={t(($) => $.editor.copy_reference)}
            >
              {copiedRef ? (
                <Check className="size-4 text-brand" />
              ) : (
                <Copy className="size-4" />
              )}
            </Button>
          )}

          {doc.status !== "draft" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onToggleArchive}
              aria-label={
                doc.status === "archived"
                  ? t(($) => $.editor.restore)
                  : t(($) => $.editor.archive)
              }
              title={
                doc.status === "archived"
                  ? t(($) => $.editor.restore)
                  : t(($) => $.editor.archive)
              }
            >
              {doc.status === "archived" ? (
                <ArchiveRestore className="size-4" />
              ) : (
                <Archive className="size-4" />
              )}
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setDeleteDialogOpen(true)}
            aria-label={t(($) => $.editor.delete)}
            title={t(($) => $.editor.delete)}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>

      {doc.status === "draft" && (
        <div className="shrink-0 border-b border-border bg-page-canvas px-6 py-3">
          <div className="mx-auto flex w-full max-w-[72ch] flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant="outline"
                    className="border-brand/30 bg-brand/10 text-micro font-medium text-brand"
                  >
                    <Sparkles className="size-3" aria-hidden="true" />
                    <span>{t(($) => $.draft_review.banner_title)}</span>
                  </Badge>
                  <span className="text-caption text-muted-foreground">
                    {t(($) => $.draft_review.origin_prefix, {
                      source: doc.source_title
                        ? `${sourceLabel} · ${doc.source_title}`
                        : sourceLabel,
                    })}
                  </span>
                </div>
                {doc.distillation_reason && (
                  <p className="text-caption text-foreground">
                    <span className="font-medium text-muted-foreground">
                      {t(($) => $.draft_review.reason_label)}:{" "}
                    </span>
                    {doc.distillation_reason}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => onPublishDraft(buildPayload())}
                  disabled={isMutating.publishing || isMutating.merging}
                >
                  {isMutating.publishing
                    ? t(($) => $.draft_review.publishing)
                    : t(($) => $.draft_review.publish)}
                </Button>

                {suggestedTargetId && suggestedTargetDoc && (
                  <Button
                    type="button"
                    variant="brandSubtle"
                    size="sm"
                    onClick={() =>
                      onMergeDraft(suggestedTargetId, {
                        title: title.trim() || undefined,
                        summary: summary.trim() || undefined,
                        content,
                        tags,
                      })
                    }
                    disabled={isMutating.merging || isMutating.publishing}
                  >
                    <GitMerge className="size-3.5" aria-hidden="true" />
                    <span>
                      {isMutating.merging
                        ? t(($) => $.draft_review.merging)
                        : t(($) => $.draft_review.merge, {
                            target:
                              suggestedTargetDoc.title ||
                              t(($) => $.list.untitled),
                          })}
                    </span>
                  </Button>
                )}

                {suggestedTargetId && suggestedTargetDoc && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowTargetPreview((prev) => !prev)}
                  >
                    {showTargetPreview
                      ? t(($) => $.draft_review.hide_target_preview)
                      : t(($) => $.draft_review.show_target_preview)}
                  </Button>
                )}

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onDelete}
                  disabled={isMutating.deleting}
                >
                  {isMutating.deleting
                    ? t(($) => $.draft_review.discarding)
                    : t(($) => $.draft_review.discard)}
                </Button>
              </div>
            </div>

            {suggestedTargetId && suggestedTargetMissing && (
              <p className="text-caption text-muted-foreground">
                {t(($) => $.draft_review.target_missing)}
              </p>
            )}

            {showTargetPreview && suggestedTargetDoc && (
              <div className="rounded-lg border border-border bg-surface p-3">
                <p className="mb-2 text-caption font-medium text-muted-foreground">
                  {t(($) => $.draft_review.target_preview_heading, {
                    target:
                      suggestedTargetDoc.title || t(($) => $.list.untitled),
                  })}
                </p>
                <div className="max-h-56 overflow-y-auto text-body">
                  <RichContent
                    content={suggestedTargetDoc.content}
                    density="compact"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div
        className="flex-1 overflow-y-auto px-6 py-6 pb-chat-launcher"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void handleManualSave();
          }
        }}
      >
        <div className="mx-auto w-full max-w-[72ch] space-y-4">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t(($) => $.editor.title_placeholder)}
            aria-label={t(($) => $.distill.title_label)}
            className="w-full bg-transparent text-display-sm font-semibold text-foreground outline-none placeholder:text-muted-foreground"
          />

          <input
            type="text"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={t(($) => $.editor.summary_placeholder)}
            aria-label={t(($) => $.distill.summary_label)}
            className="w-full bg-transparent text-body text-muted-foreground outline-none placeholder:text-muted-foreground"
          />

          <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3">
            {tags.map((tag) => (
              <Badge
                key={tag}
                variant="secondary"
                className="gap-1 pr-1 text-caption"
              >
                <span>#{tag}</span>
                <button
                  type="button"
                  onClick={() =>
                    setTags((prev) => prev.filter((item) => item !== tag))
                  }
                  className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label={t(($) => $.editor.remove_tag, { tag })}
                >
                  <X className="size-3" />
                </button>
              </Badge>
            ))}
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleAddTag();
                }
              }}
              onBlur={handleAddTag}
              placeholder={t(($) => $.editor.add_tag_placeholder)}
              aria-label={t(($) => $.editor.tags_label)}
              className="h-6 min-w-32 flex-1 bg-transparent text-caption text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>

          {doc.source_type !== "manual" && (
            <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
              <span>
                {t(($) => $.editor.meta_source, {
                  source: doc.source_title
                    ? `${sourceLabel} · ${doc.source_title}`
                    : sourceLabel,
                })}
              </span>
              {doc.updated_at && (
                <span className="tabular-nums">
                  {t(($) => $.editor.meta_updated, {
                    time: formatShortDate(doc.updated_at),
                  })}
                </span>
              )}
            </div>
          )}

          {mode === "edit" ? (
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={t(($) => $.editor.content_placeholder)}
              aria-label={t(($) => $.distill.content_label)}
              rows={20}
              className="min-h-[420px] resize-y border-0 bg-transparent px-0 py-1 font-mono text-body leading-relaxed shadow-none focus-visible:ring-0"
            />
          ) : (
            <div className="min-h-[420px] py-1">
              <RichContent content={content} density="document" />
            </div>
          )}
        </div>
      </div>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent showMaximizeButton={false}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(($) => $.editor.delete_confirm_title)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.editor.delete_confirm_description, {
                title: title || t(($) => $.list.untitled),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t(($) => $.editor.delete_confirm_cancel)}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={onDelete}
              disabled={isMutating.deleting}
            >
              {t(($) => $.editor.delete_confirm_submit)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
