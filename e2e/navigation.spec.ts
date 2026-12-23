import { test, expect } from "@playwright/test";
import { switchToFullMode } from "./fixtures/sidebar-navigation";
import { loginAsDefault, waitForPageText } from "./helpers";
import { inboxPath, parseAccountPath } from "../packages/core/paths/account";

const ROUTE_CHANGE_TIMEOUT = 30000;

test.describe("Navigation", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsDefault(page);
    await switchToFullMode(page);
    await page.waitForLoadState("networkidle");
  });

  test("sidebar navigation works", async ({ page }) => {
    const inbox = page.getByRole("link", { name: "Inbox", exact: true });
    const destination = parseAccountPath(await inbox.getAttribute("href") ?? "");
    if (destination?.view !== "inbox" || !destination.workspaceId) throw new Error("Expected a workspace-bound Inbox link");
    await inbox.click();
    await expect(page).toHaveURL(inboxPath({ source: "workspace", workspaceId: destination.workspaceId }), { timeout: ROUTE_CHANGE_TIMEOUT });
    await waitForPageText(page, "Inbox");
    // Each destination renames the browser tab after itself (MUL-6222).
    await expect(page).toHaveTitle("Inbox | Multica");

    await page.locator('[data-sidebar="rail-workspace"]').first().click();
    await page.getByRole("button", { name: "AI Team", exact: true }).click();
    await page.getByRole("link", { name: "Agents" }).click();
    await expect(page).toHaveURL(/\/agents/, { timeout: ROUTE_CHANGE_TIMEOUT });
    await waitForPageText(page, "Agents");
    await expect(page).toHaveTitle("Agents | Multica");

    await page.getByRole("link", { name: "Workspace issues", exact: true }).click();
    await expect(page).toHaveURL(/\/issues/, { timeout: ROUTE_CHANGE_TIMEOUT });
    await waitForPageText(page, "Issues");
    await expect(page).toHaveTitle("Issues | Multica");
  });

  test("settings page loads via sidebar", async ({ page }) => {
    await page.getByRole("navigation", { name: "Application navigation", exact: true }).getByRole("link", { name: "Workspace settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings/, { timeout: ROUTE_CHANGE_TIMEOUT });
    await waitForPageText(page, "Settings");

    await expect(page.getByRole("tab", { name: "General" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Members" })).toBeVisible();
  });

  test("agents page shows agent list", async ({ page }) => {
    await page.getByRole("button", { name: "AI Team", exact: true }).click();
    await page.getByRole("link", { name: "Agents" }).click();
    await expect(page).toHaveURL(/\/agents/, { timeout: ROUTE_CHANGE_TIMEOUT });
    await waitForPageText(page, "Agents");

    // Should show "Agents" heading
    await expect(page.locator("text=Agents").first()).toBeVisible();
  });
});
