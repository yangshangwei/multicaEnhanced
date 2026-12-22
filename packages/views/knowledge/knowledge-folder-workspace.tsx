"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Menu,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type {
  KnowledgeDocument,
  KnowledgeFolder,
  KnowledgeSourceType,
} from "@multica/core/types";
import {
  KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH,
  KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH,
  useKnowledgeViewStore,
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
  DropdownMenuSeparator,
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
import { RichContent } from "../rich-content";
import { useT } from "../i18n";
import {
  filterKnowledgeSubtree,
  MAX_KNOWLEDGE_FOLDER_DEPTH,
  type FlattenedFolderOption,
  type KnowledgeFolderTreeNode,
} from "./folder-tree";

const EMPTY_DOC_TABS: readonly string[] = [];
const UNFILED_SELECT_VALUE = "__unfiled__";

function sanitizeMentionLabel(title: string): string {
  return title.replaceAll("[", "(").replaceAll("]", ")").trim() || "Knowledge";
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function HighlightMatch({
  text,
  query,
}: {
  text: string;
  query: string;
}): ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const regex = new RegExp(`(${escapeRegExp(trimmed)})`, "gi");
  const parts = text.split(regex);
  if (parts.length <= 1) return text;
  const lower = trimmed.toLowerCase();
  return parts.map((part, idx) =>
    part.toLowerCase() === lower ? (
      <mark
        key={idx}
        className="rounded-xs bg-[var(--find-match)] px-0.5 text-[var(--find-match-foreground)]"
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function MarkdownDocIcon({
  active = false,
  className,
}: {
  active?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex size-4 shrink-0 items-center justify-center",
        active ? "text-foreground" : "text-muted-foreground",
        className,
      )}
    >
      <FileText className="size-3.5" />
      <span
        className={cn(
          "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-brand ring-1",
          active ? "ring-surface-selected" : "ring-surface",
        )}
      />
    </span>
  );
}

export interface KnowledgeFolderWorkspaceProps {
  rootNode: KnowledgeFolderTreeNode;
  activeFolderId: string;
  allActiveDocs: readonly KnowledgeDocument[];
  docsLoading: boolean;
  docsFetching: boolean;
  selectedDocId: string | null;
  selectedDoc: KnowledgeDocument | null;
  detailLoading: boolean;
  detailError: boolean;
  flatFolders: readonly FlattenedFolderOption[];
  folderNameById: ReadonlyMap<string, string>;
  formatDate: (iso: string) => string;
  sourceLabel: (source: KnowledgeSourceType) => string;
  initialEditorMode?: "preview" | "edit";
  isRefreshing: boolean;
  isImportingMarkdown: boolean;
  isCreatingDoc: boolean;
  isSavingDoc: boolean;
  onExitKnowledgeBase: () => void;
  onSelectDoc: (docId: string | null, options?: { mode?: "preview" | "edit" }) => void;
  onCreateNoteInFolder: (folderId: string) => Promise<void>;
  onImportMarkdownInFolder: (folderId: string) => void;
  onCreateSubfolder: (parent: KnowledgeFolder) => void;
  onRenameFolderRequest: (folder: KnowledgeFolder) => void;
  onDeleteFolderRequest: (folder: KnowledgeFolder) => void;
  onSaveDoc: (
    docId: string,
    input: {
      folder_id?: string | null;
      title?: string;
      summary?: string;
      content?: string;
      tags?: string[];
    },
  ) => Promise<void>;
  onToggleArchiveDoc: (doc: KnowledgeDocument) => Promise<void>;
  onExportDoc: (
    doc: Pick<KnowledgeDocument, "title" | "summary" | "tags" | "content">,
  ) => void;
  onDeleteDocRequest: (doc: KnowledgeDocument) => void;
  onRefresh: () => void;
  onRetryDetail: () => void;
}

export function KnowledgeFolderWorkspace({
  rootNode,
  activeFolderId,
  allActiveDocs,
  docsLoading,
  docsFetching,
  selectedDocId,
  selectedDoc,
  detailLoading,
  detailError,
  flatFolders,
  folderNameById,
  formatDate,
  sourceLabel,
  initialEditorMode = "preview",
  isRefreshing,
  isImportingMarkdown,
  isCreatingDoc,
  isSavingDoc,
  onExitKnowledgeBase,
  onSelectDoc,
  onCreateNoteInFolder,
  onImportMarkdownInFolder,
  onCreateSubfolder,
  onRenameFolderRequest,
  onDeleteFolderRequest,
  onSaveDoc,
  onToggleArchiveDoc,
  onExportDoc,
  onDeleteDocRequest,
  onRefresh,
  onRetryDetail,
}: KnowledgeFolderWorkspaceProps) {
  const { t } = useT("knowledge");

  const rootFolder = rootNode.folder;
  const rootKbId = rootFolder.id;

  const sidebarWidth = useKnowledgeViewStore((s) => s.treeSidebarWidth);
  const setSidebarWidth = useKnowledgeViewStore((s) => s.setTreeSidebarWidth);
  const resetSidebarWidth = useKnowledgeViewStore(
    (s) => s.resetTreeSidebarWidth,
  );
  const sidebarCollapsed = useKnowledgeViewStore((s) => s.treeSidebarCollapsed);
  const toggleSidebarCollapsed = useKnowledgeViewStore(
    (s) => s.toggleTreeSidebarCollapsed,
  );
  const collapsedFolders = useKnowledgeViewStore((s) => s.collapsedFolders);
  const toggleFolderCollapsed = useKnowledgeViewStore(
    (s) => s.toggleFolderCollapsed,
  );
  const setFolderExpanded = useKnowledgeViewStore((s) => s.setFolderExpanded);
  const rawOpenTabIds = useKnowledgeViewStore(
    (s) => s.openDocTabsByKb[rootKbId] ?? EMPTY_DOC_TABS,
  );
  const openDocTab = useKnowledgeViewStore((s) => s.openDocTab);
  const closeDocTab = useKnowledgeViewStore((s) => s.closeDocTab);

  const [treeQuery, setTreeQuery] = useState("");
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [isDraggingResize, setIsDraggingResize] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const resizeStateRef = useRef<{ startX: number; startWidth: number } | null>(
    null,
  );
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  // Keep the selected document tracked in the multi-tab strip for this KB.
  useEffect(() => {
    if (selectedDocId) {
      openDocTab(rootKbId, selectedDocId);
    }
  }, [openDocTab, rootKbId, selectedDocId]);

  // Expand ancestor folders if the user deep-linked into a nested folder or document.
  useEffect(() => {
    const targetFolderId = selectedDoc?.folder_id ?? activeFolderId;
    if (!targetFolderId || targetFolderId === rootKbId) return;

    const findTrail = (
      node: KnowledgeFolderTreeNode,
      trail: string[],
    ): string[] | null => {
      const next = [...trail, node.folder.id];
      if (node.folder.id === targetFolderId) return next;
      for (const child of node.children) {
        const found = findTrail(child, next);
        if (found) return found;
      }
      return null;
    };

    const trail = findTrail(rootNode, []);
    if (!trail) return;
    for (const id of trail) {
      setFolderExpanded(id);
    }
  }, [activeFolderId, rootKbId, rootNode, selectedDoc?.folder_id, setFolderExpanded]);

  const subtree = useMemo(
    () => filterKnowledgeSubtree(rootNode, allActiveDocs, treeQuery),
    [allActiveDocs, rootNode, treeQuery],
  );

  const docsById = useMemo(() => {
    const map = new Map<string, KnowledgeDocument>();
    for (const doc of allActiveDocs) {
      map.set(doc.id, doc);
    }
    if (selectedDoc) {
      map.set(selectedDoc.id, selectedDoc);
    }
    return map;
  }, [allActiveDocs, selectedDoc]);

  const recentSubtreeDocs = useMemo(() => {
    const collected: KnowledgeDocument[] = [];
    const unfiltered =
      treeQuery.trim().length > 0
        ? filterKnowledgeSubtree(rootNode, allActiveDocs, "")
        : subtree;
    for (const list of unfiltered.docsByFolder.values()) {
      collected.push(...list);
    }
    return collected
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 5);
  }, [allActiveDocs, rootNode, subtree, treeQuery]);

  // Prune open tabs to documents that still exist (plus the currently loading selectedDocId).
  const visibleTabIds = useMemo(() => {
    const next: string[] = [];
    for (const id of rawOpenTabIds) {
      if (docsById.has(id) || id === selectedDocId) {
        next.push(id);
      }
    }
    if (selectedDocId && !next.includes(selectedDocId)) {
      next.push(selectedDocId);
    }
    return next;
  }, [docsById, rawOpenTabIds, selectedDocId]);

  const handleCloseTab = useCallback(
    (docId: string) => {
      const currentIdx = visibleTabIds.indexOf(docId);
      const remaining = visibleTabIds.filter((id) => id !== docId);
      closeDocTab(rootKbId, docId);
      if (selectedDocId === docId) {
        if (remaining.length === 0) {
          onSelectDoc(null);
        } else {
          const fallbackIdx = Math.min(
            Math.max(currentIdx, 0),
            remaining.length - 1,
          );
          onSelectDoc(remaining[fallbackIdx] ?? null, { mode: "preview" });
        }
      }
    },
    [closeDocTab, onSelectDoc, rootKbId, selectedDocId, visibleTabIds],
  );

  // Drag-to-resize sidebar with unmount-safe listener cleanup.
  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      resizeCleanupRef.current?.();
      resizeStateRef.current = {
        startX: event.clientX,
        startWidth: sidebarWidth,
      };
      setIsDraggingResize(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const drag = resizeStateRef.current;
        if (!drag) return;
        const delta = moveEvent.clientX - drag.startX;
        setSidebarWidth(drag.startWidth + delta);
      };

      const cleanup = () => {
        resizeStateRef.current = null;
        resizeCleanupRef.current = null;
        setIsDraggingResize(false);
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };

      resizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [setSidebarWidth, sidebarWidth],
  );

  const handleResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setSidebarWidth(sidebarWidth - 16);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setSidebarWidth(sidebarWidth + 16);
      } else if (event.key === "Home") {
        event.preventDefault();
        setSidebarWidth(KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH);
      } else if (event.key === "End") {
        event.preventDefault();
        setSidebarWidth(KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH);
      }
    },
    [setSidebarWidth, sidebarWidth],
  );

  const handleCopyDocMention = useCallback(
    async (doc: Pick<KnowledgeDocument, "id" | "title">) => {
      const label = sanitizeMentionLabel(doc.title);
      const md = `[@${label}](mention://knowledge/${doc.id})`;
      const ok = await copyText(md);
      if (ok) {
        toast.success(t(($) => $.editor.reference_copied));
      }
    },
    [t],
  );

  const isSearching = treeQuery.trim().length > 0;
  const canNestRoot = rootNode.depth < MAX_KNOWLEDGE_FOLDER_DEPTH;

  const statsSummary = t(($) => $.workspace.stats_summary, {
    notesLabel: t(($) => $.counts.knowledge_notes, {
      count: subtree.totalDocCount,
    }),
    foldersLabel: t(($) => $.workspace.subfolders, {
      count: subtree.subfolderCount,
    }),
  });

  const renderTreeLevel = (
    node: KnowledgeFolderTreeNode,
    indentLevel: number,
  ): ReactNode => {
    const levelDocs = subtree.docsByFolder.get(node.folder.id) ?? [];
    const levelFolders = node.children.filter((child) =>
      subtree.visibleFolderIds.has(child.folder.id),
    );
    const paddingLeft = 8 + indentLevel * 16;

    return (
      <>
        {levelDocs.map((doc) => {
          const isActive = doc.id === selectedDocId;
          const displayTitle = doc.title || t(($) => $.list.untitled);
          return (
            <li
              key={doc.id}
              role="treeitem"
              aria-selected={isActive}
              className="list-none"
            >
              <div
                className={cn(
                  "group relative flex min-h-8 items-center gap-1.5 rounded-lg py-1 pr-1.5 text-label transition-colors",
                  isActive
                    ? "bg-surface-selected font-semibold text-foreground hover:bg-surface-selected before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-brand"
                    : "text-foreground hover:bg-surface-hover",
                )}
                style={{ paddingLeft }}
              >
                {indentLevel > 0 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 w-px bg-border"
                    style={{ left: paddingLeft - 10 }}
                  />
                )}
                <button
                  type="button"
                  onClick={() => {
                    onSelectDoc(doc.id, { mode: "preview" });
                    setMobileDrawerOpen(false);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded-md py-0.5 pointer-coarse:min-h-10"
                >
                  <span className="w-3.5 shrink-0" aria-hidden="true" />
                  <MarkdownDocIcon active={isActive} />
                  <span className="truncate">
                    <HighlightMatch text={displayTitle} query={treeQuery} />
                  </span>
                </button>

                <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          onClick={(e) => e.stopPropagation()}
                          aria-label={t(($) => $.card.actions_label, {
                            name: displayTitle,
                          })}
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <MoreHorizontal className="size-3.5" aria-hidden="true" />
                        </button>
                      }
                    />
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem
                        onClick={() => void handleCopyDocMention(doc)}
                      >
                        <Copy className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.editor.copy_reference)}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => onExportDoc(doc)}>
                        <Download className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.card.export_markdown)}</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => onDeleteDocRequest(doc)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.card.delete)}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </li>
          );
        })}

        {levelFolders.map((childNode) => {
          const folder = childNode.folder;
          const isExpanded = isSearching || !collapsedFolders[folder.id];
          const count = subtree.subtreeDocCounts.get(folder.id) ?? 0;
          const canNestChild = childNode.depth < MAX_KNOWLEDGE_FOLDER_DEPTH;

          return (
            <li
              key={folder.id}
              role="treeitem"
              aria-expanded={isExpanded}
              className="list-none"
            >
              <div
                className="group relative flex min-h-8 items-center gap-1 rounded-lg py-1 pr-1.5 text-label text-foreground transition-colors hover:bg-surface-hover"
                style={{ paddingLeft }}
              >
                {indentLevel > 0 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 w-px bg-border"
                    style={{ left: paddingLeft - 10 }}
                  />
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (!isSearching) {
                      toggleFolderCollapsed(folder.id);
                    }
                  }}
                  aria-label={
                    isExpanded
                      ? t(($) => $.nav.collapse_folder, { name: folder.name })
                      : t(($) => $.nav.expand_folder, { name: folder.name })
                  }
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded-md py-0.5 pointer-coarse:min-h-10"
                >
                  <ChevronRight
                    className={cn(
                      "size-3.5 shrink-0 text-faint-foreground transition-transform duration-150 group-hover:text-muted-foreground",
                      isExpanded && "rotate-90",
                    )}
                    aria-hidden="true"
                  />
                  {isExpanded ? (
                    <FolderOpen
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : (
                    <Folder
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate font-medium">
                    <HighlightMatch text={folder.name} query={treeQuery} />
                  </span>
                </button>

                <span className="shrink-0 px-1 text-micro text-faint-foreground tabular-nums group-hover:hidden group-focus-within:hidden">
                  {count}
                </span>

                <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex pointer-coarse:flex">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onCreateNoteInFolder(folder.id);
                          }}
                          disabled={isCreatingDoc}
                          aria-label={t(($) => $.workspace.add_note_in_folder, {
                            name: folder.name,
                          })}
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Plus className="size-3.5" aria-hidden="true" />
                        </button>
                      }
                    />
                    <TooltipContent side="right">
                      {t(($) => $.workspace.add_note_in_folder, {
                        name: folder.name,
                      })}
                    </TooltipContent>
                  </Tooltip>

                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          onClick={(e) => e.stopPropagation()}
                          aria-label={t(($) => $.nav.folder_actions, {
                            name: folder.name,
                          })}
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <MoreHorizontal className="size-3.5" aria-hidden="true" />
                        </button>
                      }
                    />
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem
                        onClick={() => void onCreateNoteInFolder(folder.id)}
                      >
                        <FilePlus2 className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.workspace.add_note)}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => onImportMarkdownInFolder(folder.id)}
                      >
                        <Upload className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.workspace.add_import)}</span>
                      </DropdownMenuItem>
                      {canNestChild && (
                        <DropdownMenuItem
                          onClick={() => onCreateSubfolder(folder)}
                        >
                          <FolderPlus className="size-3.5" aria-hidden="true" />
                          <span>{t(($) => $.workspace.add_subfolder)}</span>
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={() => onRenameFolderRequest(folder)}
                      >
                        <Pencil className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.card.rename)}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => onDeleteFolderRequest(folder)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.card.delete)}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              {isExpanded && (
                <ul role="group" className="mt-0.5 space-y-0.5">
                  {renderTreeLevel(childNode, indentLevel + 1)}
                </ul>
              )}
            </li>
          );
        })}
      </>
    );
  };

  const hasRootEntries =
    (subtree.docsByFolder.get(rootKbId)?.length ?? 0) > 0 ||
    rootNode.children.some((c) => subtree.visibleFolderIds.has(c.folder.id));

  const sidebarContent = (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="shrink-0 space-y-2.5 p-3 pb-2.5">
        {/* Search inside current knowledge base */}
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-3.5 text-faint-foreground"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            value={treeQuery}
            onChange={(e) => setTreeQuery(e.target.value)}
            placeholder={t(($) => $.workspace.search_placeholder)}
            aria-label={t(($) => $.workspace.search_aria_label)}
            className="h-8.5 rounded-lg border-surface-border bg-surface pr-7 pl-8 text-label shadow-none pointer-coarse:min-h-10"
          />
          {treeQuery && (
            <button
              type="button"
              onClick={() => {
                setTreeQuery("");
                searchInputRef.current?.focus();
              }}
              aria-label={t(($) => $.list.clear_search)}
              className="absolute right-1.5 flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {isSearching && (
          <div className="flex items-center justify-between px-0.5 text-caption text-muted-foreground tabular-nums">
            <span>
              {t(($) => $.workspace.search_matches, {
                count: subtree.matchedDocCount,
              })}
            </span>
            <button
              type="button"
              onClick={() => setTreeQuery("")}
              className="font-medium text-brand hover:underline"
            >
              {t(($) => $.workspace.search_clear)}
            </button>
          </div>
        )}

        {/* Primary Add Knowledge menu button */}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isCreatingDoc || isImportingMarkdown}
                className="h-9 w-full justify-center gap-1.5 rounded-lg border-surface-border bg-surface text-label font-medium text-foreground shadow-[var(--surface-shadow)] hover:bg-surface-hover pointer-coarse:min-h-11"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.workspace.add_knowledge)}</span>
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-52">
            <DropdownMenuItem
              onClick={() => void onCreateNoteInFolder(rootKbId)}
              disabled={isCreatingDoc}
            >
              <FilePlus2 className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.workspace.add_note)}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => onImportMarkdownInFolder(rootKbId)}
              disabled={isImportingMarkdown}
            >
              <Upload className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.workspace.add_import)}</span>
            </DropdownMenuItem>
            {canNestRoot && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onCreateSubfolder(rootFolder)}>
                  <FolderPlus className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.workspace.add_subfolder)}</span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Directory Tree */}
      <nav
        aria-label={t(($) => $.workspace.tree_aria_label)}
        className="flex-1 overflow-y-auto px-2 pb-6"
      >
        {docsLoading ? (
          <div className="space-y-1.5 px-1 pt-1" role="status">
            {Array.from({ length: 5 }).map((_, idx) => (
              <Skeleton key={idx} className="h-7 w-full rounded-md" />
            ))}
          </div>
        ) : hasRootEntries ? (
          <ul role="tree" className="space-y-0.5">
            {renderTreeLevel(rootNode, 0)}
          </ul>
        ) : isSearching ? (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-caption text-muted-foreground">
            <Search className="size-5 text-faint-foreground" aria-hidden="true" />
            <p>
              {t(($) => $.workspace.search_empty_title, {
                query: treeQuery.trim(),
              })}
            </p>
            <button
              type="button"
              onClick={() => setTreeQuery("")}
              className="font-medium text-brand hover:underline"
            >
              {t(($) => $.workspace.search_empty_clear)}
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 px-3 py-8 text-center text-caption text-muted-foreground">
            <p className="font-medium text-foreground">
              {t(($) => $.workspace.tree_empty)}
            </p>
            <p>{t(($) => $.workspace.tree_empty_hint)}</p>
          </div>
        )}
      </nav>
    </div>
  );

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface",
        isDraggingResize && "select-none",
      )}
    >
      {/* Top Breadcrumb Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          {/* Mobile tree drawer trigger */}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setMobileDrawerOpen(true)}
            aria-label={t(($) => $.workspace.open_sidebar)}
            className="shrink-0 text-muted-foreground hover:text-foreground md:hidden pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          >
            <Menu className="size-4" aria-hidden="true" />
          </Button>

          {/* Desktop sidebar collapse toggle */}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleSidebarCollapsed}
                  aria-label={t(($) => $.workspace.toggle_sidebar)}
                  aria-pressed={!sidebarCollapsed}
                  className="hidden shrink-0 text-muted-foreground hover:text-foreground md:inline-flex"
                >
                  {sidebarCollapsed ? (
                    <PanelLeftOpen className="size-4" aria-hidden="true" />
                  ) : (
                    <PanelLeftClose className="size-4" aria-hidden="true" />
                  )}
                </Button>
              }
            />
            <TooltipContent side="bottom">
              {t(($) => $.workspace.toggle_sidebar)}
            </TooltipContent>
          </Tooltip>

          <nav
            aria-label={t(($) => $.toolbar.breadcrumb_label)}
            className="flex min-w-0 items-center gap-1.5 text-body"
          >
            <button
              type="button"
              onClick={onExitKnowledgeBase}
              className="shrink-0 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
            >
              {t(($) => $.page.title)}
            </button>
            <span
              aria-hidden="true"
              className="shrink-0 text-faint-foreground select-none"
            >
              /
            </span>
            <span
              aria-current="page"
              className="truncate px-0.5 font-semibold text-foreground"
            >
              {rootFolder.name}
            </span>
          </nav>

          {/* Knowledge Base Actions Menu */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t(($) => $.card.actions_label, {
                    name: rootFolder.name,
                  })}
                  className="shrink-0 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuItem
                onClick={() => onRenameFolderRequest(rootFolder)}
              >
                <Pencil className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.card.rename)}</span>
              </DropdownMenuItem>
              {canNestRoot && (
                <DropdownMenuItem onClick={() => onCreateSubfolder(rootFolder)}>
                  <FolderPlus className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.workspace.add_subfolder)}</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => onImportMarkdownInFolder(rootKbId)}
                disabled={isImportingMarkdown}
              >
                <Upload className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.workspace.add_import)}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={onRefresh}
                disabled={isRefreshing || docsFetching}
              >
                <RefreshCw
                  className={cn(
                    "size-3.5",
                    (isRefreshing || docsFetching) && "motion-safe:animate-spin",
                  )}
                  aria-hidden="true"
                />
                <span>{t(($) => $.toolbar.refresh)}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => onDeleteFolderRequest(rootFolder)}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.card.delete)}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="hidden shrink-0 items-center gap-2 sm:flex">
          <span className="rounded-md bg-muted px-2 py-0.5 text-caption text-muted-foreground tabular-nums">
            {statsSummary}
          </span>
        </div>
      </header>

      {/* Split Workspace */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Mobile Drawer Backdrop + Panel */}
        {mobileDrawerOpen && (
          <div className="fixed inset-0 z-40 flex md:hidden">
            <button
              type="button"
              aria-label={t(($) => $.workspace.close_sidebar)}
              onClick={() => setMobileDrawerOpen(false)}
              className="fixed inset-0 bg-foreground/25"
            />
            <aside
              aria-label={t(($) => $.workspace.tree_aria_label)}
              className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-border bg-surface shadow-[var(--floating-shadow)]"
            >
              <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
                <span className="truncate text-label font-semibold text-foreground">
                  {rootFolder.name}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setMobileDrawerOpen(false)}
                  aria-label={t(($) => $.workspace.close_sidebar)}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
              <div className="min-h-0 flex-1">{sidebarContent}</div>
            </aside>
          </div>
        )}

        {/* Desktop Resizable Sidebar */}
        {!sidebarCollapsed && (
          <aside
            aria-label={t(($) => $.workspace.tree_aria_label)}
            data-testid="knowledge-tree-sidebar"
            className="relative hidden h-full shrink-0 border-r border-border bg-surface md:flex md:flex-col"
            style={{ width: sidebarWidth }}
          >
            {sidebarContent}

            {/* Drag-to-resize handle */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t(($) => $.workspace.resize_sidebar)}
              aria-valuemin={KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH}
              aria-valuemax={KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH}
              aria-valuenow={sidebarWidth}
              tabIndex={0}
              onPointerDown={handleResizePointerDown}
              onKeyDown={handleResizeKeyDown}
              onDoubleClick={resetSidebarWidth}
              className={cn(
                "absolute top-0 -right-1 z-10 h-full w-2 cursor-col-resize transition-colors",
                "after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:transition-colors",
                "hover:after:bg-brand/45 focus-visible:outline-none focus-visible:after:bg-brand",
                isDraggingResize && "after:bg-brand",
              )}
            />
          </aside>
        )}

        {/* Right Reader / Editor / Overview Pane */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
          {selectedDocId ? (
            <KnowledgeWorkspaceDocPane
              key={selectedDocId}
              docId={selectedDocId}
              doc={selectedDoc}
              detailLoading={detailLoading}
              detailError={detailError}
              openTabIds={visibleTabIds}
              docsById={docsById}
              flatFolders={flatFolders}
              folderNameById={folderNameById}
              formatDate={formatDate}
              sourceLabel={sourceLabel}
              initialMode={initialEditorMode}
              isSaving={isSavingDoc}
              onSelectTab={(id) => onSelectDoc(id, { mode: "preview" })}
              onCloseTab={handleCloseTab}
              onSave={(input) => onSaveDoc(selectedDocId, input)}
              onToggleArchive={onToggleArchiveDoc}
              onExport={onExportDoc}
              onDeleteRequest={onDeleteDocRequest}
              onRetryDetail={onRetryDetail}
            />
          ) : (
            <KnowledgeBaseOverviewPane
              rootFolder={rootFolder}
              totalDocCount={subtree.totalDocCount}
              subfolderCount={subtree.subfolderCount}
              recentDocs={recentSubtreeDocs}
              folderNameById={folderNameById}
              formatDate={formatDate}
              canNest={canNestRoot}
              isCreatingDoc={isCreatingDoc}
              isImportingMarkdown={isImportingMarkdown}
              onCreateNote={() => void onCreateNoteInFolder(rootKbId)}
              onImportMarkdown={() => onImportMarkdownInFolder(rootKbId)}
              onCreateSubfolder={() => onCreateSubfolder(rootFolder)}
              onOpenDoc={(id) => onSelectDoc(id, { mode: "preview" })}
            />
          )}
        </main>
      </div>
    </div>
  );
}

