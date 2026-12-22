"use client";

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  ChevronDown, Copy, Files, FileCode2, Folder, GitBranch, GitCommitHorizontal, Link2, LockKeyhole, Search, X,
} from "lucide-react";
import { toast } from "sonner";
import { useWorkspacePaths } from "@multica/core/paths";
import {
  EMPTY_SOURCE_SCOPE_STATE, sourceBranchesOptions, sourceCommitsOptions, sourceDiffOptions, useSourceCodeStore,
} from "@multica/core/source-code";
import type { SourceFileContent, SourceInspection } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { copyText } from "@multica/ui/lib/clipboard";
import { cn } from "@multica/ui/lib/utils";
import { UnifiedDiffViewer } from "../code-review/unified-diff-viewer";
import { highlightBlock, languageForPath } from "../common/task-transcript/diff-highlight";
import { useT } from "../i18n";
import { SourceCodeSelectionSource } from "../selection-actions";
import type { SourceLocation } from "./source-code-workspace";
import { buildSourceAbsoluteUrl, formatSourcePathRef } from "./source-link";
import "../editor/styles/code.css";

export interface LineNavigation {
  jump: (line: number, endLine?: number) => void;
}

interface ViewerProps {
  scopeKey: string;
  info: SourceInspection;
  location: SourceLocation;
  file: UseQueryResult<SourceFileContent>;
  navigation: Ref<LineNavigation>;
  onOpenQuickOpen?: () => void;
}

