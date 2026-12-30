import type { AppearanceAPI } from "../apps/desktop/src/shared/appearance";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { nativeScreenshot, openDesktop } from "./fixtures/collaboration-native";
import { openSidebarNavigation } from "./fixtures/sidebar-navigation";

const apiUrl = process.env.COLLABORATION_E2E_API_URL;
const databaseUrl = process.env.DATABASE_URL;
type Workspace = { id: string; slug: string; name: string };
type Native = Awaited<ReturnType<typeof openDesktop>>;
const nav = (page: Page) => page.getByRole("navigation", { name: /^(Application navigation|应用导航)$/ });
const visibleToggle = (page: Page) => page.locator('[data-slot="sidebar-trigger"]:visible').first();
const moreButton = (page: Page) => nav(page).getByRole("button", { name: "More", exact: true });
const editorDialog = (page: Page) => page.getByRole("dialog", { name: "Customize navigation", exact: true });
const moreDialog = (page: Page) => page.getByRole("dialog", { name: "More", exact: true });
const accountButton = (page: Page) => nav(page).getByRole("button").filter({ has: page.locator('[data-slot="avatar"]') });

async function seed() {
  const api = new TestApiClient();
  const key = randomUUID().slice(0, 8);
  const username = process.env.E2E_PASSWORD_AUTH === "1" ? `nav${key}` : null;
  if (username) await api.registerPassword(username, `Navigation-${key}!`, "Navigation viewer");
  else await api.login(`navigation-${key}@example.invalid`, "Navigation viewer");
  const first = await api.ensureWorkspace(`Navigation first ${key}`, `navigation-first-${key}`);
  const second = await api.requestJSON<Workspace>("/api/workspaces", { method: "POST", body: { name: `Navigation second ${key}`, slug: `navigation-second-${key}` } });
  if (username) {
    await api.requestJSON("/api/me/onboarding", { method: "PATCH", body: { questionnaire: { source: ["friends_colleagues"] } } });
    await api.requestJSON("/api/me/onboarding/complete", { method: "POST", body: {} });
  } else await api.markUserOnboarded();
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
  api.setWorkspaceId(first.id);
  api.setWorkspaceSlug(first.slug);
  const viewer = await api.requestJSON<{ id: string }>("/api/me");
  const issue: { id: string; identifier: string; title: string } = await api.createIssue(`Navigation draft source ${key}`, { assignee_type: "member", assignee_id: viewer.id });
  return { api, key, username, first, second, issue, viewer };
}

async function resize(page: Page, native: Native | undefined, width: number, height: number, zoom = 1) {
  if (native) {
    const window = await native.app.browserWindow(page);
    try {
      await window.evaluate((target, size) => { target.webContents.setZoomFactor(size.zoom); target.setContentSize(size.width, size.height); }, { width, height, zoom });
    } finally { await window.dispose(); }
  } else await page.setViewportSize({ width, height });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width / zoom);
}

async function capture(page: Page, native: Native | undefined, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) =>
    (animation.playState === "running" || animation.pending) && animation.effect?.getComputedTiming().endTime !== Infinity).length)).toBe(0);
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
  const path = info.outputPath(`${name}.png`);
  if (native) await nativeScreenshot(native.app, page, path);
  else await page.screenshot({ path, fullPage: false });
  await info.attach(name, { path, contentType: "image/png" });
}

async function painted(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeVisible();
  await expect.poll(() => control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return box.width > 0 && box.height >= 44 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 1
      && box.bottom <= innerHeight + 1 && hit !== null && element.contains(hit);
  }), { message: "Compact controls must have painted, clickable 44px targets" }).toBe(true);
}

const customizeSidebarButton = (page: Page, locale: "en" | "zh-Hans" = "en") =>
  nav(page).getByRole("button", { name: locale === "zh-Hans" ? "自定义侧栏" : "Customize sidebar", exact: true });

async function openSidebarMenu(page: Page) {
  await customizeSidebarButton(page).click();
  await expect(page.getByRole("menuitemradio", { name: "Simple", exact: true })).toBeVisible();
}

