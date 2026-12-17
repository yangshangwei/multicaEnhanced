"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, FileCode2, Folder, FolderGit2, FolderOpen, GitBranch, Search } from "lucide-react";
import {
  EMPTY_SOURCE_SCOPE_STATE, sourceSearchOptions, sourceTreeOptions, useSourceCodeStore,
} from "@multica/core/source-code";
import type { SourceInspection, SourceTreeEntry } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useT } from "../i18n";
import type { SourceLocation } from "./source-code-workspace";

interface TreeProps {
  scopeKey: string;
  location: SourceLocation;
  info: SourceInspection;
  onOpen: (path: string) => void;
}

export function SourceTreePanel(props: TreeProps) {
  const { location, info, scopeKey } = props;
  const { t } = useT("projects");
  const [input, setInput] = useState("");
  const query = useDebouncedValue(input.trim(), 250);
  const search = useQuery({ ...sourceSearchOptions({ ...location, query }), retry: false });
  const choices = [
    { value: "", label: info.root_name || t(($) => $.sourceCode.parent) },
    ...info.sub_repos.filter((repo) => repo.path).map((repo) => ({ value: repo.path, label: repo.path })),
  ];
  // A directory opened through the tree can be deeper than the discovery scan.
  const selected = location.subRepoPath;
  if (selected && !choices.some((choice) => choice.value === selected)) {
    choices.push({ value: selected, label: selected });
  }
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
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" value={input} onChange={(event) => setInput(event.target.value)}
            aria-label={t(($) => $.sourceCode.search)} placeholder={t(($) => $.sourceCode.search)}
            className="h-7 bg-background pl-8 text-label md:text-label" />
        </div>
      </div>
      <nav className="min-h-0 flex-1 overflow-auto px-2 pb-3 text-label" aria-label={t(($) => $.sourceCode.files)}>
        {!input.trim() ? <Directory {...props} path="" depth={0} /> : (
          <Entries {...props} loading={input.trim() !== query || search.isPending} failed={search.isError}
            entries={search.data?.matches ?? []} truncated={search.data?.truncated}
            retry={search.refetch} depth={0} onClear={() => setInput("")} />
        )}
      </nav>
    </>
  );
}

function Directory({ path, depth, ...props }: TreeProps & { path: string; depth: number }) {
  const tree = useQuery({ ...sourceTreeOptions({ ...props.location, path }), retry: false });
  return <Entries {...props} loading={tree.isPending} failed={tree.isError} retry={tree.refetch}
    depth={depth} entries={tree.data?.entries ?? []} truncated={tree.data?.truncated} />;
}

function Entries({ entries, loading, failed, retry, depth, truncated, onClear, ...props }: TreeProps & {
  entries: SourceTreeEntry[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
  depth: number;
  truncated?: boolean;
  onClear?: () => void;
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
      {entries.map((entry) => {
        const directory = entry.kind === "dir";
        const git = directory && !location.subRepoPath && info.is_parent_directory &&
          (entry.is_git_repo || info.sub_repos.some((repo) => repo.path === entry.path));
        const expanded = directory && scope.expandedDirs.includes(entry.path);
        const active = entry.path === scope.activeFilePath;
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
              aria-expanded={directory && !git && !onClear ? expanded : undefined}
              className={cn("flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left hover:bg-muted",
                active && "bg-brand/10 font-semibold text-foreground hover:bg-brand/15")}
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
