import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { openAccountMenu } from "./fixtures/sidebar-navigation";

/**
 * End-to-end coverage for recent shell, settings modal, sidebar customization,
 * and unified keyboard shortcut refactors:
 * - 0c8bf0812: sidebar customization moved to workspace sidebar header + shared navigation preferences
 * - d85f65a24: unified Personal & Workspace settings modal dialog
 * - 94f7c1b12: Issues exposed directly in simple mode
 * - 66cf6554e: unified root shell Cmd+K, Cmd+, (including /account), and G+* sequences
 */
async function setupFreshWorkspace(page: Page) {
  const api = new TestApiClient();
  const suffix = randomUUID().slice(0, 8);
  await api.login(`shell-qa-${suffix}@multica.ai`, `Shell QA ${suffix}`);
  await api.markUserOnboarded();
  const workspace = await api.ensureWorkspace(`Shell QA ${suffix}`, `shell-qa-${suffix}`);
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
  const token = api.getToken();
  if (!token) throw new Error("Missing fixture token");
  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:13923";
  await page.context().addCookies([
    { name: "multica_logged_in", value: "1", url: baseURL },
    { name: "multica-locale", value: "en", url: baseURL },
  ]);
  await page.addInitScript((authToken) => {
    localStorage.setItem("multica_token", authToken);
    localStorage.setItem("multica:chat:isOpen", "false");
  }, token);
  await page.setViewportSize({ width: 1440, height: 960 });
  return { api, workspace };
}

test.describe("Recent shell, unified settings modal & global shortcuts", () => {
  test("simple mode exposes Issues, header sidebar customization persists, and unified settings modal switches Personal/Workspace tabs", async ({
    page,
  }) => {
    const { api, workspace } = await setupFreshWorkspace(page);
    try {
      await page.goto(`/${workspace.slug}/my-issues`, { waitUntil: "domcontentloaded" });
      const nav = page.getByRole("navigation", { name: "Application navigation", exact: true });
      await expect(nav).toBeVisible({ timeout: 20_000 });

      // Simple mode exposes Issues directly in Favorites (94f7c1b12).
      await expect(nav.getByRole("link", { name: "Issues", exact: true })).toBeVisible();

      // Sidebar header Customize sidebar toggles Simple <-> Full, returns focus on Escape, and persists across reload (0c8bf0812).
      const customizeBtn = nav.getByRole("button", { name: "Customize sidebar", exact: true });
      await expect(customizeBtn).toBeVisible();
      await customizeBtn.click();
      const fullRadio = page.getByRole("menuitemradio", { name: "Full", exact: true });
      await expect(fullRadio).toBeVisible();
      await fullRadio.click();
      await expect(fullRadio).toHaveAttribute("aria-checked", "true");
      await page.keyboard.press("Escape");
      await expect(customizeBtn).toBeFocused();
      await expect(nav.getByRole("button", { name: "AI Team", exact: true })).toBeVisible();

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(nav.getByRole("button", { name: "AI Team", exact: true })).toBeVisible({ timeout: 20_000 });

      // Switch back to Simple mode.
      await customizeBtn.click();
      const simpleRadio = page.getByRole("menuitemradio", { name: "Simple", exact: true });
      await simpleRadio.click();
      await expect(simpleRadio).toHaveAttribute("aria-checked", "true");
      await page.keyboard.press("Escape");
      await expect(customizeBtn).toBeFocused();

      // Open unified Settings modal from Account menu: exposes BOTH Personal and Workspace settings groups (d85f65a24).
      await openAccountMenu(page);
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: /^(Personal settings|Settings)$/ });
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await expect(dialog.getByRole("tab", { name: "Preferences", exact: true })).toBeVisible();
      await expect(dialog.getByRole("tab", { name: "Shortcuts", exact: true })).toBeVisible();
      await expect(dialog.getByRole("tab", { name: "General", exact: true })).toBeVisible();
      await expect(dialog.getByRole("tab", { name: "Members", exact: true })).toBeVisible();

      // Switch between Workspace and Personal tabs inside the unified modal without leaving the page URL.
      const beforeUrl = page.url();
      await dialog.getByRole("tab", { name: "General", exact: true }).click();
      await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(workspace.name);
      await dialog.getByRole("tab", { name: "Shortcuts", exact: true }).click();
      await expect(dialog.getByText(/Navigation/i).first()).toBeVisible();
      expect(page.url()).toBe(beforeUrl);

      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      // In /account scope, Settings modal remains reachable cleanly via Account menu.
      await page.goto("/account?view=knowledge", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("knowledge-content-pane")).toBeVisible({ timeout: 20_000 });
      await openAccountMenu(page);
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      const accountDialog = page.getByRole("dialog", { name: /^(Personal settings|Settings)$/ });
      await expect(accountDialog).toBeVisible({ timeout: 10_000 });
      await expect(accountDialog.getByRole("tab", { name: "Preferences", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(accountDialog).toBeHidden();
    } finally {
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });

  test("unified root shell Cmd+K search and G+* navigation sequences navigate accurately and stay inert inside editable inputs", async ({
    page,
  }) => {
    const { api, workspace } = await setupFreshWorkspace(page);
    try {
      await page.goto(`/${workspace.slug}/my-issues`, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("navigation", { name: "Application navigation", exact: true })).toBeVisible({
        timeout: 20_000,
      });

      // Cmd+K opens global command/search dialog and Escape dismisses it.
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${mod}+k`);
      const searchDialog = page.getByRole("dialog");
      await expect(searchDialog).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await expect(searchDialog).toBeHidden();

      // G+T -> Issues, G+P -> Projects, G+A -> Agents, G+K -> Personal Knowledge.
      await page.locator("body").click({ position: { x: 600, y: 12 } });
      await page.keyboard.press("g");
      await page.keyboard.press("t");
      await expect(page).toHaveURL(new RegExp(`/${workspace.slug}/issues`), { timeout: 15_000 });

      await page.keyboard.press("g");
      await page.keyboard.press("p");
      await expect(page).toHaveURL(new RegExp(`/${workspace.slug}/projects`), { timeout: 15_000 });

      await page.keyboard.press("g");
      await page.keyboard.press("a");
      await expect(page).toHaveURL(new RegExp(`/${workspace.slug}/agents`), { timeout: 15_000 });

      await page.keyboard.press("g");
      await page.keyboard.press("k");
      await expect(page).toHaveURL(/\/account\?view=knowledge/, { timeout: 15_000 });

      // Typing "gt" inside an editable searchbox must NOT trigger navigation sequence.
      const searchBox = page.getByTestId("knowledge-tree-sidebar").getByRole("searchbox");
      await expect(searchBox).toBeVisible({ timeout: 15_000 });
      await searchBox.click();
      await page.keyboard.type("gt");
      await expect(searchBox).toHaveValue("gt");
      await expect(page).toHaveURL(/\/account\?view=knowledge/);
    } finally {
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });
});
