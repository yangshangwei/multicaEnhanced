"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Folder, FolderGit2, FolderPlus, Loader2, LockKeyhole, RefreshCw } from "lucide-react";
import { ApiError, errorCode } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { runtimeListOptions } from "@multica/core/runtimes";
import {
  EMPTY_SOURCE_SCOPE_STATE, getLocalSourceCodeAdapter, sourceCodeKeys, sourceFileOptions,
  sourceInspectionOptions, useSourceCodeStore,
} from "@multica/core/source-code";
import type { ProjectResource, SourceCodeKind, SourceInspection } from "@multica/core/types";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@multica/ui/components/ui/resizable";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import { githubShortLabel } from "../common/github-url";
import { languageForPath } from "../common/task-transcript/diff-highlight";
import { useT } from "../i18n";
import { AppLink } from "../navigation";
import { useLocalDaemonStatus } from "../platform/use-local-daemon-status";
import { buildRuntimeMachines } from "../runtimes/components/runtime-machines";
import { extractCodeOutline } from "./outline";
import { SourceCodeViewer, type LineNavigation } from "./source-code-viewer";
import { SourceOutlinePanel } from "./source-outline-panel";
import { SourceQuickOpenDialog } from "./source-quick-open-dialog";
import { SourceTreePanel, type SourceOpenTarget } from "./source-tree-panel";

export interface SourceCodeWorkspaceProps {
  projectId: string;
  projectName: string;
  sources: ProjectResource[];
  mode: "page" | "drawer";
  scopeKey: string;
  onAddSource?: () => void;
  initialSelection?: {
    resourceId?: string;
    subRepo?: string;
    path?: string;
    ref?: string;
    line?: number;
    endLine?: number;
  };
}

export interface SourceLocation {
  wsId: string;
  projectId: string;
  resourceId: string;
  kind: SourceCodeKind;
  subRepoPath?: string;
  ref?: string;
}

function sourceDetails(resource: ProjectResource) {
  const ref = resource.resource_ref;
  const daemonId = ref && "daemon_id" in ref && typeof ref.daemon_id === "string" ? ref.daemon_id : null;
  const url = ref && "url" in ref && typeof ref.url === "string" ? ref.url : "";
  const path = ref && "local_path" in ref && typeof ref.local_path === "string" ? ref.local_path : "";
  const label = ref && "label" in ref && typeof ref.label === "string" ? ref.label : "";
  return {
    value: resource.id,
    kind: resource.resource_type,
    label: resource.label || label || githubShortLabel(url) || path.split(/[\\/]/).filter(Boolean).pop() || resource.id,
    daemonId,
  };
}

function relativePath(path?: string) {
  if (!path || /^[A-Za-z]:|[\\\0]/.test(path)) return undefined;
  return path.split("/").every((part) => part && part !== ".." && part !== ".") ? path : undefined;
}

function SourceUnavailable({ info, error, onRetry }: {
  info?: SourceInspection;
  error: unknown;
  onRetry: () => void;
}) {
  const { t } = useT("projects");
  const code = errorCode(error) ?? info?.error_code ?? info?.availability;
  const locked = code === "other_device";
  let message = t(($) => $.sourceCode.unavailable);
  switch (code) {
    case "other_device": message = t(($) => $.sourceCode.locked); break;
    case "remote_auth_required": message = t(($) => $.sourceCode.auth); break;
    case "unsupported_remote_provider":
    case "unsupported_remote": message = t(($) => $.sourceCode.unsupported); break;
    case "rate_limited": message = t(($) => $.sourceCode.rateLimited); break;
    case "permission_denied": message = t(($) => $.sourceCode.forbidden); break;
    case "daemon_offline": message = t(($) => $.sourceCode.offline); break;
    case "network_error": message = t(($) => $.sourceCode.networkError); break;
    case "session_unavailable": message = t(($) => $.sourceCode.sessionUnavailable); break;
    case "not_found": message = t(($) => $.sourceCode.notFound); break;
    default:
      if (error instanceof ApiError && error.status === 403) message = t(($) => $.sourceCode.forbidden);
  }
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-5 text-center text-body text-muted-foreground">
      {locked ? <LockKeyhole className="size-6" /> : <AlertCircle className="size-6" />}
      <p className="font-medium">{message}</p>
      {locked && <p className="max-w-sm text-label [overflow-wrap:anywhere]">
        {info?.device_name ? t(($) => $.sourceCode.lockedDevice, { device: info.device_name }) : t(($) => $.sourceCode.lockedHint)}
      </p>}
      <Button variant="outline" size="sm" onClick={onRetry}><RefreshCw />{t(($) => $.sourceCode.rescan)}</Button>
    </div>
  );
}

