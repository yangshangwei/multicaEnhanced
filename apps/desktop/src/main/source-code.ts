import { constants } from "node:fs";
import { access, lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, posix, relative } from "node:path";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { parseWithFallback } from "@multica/core/api/schema";
import { ListProjectResourcesResponseSchema } from "@multica/core/api/project-resource-schemas";
import type { ListProjectResourcesResponse } from "@multica/core/types/project";
import type {
  SourceCodeAvailability, SourceFileContent, SourceInspection, SourceSearchMatch,
  SourceSearchMode, SourceSearchResponse, SourceSubRepo, SourceTreeEntry,
} from "@multica/core/types/source-code";
import type { LocalSourceCodeAdapter, LocalSourceCodeRequestBase } from "@multica/core/source-code/transport";
import {
  clipContentPreview, gitBranches, gitCommits, gitDiff, gitDirectory, gitFile, gitGrep, gitIdentity, gitTree, hasGitRoot,
} from "./source-code-git";

const maxFileSize = 1024 * 1024;
const maxTreeEntries = 2_000;
const maxMatches = 100;
const maxBindingBytes = 2 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Keep discovery depth, count and ignored names aligned with code_review_snapshot.go.
const skipped = new Set([
  ".git", "node_modules", "vendor", "target", "dist", "build", "out", ".next", ".nuxt",
  ".turbo", ".cache", ".venv", "venv", "__pycache__", ".idea", ".vscode", ".trellis", ".gradle", ".mvn",
]);

interface SourceSession {
  apiUrl: string;
  token: string;
  daemonId: string;
  isCurrent(): boolean;
}

function checkSession(session: SourceSession) {
  if (!session.isCurrent()) throw new Error("permission_denied");
}

function validatePath(path: string): void {
  if (typeof path !== "string" || path.length > 4096 || /[\0\\:]/.test(path)) {
    throw new Error("invalid_path");
  }
  if (!path) return;
  for (const part of path.split("/")) {
    if (!part || part === "." || part === ".." || part.toLowerCase() === ".git" ||
        (process.platform === "win32" && /[. ]$/.test(part))) throw new Error("invalid_path");
  }
}

function connectionFailed(): never {
  throw new Error("network_error");
}

async function readBindings(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("permission_denied");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read().catch(connectionFailed);
    if (chunk.done) break;
    size += chunk.value.length;
    if (size > maxBindingBytes) {
      await reader.cancel();
      throw new Error("permission_denied");
    }
    chunks.push(chunk.value);
  }
  return parseWithFallback<ListProjectResourcesResponse | null>(
    JSON.parse(Buffer.concat(chunks).toString("utf8")), ListProjectResourcesResponseSchema, null,
    { endpoint: "GET /api/projects/:id/resources", redact: true },
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.message === "aborted");
}

function createAbortError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

async function boundRoot(
  session: SourceSession,
  request: LocalSourceCodeRequestBase,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw createAbortError();
  const { projectId, resourceId, workspaceId, subRepoPath = "" } = request;
  if (![projectId, resourceId, workspaceId].every(id => typeof id === "string" && uuid.test(id))) {
    throw new Error("invalid_resource");
  }
  validatePath(subRepoPath);
  checkSession(session);
  // Re-check the binding on every request so a removed/reassigned root stops
  // working immediately, including when a stale tab still has its resource ID.
  const fetchSignal = signal
    ? AbortSignal.any([AbortSignal.timeout(10_000), signal])
    : AbortSignal.timeout(10_000);
  const response = await fetch(`${session.apiUrl}/api/projects/${projectId}/resources`, {
    headers: { Authorization: `Bearer ${session.token}`, "X-Workspace-ID": workspaceId },
    redirect: "error",
    signal: fetchSignal,
  }).catch((err) => {
    if (signal?.aborted || isAbortError(err)) throw createAbortError();
    connectionFailed();
  });
  if (response.status === 401) throw new Error("session_unavailable");
  if (!response.ok) throw new Error("permission_denied");
  const bindings = await readBindings(response);
  checkSession(session);
  const binding = bindings?.resources.find(resource =>
    resource.id === resourceId && resource.project_id === projectId &&
    resource.workspace_id === workspaceId && resource.resource_type === "local_directory",
  );
  const ref = binding?.resource_ref;
  if (!ref || !("local_path" in ref) || typeof ref.local_path !== "string" || !isAbsolute(ref.local_path)) {
    throw new Error("permission_denied");
  }
  if (ref.daemon_id !== session.daemonId) throw new Error("other_device");
  const root = await realpath(ref.local_path);
  if (!subRepoPath) return root;
  const subRoot = await checkedPath(root, subRepoPath);
  await gitDirectory(subRoot);
  return subRoot;
}

