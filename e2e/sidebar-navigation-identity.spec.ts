import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { expect, test, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { openDesktop } from "./fixtures/collaboration-native";
import { openAccountMenu } from "./fixtures/sidebar-navigation";

const apiUrl = process.env.COLLABORATION_E2E_API_URL;
const databaseUrl = process.env.DATABASE_URL;
type Native = Awaited<ReturnType<typeof openDesktop>>;
const navigation = (page: Page) => page.getByRole("navigation", { name: "Application navigation", exact: true });
const customizeSidebarButton = (page: Page) =>
  navigation(page).getByRole("button", { name: "Customize sidebar", exact: true });
async function closeSidebarMenu(page: Page) {
  // Finish restoring focus before opening another menu, especially after a native reload.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(customizeSidebarButton(page)).toBeFocused();
}
async function mode(page: Page, value: "Simple" | "Full") {
  await customizeSidebarButton(page).click();
  const item = page.getByRole("menuitemradio", { name: value, exact: true });
  await item.click();
  await expect(item).toHaveAttribute("aria-checked", "true");
  await closeSidebarMenu(page);
}
async function expectMode(page: Page, value: "Simple" | "Full") {
  await customizeSidebarButton(page).click();
  await expect(page.getByRole("menuitemradio", { name: value, exact: true })).toHaveAttribute("aria-checked", "true");
  await closeSidebarMenu(page);
}

async function actor(label: string) {
  const api = new TestApiClient();
  const key = randomUUID().slice(0, 8);
  const email = `navigation-identity-${key}@example.invalid`;
  const username = `navigation${key}`;
  const password = `Navigation-${key}-Acceptance!`;
  if (process.env.E2E_PASSWORD_AUTH === "1") await api.registerPassword(username, password, label);
  else await api.login(email, label);
  const workspace = await api.ensureWorkspace(`Identity ${label} ${key}`, `nav-identity-${key}`);
  if (process.env.E2E_PASSWORD_AUTH === "1") {
    await api.requestJSON("/api/me/onboarding", { method: "PATCH", body: { questionnaire: { source: ["friends_colleagues"] } } });
    await api.requestJSON("/api/me/onboarding/complete", { method: "POST", body: {} });
  } else await api.markUserOnboarded();
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
  const viewer = await api.requestJSON<{ id: string }>("/api/me");
  return { api, email, username, password, workspace, viewer };
}
type Actor = Awaited<ReturnType<typeof actor>>;

async function login(page: Page, account: Actor) {
  if (process.env.E2E_PASSWORD_AUTH === "1") {
    await page.locator("#password-username").fill(account.username);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  } else {
    await expect(page.getByRole("textbox", { name: "Email", exact: true })).toBeVisible();
    const db = new pg.Client(databaseUrl);
    await db.connect();
    try {
      // Honor the real per-email send limit; only read synthetic actor codes.
      const previous = await db.query<{ remaining: number }>(
        "SELECT GREATEST(0, 61 - EXTRACT(EPOCH FROM (now() - created_at)))::float AS remaining FROM verification_code WHERE email=$1 ORDER BY created_at DESC LIMIT 1", [account.email]);
      const remaining = previous.rows[0]?.remaining ?? 0;
      if (remaining > 0) await page.waitForTimeout(Math.min(61_000, Math.ceil(remaining * 1000)));
      await page.getByRole("textbox", { name: "Email", exact: true }).fill(account.email);
      const sent = page.waitForResponse((response) => new URL(response.url()).pathname === "/auth/send-code" && response.request().method() === "POST");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      expect((await sent).status()).toBe(200);
      const codes = await db.query<{ code: string }>(
        "SELECT code FROM verification_code WHERE email=$1 AND used=FALSE AND expires_at>now() ORDER BY created_at DESC LIMIT 1", [account.email]);
      expect(codes.rows).toHaveLength(1);
      const verified = page.waitForResponse((response) => new URL(response.url()).pathname === "/auth/verify-code" && response.request().method() === "POST");
      await page.locator('input[data-slot="input-otp"]').fill(process.env.MULTICA_DEV_VERIFICATION_CODE?.trim() || codes.rows[0]!.code);
      expect((await verified).status()).toBe(200);
    } finally { await db.end(); }
  }
  await expect(navigation(page)).toBeVisible();
  await expect(navigation(page).locator(`[data-sidebar="rail-workspace"][data-workspace-slug="${account.workspace.slug}"]`)).toHaveAttribute("data-active", "true");
}

async function logout(page: Page) {
  const account = await openAccountMenu(page);
  await expect(account).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("menuitem", { name: "Log out", exact: true }).click();
  await expect(navigation(page)).toBeHidden();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("multica_token"))).toBeNull();
}

async function customize(page: Page) {
  await mode(page, "Simple");
  await customizeSidebarButton(page).click();
  await page.getByRole("menuitem", { name: "Edit simple navigation", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Customize navigation", exact: true });
  await editor.getByRole("checkbox", { name: "Projects", exact: true }).uncheck();
  await editor.getByRole("checkbox", { name: "MCP", exact: true }).check();
  await editor.getByRole("button", { name: "Close navigation panel", exact: true }).click();
  await expect(editor).toBeHidden();
}
async function expectCustomized(page: Page) {
  await expectMode(page, "Simple");
  await expect(navigation(page).getByRole("link", { name: "MCP", exact: true })).toBeVisible();
  await expect(navigation(page).getByRole("link", { name: "Projects", exact: true })).toHaveCount(0);
}
async function readPreferences(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("multica_sidebar_preferences") ?? "null").state.navigationByOwner as Record<string, { mode: string; pinnedEntryIds: string[] }>);
}