async function mode(page: Page, value: "Simple" | "Full") {
  await openSidebarMenu(page);
  const option = page.getByRole("menuitemradio", { name: value, exact: true });
  await option.click();
  await expect(option).toBeVisible();
  await expect(option).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(customizeSidebarButton(page)).toBeFocused();
}

async function expectMode(page: Page, value: "Simple" | "Full") {
  await openSidebarMenu(page);
  await expect(page.getByRole("menuitemradio", { name: value, exact: true })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
}

async function preferences(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("multica_sidebar_preferences") ?? "null"));
}

async function openEditor(page: Page) {
  await openSidebarMenu(page);
  await page.getByRole("menuitem", { name: "Edit simple navigation", exact: true }).click();
  await expect(editorDialog(page)).toBeVisible();
  return editorDialog(page);
}

test("Desktop More toggles favorites and account editing remains usable", async ({}, info) => {
  test.setTimeout(120_000);
  test.skip(!apiUrl || !databaseUrl || !process.env.COLLABORATION_ELECTRON_RENDERER_URL,
    "Requires the isolated API/database and Electron renderer");
  const fixture = await seed();
  const profile = mkdtempSync(join(tmpdir(), "multica-navigation-pins-"));
  let native: Native | undefined;
  try {
    native = await openDesktop(profile, { token: fixture.api.getToken()! });
    const { page } = native;
    page.setDefaultTimeout(15_000);
    await native.start();
    await resize(page, native, 1440, 960);
    await expect(nav(page)).toBeVisible();
    await mode(page, "Simple");
    const editor = await openEditor(page);
    await expect(editor.getByRole("checkbox", { name: "My Issues", exact: true })).toBeChecked();
    await capture(page, native, info, "editor-open");
    await page.keyboard.press("Escape");
    await expect(customizeSidebarButton(page)).toBeFocused();
    const currentUrl = page.url();
    await moreButton(page).click();
    const panel = moreDialog(page);
    const search = panel.getByRole("textbox", { name: "Search features" });
    await search.fill("skills");
    await panel.getByRole("button", { name: "Pin Skills to favorites", exact: true }).click();
    await expect(panel.getByRole("button", { name: "Unpin Skills from favorites" })).toHaveAttribute("aria-pressed", "true");
    await expect(nav(page).getByRole("link", { name: "Skills", exact: true })).toBeVisible();
    await expect(search).toHaveValue("skills");
    expect(page.url()).toBe(currentUrl);
    await panel.getByRole("button", { name: "Unpin Skills from favorites" }).click();
    await expect(nav(page).getByRole("link", { name: "Skills", exact: true })).toHaveCount(0);
    await panel.getByRole("button", { name: "Pin Skills to favorites", exact: true }).click();
    await search.clear();
    await capture(page, native, info, "more-pins");
    await page.keyboard.press("Escape");
    await fixture.api.requestJSON("/api/me", { method: "PATCH", body: { language: "zh-Hans" } });
    await page.reload();
    await expect(nav(page)).toBeVisible();
    await expect(nav(page).getByRole("link", { name: "Skill", exact: true })).toBeVisible();
    await nav(page).getByRole("button", { name: "更多功能", exact: true }).click();
    await capture(page, native, info, "more-pins-zh");
    await page.keyboard.press("Escape");
    await resize(page, native, 600, 900);
    await openSidebarNavigation(page);
    await customizeSidebarButton(page, "zh-Hans").click();
    await page.getByRole("menuitem", { name: "编辑精简导航", exact: true }).click();
    const compactEditor = page.getByRole("dialog", { name: "编辑导航", exact: true });
    await expect(compactEditor).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(compactEditor.getByRole("checkbox", { name: "Skill", exact: true })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(visibleToggle(page)).toBeFocused();
    await openSidebarNavigation(page);
    await nav(page).getByRole("button", { name: "更多功能", exact: true }).click();
    const compactMore = page.getByRole("dialog", { name: "更多功能", exact: true });
    await compactMore.getByRole("textbox", { name: "搜索功能" }).fill("skills");
    const unpin = compactMore.getByRole("button", { name: "将Skill从常用入口移除", exact: true });
    await painted(unpin);
    await unpin.click();
    await expect(compactMore.getByRole("button", { name: "将Skill固定到常用入口", exact: true })).toHaveAttribute("aria-pressed", "false");
    await capture(page, native, info, "compact-more-pins-zh");
    expect(native.errors).toEqual([]);
  } finally {
    if (native) await native.app.close();
    rmSync(profile, { recursive: true, force: true });
    for (const workspace of [fixture.second, fixture.first]) {
      fixture.api.setWorkspaceId(workspace.id);
      fixture.api.setWorkspaceSlug(workspace.slug);
      await fixture.api.deleteFeatureWorkspace(workspace.id);
    }
    if (fixture.username) await fixture.api.deletePasswordAccount(fixture.username);
  }
});

test("Web account menu keeps both modes, editor focus and compact controls", async ({ page }, info) => {
  test.skip(!apiUrl || !databaseUrl, "Requires the isolated API/database and production Web");
  const fixture = await seed();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token);
      localStorage.setItem("multica-locale", "en");
      localStorage.setItem("multica:chat:isOpen", "false");
      localStorage.setItem("theme", "light");
    }, fixture.api.getToken()!);
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(`/${fixture.first.slug}/issues/${fixture.issue.id}`);
    // Changing the path dismisses the menu, including the initial UUID replacement.
    await expect(page).toHaveURL(`/${fixture.first.slug}/issues/${fixture.issue.identifier}`);
    await expect(nav(page)).toBeVisible();
    await expect(nav(page).getByRole("button", { name: "Navigation mode", exact: true })).toHaveCount(0);
    await expect(nav(page).getByRole("button", { name: "Customize navigation", exact: true })).toHaveCount(0);
    await openSidebarMenu(page);
    await expect(page.getByRole("menuitemradio", { name: "Simple", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("menuitem", { name: "Edit simple navigation", exact: true })).toBeVisible();
    await capture(page, undefined, info, "account-menu-en-light");
    await page.getByRole("menuitemradio", { name: "Full", exact: true }).click();
    await expect(page.getByRole("menuitemradio", { name: "Full", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("menuitem", { name: "Edit simple navigation", exact: true })).toBeVisible();
    await expect(page.getByText("Favorites appear in Simple mode. Editing them keeps your current mode.", { exact: true })).toBeVisible();
    await page.getByRole("menuitemradio", { name: "Simple", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit simple navigation", exact: true }).click();
    const editor = editorDialog(page);
    await expect(editor).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await editor.getByRole("checkbox", { name: "MCP", exact: true }).check();
    await page.keyboard.press("Escape");
    await expect(customizeSidebarButton(page)).toBeFocused();
    await expect(nav(page).getByRole("link", { name: "MCP", exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 960 });
    await expect(page.locator('[data-slot="sidebar"][data-collapsible="icon"]')).toBeVisible();
    await accountButton(page).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    const settingsDialog = page.getByRole("dialog", { name: /^(Personal settings|Settings)$/ });
    await expect(settingsDialog).toBeVisible();
    await settingsDialog.getByRole("button", { name: "Full", exact: true }).click();
    await settingsDialog.getByRole("button", { name: "Simple", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-slot="sidebar"][data-collapsible="icon"]')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await openSidebarNavigation(page);
    await openSidebarMenu(page);
    await painted(page.getByRole("menuitemradio", { name: "Simple", exact: true }));
    await painted(page.getByRole("menuitemradio", { name: "Full", exact: true }));
    await capture(page, undefined, info, "account-menu-compact");
    await page.getByRole("menuitem", { name: "Edit simple navigation", exact: true }).click();
    await expect(editor).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(visibleToggle(page)).toBeFocused();
    await fixture.api.requestJSON("/api/me", { method: "PATCH", body: { language: "zh-Hans" } });
    await page.addInitScript(() => {
      localStorage.setItem("multica-locale", "zh-Hans");
      localStorage.setItem("theme", "dark");
      document.cookie = "multica-locale=zh-Hans; path=/; SameSite=Lax";
    });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.reload();
    await customizeSidebarButton(page, "zh-Hans").click();
    await expect(page.getByRole("menuitemradio", { name: "精简", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("menuitem", { name: "编辑精简导航", exact: true })).toBeVisible();
    await capture(page, undefined, info, "account-menu-zh-dark");
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  } finally {
    for (const workspace of [fixture.second, fixture.first]) {
      fixture.api.setWorkspaceId(workspace.id);
      fixture.api.setWorkspaceSlug(workspace.slug);
      await fixture.api.deleteFeatureWorkspace(workspace.id);
    }
    if (fixture.username) await fixture.api.deletePasswordAccount(fixture.username);
  }
});

for (const platform of ["Web", "Desktop"] as const) {
  test(`${platform} simple navigation preserves work, favorites, discovery and compact focus`, async ({ page: webPage }, info) => {
    test.setTimeout(180_000);
    test.skip(!apiUrl || !databaseUrl || platform === "Desktop" && !process.env.COLLABORATION_ELECTRON_RENDERER_URL,
      "Requires the task-owned API/database, production Web and built Electron renderer/preload");
    for (const value of [apiUrl!, databaseUrl!]) expect(["localhost", "127.0.0.1"]).toContain(new URL(value).hostname);
    const fixture = await seed();
    const profile = platform === "Desktop" ? mkdtempSync(join(tmpdir(), "multica-simple-navigation-")) : null;
    let native: Native | undefined;
    let page = webPage;
    const errors: string[] = [];
    try {
      if (profile) { native = await openDesktop(profile, { token: fixture.api.getToken()! }); page = native.page; }
      page.setDefaultTimeout(15_000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(({ token, key, desktop }) => {
        localStorage.setItem("multica_token", token);
        localStorage.setItem("multica:chat:isOpen", "false");
        if (localStorage.getItem("simple-navigation-test-seed") === key) return;
        localStorage.setItem("simple-navigation-test-seed", key);
        localStorage.setItem("multica-locale", "en");
        if (!desktop) localStorage.setItem("theme", "light");
        localStorage.setItem("sidebar_width", "300");
        // Upgrade input: a real version-zero record with no navigation field.
        localStorage.setItem("multica_sidebar_preferences", JSON.stringify({ version: 0, state: { groups: { work: false, ai: true, resources: false, collaboration: false } } }));
      }, { token: fixture.api.getToken()!, key: fixture.key, desktop: Boolean(native) });
      const path = `/${fixture.first.slug}/issues/${fixture.issue.id}`;
      if (native) {
        await native.start();
        await page.evaluate(() => (window as unknown as { desktopAPI: { appearance: AppearanceAPI } })
          .desktopAPI.appearance.set({ colorMode: "light" }));
        await expect(page.locator("html")).toHaveClass(/light/);
        await resize(page, native, 1440, 960);
        await expect(nav(page)).toBeVisible();
        await page.evaluate((target) => window.dispatchEvent(new CustomEvent("multica:navigate", { detail: { path: target } })), path);
      } else { await resize(page, native, 1440, 960); await page.goto(path); }
      await expect(page.getByText(fixture.issue.title, { exact: true }).last()).toBeVisible();
      await expect(nav(page).getByRole("group", { name: "Navigation mode" })).toHaveCount(0);
      await expectMode(page, "Simple");
      const legacyGroups = (await preferences(page)).state.groups;

      // Keep a real Tiptap node and unsent text alive through both content modes.
      await page.getByTestId("comment-composer-shell").click();
      const comment = page.locator('[contenteditable="true"][aria-label="Comment"]');
      await expect(comment).toBeVisible();
      const draft = `Unsent navigation draft ${fixture.key}`;
      await comment.fill(draft);
      const commentNode = await comment.elementHandle();
      const originalUrl = page.url();
      await mode(page, "Simple");
      await expect(nav(page).getByRole("link", { name: "Issues", exact: true })).toHaveAttribute("aria-current", "location");
      await expect(comment).toHaveText(draft);
      expect(await commentNode!.evaluate((node) => node.isConnected)).toBe(true);
      expect(page.url()).toBe(originalUrl);
      await mode(page, "Full");
      await expect(comment).toHaveText(draft);
      expect(await commentNode!.evaluate((node) => node.isConnected)).toBe(true);
      expect(page.url()).toBe(originalUrl);
      expect((await preferences(page)).state.groups).toEqual(legacyGroups);
      await commentNode!.dispose();
      await mode(page, "Simple");
      await capture(page, native, info, `${platform}-simple-en-light`);
      await openSidebarMenu(page);
      await capture(page, native, info, `${platform}-account-menu-en-light`);
      await page.keyboard.press("Escape");

      const editor = await openEditor(page);
      await expect(editor.getByRole("checkbox", { name: "My Issues", exact: true })).toBeDisabled();
      await editor.getByRole("checkbox", { name: "Projects", exact: true }).uncheck();
      await editor.getByRole("checkbox", { name: "MCP", exact: true }).check();
      await editor.getByRole("button", { name: "Close navigation panel", exact: true }).click();
      await expect(editor).toBeHidden();
      await expect(customizeSidebarButton(page)).toBeFocused();
      await expect(nav(page).getByRole("link", { name: "Projects", exact: true })).toHaveCount(0);
      const mcp = nav(page).getByRole("link", { name: "MCP", exact: true });
      await mcp.click();
      await expect(mcp).toHaveAttribute("aria-current", "page");
      const mcpUrl = page.url();
      await openEditor(page);
      await editor.getByRole("checkbox", { name: "MCP", exact: true }).uncheck();
      await editor.getByRole("button", { name: "Close navigation panel", exact: true }).click();
      await expect(editor).toBeHidden();
      await expect(customizeSidebarButton(page)).toBeFocused();
      expect(page.url()).toBe(mcpUrl);
      await expect(moreButton(page)).toHaveAttribute("aria-current", "location");
      await moreButton(page).focus();
      await page.keyboard.press("Enter");
      await expect(moreDialog(page)).toBeVisible();
      const search = moreDialog(page).getByRole("textbox", { name: "Search features", exact: true });
      await expect(search).toBeFocused();
      await search.fill("no-such-feature");
      await expect(moreDialog(page).getByRole("status")).toBeVisible();
      await search.fill("mcp");
      await expect(moreDialog(page).getByRole("link", { name: "MCP", exact: true })).toHaveAttribute("aria-current", "page");
      await page.keyboard.press("Escape");
      await expect(moreButton(page)).toBeFocused();
      await moreButton(page).click();
      await expect(moreDialog(page).getByRole("textbox", { name: "Search features", exact: true })).toHaveValue("");
      const pointerSession = await page.context().newCDPSession(page);
      try {
        await pointerSession.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
        await painted(moreDialog(page).getByRole("link", { name: "Projects", exact: true }));
      } finally {
        await pointerSession.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        await pointerSession.detach();
      }
      await moreDialog(page).getByRole("link", { name: "Projects", exact: true }).click();
      await expect(moreDialog(page)).toBeHidden();
      await expect(moreButton(page)).toHaveAttribute("aria-current", "location");
      await openEditor(page);
      await editor.getByRole("button", { name: "Reset favorites", exact: true }).click();
      await editor.getByRole("button", { name: "Close navigation panel", exact: true }).click();
      await expect(nav(page).getByRole("link", { name: "Projects", exact: true })).toHaveAttribute("aria-current", "page");
      await expectMode(page, "Simple");
      expect((await preferences(page)).state.groups).toEqual(legacyGroups);
      const stored = await preferences(page);
      expect(Object.keys(stored.state.navigationByOwner)).toHaveLength(1);
      const owner = Object.keys(stored.state.navigationByOwner)[0]!;
      expect(JSON.parse(owner)).toEqual([platform === "Desktop" ? apiUrl : (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, ""), fixture.viewer.id]);
      expect(stored.state.navigationByOwner[owner]).toEqual({ mode: "simple", simpleModeHintSeen: true, pinnedEntryIds: ["chat", "myIssues", "issues", "projects", "agents"] });
      await page.reload();
      await expect(moreButton(page)).toBeVisible();
      expect((await preferences(page)).state.navigationByOwner[owner]).toEqual(stored.state.navigationByOwner[owner]);
      await nav(page).locator(`[data-sidebar="rail-workspace"][data-workspace-slug="${fixture.second.slug}"]`).click();
      await expect(nav(page).getByRole("link", { name: "My Issues", exact: true })).toHaveAttribute("href", new RegExp(`/${fixture.second.slug}/my-issues$`));
      expect((await preferences(page)).state.navigationByOwner).toEqual(stored.state.navigationByOwner);

      // Both modes remain reachable in a rail without changing stored width.
      await resize(page, native, 1100, 960);
      await expect(page.locator('[data-slot="sidebar"][data-collapsible="icon"]')).toBeVisible();
      await accountButton(page).click();
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      const railSettingsDialog = page.getByRole("dialog", { name: /^(Personal settings|Settings)$/ });
      await expect(railSettingsDialog).toBeVisible();
      await railSettingsDialog.getByRole("button", { name: "Full", exact: true }).click();
      await railSettingsDialog.getByRole("button", { name: "Simple", exact: true }).click();
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => localStorage.getItem("sidebar_width"))).toBe("300");
      await capture(page, native, info, `${platform}-simple-rail`);

      // Native uses the actual Electron compositor at 200% zoom: 450×500 CSS px.
      await resize(page, native, native ? 900 : 390, native ? 1000 : 844, native ? 2 : 1);
      await openSidebarNavigation(page);
      await painted(accountButton(page));
      await openEditor(page);
      await expect(page.locator('[data-slot="sidebar"][data-mobile="true"]')).toBeHidden();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await painted(editor.getByRole("button", { name: "Reset favorites", exact: true }));
      await capture(page, native, info, `${platform}-simple-compact-editor`);
      await page.keyboard.press("Escape");
      await expect(editor).toBeHidden();
      await expect(visibleToggle(page)).toBeFocused();
      await openSidebarNavigation(page);
      await painted(moreButton(page));
      await moreButton(page).click();
      await expect(moreDialog(page)).toBeVisible();
      await expect(page.locator('[data-slot="sidebar"][data-mobile="true"]')).toBeHidden();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await expect(moreDialog(page).getByRole("textbox", { name: "Search features", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(moreDialog(page)).toBeHidden();
      await expect(visibleToggle(page)).toBeFocused();
      await openSidebarNavigation(page);
      const collaborationLink = nav(page).getByRole("link", { name: "Collaboration", exact: true });
      await painted(collaborationLink);
      expect((await collaborationLink.boundingBox())?.width).toBeGreaterThanOrEqual(44);
      await capture(page, native, info, `${platform}-simple-compact-rail`);
      await collaborationLink.click();
      await expect(page.getByRole("heading", { name: "Current handling", exact: true })).toBeVisible();
      await openSidebarNavigation(page);
      const startCollaboration = nav(page).getByRole("button", { name: "Start collaboration", exact: true });
      await painted(startCollaboration);
      await startCollaboration.click();
      const creation = page.getByRole("dialog", { name: "New collaboration issue", exact: true });
      await expect(creation).toBeVisible();
      await expect(page.locator('[data-slot="sidebar"][data-mobile="true"]')).toBeHidden();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await expect(creation.getByRole("button", { name: "Source workspace", exact: true })).toHaveAttribute("data-source-workspace-id", fixture.second.id);
      await creation.getByRole("textbox", { name: "Title", exact: true }).fill(draft);
      await resize(page, native, 1440, 960);
      await expect(creation.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(draft);
      await creation.getByRole("button", { name: "Close", exact: true }).click();
      await expect(startCollaboration).toBeFocused();
      const workspaceEntry = nav(page).locator(`[data-sidebar="rail-workspace"][data-workspace-slug="${fixture.second.slug}"]`);
      await workspaceEntry.click();
      await expect(workspaceEntry).toHaveAttribute("aria-current", "location");

      await fixture.api.requestJSON("/api/me", { method: "PATCH", body: { language: "zh-Hans" } });
      await page.addInitScript(desktop => {
        localStorage.setItem("multica-locale", "zh-Hans");
        if (!desktop) localStorage.setItem("theme", "dark");
        document.cookie = "multica-locale=zh-Hans; path=/; SameSite=Lax";
      }, Boolean(native));
      if (native) {
        const appearance = await page.evaluate(() => (window as unknown as { desktopAPI: { appearance: AppearanceAPI } })
          .desktopAPI.appearance.set({ colorMode: "dark" }));
        expect(appearance.colorMode).toBe("dark");
      }
      await page.reload();
      await expect(nav(page).getByRole("button", { name: "更多功能", exact: true })).toBeVisible();
      await expect(page.locator("html")).toHaveClass(/dark/);
      await capture(page, native, info, `${platform}-simple-zh-dark`);
      await customizeSidebarButton(page, "zh-Hans").click();
      await expect(page.getByRole("menuitemradio", { name: "精简", exact: true })).toHaveAttribute("aria-checked", "true");
      await capture(page, native, info, `${platform}-account-menu-zh-dark`);
      await page.keyboard.press("Escape");
      await nav(page).getByRole("button", { name: "更多功能", exact: true }).click();
      const chinesePanel = page.getByRole("dialog", { name: "更多功能", exact: true });
      await chinesePanel.getByRole("textbox", { name: "搜索功能", exact: true }).fill("projects");
      await expect(chinesePanel.getByRole("link", { name: "项目", exact: true })).toBeVisible();
      await chinesePanel.getByRole("textbox", { name: "搜索功能", exact: true }).fill("analytics");
      await expect(chinesePanel.getByRole("link", { name: "统计", exact: true })).toBeVisible();
      await chinesePanel.getByRole("textbox", { name: "搜索功能", exact: true }).fill("my issues");
      await expect(chinesePanel.getByRole("link", { name: "我的任务", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
      if (native) expect(native.errors).toEqual([]);
    } catch (error) {
      await info.attach("simple-navigation-error", { body: String(error), contentType: "text/plain" }).catch(() => undefined);
      const focusPath = info.outputPath("navigation-focus.json");
      writeFileSync(focusPath, JSON.stringify(await page.evaluate(() => ({ active: document.activeElement?.outerHTML.slice(0, 1500), menus: [...document.querySelectorAll('[role="menu"]')].map(element => ({ text: element.textContent, hidden: element.getAttribute("aria-hidden") })) }))));
      await info.attach("navigation-focus", { path: focusPath, contentType: "application/json" }).catch(() => undefined);
      await info.attach("simple-navigation-state", { body: `${page.url()}\n${await page.locator("body").innerText().catch(() => "Unavailable")}`, contentType: "text/plain" }).catch(() => undefined);
      await capture(page, native, info, `${platform}-simple-failure`).catch(() => undefined);
      throw error;
    } finally {
      await native?.app.close();
      if (profile) rmSync(profile, { recursive: true, force: true });
      for (const workspace of [fixture.second, fixture.first]) {
        fixture.api.setWorkspaceId(workspace.id);
        fixture.api.setWorkspaceSlug(workspace.slug);
        await fixture.api.deleteFeatureWorkspace(workspace.id);
      }
      if (fixture.username) await fixture.api.deletePasswordAccount(fixture.username);
    }
  });
}
