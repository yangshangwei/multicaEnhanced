"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileText,
  FolderPlus,
  GitMerge,
  Hash,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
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
  KnowledgeFolder,
  KnowledgeSourceType,
} from "@multica/core/types";
import {
  buildKnowledgeExportFilename,
  formatMarkdownKnowledgeExport,
  knowledgeCountsOptions,
  knowledgeDocumentDetailOptions,
  knowledgeDocumentsOptions,
  knowledgeFoldersOptions,
  knowledgeKeys,
  knowledgeTagsOptions,
  parseMarkdownKnowledgeImport,
  useCreateKnowledgeDocument,
  useCreateKnowledgeFolder,
  useDeleteKnowledgeDocument,
  useDeleteKnowledgeFolder,
  useKnowledgeViewStore,
  useMergeKnowledgeDraft,
  usePublishKnowledgeDraft,
  useUpdateKnowledgeDocument,
  useUpdateKnowledgeFolder,
} from "@multica/core/knowledge";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { Badge } from "@multica/ui/components/ui/badge";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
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
  findKnowledgeFolderNode,
  flattenKnowledgeFolderOptions,
  getKnowledgeFolderBreadcrumbs,
  MAX_KNOWLEDGE_FOLDER_DEPTH,
} from "./folder-tree";
import { KnowledgeFolderFilterMenu } from "./folder-manager-menu";
import { KnowledgeHeroIllustration } from "./knowledge-hero-illustration";
import { KnowledgeGridCard, KnowledgeListRow } from "./knowledge-card";
import {
  CreateKnowledgeBaseCard,
  CreateKnowledgeBaseListRow,
  KnowledgeFolderGridCard,
  KnowledgeFolderListRow,
} from "./knowledge-folder-card";
import { KnowledgeFolderDialog } from "./knowledge-folder-dialog";
import { KnowledgeFolderWorkspace } from "./knowledge-folder-workspace";
import { DistillationJobsSheet } from "./distillation-jobs-sheet";

const MAX_MARKDOWN_IMPORT_BYTES = 5 * 1024 * 1024;

function downloadMarkdownDocument(input: {
  title: string;
  summary?: string;
  tags?: string[];
  content: string;
}): string {
  const filename = buildKnowledgeExportFilename(input.title);
  const markdown = formatMarkdownKnowledgeExport(input);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  return filename;
}

const UNFILED_SELECT_VALUE = "__unfiled__";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function tabToStatus(tab: KnowledgeTab): KnowledgeDocumentStatus {
  if (tab === "drafts") return "draft";
  if (tab === "archived") return "archived";
  return "active";
}

