"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Download,
  FileText,
  Folder,
  GitBranch,
  Inbox,
  MoreHorizontal,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { KnowledgeDocument } from "@multica/core/types";
import { Badge } from "@multica/ui/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { InlineRenameTitle } from "./inline-rename-title";
import {
  KnowledgeKindIcon,
  knowledgeKindToneClasses,
} from "./knowledge-property-pickers";

const MAX_KNOWLEDGE_DOC_TITLE_LENGTH = 240;

export interface KnowledgeCardProps {
  doc: KnowledgeDocument;
  folderName: string | null;
  sourceLabel: string;
  formattedDate: string;
  onSelect: (docId: string) => void;
  onRename?: (docId: string, nextTitle: string) => Promise<void>;
  onExport?: (doc: KnowledgeDocument) => void;
  onDelete?: (doc: KnowledgeDocument) => void;
}

function DocumentIconTile({
  doc,
  compact = false,
}: {
  doc: KnowledgeDocument;
  compact?: boolean;
}) {
  const isAiAccent = doc.status === "draft" || doc.source_type === "chat";
  const Icon =
    doc.status === "draft" || doc.source_type === "chat"
      ? Sparkles
      : doc.source_type === "code_review"
        ? GitBranch
        : doc.source_type === "issue"
          ? BookOpen
          : FileText;

  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg border transition-colors",
        compact ? "size-9" : "size-10",
        isAiAccent
          ? "border-brand/25 bg-brand/8 text-brand dark:border-brand/35 dark:bg-brand/15"
          : "border-surface-border bg-surface text-foreground shadow-[var(--surface-shadow)]",
      )}
    >
      <Icon className={compact ? "size-4" : "size-4.5"} />
    </span>
  );
}

type PendingMenuAction = "rename" | "dialog" | null;

