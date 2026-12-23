// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./shell-path", () => ({ ensureShellPathResolved: () => Promise.resolve() }));
import { localSourceCode, setupSourceCode } from "./source-code";
import { gitNullDevice } from "./source-code-git";

const request = {
  workspaceId: "f2c8952c-5496-4b09-8c9f-59739cd126a0",
  projectId: "4b46b75f-84df-452c-9d08-eea6e7fefff4",
  resourceId: "1a83bd1e-50b4-48c8-9c18-0411b9de9939",
};
const session = {
  apiUrl: "https://multica.invalid",
  token: "test-only",
  daemonId: "local-device",
  isCurrent: () => true,
};
const source = localSourceCode(session);
let tmp: string;
let root: string;

function binding(daemonId = session.daemonId) {
  return {
    id: request.resourceId,
    workspace_id: request.workspaceId,
    project_id: request.projectId,
    resource_type: "local_directory",
    resource_ref: { local_path: root, daemon_id: daemonId },
  };
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitNullDevice() },
  }).trim();
}

async function repository(dir: string) {
  await mkdir(join(dir, "src"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "src", "index file.ts"), "original\n");
  git(dir, "add", "src");
  git(dir, "commit", "-qm", "initial");
  return git(dir, "rev-parse", "HEAD");
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "multica-source-")));
  root = join(tmp, "bound");
  await mkdir(root);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ resources: [binding()] })));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(tmp, { recursive: true, force: true });
});

describe("desktop source binding", () => {
  it("reports connection failures separately from expired sessions and denied access", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("private network detail"));
    const failure = await source.inspect(request);
    expect(failure).toMatchObject({ availability: "error", error_code: "network_error" });
    expect(JSON.stringify(failure)).not.toContain("private network detail");
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await source.inspect(request)).toMatchObject({ availability: "error", error_code: "session_unavailable" });
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect(await source.inspect(request)).toMatchObject({ availability: "permission_denied" });
  });

  it("reports an unavailable desktop session before inspecting any binding", async () => {
    const handle = vi.fn<IpcMain["handle"]>();
    setupSourceCode({ handle }, async () => null);
    const handlers = new Map(handle.mock.calls);
    const event = {} as IpcMainInvokeEvent;
    await expect(handlers.get("source-code:inspect")!(event, request)).resolves.toMatchObject({
      resource_id: request.resourceId, availability: "error", error_code: "session_unavailable",
    });
    await expect(handlers.get("source-code:tree")!(event, request)).rejects.toThrow("permission_denied");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the authenticated workspace and re-checks the binding across reads", async () => {
    await writeFile(join(root, "file"), "bound");
    const extra = { ...request, path: "file", local_path: tmp };
    expect(await source.file(extra)).toMatchObject({ content: "bound" });
    expect(fetch).toHaveBeenCalledWith(`${session.apiUrl}/api/projects/${request.projectId}/resources`, expect.objectContaining({
      headers: { Authorization: "Bearer test-only", "X-Workspace-ID": request.workspaceId },
      redirect: "error",
    }));
    for (const wrong of [
      { ...binding(), workspace_id: request.projectId },
      { ...binding(), project_id: request.workspaceId },
      { ...binding(), id: request.workspaceId },
      { ...binding(), resource_type: "github_repo" },
      { ...binding(), resource_ref: {} },
    ]) {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ resources: [wrong] }));
      await expect(source.file(extra)).rejects.toThrow("permission_denied");
    }
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ resources: [] }));
    await expect(source.file(extra)).rejects.toThrow("permission_denied");
  });

  it("distinguishes a remote machine and fails closed on superseded sessions", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ resources: [binding("remote")] }));
    expect(await source.inspect(request)).toMatchObject({ availability: "other_device" });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ resources: [binding("remote")] }));
    await expect(source.tree(request)).rejects.toThrow("other_device");
    const stale = localSourceCode({ ...session, isCurrent: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
    await expect(stale.tree(request)).rejects.toThrow("permission_denied");
  });

  it("denies traversal, absolute paths, Git metadata, and links outside the root", async () => {
    await writeFile(join(tmp, "outside"), "private");
    await symlink(tmp, join(root, "link"), "junction");
    for (const path of ["../outside", "link/outside", join(tmp, "outside"), "C:/file", "../", "..\\outside", ".git/config", "test\0abc"]) {
      await expect(source.file({ ...request, path })).rejects.toThrow("error");
    }
    await expect(source.tree({ ...request, path: "link" })).rejects.toThrow();
    await expect(source.branches({ ...request, subRepoPath: "../outside" })).rejects.toThrow();
    expect((await source.search({ ...request, query: "outside" })).matches).toEqual([]);
  });

  it("returns metadata only for oversize and binary content", async () => {
    await writeFile(join(root, "big"), Buffer.alloc(1024 * 1024 + 1, 1));
    await writeFile(join(root, "blob"), Buffer.from([255, 0, 67]));
    expect(await source.file({ ...request, path: "big" })).toMatchObject({ truncated: true, content: "" });
    expect(await source.file({ ...request, path: "blob" })).toMatchObject({ is_binary: true, content: "" });
  });
});

