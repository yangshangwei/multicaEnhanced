import { randomUUID } from "node:crypto";
import { TestApiClient } from "./fixtures";
import type { AppearanceAPI, DesktopSkin } from "../apps/desktop/src/shared/appearance";
import type { IssueWindowRequest } from "../apps/desktop/src/shared/issue-window";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { _electron as electron, test, expect, type ElectronApplication, type Page } from "@playwright/test";
import { p1DB, p1Authenticate } from "./fixtures/project-p1";
import { openHelpMenu, openSidebarNavigation, switchToFullMode } from "./fixtures/sidebar-navigation";

type AppearanceWindow = Window & typeof globalThis & { desktopAPI: { appearance: AppearanceAPI; openIssueWindow(request: IssueWindowRequest): Promise<void> }; __appearanceFirstFrame?: { skin?: string; dark: boolean; background: string } };

const expectedSkins = [
  "prism", "obsidian", "vanguard", "hologram", "titanium", "nebula",
  "soft-spatial", "graphite", "paper", "grove", "nord", "glass",
] as const satisfies readonly DesktopSkin[];

// Real production renderer/preload + appearance IPC/store. Unrelated native
// daemon/updater services are isolated by the existing changelog fixture.
test("desktop skin matrix, independent modes, persisted native windows and real product surfaces", async ({}, info) => {
  test.setTimeout(240_000);
  const root = resolve(import.meta.dirname, "..");
  const output = join(root, "apps/desktop/out");
  const profile = await mkdtemp(join(tmpdir(), "multica-skins-"));
  const apiBase = process.env.NEXT_PUBLIC_API_URL!;
  expect(["localhost", "127.0.0.1"]).toContain(new URL(apiBase).hostname);
  const api = new TestApiClient();
  const username = `skins${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const usePasswordAuth = process.env.E2E_PASSWORD_AUTH === "1";
  const owner = usePasswordAuth
    ? await api.registerPassword(username, `Test-${randomUUID()}-123!`, "皮肤验证")
    : (await api.login(`${username}@example.invalid`, "皮肤验证")).user;
  await p1DB('UPDATE "user" SET onboarded_at=now(), language=$1 WHERE id=$2', ["zh-Hans", owner.id]);
  const workspace = await api.ensureWorkspace("桌面外观验证", username);
  expect(workspace.slug).toBe(username);
  const fixture = { api, workspace };
  const issue = await fixture.api.createIssue("验证桌面皮肤：中文长标题与跨窗口主题一致性", {
    description: "## 阅读与代码\n\n这是一段中文长文本，用于检查真实任务详情的阅读体验、自动换行和内容密度。\n\n```typescript\nconst appearance = { skin: 'nord', mode: 'system' };\n```",
    priority: "high", status: "todo",
  });
  await fixture.api.createIssue("保留任务状态含义：成功、警告与错误", { status: "in_progress", priority: "medium" });
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname.startsWith("/api/") || pathname.startsWith("/auth/")) {
        const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
        const headers = new Headers();
        for (const key of ["content-type", "authorization", "x-workspace-id", "x-workspace-slug", "accept-language"]) {
          const value = req.headers[key]; if (typeof value === "string") headers.set(key, value);
        }
        const response = await fetch(`${apiBase}${req.url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
        res.writeHead(response.status, { "Content-Type": response.headers.get("content-type") ?? "application/json" });
        res.end(Buffer.from(await response.arrayBuffer())); return;
      }
      const file = resolve(output, "renderer", `.${pathname === "/" ? "/index.html" : pathname}`);
      if (!file.startsWith(`${join(output, "renderer")}/`)) { res.writeHead(404); res.end(); return; }
      const data = await readFile(file);
      const mime: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" }); res.end(data);
    } catch { res.writeHead(502); res.end(); }
  });
  let app: ElectronApplication | undefined;
  let page: Page | undefined;
  const errors: string[] = [];
  const matrix: unknown[] = [];
  try {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("No fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    const launch = () => electron.launch({
      executablePath: join(root, "apps/desktop/node_modules/electron/dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : process.platform === "win32" ? "electron.exe" : "electron"),
      args: [join(root, "e2e/fixtures/desktop-appearance-electron.mjs")],
      env: { ...process.env, CHANGELOG_ELECTRON_PROFILE: profile, CHANGELOG_E2E_API_URL: origin, CHANGELOG_ELECTRON_RENDERER_URL: origin, CHANGELOG_ELECTRON_PRELOAD: join(output, "preload/index.js"), CHANGELOG_ELECTRON_SYSTEM_LOCALE: "zh-CN" },
    });
    app = await launch(); page = await app.firstWindow();
    page.on("pageerror", (error) => errors.push(error.message));
    await p1Authenticate(page, fixture.api, "zh-Hans");
    await page.reload();
    await openSidebarNavigation(page, { timeout: 45_000 });
    const capture = async (target: Page, name: string) => {
      await target.evaluate(() => document.fonts.ready);
      const path = info.outputPath(`${name}.png`); await target.screenshot({ path, animations: "disabled", scale: "css" });
      await info.attach(name, { path, contentType: "image/png" });
    };
    const apply = async (skin: DesktopSkin, colorMode: "light" | "dark") => {
      await page!.evaluate(async ({ skin, colorMode }) => {
        await (window as AppearanceWindow).desktopAPI.appearance.set({ skin, colorMode });
      }, { skin, colorMode });
      await expect(page!.locator("html")).toHaveAttribute("data-desktop-skin", skin);
      await expect(page!.locator("html")).toHaveClass(new RegExp(colorMode));
    };
    await switchToFullMode(page);
    const taskLink = page.getByRole("link", { name: "任务", exact: true }).and(page.locator('[data-sidebar="menu-button"]'));
    await taskLink.click();
    await expect(page.getByText(issue.title, { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "看板", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "列表", exact: true }).click();
    for (const skin of expectedSkins) {
      for (const colorMode of ["light", "dark"] as const) {
        await apply(skin, colorMode);
        const state = await page.evaluate(() => ({ skin: document.documentElement.dataset.desktopSkin, mode: document.documentElement.className, background: getComputedStyle(document.body).backgroundColor, overflow: document.documentElement.scrollWidth > innerWidth + 1 }));
        expect(state.overflow).toBe(false); matrix.push(state);
        await capture(page, `${skin}-${colorMode}-tasks`);
      }
    }
    const material = page.locator('[data-desktop-titlebar]');
    expect(await material.evaluate((node) => getComputedStyle(node).backdropFilter)).toContain("blur");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
    expect(await material.evaluate((node) => getComputedStyle(node).backdropFilter)).toBe("none");
    await capture(page, "glass-dark-opaque-fallback");
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.detach();
    await page.getByRole("link", { name: "统计", exact: true }).and(page.locator('[data-sidebar="menu-button"]')).click();
    await capture(page, "glass-dark-charts");
    await taskLink.click();
    await page.getByText(issue.title, { exact: true }).first().click();
    await capture(page, "glass-dark-detail");
    await page.evaluate(async ({ path, title }) => { await (window as AppearanceWindow).desktopAPI.openIssueWindow({ path, title }); }, { path: `/${fixture.workspace.slug}/issues/${issue.id}`, title: issue.title });
    await expect.poll(() => app!.windows().length).toBe(2);
    const detail = app.windows().find((entry) => entry !== page)!;
    await expect(detail.locator('[data-dedicated-issue-window]')).toBeVisible();
    await expect(detail.locator("html")).toHaveAttribute("data-desktop-skin", "glass");
    await expect(detail.locator("html")).toHaveClass(/dark/);
    await apply("paper", "light");
    await expect(detail.locator("html")).toHaveAttribute("data-desktop-skin", "paper");
    await expect(detail.locator("html")).toHaveClass(/light/);
    await capture(detail, "paper-light-independent-detail");
    await detail.evaluate(async () => { await (window as AppearanceWindow).desktopAPI.appearance.set({ skin: "nord", colorMode: "dark" }); });
    await expect(page.locator("html")).toHaveAttribute("data-desktop-skin", "nord");
    await openHelpMenu(page);
    await capture(page, "nord-dark-menu");
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    // Existing keyboard command opens real settings; navigation is retained.
    await (await app.browserWindow(page)).evaluate((window) => window.focus());
    await page.getByRole("link", { name: "工作空间设置", exact: true }).and(page.locator('[data-sidebar="menu-button"]')).click();
    await page.getByRole("tab", { name: "外观", exact: true }).click();
    await expect(page.getByRole("radio")).toHaveCount(expectedSkins.length);
    const softSpatial = page.getByRole("radio", { name: "柔和空间 Soft Spatial" });
    await expect(softSpatial).toHaveAccessibleDescription("珍珠灰陶瓷表面、柔和环境光与轻盈圆角，浅色和深色都保留清晰层次。");
    await softSpatial.click();
    await expect(page.locator("html")).toHaveAttribute("data-desktop-skin", "soft-spatial");
    await expect(detail.locator("html")).toHaveAttribute("data-desktop-skin", "soft-spatial");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await capture(page, "soft-spatial-dark-appearance");
    await apply("soft-spatial", "light");
    await capture(page, "soft-spatial-light-appearance");
    await apply("soft-spatial", "dark");
    await page.getByRole("radio", { name: /暖纸/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-desktop-skin", "paper");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByRole("radio", { name: /暖纸/ }).focus(); await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: /松林/ })).toBeChecked();
    await capture(page, "grove-dark-appearance-focus");
    await page.getByRole("combobox", { name: "明暗模式", exact: true }).click();
    await page.getByRole("option", { name: "浅色", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/light/);
    await expect(detail.locator("html")).toHaveClass(/light/);
    await expect(page.getByRole("option", { name: "浅色", exact: true })).toBeHidden();
    await capture(page, "grove-light-appearance");
    const mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate((window) => window.setSize(900, 760));
    await expect.poll(() => page!.evaluate(() => innerWidth)).toBe(900);
    await capture(page, "appearance-narrow");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await mainWindow.evaluate((window) => window.setSize(1380, 1000));
    await expect.poll(() => page!.evaluate(() => innerWidth)).toBe(1380);
    await page.getByRole("button", { name: "新建任务", exact: true }).and(page.locator('[data-sidebar="menu-button"]')).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await capture(page, "grove-light-create-dialog");
    await page.keyboard.press("Escape");
    await page.evaluate(async () => { await (window as AppearanceWindow).desktopAPI.appearance.set({ colorMode: "system" }); });
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
    await expect(page.locator("html")).toHaveClass(/light/); await expect(detail.locator("html")).toHaveClass(/light/);
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = "dark"; });
    await expect(page.locator("html")).toHaveClass(/dark/); await expect(detail.locator("html")).toHaveClass(/dark/);
    await page.getByRole("button", { name: /搜索/ }).first().click();
    await page.getByRole("combobox").fill("切换到深色主题");
    await page.getByRole("option", { name: /切换到深色主题/ }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await apply("nord", "dark");
    await page.addInitScript(() => {
      requestAnimationFrame(() => {
        (window as AppearanceWindow).__appearanceFirstFrame = { skin: document.documentElement.dataset.desktopSkin, dark: document.documentElement.classList.contains("dark"), background: getComputedStyle(document.documentElement).backgroundColor };
      });
    });
    await page.reload();
    await expect.poll(() => page!.evaluate(() => (window as AppearanceWindow).__appearanceFirstFrame)).toMatchObject({ skin: "nord", dark: true, background: "rgb(38, 54, 74)" });
    await expect(page.locator("html")).toHaveAttribute("data-desktop-skin", "nord");
    await expect(page.locator("html")).toHaveClass(/dark/);
    const saved = JSON.parse(await readFile(join(profile, "appearance-preferences.json"), "utf8"));
    expect(saved).toMatchObject({ skin: "nord", colorMode: "dark" });
    await app.close(); app = await launch(); page = await app.firstWindow();
    await expect(page.locator("html")).toHaveAttribute("data-desktop-skin", "nord");
    await expect(page.locator("html")).toHaveClass(/dark/);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBackgroundColor().toLowerCase())).toBe("#26364a");
    await capture(page, "nord-dark-restart");
    expect(errors).toEqual([]);
    await info.attach("appearance-matrix", { body: JSON.stringify({ matrix, saved, errors }, null, 2), contentType: "application/json" });
  } finally {
    if (page && !page.isClosed() && info.status !== info.expectedStatus) {
      await info.attach("failure", { body: await page.screenshot(), contentType: "image/png" });
      await info.attach("failure-text", { body: await page.locator("body").innerText(), contentType: "text/plain" });
    }
    await app?.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()));
    await fixture.api.deleteFeatureWorkspace(fixture.workspace.id);
    if (usePasswordAuth) await api.deletePasswordAccount(username);
    await rm(profile, { recursive: true, force: true });
  }
});
