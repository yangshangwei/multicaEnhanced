import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { devNull } from "node:os";
import { isAbsolute, join, posix, resolve } from "node:path";
import { promisify } from "node:util";
import type { SourceGitDiff, SourceGitDiffFile, SourceSearchMatch, SourceTreeEntry } from "@multica/core/types/source-code";

const run = promisify(execFile);
const maxOutput = 8 * 1024 * 1024;
const verifyHead = ["rev-parse", "--verify", "--quiet", "HEAD"];

// Git for Windows accepts NUL but can reject Node's Win32 device path.
export function gitNullDevice(platform: NodeJS.Platform = process.platform) {
  return platform === "win32" ? "NUL" : devNull;
}

export async function hasGitRoot(root: string): Promise<boolean> {
  try {
    const marker = await lstat(join(root, ".git"));
    return marker.isDirectory() || marker.isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

// Pin Git to this directory. A missing marker must never cause discovery of
// a parent checkout. Accept linked worktrees only when Git's reciprocal
// pointer confirms that the selected directory owns that worktree.
export async function gitDirectory(root: string): Promise<string> {
  const marker = join(root, ".git");
  const markerInfo = await lstat(marker);
  if (markerInfo.isSymbolicLink()) throw new Error("invalid_git_root");
  if (markerInfo.isDirectory()) return realpath(marker);
  if (!markerInfo.isFile() || markerInfo.size > 4096) throw new Error("invalid_git_root");

  const pointer = (await readFile(marker, "utf8")).trim();
  const match = /^gitdir: (.+)$/.exec(pointer);
  if (!match?.[1]) throw new Error("invalid_git_root");
  const gitDir = await realpath(resolve(root, match[1]));
  const backlink = join(gitDir, "gitdir");
  const backlinkInfo = await lstat(backlink);
  if (!backlinkInfo.isFile() || backlinkInfo.isSymbolicLink() || backlinkInfo.size > 4096) {
    throw new Error("invalid_git_root");
  }
  const backlinkTarget = (await readFile(backlink, "utf8")).trim();
  const expected = await realpath(marker);
  if (!isAbsolute(backlinkTarget) || await realpath(backlinkTarget) !== expected) {
    throw new Error("invalid_git_root");
  }
  return gitDir;
}

async function git(root: string, args: string[], maxBuffer?: number): Promise<Buffer> {
  return runGit(root, await gitDirectory(root), args, maxBuffer);
}

// Disable optional index writes and interactive helpers.
async function runGit(root: string, gitDir: string, args: string[], maxBuffer = maxOutput): Promise<Buffer> {
  const { stdout } = await run("git", [
    "--no-pager", "--literal-pathspecs", "--no-replace-objects",
    "--git-dir=" + gitDir, "--work-tree=" + root, "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false", ...args,
  ], {
    cwd: root,
    encoding: "buffer",
    maxBuffer,
    timeout: 10_000,
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_ALLOW_PROTOCOL: "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: gitNullDevice(),
      LC_ALL: "C",
    },
  });
  return stdout;
}

async function currentHead(root: string) {
  try {
    return (await git(root, verifyHead)).toString().trim();
  } catch (error) {
    if ((error as { code?: number }).code === 1) return undefined;
    throw error;
  }
}

export async function gitIdentity(root: string) {
  // Validate the worktree first. Branch and HEAD labels are optional for browsing local files.
  const gitDir = await gitDirectory(root);
  const [branch, head] = await Promise.all([
    runGit(root, gitDir, ["branch", "--show-current"]).catch(() => undefined),
    runGit(root, gitDir, verifyHead).catch(() => undefined),
  ]);
  return {
    current_branch: branch?.toString().trim() || undefined,
    head_sha: head?.toString().trim() || undefined,
  };
}

async function resolveCommit(root: string, ref: string): Promise<string> {
  if (typeof ref !== "string" || !ref || ref.length > 1024 || ref.startsWith("-") || ref.includes("..") ||
      /[\s:\\~^?*[\]{}\0]/.test(ref)) throw new Error("invalid_ref");
  const hash = await git(root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]);
  return hash.toString().trim();
}

