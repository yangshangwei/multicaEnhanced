import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createAgent, SimulatedDaemon, type Actor } from "./fixtures/core-journeys";
import { p1Authenticate, p1DB, p1Failure, p1Session } from "./fixtures/project-p1";
import { closeCreatedIssue, expectSelectionFinished, selectExcerpt, selectIssueTarget } from "./fixtures/selection-actions";
import { openNewIssue } from "./fixtures/sidebar-navigation";

type Session = Awaited<ReturnType<typeof p1Session>>;
type Issue = { id: string; title: string; description: string; status: string; assignee_id: string | null };
type ReceiptTarget = { status: string; task_id: string; executing_agent_id: string };
const selected = "Saved italic excerpt";
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Actions for selected text", exact: true });
const sourceBlock = (page: Page) => page.locator('[data-selection-source="issue_description"]');
const creation = (page: Page) => page.getByRole("dialog", { name: "New Issue", exact: true });

test.use({ viewport: { width: 1440, height: 1000 }, trace: "retain-on-failure" });
test.setTimeout(180_000);
test.beforeEach(async () => {
  const expected = process.env.TASK_DATABASE_NAME;
  if (!expected || !process.env.DATABASE_URL || new URL(process.env.DATABASE_URL).pathname.slice(1) !== expected)
    throw new Error("Selection recovery requires a matching task-owned database");
  const [row] = await p1DB<{ database: string }>("SELECT current_database() AS database");
  expect(row?.database).toBe(expected);
});

async function source(session: Session) {
  return session.api.createIssue(`Selection recovery ${randomUUID().slice(0, 8)}`, {
    status: "backlog", description: `_${selected}_\n\nUnselected history must remain here.`,
  }) as Promise<Issue>;
}
async function openSource(page: Page, session: Session, issue: Issue) {
  await page.goto(`/${session.workspace.slug}/issues/${issue.id}`);
  await expect(sourceBlock(page)).toBeVisible();
  await expect(sourceBlock(page).locator('[contenteditable="true"]')).toBeVisible();
}
async function openCreation(page: Page) {
  await selectExcerpt(page, sourceBlock(page), selected);
  await toolbar(page).getByRole("button", { name: "Create issue", exact: true }).click();
  await expect(creation(page)).toBeVisible();
  return creation(page);
}
async function discard(page: Page) {
  await creation(page).getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Discard this action", exact: true }).click();
  await expectSelectionFinished(page, creation(page));
}