// Use canonical roots and reject symlinks on every path segment. This also
// keeps a path inside a selected repository when its parent has siblings.
async function checkedPath(root: string, path: string): Promise<string> {
  validatePath(path);
  const target = join(root, path);
  const canonical = await realpath(target);
  if (relative(root, canonical) !== relative(root, target)) throw new Error("invalid_path");
  return canonical;
}

async function readWorkingFile(root: string, path: string) {
  const canonical = await checkedPath(root, path);
  const before = await lstat(canonical);
  if (!before.isFile()) throw new Error("not_found");
  const file = await open(canonical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        await realpath(canonical) !== canonical) throw new Error("invalid_path");
    if (opened.size > maxFileSize) return { bytes: Buffer.alloc(0), size: opened.size };
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return { bytes: buffer.subarray(0, offset), size: offset };
  } finally {
    await file.close();
  }
}

async function readFileContent(root: string, path: string, ref?: string): Promise<SourceFileContent> {
  if (!path) throw new Error("invalid_path");
  validatePath(path);
  const { bytes, size } = ref ? await gitFile(root, path, ref, maxFileSize) : await readWorkingFile(root, path);
  const isBinary = bytes.subarray(0, 8192).includes(0);
  const content = isBinary ? "" : bytes.toString("utf8");
  return {
    path, ref, size, content, encoding: "utf-8", is_binary: isBinary, truncated: size > maxFileSize,
    line_count: content.length ? content.split("\n").length : 0,
  };
}

async function workingTree(root: string, path: string): Promise<SourceTreeEntry[]> {
  const directory = await checkedPath(root, path);
  const entries: SourceTreeEntry[] = [];
  for await (const entry of await opendir(directory)) {
    if ((!entry.isDirectory() && !entry.isFile()) || entry.name.toLowerCase() === ".git") continue;
    const child = posix.join(path, entry.name);
    const repo = entry.isDirectory() && !skipped.has(entry.name) &&
      await hasGitRoot(join(directory, entry.name)).catch(() => false);
    entries.push({
      name: entry.name, path: child, kind: entry.isDirectory() ? "dir" : "file",
      ...(repo ? { is_git_repo: true, sub_repo_path: child } : {}),
    });
    if (entries.length > maxTreeEntries) break;
  }
  return entries;
}

// Traverse once per scan. A directory scan stops at Git roots while filename
// search continues into them. Neither follows links or explores generated trees.
async function scan(
  root: string,
  discoverRepos: boolean,
  visit: (entry: SourceTreeEntry) => boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  const pending = [""];
  const deadline = Date.now() + 8_000;
  let remaining = 50_000;
  for (const parent of pending) {
    if (signal?.aborted) throw createAbortError();
    if (Date.now() > deadline) return true;
    try {
      const directory = await checkedPath(root, parent);
      for await (const entry of await opendir(directory)) {
        if (signal?.aborted) throw createAbortError();
        if (--remaining < 0) return true;
        if (entry.isSymbolicLink() || skipped.has(entry.name)) continue;
        const path = posix.join(parent, entry.name);
        if (entry.isDirectory()) {
          if (discoverRepos && await hasGitRoot(join(directory, entry.name))) {
            if (visit({ name: entry.name, path, kind: "dir" })) return true;
          } else if (!discoverRepos || path.split("/").length < 3) {
            pending.push(path);
          }
        } else if (!discoverRepos && entry.isFile() && visit({ name: entry.name, path, kind: "file" })) {
          return true;
        }
      }
    } catch (error) {
      // A missing or unreadable child must not hide accessible siblings.
      if (!parent) throw error;
    }
  }
  return false;
}

async function inspectRoot(root: string, resourceId: string, daemonId: string): Promise<SourceInspection> {
  await access(root, constants.R_OK);
  if (!(await lstat(root)).isDirectory()) throw new Error("not_found");
  const isRepo = await hasGitRoot(root);
  const repos: SourceSubRepo[] = [];
  if (!isRepo) {
    await scan(root, true, entry => {
      repos.push({ name: entry.name, path: entry.path });
      return repos.length >= 32;
    });
    repos.sort((a, b) => a.path.localeCompare(b.path));
  }
  return {
    resource_id: resourceId,
    kind: "local_directory",
    daemon_id: daemonId,
    availability: "accessible",
    is_git_repo: isRepo,
    is_parent_directory: !isRepo,
    root_name: basename(root),
    sub_repos: repos,
    ...(isRepo ? await gitIdentity(root) : {}),
  };
}

