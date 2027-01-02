import { expect } from "@playwright/test";
import { test } from "./fixtures/project-p1-desktop";
import { nativeScreenshot } from "./fixtures/collaboration-native";

test("Electron workbench keeps the selected conversation on return to the chat tab", async ({ native }, info) => {
  const { api, page, desktop } = native;
  const runtime = await api.seedProjectRuntime();
  const agent = await api.requestJSON<{ id: string }>("/api/agents", {
    method: "POST", body: { name: "Desktop helper", runtime_id: runtime.id, permission_mode: "private" },
  });
  const sessions = await Promise.all(["Design", "Review", "Release"].map((title) =>
    api.requestJSON<{ id: string }>("/api/chat/sessions", { method: "POST", body: { title, agent_id: agent.id } }),
  ));
  // The renderer already cached its session directory before fixture setup.
  await page.reload();
  const window = await desktop.browserWindow(page);
  await window.evaluate((target) => target.setContentSize(1440, 940));
  await window.dispose();
  const navigation = page.getByRole("navigation", { name: "Application navigation" });
  await navigation.getByRole("link", { name: "AI Chat", exact: true }).click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(page.locator("[data-chat-session-row]")).toHaveCount(3);
  const guide = await button("About AI Chat").boundingBox();
  const entry = await button("Multi-chat workbench").boundingBox();
  expect(guide!.x + guide!.width).toBeLessThanOrEqual(entry!.x);
  await nativeScreenshot(desktop, page, info.outputPath("desktop-entry.png"));
  await button("Multi-chat workbench").click();
  const board = page.locator("[data-chat-workbench]");
  await expect(board).toHaveAttribute("data-chat-workbench", "parallel");
  for (const { id } of sessions) {
    await board.locator(`[data-chat-session-row="${id}"]`).getByRole("checkbox").click();
  }
  const review = board.getByRole("article", { name: "Review" });
  const editor = review.locator('[contenteditable="true"]');
  await editor.fill("Desktop draft");
  await button("Overview").click();
  await button("Focus").click();
  await review.getByRole("button", { name: "Make main" }).click();
  await expect(editor).toHaveText("Desktop draft");
  await expect(review).toHaveAttribute("data-focused", "true");
  await nativeScreenshot(desktop, page, info.outputPath("desktop-workbench.png"));
  await button("Back to chat").click();
  await expect(board).toHaveCount(0);
  await expect(page.locator('[data-slot="chat-input-surface"] [contenteditable="true"]')).toHaveText("Desktop draft");
  await expect(navigation.getByRole("link", { name: "AI Chat", exact: true })).toBeVisible();
});