describe("local Git source", () => {
  it("uses the null device name accepted by Git for Windows", () => {
    expect(gitNullDevice("win32")).toBe("NUL");
  });

  it("keeps working files browsable when Git cannot read the repository configuration", async () => {
    const ref = await repository(root);
    await writeFile(join(root, ".git", "config"), "[invalid section");
    const path = "src/index file.ts";
    expect(await source.inspect(request)).toMatchObject({ availability: "accessible", is_git_repo: true });
    expect((await source.tree(request)).entries).toMatchObject([{ path: "src" }]);
    expect((await source.tree({ ...request, path: "src" })).entries).toMatchObject([{ path }]);
    expect((await source.file({ ...request, path })).content).toBe("original\n");
    await expect(source.file({ ...request, path, ref })).rejects.toThrow("error");
    await expect(source.branches(request)).rejects.toThrow("error");
  });

  it("keeps a new repository browsable before the first commit", async () => {
    git(root, "init", "-q", "-b", "main");
    expect(await source.inspect(request)).toMatchObject({ availability: "accessible", current_branch: "main" });
    expect((await source.commits(request)).commits).toEqual([]);
    expect((await source.diff(request)).files).toEqual([]);
  });

  it("resolves registered worktrees and rejects unrelated gitdir pointers", async () => {
    const primary = join(tmp, "primary");
    const ref = await repository(primary);
    git(primary, "worktree", "add", "-q", "-b", "task", root);
    expect(await source.inspect(request)).toMatchObject({ head_sha: ref, current_branch: "task" });
    await writeFile(join(root, ".git"), "gitdir: " + join(primary, ".git") + "\n");
    expect(await source.inspect(request)).toMatchObject({ availability: "not_found" });
    await expect(source.branches(request)).rejects.toThrow();
  });

  it("maps patches to the correct files after a rename and handles binary diffs", async () => {
    const base = await repository(root);
    git(root, "mv", "src/index file.ts", "src/new.ts");
    await writeFile(join(root, "test.bin"), Buffer.from([7, 0, 3]));
    git(root, "add", "test.bin");
    git(root, "commit", "-qm", "move and add");
    const diff = await source.diff({ ...request, base, ref: "main" });
    expect(diff.files).toMatchObject([
      { path: "src/new.ts", old_path: "src/index file.ts", status: "renamed", patch: expect.stringContaining("rename to src/new.ts") },
      { path: "test.bin", status: "added", is_binary: true },
    ]);
  });

  it("reads the working tree, refs and patches without changing the index or branch", async () => {
    const ref = await repository(root);
    git(root, "branch", "feature/test");
    const path = "src/index file.ts";
    const index = await readFile(join(root, ".git", "index"));
    await writeFile(join(root, path), "modified\n");
    await writeFile(join(root, ".gitattributes"), "*.ts filter=fixture\n");
    git(root, "config", "filter.fixture.clean", "false");
    git(root, "config", "filter.fixture.required", "true");
    expect(await source.inspect(request)).toMatchObject({ is_git_repo: true, current_branch: "main", head_sha: ref });
    expect((await source.branches(request)).branches).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "feature/test", is_current: false }),
      expect.objectContaining({ name: "main", is_current: true }),
    ]));
    expect((await source.commits({ ...request, limit: 1 })).commits).toMatchObject([{ sha: ref, message: "initial" }]);
    expect((await source.tree({ ...request, path: "src", ref })).entries).toMatchObject([{ path }]);
    expect((await source.search({ ...request, query: "INDEX", ref })).matches).toMatchObject([{ path }]);
    expect((await source.file({ ...request, path })).content).toBe("modified\n");
    expect((await source.file({ ...request, path, ref: "feature/test" })).content).toBe("original\n");
    expect((await source.diff({ ...request, path })).files).toMatchObject([
      { path, status: "modified", additions: 1, deletions: 1, patch: expect.stringContaining("-original\n+modified") },
    ]);
    expect((await source.diff({ ...request, ref })).files).toMatchObject([{ path, status: "added", additions: 1 }]);
    await expect(source.file({ ...request, path, ref: "--help" })).rejects.toThrow();
    await expect(source.diff({ ...request, base: "HEAD:../" })).rejects.toThrow();
    expect(await readFile(join(root, ".git", "index"))).toEqual(index);
    expect(git(root, "branch", "--show-current")).toBe("main");
  });

  it("discovers sibling repositories to depth three and resolves selected paths relative to the repo", async () => {
    const subRepoPath = "apps/web/client";
    const ref = await repository(join(root, subRepoPath));
    await repository(join(root, "server"));
    await repository(join(root, "node_modules", "ignored"));
    await repository(join(root, "too", "deep", "to", "discover"));
    expect(await source.inspect(request)).toMatchObject({
      is_parent_directory: true, sub_repos: [{ path: subRepoPath }, { path: "server" }],
    });
    expect((await source.tree(request)).entries).toContainEqual(expect.objectContaining({ path: "server", is_git_repo: true }));
    expect((await source.tree({ ...request, subRepoPath })).entries).toMatchObject([{ path: "src" }]);
    const path = "src/index file.ts";
    expect((await source.file({ ...request, subRepoPath, path, ref })).content).toBe("original\n");
    expect((await source.search({ ...request, subRepoPath, query: "index" })).matches).toMatchObject([{ path }]);
    await expect(source.file({ ...request, subRepoPath, path: "../../../server/src/index file.ts" })).rejects.toThrow();
  });

  it("searches code content across git repositories (working tree and refs) and plain directories", async () => {
    const initialRef = await repository(root);
    await writeFile(join(root, "src", "index file.ts"), "line one\nconst TargetToken = 42;\nline three\n");
    await writeFile(join(root, "binary.bin"), Buffer.from([0, 1, 2, 84, 97, 114, 103, 101, 116]));
    await mkdir(join(root, "node_modules", "dep"), { recursive: true });
    await writeFile(join(root, "node_modules", "dep", "ignored.ts"), "TargetToken ignored\n");

    const working = await source.search({ ...request, query: "targettoken", mode: "content" });
    expect(working.mode).toBe("content");
    expect(working.matches).toEqual([
      expect.objectContaining({
        path: "src/index file.ts",
        name: "index file.ts",
        kind: "file",
        line: 2,
        preview: "const TargetToken = 42;",
        match_start: 6,
        match_end: 17,
      }),
    ]);

    const historical = await source.search({ ...request, query: "original", ref: initialRef, mode: "content" });
    expect(historical.matches).toMatchObject([
      { path: "src/index file.ts", line: 1, preview: "original", match_start: 0, match_end: 8 },
    ]);

    const empty = await source.search({ ...request, query: "nonexistent_symbol", mode: "content" });
    expect(empty.matches).toEqual([]);

    // Non-git directory falls back to safe filesystem content scan.
    const plain = join(tmp, "plain");
    await mkdir(join(plain, "sub"), { recursive: true });
    await writeFile(join(plain, "sub", "notes.txt"), "alpha\n  FindMeHere();\n");
    await writeFile(join(plain, "sub", "bin.dat"), Buffer.from([0, 70, 105, 110, 100]));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      resources: [{ ...binding(), resource_ref: { local_path: plain, daemon_id: session.daemonId } }],
    }));
    const plainHits = await source.search({ ...request, query: "findmehere", mode: "content" });
    expect(plainHits.matches).toEqual([
      expect.objectContaining({
        path: "sub/notes.txt",
        line: 2,
        preview: "FindMeHere();",
        match_start: 0,
        match_end: 10,
      }),
    ]);
  });

  it("streams gitGrep with early truncation and cancels in-flight IPC searches", async () => {
    await repository(root);
    // Create > 100 matches across multiple files so streaming gitGrep truncates early at maxMatches=100.
    for (let f = 0; f < 10; f++) {
      const lines = Array.from({ length: 15 }, (_, idx) => `const StreamHit_${f}_${idx} = "StreamHit";`).join("\n");
      await writeFile(join(root, "src", `batch-${f}.ts`), lines + "\n");
    }
    git(root, "add", "src");

    const res = await source.search({ ...request, query: "StreamHit", mode: "content" });
    expect(res.matches).toHaveLength(100);
    expect(res.truncated).toBe(true);

    // Pre-aborted AbortSignal cancels immediately without falling back to scanContent.
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      source.search({ ...request, query: "StreamHit", mode: "content", signal: preAborted.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });

    // IPC cancellation via source-code:cancel honors sender ownership.
    const handle = vi.fn<IpcMain["handle"]>();
    const on = vi.fn<IpcMain["on"]>();
    setupSourceCode({ handle, on }, async () => session);
    const searchHandler = handle.mock.calls.find(([ch]) => ch === "source-code:search")?.[1];
    const cancelHandler = on.mock.calls.find(([ch]) => ch === "source-code:cancel")?.[1];
    expect(searchHandler).toBeDefined();
    expect(cancelHandler).toBeDefined();

    vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      }, { once: true });
    }));

    const senderEvent = { sender: { id: 42, once: vi.fn() } } as unknown as IpcMainInvokeEvent;
    const wrongSenderEvent = { sender: { id: 99 } } as unknown as IpcMainInvokeEvent;
    const pending = searchHandler!(senderEvent, { ...request, query: "StreamHit", mode: "content", requestId: "req-1" });
    // Wait a microtask so handler registers inFlight before cancel arrives.
    await new Promise((r) => setTimeout(r, 10));
    // Cancel from a different sender must be ignored.
    cancelHandler!(wrongSenderEvent as never, "req-1");
    // Cancel from the owning sender aborts the in-flight search.
    cancelHandler!(senderEvent as never, "req-1");
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
