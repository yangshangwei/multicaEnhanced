"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  Archive,
  BookOpen,
  ChevronRight,
  Copy,
  Download,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Hash,
  Inbox,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { KnowledgeTab } from "@multica/core/paths";
import type {
  KnowledgeCounts,
  KnowledgeDocument,
  KnowledgeDocumentKind,
  KnowledgeFolder,
  KnowledgeScopeFilter,
  KnowledgeTagCount,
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
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@multica/ui/components/ui/sheet";
import { useT } from "../i18n";
import {
  MAX_KNOWLEDGE_FOLDER_DEPTH,
  matchesKnowledgeQuery,
  type KnowledgeFolderTreeNode,
} from "./folder-tree";
import {
  KnowledgeKindIcon,
  knowledgeKindToneClasses,
} from "./knowledge-property-pickers";
import { sanitizeMentionLabel } from "./use-knowledge-doc-draft";

const RESIZE_KEYBOARD_STEP = 16;
const KNOWLEDGE_DOC_DRAG_MIME = "application/x-multica-knowledge-doc";
const UNFILED_DROP_TARGET = "__unfiled__";

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let idx = lowerText.indexOf(lowerNeedle, cursor);
  if (idx === -1) return <>{text}</>;
  let key = 0;
  while (idx !== -1) {
    if (idx > cursor) {
      parts.push(text.slice(cursor, idx));
    }
    parts.push(
      <mark
        key={key++}
        className="rounded-xs bg-[var(--find-match)] px-0.5 text-[var(--find-match-foreground)]"
      >
        {text.slice(idx, idx + needle.length)}
      </mark>,
    );
    cursor = idx + needle.length;
    idx = lowerText.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return <>{parts}</>;
}

export interface KnowledgeSidebarProps {
  folderTree: readonly KnowledgeFolderTreeNode[];
  allActiveDocs: readonly KnowledgeDocument[];
  serverMatchedDocIds?: ReadonlySet<string>;
  counts: KnowledgeCounts;
  unfiledCount?: number;
  tags: readonly KnowledgeTagCount[];
  isLoading: boolean;
  activeTab: KnowledgeTab;
  activeKind: KnowledgeDocumentKind | null;
  activeScope: KnowledgeScopeFilter;
  activeFolderId: string | null;
  activeTag: string | null;
  selectedDocId: string | null;
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  onSelectTab: (tab: KnowledgeTab) => void;
  onSelectKind: (kind: KnowledgeDocumentKind | null) => void;
  onSelectScope: (scope: KnowledgeScopeFilter) => void;
  onSelectFolder: (folderId: string | null) => void;
  onSelectTag: (tag: string | null) => void;
  onSelectDoc: (doc: KnowledgeDocument) => void;
  onCreateNote: (folderId: string | null) => void;
  onCreateFolder: (parentId: string | null, parentName?: string) => void;
  onEditFolder: (folder: KnowledgeFolder) => void;
  onDeleteFolder: (folder: KnowledgeFolder) => void;
  onDeleteDoc: (doc: KnowledgeDocument) => void;
  onExportDoc: (
    doc: Pick<KnowledgeDocument, "title" | "summary" | "tags" | "content"> & {
      id?: string;
    },
  ) => void;
  onTriggerImportMarkdown: (folderId: string | null) => void;
  onDropMarkdownFiles: (files: File[], folderId: string | null) => void;
  onMoveDoc?: (docId: string, targetFolderId: string | null) => void;
  onOpenDistillationJobs: () => void;
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
}

export function KnowledgeSidebar({
  folderTree,
  allActiveDocs,
  serverMatchedDocIds,
  counts,
  unfiledCount,
  tags,
  isLoading,
  activeTab,
  activeKind,
  activeScope,
  activeFolderId,
  activeTag,
  selectedDocId,
  searchInput,
  onSearchInputChange,
  onSelectTab,
  onSelectKind,
  onSelectScope,
  onSelectFolder,
  onSelectTag,
  onSelectDoc,
  onCreateNote,
  onCreateFolder,
  onEditFolder,
  onDeleteFolder,
  onDeleteDoc,
  onExportDoc,
  onTriggerImportMarkdown,
  onDropMarkdownFiles,
  onMoveDoc,
  onOpenDistillationJobs,
  mobileOpen,
  onMobileOpenChange,
}: KnowledgeSidebarProps) {
  const { t } = useT("knowledge");
  const sidebarWidth = useKnowledgeViewStore((s) => s.treeSidebarWidth);
  const setSidebarWidth = useKnowledgeViewStore((s) => s.setTreeSidebarWidth);
  const resetSidebarWidth = useKnowledgeViewStore(
    (s) => s.resetTreeSidebarWidth,
  );
  const sidebarCollapsed = useKnowledgeViewStore((s) => s.treeSidebarCollapsed);
  const collapsedFolders = useKnowledgeViewStore((s) => s.collapsedFolders);
  const toggleFolderCollapsed = useKnowledgeViewStore(
    (s) => s.toggleFolderCollapsed,
  );

  const [tagsExpanded, setTagsExpanded] = useState(true);
  const [dragTargetFolderId, setDragTargetFolderId] = useState<string | null>(
    null,
  );
  const [draggingDocId, setDraggingDocId] = useState<string | null>(null);
  const [isRootDragOver, setIsRootDragOver] = useState(false);
  const [isDraggingResize, setIsDraggingResize] = useState(false);

  const treeContainerRef = useRef<HTMLDivElement | null>(null);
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

  const query = searchInput.trim();

  // Index active docs by folder and filter visible branches when searching.
  const { docsByFolder, visibleFolderIds } = useMemo(() => {
    const byFolder = new Map<string, KnowledgeDocument[]>();
    for (const doc of allActiveDocs) {
      if (!doc.folder_id) continue;
      if (
        !query ||
        matchesKnowledgeQuery(doc, query) ||
        Boolean(serverMatchedDocIds?.has(doc.id))
      ) {
        const list = byFolder.get(doc.folder_id) ?? [];
        list.push(doc);
        byFolder.set(doc.folder_id, list);
      }
    }

    const visible = new Set<string>();
    const walk = (node: KnowledgeFolderTreeNode): boolean => {
      const directDocs = byFolder.get(node.folder.id) ?? [];
      let childVisible = false;
      for (const child of node.children) {
        if (walk(child)) childVisible = true;
      }
      const nameHit =
        !query ||
        node.folder.name.toLowerCase().includes(query.toLowerCase());
      const ok = !query || nameHit || directDocs.length > 0 || childVisible;
      if (ok) visible.add(node.folder.id);
      return ok;
    };
    for (const root of folderTree) {
      walk(root);
    }

    return { docsByFolder: byFolder, visibleFolderIds: visible };
  }, [allActiveDocs, folderTree, query, serverMatchedDocIds]);

  const handleStartResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      resizeCleanupRef.current?.();
      resizeStateRef.current = { startX: e.clientX, startWidth: sidebarWidth };
      setIsDraggingResize(true);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const handleMove = (ev: PointerEvent) => {
        const state = resizeStateRef.current;
        if (!state) return;
        setSidebarWidth(state.startWidth + (ev.clientX - state.startX));
      };
      const cleanup = () => {
        resizeStateRef.current = null;
        setIsDraggingResize(false);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        resizeCleanupRef.current = null;
      };
      resizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [setSidebarWidth, sidebarWidth],
  );

  const handleResizeKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setSidebarWidth(sidebarWidth - RESIZE_KEYBOARD_STEP);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setSidebarWidth(sidebarWidth + RESIZE_KEYBOARD_STEP);
      } else if (e.key === "Home") {
        e.preventDefault();
        setSidebarWidth(KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH);
      } else if (e.key === "End") {
        e.preventDefault();
        setSidebarWidth(KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH);
      }
    },
    [setSidebarWidth, sidebarWidth],
  );

  const handleCopyDocMention = useCallback(
    async (doc: KnowledgeDocument) => {
      const label = sanitizeMentionLabel(doc.title);
      const ok = await copyText(`[@${label}](mention://knowledge/${doc.id})`);
      if (ok) {
        toast.success(t(($) => $.editor.reference_copied));
      }
    },
    [t],
  );

  const handleTreeKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (
        e.key !== "ArrowDown" &&
        e.key !== "ArrowUp" &&
        e.key !== "Home" &&
        e.key !== "End"
      ) {
        return;
      }
      const container = treeContainerRef.current;
      if (!container) return;
      const items = Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          'button[data-kb-tree-item="true"]',
        ),
      );
      if (items.length === 0) return;
      const currentIdx = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      if (currentIdx === -1) return;
      e.preventDefault();
      let nextIdx = currentIdx;
      if (e.key === "ArrowDown") {
        nextIdx = Math.min(items.length - 1, currentIdx + 1);
      } else if (e.key === "ArrowUp") {
        nextIdx = Math.max(0, currentIdx - 1);
      } else if (e.key === "Home") {
        nextIdx = 0;
      } else if (e.key === "End") {
        nextIdx = items.length - 1;
      }
      items[nextIdx]?.focus();
    },
    [],
  );

  const hasDraggedDoc = useCallback(
    (e: DragEvent): boolean =>
      Boolean(
        draggingDocId ||
          e.dataTransfer?.types?.includes(KNOWLEDGE_DOC_DRAG_MIME),
      ),
    [draggingDocId],
  );

  const readDraggedDocId = useCallback(
    (e: DragEvent): string => {
      const fromTransfer = e.dataTransfer?.getData(KNOWLEDGE_DOC_DRAG_MIME);
      return (fromTransfer || draggingDocId || "").trim();
    },
    [draggingDocId],
  );

  const extractDroppedMarkdownFiles = (e: DragEvent): File[] => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    return files.filter((file) => {
      const lower = file.name.toLowerCase();
      return (
        lower.endsWith(".md") ||
        lower.endsWith(".markdown") ||
        file.type === "text/markdown" ||
        file.type === "text/plain"
      );
    });
  };

  const renderFolderNode = (node: KnowledgeFolderTreeNode) => {
    const { folder, children, depth } = node;
    if (query && !visibleFolderIds.has(folder.id)) {
      return null;
    }

    const directDocs = docsByFolder.get(folder.id) ?? [];
    const visibleChildren = query
      ? children.filter((child) => visibleFolderIds.has(child.folder.id))
      : children;
    const isExpanded = query ? true : !collapsedFolders[folder.id];
    const isFolderActive =
      activeTab === "all" &&
      activeFolderId === folder.id &&
      !selectedDocId &&
      !activeTag;
    const canAddSubfolder = depth < MAX_KNOWLEDGE_FOLDER_DEPTH;
    const isDropTarget = dragTargetFolderId === folder.id;

    return (
      <div key={folder.id} className="select-none">
        <div
          onDragOver={(e) => {
            if (hasDraggedDoc(e) && onMoveDoc) {
              e.preventDefault();
              e.stopPropagation();
              if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
              setDragTargetFolderId(folder.id);
              setIsRootDragOver(false);
              return;
            }
            if (e.dataTransfer?.types?.includes("Files")) {
              e.preventDefault();
              e.stopPropagation();
              setDragTargetFolderId(folder.id);
              setIsRootDragOver(false);
            }
          }}
          onDragLeave={(e) => {
            e.stopPropagation();
            if (dragTargetFolderId === folder.id) {
              setDragTargetFolderId(null);
            }
          }}
          onDrop={(e) => {
            const movedDocId = readDraggedDocId(e);
            if (movedDocId && onMoveDoc) {
              e.preventDefault();
              e.stopPropagation();
              setDragTargetFolderId(null);
              setDraggingDocId(null);
              setIsRootDragOver(false);
              const currentDoc = allActiveDocs.find((d) => d.id === movedDocId);
              if (!currentDoc || currentDoc.folder_id !== folder.id) {
                onMoveDoc(movedDocId, folder.id);
              }
              return;
            }
            const mdFiles = extractDroppedMarkdownFiles(e);
            if (mdFiles.length === 0) return;
            e.preventDefault();
            e.stopPropagation();
            setDragTargetFolderId(null);
            setIsRootDragOver(false);
            onDropMarkdownFiles(mdFiles, folder.id);
          }}
          className={cn(
            "group flex h-8 items-center gap-1 rounded-md pr-1 text-label transition-colors",
            isDropTarget
              ? "bg-brand/10 ring-1 ring-brand"
              : isFolderActive
                ? "bg-surface-selected font-medium text-foreground"
                : "text-foreground hover:bg-surface-hover",
          )}
          style={{ paddingLeft: `${8 + (depth - 1) * 14}px` }}
        >
          <button
            type="button"
            aria-label={
              isExpanded
                ? t(($) => $.nav.collapse_folder, { name: folder.name })
                : t(($) => $.nav.expand_folder, { name: folder.name })
            }
            onClick={(e) => {
              e.stopPropagation();
              if (!query) toggleFolderCollapsed(folder.id);
            }}
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-faint-foreground hover:text-foreground"
          >
            <ChevronRight
              className={cn(
                "size-3.5 transition-transform duration-150",
                isExpanded && "rotate-90",
              )}
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            data-kb-tree-item="true"
            aria-expanded={isExpanded}
            onClick={() => {
              onSelectFolder(folder.id);
              onMobileOpenChange(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" && !isExpanded && !query) {
                e.preventDefault();
                toggleFolderCollapsed(folder.id);
              } else if (e.key === "ArrowLeft" && isExpanded && !query) {
                e.preventDefault();
                toggleFolderCollapsed(folder.id);
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {isExpanded ? (
              <FolderOpen
                className={cn(
                  "size-3.5 shrink-0",
                  isFolderActive ? "text-brand" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
            ) : (
              <Folder
                className={cn(
                  "size-3.5 shrink-0",
                  isFolderActive ? "text-brand" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
            )}
            <span className="truncate font-medium">
              <HighlightMatch text={folder.name} query={query} />
            </span>
          </button>

          {folder.document_count > 0 && (
            <span className="px-1 text-micro text-muted-foreground tabular-nums group-hover:hidden group-focus-within:hidden pointer-coarse:hidden [@media(hover:none)]:hidden">
              {folder.document_count}
            </span>
          )}

          <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex pointer-coarse:flex [@media(hover:none)]:flex">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={(e) => {
                e.stopPropagation();
                onCreateNote(folder.id);
                onMobileOpenChange(false);
              }}
              aria-label={t(($) => $.workspace.add_note_in_folder, {
                name: folder.name,
              })}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={(e) => e.stopPropagation()}
                    aria-label={t(($) => $.card.actions_label, {
                      name: folder.name,
                    })}
                    className="size-6 text-muted-foreground hover:text-foreground"
                  />
                }
              >
                <MoreHorizontal className="size-3.5" aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  onClick={() => {
                    onCreateNote(folder.id);
                    onMobileOpenChange(false);
                  }}
                >
                  <FilePlus2 className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.workspace.add_note)}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => onTriggerImportMarkdown(folder.id)}
                >
                  <Upload className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.workspace.add_import)}</span>
                </DropdownMenuItem>
                {canAddSubfolder && (
                  <DropdownMenuItem
                    onClick={() => onCreateFolder(folder.id, folder.name)}
                  >
                    <FolderPlus className="size-3.5" aria-hidden="true" />
                    <span>{t(($) => $.workspace.add_subfolder)}</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onEditFolder(folder)}>
                  <Pencil className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.card.rename)}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => onDeleteFolder(folder)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.card.delete)}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {isExpanded && (directDocs.length > 0 || visibleChildren.length > 0) && (
          <div className="space-y-0.5 pt-0.5">
            {directDocs.map((doc) => {
              const isSelected = selectedDocId === doc.id;
              const isDragging = draggingDocId === doc.id;
              const docTitle = doc.title || t(($) => $.list.untitled);
              return (
                <div
                  key={doc.id}
                  draggable={Boolean(onMoveDoc)}
                  onDragStart={(e) => {
                    if (!onMoveDoc) return;
                    e.stopPropagation();
                    setDraggingDocId(doc.id);
                    e.dataTransfer?.setData(KNOWLEDGE_DOC_DRAG_MIME, doc.id);
                    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    setDraggingDocId(null);
                    setDragTargetFolderId(null);
                  }}
                  className={cn(
                    "group flex h-8 items-center gap-1 rounded-md pr-1 text-label transition-colors",
                    isDragging && "opacity-50",
                    isSelected
                      ? "bg-surface-selected font-semibold text-foreground"
                      : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                  )}
                  style={{ paddingLeft: `${26 + (depth - 1) * 14}px` }}
                >
                  <button
                    type="button"
                    data-kb-tree-item="true"
                    aria-current={isSelected ? "page" : undefined}
                    onClick={() => {
                      onSelectDoc(doc);
                      onMobileOpenChange(false);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <FileText
                      className={cn(
                        "size-3.5 shrink-0",
                        isSelected ? "text-brand" : "text-faint-foreground",
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      <HighlightMatch text={docTitle} query={query} />
                    </span>
                  </button>

                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={(e) => e.stopPropagation()}
                          aria-label={t(($) => $.card.actions_label, {
                            name: docTitle,
                          })}
                          className="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100 pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100"
                        />
                      }
                    >
                      <MoreHorizontal className="size-3.5" aria-hidden="true" />
                    </DropdownMenuTrigger>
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
                        onClick={() => onDeleteDoc(doc)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>{t(($) => $.card.delete)}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            })}
            {visibleChildren.map((child) => renderFolderNode(child))}
          </div>
        )}
      </div>
    );
  };

  const isAllActive =
    activeTab === "all" && !activeFolderId && !activeTag && !selectedDocId;
  const isUnfiledActive =
    activeTab === "all" && activeFolderId === "unfiled" && !activeTag;
  const isDraftsActive = activeTab === "drafts";
  const isArchivedActive = activeTab === "archived";
  const resolvedUnfiledCount =
    unfiledCount ??
    Math.max(
      0,
      counts.active -
        folderTree.reduce((sum, node) => sum + node.folder.document_count, 0),
    );

  const sidebarContent = (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col bg-app-shell/65",
        isRootDragOver && "ring-2 ring-inset ring-brand",
      )}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          setIsRootDragOver(true);
        }
      }}
      onDragLeave={() => setIsRootDragOver(false)}
      onDrop={(e) => {
        const mdFiles = extractDroppedMarkdownFiles(e);
        if (mdFiles.length === 0) return;
        e.preventDefault();
        setIsRootDragOver(false);
        setDragTargetFolderId(null);
        const targetFolder =
          activeFolderId && activeFolderId !== "unfiled"
            ? activeFolderId
            : null;
        onDropMarkdownFiles(mdFiles, targetFolder);
      }}
    >
      {/* Top 48px Search + Quick Add Header (aligned with right-pane header) */}
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={searchInput}
            onChange={(e) => onSearchInputChange(e.target.value)}
            placeholder={t(($) => $.toolbar.search_placeholder)}
            aria-label={t(($) => $.toolbar.search_placeholder)}
            className="h-8 bg-surface pr-7 pl-8 text-label shadow-none"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => onSearchInputChange("")}
              aria-label={t(($) => $.workspace.search_clear)}
              className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label={t(($) => $.workspace.add_knowledge)}
                title={t(($) => $.workspace.add_knowledge)}
                className="size-8 shrink-0 bg-surface"
              />
            }
          >
            <Plus className="size-4" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem
              onClick={() => {
                const target =
                  activeFolderId && activeFolderId !== "unfiled"
                    ? activeFolderId
                    : null;
                onCreateNote(target);
                onMobileOpenChange(false);
              }}
            >
              <FilePlus2 className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.workspace.add_note)}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                const target =
                  activeFolderId && activeFolderId !== "unfiled"
                    ? activeFolderId
                    : null;
                onTriggerImportMarkdown(target);
              }}
            >
              <Upload className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.workspace.add_import)}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onCreateFolder(null)}>
              <FolderPlus className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.nav.new_folder)}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Scrollable Smart Views + Folder Tree + Tags */}
      <div
        ref={treeContainerRef}
        onKeyDown={handleTreeKeyDown}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-2.5"
      >
        {/* Smart Views */}
        <div className="space-y-0.5">
          <div className="px-2 pb-1 text-micro font-medium text-muted-foreground">
            {t(($) => $.workspace.views_heading)}
          </div>
          <button
            type="button"
            data-kb-tree-item="true"
            onClick={() => {
              onSelectTab("all");
              onMobileOpenChange(false);
            }}
            className={cn(
              "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-label transition-colors",
              isAllActive
                ? "bg-surface-selected font-semibold text-foreground"
                : "text-foreground hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-2 truncate">
              <BookOpen
                className={cn(
                  "size-3.5 shrink-0",
                  isAllActive ? "text-brand" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span className="truncate">{t(($) => $.nav.all_notes)}</span>
            </span>
            <span className="text-micro text-muted-foreground tabular-nums">
              {counts.active}
            </span>
          </button>

          <button
            type="button"
            data-kb-tree-item="true"
            onClick={() => {
              onSelectTab("drafts");
              onMobileOpenChange(false);
            }}
            className={cn(
              "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-label transition-colors",
              isDraftsActive
                ? "bg-surface-selected font-semibold text-foreground"
                : "text-foreground hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-2 truncate">
              <Sparkles
                className={cn(
                  "size-3.5 shrink-0",
                  isDraftsActive || counts.draft > 0
                    ? "text-brand"
                    : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span className="truncate">{t(($) => $.nav.drafts)}</span>
            </span>
            {counts.draft > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1.5 text-micro font-semibold text-brand-foreground tabular-nums">
                {counts.draft}
              </span>
            ) : (
              <span className="text-micro text-muted-foreground tabular-nums">
                0
              </span>
            )}
          </button>

          <button
            type="button"
            data-kb-tree-item="true"
            onDragOver={(e) => {
              if (!hasDraggedDoc(e) || !onMoveDoc) return;
              e.preventDefault();
              e.stopPropagation();
              if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
              setDragTargetFolderId(UNFILED_DROP_TARGET);
              setIsRootDragOver(false);
            }}
            onDragLeave={(e) => {
              e.stopPropagation();
              if (dragTargetFolderId === UNFILED_DROP_TARGET) {
                setDragTargetFolderId(null);
              }
            }}
            onDrop={(e) => {
              const movedDocId = readDraggedDocId(e);
              if (!movedDocId || !onMoveDoc) return;
              e.preventDefault();
              e.stopPropagation();
              setDragTargetFolderId(null);
              setDraggingDocId(null);
              const currentDoc = allActiveDocs.find((d) => d.id === movedDocId);
              if (!currentDoc || currentDoc.folder_id !== null) {
                onMoveDoc(movedDocId, null);
              }
            }}
            onClick={() => {
              onSelectFolder("unfiled");
              onMobileOpenChange(false);
            }}
            className={cn(
              "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-label transition-colors",
              dragTargetFolderId === UNFILED_DROP_TARGET
                ? "bg-brand/10 ring-1 ring-brand"
                : isUnfiledActive
                  ? "bg-surface-selected font-semibold text-foreground"
                  : "text-foreground hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-2 truncate">
              <Inbox
                className={cn(
                  "size-3.5 shrink-0",
                  isUnfiledActive ? "text-brand" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span className="truncate">{t(($) => $.nav.unfiled)}</span>
            </span>
            <span className="text-micro text-muted-foreground tabular-nums">
              {resolvedUnfiledCount}
            </span>
          </button>

          <button
            type="button"
            data-kb-tree-item="true"
            onClick={() => {
              onSelectTab("archived");
              onMobileOpenChange(false);
            }}
            className={cn(
              "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-label transition-colors",
              isArchivedActive
                ? "bg-surface-selected font-semibold text-foreground"
                : "text-foreground hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-2 truncate">
              <Archive
                className={cn(
                  "size-3.5 shrink-0",
                  isArchivedActive ? "text-brand" : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span className="truncate">{t(($) => $.nav.archived)}</span>
            </span>
            <span className="text-micro text-muted-foreground tabular-nums">
              {counts.archived}
            </span>
          </button>

          {/* Compact Qoder-style Taxonomy (Kind) & Global Scope Filters */}
          <div
            role="group"
            aria-label={t(($) => $.kind.label)}
            className="flex flex-wrap gap-1 px-1.5 pt-1.5"
          >
            {(
              [
                { value: null, label: t(($) => $.kind.all) },
                { value: "note" as const, label: t(($) => $.kind.note) },
                { value: "card" as const, label: t(($) => $.kind.card) },
                { value: "memory" as const, label: t(($) => $.kind.memory) },
              ] as const
            ).map((opt) => {
              const selected = activeKind === opt.value;
              const selectedTone =
                opt.value !== null
                  ? knowledgeKindToneClasses(opt.value).badge
                  : "border-brand bg-brand/10 text-brand";
              return (
                <button
                  key={opt.value ?? "all"}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    onSelectKind(opt.value);
                    onMobileOpenChange(false);
                  }}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-micro font-medium transition-colors",
                    selected
                      ? selectedTone
                      : "border-border bg-surface text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.value !== null && (
                    <KnowledgeKindIcon kind={opt.value} className="size-3 shrink-0" />
                  )}
                  <span>{opt.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={activeScope === "global"}
              onClick={() => {
                onSelectScope(activeScope === "global" ? "all" : "global");
                onMobileOpenChange(false);
              }}
              className={cn(
                "inline-flex h-6 items-center rounded-md border px-2 text-micro font-medium transition-colors",
                activeScope === "global"
                  ? "border-brand bg-brand/10 text-brand"
                  : "border-border bg-surface text-muted-foreground hover:text-foreground",
              )}
            >
              {t(($) => $.scope.global)}
            </button>
          </div>
        </div>

        {/* Folder Directory Tree */}
        <div
          role="tree"
          aria-label={t(($) => $.workspace.tree_aria_label)}
          className="space-y-0.5"
        >
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-micro font-medium text-muted-foreground">
              {t(($) => $.workspace.folders_heading)}
            </span>
            <button
              type="button"
              onClick={() => onCreateFolder(null)}
              aria-label={t(($) => $.nav.new_folder)}
              title={t(($) => $.nav.new_folder)}
              className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          {isLoading ? (
            <div className="space-y-1.5 px-2 py-1">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-7 w-full rounded-md" />
              ))}
            </div>
          ) : folderTree.length === 0 ? (
            <p className="px-2 py-1.5 text-caption text-muted-foreground">
              {t(($) => $.nav.no_folders)}
            </p>
          ) : (
            folderTree.map((root) => renderFolderNode(root))
          )}
        </div>

        {/* Collapsible Tags */}
        {tags.length > 0 && (
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setTagsExpanded((v) => !v)}
              className="flex w-full items-center gap-1 px-2 text-micro font-medium text-muted-foreground hover:text-foreground"
            >
              <ChevronRight
                className={cn(
                  "size-3 transition-transform duration-150",
                  tagsExpanded && "rotate-90",
                )}
                aria-hidden="true"
              />
              <span>{t(($) => $.nav.tags)}</span>
            </button>
            {tagsExpanded && (
              <div className="flex flex-wrap gap-1 px-2 pt-0.5">
                {tags.slice(0, 24).map((item) => {
                  const selected = activeTag === item.tag;
                  return (
                    <button
                      key={item.tag}
                      type="button"
                      onClick={() => {
                        onSelectTag(selected ? null : item.tag);
                        onMobileOpenChange(false);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption transition-colors",
                        selected
                          ? "border-brand bg-brand/10 font-medium text-brand"
                          : "border-border bg-surface text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                      )}
                    >
                      <Hash className="size-2.5" aria-hidden="true" />
                      <span className="max-w-28 truncate">{item.tag}</span>
                      <span className="text-micro tabular-nums">
                        {item.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Persistent Distillation Health Status Footer */}
      <div className="shrink-0 border-t border-border px-2 py-2">
        {(() => {
          const activeJobs =
            (counts.distillation_queued ?? 0) +
            (counts.distillation_running ?? 0);
          const failedJobs = counts.distillation_failed ?? 0;
          const llmReady = counts.llm_configured === true;

          let statusDotClass = "bg-success";
          let statusText = t(($) => $.workspace.health_ready);
          if (activeJobs > 0) {
            statusDotClass = "bg-brand";
            statusText = t(($) => $.workspace.health_running, {
              count: activeJobs,
            });
          } else if (failedJobs > 0) {
            statusDotClass = "bg-destructive";
            statusText = t(($) => $.workspace.health_failed, {
              count: failedJobs,
            });
          } else if (!llmReady) {
            statusDotClass = "bg-warning";
            statusText = t(($) => $.workspace.health_unconfigured);
          }

          return (
            <button
              type="button"
              aria-label={t(($) => $.workspace.distillation_footer_label)}
              onClick={() => {
                onOpenDistillationJobs();
                onMobileOpenChange(false);
              }}
              className="flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-caption text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
            >
              <span className="flex min-w-0 items-center gap-2 truncate">
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-full", statusDotClass)}
                />
                <Activity
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="truncate tabular-nums">{statusText}</span>
              </span>
              <ChevronRight
                className="size-3.5 shrink-0 text-faint-foreground"
                aria-hidden="true"
              />
            </button>
          );
        })()}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Resizable Sidebar */}
      {!sidebarCollapsed && (
        <aside
          data-testid="knowledge-tree-sidebar"
          aria-label={t(($) => $.page.title)}
          style={{ width: `${sidebarWidth}px` }}
          className="relative hidden h-full shrink-0 border-r border-border md:flex md:flex-col"
        >
          {sidebarContent}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t(($) => $.workspace.resize_sidebar)}
            aria-valuemin={KNOWLEDGE_TREE_SIDEBAR_MIN_WIDTH}
            aria-valuemax={KNOWLEDGE_TREE_SIDEBAR_MAX_WIDTH}
            aria-valuenow={sidebarWidth}
            tabIndex={0}
            onPointerDown={handleStartResize}
            onDoubleClick={resetSidebarWidth}
            onKeyDown={handleResizeKeyDown}
            className={cn(
              "group absolute top-0 -right-1 z-20 flex h-full w-2 cursor-col-resize items-center justify-center focus-visible:outline-none",
              isDraggingResize && "bg-brand/10",
            )}
          >
            <div
              className={cn(
                "h-full w-px transition-colors group-hover:bg-brand/60 group-focus-visible:bg-brand",
                isDraggingResize && "bg-brand",
              )}
            />
          </div>
        </aside>
      )}

      {/* Mobile Sheet Drawer (focus trap, Esc, scroll lock via @multica/ui Sheet) */}
      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent
          side="left"
          showCloseButton={false}
          className="w-72 max-w-[85vw] p-0 sm:max-w-72"
        >
          <SheetTitle className="sr-only">{t(($) => $.page.title)}</SheetTitle>
          {sidebarContent}
        </SheetContent>
      </Sheet>
    </>
  );
}
