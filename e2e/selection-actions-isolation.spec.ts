import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type ConsoleMessage, type Locator, type Page, type Request } from "@playwright/test";
import { createAgent, SimulatedDaemon, type Actor, type Workspace } from "./fixtures/core-journeys";
import { p1DB } from "./fixtures/project-p1";
import { test } from "./fixtures/project-p1-desktop";
import { selectExcerpt } from "./fixtures/selection-actions";
import { openSidebarNavigation } from "./fixtures/sidebar-navigation";

interface ChatSession { id: string; title: string }
interface UploadedFile { id: string; workspace_id: string; filename: string }

const selected = "Private selection isolated to its original workspace";
const question = "Keep this unsent question with its original private excerpt";
const filename = "selection-isolation-private-material.txt";
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Actions for selected text", exact: true });
const askDialog = (page: Page) => page.getByRole("dialog", { name: "Ask about this", exact: true });
const resume = (page: Page) => page.getByRole("button", { name: "Resume unfinished action", exact: true });

function workspaceRailEntry(scope: Page | Locator, workspace: Workspace, includeHidden = false) {
  return scope.getByRole("button", { name: workspace.name, exact: true, includeHidden })
    .and(scope.locator(`[data-sidebar="rail-workspace"][data-workspace-slug="${workspace.slug}"]`));
}

async function switchWorkspace(page: Page, from: Workspace, to: Workspace) {
  const navigation = await openSidebarNavigation(page);
  await expect(workspaceRailEntry(navigation, from)).toHaveAttribute("aria-current", "location");
  await workspaceRailEntry(navigation, to).click();
  // Returning to a workspace may reopen its pending modal and correctly hide
  // the background navigation from the accessibility tree.
  await expect(workspaceRailEntry(page, to, true)).toHaveAttribute("aria-current", "location");
}

