import { expect } from "@playwright/test";
import { test } from "./fixtures/project-p1-desktop";
import { nativeScreenshot } from "./fixtures/collaboration-native";

// Adapter tests own the full session-identity matrix. This journey uses the
// actual Electron renderer/preload and native compositor to verify guide entry,
// focus recovery, populated content and narrow/zoomed reading geometry.
test("Electron populated MCP introduction keeps data and supports native narrow reading", async ({ native }, info) => {
  const { page, desktop, api, workspace } = native;
  await api.requestJSON(`/api/workspaces/${workspace.id}/mcp-servers`, { method: "POST", body: { name: "native-guide-browser", config: { url: "https://native-guide.example.invalid/mcp" } } });
  const nav = page.getByRole("navigation", { name: "Application navigation", exact: true });
  const resources = nav.getByRole("button", { name: "Resources & connections", exact: true });
  if (await resources.getAttribute("aria-expanded") !== "true") await resources.click();
  await nav.getByRole("link", { name: "MCP", exact: true }).click();
  await expect(page.getByText("native-guide-browser", { exact: true })).toBeVisible();
  const entry = page.getByRole("button", { name: "About MCP", exact: true });
  await entry.click();
  await page.getByRole("button", { name: "View full introduction", exact: true }).click();
  const guide = page.locator('[data-page-guide="mcp"][data-guide-presentation="full"]');
  await expect(guide).toBeVisible();
  await expect(guide.getByRole("heading", { name: "Choose a service", exact: true })).toBeVisible();
  await nativeScreenshot(desktop, page, info.outputPath("desktop-guide-wide.png"));
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();

  const account = nav.getByRole("button").filter({ has: page.locator('[data-slot="avatar"]') });
  await account.click();
  await page.getByRole("menuitem", { name: "Help and feedback", exact: true }).click();
  await page.getByRole("menuitem", { name: "Current page introduction", exact: true }).click();
  await expect(guide).toBeVisible();
  const window = await desktop.browserWindow(page);
  try {
    for (const [width, height, zoom] of [[720, 700, 1], [900, 1000, 2]] as const) {
      await window.evaluate((target, value) => { target.webContents.setZoomFactor(value.zoom); target.setContentSize(value.width, value.height); }, { width, height, zoom });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width / zoom);
      await expect(guide.getByRole("button", { name: "Close introduction", exact: true })).toBeInViewport();
      await expect(guide.getByRole("button", { name: "Back to work", exact: true })).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await nativeScreenshot(desktop, page, info.outputPath(`desktop-guide-${width}-${zoom}x.png`));
    }
    await page.keyboard.press("Escape");
    await expect(guide).toHaveCount(0);
    await expect(page.getByText("native-guide-browser", { exact: true })).toBeVisible();
  } finally { await window.dispose(); }
});

test("Electron closes account help when a same-URL active tab is closed natively", async ({ native }) => {
  const { page, desktop } = native;
  const nav = page.getByRole("navigation", { name: "Application navigation", exact: true });
  await nav.getByRole("link", { name: "Workspace issues", exact: true }).click();
  await expect(page.getByRole("button", { name: "About Issues", exact: true })).toBeVisible();
  const before = await page.locator('[data-tab-frame]').count();
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await expect(page.locator('[data-tab-frame]')).toHaveCount(before + 1);
  await expect(page.getByRole("button", { name: "About Issues", exact: true })).toBeVisible();
  await nav.getByRole("button").filter({ has: page.locator('[data-slot="avatar"]') }).click();
  await page.getByRole("menuitem", { name: "Help and feedback", exact: true }).click();
  await page.getByRole("menuitem", { name: "Current page introduction", exact: true }).click();
  const guide = page.locator('[data-guide-presentation="full"]');
  await expect(guide).toHaveAttribute("data-page-guide", "issues");
  const window = await desktop.browserWindow(page);
  try {
    // This is the production Main -> preload tab-close message, equivalent to
    // the native Cmd/Ctrl+W action; it bypasses no store or guide behavior.
    await window.evaluate(target => target.webContents.send("tab:close-active"));
    await expect(page.locator('[data-tab-frame]')).toHaveCount(before);
    await expect(guide).toHaveCount(0);
    await expect(page.getByRole("button", { name: "About Issues", exact: true })).toBeVisible();
  } finally { await window.dispose(); }
});
