import { randomUUID } from "node:crypto";
import { expect, type ElectronApplication, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { TestApiClient } from "../fixtures";
import { createAgent, SimulatedDaemon, type Actor } from "./core-journeys";
import { p1DB, p1Member, p1Raw } from "./project-p1";
import { openSidebarNavigation } from "./sidebar-navigation";
import { nativeScreenshot } from "./collaboration-native";

export interface SelectionSession {
  api: TestApiClient;
  workspace: { id: string; slug: string; name: string };
  owner: { id: string };
  desktop?: ElectronApplication;
}
interface Issue { id: string; title: string; description: string; status: string; assignee_type: string | null; assignee_id: string | null; parent_issue_id: string | null }
interface Comment { id: string; content: string; parent_id: string | null }
interface Session { id: string; title: string }
const menu = (page: Page) => page.getByRole("toolbar", { name: "Actions for selected text", exact: true });
const editor = (page: Page) => page.locator('[data-slot="chat-input-surface"]:visible [contenteditable="true"]');

export async function selectIssueTarget(page: Page, title: string) {
  const append = page.getByRole("dialog", { name: "Add to existing issue", exact: true });
  await append.getByRole("button", { name: "Choose issue", exact: true }).click();
  const search = page.getByRole("combobox", { name: "Choose issue", exact: true });
  await search.fill(title);
  await page.getByRole("option").filter({ hasText: title }).click();
  await expect(search).toBeHidden();
  await expect(append.getByRole("button", { name: /^Change issue:/ })).toContainText(title);
  return append;
}

async function fixture(session: SelectionSession) {
  const expected = process.env.TASK_DATABASE_NAME;
  if (!expected || !process.env.DATABASE_URL || decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1)) !== expected)
    throw new Error("Selection acceptance requires an explicit matching task database");
  const [database] = await p1DB<{ database: string }>("SELECT current_database() AS database");
  expect(database?.database).toBe(expected);
  const actor: Actor = { api: session.api, workspace: session.workspace, userId: session.owner.id, email: session.api.getEmail(), name: "Selection owner" };
  const daemon = new SimulatedDaemon(actor); await daemon.register();
  const agent = await createAgent(actor, daemon.runtimeId);
  const source = await session.api.createIssue(`Selection source ${randomUUID().slice(0, 6)}`, {
    status: "backlog", description: "Saved description excerpt\n\nHistory outside the chosen paragraph must stay private.",
  }) as Issue;
  const comment = await session.api.requestJSON<Comment>(`/api/issues/${source.id}/comments`, { method: "POST", body: { content: "Ordinary comment excerpt" } });
  const target = await session.api.createIssue(`Selection target ${randomUUID().slice(0, 6)}`, {
    status: "backlog", description: "Keep target description", assignee_type: "agent", assignee_id: agent.id,
  }) as Issue;
  return { daemon, agent, source, comment, target };
}

export async function openIssue(page: Page, session: SelectionSession, issue: Pick<Issue, "id" | "title">) {
  if (session.desktop) {
    const nav = await openSidebarNavigation(page);
    await nav.getByRole("link", { name: "Workspace issues", exact: true }).click();
    await page.getByRole("link", { name: new RegExp(issue.title) }).first().click();
  } else await page.goto(`/${session.workspace.slug}/issues/${issue.id}`);
  await expect(page.locator('[data-selection-source="issue_description"]')).toBeVisible();
}

/** Uses browser mouse input so React receives the same selection events as a user. */
export async function selectExcerpt(page: Page, source: Locator, text: string) {
  await source.getByText(text, { exact: true }).click();
  await expect.poll(() => page.evaluate(() => getSelection()?.isCollapsed)).toBe(true);
  const bounds = await source.evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const start = node.textContent?.indexOf(text) ?? -1;
      if (start < 0) continue;
      const first = document.createRange(); first.setStart(node, start); first.setEnd(node, start + 1);
      const last = document.createRange(); last.setStart(node, start + text.length - 1); last.setEnd(node, start + text.length);
      const from = first.getBoundingClientRect();
      const to = last.getBoundingClientRect();
      if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) continue;
      return {
        from: { x: from.left + 1, y: from.top + from.height / 2 },
        to: { x: to.right - 0.3, y: to.top + to.height / 2 },
      };
    }
    throw new Error("The requested excerpt is not present in the rendered source");
  }, text);
  await page.mouse.move(bounds.from.x, bounds.from.y);
  await page.mouse.down();
  // Keep the native drag continuous. Interpolated steps let unrelated
  // button-up pointer moves interrupt the selection in Electron.
  await page.mouse.move(bounds.to.x, bounds.to.y);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(text);
  await expect(menu(page)).toBeVisible();
}

export async function expectSelectionFinished(page: Page, dialog: Locator) {
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Resume unfinished action", exact: true })).toHaveCount(0);
}