export function SourceCodeWorkspace(props: SourceCodeWorkspaceProps) {
  const { t } = useT("projects");
  const paths = useWorkspacePaths();
  if (props.sources.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center text-body">
        <FolderPlus className="size-7 text-muted-foreground" />
        <p>{t(($) => $.sourceCode.noSource)}</p>
        {props.onAddSource ? (
          <Button onClick={props.onAddSource}>
            {t(($) => $.sourceCode.addSource)}
          </Button>
        ) : (
          <AppLink className={buttonVariants()} href={paths.projectDetail(props.projectId)}>
            {t(($) => $.sourceCode.addSource)}
          </AppLink>
        )}
      </div>
    );
  }
  return <BoundSourceWorkspace key={props.scopeKey} {...props} />;
}

function BoundSourceWorkspace({ projectId, projectName, sources, mode, scopeKey, initialSelection }: SourceCodeWorkspaceProps) {
  const { t } = useT("projects");
  const wsId = useWorkspaceId();
  const client = useQueryClient();
  const daemon = useLocalDaemonStatus();
  const scope = useSourceCodeStore((state) => state.scopes[scopeKey] ?? EMPTY_SOURCE_SCOPE_STATE);
  const options = useMemo(() => sources.map(sourceDetails), [sources]);
  const localDaemonId = getLocalSourceCodeAdapter() ? daemon.daemonId : null;
  const candidates = useMemo(() => options.filter((item) =>
    item.kind === "github_repo" || (localDaemonId && item.daemonId === localDaemonId),
  ), [localDaemonId, options]);
  const preferred = candidates[0] ?? options[0]!;
  const target = options.find((item) => item.value === initialSelection?.resourceId);
  const current = options.find((item) => item.value === scope.resourceId);
  const currentId = current?.value;
  const source = current ?? target ?? preferred;
  const local = source.kind === "local_directory";
  const runtime = useQuery({ ...runtimeListOptions(wsId), enabled: local && !!wsId && localDaemonId !== source.daemonId });
  const deviceName = useMemo(() => {
    if (!source.daemonId || !runtime.data) return undefined;
    return buildRuntimeMachines(runtime.data, { now: Date.now(), localDaemonId })
      .find((machine) => machine.daemonId === source.daemonId)?.title;
  }, [runtime.data, localDaemonId, source.daemonId]);
  const inspection = useQuery({
    ...sourceInspectionOptions({
      wsId, projectId, resourceId: source.value, kind: source.kind, rootName: source.label,
      localDaemonId: local ? localDaemonId : null, localDaemonRunning: local ? daemon.running : undefined,
      resourceDaemonId: source.daemonId, deviceName,
    }),
    retry: false,
  });
  const { subRepo, path, ref, resourceId, line, endLine } = initialSelection ?? {};
  const targetId = target?.value;
  const previousSelection = useRef<string | null>(null);
  const findingDefault = useRef(!current && !target && !path && !ref && !subRepo);
  const [pendingTarget, setPendingTarget] = useState<(SourceOpenTarget & { path: string; nonce: number }) | null>(null);
  const targetNonce = useRef(0);
  useEffect(() => {
    const state = useSourceCodeStore.getState();
    const request = JSON.stringify([resourceId, subRepo, path, ref, line, endLine]);
    const applySelection = previousSelection.current !== request && !!(resourceId || subRepo || path || ref || line);
    previousSelection.current = request;
    if (!currentId || applySelection) state.selectResource(scopeKey, targetId ?? preferred.value);
    if (applySelection && (!resourceId || targetId)) {
      findingDefault.current = false;
      state.selectSubRepo(scopeKey, relativePath(subRepo) ?? "");
      state.selectRef(scopeKey, ref ?? null);
      const file = relativePath(path);
      if (file) {
        state.openFile(scopeKey, file);
        if (line && line > 0) {
          targetNonce.current += 1;
          setPendingTarget({ path: file, line, endLine, nonce: targetNonce.current });
        }
      }
    }
  }, [currentId, targetId, preferred.value, resourceId, subRepo, path, ref, line, endLine, scopeKey]);

  // Probe candidates one at a time, and never replace a user's chosen source
  // on a later refresh failure. The desktop daemon ID may arrive after mount.
  useEffect(() => {
    if (!findingDefault.current || !currentId || inspection.isPending) return;
    if (inspection.data?.availability === "accessible" && !inspection.isError) {
      findingDefault.current = false;
      return;
    }
    const index = candidates.findIndex((item) => item.value === currentId);
    const next = candidates[index + 1];
    if (next) useSourceCodeStore.getState().selectResource(scopeKey, next.value);
  }, [candidates, currentId, inspection.data, inspection.isPending, inspection.isError, scopeKey]);

  function rescan() {
    void client.invalidateQueries({ queryKey: sourceCodeKeys.all(wsId, projectId) });
  }
  const info = inspection.data;
  const picker = (
    <div className="flex min-w-0 items-center gap-1 p-2">
      <Select items={options} value={source.value} onValueChange={(id) => {
        findingDefault.current = false;
        if (id) useSourceCodeStore.getState().selectResource(scopeKey, id);
      }}>
        <SelectTrigger size="sm" className="min-w-0 flex-1 border-transparent font-medium hover:bg-muted" aria-label={t(($) => $.sourceCode.source)} title={source.label}>
          {info?.is_git_repo || !local ? <FolderGit2 /> : <Folder />}
          <SelectValue className="min-w-0 truncate" />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false} className="w-max max-w-[min(90vw,28rem)]">
          {options.map((item) => (
            <SelectItem key={item.value} value={item.value} className="data-selected:font-semibold" title={item.label}>
              <span className="block truncate">{item.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {info?.availability === "accessible" && !inspection.isError && (
        <Button variant="ghost" size="icon-sm" aria-label={t(($) => $.sourceCode.rescan)} title={t(($) => $.sourceCode.rescan)} onClick={rescan}>
          <RefreshCw className="size-3.5" />
        </Button>
      )}
    </div>
  );
  if (inspection.isPending || inspection.isError || info?.availability !== "accessible" || !current) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="max-w-xs">{picker}</div>
        {inspection.isPending || !current ? (
          <div role="status" className="flex flex-1 items-center justify-center gap-2 text-body text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />{t(($) => $.sourceCode.scanning)}
          </div>
        ) : <SourceUnavailable info={info} error={inspection.error} onRetry={rescan} />}
      </div>
    );
  }
  const location: SourceLocation = {
    projectId, wsId, resourceId: source.value, kind: source.kind,
    subRepoPath: local ? scope.subRepoPath || undefined : undefined,
    ref: scope.selectedRef ?? undefined,
  };
  return <SourceLayout key={source.value} mode={mode} projectName={projectName} scopeKey={scopeKey}
    info={info} location={location} picker={picker} initialTarget={pendingTarget} />;
}

function findFallbackLine(content: string, fallbackText: string): number | undefined {
  const needle = fallbackText.trim().toLowerCase();
  if (!needle) return undefined;
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index++) {
    if ((lines[index] ?? "").toLowerCase().includes(needle)) return index + 1;
  }
  return undefined;
}

