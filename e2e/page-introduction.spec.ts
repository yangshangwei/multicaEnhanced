import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { p1Authenticate, p1Capture, p1NoOverflow, p1Session } from "./fixtures/project-p1";

const summary = (page: Page) => page.locator('[data-page-guide="mcp"][data-guide-presentation="summary"]');
const full = (page: Page) => page.locator('[data-guide-presentation="full"]');
const accountButton = (page: Page) => page.getByRole("navigation", { name: /^(Application navigation|应用导航)$/ }).getByRole("button").filter({ has: page.locator('[data-slot="avatar"]') });

async function openBackup(page: Page) {
  const account = accountButton(page);
  if (!await account.isVisible()) await page.locator('[data-slot="sidebar-trigger"]:visible').first().click();
  await account.click();
  await page.getByRole("menuitem", { name: "Help and feedback", exact: true }).click();
  await page.getByRole("menuitem", { name: "Current page introduction", exact: true }).click();
  await expect(full(page)).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

test("populated MCP has summary and full guides through both entries without resource writes", async ({ page }, info) => {
  test.setTimeout(150_000);
  const { api, workspace } = await p1Session(page);
  const inventoryPath = `/api/workspaces/${workspace.id}/mcp-servers`;
  await api.requestJSON(inventoryPath, { method: "POST", body: { name: "guide-browser", config: { url: "https://guide.example.invalid/mcp" } } });
  const writes: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (/^(POST|PUT|PATCH|DELETE)$/.test(request.method()) && new URL(request.url()).pathname.startsWith(inventoryPath)) writes.push(request.method());
  });
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${workspace.slug}/mcp`);
    await expect(page.getByText("guide-browser", { exact: true })).toBeVisible();
    const entry = page.getByRole("button", { name: "About MCP", exact: true });
    await expect(entry).toHaveCount(1);
    await entry.focus();
    await page.keyboard.press("Enter");
    await expect(summary(page)).toBeVisible();
    await p1Capture(page, info, "mcp-summary-en-light");
    await summary(page).getByRole("button", { name: "View full introduction", exact: true }).click();
    await expect(full(page)).toBeVisible();
    await expect(full(page).getByRole("heading", { name: "Choose a service", exact: true })).toBeVisible();
    await expect(summary(page)).toHaveCount(0);
    await expect(full(page).getByText("No servers", { exact: true })).toHaveCount(0);
    await p1Capture(page, info, "mcp-full-en-light");
    await page.keyboard.press("Escape");
    await expect(full(page)).toHaveCount(0);
    await expect(entry).toBeFocused();
    await expect(page.getByText("guide-browser", { exact: true })).toBeVisible();
    await openBackup(page);
    await expect(full(page)).toHaveAttribute("data-page-guide", "mcp");
    await p1Capture(page, info, "mcp-backup-en-light");
    await page.keyboard.press("Escape");
    await expect(accountButton(page)).toBeFocused();

    for (const locale of ["en", "zh-Hans"] as const) {
      await api.requestJSON("/api/me", { method: "PATCH", body: { language: locale } });
      const origin = info.project.use.baseURL;
      if (typeof origin !== "string") throw new Error("Base URL required");
      await page.context().addCookies([{ name: "multica-locale", value: locale, url: origin }]);
      await page.evaluate(value => localStorage.setItem("multica-locale", value), locale);
      await page.reload();
      for (const theme of ["light", "dark"] as const) {
        await page.evaluate(value => { document.documentElement.classList.toggle("dark", value === "dark"); }, theme);
        for (const width of [1440, 390, 320]) {
          await page.setViewportSize({ width, height: 900 });
          await page.getByRole("button", { name: locale === "en" ? "About MCP" : "了解MCP", exact: true }).click();
          await expect(summary(page)).toBeVisible();
          await p1NoOverflow(page);
          await summary(page).getByRole("button", { name: locale === "en" ? "View full introduction" : "查看完整介绍", exact: true }).click();
          await expect(full(page)).toBeVisible();
          await p1NoOverflow(page);
          const close = full(page).getByRole("button", { name: locale === "en" ? "Close introduction" : "关闭介绍", exact: true });
          await expect(close).toBeInViewport();
          await p1Capture(page, info, `mcp-full-${locale}-${theme}-${width}`);
          await close.click();
          await expect(full(page)).toHaveCount(0);
        }
      }
    }
    await page.setViewportSize({ width: 320, height: 420 });
    await page.getByRole("button", { name: "了解MCP", exact: true }).click();
    const fullAction = summary(page).getByRole("button", { name: "查看完整介绍", exact: true });
    await fullAction.scrollIntoViewIfNeeded();
    await expect(fullAction).toBeInViewport();
    await p1NoOverflow(page);
    await p1Capture(page, info, "mcp-short-summary-320x420");
    await fullAction.click();
    await full(page).getByRole("tab", { name: "使用示例", exact: true }).click();
    const examples = full(page).getByRole("region", { name: "使用示例", exact: true });
    const nextExample = examples.getByRole("button", { name: "下一个示例", exact: true });
    for (let index = 0; index < 3; index += 1) {
      expect(await full(page).evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await nextExample.scrollIntoViewIfNeeded();
      await expect(nextExample).toBeInViewport();
      if (index < 2) await nextExample.click();
    }
    await expect(nextExample).toBeDisabled();
    await p1Capture(page, info, "mcp-small-window-manual-examples");
    await page.keyboard.press("Escape");
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await api.deleteFeatureWorkspace(workspace.id); }
});

test("account introduction remains available without any workspace", async ({ page }, info) => {
  const api = new TestApiClient();
  await api.login(`guide-account-${randomUUID()}@example.invalid`, "Guide account");
  await api.markUserOnboarded();
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
  await p1Authenticate(page, api);
  expect(await api.requestJSON("/api/workspaces")).toEqual([]);
  const workspaceRequests: string[] = [];
  page.on("request", request => {
    if (/\/api\/workspaces\/[^/]+\//.test(new URL(request.url()).pathname)) workspaceRequests.push(new URL(request.url()).pathname);
  });
  await page.goto("/account?view=participating");
  const entry = page.getByRole("button", { name: /^About / }).first();
  await expect(entry).toBeVisible();
  await entry.click();
  await page.getByRole("button", { name: "View full introduction", exact: true }).click();
  await expect(full(page)).toBeVisible();
  await expect(full(page).getByRole("link")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openBackup(page);
  await expect(full(page)).toHaveAttribute("data-page-guide", "collaboration");
  await p1Capture(page, info, "account-zero-workspace-guide");
  expect(workspaceRequests).toEqual([]);
});

test("introductions preserve project filtering and compact conversation draft with attachment", async ({ page }, info) => {
  test.setTimeout(120_000);
  const { api, workspace } = await p1Session(page);
  try {
    await api.requestJSON("/api/projects", { method: "POST", body: { title: "Guide retained project", description: "Shared context" } });
    await page.goto(`/${workspace.slug}/projects`);
    const search = page.getByRole("textbox", { name: "Search projects...", exact: true });
    await search.fill("Guide retained");
    await page.getByRole("button", { name: "About Projects", exact: true }).click();
    await page.getByRole("button", { name: "View full introduction", exact: true }).click();
    await expect(full(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(search).toHaveValue("Guide retained");
    await expect(page.getByText("Guide retained project", { exact: true })).toBeVisible();

    const runtime = await api.seedProjectRuntime();
    const agent = await api.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: { name: "Guide draft agent", runtime_id: runtime.id, permission_mode: "private" } });
    const session = await api.requestJSON<{ id: string }>("/api/chat/sessions", { method: "POST", body: { agent_id: agent.id, title: "Guide draft conversation" } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${workspace.slug}/chat?session=${session.id}`);
    const composer = page.locator('[data-slot="chat-input-surface"]');
    const editor = composer.locator('[contenteditable="true"]');
    await editor.fill("Keep this unsent explanation while I read the introduction.");
    await composer.locator('input[type="file"]').setInputFiles({ name: "guide-draft.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic guide acceptance attachment") });
    await expect(composer.getByText("guide-draft.txt", { exact: true })).toBeVisible();
    const draftBeforeHelp = await editor.textContent();
    expect(draftBeforeHelp).toContain("Keep this unsent explanation while I read the introduction.");
    const messageWrites: string[] = [];
    page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname.endsWith(`/sessions/${session.id}/messages`)) messageWrites.push(request.url()); });
    await page.getByRole("button", { name: "About AI Chat", exact: true }).click();
    await page.getByRole("button", { name: "View full introduction", exact: true }).click();
    await expect(full(page)).toBeVisible();
    await p1Capture(page, info, "compact-chat-draft-guide");
    await page.keyboard.press("Escape");
    await expect(editor).toHaveText(draftBeforeHelp!);
    await expect(composer.getByText("guide-draft.txt", { exact: true })).toBeVisible();
    expect(messageWrites).toEqual([]);
    await p1NoOverflow(page);
  } finally { await api.deleteFeatureWorkspace(workspace.id); }
});