function formatFullDate(iso: string, language?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const isZh = language?.toLowerCase().startsWith("zh");
  try {
    return new Intl.DateTimeFormat(isZh ? "zh-CN" : "en-US", {
      year: "numeric",
      month: isZh ? "long" : "short",
      day: "numeric",
    }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

function sanitizeMentionLabel(title: string): string {
  return title.replaceAll("[", "(").replaceAll("]", ")").trim() || "Knowledge";
}

export interface KnowledgePageProps {
  destination: AccountKnowledgeDestination;
}

export function KnowledgePage({ destination }: KnowledgePageProps) {
  const { t, i18n } = useT("knowledge");
  const navigation = useOptionalNavigation();
  const queryClient = useQueryClient();

  const viewMode = useKnowledgeViewStore((s) => s.viewMode);
  const setViewMode = useKnowledgeViewStore((s) => s.setViewMode);
  const removeDocFromAllTabs = useKnowledgeViewStore(
    (s) => s.removeDocFromAllTabs,
  );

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
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [jobsSheetOpen, setJobsSheetOpen] = useState(false);
  const [isImportingMarkdown, setIsImportingMarkdown] = useState(false);
  const [workspaceEditorMode, setWorkspaceEditorMode] = useState<
    "preview" | "edit"
  >("preview");
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const importTargetFolderIdRef = useRef<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const status = tabToStatus(activeTab);
  const hasActiveFilters = Boolean(
    debouncedQuery || (activeTab === "all" && activeFolderId) || activeTag,
  );
  const isFolderGalleryMode = activeTab === "all" && !hasActiveFilters;

  const { data: countsData } = useQuery(knowledgeCountsOptions());
  const {
    data: foldersData,
    isLoading: foldersLoading,
    isError: foldersError,
    refetch: refetchFolders,
  } = useQuery(knowledgeFoldersOptions());
  const { data: tagsData } = useQuery(knowledgeTagsOptions(status));

  const folderTree = useMemo(
    () => buildKnowledgeFolderTree(foldersData ?? []),
    [foldersData],
  );
  const flatFolders = useMemo(
    () => flattenKnowledgeFolderOptions(folderTree),
    [folderTree],
  );
  const folderNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const folder of foldersData ?? []) {
      map.set(folder.id, folder.name);
    }
    return map;
  }, [foldersData]);

  const activeFolderNode = useMemo(() => {
    if (activeTab !== "all" || !activeFolderId || activeFolderId === "unfiled") {
      return null;
    }
    return findKnowledgeFolderNode(folderTree, activeFolderId);
  }, [activeFolderId, activeTab, folderTree]);

  const folderBreadcrumbs = useMemo(() => {
    if (activeTab !== "all" || !activeFolderId || activeFolderId === "unfiled") {
      return [];
    }
    return getKnowledgeFolderBreadcrumbs(folderTree, activeFolderId);
  }, [activeFolderId, activeTab, folderTree]);

  const rootKbNode = folderBreadcrumbs[0] ?? activeFolderNode;
  const isInsideFolderWorkspace =
    activeTab === "all" && Boolean(rootKbNode) && !activeTag && !debouncedQuery;

  const {
    data: docsData,
    isLoading: docsLoading,
    isFetching: docsFetching,
    isError: docsError,
    refetch: refetchDocs,
  } = useQuery(
    knowledgeDocumentsOptions({
      status,
      // When inside a knowledge base tree workspace, fetch all active docs
      // across the library so nested subfolders populate without extra queries.
      folder_id: isFolderGalleryMode
        ? "unfiled"
        : isInsideFolderWorkspace
          ? undefined
          : activeTab === "all" && activeFolderId
            ? activeFolderId
            : undefined,
      tag: isInsideFolderWorkspace ? undefined : (activeTag ?? undefined),
      q: isInsideFolderWorkspace ? undefined : debouncedQuery || undefined,
      limit: 200,
    }),
  );

  const documents = useMemo(() => docsData ?? [], [docsData]);
  const counts = countsData ?? { active: 0, draft: 0, archived: 0 };
  const tags = useMemo(() => tagsData ?? [], [tagsData]);

  const unfiledActiveDocs = useMemo(
    () => documents.filter((doc) => !doc.folder_id),
    [documents],
  );

  const {
    data: detailDoc,
    isLoading: detailLoading,
    isError: detailError,
    refetch: refetchDetail,
  } = useQuery({
    ...knowledgeDocumentDetailOptions(selectedDocId ?? ""),
    enabled: Boolean(selectedDocId),
  });

  const selectedDoc: KnowledgeDocument | null = useMemo(() => {
    if (!selectedDocId) return null;
    if (detailDoc && detailDoc.id === selectedDocId) return detailDoc;
    return documents.find((doc) => doc.id === selectedDocId) ?? null;
  }, [detailDoc, documents, selectedDocId]);

  const createFolder = useCreateKnowledgeFolder();
  const updateFolder = useUpdateKnowledgeFolder();
  const deleteFolder = useDeleteKnowledgeFolder();
  const createDoc = useCreateKnowledgeDocument();
  const updateDoc = useUpdateKnowledgeDocument();
  const deleteDoc = useDeleteKnowledgeDocument();
  const publishDraft = usePublishKnowledgeDraft();
  const mergeDraft = useMergeKnowledgeDraft();

  const [createFolderTarget, setCreateFolderTarget] = useState<{
    parentId: string | null;
    parentName?: string;
  } | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<KnowledgeFolder | null>(
    null,
  );
  const [deletingFolder, setDeletingFolder] = useState<KnowledgeFolder | null>(
    null,
  );
  const [deletingDoc, setDeletingDoc] = useState<KnowledgeDocument | null>(
    null,
  );

  const handleCreateFolderSubmit = async ({
    name,
    description,
  }: {
    name: string;
    description: string;
  }) => {
    if (!createFolderTarget) return;
    try {
      await createFolder.mutateAsync({
        parent_id: createFolderTarget.parentId,
        name,
        description: description || undefined,
      });
      toast.success(
        createFolderTarget.parentId
          ? t(($) => $.folder_dialog.created_toast)
          : t(($) => $.folder_dialog.kb_created_toast),
      );
      setCreateFolderTarget(null);
    } catch {
      toast.error(t(($) => $.errors.folder_failed));
    }
  };

  const handleRenameFolder = useCallback(
    async (folderId: string, nextName: string) => {
      try {
        await updateFolder.mutateAsync({
          id: folderId,
          input: { name: nextName },
        });
        toast.success(t(($) => $.folder_dialog.renamed_toast));
      } catch (err) {
        toast.error(t(($) => $.errors.folder_failed));
        throw err;
      }
    },
    [t, updateFolder],
  );

  const handleRenameFolderDialogSubmit = async ({
    name,
  }: {
    name: string;
    description: string;
  }) => {
    if (!renamingFolder) return;
    try {
      await handleRenameFolder(renamingFolder.id, name);
      setRenamingFolder(null);
    } catch {
      // Error toast already handled by handleRenameFolder.
    }
  };

  const handleConfirmDeleteFolder = async () => {
    if (!deletingFolder) return;
    try {
      await deleteFolder.mutateAsync(deletingFolder.id);
      if (
        activeFolderId === deletingFolder.id ||
        folderBreadcrumbs.some((node) => node.folder.id === deletingFolder.id)
      ) {
        navigateKnowledge({
          folderId: deletingFolder.parent_id ?? null,
          docId: null,
        });
      }
      toast.success(t(($) => $.folder_dialog.deleted_toast));
      setDeletingFolder(null);
    } catch {
      toast.error(t(($) => $.errors.folder_failed));
    }
  };

  const handleRenameDoc = useCallback(
    async (docId: string, nextTitle: string) => {
      try {
        await updateDoc.mutateAsync({
          id: docId,
          input: { title: nextTitle },
        });
        toast.success(t(($) => $.card.note_renamed_toast));
      } catch (err) {
        toast.error(t(($) => $.errors.save_failed));
        throw err;
      }
    },
    [t, updateDoc],
  );

  const handleConfirmDeleteDoc = async () => {
    if (!deletingDoc) return;
    const deletedId = deletingDoc.id;
    try {
      await deleteDoc.mutateAsync(deletedId);
      removeDocFromAllTabs(deletedId);
      if (selectedDocId === deletedId) {
        const kbId = rootKbNode?.folder.id;
        const remainingTabs = kbId
          ? (useKnowledgeViewStore.getState().openDocTabsByKb[kbId] ?? [])
          : [];
        navigateKnowledge({ docId: remainingTabs[0] ?? null });
      }
      toast.success(
        deletingDoc.status === "draft"
          ? t(($) => $.draft_review.discarded_toast)
          : t(($) => $.card.note_deleted_toast),
      );
      setDeletingDoc(null);
    } catch {
      toast.error(t(($) => $.errors.delete_failed));
    }
  };

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: knowledgeKeys.all() });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleExportDoc = useCallback(
    (doc: Pick<KnowledgeDocument, "title" | "summary" | "tags" | "content">) => {
      try {
        const filename = downloadMarkdownDocument({
          title: doc.title || t(($) => $.list.untitled),
          summary: doc.summary,
          tags: doc.tags,
          content: doc.content,
        });
        toast.success(t(($) => $.editor.exported_toast, { filename }));
      } catch {
        toast.error(t(($) => $.errors.save_failed));
      }
    },
    [t],
  );

  const handleImportMarkdownFiles = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const explicitTargetFolderId = importTargetFolderIdRef.current;
    importTargetFolderIdRef.current = null;
    if (files.length === 0 || isImportingMarkdown) return;

    setIsImportingMarkdown(true);
    try {
      const folderId =
        explicitTargetFolderId ??
        (activeTab === "all" && activeFolderId && activeFolderId !== "unfiled"
          ? activeFolderId
          : null);
      const createdDocs: KnowledgeDocument[] = [];
      let failedCount = 0;

      for (const file of files) {
        if (file.size > MAX_MARKDOWN_IMPORT_BYTES) {
          failedCount += 1;
          continue;
        }
        try {
          const text = await file.text();
          const parsed = parseMarkdownKnowledgeImport(text, file.name);
          const mergedTags = activeTag
            ? Array.from(new Set([...parsed.tags, activeTag]))
            : parsed.tags;
          const created = await createDoc.mutateAsync({
            folder_id: folderId,
            title: parsed.title || t(($) => $.list.untitled),
            summary: parsed.summary,
            content: parsed.content,
            tags: mergedTags,
            status: "active",
            origin: "manual",
            source_type: "manual",
          });
          createdDocs.push(created);
        } catch {
          failedCount += 1;
        }
      }

      if (createdDocs.length === 1) {
        const only = createdDocs[0]!;
        toast.success(
          t(($) => $.editor.imported_single_toast, { title: only.title }),
        );
        setWorkspaceEditorMode("preview");
        navigateKnowledge({ tab: "all", docId: only.id });
      } else if (createdDocs.length > 1) {
        toast.success(
          t(($) => $.editor.imported_multi_toast, {
            count: createdDocs.length,
          }),
        );
      }
      if (failedCount > 0) {
        toast.error(t(($) => $.editor.import_failed_toast));
      }
    } finally {
      setIsImportingMarkdown(false);
    }
  };

  const handleCreateNoteInFolder = useCallback(
    async (targetFolderId: string | null) => {
      try {
        const created = await createDoc.mutateAsync({
          folder_id: targetFolderId,
          title: t(($) => $.list.untitled),
          summary: "",
          content: "",
          tags: activeTag ? [activeTag] : [],
          status: "active",
          origin: "manual",
          source_type: "manual",
        });
        setWorkspaceEditorMode("edit");
        navigateKnowledge({ tab: "all", docId: created.id });
      } catch {
        toast.error(t(($) => $.errors.create_failed));
      }
    },
    [activeTag, createDoc, navigateKnowledge, t],
  );

  const handleCreateNote = async () => {
    const folderId =
      activeTab === "all" && activeFolderId && activeFolderId !== "unfiled"
        ? activeFolderId
        : null;
    await handleCreateNoteInFolder(folderId);
  };

  const handleTriggerImportInFolder = useCallback((folderId: string) => {
    importTargetFolderIdRef.current = folderId;
    importInputRef.current?.click();
  }, []);

  const sourceLabel = useCallback(
    (source: KnowledgeSourceType) => {
      if (source === "chat") return t(($) => $.source.chat);
      if (source === "issue") return t(($) => $.source.issue);
      if (source === "code_review") return t(($) => $.source.code_review);
      return t(($) => $.source.manual);
    },
    [t],
  );

  const isInsideFolder =
    activeTab === "all" &&
    Boolean(activeFolderId && activeFolderId !== "unfiled") &&
    !activeTag &&
    !debouncedQuery;
  const showHero = isFolderGalleryMode;
  const childSubfolders = activeFolderNode?.children ?? [];
  const canNestCurrentFolder = Boolean(
    activeFolderNode && activeFolderNode.depth < MAX_KNOWLEDGE_FOLDER_DEPTH,
  );

  const sharedDialogsAndInputs = (
    <>
      <input
        ref={importInputRef}
        type="file"
        accept=".md,.markdown,text/markdown,text/plain"
        multiple
        className="sr-only"
        aria-label={t(($) => $.toolbar.import_markdown)}
        onChange={(event) => void handleImportMarkdownFiles(event)}
      />

      <KnowledgeFolderDialog
        open={createFolderTarget !== null}
        mode="create"
        parentName={createFolderTarget?.parentName}
        isSubmitting={createFolder.isPending}
        onOpenChange={(open) => {
          if (!open) setCreateFolderTarget(null);
        }}
        onSubmit={handleCreateFolderSubmit}
      />

      <KnowledgeFolderDialog
        open={renamingFolder !== null}
        mode="rename"
        initialName={renamingFolder?.name ?? ""}
        isSubmitting={updateFolder.isPending}
        onOpenChange={(open) => {
          if (!open) setRenamingFolder(null);
        }}
        onSubmit={handleRenameFolderDialogSubmit}
      />

      <AlertDialog
        open={deletingFolder !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingFolder(null);
        }}
      >
        <AlertDialogContent showMaximizeButton={false}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(($) => $.folder_dialog.delete_title, {
                name: deletingFolder?.name ?? "",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.folder_dialog.delete_description)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t(($) => $.folder_dialog.cancel)}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleConfirmDeleteFolder}
              disabled={deleteFolder.isPending}
            >
              {t(($) => $.folder_dialog.delete_submit)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={deletingDoc !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingDoc(null);
        }}
      >
        <AlertDialogContent showMaximizeButton={false}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(($) => $.editor.delete_confirm_title)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(($) => $.editor.delete_confirm_description, {
                title: deletingDoc?.title || t(($) => $.list.untitled),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t(($) => $.editor.delete_confirm_cancel)}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleConfirmDeleteDoc}
              disabled={deleteDoc.isPending}
            >
              {t(($) => $.editor.delete_confirm_submit)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DistillationJobsSheet
        open={jobsSheetOpen}
        onOpenChange={setJobsSheetOpen}
        onOpenDocument={(docId) => navigateKnowledge({ docId })}
      />
    </>
  );

  if (isInsideFolderWorkspace && rootKbNode) {
    return (
      <>
        <KnowledgeFolderWorkspace
          rootNode={rootKbNode}
          activeFolderId={activeFolderId ?? rootKbNode.folder.id}
          allActiveDocs={documents}
          docsLoading={docsLoading}
          docsFetching={docsFetching}
          selectedDocId={selectedDocId}
          selectedDoc={selectedDoc}
          detailLoading={detailLoading}
          detailError={detailError}
          flatFolders={flatFolders}
          folderNameById={folderNameById}
          formatDate={(iso) => formatFullDate(iso, i18n?.language)}
          sourceLabel={sourceLabel}
          initialEditorMode={workspaceEditorMode}
          isRefreshing={isRefreshing}
          isImportingMarkdown={isImportingMarkdown}
          isCreatingDoc={createDoc.isPending}
          isSavingDoc={updateDoc.isPending}
          onExitKnowledgeBase={() =>
            navigateKnowledge({ tab: "all", folderId: null, docId: null })
          }
          onSelectDoc={(docId, options) => {
            setWorkspaceEditorMode(options?.mode ?? "preview");
            navigateKnowledge({ docId });
          }}
          onCreateNoteInFolder={handleCreateNoteInFolder}
          onImportMarkdownInFolder={handleTriggerImportInFolder}
          onCreateSubfolder={(folder) =>
            setCreateFolderTarget({
              parentId: folder.id,
              parentName: folder.name,
            })
          }
          onRenameFolderRequest={setRenamingFolder}
          onDeleteFolderRequest={setDeletingFolder}
          onSaveDoc={async (docId, input) => {
            await updateDoc.mutateAsync({ id: docId, input });
          }}
          onToggleArchiveDoc={async (doc) => {
            const nextStatus: KnowledgeDocumentStatus =
              doc.status === "archived" ? "active" : "archived";
            try {
              await updateDoc.mutateAsync({
                id: doc.id,
                input: { status: nextStatus },
              });
              if (nextStatus === "archived") {
                removeDocFromAllTabs(doc.id);
                navigateKnowledge({ docId: null });
              }
            } catch {
              toast.error(t(($) => $.errors.save_failed));
            }
          }}
          onExportDoc={handleExportDoc}
          onDeleteDocRequest={setDeletingDoc}
          onRefresh={() => void handleRefresh()}
          onRetryDetail={() => void refetchDetail()}
        />
        {sharedDialogsAndInputs}
      </>
    );
  }

  if (selectedDocId) {
    return (
      <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-surface">
        {selectedDoc ? (
          <KnowledgeDocumentEditorPane
            key={selectedDoc.id}
            doc={selectedDoc}
            flatFolders={flatFolders}
            language={i18n?.language}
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
          <div className="flex h-full min-h-0 flex-col">
            <header className="flex h-12 shrink-0 items-center border-b border-border px-4">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
                onClick={() => navigateKnowledge({ docId: null })}
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                <span>{t(($) => $.list.back_to_library)}</span>
              </Button>
            </header>
            <div className="flex-1 overflow-y-auto px-6 py-8 pb-chat-launcher">
              {detailLoading ? (
                <div
                  className="mx-auto w-full max-w-[72ch] space-y-4"
                  role="status"
                >
                  <Skeleton className="h-8 w-2/3 rounded-lg" />
                  <Skeleton className="h-5 w-full rounded-md" />
                  <Skeleton className="h-48 w-full rounded-xl" />
                </div>
              ) : detailError ? (
                <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-surface-border bg-page-canvas p-6 text-center">
                  <p className="text-body text-muted-foreground">
                    {t(($) => $.errors.load_failed)}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => refetchDetail()}
                    >
                      {t(($) => $.errors.retry)}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => navigateKnowledge({ docId: null })}
                    >
                      {t(($) => $.list.back_to_library)}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </main>
    );
  }

  const tabs: { id: KnowledgeTab; label: string; count?: number }[] = [
    { id: "all", label: t(($) => $.nav.all_notes) },
    {
      id: "drafts",
      label: t(($) => $.nav.drafts),
      count: counts.draft > 0 ? counts.draft : undefined,
    },
    { id: "archived", label: t(($) => $.nav.archived) },
  ];

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface">
      {/* Minimal 48px top navigation and search bar */}
      <header className="shrink-0 border-b border-border bg-surface">
        <div className="mx-auto flex min-h-12 w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 sm:px-8">
          <nav
            aria-label={t(($) => $.page.title)}
            className="flex min-w-0 items-center gap-5 sm:gap-6"
          >
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-current={isActive ? "page" : undefined}
                  onClick={() =>
                    navigateKnowledge({
                      tab: tab.id,
                      folderId: null,
                      tag: null,
                      docId: null,
                    })
                  }
                  className={cn(
                    "inline-flex items-center gap-1.5 py-1 text-body transition-colors pointer-coarse:min-h-11",
                    "focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
                    isActive
                      ? "font-semibold text-foreground"
                      : "font-medium text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{tab.label}</span>
                  {tab.count !== undefined && (
                    <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-brand/12 px-1.5 text-micro font-semibold text-brand tabular-nums dark:bg-brand/20">
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:flex-initial">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void handleRefresh()}
                    disabled={isRefreshing || docsFetching}
                    aria-label={t(($) => $.toolbar.refresh)}
                    className="shrink-0 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  >
                    <RefreshCw
                      className={cn(
                        "size-4",
                        (isRefreshing || docsFetching) &&
                          "motion-safe:animate-spin",
                      )}
                      aria-hidden="true"
                    />
                  </Button>
                }
              />
              <TooltipContent side="bottom">
                {t(($) => $.toolbar.refresh)}
              </TooltipContent>
            </Tooltip>

            <div className="relative flex min-w-0 flex-1 items-center sm:w-56 sm:flex-initial md:w-64">
              <Search
                className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t(($) => $.toolbar.search_placeholder)}
                aria-label={t(($) => $.toolbar.search_placeholder)}
                className="h-8 rounded-lg bg-surface pr-7 pl-8 text-label shadow-[var(--surface-shadow)] pointer-coarse:min-h-11"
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

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                importTargetFolderIdRef.current = null;
                importInputRef.current?.click();
              }}
              disabled={isImportingMarkdown || createDoc.isPending}
              className="shrink-0 pointer-coarse:min-h-11"
            >
              <Upload className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">
                {isImportingMarkdown
                  ? t(($) => $.toolbar.importing_markdown)
                  : t(($) => $.toolbar.import_markdown)}
              </span>
            </Button>

            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={handleCreateNote}
              disabled={createDoc.isPending}
              className="shrink-0 pointer-coarse:min-h-11"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.list.new_note)}</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Main Gallery Canvas */}
      <main className="flex-1 overflow-y-auto bg-surface pb-chat-launcher">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
          {showHero && (
            <section
              aria-label={t(($) => $.page.title)}
              className="flex items-center justify-between gap-8 pt-2 pb-8 sm:pt-4 sm:pb-10"
            >
              <div className="min-w-0 space-y-1.5">
                <h1 className="flex flex-col gap-1 text-display-sm font-semibold tracking-tight text-foreground">
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span>{t(($) => $.hero.title_prefix)}</span>
                    <span
                      aria-hidden="true"
                      className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-brand/20 bg-brand/10 text-brand dark:border-brand/30 dark:bg-brand/15"
                    >
                      <FileText className="size-4" />
                    </span>
                    <span className="text-brand">
                      {t(($) => $.hero.title_accent)}
                    </span>
                  </span>
                  <span>{t(($) => $.hero.subtitle)}</span>
                </h1>
              </div>

              <KnowledgeHeroIllustration className="hidden md:block" />
            </section>
          )}

          {/* Filter & View Mode Toolbar */}
          <section
            aria-label={t(($) => $.nav.folders)}
            className="mb-5 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              {activeTab === "all" ? (
                <KnowledgeFolderFilterMenu
                  activeFolderId={activeFolderId}
                  folderTree={folderTree}
                  flatFolders={flatFolders}
                  onSelectFolder={(folderId) =>
                    navigateKnowledge({ tab: "all", folderId, docId: null })
                  }
                />
              ) : (
                <h2 className="text-title-sm font-semibold text-foreground">
                  {activeTab === "drafts"
                    ? t(($) => $.nav.drafts)
                    : t(($) => $.nav.archived)}
                </h2>
              )}

              {tags.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={cn(
                          "h-8 gap-1 px-2 text-label font-medium pointer-coarse:min-h-11",
                          activeTag
                            ? "text-brand hover:text-brand"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Hash className="size-3.5" aria-hidden="true" />
                        <span>
                          {activeTag ? activeTag : t(($) => $.nav.tags)}
                        </span>
                        <ChevronDown
                          className="size-3.5 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="start" className="min-w-44">
                    <DropdownMenuItem
                      onClick={() =>
                        navigateKnowledge({ tag: null, docId: null })
                      }
                      className="justify-between pointer-coarse:min-h-11"
                    >
                      <span>{t(($) => $.toolbar.all_tags)}</span>
                      {!activeTag && (
                        <Check
                          className="size-3.5 text-brand"
                          aria-hidden="true"
                        />
                      )}
                    </DropdownMenuItem>
                    {tags.map((item) => {
                      const selected = activeTag === item.tag;
                      return (
                        <DropdownMenuItem
                          key={item.tag}
                          onClick={() =>
                            navigateKnowledge({
                              tag: selected ? null : item.tag,
                              docId: null,
                            })
                          }
                          className="justify-between gap-3 pointer-coarse:min-h-11"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Hash
                              className={cn(
                                "size-3 shrink-0",
                                selected
                                  ? "text-brand"
                                  : "text-muted-foreground",
                              )}
                              aria-hidden="true"
                            />
                            <span className="truncate">{item.tag}</span>
                          </span>
                          <span className="text-micro text-muted-foreground tabular-nums">
                            {item.count}
                          </span>
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              {activeTag && (
                <Badge
                  variant="outline"
                  className="h-6 gap-1 border-brand/30 bg-brand/10 px-2 text-micro text-brand"
                >
                  <span>#{activeTag}</span>
                  <button
                    type="button"
                    onClick={() =>
                      navigateKnowledge({ tag: null, docId: null })
                    }
                    className="rounded-full p-0.5 hover:bg-brand/15"
                    aria-label={t(($) => $.nav.clear_tag_filter)}
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              )}

              {isFolderGalleryMode
                ? !foldersLoading &&
                  !foldersError && (
                    <span className="text-caption text-muted-foreground tabular-nums">
                      {t(($) => $.counts.library_summary, {
                        kbLabel: t(($) => $.counts.knowledge_bases, {
                          count: folderTree.length,
                        }),
                        notesLabel: t(($) => $.counts.knowledge_notes, {
                          count: counts.active,
                        }),
                      })}
                    </span>
                  )
                : !docsLoading &&
                  !docsError && (
                    <span className="text-caption text-muted-foreground tabular-nums">
                      {activeTab === "drafts"
                        ? t(($) => $.counts.drafts, {
                            count: documents.length,
                          })
                        : t(($) => $.counts.notes, {
                            count: documents.length,
                          })}
                    </span>
                  )}
              {activeTab === "drafts" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setJobsSheetOpen(true)}
                  className="h-8 gap-1.5 text-label pointer-coarse:min-h-11"
                >
                  <Activity className="size-3.5 text-brand" aria-hidden="true" />
                  <span>{t(($) => $.toolbar.distillation_jobs)}</span>
                </Button>
              )}
            </div>

            <div
              role="group"
              aria-label={t(($) => $.toolbar.view_switch)}
              className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5"
            >
              {(
                [
                  ["grid", LayoutGrid, t(($) => $.toolbar.view_grid)],
                  ["list", List, t(($) => $.toolbar.view_list)],
                ] as const
              ).map(([mode, Icon, label]) => (
                <Tooltip key={mode}>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={label}
                        aria-pressed={viewMode === mode}
                        onClick={() => setViewMode(mode)}
                        className={cn(
                          "h-6 w-7 rounded-md pointer-coarse:min-h-11 pointer-coarse:min-w-11",
                          viewMode === mode
                            ? "bg-surface text-foreground shadow-[var(--surface-shadow)] hover:bg-surface hover:text-foreground"
                            : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                        )}
                      >
                        <Icon className="size-3.5" aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent side="bottom">{label}</TooltipContent>
                </Tooltip>
              ))}
            </div>
          </section>

          {/* Breadcrumb navigation when browsing inside a knowledge base */}
          {isInsideFolder && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-page-canvas/60 px-3.5 py-2">
              <nav
                aria-label={t(($) => $.toolbar.breadcrumb_label)}
                className="flex min-w-0 flex-wrap items-center gap-1.5 text-label"
              >
                <button
                  type="button"
                  onClick={() =>
                    navigateKnowledge({ folderId: null, docId: null })
                  }
                  className="rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground pointer-coarse:min-h-11"
                >
                  {t(($) => $.toolbar.all_knowledge_bases)}
                </button>
                {folderBreadcrumbs.map((crumb, index) => {
                  const isLast = index === folderBreadcrumbs.length - 1;
                  return (
                    <span
                      key={crumb.folder.id}
                      className="inline-flex min-w-0 items-center gap-1.5"
                    >
                      <ChevronRight
                        className="size-3.5 shrink-0 text-faint-foreground"
                        aria-hidden="true"
                      />
                      {isLast ? (
                        <span
                          aria-current="page"
                          className="truncate px-1 font-semibold text-foreground"
                        >
                          {crumb.folder.name}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            navigateKnowledge({
                              folderId: crumb.folder.id,
                              docId: null,
                            })
                          }
                          className="truncate rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground pointer-coarse:min-h-11"
                        >
                          {crumb.folder.name}
                        </button>
                      )}
                    </span>
                  );
                })}
              </nav>

              {canNestCurrentFolder && activeFolderNode && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    setCreateFolderTarget({
                      parentId: activeFolderNode.folder.id,
                      parentName: activeFolderNode.folder.name,
                    })
                  }
                  className="shrink-0 gap-1 pointer-coarse:min-h-11"
                >
                  <FolderPlus className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.card.create_subfolder)}</span>
                </Button>
              )}
            </div>
          )}

          {/* Main Catalog Content */}
          {isFolderGalleryMode ? (
            foldersLoading ? (
              viewMode === "grid" ? (
                <div
                  className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
                  role="status"
                >
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="rounded-2xl border border-surface-border bg-app-shell/55 p-1.5 dark:bg-page-canvas"
                    >
                      <Skeleton className="h-36 w-full rounded-xl" />
                      <div className="flex justify-end px-2.5 pt-2 pb-1">
                        <Skeleton className="h-3.5 w-28 rounded" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2.5" role="status">
                  {Array.from({ length: 5 }).map((_, idx) => (
                    <Skeleton key={idx} className="h-16 w-full rounded-xl" />
                  ))}
                </div>
              )
            ) : foldersError ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-surface-border bg-page-canvas px-6 py-12 text-center">
                <p className="text-body text-muted-foreground">
                  {t(($) => $.errors.load_failed)}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refetchFolders()}
                >
                  {t(($) => $.errors.retry)}
                </Button>
              </div>
            ) : (
              <div className="space-y-8">
                {viewMode === "grid" ? (
                  <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                    <li className="min-w-0">
                      <CreateKnowledgeBaseCard
                        onClick={() =>
                          setCreateFolderTarget({ parentId: null })
                        }
                      />
                    </li>
                    {folderTree.map((node) => (
                      <li key={node.folder.id} className="min-w-0">
                        <KnowledgeFolderGridCard
                          folder={node.folder}
                          canNest={node.depth < MAX_KNOWLEDGE_FOLDER_DEPTH}
                          formattedDate={formatFullDate(
                            node.folder.updated_at,
                            i18n?.language,
                          )}
                          onOpen={(folderId) =>
                            navigateKnowledge({
                              tab: "all",
                              folderId,
                              docId: null,
                            })
                          }
                          onRename={handleRenameFolder}
                          onCreateSubfolder={(folder) =>
                            setCreateFolderTarget({
                              parentId: folder.id,
                              parentName: folder.name,
                            })
                          }
                          onDelete={setDeletingFolder}
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ul className="space-y-2.5">
                    <li className="min-w-0">
                      <CreateKnowledgeBaseListRow
                        onClick={() =>
                          setCreateFolderTarget({ parentId: null })
                        }
                      />
                    </li>
                    {folderTree.map((node) => (
                      <li key={node.folder.id} className="min-w-0">
                        <KnowledgeFolderListRow
                          folder={node.folder}
                          canNest={node.depth < MAX_KNOWLEDGE_FOLDER_DEPTH}
                          formattedDate={formatFullDate(
                            node.folder.updated_at,
                            i18n?.language,
                          )}
                          onOpen={(folderId) =>
                            navigateKnowledge({
                              tab: "all",
                              folderId,
                              docId: null,
                            })
                          }
                          onRename={handleRenameFolder}
                          onCreateSubfolder={(folder) =>
                            setCreateFolderTarget({
                              parentId: folder.id,
                              parentName: folder.name,
                            })
                          }
                          onDelete={setDeletingFolder}
                        />
                      </li>
                    ))}
                  </ul>
                )}

                {!docsLoading && !docsError && unfiledActiveDocs.length > 0 && (
                  <section
                    aria-label={t(($) => $.toolbar.unfiled_notes_section)}
                    className="space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-label font-semibold text-muted-foreground">
                        {t(($) => $.toolbar.unfiled_notes_section)}
                      </h2>
                      <span className="text-caption text-muted-foreground tabular-nums">
                        {t(($) => $.counts.notes, {
                          count: unfiledActiveDocs.length,
                        })}
                      </span>
                    </div>
                    {viewMode === "grid" ? (
                      <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                        {unfiledActiveDocs.map((doc) => (
                          <li key={doc.id} className="min-w-0">
                            <KnowledgeGridCard
                              doc={doc}
                              folderName={null}
                              sourceLabel={sourceLabel(doc.source_type)}
                              formattedDate={formatFullDate(
                                doc.updated_at,
                                i18n?.language,
                              )}
                              onSelect={(docId) => navigateKnowledge({ docId })}
                              onRename={handleRenameDoc}
                              onExport={handleExportDoc}
                              onDelete={setDeletingDoc}
                            />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <ul className="space-y-2.5">
                        {unfiledActiveDocs.map((doc) => (
                          <li key={doc.id} className="min-w-0">
                            <KnowledgeListRow
                              doc={doc}
                              folderName={null}
                              sourceLabel={sourceLabel(doc.source_type)}
                              formattedDate={formatFullDate(
                                doc.updated_at,
                                i18n?.language,
                              )}
                              onSelect={(docId) => navigateKnowledge({ docId })}
                              onRename={handleRenameDoc}
                              onExport={handleExportDoc}
                              onDelete={setDeletingDoc}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </div>
            )
          ) : docsLoading ? (
            viewMode === "grid" ? (
              <div
                className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
                role="status"
              >
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="rounded-2xl border border-surface-border bg-app-shell/55 p-1.5 dark:bg-page-canvas"
                  >
                    <Skeleton className="h-36 w-full rounded-xl" />
                    <div className="flex justify-end px-2.5 pt-2 pb-1">
                      <Skeleton className="h-3.5 w-28 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2.5" role="status">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-16 w-full rounded-xl" />
                ))}
              </div>
            )
          ) : docsError ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-surface-border bg-page-canvas px-6 py-12 text-center">
              <p className="text-body text-muted-foreground">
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
          ) : (
            <div className="space-y-8">
              {isInsideFolder && childSubfolders.length > 0 && (
                <section
                  aria-label={t(($) => $.toolbar.subfolders_section)}
                  className="space-y-3"
                >
                  <h2 className="text-label font-semibold text-muted-foreground">
                    {t(($) => $.toolbar.subfolders_section)}
                  </h2>
                  {viewMode === "grid" ? (
                    <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                      {childSubfolders.map((node) => (
                        <li key={node.folder.id} className="min-w-0">
                          <KnowledgeFolderGridCard
                            folder={node.folder}
                            isSubfolder
                            canNest={node.depth < MAX_KNOWLEDGE_FOLDER_DEPTH}
                            formattedDate={formatFullDate(
                              node.folder.updated_at,
                              i18n?.language,
                            )}
                            onOpen={(folderId) =>
                              navigateKnowledge({
                                tab: "all",
                                folderId,
                                docId: null,
                              })
                            }
                            onRename={handleRenameFolder}
                            onCreateSubfolder={(folder) =>
                              setCreateFolderTarget({
                                parentId: folder.id,
                                parentName: folder.name,
                              })
                            }
                            onDelete={setDeletingFolder}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="space-y-2.5">
                      {childSubfolders.map((node) => (
                        <li key={node.folder.id} className="min-w-0">
                          <KnowledgeFolderListRow
                            folder={node.folder}
                            isSubfolder
                            canNest={node.depth < MAX_KNOWLEDGE_FOLDER_DEPTH}
                            formattedDate={formatFullDate(
                              node.folder.updated_at,
                              i18n?.language,
                            )}
                            onOpen={(folderId) =>
                              navigateKnowledge({
                                tab: "all",
                                folderId,
                                docId: null,
                              })
                            }
                            onRename={handleRenameFolder}
                            onCreateSubfolder={(folder) =>
                              setCreateFolderTarget({
                                parentId: folder.id,
                                parentName: folder.name,
                              })
                            }
                            onDelete={setDeletingFolder}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {documents.length === 0 ? (
                !(isInsideFolder && childSubfolders.length > 0) && (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-surface-border bg-page-canvas/70 px-6 py-14 text-center">
                    <div className="flex size-11 items-center justify-center rounded-xl border border-surface-border bg-surface text-muted-foreground shadow-[var(--surface-shadow)]">
                      {activeTab === "drafts" ? (
                        <Sparkles className="size-5" aria-hidden="true" />
                      ) : (
                        <BookOpen className="size-5" aria-hidden="true" />
                      )}
                    </div>
                    <h2 className="mt-4 text-title-sm font-medium text-foreground">
                      {isInsideFolder
                        ? t(($) => $.list.empty_active_title)
                        : hasActiveFilters
                          ? t(($) => $.list.empty_search_title)
                          : activeTab === "drafts"
                            ? t(($) => $.list.empty_drafts_title)
                            : activeTab === "archived"
                              ? t(($) => $.list.empty_archived_title)
                              : t(($) => $.list.empty_active_title)}
                    </h2>
                    <p className="mt-1.5 max-w-md text-body text-muted-foreground">
                      {isInsideFolder
                        ? t(($) => $.list.empty_active_description)
                        : hasActiveFilters
                          ? t(($) => $.list.empty_search_description)
                          : activeTab === "drafts"
                            ? t(($) => $.list.empty_drafts_description)
                            : activeTab === "archived"
                              ? t(($) => $.list.empty_archived_description)
                              : t(($) => $.list.empty_active_description)}
                    </p>
                    <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                      {isInsideFolder ? (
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
                      ) : hasActiveFilters ? (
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
                          <span>{t(($) => $.list.new_note)}</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              ) : (
                <section
                  aria-label={t(($) => $.toolbar.notes_section)}
                  className="space-y-3"
                >
                  {isInsideFolder && childSubfolders.length > 0 && (
                    <h2 className="text-label font-semibold text-muted-foreground">
                      {t(($) => $.toolbar.notes_section)}
                    </h2>
                  )}
                  {viewMode === "grid" ? (
                    <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                      {documents.map((doc) => (
                        <li key={doc.id} className="min-w-0">
                          <KnowledgeGridCard
                            doc={doc}
                            folderName={
                              doc.folder_id
                                ? (folderNameById.get(doc.folder_id) ?? null)
                                : null
                            }
                            sourceLabel={sourceLabel(doc.source_type)}
                            formattedDate={formatFullDate(
                              doc.updated_at,
                              i18n?.language,
                            )}
                            onSelect={(docId) => navigateKnowledge({ docId })}
                            onRename={handleRenameDoc}
                            onExport={handleExportDoc}
                            onDelete={setDeletingDoc}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="space-y-2.5">
                      {documents.map((doc) => (
                        <li key={doc.id} className="min-w-0">
                          <KnowledgeListRow
                            doc={doc}
                            folderName={
                              doc.folder_id
                                ? (folderNameById.get(doc.folder_id) ?? null)
                                : null
                            }
                            sourceLabel={sourceLabel(doc.source_type)}
                            formattedDate={formatFullDate(
                              doc.updated_at,
                              i18n?.language,
                            )}
                            onSelect={(docId) => navigateKnowledge({ docId })}
                            onRename={handleRenameDoc}
                            onExport={handleExportDoc}
                            onDelete={setDeletingDoc}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </main>

      {sharedDialogsAndInputs}
    </div>
  );
}

interface KnowledgeDocumentEditorPaneProps {
  doc: KnowledgeDocument;
  flatFolders: ReturnType<typeof flattenKnowledgeFolderOptions>;
  language?: string;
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
  language,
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

  const { data: suggestedTargetDoc, isError: suggestedTargetMissing } =
    useQuery({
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
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 gap-1.5 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
            onClick={onBack}
            aria-label={t(($) => $.list.back_to_library)}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span className="hidden sm:inline">
              {t(($) => $.list.back_to_library)}
            </span>
          </Button>

          <span
            aria-hidden="true"
            className="hidden h-4 w-px bg-border sm:inline-block"
          />

          <Select
            items={folderSelectItems}
            value={folderId}
            onValueChange={(value) => setFolderId(value ?? UNFILED_SELECT_VALUE)}
          >
            <SelectTrigger
              size="sm"
              className="max-w-44 sm:max-w-52"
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
            className="inline-flex items-center rounded-lg border border-border bg-muted p-0.5"
          >
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-pressed={mode === "edit"}
              onClick={() => setMode("edit")}
              className={cn(
                "rounded-md",
                mode === "edit"
                  ? "bg-surface text-foreground shadow-[var(--surface-shadow)] hover:bg-surface hover:text-foreground"
                  : "text-muted-foreground hover:bg-transparent hover:text-foreground",
              )}
            >
              <Pencil className="size-3" aria-hidden="true" />
              <span>{t(($) => $.editor.mode_edit)}</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-pressed={mode === "preview"}
              onClick={() => setMode("preview")}
              className={cn(
                "rounded-md",
                mode === "preview"
                  ? "bg-surface text-foreground shadow-[var(--surface-shadow)] hover:bg-surface hover:text-foreground"
                  : "text-muted-foreground hover:bg-transparent hover:text-foreground",
              )}
            >
              <Eye className="size-3" aria-hidden="true" />
              <span>{t(($) => $.editor.mode_preview)}</span>
            </Button>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              try {
                const filename = downloadMarkdownDocument({
                  title: title || doc.title || t(($) => $.list.untitled),
                  summary,
                  tags,
                  content,
                });
                toast.success(t(($) => $.editor.exported_toast, { filename }));
              } catch {
                toast.error(t(($) => $.errors.save_failed));
              }
            }}
            aria-label={t(($) => $.editor.export_markdown)}
            title={t(($) => $.editor.export_markdown)}
            className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          >
            <Download className="size-4" aria-hidden="true" />
          </Button>

          {doc.status === "active" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={handleCopyMention}
              aria-label={t(($) => $.editor.copy_reference)}
              title={t(($) => $.editor.copy_reference)}
              className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
              className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
            className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </header>

      {doc.status === "draft" && (
        <section className="shrink-0 border-b border-border bg-page-canvas px-4 py-3.5 sm:px-6">
          <div className="mx-auto flex w-full max-w-[72ch] flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1.5">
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
                  <p className="text-label text-foreground">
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
              <div className="rounded-xl border border-surface-border bg-surface p-3.5">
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
        </section>
      )}

      <div
        className="flex-1 overflow-y-auto px-4 py-8 pb-chat-launcher sm:px-6 sm:py-10"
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
            className="w-full bg-transparent text-body-lg text-muted-foreground outline-none placeholder:text-muted-foreground"
          />

          <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3.5">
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

          <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
            {doc.source_type !== "manual" && (
              <span>
                {t(($) => $.editor.meta_source, {
                  source: doc.source_title
                    ? `${sourceLabel} · ${doc.source_title}`
                    : sourceLabel,
                })}
              </span>
            )}
            {doc.updated_at && (
              <span className="tabular-nums">
                {t(($) => $.editor.meta_updated, {
                  time: formatFullDate(doc.updated_at, language),
                })}
              </span>
            )}
          </div>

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
