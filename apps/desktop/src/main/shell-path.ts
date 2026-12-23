import { execFile as nodeExecFile, type ExecFileOptions } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const START_MARKER = "__MULTICA_SHELL_PATH_START__";
const END_MARKER = "__MULTICA_SHELL_PATH_END__";
const DEFAULT_TIMEOUT_MS = 3_000;
const PROBE_COMMAND = `echo ${START_MARKER}; /usr/bin/env; echo ${END_MARKER}`;

export type ShellPathExecFile = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown;

export interface ShellPathResolverOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  timeoutMs?: number;
  execFile?: ShellPathExecFile;
}

export function getFallbackShellPaths(homeDir: string = homedir()): string[] {
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(homeDir, ".local/bin"),
  ];
}

export function mergeShellPaths(groups: readonly (string | undefined)[]): string {
  const seen = new Set<string>();
  const entries: string[] = [];

  for (const group of groups) {
    if (!group) continue;
    for (const rawEntry of group.split(":")) {
      const entry = rawEntry.trim();
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      entries.push(entry);
    }
  }

  return entries.join(":");
}

export function parseShellPathOutput(stdout: string): string | undefined {
  const startIndex = stdout.indexOf(START_MARKER);
  if (startIndex === -1) return undefined;
  const contentStart = startIndex + START_MARKER.length;
  const endIndex = stdout.indexOf(END_MARKER, contentStart);
  if (endIndex === -1) return undefined;

  const section = stdout.slice(contentStart, endIndex);
  for (const rawLine of section.split(/\r?\n/)) {
    if (rawLine.startsWith("PATH=")) {
      const value = rawLine.slice("PATH=".length).trim();
      return value || undefined;
    }
  }
  return undefined;
}

function defaultShell(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  const configured = env.SHELL?.trim();
  if (configured) return configured;
  return platform === "darwin" ? "/bin/zsh" : "/bin/sh";
}

/**
 * Creates an idempotent, single-flight async PATH resolver for macOS/Linux GUI launches.
 *
 * macOS/Linux GUI launches inherit a minimal PATH from launchd/systemd that omits
 * user shell config (~/.zshrc, Homebrew, nvm, ~/.local/bin, etc.). Instead of
 * blocking app startup synchronously with `fix-path`, callers warm this after the
 * main window is shown and await it before spawning CLI/daemon/git child processes.
 */
export function createShellPathResolver(
  options: ShellPathResolverOptions = {},
): () => Promise<void> {
  let inFlight: Promise<void> | null = null;

  return function resolveShellPath(): Promise<void> {
    const platform = options.platform ?? process.platform;
    if (platform === "win32") return Promise.resolve();

    if (inFlight) return inFlight;

    inFlight = (async () => {
      const env = options.env ?? process.env;
      const homeDir = options.homeDir ?? homedir();
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const execFileFn: ShellPathExecFile =
        options.execFile ??
        ((file, args, execOptions, cb) => {
          const child = nodeExecFile(
            file,
            args,
            { ...execOptions, encoding: "utf8" },
            (err, stdout, stderr) => {
              cb(
                err,
                typeof stdout === "string" ? stdout : String(stdout ?? ""),
                typeof stderr === "string" ? stderr : String(stderr ?? ""),
              );
            },
          );
          // Close stdin immediately so interactive shell rc files cannot block waiting for input.
          child.stdin?.end();
          return child;
        });

      const shell = defaultShell(platform, env);
      const probedPath = await new Promise<string | undefined>((resolve) => {
        let settled = false;
        let child: unknown;
        const finish = (value: string | undefined) => {
          if (settled) return;
          settled = true;
          clearTimeout(guardTimer);
          resolve(value);
        };
        // Safety net if a grandchild inherits stdout and keeps execFile's callback from firing
        // even after the shell itself is terminated.
        const guardTimer = setTimeout(() => {
          if (
            child &&
            typeof child === "object" &&
            "kill" in child &&
            typeof (child as { kill?: unknown }).kill === "function"
          ) {
            try {
              (child as { kill: (signal: NodeJS.Signals) => void }).kill("SIGKILL");
            } catch {
              // Ignore already-exited child errors.
            }
          }
          finish(undefined);
        }, timeoutMs + 500);
        guardTimer.unref?.();

        try {
          child = execFileFn(
            shell,
            ["-ilc", PROBE_COMMAND],
            {
              timeout: timeoutMs,
              // Interactive shells (-i) ignore SIGTERM by POSIX convention; use SIGKILL so
              // hung shell startup actually terminates on timeout.
              killSignal: "SIGKILL",
              maxBuffer: 1024 * 1024,
              env: {
                ...env,
                // Prevent oh-my-zsh / shell frameworks from prompting or stalling on auto-update.
                DISABLE_AUTO_UPDATE: "true",
              },
            },
            (error, stdout) => {
              if (error || !stdout) {
                finish(undefined);
                return;
              }
              finish(parseShellPathOutput(stdout));
            },
          );
        } catch {
          finish(undefined);
        }
      });

      env.PATH = mergeShellPaths([
        ...getFallbackShellPaths(homeDir),
        probedPath,
        env.PATH,
      ]);
    })();

    return inFlight;
  };
}

const defaultResolver = createShellPathResolver();

/**
 * Ensures the process PATH has been enriched from the user's login shell and
 * standard fallback directories. Safe to call concurrently and repeatedly;
 * probes at most once per process and never rejects.
 */
export function ensureShellPathResolved(): Promise<void> {
  return defaultResolver();
}
