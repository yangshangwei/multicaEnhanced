"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Folder,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type { KnowledgeFolder } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { useT } from "../i18n";
import { InlineRenameTitle } from "./inline-rename-title";
import { MAX_KNOWLEDGE_FOLDER_NAME_LENGTH } from "./knowledge-folder-dialog";

export interface CreateKnowledgeBaseCardProps {
  label?: string;
  onClick: () => void;
}

/**
 * Equal-height, equal-radius dashed creation slot rendered in grid slot 1.
 */
export function CreateKnowledgeBaseCard({
  label,
  onClick,
}: CreateKnowledgeBaseCardProps) {
  const { t } = useT("knowledge");
  const text = label ?? t(($) => $.card.create_kb);

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group flex h-full min-h-48 w-full flex-col items-center justify-center gap-2.5 rounded-2xl border-[1.5px] border-dashed border-surface-border bg-surface p-6 text-center transition-colors duration-150",
        "hover:border-ring/60 hover:bg-surface-hover/40",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
      )}
    >
      <span
        aria-hidden="true"
        className="flex size-9 items-center justify-center rounded-lg border border-surface-border bg-surface text-foreground shadow-[var(--surface-shadow)] transition-colors group-hover:border-ring/50"
      >
        <Plus className="size-4.5" />
      </span>
      <span className="text-body font-medium text-foreground">{text}</span>
    </button>
  );
}

/**
 * Compact dashed creation row for list view parity with the grid creation card.
 */
export function CreateKnowledgeBaseListRow({
  label,
  onClick,
}: CreateKnowledgeBaseCardProps) {
  const { t } = useT("knowledge");
  const text = label ?? t(($) => $.card.create_kb);

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group flex w-full items-center gap-3 rounded-xl border border-dashed border-surface-border bg-surface px-4 py-3 text-left transition-colors duration-150",
        "hover:border-ring/60 hover:bg-surface-hover/50",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
        "pointer-coarse:min-h-14",
      )}
    >
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-surface-border bg-surface text-foreground shadow-[var(--surface-shadow)] transition-colors group-hover:border-ring/50"
      >
        <Plus className="size-4" />
      </span>
      <span className="text-body font-medium text-foreground">{text}</span>
    </button>
  );
}

export interface KnowledgeFolderCardProps {
  folder: KnowledgeFolder;
  isSubfolder?: boolean;
  canNest?: boolean;
  formattedDate: string;
  onOpen: (folderId: string) => void;
  onRename: (folderId: string, nextName: string) => Promise<void>;
  onCreateSubfolder?: (folder: KnowledgeFolder) => void;
  onDelete: (folder: KnowledgeFolder) => void;
}

function FolderIconTile({
  isSubfolder = false,
  compact = false,
}: {
  isSubfolder?: boolean;
  compact?: boolean;
}) {
  const Icon = isSubfolder ? Folder : BookOpen;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg border border-surface-border bg-surface text-foreground shadow-[var(--surface-shadow)]",
        compact ? "size-9" : "size-10",
      )}
    >
      <Icon className={compact ? "size-4" : "size-4.5"} />
    </span>
  );
}

type PendingMenuAction = "rename" | "dialog" | null;

