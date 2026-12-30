import { parseAccountPath } from "../packages/core/paths/account";
import type { AppearanceAPI, DesktopSkin } from "../apps/desktop/src/shared/appearance";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { p1DB } from "./fixtures/project-p1";
import { nativeScreenshot, openDesktop } from "./fixtures/collaboration-native";
import { openSidebarNavigation } from "./fixtures/sidebar-navigation";

type Native = Awaited<ReturnType<typeof openDesktop>>;
type Locale = "en" | "zh-Hans";
type Platform = "Web" | "Desktop";
type Profile = { id: string; name: string; timezone: string | null };
type AppearanceWindow = Window & { desktopAPI: { appearance: AppearanceAPI } };
const expectedSkins = [
  "prism", "obsidian", "vanguard", "hologram", "titanium", "nebula",
  "soft-spatial", "graphite", "paper", "grove", "nord", "glass",
] as const satisfies readonly DesktopSkin[];
const navigation = (page: Page) => page.getByRole("navigation", { name: /^(Application navigation|应用导航)$/ });
const accountButton = (page: Page) => navigation(page).getByRole("button").filter({ has: page.locator('[data-slot="avatar"]') });
const sidebarToggle = (page: Page) => page.locator('[data-slot="sidebar-trigger"]:visible').first();
const panel = (page: Page) => page.getByRole("dialog", { name: /^(Personal settings|个人设置|Settings|设置)$/ });
const copy = {
  en: { profile: "Edit profile", settings: "Settings", preferences: "Preferences", shortcuts: "Shortcuts", help: "Help and feedback", logout: "Log out", theme: "Theme", light: "Light", dark: "Dark", system: "System", close: "Close", appearance: "Appearance", feedback: "Feedback", helpTrigger: "Help", docs: "Docs", changelog: "Changelog" },
  "zh-Hans": { profile: "编辑个人资料", settings: "设置", preferences: "偏好设置", shortcuts: "快捷键", help: "帮助与反馈", logout: "退出登录", theme: "主题", light: "浅色", dark: "深色", system: "跟随系统", close: "关闭", appearance: "外观", feedback: "意见反馈", helpTrigger: "帮助", docs: "使用文档", changelog: "变更说明" },
} as const;

function prerequisites(platform: Platform) {
  expect(process.env.E2E_PASSWORD_AUTH, "This journey owns synthetic password actors").toBe("1");
  for (const key of ["COLLABORATION_E2E_API_URL", "NEXT_PUBLIC_API_URL", "DATABASE_URL"] as const) {
    expect(process.env[key], `${key} must identify the task-owned environment`).toBeTruthy();
    expect(["localhost", "127.0.0.1"]).toContain(new URL(process.env[key]!).hostname);
  }
  if (platform === "Desktop") expect(process.env.COLLABORATION_ELECTRON_RENDERER_URL).toBeTruthy();
}

async function seed() {
  const api = new TestApiClient();
  const key = randomUUID().replaceAll("-", "").slice(0, 10);
  const username = `avatar${key}`;
  const name = `Avatar menu viewer ${key} with a deliberately long display name`;
  await api.registerPassword(username, `Avatar-${key}-123!`, name);
  const workspace = await api.ensureWorkspace(`Avatar menu ${key}`, `avatar-${key}`);
  await api.requestJSON("/api/me/onboarding", { method: "PATCH", body: { questionnaire: { source: ["friends_colleagues"] } } });
  await api.requestJSON("/api/me/onboarding/complete", { method: "POST", body: {} });
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
  let workspaceDeleted = false;
  return {
    api, key, username, name, workspace,
    async removeWorkspace() {
      if (workspaceDeleted) return;
      api.setWorkspaceId(workspace.id); api.setWorkspaceSlug(workspace.slug);
      await api.deleteFeatureWorkspace(workspace.id);
      workspaceDeleted = true;
      api.setWorkspaceId(""); api.setWorkspaceSlug("");
    },
    async cleanup() { await this.removeWorkspace(); await api.deletePasswordAccount(username); },
  };
}

