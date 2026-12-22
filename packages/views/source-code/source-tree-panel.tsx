"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, FileCode2, Folder, FolderGit2, FolderOpen, GitBranch, Info, Search } from "lucide-react";
import { errorCode } from "@multica/core/api";
import {
  EMPTY_SOURCE_SCOPE_STATE, sourceSearchOptions, sourceTreeOptions, useSourceCodeStore,
} from "@multica/core/source-code";
import type { SourceInspection, SourceSearchMatch, SourceSearchMode, SourceTreeEntry } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useT } from "../i18n";
import type { SourceLocation } from "./source-code-workspace";

export interface SourceOpenTarget {
  line?: number;
  endLine?: number;
  fallbackText?: string;
}

interface TreeProps {
  scopeKey: string;
  location: SourceLocation;
  info: SourceInspection;
  onOpen: (path: string, target?: SourceOpenTarget) => void;
}

export function SourceTreePanel(props: TreeProps) {
  const { location, info, scopeKey } = props;
  const { t } = useT("projects");
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<SourceSearchMode>("filename");
  const [submittedQuery, setSubmittedQuery] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const debounced = useDebouncedValue(input.trim(), mode === "content" ? 400 : 250);
  const trimmed = input.trim();
  const effectiveQuery = submittedQuery === trimmed ? trimmed : debounced;
  const search = useQuery({ ...sourceSearchOptions({ ...location, query: effectiveQuery, mode }), retry: false });
  const searchMatches = useMemo(() => search.data?.matches ?? [], [search.data?.matches]);
  const isSearching = trimmed.length >= (mode === "content" ? 2 : 1);
  const searchLoading = trimmed !== effectiveQuery || search.isPending;

  useEffect(() => {
    setHighlightedIndex(-1);
  }, [effectiveQuery, mode]);

  useEffect(() => {
    if (highlightedIndex >= searchMatches.length) {
      setHighlightedIndex(searchMatches.length > 0 ? searchMatches.length - 1 : -1);
    }
  }, [highlightedIndex, searchMatches.length]);

  function activateSearchMatch(match: SourceSearchMatch) {
    const state = useSourceCodeStore.getState();
    if (mode === "content") {
      const repo =
        !location.subRepoPath &&
        info.is_parent_directory &&
        info.sub_repos.find((item) => match.path.startsWith(item.path + "/"));
      if (repo) state.selectSubRepo(scopeKey, repo.path);
      const resolvedPath = repo ? match.path.slice(repo.path.length + 1) : match.path;
      props.onOpen(resolvedPath, {
        line: match.line,
        fallbackText: match.line ? undefined : (match.preview || effectiveQuery),
      });
      return;
    }

    const directory = match.kind === "dir";
    const git =
      directory &&
      !location.subRepoPath &&
      info.is_parent_directory &&
      (match.is_git_repo || info.sub_repos.some((repo) => repo.path === match.path));
    if (git) {
      state.selectSubRepo(scopeKey, match.path);
    } else if (!directory) {
      const repo =
        !location.subRepoPath &&
        info.is_parent_directory &&
        info.sub_repos.find((item) => match.path.startsWith(item.path + "/"));
      if (repo) state.selectSubRepo(scopeKey, repo.path);
      props.onOpen(repo ? match.path.slice(repo.path.length + 1) : match.path);
    } else {
      const parts = match.path.split("/");
      state.expandDirs(
        scopeKey,
        parts.map((_, index) => parts.slice(0, index + 1).join("/")),
      );
      setInput("");
    }
  }
  const choices = [
    { value: "", label: info.root_name || t(($) => $.sourceCode.parent) },
    ...info.sub_repos.filter((repo) => repo.path).map((repo) => ({ value: repo.path, label: repo.path })),
  ];
  // A directory opened through the tree can be deeper than the discovery scan.
  const selected = location.subRepoPath;
  if (selected && !choices.some((choice) => choice.value === selected)) {
    choices.push({ value: selected, label: selected });
  }
  const placeholder = mode === "content" ? t(($) => $.sourceCode.searchContent) : t(($) => $.sourceCode.search);
  const minChars = mode === "content" ? 2 : 1;
  return (
    <>
      <div className="space-y-2 px-3 pb-2">
        {(info.is_parent_directory || selected) && choices.length > 1 && (
          <Select items={choices} value={location.subRepoPath ?? ""} onValueChange={(value) => {
            if (value !== null) useSourceCodeStore.getState().selectSubRepo(scopeKey, value);
          }}>
            <SelectTrigger size="sm" className="w-full text-label" aria-label={t(($) => $.sourceCode.subRepo)}>
              {location.subRepoPath ? <FolderGit2 /> : <Folder />}
              <SelectValue className="min-w-0 truncate" />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} className="w-max max-w-[min(90vw,28rem)]">
              {choices.map((choice) => (
                <SelectItem key={choice.value} value={choice.value} title={choice.label} className="data-selected:font-semibold">
                  <span className="block truncate">{choice.label}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="space-y-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                setSubmittedQuery(null);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown" && isSearching && !searchLoading && searchMatches.length > 0) {
                  event.preventDefault();
                  setHighlightedIndex((prev) => (prev + 1) % searchMatches.length);
                  return;
                }
                if (event.key === "ArrowUp" && isSearching && !searchLoading && searchMatches.length > 0) {
                  event.preventDefault();
                  setHighlightedIndex((prev) => (prev <= 0 ? searchMatches.length - 1 : prev - 1));
                  return;
                }
                if (event.key === "Enter") {
                  if (
                    isSearching &&
                    !searchLoading &&
                    highlightedIndex >= 0 &&
                    searchMatches[highlightedIndex]
                  ) {
                    event.preventDefault();
                    activateSearchMatch(searchMatches[highlightedIndex]!);
                    return;
                  }
                  setSubmittedQuery(input.trim());
                }
              }}
              aria-label={placeholder}
              placeholder={placeholder}
              className="h-7 bg-background pl-8 text-label md:text-label"
            />
          </div>
          <div className="grid grid-cols-2 gap-0.5 rounded-md bg-muted/70 p-0.5" role="group" aria-label={placeholder}>
            {(["filename", "content"] as const).map((candidate) => (
              <Button
                key={candidate}
                type="button"
                size="xs"
                variant="ghost"
                aria-pressed={mode === candidate}
                className="h-6 rounded-sm text-caption aria-pressed:bg-background aria-pressed:font-semibold aria-pressed:shadow-xs"
                onClick={() => {
                  setMode(candidate);
                  setSubmittedQuery(null);
                }}
              >
                {candidate === "filename"
                  ? t(($) => $.sourceCode.searchModeFilename)
                  : t(($) => $.sourceCode.searchModeContent)}
              </Button>
            ))}
          </div>
        </div>
      </div>
      <nav className="min-h-0 flex-1 overflow-auto px-2 pb-3 text-label" aria-label={t(($) => $.sourceCode.files)}>
        {!trimmed ? (
          <Directory {...props} path="" depth={0} />
        ) : trimmed.length < minChars ? (
          <p className="px-2 py-2 text-caption text-muted-foreground">{t(($) => $.sourceCode.searchMinChars)}</p>
        ) : mode === "content" ? (
          <ContentSearchResults
            {...props}
            query={effectiveQuery}
            loading={searchLoading}
            error={search.isError ? search.error : null}
            matches={searchMatches}
            highlightedIndex={highlightedIndex}
            onHoverIndex={setHighlightedIndex}
            truncated={search.data?.truncated}
            refNote={search.data?.ref_note}
            retry={search.refetch}
          />
        ) : (
          <Entries
            {...props}
            loading={searchLoading}
            failed={search.isError}
            entries={searchMatches}
            highlightedIndex={highlightedIndex}
            onHoverIndex={setHighlightedIndex}
            truncated={search.data?.truncated}
            retry={search.refetch}
            depth={0}
            onClear={() => setInput("")}
          />
        )}
      </nav>
    </>
  );
}

function ContentSearchResults({
  query,
  matches,
  highlightedIndex,
  onHoverIndex,
  loading,
  error,
  truncated,
  refNote,
  retry,
  scopeKey,
  info,
  location,
  onOpen,
}: TreeProps & {
  query: string;
  matches: SourceSearchMatch[];
  highlightedIndex?: number;
  onHoverIndex?: (index: number) => void;
  loading: boolean;
  error: unknown;
  truncated?: boolean;
  refNote?: "default_branch_only";
  retry: () => void;
}) {
  const { t } = useT("projects");
  const scope = useSourceCodeStore((state) => state.scopes[scopeKey] ?? EMPTY_SOURCE_SCOPE_STATE);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ match: SourceSearchMatch; flatIndex: number }>>();
    matches.forEach((match, flatIndex) => {
      const list = map.get(match.path);
      if (list) list.push({ match, flatIndex });
      else map.set(match.path, [{ match, flatIndex }]);
    });
    return Array.from(map.entries());
  }, [matches]);

  if (loading) return <p className="px-2 py-2 text-muted-foreground">{t(($) => $.sourceCode.loading)}</p>;
  if (error) {
    const code = errorCode(error);
    let message = t(($) => $.sourceCode.searchError);
    if (code === "remote_auth_required") message = t(($) => $.sourceCode.auth);
    else if (code === "rate_limited") message = t(($) => $.sourceCode.rateLimited);
    return (
      <div className="space-y-1.5 px-2 py-2 text-caption text-muted-foreground" role="alert">
        <p>{message}</p>
        <Button size="xs" variant="link" className="h-auto p-0" onClick={() => retry()}>
          {t(($) => $.sourceCode.retry)}
        </Button>
      </div>
    );
  }

  function openMatch(match: SourceSearchMatch) {
    const state = useSourceCodeStore.getState();
    const repo = !location.subRepoPath && info.is_parent_directory &&
      info.sub_repos.find((item) => match.path.startsWith(item.path + "/"));
    if (repo) state.selectSubRepo(scopeKey, repo.path);
    const resolvedPath = repo ? match.path.slice(repo.path.length + 1) : match.path;
    onOpen(resolvedPath, {
      line: match.line,
      fallbackText: match.line ? undefined : (match.preview || query),
    });
  }

  return (
    <div className="space-y-2">
      {refNote === "default_branch_only" && (
        <div
          role="note"
          className="flex items-start gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1.5 text-micro text-muted-foreground"
        >
          <Info className="mt-0.5 size-3 shrink-0" />
          <span>{t(($) => $.sourceCode.searchDefaultBranchOnly)}</span>
        </div>
      )}
      {grouped.length === 0 ? (
        <p className="px-2 py-2 text-muted-foreground">{t(($) => $.sourceCode.noContentMatches)}</p>
      ) : (
        <ul className="space-y-1.5">
          {grouped.map(([filePath, fileMatches]) => {
            const active = filePath === scope.activeFilePath;
            return (
              <li key={filePath} className="space-y-0.5">
                <div
                  className={cn(
                    "flex items-center gap-1.5 rounded px-1.5 py-1 text-caption text-muted-foreground",
                    active && "font-semibold text-foreground",
                  )}
                  title={filePath}
                >
                  <FileCode2 className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{filePath}</span>
                  <span className="shrink-0 font-mono text-micro opacity-75">{fileMatches.length}</span>
                </div>
                <ul className="space-y-0.5 pl-3">
                  {fileMatches.map(({ match, flatIndex }, idx) => {
                    const highlighted = flatIndex === highlightedIndex;
                    return (
                      <li key={`${filePath}:${match.line ?? "x"}:${idx}`}>
                        <button
                          type="button"
                          data-highlighted={highlighted || undefined}
                          onMouseEnter={() => onHoverIndex?.(flatIndex)}
                          onClick={() => openMatch(match)}
                          title={match.preview ?? match.path}
                          className={cn(
                            "flex w-full items-baseline gap-1.5 rounded-md px-1.5 py-1 text-left font-mono text-micro hover:bg-muted",
                            highlighted && "bg-accent font-medium text-foreground",
                          )}
                        >
                          {match.line !== undefined && (
                            <span className="shrink-0 tabular-nums text-faint-foreground">L{match.line}</span>
                          )}
                          <HighlightedPreview
                            preview={match.preview ?? match.name}
                            start={match.match_start}
                            end={match.match_end}
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
      {truncated && (
        <p className="px-2 py-1 text-caption text-muted-foreground">{t(($) => $.sourceCode.limited)}</p>
      )}
    </div>
  );
}

function HighlightedPreview({ preview, start, end }: { preview: string; start?: number; end?: number }) {
  if (
    start === undefined ||
    end === undefined ||
    start < 0 ||
    end <= start ||
    end > preview.length
  ) {
    return <span className="min-w-0 flex-1 truncate text-muted-foreground">{preview}</span>;
  }
  return (
    <span className="min-w-0 flex-1 truncate text-muted-foreground">
      {preview.slice(0, start)}
      <mark className="rounded-xs bg-brand/20 px-0.5 text-foreground">{preview.slice(start, end)}</mark>
      {preview.slice(end)}
    </span>
  );
}

function Directory({ path, depth, ...props }: TreeProps & { path: string; depth: number }) {
  const tree = useQuery({ ...sourceTreeOptions({ ...props.location, path }), retry: false });
  return <Entries {...props} loading={tree.isPending} failed={tree.isError} retry={tree.refetch}
    depth={depth} entries={tree.data?.entries ?? []} truncated={tree.data?.truncated} />;
}

function Entries({ entries, loading, failed, retry, depth, truncated, onClear, highlightedIndex, onHoverIndex, ...props }: TreeProps & {
  entries: SourceTreeEntry[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
  depth: number;
  truncated?: boolean;
  onClear?: () => void;
  highlightedIndex?: number;
  onHoverIndex?: (index: number) => void;
}) {
  const { t } = useT("projects");
  const { scopeKey, info, location, onOpen } = props;
  const scope = useSourceCodeStore((state) => state.scopes[scopeKey] ?? EMPTY_SOURCE_SCOPE_STATE);
  const indent = { paddingLeft: Math.min(depth, 8) * 12 + 6 };
  if (loading) return <p style={indent} className="py-2 text-muted-foreground">{t(($) => $.sourceCode.loading)}</p>;
  if (failed) return (
    <div style={indent} className="py-2 text-muted-foreground" role="alert">
      {t(($) => $.sourceCode.treeError)}
      <Button size="xs" variant="link" onClick={() => retry()}>{t(($) => $.sourceCode.retry)}</Button>
    </div>
  );
  return (
    <ul>
      {!entries.length && !truncated && <li className="py-2 text-muted-foreground" style={indent}>
        {onClear ? t(($) => $.sourceCode.noMatches) : t(($) => $.sourceCode.emptyDir)}
      </li>}
      {entries.map((entry, entryIndex) => {
        const directory = entry.kind === "dir";
        const git = directory && !location.subRepoPath && info.is_parent_directory &&
          (entry.is_git_repo || info.sub_repos.some((repo) => repo.path === entry.path));
        const expanded = directory && scope.expandedDirs.includes(entry.path);
        const active = entry.path === scope.activeFilePath;
        const highlighted = onClear !== undefined && entryIndex === highlightedIndex;
        const Icon = git ? FolderGit2 : directory ? (expanded ? FolderOpen : Folder) : FileCode2;
        function activate() {
          const state = useSourceCodeStore.getState();
          if (git) state.selectSubRepo(scopeKey, entry.path);
          else if (!directory) {
            const repo = onClear && !location.subRepoPath && info.is_parent_directory &&
              info.sub_repos.find((item) => entry.path.startsWith(item.path + "/"));
            if (repo) state.selectSubRepo(scopeKey, repo.path);
            onOpen(repo ? entry.path.slice(repo.path.length + 1) : entry.path);
          }
          else if (onClear) {
            const parts = entry.path.split("/");
            state.expandDirs(scopeKey, parts.map((_, index) => parts.slice(0, index + 1).join("/")));
            onClear();
          } else state.toggleDir(scopeKey, entry.path);
        }
        return (
          <li key={entry.path}>
            <button type="button" style={indent} title={entry.path} aria-current={active || undefined}
              data-highlighted={highlighted || undefined}
              aria-expanded={directory && !git && !onClear ? expanded : undefined}
              onMouseEnter={() => {
                if (onClear !== undefined) onHoverIndex?.(entryIndex);
              }}
              className={cn("flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left hover:bg-muted",
                active && "bg-brand/10 font-semibold text-foreground hover:bg-brand/15",
                highlighted && !active && "bg-accent font-medium text-foreground")}
              onClick={activate}>
              {directory ? <ChevronRight className={cn("size-3 shrink-0 text-muted-foreground", expanded && "rotate-90")} /> : <span className="w-3 shrink-0" />}
              <Icon className={cn("size-3.5 shrink-0 text-muted-foreground", git && "text-brand")} />
              <span className="min-w-0 flex-1 truncate">{onClear ? entry.path : entry.name}</span>
              {git && <GitBranch aria-label={t(($) => $.sourceCode.repo)} className="size-3 shrink-0 text-muted-foreground" />}
            </button>
            {expanded && !git && !onClear && <Directory {...props} path={entry.path} depth={depth + 1} />}
          </li>
        );
      })}
      {truncated && <li className="px-2 py-1 text-caption text-muted-foreground">{t(($) => $.sourceCode.limited)}</li>}
    </ul>
  );
}
