import { expect, test as webTest, type Page } from "@playwright/test";
import { p1Session } from "./fixtures/project-p1";
import { test as desktopTest } from "./fixtures/project-p1-desktop";
import { openIssue } from "./fixtures/selection-actions";

const excerpt = "Selected requirement";
const omitted = "This part must stay in the source";
const sourceTitle = "Recent issue actions source";
const draftTitle = "Reviewed requirement from selection";

async function dragExcerpt(page: Page) {
  const paragraph = page.locator('[data-selection-source="issue_description"] [contenteditable="true"] p').filter({ hasText: excerpt });
  await expect(paragraph).toHaveText(excerpt);
  await paragraph.scrollIntoViewIfNeeded();
  const bounds = await paragraph.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, center: rect.top + rect.height / 2 };
  });
  await page.mouse.move(bounds.left + 1, bounds.center);
  await page.mouse.down();
  await page.mouse.move(bounds.right - 1, bounds.center, { steps: 16 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(excerpt);
  const toolbar = page.getByRole("toolbar", { name: "Actions for selected text", exact: true });
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole("button", { name: "Create issue", exact: true }).click();
}

async function verifyIssueActions(page: Page, session: Awaited<ReturnType<typeof p1Session>>) {
  const { api, workspace } = session;
  const source = await api.createIssue(sourceTitle, { status: "todo", description: `${excerpt}\n\n${omitted}` });
  expect(source).toMatchObject({ title: sourceTitle, workspace_id: workspace.id, status: "todo" });
  await openIssue(page, session, source);
  const bar = page.locator('[data-slot="detail-floating-action-bar"]');
  const status = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(status("Todo")).toHaveCount(2);
  await bar.getByRole("button", { name: "Todo", exact: true }).click();
  const updated = page.waitForResponse(response => response.request().method() === "PUT" && new URL(response.url()).pathname === `/api/issues/${source.id}`);
  await page.locator("button[data-picker-item]").filter({ hasText: /^In Progress$/ }).click();
  expect((await updated).ok()).toBe(true);
  await expect(status("In Progress")).toHaveCount(2);
  await page.reload();
  await expect(status("In Progress")).toHaveCount(2);
  expect(await api.requestJSON(`/api/issues/${source.id}`)).toMatchObject({ status: "in_progress" });

  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/issues") writes.push(request.url());
  });
  await dragExcerpt(page);
  const form = page.getByRole("dialog", { name: "New Issue", exact: true });
  await expect(form.getByRole("region", { name: "Selected text" })).toContainText(excerpt);
  await expect(form).not.toContainText(omitted);
  const title = form.getByRole("textbox", { name: "Title", exact: true });
  await title.fill(draftTitle);
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Resume unfinished action", exact: true }).click();
  await expect(title).toHaveText(draftTitle);
  expect(writes).toHaveLength(0);
  const created = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/issues");
  await form.getByRole("button", { name: "Create only", exact: true }).last().click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const issue = await response.json();
  expect(issue).toMatchObject({ title: draftTitle, workspace_id: workspace.id, status: "backlog" });
  expect(issue.description).toContain(excerpt);
  expect(issue.description).not.toContain(omitted);
  await expect(page.getByText("Issue created", { exact: true })).toBeVisible();
  expect(await api.countIssueDispatches(issue.id)).toBe(0);
  expect(writes).toHaveLength(1);
}

webTest("Web floating status and pointer selection preserve a draft and create once", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const session = await p1Session(page);
  try {
    await verifyIssueActions(page, session);
  } finally {
    await session.api.deleteFeatureWorkspace(session.workspace.id);
  }
});

desktopTest("Electron floating status and pointer selection preserve a draft and create once", async ({ native }) => {
  await verifyIssueActions(native.page, native);
});