test("every main menu exposes the same contextual topic from its title and account help", async ({ page }) => {
  test.setTimeout(180_000);
  const { api, workspace } = await p1Session(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const cases = [
      ["chat", "chat"], ["inbox", "inbox"], ["my-issues", "my-issues"],
      ["issues", "issues"], ["projects", "projects"], ["iterations", "iterations"],
      ["triage", "triage"], ["agents", "agents"], ["squads", "squads"],
      ["autopilots", "autopilots"], ["skills", "skills"], ["mcp", "mcp"],
      ["runtimes", "runtimes"], ["marketplace?type=skills", "marketplace"],
      ["usage?tab=errors", "usage"], ["settings?tab=preferences", "settings"],
      ["/account?view=current", "collaboration"],
      ["/account?view=participating", "collaboration"],
      ["/account?view=notifications&filter=all", "inbox"],
    ] as const;
    for (const [route, id] of cases) {
      await page.goto(route.startsWith("/") ? route : `/${workspace.slug}/${route}`);
      if (route === "/account?view=notifications&filter=all") {
        await expect(page).toHaveURL("/account?view=inbox&source=collaboration&filter=all");
      }
      const entry = page.getByRole("button", { name: /^About / });
      await expect(entry).toHaveCount(1);
      await entry.click();
      const shortGuide = page.locator('[data-guide-presentation="summary"]');
      await expect(shortGuide).toHaveAttribute("data-page-guide", id);
      const topic = await shortGuide.getByRole("heading").textContent();
      await page.keyboard.press("Escape");
      await openBackup(page);
      await expect(full(page)).toHaveAttribute("data-page-guide", id);
      await expect(full(page).getByRole("heading", { name: topic!, exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
    }
  } finally { await api.deleteFeatureWorkspace(workspace.id); }
});
