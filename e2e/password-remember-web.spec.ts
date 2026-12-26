import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";

const sessionCookies = ["multica_auth", "multica_csrf", "multica_logged_in"];

async function expectSession(context: BrowserContext, persistent: boolean) {
  const cookies = (await context.cookies()).filter(({ name }) => sessionCookies.includes(name));
  expect(cookies.map(({ name }) => name).sort()).toEqual(sessionCookies);
  for (const cookie of cookies) {
    if (persistent) expect(cookie.expires).toBeGreaterThan(Date.now() / 1000);
    else expect(cookie.expires).toBe(-1);
  }
}

async function signIn(page: Page, password: string, remember: boolean) {
  await page.locator("#password-value").fill(password);
  const response = page.waitForResponse((r) =>
    new URL(r.url()).pathname === "/auth/login" && r.request().method() === "POST",
  );
  await page.locator('button[type="submit"]').click();
  const login = await response;
  expect(login.status()).toBe(200);
  expect(login.request().postDataJSON().remember_me).toBe(remember);
  await expect(page).toHaveURL(/\/onboarding/);
  await expectSession(page.context(), remember);
  expect(await page.evaluate((secret) =>
    Object.values(localStorage).some((value) => value.includes(secret)),
  password)).toBe(false);
}

test("Web keeps only opted-in password sessions across browser restarts", async ({ baseURL, request }) => {
  test.skip(process.env.E2E_PASSWORD_AUTH !== "1", "Requires an isolated password-mode deployment");
  test.setTimeout(90_000);
  const apiBase = process.env.NEXT_PUBLIC_API_URL!;
  for (const url of [baseURL!, apiBase, process.env.DATABASE_URL!]) {
    expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
  }
  const config = await request.get(`${apiBase}/api/config`);
  expect(await config.json()).toMatchObject({
    auth_mode: "password", password_signup_available: true, password_remember_me_supported: true,
  });

  const api = new TestApiClient();
  const username = `pw${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const password = `browser test ${randomUUID()}`;
  const profile = await mkdtemp(join(tmpdir(), "multica-web-remember-"));
  let context: BrowserContext | undefined;
  const openLogin = async () => {
    await context?.close();
    // A storageState snapshot would also restore session cookies.
    context = await chromium.launchPersistentContext(profile, { baseURL, locale: "en-US" });
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto("/login");
    return page;
  };
  try {
    const user = await api.registerPassword(username, password, "Session test");
    const first = await openLogin();
    await expect(first.getByRole("checkbox", { name: "Keep signed in" })).toBeChecked();
    await first.locator("#password-username").fill(username);
    await signIn(first, password, true);

    const restored = await openLogin();
    await expect(restored).toHaveURL(/\/onboarding/);
    const identity = await restored.request.get(`${apiBase}/api/me`);
    expect((await identity.json()).id).toBe(user.id);
    await restored.getByRole("button", { name: "Log out", exact: true }).click();
    await expect(restored).toHaveURL(/\/login/);
    expect((await restored.request.get(`${apiBase}/api/me`)).status()).toBe(401);
    await expect(restored.locator("#password-username")).toHaveValue(username);
    await expect(restored.locator("#password-value")).toHaveValue("");
    await restored.getByRole("checkbox", { name: "Keep signed in" }).uncheck();
    await signIn(restored, password, false);

    const expired = await openLogin();
    expect((await expired.request.get(`${apiBase}/api/me`)).status()).toBe(401);
    await expect(expired.getByRole("checkbox", { name: "Keep signed in" })).not.toBeChecked();
    await expect(expired.locator("#password-username")).toHaveValue("");
    await expect(expired.locator("#password-value")).toHaveValue("");
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
    await api.deletePasswordAccount(username);
  }
});
