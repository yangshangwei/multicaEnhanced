"use client";

import {
  BookOpen,
  FileText,
  Folder,
  GitBranch,
  Inbox,
  Sparkles,
} from "lucide-react";
import type { KnowledgeDocument } from "@multica/core/types";
import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

export interface KnowledgeCardProps {
  doc: KnowledgeDocument;
  folderName: string | null;
  sourceLabel: string;
  formattedDate: string;
  onSelect: (docId: string) => void;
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

/**
 * Double-layered paper-tray card for the knowledge base gallery grid.
 */
export function KnowledgeGridCard({
  doc,
  folderName,
  sourceLabel,
  formattedDate,
  onSelect,
}: KnowledgeCardProps) {
  const { t } = useT("knowledge");
  const title = doc.title || t(($) => $.list.untitled);
  const summary = doc.summary.trim();

  return (
    <button
      type="button"
      onClick={() => onSelect(doc.id)}
      className={cn(
        "group flex h-full w-full flex-col rounded-2xl border border-surface-border bg-app-shell/55 p-1.5 text-left transition-colors duration-150",
        "hover:border-ring/50 hover:bg-app-shell/85 dark:bg-page-canvas dark:hover:bg-surface-hover/70",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
      )}
    >
      <div className="flex flex-1 flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <DocumentIconTile doc={doc} />
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="line-clamp-1 text-body-lg font-semibold text-foreground">
              {title}
            </h3>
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
            </div>
          </div>
        </div>

        <p className="line-clamp-2 min-h-10 text-label text-muted-foreground">
          {summary || t(($) => $.list.no_summary)}
        </p>
      </div>

      <div className="flex items-center justify-between gap-2 px-2.5 pt-2 pb-1">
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
          ) : (
            doc.tags.slice(0, 2).map((tag) => (
              <span
                key={tag}
                className="truncate text-micro font-medium text-muted-foreground"
              >
                #{tag}
              </span>
            ))
          )}
        </div>

        {formattedDate && (
          <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
            {t(($) => $.list.updated_at, { date: formattedDate })}
          </span>
        )}
      </div>
    </button>
  );
}

/**
 * Compact horizontal row for the knowledge base list view.
 */
export function KnowledgeListRow({
  doc,
  folderName,
  sourceLabel,
  formattedDate,
  onSelect,
}: KnowledgeCardProps) {
  const { t } = useT("knowledge");
  const title = doc.title || t(($) => $.list.untitled);
  const summary = doc.summary.trim();

  return (
    <button
      type="button"
      onClick={() => onSelect(doc.id)}
      className={cn(
        "group flex w-full items-center gap-3.5 rounded-xl border border-surface-border bg-surface px-4 py-3 text-left transition-colors duration-150",
        "hover:border-ring/50 hover:bg-surface-hover/70",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
        "pointer-coarse:min-h-14",
      )}
    >
      <DocumentIconTile doc={doc} compact />

      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="truncate text-body font-semibold text-foreground">
            {title}
          </h3>
          {doc.status === "draft" &&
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
        <p className="line-clamp-1 text-caption text-muted-foreground">
          {summary || t(($) => $.list.no_summary)}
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
      </div>

      {formattedDate && (
        <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
          {t(($) => $.list.updated_at, { date: formattedDate })}
        </span>
      )}
    </button>
  );
}
