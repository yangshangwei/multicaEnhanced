// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RENDERER_SRC = dirname(fileURLToPath(import.meta.url));
const MAIN_SRC = resolve(RENDERER_SRC, "../../main");

describe("desktop lazy-boot architectural invariants", () => {
  it("lazy-loads all page routes in routes.tsx while keeping shell layout and error boundary synchronous", () => {
    const routesSource = readFileSync(resolve(RENDERER_SRC, "routes.tsx"), "utf8");

    // Shell components stay synchronous.
    expect(routesSource).toMatch(/import\s+\{\s*WorkspaceRouteLayout\s*\}\s+from\s+"\.\/components\/workspace-route-layout"/);
    expect(routesSource).toMatch(/import\s+\{\s*DesktopRouteErrorPage\s*\}\s+from\s+"\.\/components\/route-error-page"/);

    // No static top-level imports of feature view packages or page components.
    const staticImports = routesSource
      .split("\n")
      .filter((line) => /^\s*import\s+(?!type\b)/.test(line));
    const forbiddenStaticImports = staticImports.filter(
      (line) =>
        line.includes("@multica/views/") ||
        line.includes("./pages/") ||
        line.includes("account-workbench-route") ||
        line.includes("desktop-settings-route") ||
        line.includes("desktop-runtimes-page") ||
        line.includes("desktop-agents-page"),
    );
    expect(forbiddenStaticImports).toEqual([]);

    // Route definitions use lazyRoute(...) and preserve static handle.title metadata.
    const lazyCalls = routesSource.match(/\blazyRoute\s*\(/g) ?? [];
    expect(lazyCalls.length).toBeGreaterThanOrEqual(30);

    const handleTitles = routesSource.match(/handle:\s*\{\s*title:\s*"[^"]+"\s*\}/g) ?? [];
    expect(handleTitles.length).toBeGreaterThanOrEqual(30);
  });

  it("does not statically bundle full multi-locale RESOURCES in Desktop boot files", () => {
    for (const relPath of [
      "App.tsx",
      "components/app-crash-boundary.tsx",
      "pages/endpoint-setup.tsx",
    ]) {
      const source = readFileSync(resolve(RENDERER_SRC, relPath), "utf8");
      expect(source).not.toMatch(/import\s*\{[^}]*\bRESOURCES\b[^}]*\}\s*from\s*["']@multica\/views\/locales["']/);
    }
  });

  it("defers login-shell PATH resolution asynchronously instead of calling synchronous fixPath() in main/index.ts", () => {
    const mainIndex = readFileSync(resolve(MAIN_SRC, "index.ts"), "utf8");
    expect(mainIndex).not.toMatch(/from\s+["']fix-path["']/);
    expect(mainIndex).not.toMatch(/\bfixPath\s*\(/);
    expect(mainIndex).toMatch(/ensureShellPathResolved\s*\(/);
  });
});
