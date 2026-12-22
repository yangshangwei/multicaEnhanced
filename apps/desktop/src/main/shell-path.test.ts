// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  createShellPathResolver,
  getFallbackShellPaths,
  mergeShellPaths,
  parseShellPathOutput,
  type ShellPathExecFile,
} from "./shell-path";

describe("shell-path", () => {
  it("short-circuits on Windows without spawning a shell or mutating PATH", async () => {
    const execFile = vi.fn<ShellPathExecFile>();
    const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows\\System32" };
    const resolvePath = createShellPathResolver({
      platform: "win32",
      env,
      homeDir: "C:\\Users\\alice",
      execFile,
    });

    await resolvePath();

    expect(execFile).not.toHaveBeenCalled();
    expect(env.PATH).toBe("C:\\Windows\\System32");
  });

  it("extracts PATH between markers even when interactive shell rc prints banners", () => {
    const stdout = [
      "Welcome to zsh!",
      "__MULTICA_SHELL_PATH_START__",
      "HOME=/Users/alice",
      "PATH=/Users/alice/.nvm/versions/node/v22/bin:/opt/homebrew/bin:/usr/bin",
      "SHELL=/bin/zsh",
      "__MULTICA_SHELL_PATH_END__",
      "bye",
    ].join("\n");

    expect(parseShellPathOutput(stdout)).toBe(
      "/Users/alice/.nvm/versions/node/v22/bin:/opt/homebrew/bin:/usr/bin",
    );
  });

  it("returns undefined when shell output lacks markers or PATH", () => {
    expect(parseShellPathOutput("plain output")).toBeUndefined();
    expect(
      parseShellPathOutput(
        "__MULTICA_SHELL_PATH_START__\nHOME=/Users/alice\n__MULTICA_SHELL_PATH_END__",
      ),
    ).toBeUndefined();
  });

  it("deduplicates fallback paths, probed paths, and existing PATH in priority order", () => {
    const merged = mergeShellPaths([
      ...getFallbackShellPaths("/Users/alice"),
      "/Users/alice/.nvm/bin:/opt/homebrew/bin:/usr/bin",
      "/usr/local/bin:/bin:/usr/bin",
    ]);

    expect(merged).toBe(
      [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/Users/alice/.local/bin",
        "/Users/alice/.nvm/bin",
        "/usr/bin",
        "/bin",
      ].join(":"),
    );
  });

  it("is idempotent and deduplicates concurrent calls to a single shell probe", async () => {
    let finishExec: ((err: Error | null, stdout: string, stderr: string) => void) | null = null;
    const execFile = vi.fn<ShellPathExecFile>((_file, _args, _opts, cb) => {
      finishExec = cb;
    });
    const env: NodeJS.ProcessEnv = {
      SHELL: "/bin/zsh",
      PATH: "/usr/bin:/bin",
    };
    const resolvePath = createShellPathResolver({
      platform: "darwin",
      env,
      homeDir: "/Users/alice",
      timeoutMs: 2500,
      execFile,
    });

    const first = resolvePath();
    const second = resolvePath();
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls[0]?.[0]).toBe("/bin/zsh");
    expect(execFile.mock.calls[0]?.[1]?.[0]).toBe("-ilc");
    expect(execFile.mock.calls[0]?.[2]?.timeout).toBe(2500);
    expect(execFile.mock.calls[0]?.[2]?.killSignal).toBe("SIGKILL");

    finishExec!(
      null,
      "__MULTICA_SHELL_PATH_START__\nPATH=/Users/alice/.cargo/bin:/usr/bin\n__MULTICA_SHELL_PATH_END__\n",
      "",
    );
    await Promise.all([first, second]);

    // Subsequent call returns cached resolution without re-probing.
    await resolvePath();
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(env.PATH).toBe(
      "/opt/homebrew/bin:/usr/local/bin:/Users/alice/.local/bin:/Users/alice/.cargo/bin:/usr/bin:/bin",
    );
  });

  it("quietly falls back to deduped standard paths on timeout or shell error", async () => {
    const execFile = vi.fn<ShellPathExecFile>((_file, _args, _opts, cb) => {
      cb(new Error("Command timed out"), "", "");
    });
    const env: NodeJS.ProcessEnv = {
      SHELL: "/bin/bash",
      PATH: "/usr/bin:/opt/homebrew/bin:/bin",
    };
    const resolvePath = createShellPathResolver({
      platform: "linux",
      env,
      homeDir: "/home/bob",
      execFile,
    });

    await expect(resolvePath()).resolves.toBeUndefined();
    expect(env.PATH).toBe(
      "/opt/homebrew/bin:/usr/local/bin:/home/bob/.local/bin:/usr/bin:/bin",
    );
  });

  it("falls back safely when execFile throws synchronously", async () => {
    const execFile = vi.fn<ShellPathExecFile>(() => {
      throw new Error("ENOENT");
    });
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    const resolvePath = createShellPathResolver({
      platform: "darwin",
      env,
      homeDir: "/Users/alice",
      execFile,
    });

    await expect(resolvePath()).resolves.toBeUndefined();
    expect(env.PATH).toBe(
      "/opt/homebrew/bin:/usr/local/bin:/Users/alice/.local/bin:/usr/bin",
    );
  });

  it("settles with fallback paths and kills hung child if execFile never calls back", async () => {
    vi.useFakeTimers();
    try {
      const kill = vi.fn();
      const execFile = vi.fn<ShellPathExecFile>(() => ({ kill }));
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
      const resolvePath = createShellPathResolver({
        platform: "darwin",
        env,
        homeDir: "/Users/alice",
        timeoutMs: 100,
        execFile,
      });

      const pending = resolvePath();
      await vi.advanceTimersByTimeAsync(600);
      await expect(pending).resolves.toBeUndefined();
      expect(kill).toHaveBeenCalledWith("SIGKILL");
      expect(env.PATH).toBe(
        "/opt/homebrew/bin:/usr/local/bin:/Users/alice/.local/bin:/usr/bin",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