async function start(platform: Platform, webPage: Page, fixture: Awaited<ReturnType<typeof seed>>, info: TestInfo) {
  const profile = platform === "Desktop" ? mkdtempSync(join(tmpdir(), "multica-avatar-menu-c-")) : null;
  const native = profile ? await openDesktop(profile, { token: fixture.api.getToken()! }) : undefined;
  const page = native?.page ?? webPage;
  page.setDefaultTimeout(15_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(({ token, key, desktop }) => {
    localStorage.setItem("multica_token", token);
    localStorage.setItem("multica:chat:isOpen", "false");
    if (localStorage.getItem("avatar-menu-test-seed") === key) return;
    localStorage.setItem("avatar-menu-test-seed", key);
    localStorage.setItem("multica-locale", "en");
    document.cookie = "multica-locale=en; path=/; SameSite=Lax";
    if (!desktop) localStorage.setItem("theme", "light");
  }, { token: fixture.api.getToken()!, key: fixture.key, desktop: Boolean(native) });
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: { url: string; error: string | undefined }[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("requestfailed", (request) => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  const runtime = { page, native, errors, consoleErrors, failedRequests, async close() {
    await native?.app.close();
    if (profile) rmSync(profile, { recursive: true, force: true });
  } };
  try {
    if (native) {
      await native.start();
      await expect(navigation(page)).toBeVisible();
      await navigate(page, native, `/${fixture.workspace.slug}/my-issues`);
    } else await page.goto(`/${fixture.workspace.slug}/my-issues`);
    await resize(page, native, 1440, 960);
    await expect(navigation(page)).toBeVisible();
    return runtime;
  } catch (error) {
    await failureDiagnostics(runtime, info, "startup");
    // start() can reject before the caller receives its runtime. This helper
    // still owns the native process/profile and must close both on that path.
    await runtime.close();
    throw error;
  }
}

async function failureDiagnostics(runtime: {
  page: Page; native?: Native; errors: string[]; consoleErrors: string[];
  failedRequests: { url: string; error: string | undefined }[];
}, info: TestInfo, phase: string) {
  const { page, native } = runtime;
  await info.attach(`${phase}-runtime-errors`, {
    body: JSON.stringify({ url: page.url(), errors: runtime.errors, consoleErrors: runtime.consoleErrors, failedRequests: runtime.failedRequests }, null, 2),
    contentType: "application/json",
  }).catch(() => undefined);
  if (page.isClosed()) return;
  await info.attach(`${phase}-body`, { body: await page.locator("body").innerText({ timeout: 3000 }).catch(() => "Body unavailable"), contentType: "text/plain" }).catch(() => undefined);
  const state = await page.evaluate(() => ({ readyState: document.readyState, active: document.activeElement?.outerHTML.slice(0, 1500),
    resources: performance.getEntriesByType("resource").map((entry) => ({ name: entry.name, duration: entry.duration })),
    navigation: performance.getEntriesByType("navigation").map((entry) => entry.toJSON()),
  })).catch(() => null);
  await info.attach(`${phase}-document-state`, { body: JSON.stringify(state, null, 2), contentType: "application/json" }).catch(() => undefined);
  if (native) {
    const state = await native.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => ({
      url: window.webContents.getURL(), loading: window.webContents.isLoading(), crashed: window.webContents.isCrashed(),
    }))).catch(() => null);
    await info.attach(`${phase}-native-windows`, { body: JSON.stringify(state, null, 2), contentType: "application/json" }).catch(() => undefined);
  }
  const screenshot = await page.screenshot({ timeout: 5000 }).catch(() => null);
  if (screenshot) await info.attach(`${phase}-screenshot`, { body: screenshot, contentType: "image/png" }).catch(() => undefined);
}

async function navigate(page: Page, native: Native | undefined, path: string) {
  if (native) await page.evaluate((target) => window.dispatchEvent(new CustomEvent("multica:navigate", { detail: { path: target } })), path);
  else await page.goto(path);
  await expect(navigation(page)).toBeVisible();
}

async function expectAccountScope(page: Page, native: Native | undefined) {
  if (native) {
    // Electron's address bar stays at the renderer origin. Its persisted tab
    // state plus mounted account content prove the route has actually committed.
    await expect.poll(async () => {
      const state = await page.evaluate(() => {
        const raw = localStorage.getItem("multica_tabs");
        if (!raw) return null;
        const { state } = JSON.parse(raw) as { state: {
          activeScope: string; activeWorkspaceSlug: string | null;
          accountGroup: { activeTabId: string; tabs: { id: string; url: string }[] } | null;
        } };
        return { scope: state.activeScope, workspace: state.activeWorkspaceSlug,
          path: state.accountGroup?.tabs.find((tab) => tab.id === state.accountGroup?.activeTabId)?.url ?? null };
      });
      return state && { scope: state.scope, workspace: state.workspace,
        destination: state.path ? parseAccountPath(state.path) : null };
    }).toEqual({ scope: "account", workspace: null, destination: { view: "current", issueId: null, commentId: null } });
  } else await expect.poll(() => {
    const url = new URL(page.url());
    return parseAccountPath(`${url.pathname}${url.search}${url.hash}`);
  }).toEqual({ view: "current", issueId: null, commentId: null });
  await expect(page.getByRole("heading", { name: "Current handling", exact: true })).toBeVisible();
  await settled(page);
}

async function resize(page: Page, native: Native | undefined, width: number, height: number, zoom = 1) {
  if (native) {
    const window = await native.app.browserWindow(page);
    try { await window.evaluate((target, size) => { target.webContents.setZoomFactor(size.zoom); target.setContentSize(size.width, size.height); }, { width, height, zoom }); }
    finally { await window.dispose(); }
  } else await page.setViewportSize({ width, height });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width / zoom);
}

async function settled(page: Page) {
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) =>
    (animation.playState === "running" || animation.pending) && animation.effect?.getComputedTiming().endTime !== Infinity).length)).toBe(0);
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
}