export function SourceCodeViewer({ scopeKey, info, location, file, navigation, onOpenQuickOpen }: ViewerProps) {
  const { t } = useT("projects");
  const workspacePaths = useWorkspacePaths();
  const scope = useSourceCodeStore((state) => state.scopes[scopeKey] ?? EMPTY_SOURCE_SCOPE_STATE);
  const path = scope.activeFilePath;
  const git = info.is_git_repo === true || !!location.subRepoPath;
  const diff = git && scope.viewMode === "diff";
  const activeTab = useRef<HTMLButtonElement>(null);
  const [activeLines, setActiveLines] = useState<{ start: number; end: number } | null>(null);
  useEffect(() => {
    setActiveLines(null);
  }, [path, location.subRepoPath, location.ref]);
  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [path]);
  async function copy(value: string) {
    if (await copyText(value)) toast.success(t(($) => $.sourceCode.copied));
    else toast.error(t(($) => $.sourceCode.copyFailed));
  }
  const copyPathValue = path ? formatSourcePathRef(path, activeLines, location.subRepoPath) : "";
  const directLinkValue = path
    ? buildSourceAbsoluteUrl(
        workspacePaths.projectCode(location.projectId, {
          resourceId: location.resourceId,
          subRepo: location.subRepoPath,
          path,
          ref: location.ref,
          line: activeLines?.start,
          endLine: activeLines && activeLines.end > activeLines.start ? activeLines.end : undefined,
        }),
      )
    : "";
  return (
    <div className="@container flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-2 py-2">
        {git && (
          <>
            <RevisionPicker location={location} info={info} scopeKey={scopeKey} />
            <div className="flex shrink-0 gap-0.5 rounded-lg bg-muted/70 p-0.5">
              {(["code", "diff"] as const).map((view) => (
                <Button key={view} size="xs" variant="ghost" aria-pressed={scope.viewMode === view}
                  className="aria-pressed:bg-background aria-pressed:font-semibold aria-pressed:shadow-xs"
                  onClick={() => useSourceCodeStore.getState().setViewMode(scopeKey, view)}>
                  {view === "code" ? t(($) => $.sourceCode.code) : t(($) => $.sourceCode.diff)}
                </Button>
              ))}
            </div>
          </>
        )}
        {onOpenQuickOpen && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="source-quick-open-trigger"
            onClick={onOpenQuickOpen}
            className="ml-auto gap-1.5 px-2 text-caption text-muted-foreground hover:text-foreground"
            title={t(($) => $.sourceCode.quickOpenTitle)}
          >
            <Search className="size-3" aria-hidden="true" />
            <span className="hidden @md:inline">{t(($) => $.sourceCode.quickOpenButton)}</span>
            <kbd className="rounded border border-border bg-muted px-1 font-mono text-micro text-muted-foreground" aria-hidden="true">{"⌘P"}</kbd>
          </Button>
        )}
        <span className={cn("flex items-center gap-1.5 px-1 text-caption text-muted-foreground", !onOpenQuickOpen && "ml-auto")} title={t(($) => $.sourceCode.readOnly)}>
          <LockKeyhole className="size-3.5" />
          <span className="@max-[24rem]:sr-only">{t(($) => $.sourceCode.readOnly)}</span>
        </span>
      </div>
      {scope.openTabs.length > 0 && (
        <div className="flex shrink-0 overflow-x-auto border-b bg-muted/30 text-label">
          {scope.openTabs.map((tab) => (
            <div key={tab.path} className={cn("flex max-w-52 shrink-0 items-center gap-1 border-r px-1 text-muted-foreground hover:text-foreground",
              tab.path === path && "bg-background font-medium text-foreground shadow-[inset_0_-2px_0_var(--brand)]")}>
              <button type="button" className="flex min-w-0 items-center gap-2 py-2 pr-1 pl-2" title={tab.path}
                ref={tab.path === path ? activeTab : undefined} aria-current={tab.path === path || undefined}
                onClick={() => useSourceCodeStore.getState().setActiveFile(scopeKey, tab.path)}>
                <FileCode2 className="size-3.5 shrink-0" /><span className="truncate">{tab.name}</span>
              </button>
              <Button size="icon-xs" variant="ghost" aria-label={t(($) => $.sourceCode.closeFile, { name: tab.path })}
                onClick={() => useSourceCodeStore.getState().closeFile(scopeKey, tab.path)}><X /></Button>
            </div>
          ))}
        </div>
      )}
      {path && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border/60 py-1 pr-2 pl-4 text-label text-muted-foreground">
          <span className="min-w-0 flex-1 truncate text-left" title={path} dir="rtl"><bdi dir="ltr">{path.split("/").join(" / ")}</bdi></span>
          {activeLines && (
            <span className="shrink-0 rounded bg-brand/10 px-1.5 py-0.5 font-mono text-micro text-brand tabular-nums">
              {activeLines.end > activeLines.start
                ? `L${activeLines.start}-L${activeLines.end}`
                : `L${activeLines.start}`}
            </span>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            title={activeLines ? t(($) => $.sourceCode.copyPathWithLine) : t(($) => $.sourceCode.copyPath)}
            aria-label={activeLines ? t(($) => $.sourceCode.copyPathWithLine) : t(($) => $.sourceCode.copyPath)}
            onClick={() => copy(copyPathValue)}
          >
            <Files className="size-3.5" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            title={t(($) => $.sourceCode.copyLink)}
            aria-label={t(($) => $.sourceCode.copyLink)}
            onClick={() => copy(directLinkValue)}
          >
            <Link2 className="size-3.5" />
          </Button>
          {!diff && file.isSuccess && !file.data.is_binary && !file.data.truncated && (
            <Button size="icon-sm" variant="ghost" title={t(($) => $.sourceCode.copyCode)} aria-label={t(($) => $.sourceCode.copyCode)} onClick={() => copy(file.data.content)}>
              <Copy className="size-3.5" />
            </Button>
          )}
        </div>
      )}
      {diff ? <SourceDiff location={location} path={path ?? undefined} /> : path ? (
        <FilePreview
          key={JSON.stringify([location.subRepoPath, location.ref, path])}
          file={file}
          path={path}
          location={location}
          navigation={navigation}
          onTargetChange={setActiveLines}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
          <FileCode2 className="size-7" />{t(($) => $.sourceCode.openFile)}
        </div>
      )}
    </div>
  );
}

