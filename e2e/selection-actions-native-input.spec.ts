import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { expect, type Page, type Request } from "@playwright/test";
import { createAgent, SimulatedDaemon, type Actor } from "./fixtures/core-journeys";
import { test } from "./fixtures/project-p1-desktop";
import { p1DB } from "./fixtures/project-p1";
import { expectSelectionFinished, selectExcerpt } from "./fixtures/selection-actions";
import { openSidebarNavigation } from "./fixtures/sidebar-navigation";

interface Issue {
  id: string;
  title: string;
}

interface ChatSession {
  id: string;
  title: string;
}

const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Actions for selected text", exact: true });
const editor = (page: Page) => page.locator('[data-slot="chat-input-surface"]:visible [contenteditable="true"]');

async function openPreferences(page: Page) {
  const navigation = await openSidebarNavigation(page);
  await navigation.getByRole("link", { name: "Workspace settings", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Preferences", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Preferences", exact: true }).click();
  const floating = page.getByRole("switch", { name: "Floating chat window", exact: true });
  await expect(floating).toBeVisible();
  return floating;
}

async function openIssue(page: Page, title: string) {
  const navigation = await openSidebarNavigation(page);
  await navigation.getByRole("link", { name: "Workspace issues", exact: true }).click();
  await page.getByRole("link", { name: new RegExp(title) }).first().click();
  await expect(page.locator('[data-selection-source="issue_description"]')).toBeVisible();
}

// Preserve every item and native format in a separate process's memory. Repeated
// Electron writeBuffer calls can replace formats; use one NSPasteboard writeObjects
// operation instead. Neither original contents nor their types enter trace/logs.
const clipboardGuardScript = String.raw`
ObjC.import("AppKit");
ObjC.import("Foundation");
var pasteboard = $.NSPasteboard.generalPasteboard;
var originals = pasteboard.pasteboardItems;
var saved = $.NSMutableArray.alloc.init;
var originalCount = originals.isNil() ? 0 : originals.count;
for (var i = 0; i < originalCount; i++) {
  var original = originals.objectAtIndex(i);
  var item = $.NSPasteboardItem.alloc.init;
  var types = original.types;
  for (var j = 0; j < types.count; j++) {
    var type = types.objectAtIndex(j);
    var data = original.dataForType(type);
    if (data.isNil() || !item.setDataForType(data, type)) throw new Error("Clipboard snapshot failed");
  }
  saved.addObject(item);
}
function emit(value) {
  $.NSFileHandle.fileHandleWithStandardOutput.writeData($(value + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
}
emit("ready");
$.NSFileHandle.fileHandleWithStandardInput.readDataOfLength(1);
pasteboard.clearContents;
if (saved.count > 0 && !pasteboard.writeObjects(saved)) throw new Error("Clipboard restoration failed");
var restored = pasteboard.pasteboardItems;
if ((restored.isNil() ? 0 : Number(restored.count)) !== Number(saved.count)) throw new Error("Clipboard item count changed");
for (var i = 0; i < saved.count; i++) {
  var expected = saved.objectAtIndex(i);
  var actual = restored.objectAtIndex(i);
  if (expected.types.count !== actual.types.count) throw new Error("Clipboard format count changed");
  for (var j = 0; j < expected.types.count; j++) {
    var type = expected.types.objectAtIndex(j);
    var data = actual.dataForType(type);
    if (data.isNil() || !data.isEqualToData(expected.dataForType(type))) throw new Error("Clipboard restoration mismatch");
  }
}
emit("restored");
`;

async function preserveMacClipboard() {
  const helper = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", clipboardGuardScript], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  helper.stdin.on("error", () => {}); // Exit status below reports a failed restoration.
  const lines = createInterface({ input: helper.stdout });
  let ready = false;
  let restored = false;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const readyPromise = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const readyTimeout = setTimeout(() => {
    rejectReady(new Error("Clipboard snapshot did not become ready"));
    helper.stdin.end();
  }, 15_000);
  lines.on("line", line => {
    if (line === "ready") { ready = true; clearTimeout(readyTimeout); resolveReady(); }
    if (line === "restored") restored = true;
  });
  // Restore on stdin EOF too, including when the Playwright worker exits early.
  const finished = new Promise<number | null>(resolve => {
    helper.once("error", () => rejectReady(new Error("Clipboard guard could not start")));
    helper.once("close", code => {
      clearTimeout(readyTimeout);
      lines.close();
      if (!ready) rejectReady(new Error("Clipboard snapshot failed before copying"));
      resolve(code);
    });
  });
  await readyPromise;
  return async () => {
    helper.stdin.end("restore\n");
    const code = await finished;
    if (code !== 0 || !restored) throw new Error("Original clipboard could not be restored and verified");
  };
}