async function capture(page: Page, native: Native | undefined, info: TestInfo, name: string, surface: Locator) {
  await settled(page);
  await expect(surface).toBeVisible();
  const geometry = await surface.evaluate((element) => {
    const r = element.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom, viewport: { width: innerWidth, height: innerHeight, devicePixelRatio }, documentWidth: document.documentElement.scrollWidth };
  });
  expect(geometry.x).toBeGreaterThanOrEqual(-1); expect(geometry.y).toBeGreaterThanOrEqual(-1);
  expect(geometry.right).toBeLessThanOrEqual(geometry.viewport.width + 1);
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport.height + 1);
  expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewport.width + 1);
  const path = info.outputPath(`${name}.png`);
  if (native) await nativeScreenshot(native.app, page, path);
  else await page.screenshot({ path, fullPage: false, scale: "css" });
  await info.attach(name, { path, contentType: "image/png" });
  await info.attach(`${name}-geometry`, { body: JSON.stringify(geometry, null, 2), contentType: "application/json" });
}

async function rootMenu(page: Page, locale: Locale = "en") {
  // Do not expand the icon rail merely to open its avatar.
  if (!await navigation(page).isVisible()) await openSidebarNavigation(page);
  await accountButton(page).click();
  await expect(page.getByRole("menuitem", { name: copy[locale].logout, exact: true })).toBeVisible();
  return page.getByRole("menu").filter({ has: page.getByRole("menuitem", { name: copy[locale].profile, exact: true }) });
}

async function verifyRoot(page: Page, locale: Locale) {
  const c = copy[locale];
  const menu = await rootMenu(page, locale);
  // Five menuitem rows plus the inline theme icon radio group.
  await expect(menu.getByRole("menuitem")).toHaveText([new RegExp(".+"), c.settings, c.shortcuts, c.help, c.logout]);
  await expect(menu.getByRole("menuitem", { name: c.profile, exact: true })).toHaveCount(1);
  await expect(menu.getByText(c.theme, { exact: true })).toBeVisible();
  for (const label of [c.light, c.dark, c.system]) {
    await expect(menu.getByRole("menuitemradio", { name: label, exact: true })).toBeVisible();
  }
  const order = await menu.locator('[role="menuitem"], [role="menuitemradio"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? node.textContent?.trim()));
  expect(order.slice(2, 5)).toEqual([c.light, c.dark, c.system]);
  return menu;
}

async function verifyIdentityEmail(menu: Locator, locale: Locale, name: string, email: string) {
  const identity = menu.getByRole("menuitem", { name: copy[locale].profile, exact: true });
  await expect(identity).toHaveAccessibleDescription(`${name} · ${email}`);
  const line = identity.getByText(email, { exact: true });
  await line.scrollIntoViewIfNeeded();
  await expect(line).toBeVisible();
  await expect(line).toBeInViewport({ ratio: 1 });
  const geometry = await line.evaluate((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const header = element.closest('[role="menuitem"]')!.getBoundingClientRect();
    return { clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
      textOverflow: style.textOverflow, overflowX: style.overflowX, whiteSpace: style.whiteSpace,
      width: box.width, height: box.height, left: box.left, right: box.right, headerLeft: header.left, headerRight: header.right };
  });
  expect(geometry.width).toBeGreaterThan(0); expect(geometry.height).toBeGreaterThan(0);
  expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
  expect(geometry.textOverflow).toBe("ellipsis"); expect(geometry.overflowX).toBe("hidden");
  expect(geometry.whiteSpace).toBe("nowrap");
  expect(geometry.left).toBeGreaterThanOrEqual(geometry.headerLeft);
  expect(geometry.right).toBeLessThanOrEqual(geometry.headerRight);
  return geometry;
}

async function verifyThemeIcons(menu: Locator, info: TestInfo, name: string) {
  const geometry = await menu.getByRole("menuitemradio").evaluateAll((items) => items.map((item) => {
    const box = item.getBoundingClientRect();
    const icon = item.querySelector(":scope > svg");
    if (!icon || !icon.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) throw new Error("Missing visible theme icon");
    const rect = icon.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    return { label: item.getAttribute("aria-label"), title: item.getAttribute("title"),
      left: box.left, right: box.right, width: box.width, height: box.height,
      iconWidth: rect.width, iconHeight: rect.height, dx: rect.left + rect.width / 2 - x, dy: rect.top + rect.height / 2 - y,
      hit: item.contains(document.elementFromPoint(x, y)) };
  }));
  await info.attach(`${name}-theme-icons`, { body: JSON.stringify(geometry, null, 2), contentType: "application/json" });
  expect(geometry).toHaveLength(3);
  for (const [index, row] of geometry.entries()) {
    expect(row.title).toBe(row.label);
    expect(row.hit, row.label ?? "Theme option").toBe(true);
    expect(row.iconWidth).toBeGreaterThan(0);
    expect(row.iconHeight).toBe(row.iconWidth);
    expect(Math.abs(row.dx)).toBeLessThanOrEqual(1);
    expect(Math.abs(row.dy)).toBeLessThanOrEqual(1);
    expect(row.width - row.iconWidth).toBeGreaterThanOrEqual(4);
    expect(row.height - row.iconHeight).toBeGreaterThanOrEqual(4);
    const next = geometry[index + 1];
    if (next) expect(row.right).toBeLessThanOrEqual(next.left);
  }
}

async function verifyCompactSettingsTabs(page: Page, locale: Locale, info: TestInfo, name: string) {
  const tabs = panel(page).getByRole("tab");
  const selected = panel(page).getByRole("tab", { name: copy[locale].preferences, exact: true });
  const samples = [];
  for (const tab of [selected, tabs.first(), tabs.last()]) {
    await tab.scrollIntoViewIfNeeded();
    await expect(tab).toBeInViewport({ ratio: 1 });
    const geometry = await tab.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const clip = element.closest('[role="tablist"]')!.parentElement!.getBoundingClientRect();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const rects: DOMRect[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(node); rects.push(...range.getClientRects());
      }
      return { label: element.textContent, itemLeft: box.left, itemRight: box.right,
        textLeft: Math.min(...rects.map((rect) => rect.left)), textRight: Math.max(...rects.map((rect) => rect.right)),
        clipLeft: Math.max(0, clip.left), clipRight: Math.min(innerWidth, clip.right) };
    });
    samples.push(geometry);
    await info.attach(`${name}-tab-${samples.length}`, { body: JSON.stringify(geometry, null, 2), contentType: "application/json" });
    expect(geometry.itemLeft).toBeGreaterThanOrEqual(geometry.clipLeft);
    expect(geometry.itemRight).toBeLessThanOrEqual(geometry.clipRight);
    expect(geometry.textLeft).toBeGreaterThanOrEqual(geometry.clipLeft);
    expect(geometry.textRight).toBeLessThanOrEqual(geometry.clipRight);
    await tab.click(); await expect(tab).toHaveAttribute("aria-selected", "true");
  }
  await selected.scrollIntoViewIfNeeded(); await selected.click();
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await expect(selected).toBeInViewport({ ratio: 1 });
}