export async function gitTree(root: string, path: string, ref: string, recursive = false) {
  const commit = await resolveCommit(root, ref);
  const tree = path ? commit + ":" + path : commit;
  const output = await git(root, ["ls-tree", "-z", ...(recursive ? ["-r"] : []), tree]);
  const entries: SourceTreeEntry[] = [];
  for (const record of output.toString().split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0 || record.startsWith("120000 ") || record.startsWith("160000 ")) continue;
    const name = record.slice(tab + 1);
    entries.push({ name: posix.basename(name), path: posix.join(path, name), kind: record.startsWith("040000 ") ? "dir" : "file" });
  }
  return entries;
}

export async function gitFile(root: string, path: string, ref: string, limit: number) {
  const commit = await resolveCommit(root, ref);
  const info = (await git(root, ["ls-tree", "--long", "-z", commit, "--", path])).toString();
  const blob = /^100[0-7]{3} blob ([a-f0-9]+)\s+(\d+)\t/.exec(info);
  if (!blob) throw new Error("not_found");
  const size = Number(blob[2]);
  const bytes = size > limit ? Buffer.alloc(0) : await git(root, ["cat-file", "blob", blob[1]], limit);
  return { bytes, size };
}

export async function gitBranches(root: string) {
  const output = await git(root, ["for-each-ref", "--format=%(HEAD)%00%(refname:short)%00%(objectname)", "refs/heads/"]);
  const branches = output.toString().split("\n").filter(Boolean).map((line) => {
    const [marker, name, sha] = line.split("\0");
    return { name, sha, is_current: marker === "*" };
  });
  return { branches };
}

export async function gitCommits(root: string, ref: string | undefined, limit: number) {
  const commit = ref ? await resolveCommit(root, ref) : await currentHead(root);
  if (!commit) return { commits: [] };
  const count = Number.isInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 30;
  const result = await git(root, ["log", "--format=%H%x00%h%x00%an%x00%aI%x00%s", "-n", String(count), commit, "--"]);
  const commits = result.toString().split("\n").filter(Boolean).map((line) => {
    const [sha, short_sha, author, authored_at, message] = line.split("\0");
    return { sha, short_sha, author, authored_at, message };
  });
  return { commits };
}

// Git emits the NUL-delimited raw records and corresponding patches in the
// same order. Read names from raw records so spaces and quotes are preserved.
function parseDiff(output: Buffer): SourceGitDiffFile[] {
  if (!output.length) return [];
  const boundary = output.indexOf("\0\0");
  if (boundary < 0) throw new Error("invalid_patch");
  const records = output.subarray(0, boundary).toString().split("\0");
  const patches = output.subarray(boundary + 2).toString().split(/(?=^diff --git )/m);
  const files: SourceGitDiffFile[] = [];
  for (let i = 0; i < records.length;) {
    const status = records[i++].split(" ").at(-1)?.[0];
    const oldPath = status === "R" ? records[i++] : undefined;
    const path = records[i++];
    const patch = patches[files.length] ?? "";
    const hunk = patch.indexOf("\n@@ ");
    const changes = hunk === -1 ? "" : patch.slice(hunk);
    const truncated = Buffer.byteLength(patch) > 1024 * 1024;
    files.push({
      path,
      old_path: oldPath,
      status: oldPath ? "renamed" : status === "A" ? "added" : status === "D" ? "deleted" : "modified",
      additions: changes.match(/^\+/gm)?.length ?? 0,
      deletions: changes.match(/^-/gm)?.length ?? 0,
      is_binary: /^Binary files /m.test(patch),
      truncated,
      patch: truncated ? "" : patch,
    });
  }
  return files;
}

// A working-tree diff can run repository-configured clean/process filters.
// Override these drivers for the duration of the read, including required ones.
async function disableWorktreeFilters(root: string): Promise<string[]> {
  const keys = await git(root, ["config", "--list", "--name-only", "--null"], 256 * 1024);
  const overrides: string[] = [];
  for (const key of keys.toString().split("\0")) {
    if (!/^filter\..+\.(clean|process|required)$/.test(key)) continue;
    if (!/^filter\.[\w.-]+\.(clean|process|required)$/.test(key)) throw new Error("invalid_filter");
    overrides.push("-c", key + (key.endsWith(".required") ? "=false" : "="));
  }
  return overrides;
}