async function activeDesktopRoute(page: Page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem("multica_tabs");
    if (!raw) return null;
    const { state }: {
      state: {
        activeWorkspaceSlug: string | null;
        byWorkspace: Record<string, { activeTabId: string; tabs: { id: string; url: string }[] }>;
      };
    } = JSON.parse(raw);
    const group = state.activeWorkspaceSlug ? state.byWorkspace[state.activeWorkspaceSlug] : undefined;
    return group?.tabs.find((tab) => tab.id === group.activeTabId)?.url ?? null;
  });
}

interface NativeDraftEvidence {
  record: (phase: string) => void;
  entries: unknown[];
  cleanup: () => void;
}

type EvidenceWindow = Window & { selectionNativeDraftEvidence?: NativeDraftEvidence };

async function recordDraftEvidence(page: Page, phase: string) {
  await page.evaluate(label => (window as EvidenceWindow).selectionNativeDraftEvidence?.record(label), phase);
}

test.setTimeout(180_000);
test("native selection copy stays intact and quote navigates to an existing chat with floating chat disabled", async ({ native }, info) => {
  test.skip(process.platform !== "darwin", "Complete native pasteboard restoration is implemented for the task macOS acceptance host");
  const expectedDatabase = process.env.TASK_DATABASE_NAME;
  if (!expectedDatabase || !process.env.DATABASE_URL || decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1)) !== expectedDatabase) {
    throw new Error("Selection native input requires an explicit matching task-owned database");
  }
  const [database] = await p1DB<{ database: string }>("SELECT current_database() AS database");
  expect(database?.database).toBe(expectedDatabase);
  const { api, page, desktop, workspace, owner } = native;
  const actor: Actor = {
    api,
    workspace,
    userId: owner.id,
    email: api.getEmail(),
    name: "Selection input owner",
  };
  const daemon = new SimulatedDaemon(actor);
  await daemon.register();
  const agent = await createAgent(actor, daemon.runtimeId);
  const excerpt = `Saved description excerpt ${randomUUID().slice(0, 8)}`;
  const source = await api.createIssue(`Selection input source ${randomUUID().slice(0, 6)}`, {
    status: "backlog",
    description: `${excerpt}\n\nHistory outside the chosen paragraph must stay private.`,
  }) as Issue;
  const existing = await api.requestJSON<ChatSession>("/api/chat/sessions", {
    method: "POST",
    body: { agent_id: agent.id, title: "Existing selection conversation" },
  });
  const initial = await api.requestJSON<{ task_id: string }>(`/api/chat/sessions/${existing.id}/messages`, {
    method: "POST",
    body: { content: "Keep this existing conversation" },
  });
  expect((await daemon.claim())?.id).toBe(initial.task_id);
  await daemon.start(initial.task_id);
  await daemon.complete(initial.task_id, "Existing response remains in the conversation");
  const beforeMessages = await api.requestJSON<unknown[]>(`/api/chat/sessions/${existing.id}/messages`);

  const messageWrites: string[] = [];
  const observeWrite = (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && (path === "/api/chat/sessions" || /^\/api\/chat\/sessions\/[^/]+\/messages$/.test(path))) messageWrites.push(path);
  };
  page.on("request", observeWrite);
  let evidenceBeforeReload: unknown[] = [];
  // Capture the debounce edge synchronously in input/navigation events. An
  // awaited snapshot between fill and navigation would alter the failing race.
  await page.evaluate(({ sessionId, slug }) => {
    const entries: unknown[] = [];
    const draftKey = `multica:chat:drafts:${slug}`;
    const attachmentsKey = `multica:chat:draft-attachments:${slug}`;
    const record = (phase: string) => {
      const drafts = JSON.parse(localStorage.getItem(draftKey) ?? "{}") as Record<string, unknown>;
      const uploads = JSON.parse(localStorage.getItem(attachmentsKey) ?? "{}") as Record<string, unknown[]>;
      const surface = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="chat-input-surface"]'))
        .find(element => element.getClientRects().length > 0);
      const composer = surface?.querySelector<HTMLElement>('[contenteditable="true"]');
      entries.push({
        phase, at: performance.now(), sessionId,
        persistedDraft: drafts[sessionId] ?? null,
        persistedUploadCount: uploads[sessionId]?.length ?? 0,
        activeSessionMatches: localStorage.getItem(`multica:chat:activeSessionId:${slug}`) === sessionId,
        visibleComposerText: composer?.innerText ?? null,
        visibleQuoteCount: composer?.querySelectorAll("[data-selection-reference]").length ?? 0,
      });
    };
    const input = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-slot="chat-input-surface"]')) record("input event before debounce");
    };
    const navigationClick = (event: Event) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (link?.getAttribute("href")?.endsWith(`/${slug}/issues`)) record("workspace issue navigation click before React handler");
    };
    document.addEventListener("input", input);
    document.addEventListener("click", navigationClick, true);
    (window as EvidenceWindow).selectionNativeDraftEvidence = {
      entries, record, cleanup: () => {
        document.removeEventListener("input", input);
        document.removeEventListener("click", navigationClick, true);
      },
    };
  }, { sessionId: existing.id, slug: workspace.slug });

  try {
    const floating = await openPreferences(page);
    await expect(floating).toBeChecked();
    await floating.uncheck();
    await expect(floating).not.toBeChecked();
    await expect(page.locator("[data-chat-launcher]")).toHaveCount(0);

    const navigation = await openSidebarNavigation(page);
    await navigation.getByRole("link", { name: "AI Chat", exact: true }).click();
    await expect(page.getByRole("heading", { name: "AI Chat", exact: true })).toBeVisible();
    await page.getByText(existing.title, { exact: true }).first().click();
    await editor(page).fill("Existing unsent draft");
    await expect(editor(page)).toContainText("Existing unsent draft");

    await openIssue(page, source.title);
    await recordDraftEvidence(page, "issue source visible before any Quote action");
    const description = page.locator('[data-selection-source="issue_description"]');
    // Native shortcuts require the actual Electron window and webContents to own
    // focus. No clipboard writes seed the assertion; only Cmd+C may copy the text.
    await desktop.evaluate(({ app, BrowserWindow }) => {
      app.focus({ steal: true });
      const window = BrowserWindow.getAllWindows()[0]!;
      if (window.isMinimized()) window.restore();
      window.show(); window.focus(); window.webContents.focus();
    });
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    const restoreClipboard = await preserveMacClipboard();
    try {
      await selectExcerpt(page, description, excerpt);
      await page.keyboard.press("Meta+C");
      // Return only an equality flag, never arbitrary user clipboard contents.
      await expect.poll(() => desktop.evaluate(({ clipboard }, text) => clipboard.readText("clipboard") === text, excerpt)).toBe(true);
    } finally {
      await restoreClipboard();
    }
    await page.keyboard.press("Escape");

    await selectExcerpt(page, description, excerpt);
    await toolbar(page).getByRole("button", { name: "Quote in chat", exact: true }).click();
    const quote = page.getByRole("dialog", { name: "Quote in chat", exact: true });
    await quote.getByLabel("Choose conversation", { exact: true }).selectOption(existing.id);
    await recordDraftEvidence(page, "Quote target selected before handoff");
    await quote.getByRole("button", { name: "Quote and open chat", exact: true }).click();

    await expect(page.getByRole("heading", { name: "AI Chat", exact: true })).toBeVisible();
    await expect.poll(() => activeDesktopRoute(page)).toMatch(new RegExp(`/chat\\?session=${existing.id}$`));
    await recordDraftEvidence(page, "chat route visible after Quote handoff");
    await expect(editor(page)).toContainText("Existing unsent draft");
    await expect(editor(page)).toContainText(excerpt);
    await expect(editor(page).locator("[data-selection-reference]")).toHaveCount(1);
    await expect(editor(page)).not.toContainText("History outside");
    await expect(page.locator("#floating-chat-window")).toHaveCount(0);
    await expect(page.locator('[data-slot="chat-input-surface"]:visible').getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expect(page.locator("[data-chat-launcher]")).toHaveCount(0);
    await expectSelectionFinished(page, quote);
    const settings = await openPreferences(page);
    await expect(settings).not.toBeChecked();
    evidenceBeforeReload = await page.evaluate(() => (window as EvidenceWindow).selectionNativeDraftEvidence?.entries ?? []);
    await page.reload();
    await expect(page.getByRole("switch", { name: "Floating chat window", exact: true })).not.toBeChecked();
    await expect(page.locator("[data-chat-launcher]")).toHaveCount(0);
    expect(messageWrites).toEqual([]);
    expect(await api.requestJSON<unknown[]>(`/api/chat/sessions/${existing.id}/messages`)).toEqual(beforeMessages);
    expect((await api.requestJSON<ChatSession[]>("/api/chat/sessions")).map(session => session.id)).toEqual([existing.id]);
    await info.attach("native selection input evidence", { contentType: "application/json", body: JSON.stringify({
      clipboard: "system shortcut matched the selected excerpt; original items and formats restored and verified",
      sessionId: existing.id, floatingChatEnabled: false, rendererChatWrites: messageWrites.length,
    }, null, 2) });
  } finally {
    page.off("request", observeWrite);
    if (!page.isClosed()) {
      await recordDraftEvidence(page, "final checkpoint");
      const entries = await page.evaluate(() => {
        const evidence = (window as EvidenceWindow).selectionNativeDraftEvidence;
        evidence?.cleanup();
        return evidence?.entries ?? [];
      });
      const path = info.outputPath("native-draft-checkpoints.json");
      await writeFile(path, JSON.stringify({ sessionId: existing.id, entries: [...evidenceBeforeReload, ...entries] }, null, 2));
      await info.attach("native draft checkpoints", { path, contentType: "application/json" });
    }
  }
});
