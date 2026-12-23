import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { AppearanceAPI } from "../apps/desktop/src/shared/appearance";
import { TestApiClient } from "./fixtures";
import { openNewIssue, openSidebarNavigation } from "./fixtures/sidebar-navigation";

type DesktopTestWindow = Window & typeof globalThis & {
  desktopAPI: {
    appearance: AppearanceAPI;
  };
};

interface MockProviderHandle {
  url: string;
  requests: number;
  setMode: (mode: "ok" | "http_503") => void;
  close: () => Promise<void>;
}

async function startLocalMockProvider(options: {
  name: string;
  modelId: string;
  expectedKey?: string;
  refinedText: string;
}): Promise<MockProviderHandle> {
  let mode: "ok" | "http_503" = "ok";
  let requests = 0;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (options.expectedKey) {
      const auth = req.headers.authorization || "";
      if (auth !== `Bearer ${options.expectedKey}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
        return;
      }
    }

    if (req.method === "GET" && (req.url === "/v1/models" || req.url === "/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        object: "list",
        data: [
          { id: options.modelId, object: "model", owned_by: options.name },
          { id: `${options.modelId}-fast`, object: "model", owned_by: options.name },
        ],
      }));
      return;
    }

    requests += 1;
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;

    let body: { messages?: Array<{ role: string; content: string }>; stream?: boolean } = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }

    if (mode === "http_503") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Simulated upstream outage" } }));
      return;
    }

    const isDraft = body.messages?.some(
      (entry) =>
        entry.role === "system" &&
        (entry.content?.includes("Prepare a task draft") || entry.content?.includes("structure rough notes")),
    );

    const output = isDraft
      ? JSON.stringify({
          title: "支持通过邮件和链接邀请项目成员",
          description: "在成员页新增邀请入口，支持发送邮件和复制链接。",
          criteria: [{ text: "邀请链接 7 天后自动失效", source: "7 天后失效" }],
        })
      : JSON.stringify({
          text: options.refinedText,
          questions: [],
        });

    if (body.stream) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      for (let i = 0; i < output.length; i += 24) {
        const chunk = { choices: [{ delta: { content: output.slice(i, i + 24) }, finish_reason: null }] };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
      res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: output }, finish_reason: "stop" }] }));
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/v1`,
    get requests() {
      return requests;
    },
    setMode(next) {
      mode = next;
    },
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

// Isolated real Electron acceptance covering Desktop AI Assist Service Center,
// encrypted API key storage, multi-model failover, circuit breaking & manual
// recovery, plus light/dark/narrow/200%-zoom UI checks.
test("desktop AI assist service center configures models, fails over on outage, opens and recovers circuit", async ({}, info) => {
  test.setTimeout(180_000);
  const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:18572";
  expect(["localhost", "127.0.0.1"]).toContain(new URL(apiBase).hostname);

  const root = resolve(import.meta.dirname, "..");
  const output = join(root, "apps/desktop/out");
  const profile = await mkdtemp(join(tmpdir(), "multica-ai-assist-"));
  const captureDir = process.env.E2E_CAPTURE_DIR || "";

  const primaryKey = "sk-primary-secret-token-987654321";
  const primary = await startLocalMockProvider({
    name: "primary-local",
    modelId: "qwen2.5-primary",
    expectedKey: primaryKey,
    refinedText: "由主模型完成的需求润色文本。",
  });
  const backup = await startLocalMockProvider({
    name: "backup-local",
    modelId: "qwen2.5-backup",
    refinedText: "主模型故障后已自动切换至备用模型完成润色。",
  });

  const api = new TestApiClient();
  const suffix = randomUUID().slice(0, 10);
  await api.login(`e2e-desktop-ai-${suffix}@multica.ai`, "AI 服务中心验收");
  const workspace = await api.ensureWorkspace(`AI 中心 ${suffix}`, `ai-center-${suffix}`);
  await api.markUserOnboarded();
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "zh-Hans" } });
  const token = api.getToken();
  if (!token) throw new Error("Missing desktop fixture token");

  const proxyServer = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname.startsWith("/api/") || pathname.startsWith("/auth/")) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = new Headers();
        for (const key of ["content-type", "accept", "authorization", "x-workspace-id", "x-workspace-slug", "accept-language"]) {
          const value = req.headers[key];
          if (typeof value === "string") headers.set(key, value);
        }
        const response = await fetch(`${apiBase}${req.url}`, {
          method: req.method,
          headers,
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        res.writeHead(response.status, {
          "Content-Type": response.headers.get("content-type") ?? "application/json",
        });
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const file = resolve(output, "renderer", `.${pathname === "/" ? "/index.html" : pathname}`);
      if (!file.startsWith(`${join(output, "renderer")}/`)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const data = await readFile(file);
      const mime: Record<string, string> = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
        ".svg": "image/svg+xml",
      };
      res.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(502);
      res.end();
    }
  });

  let app: ElectronApplication | undefined;
  let page: Page | undefined;
  const pageErrors: string[] = [];

  try {
    await new Promise<void>((done) => proxyServer.listen(0, "127.0.0.1", done));
    const addr = proxyServer.address() as AddressInfo;
    const origin = `http://127.0.0.1:${addr.port}`;

    app = await electron.launch({
      executablePath: join(
        root,
        "apps/desktop/node_modules/electron/dist",
        process.platform === "darwin"
          ? "Electron.app/Contents/MacOS/Electron"
          : process.platform === "win32"
            ? "electron.exe"
            : "electron",
      ),
      args: [join(root, "e2e/fixtures/desktop-ai-assist-electron.mjs")],
      env: {
        ...process.env,
        CHANGELOG_ELECTRON_PROFILE: profile,
        CHANGELOG_E2E_API_URL: origin,
        CHANGELOG_ELECTRON_RENDERER_URL: origin,
        CHANGELOG_ELECTRON_PRELOAD: join(output, "preload/index.js"),
        CHANGELOG_ELECTRON_SYSTEM_LOCALE: "zh-CN",
      },
    });

    page = await app.firstWindow();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.waitForURL(new URL(origin).href);
    await page.locator("#root > *").first().waitFor({ state: "attached", timeout: 30_000 });
    await page.context().addInitScript((authToken) => {
      localStorage.setItem("multica_token", authToken);
      localStorage.setItem("multica-locale", "zh-Hans");
      localStorage.setItem("multica:chat:isOpen", "false");
      localStorage.setItem("multica_create_mode", JSON.stringify({ state: { lastMode: "manual" }, version: 0 }));
    }, token);
    await page.reload({ waitUntil: "domcontentloaded" });
    await openSidebarNavigation(page, { timeout: 45_000 });

    const capture = async (name: string, opts?: { useDeviceScale?: boolean }) => {
      await page!.evaluate(() => document.fonts.ready);
      const outPath = info.outputPath(`${name}.png`);
      await page!.screenshot({
        path: outPath,
        animations: "disabled",
        scale: opts?.useDeviceScale ? "device" : "css",
      });
      await info.attach(name, { path: outPath, contentType: "image/png" });
      if (captureDir) {
        await copyFile(outPath, join(captureDir, `${name}.png`));
      }
    };

    const setColorMode = async (colorMode: "light" | "dark") => {
      await page!.evaluate(async (mode) => {
        await (window as DesktopTestWindow).desktopAPI.appearance.set({ skin: "graphite", colorMode: mode });
      }, colorMode);
      await expect(page!.locator("html")).toHaveClass(new RegExp(colorMode));
    };

    // 1. Open Settings -> AI 辅助服务
    await page.getByRole("link", { name: "工作空间设置", exact: true }).and(page.locator('[data-sidebar="menu-button"]')).click();
    await page.getByRole("tab", { name: "AI 辅助服务", exact: true }).click();
    const panel = page.getByRole("tabpanel");
    await expect(panel.getByRole("heading", { name: "AI 辅助服务", exact: true })).toBeVisible();
    await expect(panel.getByText("企业数据边界策略", { exact: true })).toBeVisible();

    // 2. Add Primary Local provider with API key, fetch models, test connection, save
    await panel.getByRole("button", { name: "新增模型服务", exact: true }).click();
    await panel.getByLabel("配置名称", { exact: true }).fill("本机主模型");
    await panel.getByLabel("API Base URL", { exact: true }).fill(primary.url);
    await panel.getByPlaceholder("留空则保持原有密钥不变").fill(primaryKey);
    await panel.getByRole("button", { name: "获取模型列表", exact: true }).click();
    await expect(panel.getByPlaceholder("qwen2.5:14b")).toHaveValue("qwen2.5-primary");
    await panel.getByLabel("最大重试次数", { exact: true }).fill("0");
    await panel.getByRole("button", { name: "测试", exact: true }).click();
    await expect(panel.getByText(/连接成功/)).toBeVisible();
    await panel.getByRole("button", { name: "保存配置", exact: true }).click();
    await expect(panel.getByText("本机主模型", { exact: true }).first()).toBeVisible();
    await expect(panel.getByText(/密钥已加密/)).toBeVisible();

    // Verify zero plaintext secret persisted on disk
    const persisted = await readFile(join(profile, "ai-assist-config.json"), "utf8");
    expect(persisted).not.toContain(primaryKey);

    // 3. Add Backup Local provider
    await panel.getByRole("button", { name: "新增模型服务", exact: true }).click();
    await panel.getByLabel("配置名称", { exact: true }).fill("本机备用模型");
    await panel.getByLabel("API Base URL", { exact: true }).fill(backup.url);
    await panel.getByRole("button", { name: "获取模型列表", exact: true }).click();
    await expect(panel.getByPlaceholder("qwen2.5:14b")).toHaveValue("qwen2.5-backup");
    await panel.getByLabel("最大重试次数", { exact: true }).fill("0");
    await panel.getByRole("button", { name: "保存配置", exact: true }).click();
    await expect(panel.getByText("本机备用模型", { exact: true }).first()).toBeVisible();

    // 4. Switch to local-only mode so failover runs strictly across Primary -> Backup
    await panel.getByRole("radio", { name: /使用本机独立配置/ }).click();
    await expect(panel.getByRole("radio", { name: /使用本机独立配置/ })).toHaveAttribute("aria-checked", "true");
    await expect(panel.getByText("多模型自动切换链路", { exact: true })).toBeVisible();
    await expect(panel.getByText("服务健康状态与熔断", { exact: true })).toBeVisible();

    // 5. Capture light, dark, narrow (860px), and 200% zoom screenshots
    await setColorMode("light");
    await capture("desktop-ai-services-light-1380");

    await setColorMode("dark");
    await capture("desktop-ai-services-dark-1380");

    await setColorMode("light");
    const bw = await app.browserWindow(page);
    await bw.evaluate((win) => win.setSize(860, 900));
    await expect.poll(() => page!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
    await capture("desktop-ai-services-narrow-860");

    await bw.evaluate((win) => {
      win.setSize(1380, 1000);
      win.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page!.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(720);
    await expect.poll(() => page!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
    await expect(panel.getByRole("button", { name: "新增模型服务", exact: true })).toBeVisible();
    await capture("desktop-ai-services-zoom-200", { useDeviceScale: true });
    await bw.evaluate((win) => win.webContents.setZoomFactor(1));
    await expect.poll(() => page!.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1200);

    // 6. Trigger 3 consecutive failures on Primary -> automatic failover to Backup & open circuit
    primary.setMode("http_503");
    await openNewIssue(page);
    const dialog = page.getByRole("dialog", { name: "新建任务", exact: true });
    await expect(dialog).toBeVisible();
    const editor = dialog.locator('.ProseMirror.rich-text-editor[contenteditable="true"]');

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await editor.fill(`第 ${attempt + 1} 次测试主模型故障自动切换至备用模型`);
      await dialog.getByRole("button", { name: /^(完善描述|帮我完善)$/ }).click();
      await expect(editor).toHaveText("主模型故障后已自动切换至备用模型完成润色。", { timeout: 15_000 });
    }
    expect(backup.requests).toBeGreaterThanOrEqual(3);

    // 7. Close dialog and inspect health panel -> Primary must be OPEN -> recover manually
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const openBadge = panel.getByText(/已熔断 \(\d+s\)/).first();
    await expect(openBadge).toBeVisible({ timeout: 10_000 });
    const resetBtn = panel.getByRole("button", { name: "手动恢复", exact: true });
    await expect(resetBtn).toBeVisible();
    await panel.getByText("多模型自动切换链路", { exact: true }).scrollIntoViewIfNeeded();
    await resetBtn.scrollIntoViewIfNeeded();
    await capture("desktop-ai-services-circuit-open");

    primary.setMode("ok");
    await resetBtn.click();
    await expect(panel.getByText(/已熔断 \(\d+s\)/)).toHaveCount(0);

    // 8. Dark mode structured draft review with streaming & source highlight
    await setColorMode("dark");
    await openNewIssue(page);
    await expect(dialog).toBeVisible();
    await editor.fill("支持发送邮件和复制链接邀请成员，链接 7 天后失效");
    await dialog.getByRole("button", { name: "智能整理", exact: true }).click();
    const review = page.getByTestId("issue-draft-review");
    await expect(review).toBeVisible({ timeout: 15_000 });
    await expect(review.getByRole("textbox", { name: "草稿标题", exact: true })).toHaveValue("支持通过邮件和链接邀请项目成员");
    await capture("desktop-draft-review-dark");

    expect(pageErrors).toEqual([]);
  } catch (error) {
    if (page && !page.isClosed()) {
      await info.attach("desktop-ai-assist-failure", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
    }
    throw error;
  } finally {
    try {
      await app?.close();
    } finally {
      await Promise.all([
        primary.close(),
        backup.close(),
        new Promise<void>((done) => proxyServer.close(() => done())),
      ]);
      try {
        await api.deleteFeatureWorkspace(workspace.id);
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    }
  }
});