async function scanContent(root: string, query: string, signal?: AbortSignal): Promise<SourceSearchResponse> {
  const term = query.trim().toLowerCase();
  const matches: SourceSearchMatch[] = [];
  const pending = [""];
  const deadline = Date.now() + 8_000;
  let remaining = 50_000;
  let truncated = false;
  const maxPerFile = 20;

  outer: for (const parent of pending) {
    if (signal?.aborted) throw createAbortError();
    if (Date.now() > deadline) {
      truncated = true;
      break;
    }
    try {
      const directory = await checkedPath(root, parent);
      for await (const entry of await opendir(directory)) {
        if (signal?.aborted) throw createAbortError();
        if (--remaining < 0 || Date.now() > deadline) {
          truncated = true;
          break outer;
        }
        if (entry.isSymbolicLink() || skipped.has(entry.name)) continue;
        const relPath = posix.join(parent, entry.name);
        if (entry.isDirectory()) {
          pending.push(relPath);
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const { bytes, size } = await readWorkingFile(root, relPath);
          if (size > maxFileSize || bytes.length === 0 || bytes.subarray(0, 8192).includes(0)) continue;
          const text = bytes.toString("utf8");
          if (!text.toLowerCase().includes(term)) continue;
          const lines = text.split("\n");
          let fileHits = 0;
          for (let index = 0; index < lines.length; index++) {
            const lineText = lines[index] ?? "";
            if (!lineText.toLowerCase().includes(term)) continue;
            if (matches.length >= maxMatches) {
              truncated = true;
              break outer;
            }
            const { preview, match_start, match_end } = clipContentPreview(lineText, query);
            matches.push({
              path: relPath,
              name: entry.name,
              kind: "file",
              line: index + 1,
              preview,
              ...(match_start !== undefined && match_end !== undefined ? { match_start, match_end } : {}),
            });
            fileHits++;
            if (fileHits >= maxPerFile) break;
          }
        } catch {
          // Skip unreadable or vanished files without aborting the directory search.
        }
      }
    } catch (error) {
      if (!parent) throw error;
    }
  }
  return { query, mode: "content", matches, truncated };
}

async function search(
  root: string,
  query: string,
  ref?: string,
  mode: SourceSearchMode = "filename",
  signal?: AbortSignal,
): Promise<SourceSearchResponse> {
  if (signal?.aborted) throw createAbortError();
  if (mode !== "filename" && mode !== "content") throw new Error("invalid_query");
  const trimmed = typeof query === "string" ? query.trim() : "";
  const minLength = mode === "content" ? 2 : 1;
  if (trimmed.length < minLength || query.length > 1024) throw new Error("invalid_query");

  if (mode === "content") {
    if (ref || await hasGitRoot(root).catch(() => false)) {
      try {
        const result = await gitGrep(root, trimmed, ref, maxMatches, signal);
        return { query: trimmed, mode: "content", matches: result.matches, truncated: result.truncated };
      } catch (error) {
        // Never fall back to full filesystem scan on cancellation, timeout, or explicit ref errors.
        if (ref || isAbortError(error) || (error instanceof Error && error.message === "search_timeout")) {
          throw error;
        }
      }
    }
    return scanContent(root, trimmed, signal);
  }

  const term = trimmed.toLowerCase();
  const matches: SourceTreeEntry[] = [];
  function match(entry: SourceTreeEntry) {
    if (entry.name.toLowerCase().includes(term)) matches.push(entry);
    return matches.length > maxMatches;
  }
  const truncated = ref
    ? (await gitTree(root, "", ref, true)).some(match)
    : await scan(root, false, match, signal);
  return { query: trimmed, mode: "filename", matches: matches.slice(0, maxMatches), truncated };
}

type SourceReadError = SourceCodeAvailability | "network_error" | "session_unavailable" | "aborted";

function errorCode(error: unknown): SourceReadError {
  if (isAbortError(error)) return "aborted";
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return "not_found";
  if (code === "EACCES" || code === "EPERM") return "permission_denied";
  if (error instanceof Error) {
    switch (error.message) {
      case "other_device":
      case "permission_denied":
      case "not_found":
      case "network_error":
      case "session_unavailable":
      case "aborted":
        return error.message;
    }
  }
  return "error";
}