function SourceLayout({ mode, projectName, scopeKey, info, location, picker, initialTarget }: {
  mode: SourceCodeWorkspaceProps["mode"];
  projectName: string;
  scopeKey: string;
  info: SourceInspection;
  location: SourceLocation;
  picker: ReactNode;
  initialTarget?: (SourceOpenTarget & { path: string; nonce: number }) | null;
}) {
  const { t } = useT("projects");
  const scope = useSourceCodeStore((state) => state.scopes[scopeKey] ?? EMPTY_SOURCE_SCOPE_STATE);
  const path = scope.activeFilePath ?? "";
  const file = useQuery({
    ...sourceFileOptions({ ...location, path, enabled: scope.viewMode === "code" }),
    retry: false,
  });
  const outline = useMemo(() => {
    if (file.isError || !file.data || file.data.is_binary || file.data.truncated || scope.viewMode !== "code") return [];
    return extractCodeOutline(file.data.content, languageForPath(path));
  }, [file.isError, file.data, path, scope.viewMode]);
  const navigation = useRef<LineNavigation>(null);
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1024);
  const [showFiles, setShowFiles] = useState(!path);
  const [quickOpen, setQuickOpen] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<(SourceOpenTarget & { path: string; nonce: number }) | null>(null);
  const localNonce = useRef(0);
  const appliedNonce = useRef<number | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setQuickOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
  useEffect(() => {
    if (initialTarget) setPendingTarget(initialTarget);
  }, [initialTarget]);
  useEffect(() => {
    if (!pendingTarget || scope.viewMode !== "code") return;
    if (pendingTarget.path !== path || !file.isSuccess || file.data.is_binary || file.data.truncated) return;
    if (appliedNonce.current === pendingTarget.nonce) return;
    const resolvedLine = pendingTarget.line ?? (pendingTarget.fallbackText ? findFallbackLine(file.data.content, pendingTarget.fallbackText) : undefined);
    appliedNonce.current = pendingTarget.nonce;
    if (resolvedLine && resolvedLine > 0) {
      navigation.current?.jump(resolvedLine, pendingTarget.endLine);
    }
  }, [pendingTarget, path, scope.viewMode, file.isSuccess, file.data]);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = width < 540;
  const full = mode === "page" && width >= 790;
  const tree = (
    <div className="flex h-full min-h-0 flex-col bg-muted/20">
      {picker}
      <SourceTreePanel location={location} info={info} scopeKey={scopeKey}
        onOpen={(filePath, target) => {
          useSourceCodeStore.getState().openFile(scopeKey, filePath);
          setShowFiles(false);
          if (target && (target.line || target.fallbackText)) {
            localNonce.current += 1;
            setPendingTarget({ ...target, path: filePath, nonce: -localNonce.current });
          } else {
            setPendingTarget(null);
          }
        }} />
    </div>
  );
  const viewer = (
    <SourceCodeViewer
      location={location}
      info={info}
      scopeKey={scopeKey}
      file={file}
      navigation={navigation}
      onOpenQuickOpen={() => setQuickOpen(true)}
    />
  );
  return (
    <div ref={container} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-body">
      <SourceQuickOpenDialog
        open={quickOpen}
        onOpenChange={setQuickOpen}
        scopeKey={scopeKey}
        info={info}
        location={location}
        onOpenFile={(filePath) => {
          useSourceCodeStore.getState().openFile(scopeKey, filePath);
          setShowFiles(false);
          setPendingTarget(null);
        }}
      />
      {narrow ? (
        <>
          <div className="flex shrink-0 items-center gap-1 border-b p-1.5">
            <Button size="sm" variant={showFiles ? "secondary" : "ghost"} aria-pressed={showFiles} onClick={() => setShowFiles(true)}>
              {t(($) => $.sourceCode.files)}
            </Button>
            <Button size="sm" variant={showFiles ? "ghost" : "secondary"} aria-pressed={!showFiles} onClick={() => setShowFiles(false)}>
              {t(($) => $.sourceCode.code)}
            </Button>
          </div>
          <div className="min-h-0 flex-1">{showFiles ? tree : viewer}</div>
        </>
      ) : (
        <ResizablePanelGroup orientation="horizontal">
          <ResizablePanel minSize={164} defaultSize={full ? "23%" : "33%"} maxSize="48%">{tree}</ResizablePanel>
          <ResizableHandle className="z-10 before:bg-border/70" />
          <ResizablePanel minSize={285}>{viewer}</ResizablePanel>
          {full && <ResizableHandle className="z-10 before:bg-border/70" />}
          {full && (
            <ResizablePanel minSize={150} defaultSize="19%" maxSize="35%">
              <SourceOutlinePanel projectName={projectName} info={info} subRepo={location.subRepoPath}
                outline={outline} onJump={(line) => navigation.current?.jump(line)} />
            </ResizablePanel>
          )}
        </ResizablePanelGroup>
      )}
    </div>
  );
}