export async function closeCreatedIssue(page: Page) {
  const result = page.getByRole("dialog", { name: "Issue created", exact: true });
  await result.getByLabel("Close", { exact: true }).click();
  await expectSelectionFinished(page, result);
}

async function snapshot(page: Page, session: SelectionSession, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  if (session.desktop) await nativeScreenshot(session.desktop, page, path);
  else await page.screenshot({ path, animations: "disabled" });
  await info.attach(name, { path, contentType: "image/png" });
}

export async function selectionTaskJourney(page: Page, session: SelectionSession, info: TestInfo) {
  const { source, target, agent } = await fixture(session);
  if (session.desktop) await page.reload();
  await openIssue(page, session, source);
  const description = page.locator('[data-selection-source="issue_description"]');
  await selectExcerpt(page, description, "Saved description excerpt");
  await page.keyboard.press("Tab");
  await expect(menu(page).getByRole("button", { name: "Quote in chat", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(menu(page).getByRole("button", { name: "Ask about this", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await selectExcerpt(page, description, "Saved description excerpt");
  await menu(page).getByRole("button", { name: "Create issue", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New Issue", exact: true });
  await expect(form.getByRole("region", { name: "Selected text" })).toContainText("Saved description excerpt");
  await expect(form).not.toContainText("History outside");
  await form.getByRole("textbox", { name: "Title", exact: true }).fill("Created from saved selection");
  await form.getByRole("button", { name: "Unassigned", exact: true }).click();
  await page.locator("button[data-picker-item]").filter({ hasText: agent.name }).click();
  // A single-use intent change does not save a device preference.
  await form.getByRole("button", { name: "Create and start", exact: true }).first().click();
  await form.getByRole("button", { name: "Create only", exact: true }).first().click();
  const createdResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/issues" && response.request().method() === "POST");
  await form.getByRole("button", { name: "Create only", exact: true }).last().click();
  const created = await (await createdResponse).json() as Issue;
  expect(created).toMatchObject({ status: "backlog", assignee_type: "agent", assignee_id: agent.id, parent_issue_id: null });
  expect(created.description).toContain("Saved description excerpt");
  expect(created.description).not.toContain("History outside");
  expect(await session.api.countIssueDispatches(created.id)).toBe(0);
  await expect(page.getByText("Issue created", { exact: true })).toBeVisible();
  await closeCreatedIssue(page);

  await selectExcerpt(page, page.locator('[data-selection-source="issue_comment"]').filter({ hasText: "Ordinary comment excerpt" }), "Ordinary comment excerpt");
  await menu(page).getByRole("button", { name: "Create issue", exact: true }).click();
  await form.getByRole("textbox", { name: "Title", exact: true }).fill("Created from a comment selection");
  const commentCreateResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/issues" && response.request().method() === "POST");
  await form.getByRole("button", { name: "Create only", exact: true }).last().click();
  const commentCreatedResponse = await commentCreateResponse;
  const commentCreated = await commentCreatedResponse.json() as Issue;
  expect(commentCreatedResponse.request().postDataJSON().anchor_comment_id).toBeUndefined();
  expect(commentCreated.parent_issue_id).toBeNull();
  expect(commentCreated.description).toContain("Ordinary comment excerpt");
  expect(commentCreated.description).not.toContain("Saved description excerpt");
  expect(await session.api.countIssueDispatches(commentCreated.id)).toBe(0);
  await closeCreatedIssue(page);

  await selectExcerpt(page, page.locator('[data-selection-source="issue_comment"]').filter({ hasText: "Ordinary comment excerpt" }), "Ordinary comment excerpt");
  await menu(page).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to existing issue", exact: true }).click();
  const append = await selectIssueTarget(page, target.title);
  await append.getByRole("textbox", { name: "Instructions", exact: true }).fill("Save this reference for planning");
  expect(await session.api.countIssueDispatches(target.id)).toBe(0);
  if (session.desktop) await session.desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(680, 900));
  else await page.setViewportSize({ width: 680, height: 900 });
  await expect(append.getByRole("button", { name: "Save note", exact: true })).toBeInViewport();
  expect(await append.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await snapshot(page, session, info, "selection-note-680");
  const savedResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/api/issues/${target.id}/comments` && response.request().method() === "POST");
  await append.getByRole("button", { name: "Save note", exact: true }).click();
  const response = await savedResponse;
  expect(response.ok()).toBe(true);
  expect(response.request().headers()["idempotency-key"]).toBeTruthy();
  const saved = await response.json() as Comment;
  expect(saved.content).toMatch(/^\/note\s/);
  expect(saved.content).toContain("Ordinary comment excerpt");
  expect(saved.parent_id).toBeNull();
  expect(await session.api.countIssueDispatches(target.id)).toBe(0);
  const current = await session.api.requestJSON<Issue>(`/api/issues/${target.id}`);
  expect(current).toMatchObject({ description: target.description, status: "backlog", assignee_id: agent.id });
  await expect(append.getByText("Material saved", { exact: true })).toBeVisible();
  await info.attach("selection saved entities", { body: JSON.stringify({ created, saved, target: current }, null, 2), contentType: "application/json" });
}

async function openChat(page: Page, session: SelectionSession) {
  if (session.desktop) {
    const nav = await openSidebarNavigation(page);
    await nav.getByRole("link", { name: "AI Chat", exact: true }).click();
  } else await page.goto(`/${session.workspace.slug}/chat`);
}

export async function selectionChatJourney(page: Page, session: SelectionSession, info: TestInfo) {
  const { daemon, agent, source } = await fixture(session);
  const original = await session.api.requestJSON<Session>("/api/chat/sessions", { method: "POST", body: { agent_id: agent.id, title: "Original selection conversation" } });
  const initial = await session.api.requestJSON<{ task_id: string }>(`/api/chat/sessions/${original.id}/messages`, { method: "POST", body: { content: "Prepare a source reply" } });
  expect((await daemon.claim())?.id).toBe(initial.task_id);
  await daemon.start(initial.task_id); await daemon.complete(initial.task_id, "Private reply excerpt\n\nPrivate history outside this excerpt");
  if (session.desktop) await page.reload();
  await openChat(page, session);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await editor(page).fill("Keep my unsent new conversation");
  const newAttachmentName = "unsent-new-selection.txt";
  const newUpload = page.waitForResponse(response => new URL(response.url()).pathname === "/api/upload-file" && response.request().method() === "POST");
  await page.locator('[data-slot="chat-input-surface"]:visible input[type="file"]').setInputFiles({ name: newAttachmentName, mimeType: "text/plain", buffer: Buffer.from("Keep this in the ordinary new chat") });
  expect((await newUpload).ok()).toBe(true);
  await expect(editor(page)).toContainText(newAttachmentName);
  await page.getByText("Original selection conversation", { exact: true }).first().click();
  await expect(editor(page)).toBeVisible();
  await editor(page).fill("Keep my existing draft");
  const attachmentName = "original-selection-reference.txt";
  const uploadResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/upload-file" && response.request().method() === "POST");
  await page.locator('[data-slot="chat-input-surface"]:visible input[type="file"]').setInputFiles({ name: attachmentName, mimeType: "text/plain", buffer: Buffer.from("Original draft attachment must remain private") });
  expect((await uploadResponse).ok()).toBe(true);
  await expect(editor(page)).toContainText(attachmentName);
  const reply = page.locator('[data-selection-source="chat_reply"]').filter({ hasText: "Private reply excerpt" });
  await selectExcerpt(page, reply, "Private reply excerpt");
  await menu(page).getByRole("button", { name: "Quote in chat", exact: true }).click();
  const quote = page.getByRole("dialog", { name: "Quote in chat", exact: true });
  await quote.getByLabel("Choose conversation", { exact: true }).selectOption(original.id);
  await quote.getByRole("button", { name: "Quote and open chat", exact: true }).click();
  await expect(editor(page)).toContainText("Keep my existing draft");
  await expect(editor(page)).toContainText("Private reply excerpt");
  await expect(editor(page)).toContainText(attachmentName);
  await expectSelectionFinished(page, quote);
  expect(await session.api.requestJSON<unknown[]>(`/api/chat/sessions/${original.id}/messages`)).toHaveLength(2);

  await selectExcerpt(page, reply, "Private reply excerpt");
  await menu(page).getByRole("button", { name: "Ask about this", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Ask about this", exact: true });
  await expect(ask).not.toContainText("Keep my existing draft");
  await expect(ask).not.toContainText(attachmentName);
  await expect(ask).not.toContainText("Private history outside");
  await ask.getByRole("button", { name: "Choose agent", exact: true }).click();
  await page.locator("button[data-picker-item]").filter({ hasText: agent.name }).click();
  await ask.locator('[contenteditable="true"]').fill("Explain this excerpt");
  await ask.getByRole("button", { name: "Continue later", exact: true }).click();
  await page.getByRole("button", { name: "Resume unfinished action", exact: true }).click();
  await expect(ask.locator('[contenteditable="true"]')).toContainText("Explain this excerpt");
  const sessionResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/chat/sessions" && response.request().method() === "POST");
  const sendResponse = page.waitForResponse(response => /\/api\/chat\/sessions\/[^/]+\/messages$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
  await ask.getByRole("button", { name: "Send", exact: true }).click();
  const newSession = await (await sessionResponse).json() as Session;
  const sent = await sendResponse;
  expect(newSession.id).not.toBe(original.id);
  expect(sent.request().postDataJSON().content).toContain("Explain this excerpt");
  expect(sent.request().postDataJSON().content).toContain("Private reply excerpt");
  expect(sent.request().postDataJSON().attachment_ids ?? []).toHaveLength(0);
  const task = await sent.json() as { task_id: string };
  expect((await daemon.claim())?.id).toBe(task.task_id);
  await daemon.start(task.task_id); await daemon.complete(task.task_id, "The selected excerpt is explained");
  await expect(page.locator('[data-selection-source="chat_reply"]').getByText("The selected excerpt is explained", { exact: true })).toBeVisible();
  await expectSelectionFinished(page, ask);
  await editor(page).fill("Follow up in the same private conversation");
  const followupResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/api/chat/sessions/${newSession.id}/messages` && response.request().method() === "POST");
  await page.locator('[data-slot="chat-input-surface"]:visible').getByRole("button", { name: "Send", exact: true }).click();
  const followup = await (await followupResponse).json() as { task_id: string };
  expect((await daemon.claim())?.id).toBe(followup.task_id);
  await daemon.start(followup.task_id); await daemon.complete(followup.task_id, "Follow-up remains in this conversation");
  await expect(page.locator('[data-selection-source="chat_reply"]').getByText("Follow-up remains in this conversation", { exact: true })).toBeVisible();
  const finalReply = page.locator('[data-selection-source="chat_reply"]').filter({ hasText: "The selected excerpt is explained" });
  await selectExcerpt(page, finalReply, "The selected excerpt is explained");
  await menu(page).getByRole("button", { name: "Create issue", exact: true }).click();
  const taskForm = page.getByRole("dialog", { name: "New Issue", exact: true });
  await expect(taskForm).toContainText("This excerpt comes from a private chat.");
  await expect(taskForm.getByRole("button", { name: "Create only", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
  await snapshot(page, session, info, "private-selection-sharing-preview");
  await taskForm.getByRole("textbox", { name: "Title", exact: true }).fill("Shared selected private reply");
  const privateCreate = page.waitForResponse(response => new URL(response.url()).pathname === "/api/issues" && response.request().method() === "POST");
  await taskForm.getByRole("button", { name: "Create only", exact: true }).last().click();
  const sharedIssue = await (await privateCreate).json() as Issue;
  const reader = await p1Member(session.workspace);
  const visibleIssue = await reader.api.requestJSON<Issue>(`/api/issues/${sharedIssue.id}`);
  expect(visibleIssue.description).toContain("The selected excerpt is explained");
  expect(visibleIssue.description).not.toContain("Private history outside");
  expect(visibleIssue.description).not.toContain("Follow-up remains");
  expect([403, 404]).toContain((await p1Raw(reader.api, session.workspace.id, `/api/chat/sessions/${newSession.id}/messages`, "GET")).status);
  await closeCreatedIssue(page);
  await page.getByText("Original selection conversation", { exact: true }).first().click();
  await expect(editor(page)).toContainText("Keep my existing draft");
  await expect(editor(page).locator("[data-selection-reference]")).toHaveCount(1);
  await expect(editor(page)).toContainText(attachmentName);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(editor(page)).toContainText("Keep my unsent new conversation");
  await expect(editor(page)).toContainText(newAttachmentName);
  await expect(editor(page)).not.toContainText("Explain this excerpt");
  // Reopen the persisted Ask conversation through the existing floating chat.
  await openIssue(page, session, source);
  await page.locator("[data-chat-launcher]").click();
  const floating = page.locator("#floating-chat-window");
  await expect(floating).toBeVisible();
  await floating.getByRole("button", { name: "Minimize", exact: true }).click();
  await expect(page.locator("[data-chat-launcher]")).toBeVisible();
  await selectExcerpt(page, page.locator('[data-selection-source="issue_description"]'), "Saved description excerpt");
  await menu(page).getByRole("button", { name: "Quote in chat", exact: true }).click();
  const reopenedQuote = page.getByRole("dialog", { name: "Quote in chat", exact: true });
  await reopenedQuote.getByLabel("Choose conversation", { exact: true }).selectOption(newSession.id);
  await reopenedQuote.getByRole("button", { name: "Quote and open chat", exact: true }).click();
  await expect(floating).toBeVisible();
  await expect(floating.locator('[contenteditable="true"]')).toContainText("Saved description excerpt");
  await expect(floating.locator('[data-selection-source="chat_reply"]').getByText("Follow-up remains in this conversation", { exact: true })).toBeVisible();
  await expectSelectionFinished(page, reopenedQuote);
  await info.attach("selection conversation identities", { body: JSON.stringify({ original: original.id, asked: newSession.id, taskId: task.task_id }, null, 2), contentType: "application/json" });
}