async function dismissRoot(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(accountButton(page)).toBeFocused();
}

async function openSection(page: Page, section: "profile" | "preferences" | "shortcuts", locale: Locale = "en") {
  await rootMenu(page, locale);
  const menuKey = section === "preferences" ? "settings" : section;
  await page.getByRole("menuitem", { name: copy[locale][menuKey], exact: true }).click();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await settled(page);
  expect(await panel(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
  return panel(page);
}

async function closePanel(page: Page, locale: Locale = "en") {
  await panel(page).getByRole("button", { name: copy[locale].close, exact: true }).click();
  await expect(panel(page)).toBeHidden();
  await settled(page);
}

async function chooseTheme(page: Page, value: "light" | "dark" | "system", locale: Locale = "en") {
  const option = page.getByRole("menuitemradio", { name: copy[locale][value], exact: true });
  await option.click();
  await expect(option).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("menuitem", { name: copy[locale].logout, exact: true })).toBeVisible();
  if (value !== "system") await expect(page.locator("html")).toHaveClass(new RegExp(value));
}

async function helpSnapshot(page: Page) {
  await rootMenu(page);
  await page.getByRole("menuitem", { name: "Help and feedback", exact: true }).click();
  const feedback = page.getByRole("menuitem", { name: "Feedback", exact: true });
  await expect(feedback).toBeVisible();
  const menu = page.getByRole("menu").filter({ has: feedback });
  const text = (await menu.innerText()).trim();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return text;
}

test.beforeEach(() => test.skip(process.env.E2E_PASSWORD_AUTH !== "1", "Requires the isolated password API and production Web/native renderer"));

for (const platform of ["Web", "Desktop"] as const) {
  test(`${platform} avatar menu C preserves context, saves current drafts and works without workspaces`, async ({ page: webPage }, info) => {
    test.setTimeout(240_000); prerequisites(platform);
    const fixture = await seed();
    let runtime: Awaited<ReturnType<typeof start>> | undefined;
    const releases: (() => void)[] = [];
    try {
      runtime = await start(platform, webPage, fixture, info);
      const { page, native } = runtime;
      const originalUrl = page.url();
      const originalTabs = native ? await page.locator("[data-tab-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-tab-id"))) : [];
      const menu = await verifyRoot(page, "en");
      await expect(menu.getByRole("menuitem", { name: "Edit profile", exact: true })).toHaveAccessibleDescription(new RegExp(fixture.name));
      await chooseTheme(page, "dark"); await chooseTheme(page, "light"); await chooseTheme(page, "system");
      if (native) await native.app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = "dark"; });
      else await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await expect(page.locator("html")).toHaveClass(/dark/);
      await expect(page.getByRole("menuitemradio", { name: "System", exact: true })).toHaveAttribute("aria-checked", "true");
      await dismissRoot(page);

      await openSection(page, "preferences");
      await expect(panel(page).getByRole("tab", { name: "Preferences", exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(panel(page).getByRole("combobox", { name: "Language", exact: true })).toBeVisible();
      await expect(panel(page).getByRole("switch", { name: "Floating chat window" })).toHaveCount(0);
      await expect(panel(page).getByRole("tab", { name: "Appearance", exact: true })).toHaveCount(native ? 1 : 0);
      if (native) {
        await panel(page).getByRole("tab", { name: "Appearance", exact: true }).click();
        await expect(panel(page).getByRole("radio")).toHaveCount(expectedSkins.length);
      }
      await closePanel(page); expect(page.url()).toBe(originalUrl);
      await expect(accountButton(page)).toBeFocused();
      await openSection(page, "shortcuts");
      await expect(panel(page).getByRole("tab", { name: "Shortcuts", exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(panel(page).getByRole("textbox", { name: "Search actions...", exact: true })).toBeVisible();
      const record = panel(page).getByRole("button", { name: "Change shortcut for Open search", exact: true });
      await record.click();
      await expect(record).toContainText("Press keys");
      await page.keyboard.press("Escape");
      await expect(panel(page)).toBeVisible(); await expect(record).not.toContainText("Press keys");
      await closePanel(page); expect(page.url()).toBe(originalUrl);
      if (native) expect(await page.locator("[data-tab-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-tab-id")))).toEqual(originalTabs);
      const currentWorkspace = navigation(page).getByRole("button", { name: fixture.workspace.name, exact: true });
      await expect(currentWorkspace).toHaveAttribute("data-workspace-slug", fixture.workspace.slug);
      await expect(currentWorkspace).toHaveAttribute("aria-current", "location");

      // Close immediately after typing: the latest keystroke must survive debounce cancellation.
      await openSection(page, "profile");
      const savedName = `Saved avatar ${fixture.key}`;
      await panel(page).getByRole("textbox", { name: "Name", exact: true }).fill(savedName);
      await closePanel(page);
      await expect.poll(async () => (await fixture.api.requestJSON<Profile>("/api/me")).name).toBe(savedName);
      await openSection(page, "profile");
      await expect(panel(page).getByRole("textbox", { name: "Name", exact: true })).toHaveValue(savedName);

      // A → in-flight B → A must serialize the return to A rather than treating it as unchanged.
      const pendingName = `Pending avatar ${fixture.key}`;
      let releaseWrite!: () => void;
      const heldWrite = new Promise<void>((resolve) => { releaseWrite = resolve; }); releases.push(releaseWrite);
      let writeSeen = false;
      const holdProfile = async (route: Route) => {
        const request = route.request();
        if (request.method() === "PATCH" && request.postDataJSON()?.name === pendingName) {
          writeSeen = true; await heldWrite; await route.continue();
        } else await route.continue();
      };
      await page.route("**/api/me", holdProfile);
      await panel(page).getByRole("textbox", { name: "Name", exact: true }).fill(pendingName);
      await expect.poll(() => writeSeen).toBe(true);
      await panel(page).getByRole("textbox", { name: "Name", exact: true }).fill(savedName);
      await panel(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(panel(page)).toBeVisible();
      await expect(panel(page).getByText("Saving your latest changes...", { exact: true })).toBeVisible();
      releaseWrite();
      await expect(panel(page)).toBeHidden();
      await expect.poll(async () => (await fixture.api.requestJSON<Profile>("/api/me")).name).toBe(savedName);
      await page.unroute("**/api/me", holdProfile);

      // A section switch owns focus while its current profile revision saves.
      const switchedName = `Switched avatar ${fixture.key}`;
      let releaseSwitch!: () => void;
      const switchGate = new Promise<void>((resolve) => { releaseSwitch = resolve; }); releases.push(releaseSwitch);
      const holdSwitch = async (route: Route) => {
        if (route.request().method() === "PATCH" && route.request().postDataJSON()?.name === switchedName) {
          await switchGate; await route.continue();
        } else await route.continue();
      };
      await page.route("**/api/me", holdSwitch);
      await openSection(page, "profile");
      await panel(page).getByRole("textbox", { name: "Name", exact: true }).fill(switchedName);
      const preferencesTab = panel(page).getByRole("tab", { name: "Preferences", exact: true });
      await preferencesTab.click();
      await expect(panel(page).getByText("Saving your latest changes...", { exact: true })).toBeVisible();
      await expect(panel(page).getByRole("tab", { name: "Profile", exact: true })).toHaveAttribute("aria-selected", "true");
      expect(await panel(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
      releaseSwitch();
      await expect(preferencesTab).toHaveAttribute("aria-selected", "true");
      await settled(page);
      await expect(preferencesTab).toBeFocused();
      expect((await fixture.api.requestJSON<Profile>("/api/me")).name).toBe(switchedName);
      await closePanel(page); await page.unroute("**/api/me", holdSwitch);

      const failedName = `Retry avatar ${fixture.key}`;
      const rejectProfile = async (route: Route) => {
        if (route.request().method() === "PATCH" && route.request().postDataJSON()?.name === failedName) {
          await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Avatar acceptance save unavailable" }) });
        } else await route.continue();
      };
      await page.route("**/api/me", rejectProfile);
      await openSection(page, "profile");
      await panel(page).getByRole("textbox", { name: "Name", exact: true }).fill(failedName);
      await panel(page).getByRole("tab", { name: "Shortcuts", exact: true }).click();
      await expect(panel(page).getByRole("button", { name: "Retry save", exact: true })).toBeVisible();
      await expect(panel(page).getByRole("textbox", { name: "Name", exact: true })).toHaveValue(failedName);
      await expect(panel(page).getByRole("tab", { name: "Profile", exact: true })).toHaveAttribute("aria-selected", "true");
      expect(await panel(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await capture(page, native, info, `${platform}-failed-draft-retained`, panel(page));
      await page.unroute("**/api/me", rejectProfile);
      await panel(page).getByRole("button", { name: "Retry save", exact: true }).click();
      await expect(panel(page).getByRole("tab", { name: "Shortcuts", exact: true })).toHaveAttribute("aria-selected", "true");
      await settled(page);
      await expect(panel(page).getByRole("tab", { name: "Shortcuts", exact: true })).toBeFocused();
      await closePanel(page);
      await expect.poll(async () => (await fixture.api.requestJSON<Profile>("/api/me")).name).toBe(failedName);

      // A deliberately held transport is failure injection, not a backend cancellation guarantee.
      const uncertainName = `Unconfirmed avatar ${fixture.key}`;
      let releaseUncertain!: () => void;
      const uncertain = new Promise<void>((resolve) => { releaseUncertain = resolve; }); releases.push(releaseUncertain);
      const holdUncertain = async (route: Route) => {
        if (route.request().method() === "PATCH" && route.request().postDataJSON()?.name === uncertainName) {
          await uncertain; await route.continue();
        } else await route.continue();
      };
      await page.route("**/api/me", holdUncertain);
      await openSection(page, "profile");
      await panel(page).getByRole("textbox", { name: "Name", exact: true }).fill(uncertainName);
      await panel(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(panel(page).getByRole("button", { name: "Close (save result unconfirmed)", exact: true })).toBeVisible({ timeout: 15_000 });
      await panel(page).getByRole("button", { name: "Close (save result unconfirmed)", exact: true }).click();
      await expect(panel(page)).toBeHidden();
      await openSection(page, "profile");
      await expect(panel(page).getByText("An earlier save is still pending. You can edit your draft after its result is confirmed.", { exact: true })).toBeVisible();
      await expect(panel(page).getByRole("textbox", { name: "Name", exact: true })).toHaveCount(0);
      releaseUncertain();
      await expect(panel(page).getByRole("textbox", { name: "Name", exact: true })).toHaveValue(uncertainName);
      await closePanel(page); await page.unroute("**/api/me", holdUncertain);

      await expect(navigation(page).getByRole("button", { name: "Help", exact: true })).toHaveCount(0);
      const accountHelp = await helpSnapshot(page);
      expect(accountHelp).toContain("Docs"); expect(accountHelp).toContain("Changelog");
      expect(accountHelp).toContain("Feedback");

      // Leave the active workspace before deleting this journey's only one.
      // Deleting an active workspace intentionally triggers the realtime shell's
      // workspace-loss navigation, which would race an immediate goto/reload.
      await navigate(page, native, "/account");
      await expectAccountScope(page, native);
      await fixture.removeWorkspace();
      await expect.poll(() => fixture.api.getWorkspaces()).toEqual([]);
      // Account preview can retain its last directory snapshot after an external
      // fixture delete. Reload only now, after account scope and deletion settle,
      // to verify the genuine empty directory through fresh client bootstrap.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expectAccountScope(page, native);
      const directory = navigation(page).getByRole("group", { name: "Workspaces", exact: true });
      await expect(directory.getByRole("button", { name: "Create workspace", exact: true })).toBeVisible();
      await expect(directory.locator('[data-sidebar="rail-workspace"]')).toHaveCount(0);
      await expectAccountScope(page, native);
      let accountName = uncertainName;
      for (const state of ["empty", "pending", "failed"] as const) {
        let releaseDirectory!: () => void;
        const directoryGate = new Promise<void>((resolve) => { releaseDirectory = resolve; }); releases.push(releaseDirectory);
        const directoryHandler = async (route: Route) => {
          if (state === "pending") { await directoryGate; await route.continue(); }
          else if (state === "failed") await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Avatar acceptance directory unavailable" }) });
          else await route.continue();
        };
        if (state !== "empty") { await page.route("**/api/workspaces", directoryHandler); await page.reload({ waitUntil: "domcontentloaded" }); }
        await expect(navigation(page)).toBeVisible();
        await expectAccountScope(page, native);
        const personalRequests: { path: string; workspaceHeader: string | undefined }[] = [];
        const observe = (request: import("@playwright/test").Request) => {
          const url = new URL(request.url());
          if (url.pathname === "/api/me") personalRequests.push({ path: url.pathname, workspaceHeader: request.headers()["x-workspace-id"] ?? request.headers()["x-workspace-slug"] });
        };
        page.on("request", observe);
        await openSection(page, "preferences");
        await expect(panel(page).getByRole("combobox", { name: "Viewing Timezone", exact: true })).toBeVisible();
        await panel(page).getByRole("tab", { name: "Profile", exact: true }).click();
        await expect(panel(page).getByRole("textbox", { name: "Name", exact: true })).toHaveValue(accountName);
        accountName = `Account ${state} ${fixture.key}`;
        await panel(page).getByRole("textbox", { name: "Name", exact: true }).fill(accountName);
        await panel(page).getByRole("tab", { name: "Shortcuts", exact: true }).click();
        await expect(panel(page).getByRole("textbox", { name: "Search actions...", exact: true })).toBeVisible();
        await capture(page, native, info, `${platform}-account-${state}`, panel(page));
        await closePanel(page); page.off("request", observe);
        expect(personalRequests.length).toBeGreaterThan(0);
        expect(personalRequests.every((request) => request.workspaceHeader === undefined)).toBe(true);
        expect((await fixture.api.requestJSON<Profile>("/api/me")).name).toBe(accountName);
        await rootMenu(page); await page.getByRole("menuitem", { name: "Help and feedback", exact: true }).click();
        await expect(page.getByRole("menuitem", { name: "Feedback", exact: true })).toBeVisible();
        for (const name of ["Docs", "Changelog"]) {
          const entry = page.getByRole("menuitem", { name, exact: true });
          await expect(entry).toBeVisible();
          const href = await entry.getAttribute("href");
          expect(href).not.toBeNull();
          const destination = new URL(href!, page.url());
          expect(`${destination.pathname}${destination.search}`).toBe(`/account?view=current&help=${name.toLowerCase()}`);
          if (!native) expect(href).toBe(`/account?view=current&help=${name.toLowerCase()}`);
        }
        await page.keyboard.press("Escape"); await dismissRoot(page);
        releaseDirectory();
        if (state !== "empty") {
          // This is the only remaining route in this phase. Plain unroute()
          // disables interception before its held callbacks finish, so their
          // later continue() can encounter an already-handled native route.
          await page.unrouteAll({ behavior: "wait" });
        }
      }
      expect(runtime.errors).toEqual([]); if (native) expect(native.errors).toEqual([]);
      await rootMenu(page); await page.getByRole("menuitem", { name: "Log out", exact: true }).click();
      await expect(navigation(page)).toBeHidden();
      await expect(page.getByRole("textbox", { name: "Username", exact: true })).toBeVisible();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(panel(page)).toBeHidden();
      await info.attach("avatar-behavior-evidence", { body: JSON.stringify({ platform, syntheticActor: fixture.username, workspaceDeleted: true, savedProfile: (await fixture.api.requestJSON<Profile>("/api/me")).name, injectedFailures: ["503 profile save", "held profile transport", "pending/503 workspace directory"], errors: runtime.errors }, null, 2), contentType: "application/json" });
    } catch (error) {
      if (runtime) await failureDiagnostics(runtime, info, "behavior");
      throw error;
    } finally {
      for (const release of releases) release();
      try {
        // Drain pending fixture callbacks before closing their page. Do not use
        // ignoreErrors: a failed handler remains a failed acceptance run.
        await runtime?.page.unrouteAll({ behavior: "wait" });
      } finally {
        try { await runtime?.close(); }
        finally { await fixture.cleanup(); }
      }
    }
  });

  test(`${platform} avatar menu C visual and focus matrix across locales, themes and window sizes`, async ({ page: webPage }, info) => {
    test.setTimeout(300_000); prerequisites(platform);
    const fixture = await seed();
    let runtime: Awaited<ReturnType<typeof start>> | undefined;
    try {
      const actualProfile = await fixture.api.requestJSON<Profile & { email: string | null }>("/api/me");
      expect(actualProfile.id).toBeTruthy();
      const displayEmail = `avatar.menu.visual.${fixture.key}.long-address@example.invalid`;
      // This setup owns the freshly registered actor. Populate its otherwise
      // absent email directly in the isolated fixture DB; the app still reads
      // a genuine GET /api/me response, including in the native renderer.
      const seeded = await p1DB<{ id: string; email: string; previous_email: string | null }>(`
        WITH target AS (
          SELECT u.id, u.email FROM "user" u
          JOIN user_password_credential c ON c.user_id = u.id
          WHERE u.id = $2 AND c.username = $3 AND (u.email IS NULL OR u.email = '')
        )
        UPDATE "user" u SET email = $1 FROM target WHERE u.id = target.id
        RETURNING u.id, u.email, target.email AS previous_email
      `, [displayEmail, actualProfile.id, fixture.username]);
      expect(seeded).toHaveLength(1);
      expect(seeded[0]).toMatchObject({ id: actualProfile.id, email: displayEmail });
      expect((await fixture.api.requestJSON<Profile & { email: string | null }>("/api/me")).email).toBe(displayEmail);
      const emailFixture = { actorId: actualProfile.id, email: displayEmail, originalEmail: seeded[0]!.previous_email,
        source: "Synthetic email seeded once in the isolated DB for the verified test-created password actor; client uses genuine GET /api/me",
        cleanup: "Owned password actor is deleted after its workspace",
        limitation: "Verifies seeded email presentation/accessibility; does not add or test a product email-editing operation" };
      await info.attach("identity-email-display-fixture", { body: JSON.stringify(emailFixture, null, 2), contentType: "application/json" });
      runtime = await start(platform, webPage, fixture, info);
      const { page, native } = runtime;
      const identityChecks: Record<string, unknown>[] = [];
      for (const locale of ["en", "zh-Hans"] as const) {
        const c = copy[locale];
        await fixture.api.requestJSON("/api/me", { method: "PATCH", body: { language: locale } });
        await page.evaluate((next) => { localStorage.setItem("multica-locale", next); document.cookie = `multica-locale=${next}; path=/; SameSite=Lax`; }, locale);
        await resize(page, native, 1440, 960); await page.reload(); await expect(navigation(page)).toBeVisible();
        for (const theme of ["light", "dark"] as const) {
          await rootMenu(page, locale); await chooseTheme(page, theme, locale); await dismissRoot(page);
          for (const [size, width, height, zoom] of [["wide", 1440, 960, 1], ["rail", 1100, 900, 1], ["compact", 390, 844, 1], ["compact320", 320, 700, 1], ["short", 390, 500, 1], ...(native ? [["zoom200", 900, 1000, 2] as const] : [])] as const) {
            await resize(page, native, width, height, zoom);
            // SidebarProvider auto-collapses within 1024–1279px. Verify the
            // actual presentation before labelling a screenshot as icon rail.
            if (size === "wide" || size === "rail") {
              await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute("data-state", size === "rail" ? "collapsed" : "expanded");
            }
            const menu = await verifyRoot(page, locale);
            if (width / zoom < 1024) {
              for (const label of [c.light, c.dark, c.system]) {
                const radio = menu.getByRole("menuitemradio", { name: label, exact: true });
                await radio.scrollIntoViewIfNeeded(); await expect(radio).toBeInViewport({ ratio: 1 });
                const target = await radio.boundingBox();
                expect(target!.height).toBeGreaterThanOrEqual(44);
                expect(target!.width).toBeGreaterThanOrEqual(44);
              }
              await menu.getByRole("menuitem", { name: c.logout, exact: true }).scrollIntoViewIfNeeded();
              await expect(menu.getByRole("menuitem", { name: c.logout, exact: true })).toBeInViewport({ ratio: 1 });
              await menu.getByRole("menuitem", { name: c.profile, exact: true }).scrollIntoViewIfNeeded();
            }
            identityChecks.push({ locale, theme, size, ...await verifyIdentityEmail(menu, locale, fixture.name, displayEmail) });
            await settled(page);
            await verifyThemeIcons(menu, info, `${platform}-${locale}-${theme}-${size}-menu`);
            await capture(page, native, info, `${platform}-${locale}-${theme}-${size}-menu`, menu);
            await menu.getByRole("menuitem", { name: c.settings, exact: true }).click();
            await expect(panel(page)).toBeVisible(); await expect(page.getByRole("dialog")).toHaveCount(1);
            await expect(page.getByRole("menu")).toHaveCount(0);
            if (size === "compact320") await verifyCompactSettingsTabs(page, locale, info, `${platform}-${locale}-${theme}-${size}`);
            await capture(page, native, info, `${platform}-${locale}-${theme}-${size}-preferences`, panel(page));
            await closePanel(page, locale);
            if (width / zoom < 1024) await expect(sidebarToggle(page)).toBeFocused();
            else await expect(accountButton(page)).toBeFocused();
          }
        }
      }
      if (native) {
        await resize(page, native, 1440, 960);
        for (const skin of expectedSkins) {
          for (const colorMode of ["light", "dark"] as const) {
            await page.evaluate(async (patch) => { await (window as unknown as AppearanceWindow).desktopAPI.appearance.set(patch); }, { skin, colorMode });
            await expect(page.locator("html")).toHaveAttribute("data-desktop-skin", skin);
            await expect(page.locator("html")).toHaveClass(new RegExp(colorMode));
            const menu = await verifyRoot(page, "zh-Hans");
            identityChecks.push({ locale: "zh-Hans", skin, theme: colorMode, size: "wide", ...await verifyIdentityEmail(menu, "zh-Hans", fixture.name, displayEmail) });
            await settled(page);
            await verifyThemeIcons(menu, info, `${platform}-${skin}-${colorMode}-menu`);
            await capture(page, native, info, `${platform}-${skin}-${colorMode}-menu`, menu);
            await menu.getByRole("menuitem", { name: copy["zh-Hans"].settings, exact: true }).click();
            await capture(page, native, info, `${platform}-${skin}-${colorMode}-preferences`, panel(page));
            await closePanel(page, "zh-Hans");
          }
        }
      }
      // The nested help popup hands off from a compact navigation Sheet to one feedback dialog.
      await resize(page, native, 390, 700);
      await rootMenu(page, "zh-Hans");
      await page.getByRole("menuitem", { name: copy["zh-Hans"].help, exact: true }).click();
      await page.getByRole("menuitem", { name: copy["zh-Hans"].feedback, exact: true }).click();
      const feedback = page.getByRole("dialog"); await expect(feedback).toHaveCount(1); await expect(feedback).toBeVisible();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await settled(page); expect(await feedback.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await capture(page, native, info, `${platform}-compact-feedback-focus`, feedback);
      await page.keyboard.press("Escape"); await expect(feedback).toBeHidden();
      await expect(sidebarToggle(page)).toBeFocused();
      expect(runtime.errors).toEqual([]); if (native) expect(native.errors).toEqual([]);
      expect((await fixture.api.requestJSON<Profile & { email: string | null }>("/api/me")).email).toBe(displayEmail);
      await info.attach("identity-email-checks", { body: JSON.stringify({ ...emailFixture, checks: identityChecks }, null, 2), contentType: "application/json" });
      writeFileSync(info.outputPath("visual-scope.json"), JSON.stringify({ platform, identityEmail: emailFixture, locales: ["en", "zh-Hans"], themes: ["light", "dark"], sizes: ["wide", "rail", "390px", "320px", "390x500", ...(native ? ["200% native zoom"] : [])], nativeSkins: native ? expectedSkins : [], errors: runtime.errors, limits: "Built Web and real Electron renderer/preload/native appearance controller; not an installed full-Main package or other OS." }, null, 2));
    } catch (error) {
      if (runtime) await failureDiagnostics(runtime, info, "visual");
      throw error;
    } finally { await runtime?.close(); await fixture.cleanup(); }
  });
}