function failedInspection(resourceId: string, code: SourceReadError): SourceInspection {
  const detail = code === "network_error" || code === "session_unavailable";
  return {
    resource_id: resourceId, kind: "local_directory", availability: detail ? "error" : code === "aborted" ? "error" : code,
    ...(detail ? { error_code: code } : {}),
    root_name: "", is_git_repo: false, is_parent_directory: false, sub_repos: [],
  };
}

export function localSourceCode(session: SourceSession): LocalSourceCodeAdapter {
  async function read<T>(
    request: LocalSourceCodeRequestBase,
    operation: (root: string) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    try {
      const root = await boundRoot(session, request, signal);
      const result = await operation(root);
      checkSession(session);
      return result;
    } catch (error) {
      if (isAbortError(error)) throw createAbortError();
      // Only stable codes cross IPC, never OS paths, Git arguments or stderr.
      throw new Error(errorCode(error));
    }
  }
  return {
    async inspect(request) {
      try {
        return await read(request, root => inspectRoot(root, request.resourceId, session.daemonId));
      } catch (error) {
        return failedInspection(request.resourceId, errorCode(error));
      }
    },
    tree: request => read(request, async root => {
      const path = request.path ?? "";
      validatePath(path);
      const entries = request.ref ? await gitTree(root, path, request.ref) : await workingTree(root, path);
      entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
      return { path, entries: entries.slice(0, maxTreeEntries), truncated: entries.length > maxTreeEntries };
    }),
    file: request => read(request, root => readFileContent(root, request.path, request.ref)),
    search: request => read(
      request,
      root => search(root, request.query, request.ref, request.mode ?? "filename", request.signal),
      request.signal,
    ),
    branches: request => read(request, gitBranches),
    commits: request => read(request, root => gitCommits(root, request.ref, request.limit ?? 30)),
    diff: request => read(request, async root => {
      validatePath(request.path ?? "");
      return gitDiff(root, request);
    }),
  };
}

export function setupSourceCode(
  ipc: Pick<IpcMain, "handle"> & Partial<Pick<IpcMain, "on">>,
  sessionFor: (event: IpcMainInvokeEvent) => Promise<SourceSession | null>,
) {
  const inFlight = new Map<string, { senderId: number; controller: AbortController }>();
  const trackedSenders = new Set<number>();

  const trackSenderDestroyed = (event: IpcMainInvokeEvent) => {
    const sender = event.sender;
    if (!sender || typeof sender.id !== "number" || typeof sender.once !== "function") return;
    if (trackedSenders.has(sender.id)) return;
    trackedSenders.add(sender.id);
    const senderId = sender.id;
    sender.once("destroyed", () => {
      trackedSenders.delete(senderId);
      for (const [reqId, entry] of inFlight) {
        if (entry.senderId === senderId) {
          entry.controller.abort();
          inFlight.delete(reqId);
        }
      }
    });
  };

  ipc.on?.("source-code:cancel", (event, requestId: unknown) => {
    if (typeof requestId !== "string" || !requestId) return;
    const entry = inFlight.get(requestId);
    if (!entry) return;
    const senderId = event.sender?.id ?? -1;
    if (entry.senderId !== senderId) return;
    entry.controller.abort();
    inFlight.delete(requestId);
  });

  const methods = ["inspect", "tree", "file", "search", "branches", "commits", "diff"] as const;
  for (const method of methods) {
    ipc.handle(`source-code:${method}`, async (event, request) => {
      const session = await sessionFor(event);
      if (!session) {
        if (method === "inspect") return failedInspection(request.resourceId, "session_unavailable");
        throw new Error("permission_denied");
      }
      if (method === "search") {
        const reqObj = request as Parameters<LocalSourceCodeAdapter["search"]>[0] & { requestId?: string };
        const requestId = typeof reqObj.requestId === "string" && reqObj.requestId ? reqObj.requestId : undefined;
        const controller = new AbortController();
        if (requestId) {
          const senderId = event.sender?.id ?? -1;
          inFlight.set(requestId, { senderId, controller });
          trackSenderDestroyed(event);
        }
        try {
          return await localSourceCode(session).search({ ...reqObj, signal: controller.signal });
        } finally {
          if (requestId) inFlight.delete(requestId);
        }
      }
      return localSourceCode(session)[method](request);
    });
  }
}