for (const platform of ["Web", "Desktop"] as const) {
  test(`${platform} navigation choices survive logout and isolate a second account`, async ({ page: webPage }, info) => {
    test.setTimeout(240_000);
    test.skip(!apiUrl || !databaseUrl || platform === "Desktop" && !process.env.COLLABORATION_ELECTRON_RENDERER_URL,
      "Requires isolated API/database and production Web/native clients");
    for (const value of [apiUrl!, databaseUrl!]) expect(["localhost", "127.0.0.1"]).toContain(new URL(value).hostname);
    const first = await actor("Navigation A");
    const second = await actor("Navigation B");
    const accounts = [first, second];
    const profile = platform === "Desktop" ? mkdtempSync(join(tmpdir(), "multica-navigation-identity-")) : null;
    let native: Native | undefined;
    let page = webPage;
    try {
      if (profile) { native = await openDesktop(profile, { token: first.api.getToken()! }); page = native.page; }
      page.setDefaultTimeout(15_000);
      await page.emulateMedia({ reducedMotion: "reduce" });
      // Bootstrap only the first session. Later identities enter through actual login UI.
      await page.addInitScript(({ token, marker }) => {
        if (localStorage.getItem("navigation-identity-seed") === marker) return;
        localStorage.setItem("navigation-identity-seed", marker);
        localStorage.setItem("multica_token", token);
        localStorage.setItem("multica-locale", "en");
        localStorage.setItem("multica:chat:isOpen", "false");
      }, { token: first.api.getToken()!, marker: first.viewer.id });
      if (native) await native.start();
      else { await page.setViewportSize({ width: 1440, height: 960 }); await page.goto(`/${first.workspace.slug}/issues`); }
      await expectMode(page, "Simple");
      await customize(page);
      await expectCustomized(page);
      const before = await readPreferences(page);
      const originalOwner = Object.keys(before)[0]!;
      expect(JSON.parse(originalOwner)[1]).toBe(first.viewer.id);
      await logout(page);
      expect(await readPreferences(page)).toEqual(before);
      await login(page, second);
      await expectMode(page, "Simple");
      await mode(page, "Simple");
      await expect(navigation(page).getByRole("link", { name: "Projects", exact: true })).toBeVisible();
      await expect(navigation(page).getByRole("link", { name: "MCP", exact: true })).toHaveCount(0);
      await mode(page, "Full");
      const withSecond = await readPreferences(page);
      expect(withSecond[originalOwner]).toEqual(before[originalOwner]);
      expect(Object.keys(withSecond)).toHaveLength(2);
      await logout(page);
      await login(page, first);
      await expectCustomized(page);
      expect(await readPreferences(page)).toEqual(withSecond);
      await page.reload();
      await expectCustomized(page);

      if (native && profile) {
        // The native harness does not implement production Change server IPC.
        // Relaunch the same real Electron profile with a second configured API
        // endpoint, preserving the same user UUID and renderer storage origin.
        const alternate = new URL(apiUrl!);
        alternate.hostname = alternate.hostname === "localhost" ? "127.0.0.1" : "localhost";
        await logout(page);
        await native.app.close();
        native = await openDesktop(profile, { token: first.api.getToken()!, serverUrl: alternate.origin });
        page = native.page;
        await native.start();
        await expectMode(page, "Simple");
        await mode(page, "Simple");
        await expect(navigation(page).getByRole("link", { name: "Projects", exact: true })).toBeVisible();
        await expect(navigation(page).getByRole("link", { name: "MCP", exact: true })).toHaveCount(0);
        const differentServer = await readPreferences(page);
        const alternateOwner = JSON.stringify([alternate.origin, first.viewer.id]);
        expect(differentServer[alternateOwner]).toEqual({ mode: "simple", simpleModeHintSeen: false, pinnedEntryIds: ["chat", "myIssues", "issues", "projects", "agents"] });
        expect(differentServer[originalOwner]).toEqual(before[originalOwner]);
        await logout(page);
        await native.app.close();
        native = await openDesktop(profile, { token: first.api.getToken()!, serverUrl: apiUrl });
        page = native.page;
        await native.start();
        await expectCustomized(page);
        expect(await readPreferences(page)).toEqual(differentServer);
        const serverEvidence = info.outputPath("server-identity.json");
        writeFileSync(serverEvidence, JSON.stringify({ original: apiUrl, alternate: alternate.origin, user: first.viewer.id, owners: Object.keys(differentServer), preferences: differentServer, mechanism: "same profile configured endpoint restart" }, null, 2));
        await info.attach("server-identity", { path: serverEvidence, contentType: "application/json" });
      }
      const accountEvidence = info.outputPath("account-identity.json");
      writeFileSync(accountEvidence, JSON.stringify({ platform, userIds: accounts.map((account) => account.viewer.id), preferences: await readPreferences(page), authMethod: process.env.E2E_PASSWORD_AUTH === "1" ? "password" : "email verification code", mechanism: "actual menu logout and login form verification" }, null, 2));
      await info.attach("account-identity", { path: accountEvidence, contentType: "application/json" });
    } catch (error) {
      await info.attach("identity-failure", { body: `${String(error)}\n${await page.locator("body").innerText().catch(() => "Unavailable")}`, contentType: "text/plain" }).catch(() => undefined);
      throw error;
    } finally {
      await native?.app.close().catch(() => undefined);
      if (profile) rmSync(profile, { recursive: true, force: true });
      for (const account of accounts) {
        await account.api.deleteFeatureWorkspace(account.workspace.id);
        if (process.env.E2E_PASSWORD_AUTH === "1") await account.api.deletePasswordAccount(account.username);
      }
    }
  });
}
