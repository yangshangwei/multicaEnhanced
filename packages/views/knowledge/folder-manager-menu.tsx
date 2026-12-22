"use client";

import { useState } from "react";
import {
  Check,
  ChevronDown,
  Folder,
  FolderOpen,
  FolderPlus,
  Inbox,
  Pencil,
  Settings2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { KnowledgeFolder } from "@multica/core/types";
import {
  useCreateKnowledgeFolder,
  useDeleteKnowledgeFolder,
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
  type FlattenedFolderOption,
  type KnowledgeFolderTreeNode,
} from "./folder-tree";

export interface KnowledgeFolderFilterMenuProps {
  activeFolderId: string | null;
  folderTree: KnowledgeFolderTreeNode[];
  flatFolders: FlattenedFolderOption[];
  onSelectFolder: (folderId: string | null) => void;
}

type FolderModalState =
  | { mode: "create"; parentId: string | null; parentName?: string }
  | { mode: "rename"; folder: KnowledgeFolder }
  | null;

/**
 * Compact folder filter dropdown paired with a lightweight management dialog
 * preserving nested folder creation, renaming, and safe deletion.
 */
export function KnowledgeFolderFilterMenu({
  activeFolderId,
  folderTree,
  flatFolders,
  onSelectFolder,
}: KnowledgeFolderFilterMenuProps) {
  const { t } = useT("knowledge");
  const createFolder = useCreateKnowledgeFolder();
  const updateFolder = useUpdateKnowledgeFolder();
  const deleteFolder = useDeleteKnowledgeFolder();

  const [manageOpen, setManageOpen] = useState(false);
  const [folderModal, setFolderModal] = useState<FolderModalState>(null);
  const [folderNameInput, setFolderNameInput] = useState("");
  const [deletingFolder, setDeletingFolder] = useState<KnowledgeFolder | null>(
    null,
  );

  const activeFolderLabel =
    activeFolderId === "unfiled"
      ? t(($) => $.nav.unfiled)
      : activeFolderId
        ? (flatFolders.find((item) => item.id === activeFolderId)?.name ??
          t(($) => $.toolbar.all_folders))
        : t(($) => $.toolbar.all_folders);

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

  const renderManagedNode = (node: KnowledgeFolderTreeNode) => {
    const { folder, depth, children } = node;
    const canNest = depth < MAX_KNOWLEDGE_FOLDER_DEPTH;

    return (
      <div key={folder.id} className="space-y-1">
        <div
          className="flex min-h-9 items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-surface-hover"
          style={{ paddingLeft: `${(depth - 1) * 14 + 8}px` }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Folder
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="truncate text-label font-medium text-foreground">
              {folder.name}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {canNest && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => openCreateModal(folder.id, folder.name)}
                aria-label={t(($) => $.nav.new_subfolder)}
                title={t(($) => $.nav.new_subfolder)}
              >
                <FolderPlus className="size-3.5" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => openRenameModal(folder)}
              aria-label={t(($) => $.nav.rename_folder)}
              title={t(($) => $.nav.rename_folder)}
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => setDeletingFolder(folder)}
              aria-label={t(($) => $.nav.delete_folder)}
              title={t(($) => $.nav.delete_folder)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </div>
        {children.map(renderManagedNode)}
      </div>
    );
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                "-ml-2 h-8 gap-1.5 px-2 text-body font-medium pointer-coarse:min-h-11",
                activeFolderId
                  ? "text-brand hover:text-brand"
                  : "text-foreground",
              )}
            >
              <span className="max-w-44 truncate">{activeFolderLabel}</span>
              <ChevronDown
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </Button>
          }
        />
        <DropdownMenuContent align="start" className="min-w-52 max-w-72">
          <DropdownMenuItem
            onClick={() => onSelectFolder(null)}
            className="justify-between pointer-coarse:min-h-11"
          >
            <span className="flex items-center gap-2">
              <FolderOpen
                className="size-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <span>{t(($) => $.toolbar.all_folders)}</span>
            </span>
            {activeFolderId === null && (
              <Check className="size-3.5 text-brand" aria-hidden="true" />
            )}
          </DropdownMenuItem>

          <DropdownMenuItem
            onClick={() => onSelectFolder("unfiled")}
            className="justify-between pointer-coarse:min-h-11"
          >
            <span className="flex items-center gap-2">
              <Inbox
                className="size-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <span>{t(($) => $.nav.unfiled)}</span>
            </span>
            {activeFolderId === "unfiled" && (
              <Check className="size-3.5 text-brand" aria-hidden="true" />
            )}
          </DropdownMenuItem>

          {flatFolders.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <div className="max-h-64 overflow-y-auto">
                {flatFolders.map((item) => {
                  const selected = activeFolderId === item.id;
                  return (
                    <DropdownMenuItem
                      key={item.id}
                      onClick={() => onSelectFolder(item.id)}
                      className="justify-between pointer-coarse:min-h-11"
                      style={{
                        paddingLeft: `${(item.depth - 1) * 12 + 8}px`,
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Folder
                          className={cn(
                            "size-3.5 shrink-0",
                            selected ? "text-brand" : "text-muted-foreground",
                          )}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.name}</span>
                      </span>
                      {selected && (
                        <Check
                          className="size-3.5 shrink-0 text-brand"
                          aria-hidden="true"
                        />
                      )}
                    </DropdownMenuItem>
                  );
                })}
              </div>
            </>
          )}

          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => openCreateModal(null)}
            className="pointer-coarse:min-h-11"
          >
            <FolderPlus className="size-3.5" aria-hidden="true" />
            <span>{t(($) => $.nav.new_folder)}</span>
          </DropdownMenuItem>
          {flatFolders.length > 0 && (
            <DropdownMenuItem
              onClick={() => setManageOpen(true)}
              className="pointer-coarse:min-h-11"
            >
              <Settings2 className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.toolbar.manage_folders)}</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={manageOpen} onOpenChange={setManageOpen}>
        <DialogContent
          className="sm:max-w-md"
          showMaximizeButton={false}
          closeLabel={t(($) => $.folder_dialog.cancel)}
        >
          <DialogHeader>
            <DialogTitle>{t(($) => $.toolbar.manage_folders)}</DialogTitle>
          </DialogHeader>
          <DialogBody className="max-h-80 space-y-1 overflow-y-auto">
            {folderTree.length > 0 ? (
              folderTree.map(renderManagedNode)
            ) : (
              <p className="py-6 text-center text-body text-muted-foreground">
                {t(($) => $.nav.no_folders)}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => openCreateModal(null)}
            >
              <FolderPlus className="size-3.5" aria-hidden="true" />
              <span>{t(($) => $.nav.new_folder)}</span>
            </Button>
            <Button
              type="button"
              variant="default"
              onClick={() => setManageOpen(false)}
            >
              {t(($) => $.folder_dialog.cancel)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
    </>
  );
}
