"use client";

import { useState } from "react";
import {
  Archive,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Hash,
  Inbox,
  MoreHorizontal,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { KnowledgeTab } from "@multica/core/paths";
import type {
  KnowledgeCounts,
  KnowledgeFolder,
  KnowledgeTagCount,
} from "@multica/core/types";
import {
  useCreateKnowledgeFolder,
  useDeleteKnowledgeFolder,
  useKnowledgeViewStore,
  useUpdateKnowledgeFolder,
} from "@multica/core/knowledge";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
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
import { useT } from "../i18n";
import {
  MAX_KNOWLEDGE_FOLDER_DEPTH,
  type KnowledgeFolderTreeNode,
} from "./folder-tree";

export interface KnowledgeFolderRailProps {
  activeTab: KnowledgeTab;
  activeFolderId: string | null;
  activeTag: string | null;
  counts: KnowledgeCounts;
  folderTree: KnowledgeFolderTreeNode[];
  tags: KnowledgeTagCount[];
  onSelectTab: (tab: KnowledgeTab) => void;
  onSelectFolder: (folderId: string | null) => void;
  onSelectTag: (tag: string | null) => void;
  onCloseMobileSheet?: () => void;
}

type FolderModalState =
  | { mode: "create"; parentId: string | null; parentName?: string }
  | { mode: "rename"; folder: KnowledgeFolder }
  | null;

export function KnowledgeFolderRail({
  activeTab,
  activeFolderId,
  activeTag,
  counts,
  folderTree,
  tags,
  onSelectTab,
  onSelectFolder,
  onSelectTag,
  onCloseMobileSheet,
}: KnowledgeFolderRailProps) {
  const { t } = useT("knowledge");
  const collapsedFolders = useKnowledgeViewStore((s) => s.collapsedFolders);
  const toggleFolderCollapsed = useKnowledgeViewStore(
    (s) => s.toggleFolderCollapsed,
  );
  const setFolderExpanded = useKnowledgeViewStore((s) => s.setFolderExpanded);

  const createFolder = useCreateKnowledgeFolder();
  const updateFolder = useUpdateKnowledgeFolder();
  const deleteFolder = useDeleteKnowledgeFolder();

  const [folderModal, setFolderModal] = useState<FolderModalState>(null);
  const [folderNameInput, setFolderNameInput] = useState("");
  const [deletingFolder, setDeletingFolder] = useState<KnowledgeFolder | null>(
    null,
  );

  const openCreateModal = (parentId: string | null, parentName?: string) => {
    setFolderNameInput("");
    setFolderModal({ mode: "create", parentId, parentName });
  };

  const openRenameModal = (folder: KnowledgeFolder) => {
    setFolderNameInput(folder.name);
    setFolderModal({ mode: "rename", folder });
  };

  const handleSubmitFolderModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderNameInput.trim();
    if (!trimmed || !folderModal) return;

    try {
      if (folderModal.mode === "create") {
        await createFolder.mutateAsync({
          parent_id: folderModal.parentId,
          name: trimmed,
        });
        if (folderModal.parentId) {
          setFolderExpanded(folderModal.parentId);
        }
        toast.success(t(($) => $.folder_dialog.created_toast));
      } else {
        await updateFolder.mutateAsync({
          id: folderModal.folder.id,
          input: { name: trimmed },
        });
        toast.success(t(($) => $.folder_dialog.renamed_toast));
      }
      setFolderModal(null);
    } catch {
      toast.error(t(($) => $.errors.folder_failed));
    }
  };

  const handleConfirmDeleteFolder = async () => {
    if (!deletingFolder) return;
    try {
      await deleteFolder.mutateAsync(deletingFolder.id);
      if (activeFolderId === deletingFolder.id) {
        onSelectFolder(null);
      }
      toast.success(t(($) => $.folder_dialog.deleted_toast));
      setDeletingFolder(null);
    } catch {
      toast.error(t(($) => $.errors.folder_failed));
    }
  };

  const renderFolderNode = (node: KnowledgeFolderTreeNode) => {
    const { folder, depth, children } = node;
    const isCollapsed = Boolean(collapsedFolders[folder.id]);
    const isSelected = activeTab === "all" && activeFolderId === folder.id;
    const hasChildren = children.length > 0;
    const canNest = depth < MAX_KNOWLEDGE_FOLDER_DEPTH;

    return (
      <div key={folder.id}>
        <div
          className={cn(
            "group flex min-h-8 items-center rounded-md pr-1 text-label transition-colors",
            isSelected
              ? "bg-surface-selected font-medium text-surface-selected-foreground"
              : "text-foreground hover:bg-surface-hover",
          )}
          style={{ paddingLeft: `${(depth - 1) * 12 + 6}px` }}
        >
          <button
            type="button"
            onClick={() => hasChildren && toggleFolderCollapsed(folder.id)}
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground",
              hasChildren
                ? "hover:text-foreground"
                : "pointer-events-none opacity-0",
            )}
            aria-label={
              isCollapsed
                ? t(($) => $.nav.expand_folder, { name: folder.name })
                : t(($) => $.nav.collapse_folder, { name: folder.name })
            }
            tabIndex={hasChildren ? 0 : -1}
          >
            {isCollapsed ? (
              <ChevronRight className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectFolder(folder.id);
              onCloseMobileSheet?.();
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
          >
            {isSelected ? (
              <FolderOpen
                className="size-3.5 shrink-0 text-brand"
                aria-hidden="true"
              />
            ) : (
              <Folder
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            )}
            <span className="truncate">{folder.name}</span>
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
                  aria-label={t(($) => $.nav.folder_actions, {
                    name: folder.name,
                  })}
                />
              }
            >
              <MoreHorizontal className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canNest && (
                <DropdownMenuItem
                  onClick={() => openCreateModal(folder.id, folder.name)}
                >
                  <FolderPlus className="size-3.5" aria-hidden="true" />
                  <span>{t(($) => $.nav.new_subfolder)}</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => openRenameModal(folder)}>
                <Pencil className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.nav.rename_folder)}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setDeletingFolder(folder)}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.nav.delete_folder)}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {hasChildren && !isCollapsed && (
          <div className="mt-0.5 space-y-0.5">
            {children.map(renderFolderNode)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-app-shell">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <BookOpen className="size-4 shrink-0 text-brand" aria-hidden="true" />
          <h1 className="truncate text-title-sm font-semibold text-foreground">
            {t(($) => $.page.title)}
          </h1>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => openCreateModal(null)}
          aria-label={t(($) => $.nav.new_folder)}
          title={t(($) => $.nav.new_folder)}
        >
          <FolderPlus className="size-4" />
        </Button>
      </div>

      <nav
        aria-label={t(($) => $.page.title)}
        className="flex-1 space-y-5 overflow-y-auto px-2 py-3 pb-chat-launcher"
      >
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onSelectTab("all");
              onCloseMobileSheet?.();
            }}
            className={cn(
              "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-label transition-colors max-lg:min-h-11",
              activeTab === "all" && !activeFolderId && !activeTag
                ? "bg-surface-selected font-medium text-surface-selected-foreground"
                : "text-foreground hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-2">
              <BookOpen
                className={cn(
                  "size-3.5 shrink-0",
                  activeTab === "all" && !activeFolderId && !activeTag
                    ? "text-brand"
                    : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span>{t(($) => $.nav.all_notes)}</span>
            </span>
            <span className="text-micro text-muted-foreground tabular-nums">
              {counts.active}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectTab("drafts");
              onCloseMobileSheet?.();
            }}
            className={cn(
              "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-label transition-colors max-lg:min-h-11",
              activeTab === "drafts"
                ? "bg-surface-selected font-medium text-surface-selected-foreground"
                : "text-foreground hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-2">
              <Sparkles
                className={cn(
                  "size-3.5 shrink-0",
                  activeTab === "drafts"
                    ? "text-brand"
                    : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span>{t(($) => $.nav.drafts)}</span>
            </span>
            {counts.draft > 0 ? (
              <span className="rounded-full bg-brand/12 px-1.5 py-0.5 text-micro font-medium text-brand tabular-nums dark:bg-brand/20">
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
            onClick={() => {
              onSelectTab("archived");
              onCloseMobileSheet?.();
            }}
            className={cn(
              "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-label transition-colors max-lg:min-h-11",
              activeTab === "archived"
                ? "bg-surface-selected font-medium text-surface-selected-foreground"
                : "text-foreground hover:bg-surface-hover",
            )}
          >
            <span className="flex items-center gap-2">
              <Archive
                className={cn(
                  "size-3.5 shrink-0",
                  activeTab === "archived"
                    ? "text-brand"
                    : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span>{t(($) => $.nav.archived)}</span>
            </span>
            <span className="text-micro text-muted-foreground tabular-nums">
              {counts.archived}
            </span>
          </button>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between px-2">
            <span className="text-micro font-medium tracking-wide text-muted-foreground uppercase">
              {t(($) => $.nav.folders)}
            </span>
            <button
              type="button"
              onClick={() => openCreateModal(null)}
              className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
              aria-label={t(($) => $.nav.new_folder)}
            >
              <FolderPlus className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => {
                onSelectFolder("unfiled");
                onCloseMobileSheet?.();
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-label transition-colors max-lg:min-h-11",
                activeTab === "all" && activeFolderId === "unfiled"
                  ? "bg-surface-selected font-medium text-surface-selected-foreground"
                  : "text-foreground hover:bg-surface-hover",
              )}
            >
              <Inbox
                className={cn(
                  "size-3.5 shrink-0",
                  activeTab === "all" && activeFolderId === "unfiled"
                    ? "text-brand"
                    : "text-muted-foreground",
                )}
                aria-hidden="true"
              />
              <span className="truncate">{t(($) => $.nav.unfiled)}</span>
            </button>

            {folderTree.length > 0 ? (
              folderTree.map(renderFolderNode)
            ) : (
              <p className="px-2.5 py-1 text-caption text-muted-foreground">
                {t(($) => $.nav.no_folders)}
              </p>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-2">
            <span className="text-micro font-medium tracking-wide text-muted-foreground uppercase">
              {t(($) => $.nav.tags)}
            </span>
            {activeTag && (
              <button
                type="button"
                onClick={() => onSelectTag(null)}
                className="rounded p-0.5 text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                aria-label={t(($) => $.nav.clear_tag_filter)}
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>

          {tags.length > 0 ? (
            <div className="space-y-0.5">
              {tags.map((item) => {
                const selected = activeTag === item.tag;
                return (
                  <button
                    key={item.tag}
                    type="button"
                    onClick={() => {
                      onSelectTag(selected ? null : item.tag);
                      onCloseMobileSheet?.();
                    }}
                    className={cn(
                      "flex w-full items-center justify-between rounded-md px-2.5 py-1 text-label transition-colors max-lg:min-h-11",
                      selected
                        ? "bg-brand/10 font-medium text-brand dark:bg-brand/18"
                        : "text-foreground hover:bg-surface-hover",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Hash
                        className={cn(
                          "size-3 shrink-0",
                          selected ? "text-brand" : "text-muted-foreground",
                        )}
                        aria-hidden="true"
                      />
                      <span className="truncate">{item.tag}</span>
                    </span>
                    <span className="text-micro text-muted-foreground tabular-nums">
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="px-2.5 py-1 text-caption text-muted-foreground">
              {t(($) => $.nav.no_tags)}
            </p>
          )}
        </div>
      </nav>

      <Dialog
        open={folderModal !== null}
        onOpenChange={(open) => {
          if (!open) setFolderModal(null);
        }}
      >
        <DialogContent
          className="sm:max-w-sm"
          showMaximizeButton={false}
          closeLabel={t(($) => $.folder_dialog.cancel)}
        >
          <form onSubmit={handleSubmitFolderModal} className="space-y-4">
            <DialogHeader>
              <DialogTitle>
                {folderModal?.mode === "rename"
                  ? t(($) => $.folder_dialog.rename_title)
                  : folderModal?.parentName
                    ? t(($) => $.folder_dialog.create_sub_title, {
                        parent: folderModal.parentName,
                      })
                    : t(($) => $.folder_dialog.create_title)}
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-1.5">
                <label
                  htmlFor="kb-folder-name"
                  className="text-label font-medium text-foreground"
                >
                  {t(($) => $.folder_dialog.name_label)}
                </label>
                <Input
                  id="kb-folder-name"
                  autoFocus
                  value={folderNameInput}
                  onChange={(e) => setFolderNameInput(e.target.value)}
                  placeholder={t(($) => $.folder_dialog.name_placeholder)}
                />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setFolderModal(null)}
              >
                {t(($) => $.folder_dialog.cancel)}
              </Button>
              <Button
                type="submit"
                variant="default"
                disabled={
                  !folderNameInput.trim() ||
                  createFolder.isPending ||
                  updateFolder.isPending
                }
              >
                {folderModal?.mode === "rename"
                  ? t(($) => $.folder_dialog.rename_submit)
                  : t(($) => $.folder_dialog.create_submit)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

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
    </div>
  );
}