function DocumentMoreMenu({
  doc,
  title,
  hidden = false,
  menuOpen,
  onMenuOpenChange,
  onRequestRename,
  onExport,
  onDelete,
  pendingMenuActionRef,
  renameInputRef,
  className,
}: {
  doc: KnowledgeDocument;
  title: string;
  hidden?: boolean;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onRequestRename?: () => void;
  onExport?: (doc: KnowledgeDocument) => void;
  onDelete?: (doc: KnowledgeDocument) => void;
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

  if (!onRequestRename && !onExport && !onDelete) return null;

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
            aria-label={t(($) => $.card.actions_label, { name: title })}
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
        className="min-w-36"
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
        {onRequestRename && (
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
        )}

        {onExport && (
          <DropdownMenuItem
            className="pointer-coarse:min-h-11"
            onClick={() => {
              onExport(doc);
            }}
          >
            <Download className="size-3.5" aria-hidden="true" />
            <span>{t(($) => $.card.export_markdown)}</span>
          </DropdownMenuItem>
        )}

        {(onRequestRename || onExport) && onDelete && <DropdownMenuSeparator />}

        {onDelete && (
          <DropdownMenuItem
            variant="destructive"
            className="pointer-coarse:min-h-11"
            onClick={() => {
              armPendingAction("dialog");
              onDelete(doc);
            }}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            <span>{t(($) => $.card.delete)}</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Double-layered paper-tray card for individual knowledge notes in grid view.
 */
export function KnowledgeGridCard({
  doc,
  folderName,
  sourceLabel,
  formattedDate,
  onSelect,
  onRename,
  onExport,
  onDelete,
}: KnowledgeCardProps) {
  const { t } = useT("knowledge");
  const [isRenaming, setIsRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const pendingMenuActionRef = useRef<PendingMenuAction>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const title = doc.title || t(($) => $.list.untitled);
  const summary = doc.summary.trim();

  const handleOpen = useCallback(() => {
    if (isRenaming || menuOpen) return;
    onSelect(doc.id);
  }, [doc.id, isRenaming, menuOpen, onSelect]);

  const handleCommitRename = useCallback(
    async (nextTitle: string) => {
      if (!onRename) return;
      await onRename(doc.id, nextTitle);
      setIsRenaming(false);
    },
    [doc.id, onRename],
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
      <div className="flex flex-1 flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <DocumentIconTile doc={doc} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-start justify-between gap-1.5">
              <div className="min-w-0 flex-1">
                <InlineRenameTitle
                  value={title}
                  editing={isRenaming}
                  canRename={Boolean(onRename)}
                  maxLength={MAX_KNOWLEDGE_DOC_TITLE_LENGTH}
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

              {(onRename || onExport || onDelete) && (
                <DocumentMoreMenu
                  doc={doc}
                  title={title}
                  hidden={isRenaming}
                  menuOpen={menuOpen}
                  onMenuOpenChange={setMenuOpen}
                  onRequestRename={
                    onRename ? () => setIsRenaming(true) : undefined
                  }
                  onExport={onExport}
                  onDelete={onDelete}
                  pendingMenuActionRef={pendingMenuActionRef}
                  renameInputRef={renameInputRef}
                  className="-mt-0.5 -mr-1"
                />
              )}
            </div>

            {isRenaming ? (
              <p className="truncate text-caption text-faint-foreground">
                {t(($) => $.card.rename_hint)}
              </p>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
                {folderName ? (
                  <Folder
                    className="size-3 shrink-0 text-faint-foreground"
                    aria-hidden="true"
                  />
                ) : (
                  <Inbox
                    className="size-3 shrink-0 text-faint-foreground"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate">
                  {folderName ?? t(($) => $.nav.unfiled)}
                </span>
                <span aria-hidden="true" className="text-faint-foreground">
                  ·
                </span>
                <span className="shrink-0">{sourceLabel}</span>
                {doc.kind && doc.kind !== "note" && (
                  <Badge
                    variant="outline"
                    className={cn(
                      "h-4.5 shrink-0 gap-1 px-1.5 text-micro font-medium",
                      knowledgeKindToneClasses(doc.kind).badge,
                    )}
                  >
                    <KnowledgeKindIcon kind={doc.kind} className="size-2.5" />
                    <span>
                      {doc.kind === "card"
                        ? t(($) => $.kind.card)
                        : t(($) => $.kind.memory)}
                    </span>
                  </Badge>
                )}
              </div>
            )}
          </div>
        </div>

        <p
          className={cn(
            "line-clamp-2 min-h-10 text-label",
            summary ? "text-muted-foreground" : "text-faint-foreground",
          )}
        >
          {summary || t(($) => $.list.no_summary)}
        </p>
      </div>

      <div className="flex min-h-7 items-center justify-between gap-2 px-2.5 pt-2 pb-1">
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {doc.status === "draft" ? (
            doc.suggested_action === "merge" ? (
              <Badge
                variant="outline"
                className="h-5 border-brand/30 bg-brand/10 px-1.5 text-micro font-medium text-brand"
              >
                {t(($) => $.list.badge_merge_suggested)}
              </Badge>
            ) : (
              <Badge
                variant="secondary"
                className="h-5 px-1.5 text-micro font-medium"
              >
                {t(($) => $.list.badge_new_suggested)}
              </Badge>
            )
          ) : null}
        </div>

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
 * Compact horizontal row for individual knowledge notes in list view.
 */
export function KnowledgeListRow({
  doc,
  folderName,
  sourceLabel,
  formattedDate,
  onSelect,
  onRename,
  onExport,
  onDelete,
}: KnowledgeCardProps) {
  const { t } = useT("knowledge");
  const [isRenaming, setIsRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const pendingMenuActionRef = useRef<PendingMenuAction>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const title = doc.title || t(($) => $.list.untitled);
  const summary = doc.summary.trim();

  const handleOpen = useCallback(() => {
    if (isRenaming || menuOpen) return;
    onSelect(doc.id);
  }, [doc.id, isRenaming, menuOpen, onSelect]);

  const handleCommitRename = useCallback(
    async (nextTitle: string) => {
      if (!onRename) return;
      await onRename(doc.id, nextTitle);
      setIsRenaming(false);
    },
    [doc.id, onRename],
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
      <DocumentIconTile doc={doc} compact />

      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <InlineRenameTitle
              value={title}
              editing={isRenaming}
              canRename={Boolean(onRename)}
              maxLength={MAX_KNOWLEDGE_DOC_TITLE_LENGTH}
              titleClassName="truncate text-body font-semibold text-foreground"
              inputRef={renameInputRef}
              shouldIgnoreBlur={() => pendingMenuActionRef.current === "rename"}
              onOpen={handleOpen}
              onStartEdit={() => setIsRenaming(true)}
              onCommit={handleCommitRename}
              onCancel={() => setIsRenaming(false)}
            />
          </div>
          {!isRenaming &&
            doc.status === "draft" &&
            (doc.suggested_action === "merge" ? (
              <Badge
                variant="outline"
                className="h-5 border-brand/30 bg-brand/10 px-1.5 text-micro font-medium text-brand"
              >
                {t(($) => $.list.badge_merge_suggested)}
              </Badge>
            ) : (
              <Badge
                variant="secondary"
                className="h-5 px-1.5 text-micro font-medium"
              >
                {t(($) => $.list.badge_new_suggested)}
              </Badge>
            ))}
        </div>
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
            : summary || t(($) => $.list.no_summary)}
        </p>
      </div>

      <div className="hidden shrink-0 items-center gap-2 text-caption text-muted-foreground md:flex">
        <span className="inline-flex items-center gap-1 rounded-md bg-page-canvas px-2 py-0.5 text-micro font-medium text-muted-foreground">
          {folderName ? (
            <Folder
              className="size-3 shrink-0 text-faint-foreground"
              aria-hidden="true"
            />
          ) : (
            <Inbox
              className="size-3 shrink-0 text-faint-foreground"
              aria-hidden="true"
            />
          )}
          <span className="max-w-28 truncate">
            {folderName ?? t(($) => $.nav.unfiled)}
          </span>
        </span>
        <span className="text-micro text-muted-foreground">{sourceLabel}</span>
        {doc.kind && doc.kind !== "note" && (
          <Badge
            variant="outline"
            className={cn(
              "h-4.5 shrink-0 gap-1 px-1.5 text-micro font-medium",
              knowledgeKindToneClasses(doc.kind).badge,
            )}
          >
            <KnowledgeKindIcon kind={doc.kind} className="size-2.5" />
            <span>
              {doc.kind === "card"
                ? t(($) => $.kind.card)
                : t(($) => $.kind.memory)}
            </span>
          </Badge>
        )}
      </div>

      {formattedDate && (
        <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
          {t(($) => $.list.updated_at, { date: formattedDate })}
        </span>
      )}

      {(onRename || onExport || onDelete) && (
        <DocumentMoreMenu
          doc={doc}
          title={title}
          hidden={isRenaming}
          menuOpen={menuOpen}
          onMenuOpenChange={setMenuOpen}
          onRequestRename={onRename ? () => setIsRenaming(true) : undefined}
          onExport={onExport}
          onDelete={onDelete}
          pendingMenuActionRef={pendingMenuActionRef}
          renameInputRef={renameInputRef}
        />
      )}
    </article>
  );
}