test.setTimeout(180_000);
test("native Ask retains an in-flight upload in its original workspace and across desktop tabs", async ({ native }, info) => {
  const expectedDatabase = process.env.TASK_DATABASE_NAME;
  if (!expectedDatabase || !process.env.DATABASE_URL || decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1)) !== expectedDatabase) {
    throw new Error("Selection isolation requires an explicit matching task-owned database");
  }
  const [database] = await p1DB<{ database: string }>("SELECT current_database() AS database");
  expect(database?.database).toBe(expectedDatabase);

  const { api, page, workspace, owner } = native;
  const second = await api.requestJSON<Workspace>("/api/workspaces", {
    method: "POST",
    body: { name: "Selection isolation second workspace", slug: `selection-isolation-${randomUUID().slice(0, 8)}` },
  });
  const writes: string[] = [];
  const observeWrite = (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && (path === "/api/chat/sessions" || /^\/api\/chat\/sessions\/[^/]+\/messages$/.test(path))) {
      writes.push(path);
    }
  };
  let releaseUpload!: () => void;
  const responseGate = new Promise<void>(resolve => { releaseUpload = resolve; });
  let uploaded: UploadedFile | undefined;
  let uploadFailure: string | undefined;
  let uploadRequests = 0;
  const diagnostics: string[] = [];
  const observeConsole = (message: ConsoleMessage) => { if (message.type() === "error" || message.type() === "warning") diagnostics.push(message.text()); };
  page.on("console", observeConsole);
  const draftEvidence = async (stage: string) => {
    const drafts = await page.evaluate(() => JSON.parse(localStorage.getItem("multica_selection_chat_drafts") ?? "{}"));
    const path = info.outputPath(`ask-draft-${stage.replaceAll(" ", "-")}.json`);
    await writeFile(path, JSON.stringify(drafts, null, 2));
    await info.attach(`Ask draft ${stage}`, { path, contentType: "application/json" });
  };

  try {
    const actor: Actor = { api, workspace, userId: owner.id, email: api.getEmail(), name: "Selection isolation owner" };
    const daemon = new SimulatedDaemon(actor);
    await daemon.register();
    const agent = await createAgent(actor, daemon.runtimeId);
    const original = await api.requestJSON<ChatSession>("/api/chat/sessions", {
      method: "POST", body: { agent_id: agent.id, title: "Selection isolation source conversation" },
    });
    const initial = await api.requestJSON<{ task_id: string }>(`/api/chat/sessions/${original.id}/messages`, {
      method: "POST", body: { content: "Prepare the private isolation source" },
    });
    expect((await daemon.claim())?.id).toBe(initial.task_id);
    await daemon.start(initial.task_id);
    await daemon.complete(initial.task_id, `${selected}\n\nUnselected private context must remain outside the action.`);
    const sessionsBefore = await api.requestJSON<ChatSession[]>("/api/chat/sessions");
    expect(sessionsBefore.map(session => session.id)).toEqual([original.id]);

    // Refresh membership before starting the upload; never reload an in-flight draft.
    await page.reload();
    const navigation = await openSidebarNavigation(page);
    await expect(workspaceRailEntry(navigation, workspace)).toHaveAttribute("aria-current", "location");
    await navigation.getByRole("link", { name: "AI Chat", exact: true }).click();
    await page.getByText(original.title, { exact: true }).first().click();
    page.on("request", observeWrite);
    const reply = page.locator('[data-selection-source="chat_reply"]').filter({ hasText: selected });
    await selectExcerpt(page, reply, selected);
    await toolbar(page).getByRole("button", { name: "Ask about this", exact: true }).click();
    const ask = askDialog(page);
    await expect(ask).not.toContainText("Unselected private context");
    await ask.getByRole("button", { name: "Choose agent", exact: true }).click();
    await page.locator("button[data-picker-item]").filter({ hasText: agent.name }).click();
    await ask.locator('[contenteditable="true"]').fill(question);

    // Hold the real HTTP proxy response in flight without CDP route.fulfill,
    // which turns Electron renderer multipart responses into status 0.
    native.setApiResponseObserver(async ({ method, pathname, status, body }) => {
      if (method !== "POST" || pathname !== "/api/upload-file") return;
      uploadRequests++;
      if (status < 200 || status >= 300) {
        uploadFailure = `Upload failed with ${status}`;
        return;
      }
      uploaded = JSON.parse(body.toString("utf8")) as UploadedFile;
      await writeFile(info.outputPath("real-upload-response.json"), JSON.stringify(uploaded, null, 2));
      await responseGate;
    });
    await ask.locator('input[type="file"]').setInputFiles({
      name: filename, mimeType: "text/plain", buffer: Buffer.from("Private material for the original Ask draft"),
    });
    await expect.poll(() => uploadFailure ?? (uploaded ? "stored" : "pending")).toBe("stored");
    expect(uploaded).toMatchObject({ workspace_id: workspace.id, filename });
    await expect(ask.getByRole("button", { name: "Uploading…", exact: true })).toBeDisabled();
    await ask.getByRole("button", { name: "Continue later", exact: true }).click();
    await expect(resume(page)).toBeVisible();
    await draftEvidence("closed before workspace switch");

    await switchWorkspace(page, workspace, second);
    await expect(ask).toHaveCount(0);
    await expect(resume(page)).toHaveCount(0);
    for (const privateText of [selected, question, filename]) await expect(page.locator("body")).not.toContainText(privateText);

    const delivered = page.waitForResponse(response => new URL(response.url()).pathname === "/api/upload-file" && response.request().method() === "POST");
    releaseUpload();
    expect((await delivered).ok()).toBe(true);
    expect(uploadFailure).toBeUndefined();
    expect(uploadRequests).toBe(1);
    await draftEvidence("response delivered in other workspace");
    await (await openSidebarNavigation(page)).getByRole("link", { name: "AI Chat", exact: true }).click();
    await expect(page.getByRole("heading", { name: "AI Chat", exact: true })).toBeVisible();
    for (const privateText of [selected, question, filename]) await expect(page.locator("body")).not.toContainText(privateText);

    await switchWorkspace(page, second, workspace);
    // Workspace restoration may re-present the pending card. Both paths must
    // recover the same unsent question, never create or send a conversation.
    await expect.poll(async () => await ask.isVisible() || await resume(page).isVisible()).toBe(true);
    const restoredPresentation = await ask.isVisible() ? "reopened" : "resume";
    if (restoredPresentation === "resume") await resume(page).click();
    await draftEvidence("restored original workspace");
    await expect(ask.locator('[contenteditable="true"]')).toContainText(question);
    await expect(ask.locator('[contenteditable="true"]')).toContainText(filename);
    await expect(ask).toContainText(selected);
    await expect(ask).not.toContainText("Unselected private context");
    await expect(ask.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await ask.getByRole("button", { name: "Continue later", exact: true }).click();

    // Exercise actual native tab navigation without reading or mutating its store.
    const tabs = page.locator("[data-tab-id]");
    const originalTab = tabs.filter({ has: page.locator('[data-tab-active="true"]') });
    const originalTabId = await originalTab.getAttribute("data-tab-id");
    expect(originalTabId).toBeTruthy();
    const oldTabIds = await tabs.evaluateAll(elements => elements.map(element => element.getAttribute("data-tab-id")));
    await (await openSidebarNavigation(page)).getByRole("link", { name: "Workspace issues", exact: true }).click({
      modifiers: [process.platform === "darwin" ? "Meta" : "Control"],
    });
    await expect(tabs).toHaveCount(oldTabIds.length + 1);
    const newTabIds = await tabs.evaluateAll(elements => elements.map(element => element.getAttribute("data-tab-id")));
    const issueTabId = newTabIds.find(id => !oldTabIds.includes(id));
    expect(issueTabId).toBeTruthy();
    const issueTab = page.locator(`[data-tab-id="${issueTabId}"] button[aria-keyshortcuts]`);
    await issueTab.click();
    await expect(issueTab).toHaveAttribute("data-tab-active", "true");
    await expect(toolbar(page)).toHaveCount(0);
    await expect.poll(() => reply.evaluateAll(elements => elements.every(element => {
      const floating = element.closest('#floating-chat-window[aria-hidden="true"][inert]');
      if (!floating) return false;
      const style = getComputedStyle(floating);
      return style.opacity === "0" && style.pointerEvents === "none";
    })), { message: "A reply may only remain in the minimized, inactive floating chat" }).toBe(true);
    await expect(ask).toHaveCount(0);
    await expect(resume(page)).toBeVisible();
    await page.locator(`[data-tab-id="${originalTabId}"] button[aria-keyshortcuts]`).click();
    await expect(page.locator(`[data-tab-id="${originalTabId}"] button[aria-keyshortcuts]`)).toHaveAttribute("data-tab-active", "true");
    await resume(page).click();
    await expect(ask).toContainText(selected);
    await expect(ask).not.toContainText("Unselected private context");
    await expect(ask.locator('[contenteditable="true"]')).toContainText(question);
    await expect(ask.locator('[contenteditable="true"]')).toContainText(filename);
    await expect(ask.getByRole("button", { name: "Send", exact: true })).toBeEnabled();

    expect(writes).toEqual([]);
    expect(await api.requestJSON<unknown[]>(`/api/chat/sessions/${original.id}/messages`)).toHaveLength(2);
    expect((await api.requestJSON<ChatSession[]>("/api/chat/sessions")).map(session => session.id)).toEqual([original.id]);
    api.setWorkspaceId(second.id); api.setWorkspaceSlug(second.slug);
    expect(await api.requestJSON<ChatSession[]>("/api/chat/sessions")).toEqual([]);
    api.setWorkspaceId(workspace.id); api.setWorkspaceSlug(workspace.slug);
    await info.attach("native selection isolation", {
      body: JSON.stringify({ sourceWorkspace: workspace.id, otherWorkspace: second.id, originalSession: original.id, uploaded, uploadRequests, writes, restoredPresentation, originalTabId, issueTabId }, null, 2),
      contentType: "application/json",
    });
  } finally {
    native.setApiResponseObserver(null);
    releaseUpload();
    page.off("console", observeConsole);
    await writeFile(info.outputPath("upload-console.json"), JSON.stringify(diagnostics, null, 2));
    page.off("request", observeWrite);
    try { await page.unrouteAll({ behavior: "wait" }); }
    finally {
      api.setWorkspaceId(second.id); api.setWorkspaceSlug(second.slug);
      try { await api.deleteFeatureWorkspace(second.id); }
      finally { api.setWorkspaceId(workspace.id); api.setWorkspaceSlug(workspace.slug); }
    }
  }
});