function RevisionPicker({ location, scopeKey, info }: Pick<ViewerProps, "location" | "scopeKey" | "info">) {
  const { t } = useT("projects");
  const [menu, setMenu] = useState<"branches" | "commits" | null>(null);
  const branches = useQuery({ ...sourceBranchesOptions({ ...location, enabled: menu === "branches" }), retry: false });
  const commits = useQuery({ ...sourceCommitsOptions({ ...location, enabled: menu === "commits" }), retry: false });
  const branch = location.subRepoPath
    ? info.sub_repos.find((repo) => repo.path === location.subRepoPath)?.current_branch
    : info.current_branch || info.default_branch;
  const local = location.kind === "local_directory";
  const workingCopy = t(($) => $.sourceCode.workingCopy);
  const label = location.ref || branch || (local ? workingCopy : t(($) => $.sourceCode.branch));
  const select = (ref: string | null) => useSourceCodeStore.getState().selectRef(scopeKey, ref);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <DropdownMenu onOpenChange={(open) => setMenu(open ? "branches" : null)}>
        <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="min-w-0 shrink" />}
          aria-label={t(($) => $.sourceCode.branch)} title={label}>
          <GitBranch /><span className="truncate">{/^[\da-f]{40}$/i.test(label) ? label.slice(0, 8) : label}</span><ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-80 max-w-[min(90vw,22rem)]">
          {local && <DropdownMenuItem className={cn(!location.ref && "font-semibold")} onClick={() => select(null)}><Folder />{workingCopy}</DropdownMenuItem>}
          {branches.isPending && <DropdownMenuItem disabled>{t(($) => $.sourceCode.loading)}</DropdownMenuItem>}
          {branches.isSuccess && !branches.data.branches.length && <DropdownMenuItem disabled>{t(($) => $.sourceCode.noBranches)}</DropdownMenuItem>}
          {branches.isError && <DropdownMenuItem onClick={() => void branches.refetch()}>{t(($) => $.sourceCode.versionsError)} · {t(($) => $.sourceCode.retry)}</DropdownMenuItem>}
          {branches.data?.branches.map((item) => (
            <DropdownMenuItem key={item.name} onClick={() => select(item.name)} className={cn(item.name === label && (!local || location.ref) && "font-semibold")}>
              <GitBranch /><span className="truncate" title={item.name}>{item.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu onOpenChange={(open) => setMenu(open ? "commits" : null)}>
        <DropdownMenuTrigger render={<Button size="sm" variant="ghost" />} aria-label={t(($) => $.sourceCode.commit)} title={t(($) => $.sourceCode.commit)}>
          <GitCommitHorizontal /><span className="@max-[28rem]:sr-only">{t(($) => $.sourceCode.commit)}</span><ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-80 max-w-[min(90vw,26rem)]">
          {commits.isPending && <DropdownMenuItem disabled>{t(($) => $.sourceCode.loading)}</DropdownMenuItem>}
          {commits.isSuccess && !commits.data.commits.length && <DropdownMenuItem disabled>{t(($) => $.sourceCode.noCommits)}</DropdownMenuItem>}
          {commits.isError && <DropdownMenuItem onClick={() => void commits.refetch()}>{t(($) => $.sourceCode.versionsError)} · {t(($) => $.sourceCode.retry)}</DropdownMenuItem>}
          {commits.data?.commits.map((item) => (
            <DropdownMenuItem key={item.sha} onClick={() => select(item.sha)} title={item.message}>
              <span className="font-mono text-caption text-muted-foreground">{item.short_sha}</span>
              <span className="truncate">{item.message.split("\n")[0]}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function FilePreview({
  file,
  path,
  location,
  navigation,
  onTargetChange,
}: Pick<ViewerProps, "file" | "location" | "navigation"> & {
  path: string;
  onTargetChange?: (range: { start: number; end: number } | null) => void;
}) {
  const { t } = useT("projects");
  let message: string;
  if (file.isPending) message = t(($) => $.sourceCode.loading);
  else if (file.isError) message = t(($) => $.sourceCode.fileError);
  else if (file.data.is_binary) message = t(($) => $.sourceCode.binary);
  else if (file.data.truncated) message = t(($) => $.sourceCode.large);
  else if (!file.data.content) message = t(($) => $.sourceCode.emptyFile);
  else {
    return (
      <CodeLines
        content={file.data.content}
        language={languageForPath(path)}
        path={path}
        location={location}
        navigation={navigation}
        onTargetChange={onTargetChange}
      />
    );
  }
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-muted-foreground">
      {message}
      {file.isError && <Button size="sm" variant="outline" onClick={() => void file.refetch()}>{t(($) => $.sourceCode.retry)}</Button>}
    </div>
  );
}

const DEFAULT_CODE_LINE_HEIGHT = 21;

function measureCodeLineHeight(frame: HTMLDivElement | null): number {
  if (!frame || typeof window === "undefined") return DEFAULT_CODE_LINE_HEIGHT;
  const computed = Number.parseFloat(window.getComputedStyle(frame).lineHeight);
  return Number.isFinite(computed) && computed > 0 ? computed : DEFAULT_CODE_LINE_HEIGHT;
}

function CodeLines({
  content,
  language,
  path,
  location,
  navigation,
  onTargetChange,
}: {
  content: string;
  language?: string;
  path: string;
  location: SourceLocation;
  navigation: Ref<LineNavigation>;
  onTargetChange?: (range: { start: number; end: number } | null) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const codeFrameRef = useRef<HTMLDivElement>(null);
  const [lineHeight, setLineHeight] = useState(DEFAULT_CODE_LINE_HEIGHT);
  const [target, setTarget] = useState<{ start: number; end: number } | null>(null);
  const source = content.replace(/\r\n/g, "\n").replace(/\n$/, "");
  // Keep the DOM small for generated files by rendering the gutter and code
  // as two continuous blocks with the same line height, even for deep jumps.
  const lineCount = useMemo(() => (source.match(/\n/g)?.length ?? 0) + 1, [source]);
  const lineNumbers = useMemo(() => {
    return Array.from({ length: lineCount }, (_, index) => index + 1).join("\n");
  }, [lineCount]);
  const html = useMemo(() => language && source.length <= 200_000 ? highlightBlock(source, language) : null, [source, language]);
  // Memoize dangerouslySetInnerHTML so parent re-renders never collapse an active text selection.
  const highlightedMarkup = useMemo(() => (html === null ? null : { __html: html }), [html]);
  useImperativeHandle(navigation, () => ({
    jump(line, endLine) {
      const element = scroller.current;
      const measuredLineHeight = measureCodeLineHeight(codeFrameRef.current);
      setLineHeight(measuredLineHeight);
      const clampedStart = Math.max(1, Math.min(line, lineCount));
      const clampedEnd = endLine && endLine >= clampedStart ? Math.min(endLine, lineCount) : clampedStart;
      if (element) {
        element.scrollTop = Math.max(0, (clampedStart - 1) * measuredLineHeight - element.clientHeight / 3);
        element.scrollLeft = 0;
      }
      const next = { start: clampedStart, end: clampedEnd };
      setTarget(next);
      onTargetChange?.(next);
    },
  }), [lineCount, onTargetChange]);
  return (
    <div className="min-h-0 flex-1 overflow-auto" ref={scroller}>
      <div ref={codeFrameRef} className="transcript-code relative my-3 flex w-max min-w-full font-mono text-label leading-[21px] whitespace-pre [font-variant-ligatures:none]">
        {target && (
          <div
            aria-hidden
            data-testid="source-line-highlight"
            className="pointer-events-none absolute inset-x-0 bg-brand/10"
            style={{
              top: (target.start - 1) * lineHeight,
              height: (target.end - target.start + 1) * lineHeight,
            }}
          />
        )}
        <span className="sticky left-0 z-10 border-r bg-background px-4 text-right text-muted-foreground tabular-nums select-none" aria-hidden>{lineNumbers}</span>
        <SourceCodeSelectionSource
          projectId={location.projectId}
          resourceId={location.resourceId}
          sourceKind={location.kind}
          path={path}
          subRepoPath={location.subRepoPath}
          refName={location.ref}
          className="min-w-0 flex-1"
        >
          {highlightedMarkup === null ? <code className="block px-4">{source}</code> : (
            // Only the lowlight serializer emits HTML. It escapes all source text.
            <code className="hljs block px-4" dangerouslySetInnerHTML={highlightedMarkup} />
          )}
        </SourceCodeSelectionSource>
      </div>
    </div>
  );
}

function SourceDiff({ location, path }: { location: SourceLocation; path?: string }) {
  const { t } = useT("projects");
  const diff = useQuery({ ...sourceDiffOptions({ ...location, path }), retry: false });
  if (diff.isPending || diff.isError || !diff.data?.files.length) {
    return (
      <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
        {diff.isPending ? t(($) => $.sourceCode.loading) : diff.isError ? t(($) => $.sourceCode.diffError) : t(($) => $.sourceCode.noDiff)}
        {diff.isError && <Button size="sm" variant="outline" onClick={() => void diff.refetch()}>{t(($) => $.sourceCode.retry)}</Button>}
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {diff.data.files.map((item) => (
        <div key={item.path}>
          <div className="flex items-center gap-2 bg-muted/40 px-4 py-2 text-label">
            <span className="min-w-0 flex-1 truncate" title={item.path}>{item.path}</span>
            {item.truncated && <span>{t(($) => $.sourceCode.limited)}</span>}
            <span className="font-mono text-success">+{item.additions}</span>
            <span className="font-mono text-destructive">-{item.deletions}</span>
          </div>
          <UnifiedDiffViewer mode="unified" path={item.path} patch={item.patch} isBinary={item.is_binary} truncated={item.truncated} />
        </div>
      ))}
    </div>
  );
}