function FolderMoreMenu({
  folder,
  canNest,
  hidden = false,
  menuOpen,
  onMenuOpenChange,
  onRequestRename,
  onCreateSubfolder,
  onDelete,
  pendingMenuActionRef,
  renameInputRef,
  className,
}: {
  folder: KnowledgeFolder;
  canNest: boolean;
  hidden?: boolean;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onRequestRename: () => void;
  onCreateSubfolder?: (folder: KnowledgeFolder) => void;
  onDelete: (folder: KnowledgeFolder) => void;
  pendingMenuActionRef: React.MutableRefObject<PendingMenuAction>;
  renameInputRef: React.MutableRefObject<HTMLInputElement | null>;
  className?: string;
}) {
  const { t } = useT("knowledge");
  const clearTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
      }
    };
  }, []);

  const armPendingAction = (action: Exclude<PendingMenuAction, null>) => {
    pendingMenuActionRef.current = action;
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
    }
    // Safety net in case the menu popup is unmounted before finalFocus fires.
    clearTimerRef.current = window.setTimeout(() => {
      clearTimerRef.current = null;
      if (pendingMenuActionRef.current === action) {
        pendingMenuActionRef.current = null;
      }
    }, 300);
  };

  return (
    <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            tabIndex={hidden ? -1 : undefined}
            aria-hidden={hidden || undefined}
            aria-label={t(($) => $.card.actions_label, { name: folder.name })}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className={cn(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-transparent text-faint-foreground transition-colors",
              "hover:border-surface-border hover:bg-surface-hover hover:text-foreground",
              "focus-visible:border-ring focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              "group-hover:text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:text-muted-foreground",
              menuOpen &&
                "border-surface-border bg-surface-hover text-foreground",
              hidden && "hidden",
              className,
            )}
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </button>
        }
      />
      <DropdownMenuContent
        align="end"
        className="min-w-40"
        finalFocus={() => {
          const action = pendingMenuActionRef.current;
          pendingMenuActionRef.current = null;
          if (clearTimerRef.current !== null) {
            window.clearTimeout(clearTimerRef.current);
            clearTimerRef.current = null;
          }
          if (action === "rename") {
            // Hand focus to the inline rename input only after Base UI finishes
            // its popup exit animation in Chromium.
            const input = renameInputRef.current;
            if (input) {
              input.focus();
              input.select();
            }
            return false;
          }
          if (action === "dialog") {
            return false;
          }
          return true;
        }}
      >
        <DropdownMenuItem
          className="pointer-coarse:min-h-11"
          onClick={() => {
            armPendingAction("rename");
            onRequestRename();
          }}
        >
          <Pencil className="size-3.5" aria-hidden="true" />
          <span>{t(($) => $.card.rename)}</span>
        </DropdownMenuItem>

        {canNest && onCreateSubfolder && (
          <DropdownMenuItem
            className="pointer-coarse:min-h-11"
            onClick={() => {
              armPendingAction("dialog");
              onCreateSubfolder(folder);
            }}
          >
            <FolderPlus className="size-3.5" aria-hidden="true" />
            <span>{t(($) => $.card.new_subfolder)}</span>
          </DropdownMenuItem>
        )}

        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          className="pointer-coarse:min-h-11"
          onClick={() => {
            armPendingAction("dialog");
            onDelete(folder);
          }}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          <span>{t(($) => $.card.delete)}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Double-layered paper-tray Knowledge Base card with dual-entry rename
 * (top-right `...` menu and double-click on title) and clean right-aligned date footer.
 */