interface KnowledgeBaseOverviewPaneProps {
  rootFolder: KnowledgeFolder;
  totalDocCount: number;
  subfolderCount: number;
  recentDocs: readonly KnowledgeDocument[];
  folderNameById: ReadonlyMap<string, string>;
  formatDate: (iso: string) => string;
  canNest: boolean;
  isCreatingDoc: boolean;
  isImportingMarkdown: boolean;
  onCreateNote: () => void;
  onImportMarkdown: () => void;
  onCreateSubfolder: () => void;
  onOpenDoc: (docId: string) => void;
}

function KnowledgeBaseOverviewPane({
  rootFolder,
  totalDocCount,
  subfolderCount,
  recentDocs,
  folderNameById,
  formatDate,
  canNest,
  isCreatingDoc,
  isImportingMarkdown,
  onCreateNote,
  onImportMarkdown,
  onCreateSubfolder,
  onOpenDoc,
}: KnowledgeBaseOverviewPaneProps) {
  const { t } = useT("knowledge");
  const description = rootFolder.description.trim();
  const formattedUpdated = formatDate(rootFolder.updated_at);

  return (
    <div className="flex-1 overflow-y-auto px-5 py-8 pb-chat-launcher sm:px-10 sm:py-12">
      <div className="mx-auto w-full max-w-[68ch] space-y-8">
        {/* Knowledge Base Intro Header */}
        <section className="space-y-4">
          <div className="flex items-start gap-3.5">
            <div
              aria-hidden="true"
              className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-surface-border bg-page-canvas text-foreground shadow-[var(--surface-shadow)]"
            >
              <BookOpen className="size-5 text-brand" />
            </div>
            <div className="min-w-0 space-y-1">
              <h1 className="text-display-sm font-semibold tracking-tight text-foreground">
                {rootFolder.name}
              </h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground tabular-nums">
                <span>
                  {t(($) => $.counts.knowledge_notes, { count: totalDocCount })}
                </span>
                <span aria-hidden="true" className="text-faint-foreground">
                  ·
                </span>
                <span>
                  {t(($) => $.workspace.subfolders, { count: subfolderCount })}
                </span>
                {formattedUpdated && (
                  <>
                    <span aria-hidden="true" className="text-faint-foreground">
                      ·
                    </span>
                    <span>
                      {t(($) => $.list.updated_at, { date: formattedUpdated })}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <p className="text-body-lg leading-relaxed text-muted-foreground">
            {description || t(($) => $.card.no_kb_summary)}
          </p>

          <p className="text-label text-muted-foreground">
            {totalDocCount === 0
              ? t(($) => $.workspace.overview_empty_hint)
              : t(($) => $.workspace.overview_select_hint)}
          </p>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={onCreateNote}
              disabled={isCreatingDoc}
              className="pointer-coarse:min-h-11"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.workspace.add_note)}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onImportMarkdown}
              disabled={isImportingMarkdown || isCreatingDoc}
              className="pointer-coarse:min-h-11"
            >
              <Upload className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.toolbar.import_markdown)}</span>
            </Button>
            {canNest && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onCreateSubfolder}
                className="pointer-coarse:min-h-11"
              >
                <FolderPlus className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.workspace.add_subfolder)}</span>
              </Button>
            )}
          </div>
        </section>

        {/* Recently Updated Quick Jump List */}
        {recentDocs.length > 0 && (
          <section
            aria-label={t(($) => $.workspace.recent_updated)}
            className="space-y-2.5 border-t border-border pt-6"
          >
            <h2 className="text-label font-semibold text-muted-foreground">
              {t(($) => $.workspace.recent_updated)}
            </h2>
            <ul className="divide-y divide-border rounded-xl border border-surface-border bg-surface">
              {recentDocs.map((doc) => {
                const displayTitle = doc.title || t(($) => $.list.untitled);
                const folderLabel =
                  doc.folder_id && doc.folder_id !== rootFolder.id
                    ? folderNameById.get(doc.folder_id) ?? null
                    : null;
                return (
                  <li key={doc.id}>
                    <button
                      type="button"
                      onClick={() => onOpenDoc(doc.id)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <MarkdownDocIcon />
                        <div className="min-w-0">
                          <div className="truncate text-body font-medium text-foreground">
                            {displayTitle}
                          </div>
                          {doc.summary && (
                            <p className="truncate text-caption text-muted-foreground">
                              {doc.summary}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-caption text-muted-foreground tabular-nums">
                        {folderLabel && (
                          <span className="hidden rounded bg-muted px-1.5 py-0.5 text-micro sm:inline">
                            {folderLabel}
                          </span>
                        )}
                        <span>{formatDate(doc.updated_at)}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

interface KnowledgeWorkspaceDocPaneProps {
  docId: string;
  doc: KnowledgeDocument | null;
  detailLoading: boolean;
  detailError: boolean;
  openTabIds: readonly string[];
  docsById: ReadonlyMap<string, KnowledgeDocument>;
  flatFolders: readonly FlattenedFolderOption[];
  folderNameById: ReadonlyMap<string, string>;
  formatDate: (iso: string) => string;
  sourceLabel: (source: KnowledgeSourceType) => string;
  initialMode: "preview" | "edit";
  isSaving: boolean;
  onSelectTab: (docId: string) => void;
  onCloseTab: (docId: string) => void;
  onSave: (input: {
    folder_id?: string | null;
    title?: string;
    summary?: string;
    content?: string;
    tags?: string[];
  }) => Promise<void>;
  onToggleArchive: (doc: KnowledgeDocument) => Promise<void>;
  onExport: (
    doc: Pick<KnowledgeDocument, "title" | "summary" | "tags" | "content">,
  ) => void;
  onDeleteRequest: (doc: KnowledgeDocument) => void;
  onRetryDetail: () => void;
}

function KnowledgeWorkspaceDocPane({
  docId,
  doc,
  detailLoading,
  detailError,
  openTabIds,
  docsById,
  flatFolders,
  folderNameById,
  formatDate,
  sourceLabel,
  initialMode,
  isSaving,
  onSelectTab,
  onCloseTab,
  onSave,
  onToggleArchive,
  onExport,
  onDeleteRequest,
  onRetryDetail,
}: KnowledgeWorkspaceDocPaneProps) {
  const { t } = useT("knowledge");

  const [mode, setMode] = useState<"preview" | "edit">(initialMode);
  const [title, setTitle] = useState(doc?.title ?? "");
  const [summary, setSummary] = useState(doc?.summary ?? "");
  const [content, setContent] = useState(doc?.content ?? "");
  const [tags, setTags] = useState<string[]>(doc?.tags ?? []);
  const [tagInput, setTagInput] = useState("");
  const [folderId, setFolderId] = useState<string>(
    doc?.folder_id ?? UNFILED_SELECT_VALUE,
  );
  const [copiedRef, setCopiedRef] = useState(false);

  // Sync local draft fields when document detail hydrates after initial mount.
  const syncedRevisionRef = useRef<string | null>(
    doc ? `${doc.id}:${doc.updated_at}` : null,
  );
  useEffect(() => {
    if (!doc) return;
    const rev = `${doc.id}:${doc.updated_at}`;
    if (syncedRevisionRef.current === null) {
      syncedRevisionRef.current = rev;
      setTitle(doc.title);
      setSummary(doc.summary);
      setContent(doc.content);
      setTags(doc.tags);
      setFolderId(doc.folder_id ?? UNFILED_SELECT_VALUE);
    }
  }, [doc]);

  const isDirty = Boolean(
    doc &&
      (title !== doc.title ||
        summary !== doc.summary ||
        content !== doc.content ||
        (folderId === UNFILED_SELECT_VALUE ? null : folderId) !==
          doc.folder_id ||
        tags.join("\0") !== doc.tags.join("\0")),
  );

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
    if (!doc || !isDirty) return;
    try {
      await onSave(buildPayload());
    } catch {
      toast.error(t(($) => $.errors.save_failed));
    }
  }, [buildPayload, doc, isDirty, onSave, t]);

  const autosaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!doc || !isDirty) return;
    autosaveTimerRef.current = window.setTimeout(() => {
      void handleManualSave();
    }, 1000);
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
      }
    };
  }, [doc, handleManualSave, isDirty]);

  const folderSelectItems = useMemo(() => {
    const map: Record<string, string> = {
      [UNFILED_SELECT_VALUE]: t(($) => $.editor.folder_none),
    };
    for (const opt of flatFolders) {
      map[opt.id] = opt.label;
    }
    return map;
  }, [flatFolders, t]);

  const handleAddTag = () => {
    const cleaned = tagInput.trim().toLowerCase();
    if (!cleaned) return;
    if (!tags.includes(cleaned)) {
      setTags((prev) => [...prev, cleaned]);
    }
    setTagInput("");
  };

  const handleCopyMention = async () => {
    if (!doc) return;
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
      {/* Row 1: Multi-Document Tab Bar + Actions */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 sm:px-4">
        <div
          role="tablist"
          aria-label={t(($) => $.workspace.open_tabs_label)}
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {openTabIds.map((tabId) => {
            const tabDoc = docsById.get(tabId);
            const isActive = tabId === docId;
            const tabTitle =
              (isActive ? title : tabDoc?.title) ||
              tabDoc?.title ||
              t(($) => $.list.untitled);

            return (
              <div
                key={tabId}
                className={cn(
                  "group/tab inline-flex h-7.5 max-w-52 shrink-0 items-center gap-1 rounded-lg px-2 text-label transition-colors",
                  isActive
                    ? "bg-surface-selected font-medium text-foreground hover:bg-surface-selected"
                    : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onSelectTab(tabId)}
                  className="flex min-w-0 items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                >
                  <MarkdownDocIcon active={isActive} />
                  <span className="truncate">{tabTitle}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tabId);
                  }}
                  aria-label={t(($) => $.workspace.close_tab, {
                    title: tabTitle,
                  })}
                  className={cn(
                    "ml-0.5 flex size-4 shrink-0 items-center justify-center rounded text-faint-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isActive
                      ? "opacity-100"
                      : "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100",
                  )}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        {doc && (
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="hidden text-caption text-muted-foreground lg:inline">
              {isSaving
                ? t(($) => $.editor.saving)
                : isDirty
                  ? t(($) => $.editor.unsaved_changes)
                  : t(($) => $.editor.saved)}
            </span>

            {isDirty && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void handleManualSave()}
                disabled={isSaving}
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
            </div>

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
                  <Check className="size-4 text-brand" aria-hidden="true" />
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
                  content,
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
                  >
                    <MoreHorizontal className="size-4" aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-44">
                {doc.status !== "draft" && (
                  <DropdownMenuItem onClick={() => void onToggleArchive(doc)}>
                    {doc.status === "archived" ? (
                      <ArchiveRestore className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Archive className="size-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {doc.status === "archived"
                        ? t(($) => $.editor.restore)
                        : t(($) => $.editor.archive)}
                    </span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => onDeleteRequest(doc)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.editor.delete)}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>

      {/* Row 2: Metadata Strip */}
      {doc && (
        <div className="shrink-0 border-b border-border bg-surface px-5 py-2 sm:px-10">
          <div className="mx-auto flex w-full max-w-[72ch] flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-caption text-muted-foreground">
              <span className="text-micro font-semibold tracking-wider uppercase">
                {t(($) => $.workspace.format_markdown)}
              </span>
              {doc.updated_at && (
                <span className="tabular-nums">
                  {t(($) => $.editor.meta_updated, {
                    time: formatDate(doc.updated_at),
                  })}
                </span>
              )}
              <span className="rounded-full bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground">
                {sourceLabel(doc.source_type)}
              </span>
              {doc.folder_id && folderNameById.get(doc.folder_id) && (
                <span className="hidden items-center gap-1 text-caption text-muted-foreground sm:inline-flex">
                  <Folder className="size-3 text-faint-foreground" aria-hidden="true" />
                  <span>{folderNameById.get(doc.folder_id)}</span>
                </span>
              )}
            </div>

            {tags.length > 0 && mode === "preview" && (
              <div className="flex flex-wrap items-center gap-1.5">
                {tags.map((tag) => (
                  <Badge
                    key={tag}
                    variant="secondary"
                    className="text-micro font-normal"
                  >
                    #{tag}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Document Body Canvas */}
      <div
        className="flex-1 overflow-y-auto px-5 py-8 pb-chat-launcher sm:px-10"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void handleManualSave();
          }
        }}
      >
        {detailLoading && !doc ? (
          <div className="mx-auto w-full max-w-[72ch] space-y-4" role="status">
            <Skeleton className="h-8 w-2/3 rounded-lg" />
            <Skeleton className="h-5 w-full rounded-md" />
            <Skeleton className="h-48 w-full rounded-xl" />
          </div>
        ) : detailError && !doc ? (
          <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-surface-border bg-page-canvas p-6 text-center">
            <p className="text-body text-muted-foreground">
              {t(($) => $.errors.load_failed)}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRetryDetail}
            >
              {t(($) => $.errors.retry)}
            </Button>
          </div>
        ) : doc ? (
          mode === "preview" ? (
            <article className="mx-auto w-full max-w-[72ch] space-y-5">
              {summary.trim() && (
                <div className="rounded-lg border border-border bg-page-canvas px-3.5 py-2.5 text-label text-muted-foreground">
                  {summary}
                </div>
              )}
              <h1 className="text-display-sm font-semibold tracking-tight text-foreground">
                {title || t(($) => $.list.untitled)}
              </h1>
              {content.trim() ? (
                <div className="min-h-64">
                  <RichContent content={content} />
                </div>
              ) : (
                <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-surface-border bg-page-canvas/60 px-5 py-6">
                  <p className="text-label text-muted-foreground">
                    {t(($) => $.workspace.empty_content_hint)}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setMode("edit")}
                  >
                    <Pencil className="size-3.5" aria-hidden="true" />
                    <span>{t(($) => $.workspace.start_editing)}</span>
                  </Button>
                </div>
              )}
            </article>
          ) : (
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

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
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
                        <X className="size-3" aria-hidden="true" />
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

                <Select
                  items={folderSelectItems}
                  value={folderId}
                  onValueChange={(value) =>
                    setFolderId(value ?? UNFILED_SELECT_VALUE)
                  }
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
              </div>

              <Textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={t(($) => $.editor.content_placeholder)}
                aria-label={t(($) => $.distill.content_label)}
                className="min-h-[420px] resize-y rounded-xl border-surface-border bg-page-canvas/50 p-4 font-mono text-label leading-relaxed"
              />
            </div>
          )
        ) : null}
      </div>
    </>
  );
}
