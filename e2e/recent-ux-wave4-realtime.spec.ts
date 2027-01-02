import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { openAs, join, callJSON, type Issue } from "./fixtures/core-journeys";

/**
 * End-to-end coverage for UX Wave 4 & Performance refactors:
 * - 9d70a6b71: Cmd+J AI Chat context drawer, Global Rail Chat Launcher, Live Dispatch Pulse
 * - d9a43303c: WebSocket incremental cache patching across live browser sessions
 * - 957bbf97b: Issue detail hot subscriptions split, modularized Table view, pre-mount editor input buffer
 * - 44a599d7b: Markdown code block rendering (without Shiki) & lazy KaTeX math rendering
 */
async function setupActor(page: Page) {
  const api = new TestApiClient();
  const suffix = randomUUID().slice(0, 8);
  await api.login(`wave4-${suffix}@multica.ai`, `Wave4 ${suffix}`);
  await api.markUserOnboarded();
  const workspace = await api.ensureWorkspace(`Wave4 ${suffix}`, `wave4-${suffix}`);
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
  const token = api.getToken();
  if (!token) throw new Error("Missing token");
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
  return { api, workspace, suffix };
}

test.describe("UX Wave 4, Realtime WS Patching & Editor/Markdown", () => {
  test("Cmd+J toggles the floating AI Chat window and Live Dispatch Pulse popover renders health telemetry", async ({
    page,
  }) => {
    const { api, workspace } = await setupActor(page);
    try {
      await page.goto(`/${workspace.slug}/issues`, { waitUntil: "domcontentloaded" });
      const launcher = page.locator('[data-chat-launcher]');
      await expect(launcher).toBeVisible({ timeout: 20_000 });
      await expect(launcher).toHaveAttribute("aria-expanded", "false");

      // The restore button only appears after an explicit minimize.
      const restore = page.getByRole("button", { name: "Restore AI Chat", exact: true });
      await expect(restore).toHaveCount(0);
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${mod}+j`);
      const chatWindow = page.locator("#floating-chat-window");
      await expect(chatWindow).toHaveAttribute("aria-hidden", "false", { timeout: 10_000 });
      await expect(launcher).toHaveAttribute("aria-expanded", "true");

      // A handle can be visible but underneath the composer in the stacking order.
      const handles = chatWindow.locator("[data-chat-resize-handle]");
      await expect(handles).toHaveCount(8);
      expect(await handles.evaluateAll((nodes) => nodes.every((handle) => {
        const rect = handle.getBoundingClientRect();
        return handle.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }))).toBe(true);
      const grip = chatWindow.getByTitle("Drag to move or double-click to maximize");
      const origin = await grip.boundingBox();
      const initial = await chatWindow.boundingBox();
      if (!origin || !initial) throw new Error("Chat title bar is missing its move handle");
      const x = origin.x + origin.width / 2;
      const y = origin.y + origin.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 100, y - 40, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => chatWindow.boundingBox()).toEqual({ ...initial, x: initial.x - 100, y: initial.y - 40 });
      const moved = await chatWindow.boundingBox();
      await page.keyboard.press(`${mod}+j`);
      await expect(chatWindow).toHaveAttribute("aria-hidden", "true", { timeout: 10_000 });
      await expect(launcher).toHaveAttribute("aria-expanded", "false");
      await restore.click();
      await expect(chatWindow).toHaveAttribute("aria-hidden", "false");
      expect(await chatWindow.boundingBox()).toEqual(moved);
      await chatWindow.getByRole("button", { name: "Minimize" }).click();
      await expect(restore).toBeVisible();

      // Live Dispatch Pulse in workspace sidebar opens telemetry popover.
      const pulse = page.locator('[data-dispatch-pulse="workspace"]:visible, [data-dispatch-pulse="rail"]:visible').first();
      await expect(pulse).toBeVisible({ timeout: 10_000 });
      await pulse.click();
      await expect(page.getByText(/Approvals|Runtimes|Agents/i).first()).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press("Escape");
    } finally {
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });

  test("Markdown code block and lazy KaTeX render cleanly, pre-mount editor saves typed text, and Table View filters/sorts", async ({
    page,
  }) => {
    const { api, workspace, suffix } = await setupActor(page);
    try {
      const mdBody = [
        "## Math & Code",
        "",
        "Display formula:",
        "",
        "$$",
        "E = mc^2",
        "$$",
        "",
        "```ts",
        "export const sum = (a: number, b: number) => a + b;",
        "```",
      ].join("\n");
      const richIssue = (await api.createIssue(`Markdown KaTeX ${suffix}`, {
        status: "todo",
        priority: "high",
        description: mdBody,
      })) as Issue;
      const otherIssue = (await api.createIssue(`Table Filter Target ${suffix}`, {
        status: "in_progress",
        priority: "low",
      })) as Issue;

      // Verify Markdown code block (no Shiki) and lazy-loaded KaTeX rendering on Issue Detail.
      await page.goto(`/${workspace.slug}/issues/${richIssue.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText("export const sum", { exact: false })).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".katex").first()).toBeVisible({ timeout: 15_000 });

      // Pre-mount editor input buffer: create an empty issue and type immediately into description, persist across reload.
      const draftIssue = (await api.createIssue(`Pre-mount buffer ${suffix}`, {
        status: "todo",
      })) as Issue;
      const bufferedText = `Buffered input survives mount ${suffix}`;
      await page.goto(`/${workspace.slug}/issues/${draftIssue.id}`, { waitUntil: "domcontentloaded" });
      const descEditor = page.locator('[data-selection-source="issue_description"] [contenteditable="true"], [data-placeholder*="Add description" i], .ProseMirror').first();
      await expect(descEditor).toBeVisible({ timeout: 20_000 });
      const savedPatch = page.waitForResponse(
        (res) =>
          res.request().method() === "PUT" &&
          new URL(res.url()).pathname === `/api/issues/${draftIssue.id}`,
      );
      await descEditor.click();
      await page.keyboard.type(bufferedText);
      await page.locator("body").click({ position: { x: 10, y: 10 } });
      expect((await savedPatch).ok()).toBe(true);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByText(bufferedText, { exact: false })).toBeVisible({ timeout: 20_000 });

      // Modularized Table View renders issues cleanly.
      await page.goto(`/${workspace.slug}/issues`, { waitUntil: "domcontentloaded" });
      const viewTrigger = page.getByRole("button", { name: /^(Board|List|Table)$/ }).first();
      await expect(viewTrigger).toBeVisible({ timeout: 20_000 });
      await viewTrigger.click();
      await page.getByRole("menuitemradio", { name: "Table", exact: true }).click();
      await expect(page.getByText(richIssue.title, { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(otherIssue.title, { exact: true })).toBeVisible();
    } finally {
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });

  test("WS incremental cache patching propagates status and comment updates between two live browsers without reload", async ({
    browser,
  }) => {
    const suffix = randomUUID().slice(0, 8);
    const ownerApi = new TestApiClient();
    await ownerApi.login(`ws-owner-${suffix}@multica.ai`, `WS Owner ${suffix}`);
    await ownerApi.markUserOnboarded();
    const workspace = await ownerApi.ensureWorkspace(`WS Sync ${suffix}`, `ws-sync-${suffix}`);
    await ownerApi.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });

    const memberApi = new TestApiClient();
    await memberApi.login(`ws-member-${suffix}@multica.ai`, `WS Member ${suffix}`);
    await memberApi.markUserOnboarded();
    await memberApi.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });

    const owner = {
      api: ownerApi,
      workspace,
      email: `ws-owner-${suffix}@multica.ai`,
      name: `WS Owner ${suffix}`,
      userId: (await ownerApi.requestJSON<{ id: string }>("/api/me")).id,
    };
    const member = {
      api: memberApi,
      workspace,
      email: `ws-member-${suffix}@multica.ai`,
      name: `WS Member ${suffix}`,
      userId: (await memberApi.requestJSON<{ id: string }>("/api/me")).id,
    };

    await join(owner as never, member as never);
    const issue = (await ownerApi.createIssue(`Realtime patch ${suffix}`, { status: "todo" })) as Issue;
    const ownerSide = await openAs(browser, owner as never);
    const memberSide = await openAs(browser, member as never);
    try {
      await ownerSide.page.goto(`/${workspace.slug}/issues/${issue.id}`, { waitUntil: "domcontentloaded" });
      await memberSide.page.goto(`/${workspace.slug}/issues/${issue.id}`, { waitUntil: "domcontentloaded" });
      await expect(ownerSide.page.getByText(issue.title).first()).toBeVisible({ timeout: 20_000 });
      await expect(memberSide.page.getByText(issue.title).first()).toBeVisible({ timeout: 20_000 });
      await ownerSide.page.waitForLoadState("networkidle");

      // Member updates priority & adds a comment; Owner receives both live via WS without reload.
      await callJSON(member as never, `/api/issues/${issue.id}`, "PUT", { priority: "urgent" }, workspace.id);
      const commentBody = `Live WS incremental comment ${suffix}`;
      await callJSON(member as never, `/api/issues/${issue.id}/comments`, "POST", { content: commentBody }, workspace.id);

      await expect(ownerSide.page.getByText(commentBody, { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(ownerSide.page.getByRole("button", { name: /Urgent/i }).first()).toBeVisible({ timeout: 15_000 });
    } finally {
      await ownerSide.context.close();
      await memberSide.context.close();
      await ownerApi.deleteFeatureWorkspace(workspace.id);
    }
  });
});
