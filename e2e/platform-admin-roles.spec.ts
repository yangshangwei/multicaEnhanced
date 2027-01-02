import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";

async function login(page: Page, username: string, password: string) {
  await page.locator("#password-username").fill(username);
  await page.locator("#password-value").fill(password);
  await page.locator('button[type="submit"]').click();
}

test.describe("delegated platform administration", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1", "Requires a task-owned password deployment");

  test("a user administrator can disable an ordinary account but cannot assign roles or manage a platform account", async ({ page, browser }, testInfo) => {
    test.setTimeout(120_000);
    const web = process.env.PLAYWRIGHT_BASE_URL ?? process.env.FRONTEND_ORIGIN;
    const api = process.env.NEXT_PUBLIC_API_URL;
    const db = process.env.DATABASE_URL;
    const username = process.env.E2E_PLATFORM_ADMIN_USERNAME;
    const password = process.env.E2E_PLATFORM_ADMIN_PASSWORD;
    if (!web || !api || !db || !username || !password) throw new Error("Explicit isolated administrator fixtures are required");
    for (const url of [web, api, db]) expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    expect(new URL(db).pathname).not.toMatch(/^\/(multica|postgres)?$/);
    const administrator = new TestApiClient();
    const admin = await administrator.loginPassword(username, password);
    const manager = new TestApiClient();
    const target = new TestApiClient();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
    const managerLogin = `delegate${suffix}`;
    const targetLogin = `target${suffix}`;
    const managerPassword = `fixture-${randomUUID()}`;
    const managerContext = await browser.newContext({ locale: "en-US", viewport: { width: 390, height: 844 } });
    let managerId: string | undefined;
    let targetId: string | undefined;
    async function revoke(id: string) {
      const { user } = await administrator.requestJSON<{ user: { auth_version: number; platform_role: string | null } }>(`/api/admin/users/${id}`);
      if (user.platform_role !== "user_admin") return;
      await administrator.requestJSON(`/api/admin/users/${id}/role`, {
        method: "POST", headers: { "Idempotency-Key": randomUUID() },
        body: { role: null, expected_role: "user_admin", expected_auth_version: user.auth_version, password, reason: "End delegated account test" },
      });
    }
    try {
      managerId = (await manager.registerPassword(managerLogin, managerPassword, "Account operator")).id;
      targetId = (await target.registerPassword(targetLogin, `fixture-${randomUUID()}`, "Ordinary account")).id;
      await page.goto(`${web}/admin/users/${managerId}`);
      await login(page, username, password);
      await page.getByRole("button", { name: "Change platform role", exact: true }).click();
      const role = page.getByRole("combobox", { name: "Platform role", exact: true });
      await role.selectOption("user_admin");
      await expect(role).toHaveAccessibleDescription(/accounts without a platform role/);
      await page.screenshot({ path: testInfo.outputPath("grant-user-admin.png"), fullPage: true });
      await page.getByLabel("Reason", { exact: true }).fill("Support ordinary accounts");
      await page.getByLabel("Your current password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Confirm change", exact: true }).click();
      await expect(page.getByText("The change was applied.", { exact: true })).toBeVisible();

      const operator = await managerContext.newPage();
      await operator.goto(`${web}/admin/users/${targetId}`);
      await login(operator, managerLogin, managerPassword);
      await expect(operator.getByRole("heading", { name: "Ordinary account", exact: true })).toBeVisible();
      await expect(operator.getByRole("button", { name: "Change platform role" })).toHaveCount(0);
      await expect(operator.getByRole("button", { name: "Reset password" })).toBeEnabled();
      expect(await operator.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await operator.screenshot({ path: testInfo.outputPath("delegated-account-mobile.png"), fullPage: true });
      await operator.getByRole("button", { name: "Disable account", exact: true }).click();
      await operator.getByLabel("Reason", { exact: true }).fill("Synthetic offboarding");
      await operator.getByLabel("Your current password", { exact: true }).fill(managerPassword);
      await operator.getByRole("button", { name: "Confirm change", exact: true }).click();
      await expect(operator.getByText("The change was applied.", { exact: true })).toBeVisible();
      expect(await administrator.requestJSON(`/api/admin/users/${targetId}`)).toMatchObject({ user: { status: "disabled" } });

      await operator.goto(`${web}/admin/users/${admin.id}`);
      await expect(operator.getByRole("button", { name: "Reset password" })).toBeDisabled();
      await expect(operator.getByRole("button", { name: "Disable account" })).toHaveCount(0);
      await expect(operator.getByRole("button", { name: "Change platform role" })).toHaveCount(0);
      await revoke(managerId);
      await expect(operator.getByRole("heading", { name: "Administration access denied" })).toBeVisible({ timeout: 25_000 });
    } finally {
      await managerContext.close();
      if (managerId) {
        await revoke(managerId);
        await manager.deletePasswordAccount(managerLogin);
      }
      if (targetId) await target.deletePasswordAccount(targetLogin);
    }
  });
});