test("selection execution uses actual targets and reports admitted state accurately", async ({ page }, info) => {
  const session = await p1Session(page);
  try {
    const actor: Actor = { api: session.api, workspace: session.workspace, userId: session.owner.id, email: session.api.getEmail(), name: "Selection execution owner" };
    const daemon = new SimulatedDaemon(actor); await daemon.register();
    const agent = await createAgent(actor, daemon.runtimeId);
    const origin = await source(session);
    const target = await session.api.createIssue("Selection processing target", { status: "backlog", description: "Keep target description", assignee_type: "agent", assignee_id: agent.id }) as Issue;
    await openSource(page, session, origin);
    await selectExcerpt(page, sourceBlock(page), selected);
    await toolbar(page).getByRole("button", { name: "Create issue", exact: true }).click();
    const form = creation(page);
    await form.getByRole("textbox", { name: "Title", exact: true }).fill("Explicit selection execution");
    await form.getByRole("button", { name: "Unassigned", exact: true }).click();
    await page.locator("button[data-picker-item]").filter({ hasText: agent.name }).click();
    await form.getByRole("button", { name: "Create and start", exact: true }).first().click();
    await expect(form.getByText(agent.name, { exact: true }).last()).toBeVisible();
    await expect(form.getByRole("button", { name: "Create and start", exact: true }).last()).toBeEnabled();
    const createdResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/issues" && response.request().method() === "POST");
    await form.getByRole("button", { name: "Create and start", exact: true }).last().click();
    const created = await (await createdResponse).json() as Issue;
    expect(created).toMatchObject({ status: "todo", assignee_id: agent.id });
    expect(created.description).toContain(selected);
    expect(created.description).not.toContain("Unselected history");
    await expect.poll(() => session.api.countIssueDispatches(created.id)).toBe(1);
    // Create's response has no execution receipt: a persisted issue is not proof of running.
    await expect(page.getByText("Execution status unconfirmed", { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog").getByText("Running", { exact: true })).toHaveCount(0);
    const createdTask = await daemon.claim(); expect(createdTask?.issue_id).toBe(created.id);
    await daemon.start(createdTask!.id); await daemon.complete(createdTask!.id, "Selection execution completed by protocol fixture");
    await closeCreatedIssue(page);

    const editor = sourceBlock(page).locator('[contenteditable="true"]');
    await editor.click();
    await editor.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
    await editor.press(process.platform === "darwin" ? "Meta+Shift+ArrowRight" : "Shift+End");
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(selected);
    await expect(toolbar(page)).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(toolbar(page).getByRole("button", { name: "Quote in chat", exact: true })).toBeFocused();
    await page.keyboard.press("End"); await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Add to existing issue", exact: true }).click();
    const append = await selectIssueTarget(page, target.title);
    const instructions = append.getByRole("textbox", { name: "Instructions", exact: true });
    await instructions.fill("Please process the selected evidence");
    // Durable receipts identify explicit targets; implicit assignee routing has
    // no per-target receipt and must remain execution-unconfirmed in the UI.
    await instructions.pressSequentially(` @${agent.name}`);
    await page.getByRole("button").filter({ has: page.getByText(agent.name, { exact: true }) }).click();
    await expect(instructions.locator(".mention")).toContainText(agent.name);
    await append.getByRole("checkbox", { name: "Request processing", exact: true }).check();
    await expect(append.getByRole("checkbox", { name: agent.name, exact: true })).toBeChecked();
    await expect(append.getByRole("button", { name: "Request processing", exact: true })).toBeEnabled();
    const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname === `/api/issues/${target.id}/comments` && response.request().method() === "POST");
    await append.getByRole("button", { name: "Request processing", exact: true }).click();
    const response = await responsePromise;
    expect(response.ok()).toBe(true);
    expect(response.request().headers()["idempotency-key"]).toBeTruthy();
    const comment = await response.json() as { id: string; content: string; delegation_receipt: { state: string; targets: ReceiptTarget[] } };
    expect(comment.content).not.toMatch(/^\/note\s/);
    expect(comment.delegation_receipt.state).toBe("recorded");
    expect(comment.delegation_receipt.targets).toEqual([expect.objectContaining({ status: "queued", executing_agent_id: agent.id })]);
    await expect(append.getByText("Queued", { exact: true })).toBeVisible();
    await expect(append.getByText("Running", { exact: true })).toHaveCount(0);
    await expect.poll(() => session.api.countIssueDispatches(target.id)).toBe(1);
    const processingTask = await daemon.claim();
    expect(processingTask?.id).toBe(comment.delegation_receipt.targets[0]!.task_id);
    await daemon.start(processingTask!.id); await daemon.complete(processingTask!.id, "Selection processing completed by protocol fixture");
    await info.attach("actual selection dispatches", { body: JSON.stringify({ created, createdTask, comment, processingTask }, null, 2), contentType: "application/json" });
  } catch (error) { await p1Failure(page, info); throw error; }
  finally { await session.api.deleteFeatureWorkspace(session.workspace.id); }
});

test("selection preference saves explicitly and stays local to workspace and device", async ({ page, browser }, info) => {
  const session = await p1Session(page);
  const workspaces = [session.workspace.id];
  try {
    const origin = await source(session);
    await openSource(page, session, origin);
    let form = await openCreation(page);
    await form.getByRole("button", { name: "Create and start", exact: true }).first().click();
    await discard(page);
    form = await openCreation(page);
    await expect(form.getByRole("button", { name: "Create only", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
    await form.getByRole("button", { name: "Create and start", exact: true }).first().click();
    await form.getByRole("button", { name: "Set as my default", exact: true }).click();
    await expect(form.getByText("Default saved", { exact: true })).toBeVisible();
    await discard(page); await page.reload();
    form = await openCreation(page);
    await expect(form.getByRole("button", { name: "Create and start", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
    await expect(form.getByRole("button", { name: "Create and start", exact: true }).last()).toBeDisabled();
    await discard(page);

    // Selection's saved action must not replace the ordinary creation flow.
    await openNewIssue(page);
    const ordinaryAgent = page.getByRole("dialog", { name: "Quick create issue", exact: true });
    await expect(ordinaryAgent).toBeVisible();
    await ordinaryAgent.getByTitle("Switch to manual create — fill the fields yourself", { exact: true }).click();
    const ordinary = page.getByRole("dialog", { name: "New Issue", exact: true });
    await expect(ordinary.getByRole("button", { name: "Create Issue", exact: true })).toBeVisible();
    await expect(ordinary.getByRole("button", { name: "Create and start", exact: true })).toHaveCount(0);
    await expect(ordinary.getByRole("region", { name: "Selected text", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(ordinary).toHaveCount(0);

    const secondWorkspace = await session.api.requestJSON<Session["workspace"]>("/api/workspaces", { method: "POST", body: { name: "Selection preference second workspace", slug: `selection-${randomUUID().slice(0, 8)}` } });
    workspaces.push(secondWorkspace.id);
    session.api.setWorkspaceId(secondWorkspace.id); session.api.setWorkspaceSlug(secondWorkspace.slug);
    const second = { ...session, workspace: secondWorkspace };
    const secondOrigin = await source(second);
    await openSource(page, second, secondOrigin);
    form = await openCreation(page);
    await expect(form.getByRole("button", { name: "Create only", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
    await discard(page);

    session.api.setWorkspaceId(session.workspace.id); session.api.setWorkspaceSlug(session.workspace.slug);
    const otherDevice = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? process.env.FRONTEND_ORIGIN, viewport: { width: 1440, height: 1000 } });
    try {
      const freshPage = await otherDevice.newPage(); await p1Authenticate(freshPage, session.api);
      await openSource(freshPage, session, origin);
      const freshForm = await openCreation(freshPage);
      await expect(freshForm.getByRole("button", { name: "Create only", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
    } finally { await otherDevice.close(); }
    await openSource(page, session, origin);
    form = await openCreation(page);
    await expect(form.getByRole("button", { name: "Create and start", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
  } catch (error) { await p1Failure(page, info); throw error; }
  finally { for (const id of workspaces.reverse()) { session.api.setWorkspaceId(id); await session.api.deleteFeatureWorkspace(id); } }
});

test("a committed create with a lost response retains its draft without resubmission", async ({ page }, info) => {
  const session = await p1Session(page);
  let posts = 0;
  let committed: Issue | undefined;
  try {
    const origin = await source(session);
    await openSource(page, session, origin);
    const form = await openCreation(page);
    const title = `Unconfirmed selection ${randomUUID().slice(0, 8)}`;
    await form.getByRole("textbox", { name: "Title", exact: true }).fill(title);
    await page.route("**/api/issues", async route => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      posts++;
      if (posts > 1) { await route.abort("failed"); return; }
      const response = await route.fetch({ maxRetries: 0 });
      expect(response.ok()).toBe(true);
      committed = await response.json() as Issue;
      // The real server has committed. Only delivery of its response is lost.
      await route.abort("failed");
    });
    await form.getByRole("button", { name: "Create only", exact: true }).last().click();
    const unknown = "Result unconfirmed. Your draft is retained. Check before submitting again.";
    await expect(page.getByText(unknown, { exact: true })).toBeVisible();
    expect(posts).toBe(1); expect(committed?.id).toBeTruthy();
    await page.reload();
    await expect(page.getByText(unknown, { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: /Create only|Retry/ })).toHaveCount(0);
    await page.getByRole("dialog", { name: "Create issue", exact: true }).getByLabel("Close", { exact: true }).click();
    await page.getByRole("button", { name: "Keep record and continue", exact: true }).click();
    await page.getByRole("button", { name: "Review unconfirmed result (1)", exact: true }).click();
    await expect(page.getByText(unknown, { exact: true })).toBeVisible();
    const drafts = await page.evaluate(() => localStorage.getItem("multica_selection_issue_drafts"));
    expect(drafts).toContain(title);
    const rows = await p1DB<{ id: string }>("SELECT id FROM issue WHERE workspace_id = $1 AND title = $2", [session.workspace.id, title]);
    expect(rows).toEqual([{ id: committed!.id }]);
    expect(posts).toBe(1);
    expect(await session.api.countIssueDispatches(committed!.id)).toBe(0);
    await info.attach("lost response verification", { body: JSON.stringify({ posts, committed, rows, retainedTitle: title }, null, 2), contentType: "application/json" });
  } catch (error) { await p1Failure(page, info); throw error; }
  finally { await session.api.deleteFeatureWorkspace(session.workspace.id); }
});

test("a lost comment response can be reconciled after the source is deleted", async ({ page }, info) => {
  const session = await p1Session(page);
  let posts = 0;
  let committed: { id: string; content: string } | undefined;
  try {
    const origin = await source(session);
    const target = await session.api.createIssue("Selection receipt destination", { status: "backlog", description: "Keep destination" }) as Issue;
    await openSource(page, session, origin);
    await selectExcerpt(page, sourceBlock(page), selected);
    await toolbar(page).getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Add to existing issue", exact: true }).click();
    const append = await selectIssueTarget(page, target.title);
    await append.getByRole("textbox", { name: "Instructions", exact: true }).fill("Retain this note and recover its receipt");
    await page.route(`**/api/issues/${target.id}/comments`, async route => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      posts++;
      if (posts > 1) { await route.abort("failed"); return; }
      expect(route.request().headers()["idempotency-key"]).toBeTruthy();
      const response = await route.fetch({ maxRetries: 0 });
      expect(response.ok()).toBe(true);
      committed = await response.json();
      await route.abort("failed");
    });
    await append.getByRole("button", { name: "Save note", exact: true }).click();
    await expect(append.getByText("Result unconfirmed. Your draft is retained. Check before submitting again.", { exact: true })).toBeVisible();
    expect(committed?.id).toBeTruthy();
    await session.api.deleteIssue(origin.id);
    await page.goto(`/${session.workspace.slug}/issues/${target.id}`);
    const recovery = page.getByRole("dialog", { name: "Actions for selected text", exact: true });
    await expect(recovery.getByRole("button", { name: "Check result", exact: true })).toBeEnabled();
    await expect(recovery).not.toContainText(selected);
    await expect(recovery).not.toContainText("Retain this note and recover its receipt");
    await recovery.getByRole("button", { name: "Check result", exact: true }).click();
    await expect(recovery.getByText("Material saved", { exact: true })).toBeVisible();
    expect(posts).toBe(1);
    const comments = await session.api.requestJSON<Array<{ id: string; content: string }>>(`/api/issues/${target.id}/comments`);
    expect(comments.filter(comment => comment.id === committed!.id)).toHaveLength(1);
    expect(await session.api.countIssueDispatches(target.id)).toBe(0);
    await info.attach("read-only receipt after source deletion", { body: JSON.stringify({ posts, committed, targetId: target.id }, null, 2), contentType: "application/json" });
  } catch (error) { await p1Failure(page, info); throw error; }
  finally { await session.api.deleteFeatureWorkspace(session.workspace.id); }
});