export function KnowledgeFolderGridCard({
  folder,
  isSubfolder = false,
  canNest = true,
  formattedDate,
  onOpen,
  onRename,
  onCreateSubfolder,
  onDelete,
}: KnowledgeFolderCardProps) {
  const { t } = useT("knowledge");
  const [isRenaming, setIsRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const pendingMenuActionRef = useRef<PendingMenuAction>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const summary = folder.description.trim();
  const countLabel = t(($) => $.counts.kb_items, {
    count: folder.document_count,
  });

  const handleOpen = useCallback(() => {
    if (isRenaming || menuOpen) return;
    onOpen(folder.id);
  }, [folder.id, isRenaming, menuOpen, onOpen]);

  const handleCommitRename = useCallback(
    async (nextName: string) => {
      await onRename(folder.id, nextName);
      setIsRenaming(false);
    },
    [folder.id, onRename],
  );

  return (
    <article
      onClick={handleOpen}
      className={cn(
        "group relative flex h-full min-h-48 w-full cursor-pointer flex-col rounded-2xl border bg-app-shell/55 p-1.5 text-left transition-colors duration-150 dark:bg-page-canvas",
        isRenaming
          ? "border-brand/55 ring-3 ring-brand/10"
          : "border-surface-border hover:border-ring/50 hover:bg-app-shell/85 dark:hover:bg-surface-hover/70",
      )}
    >
      <div className="relative flex flex-1 flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <FolderIconTile isSubfolder={isSubfolder} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-start justify-between gap-1.5">
              <div className="min-w-0 flex-1">
                <InlineRenameTitle
                  value={folder.name}
                  editing={isRenaming}
                  maxLength={MAX_KNOWLEDGE_FOLDER_NAME_LENGTH}
                  inputRef={renameInputRef}
                  shouldIgnoreBlur={() =>
                    pendingMenuActionRef.current === "rename"
                  }
                  onOpen={handleOpen}
                  onStartEdit={() => setIsRenaming(true)}
                  onCommit={handleCommitRename}
                  onCancel={() => setIsRenaming(false)}
                />
              </div>

              <FolderMoreMenu
                folder={folder}
                canNest={canNest}
                hidden={isRenaming}
                menuOpen={menuOpen}
                onMenuOpenChange={setMenuOpen}
                onRequestRename={() => setIsRenaming(true)}
                onCreateSubfolder={onCreateSubfolder}
                onDelete={onDelete}
                pendingMenuActionRef={pendingMenuActionRef}
                renameInputRef={renameInputRef}
                className="-mt-0.5 -mr-1"
              />
            </div>

            <p
              className={cn(
                "truncate text-caption",
                isRenaming ? "text-faint-foreground" : "text-muted-foreground",
              )}
            >
              {isRenaming ? t(($) => $.card.rename_hint) : countLabel}
            </p>
          </div>
        </div>

        <p
          className={cn(
            "line-clamp-2 min-h-10 text-label",
            summary ? "text-muted-foreground" : "text-faint-foreground",
          )}
        >
          {summary || t(($) => $.card.no_kb_summary)}
        </p>
      </div>

      <div className="flex min-h-7 items-center justify-between gap-2 px-2.5 pt-2 pb-1">
        {isRenaming ? (
          <span className="truncate text-caption text-faint-foreground tabular-nums">
            {countLabel}
          </span>
        ) : (
          <span aria-hidden="true" />
        )}

        {formattedDate && (
          <span className="ml-auto shrink-0 text-caption text-muted-foreground tabular-nums">
            {t(($) => $.list.updated_at, { date: formattedDate })}
          </span>
        )}
      </div>
    </article>
  );
}

/**
 * Compact horizontal row for a Knowledge Base in list view.
 */
export function KnowledgeFolderListRow({
  folder,
  isSubfolder = false,
  canNest = true,
  formattedDate,
  onOpen,
  onRename,
  onCreateSubfolder,
  onDelete,
}: KnowledgeFolderCardProps) {
  const { t } = useT("knowledge");
  const [isRenaming, setIsRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const pendingMenuActionRef = useRef<PendingMenuAction>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const summary = folder.description.trim();
  const countLabel = t(($) => $.counts.kb_items, {
    count: folder.document_count,
  });

  const handleOpen = useCallback(() => {
    if (isRenaming || menuOpen) return;
    onOpen(folder.id);
  }, [folder.id, isRenaming, menuOpen, onOpen]);

  const handleCommitRename = useCallback(
    async (nextName: string) => {
      await onRename(folder.id, nextName);
      setIsRenaming(false);
    },
    [folder.id, onRename],
  );

  return (
    <article
      onClick={handleOpen}
      className={cn(
        "group flex w-full cursor-pointer items-center gap-3.5 rounded-xl border bg-surface px-4 py-3 text-left transition-colors duration-150",
        isRenaming
          ? "border-brand/55 ring-2 ring-brand/10"
          : "border-surface-border hover:border-ring/50 hover:bg-surface-hover/70",
        "pointer-coarse:min-h-14",
      )}
    >
      <FolderIconTile isSubfolder={isSubfolder} compact />

      <div className="min-w-0 flex-1 space-y-0.5">
        <InlineRenameTitle
          value={folder.name}
          editing={isRenaming}
          maxLength={MAX_KNOWLEDGE_FOLDER_NAME_LENGTH}
          titleClassName="truncate text-body font-semibold text-foreground"
          inputRef={renameInputRef}
          shouldIgnoreBlur={() => pendingMenuActionRef.current === "rename"}
          onOpen={handleOpen}
          onStartEdit={() => setIsRenaming(true)}
          onCommit={handleCommitRename}
          onCancel={() => setIsRenaming(false)}
        />
        <p
          className={cn(
            "line-clamp-1 text-caption",
            isRenaming
              ? "text-faint-foreground"
              : summary
                ? "text-muted-foreground"
                : "text-faint-foreground",
          )}
        >
          {isRenaming
            ? t(($) => $.card.rename_hint)
            : summary || t(($) => $.card.no_kb_summary)}
        </p>
      </div>

      <span className="hidden shrink-0 rounded-md bg-page-canvas px-2 py-0.5 text-micro font-medium text-muted-foreground tabular-nums sm:inline-flex">
        {countLabel}
      </span>

      {formattedDate && (
        <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
          {t(($) => $.list.updated_at, { date: formattedDate })}
        </span>
      )}

      <FolderMoreMenu
        folder={folder}
        canNest={canNest}
        hidden={isRenaming}
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
        onRequestRename={() => setIsRenaming(true)}
        onCreateSubfolder={onCreateSubfolder}
        onDelete={onDelete}
        pendingMenuActionRef={pendingMenuActionRef}
        renameInputRef={renameInputRef}
      />
    </article>
  );
}