const maxContentPreviewLength = 240;

export function clipContentPreview(
  rawLine: string,
  needle: string,
): { preview: string; match_start?: number; match_end?: number } {
  const cleaned = rawLine.replace(/\r$/, "");
  const leading = cleaned.length - cleaned.trimStart().length;
  let preview = cleaned.slice(leading);
  const lowerPreview = preview.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let matchStart = lowerNeedle ? lowerPreview.indexOf(lowerNeedle) : -1;
  let matchEnd = matchStart >= 0 ? matchStart + lowerNeedle.length : -1;

  if (preview.length > maxContentPreviewLength) {
    let start = 0;
    if (matchStart > 60) {
      start = Math.min(matchStart - 60, preview.length - maxContentPreviewLength);
    }
    preview = preview.slice(start, start + maxContentPreviewLength);
    if (matchStart >= 0) {
      matchStart = Math.max(0, matchStart - start);
      matchEnd = Math.min(preview.length, matchEnd - start);
    }
  }

  return matchStart >= 0 && matchEnd > matchStart
    ? { preview, match_start: matchStart, match_end: matchEnd }
    : { preview };
}

export async function gitGrep(
  root: string,
  query: string,
  ref: string | undefined,
  maxMatches: number,
): Promise<{ matches: SourceSearchMatch[]; truncated: boolean }> {
  const commit = ref ? await resolveCommit(root, ref) : undefined;
  const args = ["grep", "-n", "-I", "-i", "-F", "-z", "--max-count=20", "-e", query];
  if (commit) args.push(commit);
  args.push("--");

  let output: Buffer;
  try {
    output = await git(root, args);
  } catch (error) {
    const err = error as { code?: number; stdout?: Buffer };
    // git grep exits with code 1 when no lines match.
    if (err.code === 1) return { matches: [], truncated: false };
    throw error;
  }

  const matches: SourceSearchMatch[] = [];
  let truncated = false;
  const raw = output.toString("utf8");
  for (const record of raw.split("\n")) {
    if (!record) continue;
    // With -z, git grep outputs:
    //   working tree: path\0line\0content
    //   commit tree:  commit:path\0line\0content
    const parts = record.split("\0");
    if (parts.length < 3) continue;
    let filePath = parts[0] ?? "";
    if (commit) {
      const prefix = commit + ":";
      if (!filePath.startsWith(prefix)) continue;
      filePath = filePath.slice(prefix.length);
    }
    const lineRaw = parts[1] ?? "";
    const content = parts.slice(2).join("\0");
    const line = Number.parseInt(lineRaw, 10);
    if (!filePath || !Number.isInteger(line) || line <= 0) continue;
    if (matches.length >= maxMatches) {
      truncated = true;
      break;
    }
    const { preview, match_start, match_end } = clipContentPreview(content, query);
    matches.push({
      path: filePath,
      name: posix.basename(filePath),
      kind: "file",
      line,
      preview,
      ...(match_start !== undefined && match_end !== undefined ? { match_start, match_end } : {}),
    });
  }
  return { matches, truncated };
}

export async function gitDiff(
  root: string,
  request: { subRepoPath?: string; ref?: string; base?: string; path?: string },
): Promise<SourceGitDiff> {
  if (!request.ref && !request.base && !await currentHead(root)) {
    return { repo_path: request.subRepoPath ?? "", files: [] };
  }
  const head = request.ref ? await resolveCommit(root, request.ref) : undefined;
  const base = request.base ? await resolveCommit(root, request.base) : undefined;
  const args = head && !base
    ? ["show", "--format=", "--first-parent", head]
    : ["diff", base ?? "HEAD", ...(head ? [head] : [])];
  const overrides = head ? [] : await disableWorktreeFilters(root);
  const patch = await git(root, [
    ...overrides, ...args, "--raw", "--patch", "-z", "-M", "--no-color", "--no-ext-diff",
    "--no-textconv", "--ignore-submodules=all", "--", ...(request.path ? [request.path] : []),
  ]);
  return { repo_path: request.subRepoPath ?? "", base_ref: request.base, head_ref: request.ref, files: parseDiff(patch) };
}
