"use client";

import { useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  Folder,
  FolderOpen,
  Inbox,
  Lightbulb,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import type { KnowledgeDocumentKind } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@multica/ui/components/ui/popover";
import { useT } from "../i18n";
import type { KnowledgeFolderTreeNode } from "./folder-tree";
import { UNFILED_SELECT_VALUE } from "./use-knowledge-doc-draft";

export function KnowledgeKindIcon({
  kind,
  className,
}: {
  kind: KnowledgeDocumentKind;
  className?: string;
}) {
  switch (kind) {
    case "card":
      return <ShieldCheck className={className} aria-hidden="true" />;
    case "memory":
      return <Lightbulb className={className} aria-hidden="true" />;
    case "note":
    default:
      return <BookOpen className={className} aria-hidden="true" />;
  }
}

export function knowledgeKindToneClasses(kind: KnowledgeDocumentKind): {
  iconTile: string;
  triggerSelected: string;
  badge: string;
} {
  switch (kind) {
    case "card":
      return {
        iconTile: "bg-brand/10 text-brand",
        triggerSelected:
          "border-brand/30 bg-brand/10 text-brand hover:border-brand/50",
        badge: "border-brand/30 bg-brand/10 text-brand",
      };
    case "memory":
      return {
        iconTile: "bg-warning/15 text-warning-foreground",
        triggerSelected:
          "border-warning/35 bg-warning/15 text-warning-foreground hover:border-warning/50",
        badge: "border-warning/35 bg-warning/15 text-warning-foreground",
      };
    case "note":
    default:
      return {
        iconTile: "bg-muted text-foreground",
        triggerSelected:
          "border-surface-border bg-surface text-foreground hover:border-ring/50 hover:bg-surface-hover",
        badge: "border-surface-border bg-muted text-foreground",
      };
  }
}

export interface KnowledgeKindPickerProps {
  value: KnowledgeDocumentKind;
  disabled?: boolean;
  onChange: (next: KnowledgeDocumentKind) => void;
  fullWidth?: boolean;
}

export function KnowledgeKindPicker({
  value,
  disabled = false,
  onChange,
  fullWidth = false,
}: KnowledgeKindPickerProps) {
  const { t } = useT("knowledge");
  const [open, setOpen] = useState(false);

  const options = useMemo(
    () =>
      [
        {
          value: "note" as const,
          label: t(($) => $.kind.note),
          description: t(($) => $.kind.note_desc),
        },
        {
          value: "card" as const,
          label: t(($) => $.kind.card),
          description: t(($) => $.kind.card_desc),
        },
        {
          value: "memory" as const,
          label: t(($) => $.kind.memory),
          description: t(($) => $.kind.memory_desc),
        },
      ] as const,
    [t],
  );

  const activeOption =
    options.find((opt) => opt.value === value) ?? options[0]!;
  const tone = knowledgeKindToneClasses(activeOption.value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        aria-label={t(($) => $.kind.label)}
        className={cn(
          "inline-flex items-center justify-between gap-1.5 rounded-lg border px-2.5 text-caption font-medium whitespace-nowrap shadow-[var(--surface-shadow)] transition-colors outline-none select-none disabled:pointer-events-none disabled:opacity-60",
          fullWidth ? "h-8 w-full" : "h-7 w-auto",
          open
            ? "border-brand bg-brand/10 text-brand ring-3 ring-brand/15"
            : tone.triggerSelected,
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          <KnowledgeKindIcon kind={activeOption.value} className="size-3.5 shrink-0" />
          <span className="truncate">{activeOption.label}</span>
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150",
            open ? "rotate-180 text-brand" : "text-faint-foreground",
          )}
          aria-hidden="true"
        />
      </PopoverTrigger>

      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="w-[304px] gap-0.5 rounded-xl p-1.5"
      >
        <div className="px-2 pt-1 pb-1.5 text-micro font-semibold text-muted-foreground">
          {t(($) => $.kind.label)}
        </div>
        <div role="listbox" aria-label={t(($) => $.kind.label)} className="space-y-0.5">
          {options.map((opt) => {
            const selected = opt.value === value;
            const optTone = knowledgeKindToneClasses(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected
                    ? "bg-surface-selected"
                    : "hover:bg-surface-hover",
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md",
                    optTone.iconTile,
                  )}
                >
                  <KnowledgeKindIcon kind={opt.value} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-label font-semibold text-foreground">
                    {opt.label}
                  </span>
                  <span className="mt-0.5 block text-caption text-muted-foreground">
                    {opt.description}
                  </span>
                </span>
                {selected && (
                  <Check
                    className="mt-1 size-4 shrink-0 text-brand"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface FlatTreeDisplayRow {
  id: string;
  name: string;
  fullPath: string;
  depth: number;
  documentCount: number;
}

function flattenForTreePicker(
  nodes: readonly KnowledgeFolderTreeNode[],
  parentTrail: string[] = [],
  out: FlatTreeDisplayRow[] = [],
): FlatTreeDisplayRow[] {
  for (const node of nodes) {
    const trail = [...parentTrail, node.folder.name];
    out.push({
      id: node.folder.id,
      name: node.folder.name,
      fullPath: trail.join(" / "),
      depth: Math.max(0, node.depth - 1),
      documentCount: node.folder.document_count,
    });
    if (node.children.length > 0) {
      flattenForTreePicker(node.children, trail, out);
    }
  }
  return out;
}

export interface KnowledgeFolderPickerProps {
  value: string;
  folderTree: readonly KnowledgeFolderTreeNode[];
  disabled?: boolean;
  onChange: (nextFolderId: string) => void;
  fullWidth?: boolean;
}

export function KnowledgeFolderPicker({
  value,
  folderTree,
  disabled = false,
  onChange,
  fullWidth = false,
}: KnowledgeFolderPickerProps) {
  const { t } = useT("knowledge");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const allRows = useMemo(() => flattenForTreePicker(folderTree), [folderTree]);
  const selectedRow = useMemo(
    () => allRows.find((r) => r.id === value) ?? null,
    [allRows, value],
  );

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allRows;
    return allRows.filter(
      (row) =>
        row.name.toLowerCase().includes(q) ||
        row.fullPath.toLowerCase().includes(q),
    );
  }, [allRows, query]);

  const isUnfiled = !selectedRow;
  const triggerLabel = selectedRow
    ? selectedRow.name
    : t(($) => $.editor.folder_none);
  const triggerTooltip = selectedRow ? selectedRow.fullPath : triggerLabel;

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setQuery("");
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        aria-label={t(($) => $.editor.folder_label)}
        title={triggerTooltip}
        className={cn(
          "inline-flex items-center justify-between gap-1.5 rounded-lg border px-2.5 text-caption font-medium whitespace-nowrap shadow-[var(--surface-shadow)] transition-colors outline-none select-none disabled:pointer-events-none disabled:opacity-60",
          fullWidth ? "h-8 w-full" : "h-7 max-w-52",
          open
            ? "border-brand bg-brand/10 text-brand ring-3 ring-brand/15"
            : "border-surface-border bg-surface text-foreground hover:border-ring/50 hover:bg-surface-hover",
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          {isUnfiled ? (
            <Inbox
              className={cn(
                "size-3.5 shrink-0",
                open ? "text-brand" : "text-muted-foreground",
              )}
              aria-hidden="true"
            />
          ) : (
            <Folder
              className={cn(
                "size-3.5 shrink-0",
                open ? "text-brand" : "text-muted-foreground",
              )}
              aria-hidden="true"
            />
          )}
          <span className="truncate">{triggerLabel}</span>
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150",
            open ? "rotate-180 text-brand" : "text-faint-foreground",
          )}
          aria-hidden="true"
        />
      </PopoverTrigger>

      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="w-[318px] gap-1.5 rounded-xl p-1.5"
      >
        {/* Inline Folder Search */}
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(($) => $.editor.search_folders_placeholder)}
            aria-label={t(($) => $.editor.search_folders_placeholder)}
            className="h-8 w-full rounded-lg border border-surface-border bg-page-canvas pr-7 pl-8 text-caption text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={t(($) => $.workspace.search_clear)}
              className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <div
          role="listbox"
          aria-label={t(($) => $.editor.folder_label)}
          className="max-h-64 space-y-0.5 overflow-y-auto"
        >
          {/* Unfiled option */}
          {!query.trim() && (
            <>
              <button
                type="button"
                role="option"
                aria-selected={value === UNFILED_SELECT_VALUE}
                onClick={() => {
                  onChange(UNFILED_SELECT_VALUE);
                  setOpen(false);
                }}
                className={cn(
                  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  value === UNFILED_SELECT_VALUE
                    ? "bg-surface-selected font-semibold text-foreground"
                    : "text-foreground hover:bg-surface-hover",
                )}
              >
                <Inbox
                  className={cn(
                    "size-3.5 shrink-0",
                    value === UNFILED_SELECT_VALUE
                      ? "text-brand"
                      : "text-muted-foreground",
                  )}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">
                  {t(($) => $.editor.folder_none)}
                </span>
                {value === UNFILED_SELECT_VALUE && (
                  <Check className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
                )}
              </button>
              {allRows.length > 0 && (
                <div className="my-1 h-px bg-border" aria-hidden="true" />
              )}
            </>
          )}

          {/* Hierarchical folder tree rows */}
          {filteredRows.length === 0 ? (
            <p className="px-2 py-4 text-center text-caption text-muted-foreground">
              {t(($) => $.editor.no_matching_folders)}
            </p>
          ) : (
            filteredRows.map((row) => {
              const selected = row.id === value;
              const indentDepth = query.trim() ? 0 : row.depth;
              return (
                <button
                  key={row.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  title={row.fullPath}
                  onClick={() => {
                    onChange(row.id);
                    setOpen(false);
                  }}
                  style={{ paddingLeft: `${8 + indentDepth * 16}px` }}
                  className={cn(
                    "relative flex h-8 w-full items-center gap-2 rounded-md pr-2 text-left text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "bg-surface-selected font-semibold text-foreground"
                      : "text-foreground hover:bg-surface-hover",
                  )}
                >
                  {indentDepth > 0 &&
                    Array.from({ length: indentDepth }).map((_, lvl) => (
                      <span
                        key={lvl}
                        aria-hidden="true"
                        style={{ left: `${14 + lvl * 16}px` }}
                        className="pointer-events-none absolute top-0 bottom-0 w-px bg-border"
                      />
                    ))}
                  {selected ? (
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
                  <span className="min-w-0 flex-1 truncate">
                    {query.trim() ? row.fullPath : row.name}
                  </span>
                  {row.documentCount > 0 && (
                    <span className="shrink-0 text-micro text-muted-foreground tabular-nums">
                      {row.documentCount}
                    </span>
                  )}
                  {selected && (
                    <Check
                      className="size-3.5 shrink-0 text-brand"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
