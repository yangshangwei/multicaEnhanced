"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  FolderPlus,
  LayoutGrid,
  List,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import {
  knowledgePath,
  type AccountKnowledgeDestination,
  type KnowledgeTab,
} from "@multica/core/paths";
import type {
  KnowledgeDocument,
  KnowledgeDocumentKind,
  KnowledgeDocumentStatus,
  KnowledgeFolder,
  KnowledgeScopeFilter,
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
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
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
import { useNavigation } from "../navigation";
import { useT } from "../i18n";
import { PageHeader } from "../layout/page-header";
import {
  buildKnowledgeFolderTree,
  findKnowledgeFolderNode,
  flattenKnowledgeFolderOptions,
  getKnowledgeFolderBreadcrumbs,
  MAX_KNOWLEDGE_FOLDER_DEPTH,
} from "./folder-tree";
import { KnowledgeFolderDialog } from "./knowledge-folder-dialog";
import { KnowledgeGridCard, KnowledgeListRow } from "./knowledge-card";
import {
  CreateKnowledgeBaseCard,
  CreateKnowledgeBaseListRow,
  KnowledgeFolderGridCard,
  KnowledgeFolderListRow,
} from "./knowledge-folder-card";
import { DistillationJobsSheet } from "./distillation-jobs-sheet";
import { KnowledgeDocPane, type KnowledgeDocTabItem } from "./knowledge-doc-pane";
import { KnowledgeIntroHero } from "./knowledge-intro-hero";
import { KnowledgeSidebar } from "./knowledge-sidebar";
import type { KnowledgeDocSavePayload } from "./use-knowledge-doc-draft";

const MAX_MARKDOWN_IMPORT_BYTES = 5 * 1024 * 1024;
const UNDO_DISCARD_MS = 5000;
const GLOBAL_TAB_SCOPE = "__library__";
const EMPTY_TABS: readonly string[] = [];

function formatCardDate(iso: string): string {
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

function tabToStatus(tab: KnowledgeTab): KnowledgeDocumentStatus {
  switch (tab) {
    case "drafts":
      return "draft";
    case "archived":
      return "archived";
    default:
      return "active";
  }
}

function downloadMarkdownDocument(doc: {
  title: string;
  summary: string;
  tags: string[];
  content: string;
}) {
  const markdown = formatMarkdownKnowledgeExport(doc);
  const filename = buildKnowledgeExportFilename(doc.title);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

export interface KnowledgePageProps {
  destination?: AccountKnowledgeDestination;
}

export function KnowledgePage({ destination }: KnowledgePageProps) {
  const { t } = useT("knowledge");
  const navigation = useNavigation();
  const queryClient = useQueryClient();

  const viewMode = useKnowledgeViewStore((s) => s.viewMode);
  const setViewMode = useKnowledgeViewStore((s) => s.setViewMode);
  const sidebarCollapsed = useKnowledgeViewStore((s) => s.treeSidebarCollapsed);
  const toggleSidebarCollapsed = useKnowledgeViewStore(
    (s) => s.toggleTreeSidebarCollapsed,
  );
  const introCollapsed = useKnowledgeViewStore((s) => s.introCollapsed);
  const toggleIntroCollapsed = useKnowledgeViewStore(
    (s) => s.toggleIntroCollapsed,
  );
  const setFolderExpanded = useKnowledgeViewStore((s) => s.setFolderExpanded);
  const openDocTab = useKnowledgeViewStore((s) => s.openDocTab);
  const closeDocTab = useKnowledgeViewStore((s) => s.closeDocTab);
  const removeDocFromAllTabs = useKnowledgeViewStore(
    (s) => s.removeDocFromAllTabs,
  );

  // Derive route state from `destination` with an optimistic local override
  // that resets synchronously whenever the incoming route `destination` changes
  // (e.g. browser Back/Forward or deep link), eliminating any 1-frame stale lag
  // while remaining responsive before router transitions settle.
  const destKey = destination
    ? `${destination.knowledgeTab ?? "all"}|${destination.knowledgeDocId ?? ""}|${destination.knowledgeFolderId ?? ""}|${destination.knowledgeTag ?? ""}`
    : "";
  const [navOverride, setNavOverride] = useState<{
    forDestKey: string;
    tab: KnowledgeTab;
    docId: string | null;
    folderId: string | null;
    tag: string | null;
  } | null>(null);

  const activeOverride =
    navOverride && navOverride.forDestKey === destKey ? navOverride : null;

  // Clear optimistic override as soon as the incoming route destination updates
  // so browser Back/Forward returning to a previous `destKey` never resurrects
  // a stale override.
  const prevDestKeyRef = useRef(destKey);
  useEffect(() => {
    if (prevDestKeyRef.current !== destKey) {
      prevDestKeyRef.current = destKey;
      setNavOverride(null);
    }
  }, [destKey]);

  const activeTab: KnowledgeTab =
    activeOverride?.tab ?? destination?.knowledgeTab ?? "all";
  const selectedDocId: string | null =
    activeOverride !== null
      ? activeOverride.docId
      : (destination?.knowledgeDocId ?? null);
  const activeFolderId: string | null =
    activeOverride !== null
      ? activeOverride.folderId
      : (destination?.knowledgeFolderId ?? null);
  const activeTag: string | null =
    activeOverride !== null
      ? activeOverride.tag
      : (destination?.knowledgeTag ?? null);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeKind, setActiveKind] = useState<KnowledgeDocumentKind | null>(
    null,
  );
  const [activeScope, setActiveScope] = useState<KnowledgeScopeFilter>("all");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isImportingMarkdown, setIsImportingMarkdown] = useState(false);
  const [jobsSheetOpen, setJobsSheetOpen] = useState(false);
  const [pendingDiscardIds, setPendingDiscardIds] = useState<Set<string>>(
    () => new Set(),
  );

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const importTargetFolderIdRef = useRef<string | null>(null);
  const discardTimersRef = useRef<
    Map<string, { timerId: number; toastId: string | number }>
  >(new Map());
  const selectedDocIdRef = useRef<string | null>(selectedDocId);
  selectedDocIdRef.current = selectedDocId;

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Global Cmd/Ctrl+\ toggles the knowledge sidebar cleanly.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        toggleSidebarCollapsed();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebarCollapsed]);

  const navigateKnowledge = useCallback(
    (
      next: {
        tab?: KnowledgeTab;
        docId?: string | null;
        folderId?: string | null;
        tag?: string | null;
      },
      options?: { replace?: boolean },
    ) => {
      const nextTab = next.tab ?? activeTab;
      const nextDocId = next.docId !== undefined ? next.docId : selectedDocId;
      const nextFolderId =
        next.folderId !== undefined ? next.folderId : activeFolderId;
      const nextTag = next.tag !== undefined ? next.tag : activeTag;

      setNavOverride({
        forDestKey: destKey,
        tab: nextTab,
        docId: nextDocId,
        folderId: nextFolderId,
        tag: nextTag,
      });

      const href = knowledgePath({
        knowledgeTab: nextTab,
        knowledgeDocId: nextDocId ?? undefined,
        knowledgeFolderId: nextFolderId ?? undefined,
        knowledgeTag: nextTag ?? undefined,
      });

      if (options?.replace) {
        navigation.replace(href);
      } else {
        navigation.push(href);
      }
    },
    [
      activeFolderId,
      activeTab,
      activeTag,
      destKey,
      navigation,
      selectedDocId,
    ],
  );

  const status = tabToStatus(activeTab);

  const { data: countsData } = useQuery(knowledgeCountsOptions());
  const {
    data: foldersData,
    isLoading: foldersLoading,
    isError: foldersError,
    refetch: refetchFolders,
  } = useQuery(knowledgeFoldersOptions());
  const { data: tagsData } = useQuery(knowledgeTagsOptions(status));

  // Always maintain a lightweight active catalog for the persistent sidebar
  // directory tree and quick tab label resolution.
  const { data: activeCatalogData, isLoading: activeCatalogLoading } = useQuery(
    knowledgeDocumentsOptions({
      status: "active",
      include_content: false,
      limit: 200,
    }),
  );

  const isTopLevelGallery =
    activeTab === "all" &&
    !activeFolderId &&
    !activeTag &&
    !debouncedQuery &&
    !activeKind &&
    activeScope === "all";

  // Dedicated lightweight query for unfiled active notes on top-level All Notes
  // so unfiled notes are never truncated by the global 200-doc catalog limit.
  const { data: unfiledGalleryData } = useQuery({
    ...knowledgeDocumentsOptions({
      status: "active",
      folder_id: "unfiled",
      include_content: false,
      limit: 200,
    }),
    enabled: isTopLevelGallery,
  });

  // Scoped lightweight list for the current right-hand view (Drafts, Archived,
  // Unfiled, Kind/Scope filter, Tag filter, or Server Search).
  const needsScopedQuery =
    activeTab !== "all" ||
    Boolean(activeTag) ||
    Boolean(debouncedQuery) ||
    Boolean(activeKind) ||
    activeScope !== "all" ||
    activeFolderId === "unfiled";

  const {
    data: scopedDocsData,
    isLoading: scopedDocsLoading,
    isFetching: scopedDocsFetching,
    isError: scopedDocsError,
    refetch: refetchScopedDocs,
  } = useQuery({
    ...knowledgeDocumentsOptions({
      status,
      kind: activeKind ?? undefined,
      scope: activeScope !== "all" ? activeScope : undefined,
      folder_id:
        activeTab === "all" && activeFolderId === "unfiled"
          ? "unfiled"
          : undefined,
      tag: activeTag ?? undefined,
      q: debouncedQuery || undefined,
      include_content: false,
      limit: 200,
    }),
    enabled: needsScopedQuery,
  });

  // Dedicated server search query for the sidebar tree when searching in active mode.
  const { data: serverSearchMatches } = useQuery({
    ...knowledgeDocumentsOptions({
      status: "active",
      q: debouncedQuery,
      include_content: false,
      limit: 200,
    }),
    enabled: debouncedQuery.length > 0,
  });

  const serverMatchedDocIds = useMemo(() => {
    if (!debouncedQuery || !serverSearchMatches?.length) return undefined;
    return new Set(serverSearchMatches.map((d) => d.id));
  }, [debouncedQuery, serverSearchMatches]);

  const folders = useMemo(() => foldersData ?? [], [foldersData]);
  const folderTree = useMemo(
    () => buildKnowledgeFolderTree(folders),
    [folders],
  );
  const flatFolders = useMemo(
    () => flattenKnowledgeFolderOptions(folderTree),
    [folderTree],
  );
  const folderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of folders) {
      map.set(f.id, f.name);
    }
    return map;
  }, [folders]);

  const allActiveDocs = useMemo(
    () =>
      (activeCatalogData ?? []).filter((d) => !pendingDiscardIds.has(d.id)),
    [activeCatalogData, pendingDiscardIds],
  );

  const visibleDocuments = useMemo(() => {
    const source = needsScopedQuery
      ? (scopedDocsData ?? [])
      : activeFolderId && activeFolderId !== "unfiled"
        ? allActiveDocs.filter((d) => d.folder_id === activeFolderId)
        : allActiveDocs;
    return source.filter((d) => !pendingDiscardIds.has(d.id));
  }, [
    activeFolderId,
    allActiveDocs,
    needsScopedQuery,
    pendingDiscardIds,
    scopedDocsData,
  ]);

  const unfiledActiveDocs = useMemo(() => {
    const source = unfiledGalleryData ?? allActiveDocs;
    return source.filter(
      (doc) => !doc.folder_id && !pendingDiscardIds.has(doc.id),
    );
  }, [allActiveDocs, pendingDiscardIds, unfiledGalleryData]);

  const counts = useMemo(() => {
    const base = countsData ?? { active: 0, draft: 0, archived: 0 };
    return {
      ...base,
      draft: Math.max(0, base.draft - pendingDiscardIds.size),
    };
  }, [countsData, pendingDiscardIds.size]);

  const unfiledCount = useMemo(() => {
    if (countsData !== undefined && foldersData !== undefined) {
      const filedCount = folderTree.reduce(
        (sum, root) => sum + root.folder.document_count,
        0,
      );
      return Math.max(0, counts.active - filedCount);
    }
    return unfiledActiveDocs.length;
  }, [
    counts.active,
    countsData,
    folderTree,
    foldersData,
    unfiledActiveDocs.length,
  ]);
  const tags = useMemo(() => tagsData ?? [], [tagsData]);

  // Full document detail query (strict hydration: never fall back to catalog row).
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
    return null;
  }, [detailDoc, selectedDocId]);

  const activeFolderNode = useMemo(() => {
    if (!activeFolderId || activeFolderId === "unfiled") return null;
    return findKnowledgeFolderNode(folderTree, activeFolderId);
  }, [activeFolderId, folderTree]);

  const folderBreadcrumbs = useMemo(() => {
    const targetId = selectedDoc
      ? selectedDoc.folder_id
      : activeFolderId && activeFolderId !== "unfiled"
        ? activeFolderId
        : null;
    if (!targetId) return [];
    return getKnowledgeFolderBreadcrumbs(folderTree, targetId);
  }, [activeFolderId, folderTree, selectedDoc]);

  // Expand ancestor folders automatically whenever a nested folder or deep-linked
  // note is active so sidebar context is always preserved.
  useEffect(() => {
    for (const node of folderBreadcrumbs) {
      setFolderExpanded(node.folder.id);
    }
  }, [folderBreadcrumbs, setFolderExpanded]);

  // Track open document tabs per scope in the view store once hydrated so
  // deep-linked folder notes never register a ghost tab under `__library__`.
  const tabScopeKey = folderBreadcrumbs[0]?.folder.id ?? GLOBAL_TAB_SCOPE;
  const rawOpenTabIds = useKnowledgeViewStore(
    (s) => s.openDocTabsByKb[tabScopeKey] ?? EMPTY_TABS,
  );

  useEffect(() => {
    if (selectedDoc) {
      openDocTab(tabScopeKey, selectedDoc.id);
    }
  }, [openDocTab, selectedDoc, tabScopeKey]);

  const docTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const doc of allActiveDocs) {
      map.set(doc.id, doc.title);
    }
    for (const doc of scopedDocsData ?? []) {
      map.set(doc.id, doc.title);
    }
    if (selectedDoc) {
      map.set(selectedDoc.id, selectedDoc.title);
    }
    return map;
  }, [allActiveDocs, scopedDocsData, selectedDoc]);

  const openTabs: KnowledgeDocTabItem[] = useMemo(() => {
    const ids: string[] = [];
    for (const id of rawOpenTabIds) {
      if (pendingDiscardIds.has(id)) continue;
      if (docTitleMap.has(id) || id === selectedDocId) {
        ids.push(id);
      }
    }
    if (selectedDocId && !ids.includes(selectedDocId)) {
      ids.push(selectedDocId);
    }
    return ids.map((id) => ({
      id,
      title: docTitleMap.get(id) ?? t(($) => $.list.untitled),
    }));
  }, [docTitleMap, pendingDiscardIds, rawOpenTabIds, selectedDocId, t]);

  const createFolder = useCreateKnowledgeFolder();
  const updateFolder = useUpdateKnowledgeFolder();
  const deleteFolder = useDeleteKnowledgeFolder();
  const createDoc = useCreateKnowledgeDocument();
  const updateDoc = useUpdateKnowledgeDocument();
  const deleteDoc = useDeleteKnowledgeDocument();
  const publishDraft = usePublishKnowledgeDraft();
  const mergeDraft = useMergeKnowledgeDraft();

  // Flush any pending undo-discard deletions on unmount so drafts don't linger
  // and dismiss their now-unusable Undo toasts.
  const deleteDocRef = useRef(deleteDoc);
  deleteDocRef.current = deleteDoc;
  useEffect(() => {
    const timers = discardTimersRef.current;
    return () => {
      for (const [docId, entry] of timers.entries()) {
        window.clearTimeout(entry.timerId);
        toast.dismiss(entry.toastId);
        void deleteDocRef.current.mutateAsync(docId).catch(() => undefined);
      }
      timers.clear();
    };
  }, []);

  const [createFolderTarget, setCreateFolderTarget] = useState<{
    parentId: string | null;
    parentName?: string;
  } | null>(null);
  const [editingFolder, setEditingFolder] = useState<KnowledgeFolder | null>(
    null,
  );
  const [deletingFolder, setDeletingFolder] = useState<KnowledgeFolder | null>(
    null,
  );
  const [deletingDoc, setDeletingDoc] = useState<KnowledgeDocument | null>(
    null,
  );

  const handleCloseTab = useCallback(
    (docId: string) => {
      const idx = openTabs.findIndex((tab) => tab.id === docId);
      const remaining = openTabs.filter((tab) => tab.id !== docId);
      closeDocTab(tabScopeKey, docId);
      if (selectedDocId === docId) {
        const nextTab = remaining[Math.max(0, idx - 1)] ?? remaining[0] ?? null;
        navigateKnowledge({ docId: nextTab ? nextTab.id : null });
      }
    },
    [closeDocTab, navigateKnowledge, openTabs, selectedDocId, tabScopeKey],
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

  const handleEditFolderSubmit = async ({
    name,
    description,
  }: {
    name: string;
    description: string;
  }) => {
    if (!editingFolder) return;
    try {
      await updateFolder.mutateAsync({
        id: editingFolder.id,
        input: { name, description },
      });
      toast.success(t(($) => $.folder_dialog.renamed_toast));
      setEditingFolder(null);
    } catch {
      toast.error(t(($) => $.errors.folder_failed));
    }
  };

  const handleInlineRenameFolder = useCallback(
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

  const handleInlineRenameDoc = useCallback(
    async (docId: string, nextTitle: string) => {
      try {
        await updateDoc.mutateAsync({
          id: docId,
          input: { title: nextTitle },
        });
      } catch (err) {
        toast.error(t(($) => $.errors.save_failed));
        throw err;
      }
    },
    [t, updateDoc],
  );

  const sourceLabel = useCallback(
    (sourceType: KnowledgeSourceType): string => {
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
    },
    [t],
  );

  const handleSelectDocById = useCallback(
    (docId: string) => {
      const found =
        visibleDocuments.find((d) => d.id === docId) ??
        allActiveDocs.find((d) => d.id === docId);
      if (found) {
        const nextTab: KnowledgeTab =
          found.status === "draft"
            ? "drafts"
            : found.status === "archived"
              ? "archived"
              : "all";
        navigateKnowledge({
          tab: nextTab,
          docId: found.id,
          folderId:
            found.folder_id ??
            (activeFolderId === "unfiled" && nextTab === "all"
              ? "unfiled"
              : null),
        });
      } else {
        navigateKnowledge({ docId });
      }
    },
    [activeFolderId, allActiveDocs, navigateKnowledge, visibleDocuments],
  );

  const handleConfirmDeleteFolder = async () => {
    if (!deletingFolder) return;
    try {
      await deleteFolder.mutateAsync(deletingFolder.id);
      if (activeFolderId === deletingFolder.id) {
        navigateKnowledge({ folderId: null, docId: null }, { replace: true });
      }
      toast.success(t(($) => $.folder_dialog.deleted_toast));
      setDeletingFolder(null);
    } catch {
      toast.error(t(($) => $.errors.folder_failed));
    }
  };

  const handleConfirmDeleteDoc = async () => {
    if (!deletingDoc) return;
    const deletedId = deletingDoc.id;
    try {
      await deleteDoc.mutateAsync(deletedId);
      removeDocFromAllTabs(deletedId);
      if (selectedDocId === deletedId) {
        navigateKnowledge({ docId: null }, { replace: true });
      }
      setDeletingDoc(null);
    } catch {
      toast.error(t(($) => $.errors.delete_failed));
    }
  };

  const handleDiscardDraftWithUndo = useCallback(
    (doc: KnowledgeDocument) => {
      const docId = doc.id;
      setPendingDiscardIds((prev) => {
        const next = new Set(prev);
        next.add(docId);
        return next;
      });
      removeDocFromAllTabs(docId);
      if (selectedDocId === docId) {
        navigateKnowledge({ docId: null }, { replace: true });
      }

      const existingEntry = discardTimersRef.current.get(docId);
      if (existingEntry !== undefined) {
        window.clearTimeout(existingEntry.timerId);
        toast.dismiss(existingEntry.toastId);
      }

      const timerId = window.setTimeout(() => {
        discardTimersRef.current.delete(docId);
        void deleteDoc
          .mutateAsync(docId)
          .catch(() => {
            toast.error(t(($) => $.errors.delete_failed));
          })
          .finally(() => {
            setPendingDiscardIds((prev) => {
              const next = new Set(prev);
              next.delete(docId);
              return next;
            });
          });
      }, UNDO_DISCARD_MS);

      const toastId = toast(t(($) => $.draft_review.discarded_toast), {
        duration: UNDO_DISCARD_MS,
        action: {
          label: t(($) => $.draft_review.discard_undo),
          onClick: () => {
            const activeEntry = discardTimersRef.current.get(docId);
            if (activeEntry === undefined) return;
            window.clearTimeout(activeEntry.timerId);
            discardTimersRef.current.delete(docId);
            setPendingDiscardIds((prev) => {
              const next = new Set(prev);
              next.delete(docId);
              return next;
            });
            toast.success(t(($) => $.draft_review.discard_restored_toast));
          },
        },
      });

      discardTimersRef.current.set(docId, { timerId, toastId });
    },
    [deleteDoc, navigateKnowledge, removeDocFromAllTabs, selectedDocId, t],
  );

  const handleCreateNote = useCallback(
    async (explicitFolderId?: string | null) => {
      try {
        const folderId =
          explicitFolderId !== undefined
            ? explicitFolderId
            : activeTab === "all" &&
                activeFolderId &&
                activeFolderId !== "unfiled"
              ? activeFolderId
              : null;
        const created = await createDoc.mutateAsync({
          title: t(($) => $.list.untitled),
          folder_id: folderId,
          kind: activeKind ?? undefined,
          tags: activeTag ? [activeTag] : [],
          status: "active",
        });
        navigateKnowledge({
          tab: "all",
          docId: created.id,
          folderId: folderId ?? null,
        });
      } catch {
        toast.error(t(($) => $.errors.create_failed));
      }
    },
    [activeFolderId, activeKind, activeTab, activeTag, createDoc, navigateKnowledge, t],
  );

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: knowledgeKeys.all() });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleExportDoc = useCallback(
    async (
      doc: Pick<KnowledgeDocument, "title" | "summary" | "tags" | "content"> & {
        id?: string;
      },
    ) => {
      try {
        let resolved = doc;
        if (doc.id && !doc.content) {
          resolved = await queryClient.ensureQueryData(
            knowledgeDocumentDetailOptions(doc.id),
          );
        }
        const filename = downloadMarkdownDocument({
          title: resolved.title || t(($) => $.list.untitled),
          summary: resolved.summary,
          tags: resolved.tags,
          content: resolved.content,
        });
        toast.success(t(($) => $.editor.exported_toast, { filename }));
      } catch {
        toast.error(t(($) => $.errors.save_failed));
      }
    },
    [queryClient, t],
  );

  const importMarkdownFileList = useCallback(
    async (files: File[], targetFolderId: string | null) => {
      if (files.length === 0 || isImportingMarkdown) return;
      setIsImportingMarkdown(true);
      try {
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
              title: parsed.title,
              summary: parsed.summary,
              content: parsed.content,
              tags: mergedTags,
              folder_id: targetFolderId,
              status: "active",
              origin: "manual",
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
          navigateKnowledge({
            tab: "all",
            docId: only.id,
            folderId: targetFolderId,
          });
        } else if (createdDocs.length > 1) {
          toast.success(
            t(($) => $.editor.imported_multi_toast, {
              count: createdDocs.length,
            }),
          );
          navigateKnowledge({
            tab: "all",
            docId: createdDocs[0]!.id,
            folderId: targetFolderId,
          });
        }

        if (failedCount > 0) {
          toast.error(t(($) => $.editor.import_failed_toast));
        }
      } finally {
        setIsImportingMarkdown(false);
      }
    },
    [activeTag, createDoc, isImportingMarkdown, navigateKnowledge, t],
  );

  const handleImportMarkdownInputChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const explicitTargetFolderId = importTargetFolderIdRef.current;
    importTargetFolderIdRef.current = null;
    const targetFolderId =
      explicitTargetFolderId ??
      (activeTab === "all" && activeFolderId && activeFolderId !== "unfiled"
        ? activeFolderId
        : null);
    await importMarkdownFileList(files, targetFolderId);
  };

  const triggerImportMarkdown = useCallback((folderId: string | null = null) => {
    importTargetFolderIdRef.current = folderId;
    importInputRef.current?.click();
  }, []);

  const handleSelectDoc = useCallback(
    (doc: KnowledgeDocument) => {
      const nextTab: KnowledgeTab =
        doc.status === "draft"
          ? "drafts"
          : doc.status === "archived"
            ? "archived"
            : "all";
      navigateKnowledge({
        tab: nextTab,
        docId: doc.id,
        folderId:
          doc.folder_id ??
          (activeFolderId === "unfiled" && nextTab === "all"
            ? "unfiled"
            : null),
      });
    },
    [activeFolderId, navigateKnowledge],
  );

  const handleMoveDoc = useCallback(
    async (docId: string, targetFolderId: string | null) => {
      try {
        const updated = await updateDoc.mutateAsync({
          id: docId,
          input: { folder_id: targetFolderId },
        });
        removeDocFromAllTabs(docId);
        if (selectedDocIdRef.current === docId) {
          navigateKnowledge(
            {
              folderId: updated.folder_id ?? null,
              docId: updated.id,
            },
            { replace: true },
          );
        }
      } catch {
        toast.error(t(($) => $.errors.save_failed));
      }
    },
    [navigateKnowledge, removeDocFromAllTabs, t, updateDoc],
  );

  const handleSaveSelectedDoc = useCallback(
    async (payload: KnowledgeDocSavePayload) => {
      if (!selectedDoc) return;
      const targetDocId = selectedDoc.id;
      const prevFolder = selectedDoc.folder_id;
      const updated = await updateDoc.mutateAsync({
        id: targetDocId,
        input: payload,
      });
      // Keep URL folder & tabs synchronized when a user moves the currently
      // active note between folders (skip if saved asynchronously on unmount).
      if (
        payload.folder_id !== undefined &&
        payload.folder_id !== prevFolder &&
        selectedDocIdRef.current === targetDocId
      ) {
        removeDocFromAllTabs(targetDocId);
        navigateKnowledge(
          {
            folderId: updated.folder_id ?? null,
            docId: updated.id,
          },
          { replace: true },
        );
      }
    },
    [navigateKnowledge, removeDocFromAllTabs, selectedDoc, updateDoc],
  );

  const sidebarToggleButtons = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => setMobileSidebarOpen(true)}
        aria-label={t(($) => $.workspace.open_sidebar)}
        className="text-muted-foreground hover:text-foreground md:hidden pointer-coarse:min-h-11 pointer-coarse:min-w-11"
      >
        <Menu className="size-4" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={toggleSidebarCollapsed}
        aria-label={t(($) => $.workspace.toggle_sidebar)}
        title={t(($) => $.workspace.toggle_sidebar)}
        className="hidden text-muted-foreground hover:text-foreground md:inline-flex"
      >
        {sidebarCollapsed ? (
          <PanelLeftOpen className="size-4" aria-hidden="true" />
        ) : (
          <PanelLeftClose className="size-4" aria-hidden="true" />
        )}
      </Button>
    </>
  );

  const isTrueEmptyLibrary =
    isTopLevelGallery &&
    !foldersLoading &&
    !activeCatalogLoading &&
    folders.length === 0 &&
    allActiveDocs.length === 0 &&
    counts.active === 0 &&
    counts.draft === 0;
  const isListLoading =
    foldersLoading || (needsScopedQuery ? scopedDocsLoading : activeCatalogLoading);
  const isListError = foldersError || (needsScopedQuery && scopedDocsError);

  const rightHeaderTitle = (() => {
    if (activeTab === "drafts") return t(($) => $.nav.drafts);
    if (activeTab === "archived") return t(($) => $.nav.archived);
    if (activeTag) return `#${activeTag}`;
    if (debouncedQuery) return `"${debouncedQuery}"`;
    if (activeKind) {
      return activeKind === "card"
        ? t(($) => $.kind.card)
        : activeKind === "memory"
          ? t(($) => $.kind.memory)
          : t(($) => $.kind.note);
    }
    if (activeScope === "global") return t(($) => $.scope.global);
    if (activeFolderId === "unfiled") return t(($) => $.nav.unfiled);
    if (activeFolderNode) return activeFolderNode.folder.name;
    return t(($) => $.page.title);
  })();

  const totalRootFolders = folderTree.length;
  const librarySummaryText = t(($) => $.counts.library_summary, {
    kbLabel: t(($) => $.counts.knowledge_bases, { count: totalRootFolders }),
    notesLabel: t(($) => $.counts.knowledge_notes, { count: counts.active }),
  });

  const sharedOverlays = (
    <>
      <input
        ref={importInputRef}
        type="file"
        accept=".md,.markdown,text/markdown,text/plain"
        multiple
        onChange={(e) => void handleImportMarkdownInputChange(e)}
        aria-label={t(($) => $.toolbar.import_markdown)}
        className="sr-only"
        tabIndex={-1}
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
        open={editingFolder !== null}
        mode="rename"
        initialName={editingFolder?.name ?? ""}
        initialDescription={editingFolder?.description ?? ""}
        isSubmitting={updateFolder.isPending}
        onOpenChange={(open) => {
          if (!open) setEditingFolder(null);
        }}
        onSubmit={handleEditFolderSubmit}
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
              onClick={() => void handleConfirmDeleteFolder()}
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
              onClick={() => void handleConfirmDeleteDoc()}
            >
              {t(($) => $.editor.delete_confirm_submit)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DistillationJobsSheet
        open={jobsSheetOpen}
        onOpenChange={setJobsSheetOpen}
        onOpenDocument={(docId) =>
          navigateKnowledge({ tab: "drafts", docId })
        }
      />
    </>
  );

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-surface">
      <KnowledgeSidebar
        folderTree={folderTree}
        allActiveDocs={allActiveDocs}
        serverMatchedDocIds={serverMatchedDocIds}
        counts={counts}
        unfiledCount={unfiledCount}
        tags={tags}
        isLoading={foldersLoading && folders.length === 0}
        activeTab={activeTab}
        activeKind={activeKind}
        activeScope={activeScope}
        activeFolderId={activeFolderId}
        activeTag={activeTag}
        selectedDocId={selectedDocId}
        searchInput={searchInput}
        onSearchInputChange={setSearchInput}
        onSelectTab={(tab) => {
          setSearchInput("");
          setActiveKind(null);
          setActiveScope("all");
          navigateKnowledge({
            tab,
            folderId: null,
            tag: null,
            docId: null,
          });
        }}
        onSelectKind={(kind) => {
          setActiveKind(kind);
          if (selectedDocId || (activeFolderId && activeFolderId !== "unfiled")) {
            navigateKnowledge({
              docId: null,
              folderId: activeFolderId === "unfiled" ? "unfiled" : null,
            });
          }
        }}
        onSelectScope={(scope) => {
          setActiveScope(scope);
          if (selectedDocId || (activeFolderId && activeFolderId !== "unfiled")) {
            navigateKnowledge({
              docId: null,
              folderId: activeFolderId === "unfiled" ? "unfiled" : null,
            });
          }
        }}
        onSelectFolder={(folderId) => {
          setSearchInput("");
          setActiveKind(null);
          setActiveScope("all");
          navigateKnowledge({
            tab: "all",
            folderId,
            tag: null,
            docId: null,
          });
        }}
        onSelectTag={(tag) => {
          navigateKnowledge({
            tab: activeTab,
            tag,
            docId: null,
          });
        }}
        onSelectDoc={handleSelectDoc}
        onCreateNote={(folderId) => void handleCreateNote(folderId)}
        onCreateFolder={(parentId, parentName) =>
          setCreateFolderTarget({ parentId, parentName })
        }
        onEditFolder={(folder) => setEditingFolder(folder)}
        onDeleteFolder={(folder) => setDeletingFolder(folder)}
        onDeleteDoc={(doc) => setDeletingDoc(doc)}
        onExportDoc={(doc) => void handleExportDoc(doc)}
        onTriggerImportMarkdown={triggerImportMarkdown}
        onDropMarkdownFiles={(files, folderId) =>
          void importMarkdownFileList(files, folderId)
        }
        onMoveDoc={(docId, targetFolderId) =>
          void handleMoveDoc(docId, targetFolderId)
        }
        onOpenDistillationJobs={() => setJobsSheetOpen(true)}
        mobileOpen={mobileSidebarOpen}
        onMobileOpenChange={setMobileSidebarOpen}
      />

      {/* Right Precision Workspace Pane (starts at y=0, aligned 48px header) */}
      <div data-testid="knowledge-content-pane" className="flex min-w-0 flex-1 flex-col bg-surface">
        {selectedDocId ? (
          <KnowledgeDocPane
            key={selectedDocId}
            doc={selectedDoc}
            isLoading={detailLoading}
            isError={detailError}
            onRetry={() => void refetchDetail()}
            flatFolders={flatFolders}
            folderTree={folderTree}
            leadingSlot={sidebarToggleButtons}
            openTabs={openTabs}
            activeTabId={selectedDocId}
            onSelectTab={(docId) => navigateKnowledge({ docId })}
            onCloseTab={handleCloseTab}
            breadcrumbTrail={
              folderBreadcrumbs.length > 0
                ? folderBreadcrumbs.map((n) => n.folder.name).join(" / ")
                : undefined
            }
            isSaving={updateDoc.isPending}
            isPublishing={publishDraft.isPending}
            isMerging={mergeDraft.isPending}
            onSave={handleSaveSelectedDoc}
            onPublishDraft={async (payload) => {
              if (!selectedDoc) return;
              try {
                const published = await publishDraft.mutateAsync({
                  id: selectedDoc.id,
                  input: payload,
                });
                toast.success(t(($) => $.draft_review.published_toast));
                navigateKnowledge({
                  tab: "all",
                  docId: published.id,
                  folderId: published.folder_id ?? null,
                });
              } catch {
                toast.error(t(($) => $.errors.publish_failed));
              }
            }}
            onMergeDraft={async (targetDocumentId, payload) => {
              if (!selectedDoc) return;
              try {
                const merged = await mergeDraft.mutateAsync({
                  id: selectedDoc.id,
                  input: {
                    target_document_id: targetDocumentId,
                    summary: payload.summary,
                    content: payload.content,
                    tags: payload.tags,
                  },
                });
                removeDocFromAllTabs(selectedDoc.id);
                toast.success(t(($) => $.draft_review.merged_toast));
                navigateKnowledge({
                  tab: "all",
                  docId: merged.id,
                  folderId: merged.folder_id ?? null,
                });
              } catch {
                toast.error(t(($) => $.errors.merge_failed));
              }
            }}
            onDiscardDraft={handleDiscardDraftWithUndo}
            onToggleArchive={async () => {
              if (!selectedDoc) return;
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
            onRequestDelete={(doc) => setDeletingDoc(doc)}
            onExport={(doc) => void handleExportDoc(doc)}
          />
        ) : (
          <>
            {/* Single 48px Library / Folder Overview Header */}
            <PageHeader className="border-border bg-surface">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {sidebarToggleButtons}

                {activeFolderNode ? (
                  <nav
                    aria-label={t(($) => $.page.title)}
                    className="flex min-w-0 items-center gap-1 text-body"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        navigateKnowledge({
                          tab: "all",
                          folderId: null,
                          docId: null,
                        })
                      }
                      className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {t(($) => $.page.title)}
                    </button>
                    {folderBreadcrumbs.map((node, idx) => {
                      const isLast = idx === folderBreadcrumbs.length - 1;
                      return (
                        <span
                          key={node.folder.id}
                          className="flex min-w-0 items-center gap-1"
                        >
                          <ChevronRight
                            className="size-3.5 shrink-0 text-faint-foreground"
                            aria-hidden="true"
                          />
                          {isLast ? (
                            <span className="truncate font-medium text-foreground">
                              {node.folder.name}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                navigateKnowledge({
                                  tab: "all",
                                  folderId: node.folder.id,
                                  docId: null,
                                })
                              }
                              className="truncate text-muted-foreground transition-colors hover:text-foreground"
                            >
                              {node.folder.name}
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </nav>
                ) : (
                  <div className="flex min-w-0 items-center gap-2">
                    <h1 className="truncate text-body font-medium text-foreground">
                      {rightHeaderTitle}
                    </h1>
                    {isTopLevelGallery && !isTrueEmptyLibrary && (
                      <span className="hidden text-caption text-muted-foreground tabular-nums sm:inline">
                        · {librarySummaryText}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void handleRefresh()}
                  aria-label={t(($) => $.toolbar.refresh)}
                  title={t(($) => $.toolbar.refresh)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw
                    className={cn(
                      "size-3.5",
                      (isRefreshing || scopedDocsFetching) &&
                        "motion-safe:animate-spin",
                    )}
                    aria-hidden="true"
                  />
                </Button>

                <div
                  role="group"
                  aria-label={t(($) => $.toolbar.view_switch)}
                  className="inline-flex h-8 items-center rounded-md border border-border bg-page-canvas p-0.5"
                >
                  <button
                    type="button"
                    aria-label={t(($) => $.toolbar.view_grid)}
                    aria-pressed={viewMode === "grid"}
                    onClick={() => setViewMode("grid")}
                    className={cn(
                      "inline-flex size-7 items-center justify-center rounded-sm transition-colors",
                      viewMode === "grid"
                        ? "bg-surface text-foreground shadow-[var(--surface-shadow)]"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <LayoutGrid className="size-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={t(($) => $.toolbar.view_list)}
                    aria-pressed={viewMode === "list"}
                    onClick={() => setViewMode("list")}
                    className={cn(
                      "inline-flex size-7 items-center justify-center rounded-sm transition-colors",
                      viewMode === "list"
                        ? "bg-surface text-foreground shadow-[var(--surface-shadow)]"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <List className="size-3.5" aria-hidden="true" />
                  </button>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isImportingMarkdown}
                  onClick={() =>
                    triggerImportMarkdown(activeFolderNode?.folder.id ?? null)
                  }
                  className="hidden h-8 gap-1.5 sm:inline-flex"
                >
                  <Upload className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.toolbar.import_markdown)}</span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  disabled={createDoc.isPending}
                  onClick={() =>
                    void handleCreateNote(activeFolderNode?.folder.id ?? null)
                  }
                  className="h-8 gap-1.5"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.list.new_note)}</span>
                </Button>
              </div>
            </PageHeader>

            {/* Right Pane Scrollable Gallery / List Body */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
              <div className="mx-auto max-w-6xl space-y-6">
                {isListError ? (
                  <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-page-canvas px-6 py-12 text-center">
                    <p className="text-body text-muted-foreground">
                      {t(($) => $.errors.load_failed)}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        void refetchFolders();
                        if (needsScopedQuery) void refetchScopedDocs();
                      }}
                    >
                      {t(($) => $.errors.retry)}
                    </Button>
                  </div>
                ) : isListLoading ? (
                  <div
                    className={cn(
                      viewMode === "grid"
                        ? "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
                        : "space-y-2",
                    )}
                  >
                    {Array.from({ length: 6 }).map((_, i) => (
                      <Skeleton
                        key={i}
                        className={cn(
                          "w-full rounded-xl",
                          viewMode === "grid" ? "h-40" : "h-14",
                        )}
                      />
                    ))}
                  </div>
                ) : isTopLevelGallery ? (
                  <>
                    {/* Collapsible AI-Native Knowledge Base intro & workflow guide */}
                    <KnowledgeIntroHero
                      collapsed={introCollapsed}
                      onToggleCollapsed={toggleIntroCollapsed}
                      draftCount={counts.draft}
                      onSelectKind={(kind) => setActiveKind(kind)}
                      onOpenDrafts={() => {
                        setSearchInput("");
                        setActiveKind(null);
                        setActiveScope("all");
                        navigateKnowledge({
                          tab: "drafts",
                          folderId: null,
                          tag: null,
                          docId: null,
                        });
                      }}
                    />

                    {/* Slot-1 Create Knowledge Base card + Root Folder cards */}
                    <section aria-label={t(($) => $.workspace.folders_heading)}>
                      {viewMode === "grid" ? (
                        <div
                          role="list"
                          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
                        >
                          <div role="listitem">
                            <CreateKnowledgeBaseCard
                              onClick={() =>
                                setCreateFolderTarget({ parentId: null })
                              }
                            />
                          </div>
                          {folderTree.map((node) => (
                            <div key={node.folder.id} role="listitem">
                              <KnowledgeFolderGridCard
                                folder={node.folder}
                                canNest={
                                  node.depth < MAX_KNOWLEDGE_FOLDER_DEPTH
                                }
                                formattedDate={formatCardDate(
                                  node.folder.updated_at,
                                )}
                                onOpen={(folderId) =>
                                  navigateKnowledge({
                                    tab: "all",
                                    folderId,
                                    docId: null,
                                  })
                                }
                                onRename={handleInlineRenameFolder}
                                onCreateSubfolder={(folder) =>
                                  setCreateFolderTarget({
                                    parentId: folder.id,
                                    parentName: folder.name,
                                  })
                                }
                                onDelete={(folder) => setDeletingFolder(folder)}
                              />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div role="list" className="space-y-2">
                          <div role="listitem">
                            <CreateKnowledgeBaseListRow
                              onClick={() =>
                                setCreateFolderTarget({ parentId: null })
                              }
                            />
                          </div>
                          {folderTree.map((node) => (
                            <div key={node.folder.id} role="listitem">
                              <KnowledgeFolderListRow
                                folder={node.folder}
                                canNest={
                                  node.depth < MAX_KNOWLEDGE_FOLDER_DEPTH
                                }
                                formattedDate={formatCardDate(
                                  node.folder.updated_at,
                                )}
                                onOpen={(folderId) =>
                                  navigateKnowledge({
                                    tab: "all",
                                    folderId,
                                    docId: null,
                                  })
                                }
                                onRename={handleInlineRenameFolder}
                                onCreateSubfolder={(folder) =>
                                  setCreateFolderTarget({
                                    parentId: folder.id,
                                    parentName: folder.name,
                                  })
                                }
                                onDelete={(folder) => setDeletingFolder(folder)}
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* Unfiled active notes section */}
                    {unfiledActiveDocs.length > 0 && (
                      <section className="space-y-3">
                        <div className="flex items-center justify-between">
                          <h2 className="text-label font-semibold text-foreground">
                            {t(($) => $.nav.unfiled)}
                            <span className="ml-1.5 text-caption font-normal text-muted-foreground tabular-nums">
                              ({unfiledActiveDocs.length})
                            </span>
                          </h2>
                        </div>
                        {viewMode === "grid" ? (
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                            {unfiledActiveDocs.map((doc) => (
                              <KnowledgeGridCard
                                key={doc.id}
                                doc={doc}
                                folderName={null}
                                sourceLabel={sourceLabel(doc.source_type)}
                                formattedDate={formatCardDate(doc.updated_at)}
                                onSelect={handleSelectDocById}
                                onRename={handleInlineRenameDoc}
                                onExport={(d) => void handleExportDoc(d)}
                                onDelete={(d) => setDeletingDoc(d)}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {unfiledActiveDocs.map((doc) => (
                              <KnowledgeListRow
                                key={doc.id}
                                doc={doc}
                                folderName={null}
                                sourceLabel={sourceLabel(doc.source_type)}
                                formattedDate={formatCardDate(doc.updated_at)}
                                onSelect={handleSelectDocById}
                                onRename={handleInlineRenameDoc}
                                onExport={(d) => void handleExportDoc(d)}
                                onDelete={(d) => setDeletingDoc(d)}
                              />
                            ))}
                          </div>
                        )}
                      </section>
                    )}
                  </>
                ) : activeFolderNode &&
                  !activeTag &&
                  !debouncedQuery &&
                  !activeKind &&
                  activeScope === "all" ? (
                  <>
                    {/* Folder overview header with editable summary */}
                    <section className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
                      <div className="min-w-0 space-y-1">
                        <h2 className="text-title font-semibold text-foreground">
                          {activeFolderNode.folder.name}
                        </h2>
                        <p className="max-w-2xl text-body text-muted-foreground">
                          {activeFolderNode.folder.description ||
                            t(($) => $.workspace.overview_empty_hint)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {activeFolderNode.depth <
                          MAX_KNOWLEDGE_FOLDER_DEPTH && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setCreateFolderTarget({
                                parentId: activeFolderNode.folder.id,
                                parentName: activeFolderNode.folder.name,
                              })
                            }
                            className="h-8 gap-1.5"
                          >
                            <FolderPlus
                              className="size-3.5"
                              aria-hidden="true"
                            />
                            <span>{t(($) => $.workspace.add_subfolder)}</span>
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setEditingFolder(activeFolderNode.folder)
                          }
                          className="h-8 gap-1.5"
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                          <span>{t(($) => $.card.rename)}</span>
                        </Button>
                      </div>
                    </section>

                    {/* Child subfolders */}
                    {activeFolderNode.children.length > 0 && (
                      <section className="space-y-2.5">
                        {viewMode === "grid" ? (
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                            {activeFolderNode.children.map((child) => (
                              <KnowledgeFolderGridCard
                                key={child.folder.id}
                                folder={child.folder}
                                isSubfolder
                                canNest={
                                  child.depth < MAX_KNOWLEDGE_FOLDER_DEPTH
                                }
                                formattedDate={formatCardDate(
                                  child.folder.updated_at,
                                )}
                                onOpen={(folderId) =>
                                  navigateKnowledge({
                                    tab: "all",
                                    folderId,
                                    docId: null,
                                  })
                                }
                                onRename={handleInlineRenameFolder}
                                onCreateSubfolder={(folder) =>
                                  setCreateFolderTarget({
                                    parentId: folder.id,
                                    parentName: folder.name,
                                  })
                                }
                                onDelete={(folder) => setDeletingFolder(folder)}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {activeFolderNode.children.map((child) => (
                              <KnowledgeFolderListRow
                                key={child.folder.id}
                                folder={child.folder}
                                isSubfolder
                                canNest={
                                  child.depth < MAX_KNOWLEDGE_FOLDER_DEPTH
                                }
                                formattedDate={formatCardDate(
                                  child.folder.updated_at,
                                )}
                                onOpen={(folderId) =>
                                  navigateKnowledge({
                                    tab: "all",
                                    folderId,
                                    docId: null,
                                  })
                                }
                                onRename={handleInlineRenameFolder}
                                onCreateSubfolder={(folder) =>
                                  setCreateFolderTarget({
                                    parentId: folder.id,
                                    parentName: folder.name,
                                  })
                                }
                                onDelete={(folder) => setDeletingFolder(folder)}
                              />
                            ))}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Notes inside this folder */}
                    {visibleDocuments.length > 0 ? (
                      viewMode === "grid" ? (
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                          {visibleDocuments.map((doc) => (
                            <KnowledgeGridCard
                              key={doc.id}
                              doc={doc}
                              folderName={
                                doc.folder_id
                                  ? (folderNameMap.get(doc.folder_id) ?? null)
                                  : null
                              }
                              sourceLabel={sourceLabel(doc.source_type)}
                              formattedDate={formatCardDate(doc.updated_at)}
                              onSelect={handleSelectDocById}
                              onRename={handleInlineRenameDoc}
                              onExport={(d) => void handleExportDoc(d)}
                              onDelete={(d) => setDeletingDoc(d)}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {visibleDocuments.map((doc) => (
                            <KnowledgeListRow
                              key={doc.id}
                              doc={doc}
                              folderName={
                                doc.folder_id
                                  ? (folderNameMap.get(doc.folder_id) ?? null)
                                  : null
                              }
                              sourceLabel={sourceLabel(doc.source_type)}
                              formattedDate={formatCardDate(doc.updated_at)}
                              onSelect={handleSelectDocById}
                              onRename={handleInlineRenameDoc}
                              onExport={(d) => void handleExportDoc(d)}
                              onDelete={(d) => setDeletingDoc(d)}
                            />
                          ))}
                        </div>
                      )
                    ) : activeFolderNode.children.length === 0 ? (
                      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-page-canvas/50 px-6 py-12 text-center">
                        <p className="text-body font-medium text-foreground">
                          {t(($) => $.workspace.tree_empty)}
                        </p>
                        <p className="max-w-md text-caption text-muted-foreground">
                          {t(($) => $.workspace.drop_markdown_hint)}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() =>
                            void handleCreateNote(activeFolderNode.folder.id)
                          }
                        >
                          <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
                          {t(($) => $.list.new_note)}
                        </Button>
                      </div>
                    ) : null}
                  </>
                ) : visibleDocuments.length > 0 ? (
                  viewMode === "grid" ? (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {visibleDocuments.map((doc) => (
                        <KnowledgeGridCard
                          key={doc.id}
                          doc={doc}
                          folderName={
                            doc.folder_id
                              ? (folderNameMap.get(doc.folder_id) ?? null)
                              : null
                          }
                          sourceLabel={sourceLabel(doc.source_type)}
                          formattedDate={formatCardDate(doc.updated_at)}
                          onSelect={handleSelectDocById}
                          onRename={handleInlineRenameDoc}
                          onExport={(d) => void handleExportDoc(d)}
                          onDelete={(d) => setDeletingDoc(d)}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {visibleDocuments.map((doc) => (
                        <KnowledgeListRow
                          key={doc.id}
                          doc={doc}
                          folderName={
                            doc.folder_id
                              ? (folderNameMap.get(doc.folder_id) ?? null)
                              : null
                          }
                          sourceLabel={sourceLabel(doc.source_type)}
                          formattedDate={formatCardDate(doc.updated_at)}
                          onSelect={handleSelectDocById}
                          onRename={handleInlineRenameDoc}
                          onExport={(d) => void handleExportDoc(d)}
                          onDelete={(d) => setDeletingDoc(d)}
                        />
                      ))}
                    </div>
                  )
                ) : (
                  <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-page-canvas px-6 py-14 text-center">
                    <p className="text-body-lg font-semibold text-foreground">
                      {debouncedQuery || activeTag || activeKind || activeScope !== "all"
                        ? t(($) => $.list.empty_search_title)
                        : activeTab === "drafts"
                          ? t(($) => $.list.empty_drafts_title)
                          : activeTab === "archived"
                            ? t(($) => $.list.empty_archived_title)
                            : t(($) => $.list.empty_active_title)}
                    </p>
                    <p className="max-w-md text-body text-muted-foreground">
                      {debouncedQuery || activeTag || activeKind || activeScope !== "all"
                        ? t(($) => $.list.empty_search_description)
                        : activeTab === "drafts"
                          ? t(($) => $.list.empty_drafts_description)
                          : activeTab === "archived"
                            ? t(($) => $.list.empty_archived_description)
                            : t(($) => $.list.empty_active_description)}
                    </p>
                    {(debouncedQuery || activeTag || activeKind || activeScope !== "all") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setSearchInput("");
                          setActiveKind(null);
                          setActiveScope("all");
                          navigateKnowledge({ tag: null });
                        }}
                      >
                        {t(($) => $.list.reset_filters)}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {sharedOverlays}
    </div>
  );
}
