"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock, FileCode2, FolderGit2, Loader2, Search } from "lucide-react";
import {
  EMPTY_SOURCE_SCOPE_STATE,
  sourceSearchOptions,
  useSourceCodeStore,
} from "@multica/core/source-code";
import type { SourceInspection, SourceSearchMatch } from "@multica/core/types";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useT } from "../i18n";
import type { SourceLocation } from "./source-code-workspace";

interface QuickOpenCandidate {
  path: string;
  name: string;
  subRepo?: string;
  isRecent?: boolean;
}

export interface SourceQuickOpenDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scopeKey: string;
  info: SourceInspection;
  location: SourceLocation;
  onOpenFile: (path: string) => void;
}

function splitPathParts(filePath: string): { name: string; dir: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx === -1) return { name: filePath, dir: "" };
  return { name: filePath.slice(idx + 1), dir: filePath.slice(0, idx) };
}

export function SourceQuickOpenDialog({
  open,
  onOpenChange,
  scopeKey,
  info,
  location,
  onOpenFile,
}: SourceQuickOpenDialogProps) {
  const { t } = useT("projects");
  const scope = useSourceCodeStore(
    (state) => state.scopes[scopeKey] ?? EMPTY_SOURCE_SCOPE_STATE,
  );
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, 150);

  const search = useQuery({
    ...sourceSearchOptions({
      ...location,
      query: debounced,
      mode: "filename",
    }),
    enabled: open && debounced.length >= 1,
    retry: false,
  });

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const items = useMemo<QuickOpenCandidate[]>(() => {
    if (!trimmed) {
      const seen = new Set<string>();
      const recentList: QuickOpenCandidate[] = [];
      for (const filePath of scope.recentFiles) {
        if (!filePath || seen.has(filePath)) continue;
        seen.add(filePath);
        const { name } = splitPathParts(filePath);
        recentList.push({ path: filePath, name, isRecent: true });
      }
      for (const tab of scope.openTabs) {
        if (!tab.path || seen.has(tab.path)) continue;
        seen.add(tab.path);
        recentList.push({ path: tab.path, name: tab.name, isRecent: true });
      }
      return recentList;
    }

    const matches: SourceSearchMatch[] = search.data?.matches ?? [];
    return matches
      .filter((entry) => entry.kind !== "dir")
      .map((entry) => {
        const repo =
          !location.subRepoPath &&
          info.is_parent_directory &&
          info.sub_repos.find((item) => entry.path.startsWith(item.path + "/"));
        return {
          path: entry.path,
          name: entry.name || splitPathParts(entry.path).name,
          subRepo: repo ? repo.path : undefined,
        };
      });
  }, [
    trimmed,
    scope.recentFiles,
    scope.openTabs,
    search.data?.matches,
    location.subRepoPath,
    info.is_parent_directory,
    info.sub_repos,
  ]);

  useEffect(() => {
    setSelectedIndex((prev) =>
      items.length === 0 ? 0 : Math.min(prev, items.length - 1),
    );
  }, [items.length]);

  const selectCandidate = (candidate: QuickOpenCandidate) => {
    const state = useSourceCodeStore.getState();
    let resolvedPath = candidate.path;
    if (candidate.subRepo) {
      state.selectSubRepo(scopeKey, candidate.subRepo);
      resolvedPath = candidate.path.slice(candidate.subRepo.length + 1);
    }
    onOpenFile(resolvedPath);
    onOpenChange(false);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      if (items.length === 0) return;
      event.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      if (items.length === 0) return;
      event.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + items.length) % items.length);
    } else if (event.key === "Enter") {
      const target = items[selectedIndex];
      if (!target) return;
      event.preventDefault();
      selectCandidate(target);
    }
  };

  const isLoading = Boolean(trimmed) && (trimmed !== debounced || search.isPending);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="source-quick-open-dialog"
        className="max-w-xl gap-0 overflow-hidden p-0"
        showCloseButton={false}
        showMaximizeButton={false}
      >
        <DialogTitle className="sr-only">
          {t(($) => $.sourceCode.quickOpenTitle)}
        </DialogTitle>

        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={t(($) => $.sourceCode.quickOpenPlaceholder)}
            aria-label={t(($) => $.sourceCode.quickOpenPlaceholder)}
            className="h-8 border-0 bg-transparent px-0 text-body shadow-none focus-visible:ring-0"
          />
          {isLoading && (
            <Loader2
              className="size-4 shrink-0 animate-spin text-muted-foreground"
              aria-hidden="true"
            />
          )}
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {!trimmed && items.length > 0 && (
            <div className="px-2 py-1 text-micro font-medium text-muted-foreground">
              {t(($) => $.sourceCode.recentFiles)}
            </div>
          )}

          {isLoading && items.length === 0 ? (
            <p className="px-3 py-6 text-center text-caption text-muted-foreground">
              {t(($) => $.sourceCode.loading)}
            </p>
          ) : search.isError && trimmed ? (
            <p
              role="alert"
              className="px-3 py-6 text-center text-caption text-muted-foreground"
            >
              {t(($) => $.sourceCode.searchError)}
            </p>
          ) : items.length === 0 ? (
            <p className="px-3 py-6 text-center text-caption text-muted-foreground">
              {trimmed
                ? t(($) => $.sourceCode.noMatches)
                : t(($) => $.sourceCode.noRecentFiles)}
            </p>
          ) : (
            <ul role="listbox" aria-label={t(($) => $.sourceCode.quickOpenTitle)}>
              {items.map((item, index) => {
                const active = index === selectedIndex;
                const { dir } = splitPathParts(item.path);
                return (
                  <li key={`${item.subRepo ?? ""}:${item.path}`}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-active={active || undefined}
                      onMouseEnter={() => setSelectedIndex(index)}
                      onClick={() => selectCandidate(item)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-label transition-colors",
                        active
                          ? "bg-accent font-medium text-foreground"
                          : "text-foreground hover:bg-muted",
                      )}
                    >
                      {item.isRecent ? (
                        <Clock
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                      ) : item.subRepo ? (
                        <FolderGit2
                          className="size-3.5 shrink-0 text-brand"
                          aria-hidden="true"
                        />
                      ) : (
                        <FileCode2
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                      )}
                      <span className="shrink-0 truncate font-medium">
                        {item.name}
                      </span>
                      {dir && (
                        <span className="min-w-0 flex-1 truncate font-mono text-micro text-muted-foreground">
                          {dir}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border/70 bg-muted/30 px-3 py-1.5 text-micro text-muted-foreground">
          <span>{t(($) => $.sourceCode.quickOpenHint)}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
