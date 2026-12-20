import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import pg from "pg";
import { test, expect, type ElectronApplication, type Locator, type Page, type TestInfo } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { openDesktop, deepLink, selectDesktopWorkspace, nativeScreenshot, captureNativeSection, responseEvidence, type NativeHarness } from "./fixtures/collaboration-native";
import { openNewCollaborationIssue, switchToFullMode } from "./fixtures/sidebar-navigation";
import { issueDetailButton } from "./fixtures/issue-detail";
import { createCollaborationWithInitialFields, exerciseCollaborationDiscussion, exerciseCollaborationFields,
  revealCollaborationEditingAction, seedCollaborationEditing } from "./fixtures/collaboration-editing";
import { attachRecordedChild, detachRecordedChild,  recordedAccountPath,
  removeRecordViewer, seedCollaborationRecordJourney } from "./fixtures/collaboration-records";
import { revealCollaborationDisclosure } from "./fixtures/collaboration-disclosures";
import { collaborationMessagesTab, expectNotificationWindowPath, openCollaborationNotifications, notificationList, notificationPath, notificationViews } from "./fixtures/collaboration-notifications";

// Existing-record tests use a DB seed; the named creation/attachment test below
// uses the actual gated creation API and an explicitly enabled isolated server.
const apiUrl = process.env.COLLABORATION_E2E_API_URL;
const rendererUrl = process.env.COLLABORATION_ELECTRON_RENDERER_URL;
const databaseUrl = process.env.DATABASE_URL;
type Workspace = { id: string; slug: string; name: string };
type Issue = { id: string; title: string };
type TabSnapshot = {
  activeScope: string;
  activeWorkspaceSlug: string | null;
  sessionOwner: string | null;
  accountGroup: { tabs: { id: string; url: string; history: { stack: string[]; index: number }; memento: { scroll: Record<string, unknown> } }[] } | null;
  byWorkspace: Record<string, { tabs: { id: string; pinned: boolean; url: string }[] }>;
};
interface Fixture {
  token: string;
  viewerId: string;
  viewerProfile: Record<string, unknown>;
  workspaces: Workspace[];
  emptyToken: string;
  emptyViewerId: string;
  workspaceA: Workspace;
  workspaceB: Workspace;
  issues: Issue[];
}
let fixture: Fixture;

interface ControlledApi {
  workspaces?: Workspace[];
  workspaceError?: boolean;
  workspaceWait?: Promise<void>;
  requiredAccountFlag?: "requires_account_setup" | "requires_password_change";
}

// Electron's CDP request fulfillment does not reliably preserve successful
// response metadata. Use real HTTP for controlled platform edge cases, forwarding
// all other traffic to the isolated backend. The real WS endpoint is unchanged.
async function controlledApi(overrides: ControlledApi) {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", apiUrl!).pathname;
    const sendJSON = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": new URL(rendererUrl!).origin });
      response.end(JSON.stringify(value));
    };
    try {
      if (request.method === "GET" && path === "/api/workspaces") {
        await overrides.workspaceWait;
        if (overrides.workspaceError) return sendJSON(500, { error: "test workspace list unavailable" });
        if (overrides.workspaces) return sendJSON(200, overrides.workspaces);
      }
      if (request.method === "GET" && path === "/api/me" && overrides.requiredAccountFlag) {
        return sendJSON(200, { ...fixture.viewerProfile, [overrides.requiredAccountFlag]: true });
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value !== undefined && !["host", "connection", "content-length", "accept-encoding"].includes(key)) {
          headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
      }
      headers.set("accept-encoding", "identity");
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const upstream = await fetch(new URL(request.url ?? "/", apiUrl), {
        method: request.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const outgoing = Object.fromEntries(upstream.headers);
      delete outgoing["content-encoding"];
      delete outgoing["content-length"];
      delete outgoing["transfer-encoding"];
      response.writeHead(upstream.status, outgoing);
      response.end(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      if (!response.headersSent) sendJSON(503, { error: "test proxy unavailable" });
      else response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test API proxy did not bind TCP");
  return { url: `http://127.0.0.1:${address.port}`, close: async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } };
}

test.beforeAll(async () => {
  test.skip(!apiUrl || !rendererUrl || !databaseUrl || !process.env.NEXT_PUBLIC_API_URL,
    "Requires an explicitly isolated API/database and built Desktop renderer/preload");
  expect(new URL(process.env.NEXT_PUBLIC_API_URL!).origin).toBe(new URL(apiUrl!).origin);
  for (const value of [apiUrl!, rendererUrl!, databaseUrl!]) {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(value).hostname);
  }
  const preflight = await fetch(`${apiUrl}/api/config`, { method: "OPTIONS", headers: {
    Origin: new URL(rendererUrl!).origin,
    "Access-Control-Request-Method": "GET",
    "Access-Control-Request-Headers": "authorization,content-type",
  } });
  expect(preflight.headers.get("access-control-allow-origin")).toBe(new URL(rendererUrl!).origin);
  fixture = await seedFixture();
});

async function seedFixture(): Promise<Fixture> {
  const key = randomUUID().slice(0, 10);
  const source = new TestApiClient();
  await source.login(`desktop-source-${key}@example.invalid`, "Desktop source owner");
  await source.ensureWorkspace("Desktop external source", `desktop-source-${key}`);
  await source.markUserOnboarded();
  const sourceUser = await source.requestJSON<{ id: string }>("/api/me");
  const viewer = new TestApiClient();
  await viewer.login(`desktop-viewer-${key}@example.invalid`, "Desktop account viewer");
  const workspaceA = await viewer.ensureWorkspace("Desktop workspace A", `desktop-a-${key}`);
  await viewer.markUserOnboarded();
  const workspaceB = await viewer.requestJSON<Workspace>("/api/workspaces", { method: "POST", body: {
    name: "Desktop workspace B", slug: `desktop-b-${key}`,
  } });
  const viewerUser = await viewer.requestJSON<{ id: string } & Record<string, unknown>>("/api/me");
  const empty = new TestApiClient();
  await empty.login(`desktop-empty-${key}@example.invalid`, "Desktop viewer without a workspace");
  await empty.markUserOnboarded();
  const emptyUser = await empty.requestJSON<{ id: string }>("/api/me");
  expect(await empty.getWorkspaces()).toEqual([]);
  const issues: Issue[] = [];
  for (const label of ["A", "B"]) {
    const issue = await source.createIssue(`Desktop shared ${label} ${key}`, {
      description: Array.from({ length: 80 }, (_, i) => `Shared ${label} context paragraph ${i + 1}. This fixture provides real scrollable content for native restoration.`).join("\n\n"),
    });
    expect(typeof issue.id).toBe("string");
    issues.push({ id: issue.id, title: issue.title });
  }
  const db = new pg.Client(databaseUrl);
  await db.connect();
  try {
    await db.query("BEGIN");
    for (const userId of [sourceUser.id, viewerUser.id, emptyUser.id]) {
      await db.query("INSERT INTO collaboration_account_fence (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
    }
    for (const issue of issues) {
      await db.query("UPDATE issue SET assignee_type = 'member', assignee_id = $2 WHERE id = $1", [issue.id, viewerUser.id]);
      await db.query("INSERT INTO issue_collaboration (issue_id, initiator_user_id) VALUES ($1, $2)", [issue.id, sourceUser.id]);
      await db.query("INSERT INTO collaboration_session (issue_id) VALUES ($1)", [issue.id]);
      for (const userId of [sourceUser.id, viewerUser.id, emptyUser.id]) {
        await db.query("INSERT INTO issue_participant (issue_id, user_id) VALUES ($1, $2)", [issue.id, userId]);
      }
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally { await db.end(); }
  const token = viewer.getToken();
  const emptyToken = empty.getToken();
  if (!token || !emptyToken) throw new Error("Fixture authentication did not produce tokens");
  const accountRows = await empty.requestJSON<{ items: Issue[] }>("/api/me/workbench?view=participating");
  expect(accountRows.items.map((issue) => issue.id)).toEqual(expect.arrayContaining(issues.map((issue) => issue.id)));
  expect(await empty.requestJSON(`/api/collaboration/issues/${issues[0].id}`)).toMatchObject({ id: issues[0].id });
  return { token, emptyToken, viewerId: viewerUser.id, viewerProfile: viewerUser,
    workspaces: await viewer.getWorkspaces(), emptyViewerId: emptyUser.id, workspaceA, workspaceB, issues };
}

function accountPath(issue: Issue, view = "current") {
  return `/account?view=${view}&issue=${issue.id}`;
}

async function snapshot(page: Page): Promise<TabSnapshot> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("multica_tabs") ?? "null").state);
}

async function nativeCloseShortcut(app: ElectronApplication, page: Page) {
  const window = await app.browserWindow(page);
  // Chromium's CDP keyboard dispatch does not exercise before-input-event.
  // Send native input through the actual BrowserWindow and production handler.
  await window.evaluate((target) => {
    target.focus();
    target.webContents.sendInputEvent({
      type: "keyDown", keyCode: "W", modifiers: [process.platform === "darwin" ? "meta" : "control"],
    });
  });
  await window.dispose();
}

async function scrollForNativeRecordCapture(page: Page, target: Locator) {
  await target.evaluate((element) => {
    const root = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
    if (!root) throw new Error("Native record capture requires its detail scroll root");
    root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top - 12;
  });
  await expect.poll(async () => {
    // capturePage can return the previous compositor frame immediately after
    // a DOM scroll. Re-resolve the locator after two frames, not an old handle.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    return target.evaluate((element) => {
      const root = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
      return !!root && element.isConnected && Math.abs(element.getBoundingClientRect().top - root.getBoundingClientRect().top - 12) <= 1;
    });
  }).toBe(true);
  await expect(target).toBeInViewport({ ratio: 1 });
  return target.evaluate((element) => {
    const root = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]')!;
    const box = element.getBoundingClientRect();
    return { scrollTop: root.scrollTop, top: box.top, height: box.height, width: box.width, viewportWidth: innerWidth, viewportHeight: innerHeight };
  });
}

async function copyNativeAccountLink(app: ElectronApplication, page: Page, expectedPath: string, testInfo: TestInfo, phase: string) {
  const window = await app.browserWindow(page);
  const focusState = async () => ({
    native: await window.evaluate((target) => target.isFocused()),
    contents: await window.evaluate((target) => target.webContents.isFocused()),
    document: await page.evaluate(() => document.hasFocus()),
  });
  const beforeFocus = await focusState();
  const focusAttempts: Record<string, unknown>[] = [];
  try {
    // CDP clicks alone do not activate a background macOS application.
    // Another native window can take focus between activation and observation.
    // Re-establish only this readiness precondition within the original budget;
    // the clipboard click below still happens exactly once.
    await expect.poll(async () => {
      await app.evaluate(({ app }) => app.focus({ steal: true }));
      const visibility = await window.evaluate((target) => {
        const before = { visible: target.isVisible(), minimized: target.isMinimized() };
        if (before.minimized) target.restore();
        if (!target.isVisible()) target.show();
        target.focus();
        target.webContents.focus();
        return { before, after: { visible: target.isVisible(), minimized: target.isMinimized() } };
      });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const focused = await focusState();
      focusAttempts.push({ ...visibility, ...focused });
      return focused;
    }).toEqual({ native: true, contents: true, document: true });
    const publicAppUrl = await page.evaluate(() => {
      const config = (window as unknown as { desktopAPI: { runtimeConfig: { ok: boolean; config?: { appUrl: string } } } }).desktopAPI.runtimeConfig;
      return config.ok ? config.config?.appUrl : undefined;
    });
    if (!publicAppUrl) throw new Error("The native copy fixture has no configured public app URL");
    const origin = new URL(publicAppUrl).origin;
    expect(["localhost", "127.0.0.1"]).toContain(new URL(publicAppUrl).hostname);
    const expected = new URL(`${publicAppUrl}${expectedPath}`).href;
    const sentinel = `multica-cwc-r51-r52-clipboard-${randomUUID()}`;
    await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), sentinel);
    const classify = () => app.evaluate(({ clipboard }, values) => {
      const value = clipboard.readText();
      if (value === values.expected) return "expected_absolute";
      if (value === values.sentinel) return "sentinel";
      if (value === values.expectedPath) return "relative";
      return value === "" ? "empty" : "other";
    }, { expected, expectedPath, sentinel });
    await page.getByRole("button", { name: "Copy link", exact: true }).click();
    const immediate = await classify();
    // A click does not await navigator.clipboard.writeText. Poll only a safe
    // classification; arbitrary pre-existing clipboard text never enters logs.
    await expect.poll(classify).toBe("expected_absolute");
    const copied = await app.evaluate(({ clipboard }, value) => clipboard.readText() === value ? value : null, expected);
    if (copied === null) throw new Error("The clipboard changed before the test-owned link could be verified");
    expect(new URL(copied).origin).toBe(origin);
    await testInfo.attach(`native-copy-${phase}`, { contentType: "application/json", body: JSON.stringify({ beforeFocus, focusAttempts, afterFocus: await focusState(),
      immediate, settled: "expected_absolute", configuredOrigin: origin, expectedPath }, null, 2) });
    return copied;
  } catch (error) {
    await testInfo.attach(`native-copy-${phase}-focus`, { contentType: "application/json", body: JSON.stringify({ beforeFocus, focusAttempts }, null, 2) });
    throw error;
  } finally { await window.dispose(); }
}

async function attachFailure(app: ElectronApplication | undefined, testInfo: TestInfo) {
  const page = app?.windows()[0];
  if (!page || page.isClosed()) return;
  const imagePath = testInfo.outputPath("desktop-account-failure.png");
  await page.screenshot({ path: imagePath });
  await testInfo.attach("desktop-account-failure", { path: imagePath, contentType: "image/png" });
  const responsesPath = testInfo.outputPath("desktop-account-responses.json");
  writeFileSync(responsesPath, JSON.stringify(responseEvidence.get(app!) ?? [], null, 2));
  await testInfo.attach("desktop-account-failure-text", { body: await page.locator("body").innerText(), contentType: "text/plain" });
}



test("Desktop creates a private collaboration issue, downloads through native IPC and restores the same issue", async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000);
  const key = randomUUID().slice(0, 10);
  const owner = new TestApiClient();
  await owner.login(`desktop-create-${key}@example.invalid`, "Native creation owner");
  const workspace = await owner.ensureWorkspace("Native creation source", `desktop-create-${key}`);
  await owner.markUserOnboarded();
  const user = await owner.requestJSON<{ id: string }>("/api/me");
  expect(await owner.requestJSON("/api/collaboration/creation-options")).toMatchObject({ creation_enabled: true });
  const profile = mkdtempSync(join(tmpdir(), "multica-collaboration-creation-"));
  let app: ElectronApplication | undefined;
  try {
    let native = await openDesktop(profile, { token: owner.getToken()! });
    app = native.app;
    let page = native.page;
    await native.start();
    await openNewCollaborationIssue(page);
    const dialog = page.getByRole("dialog", { name: "New collaboration issue", exact: true });
    const title = `Native created collaboration ${key}`;
    await dialog.getByLabel("Title", { exact: true }).fill(title);
    await dialog.getByLabel("Description", { exact: true }).fill("Native creation and attachment continuity.");
    await expect(dialog.getByText("Assigned to you", { exact: true }).and(dialog.getByRole("status"))).toBeVisible();
    await nativeScreenshot(app, page, testInfo.outputPath("desktop-collaboration-create.png"));
    const bytes = Buffer.from("Private native attachment from the creation form.");
    await dialog.getByLabel("Attach files", { exact: true }).setInputFiles({ name: "desktop-note.txt", mimeType: "text/plain", buffer: bytes });
    await expect(dialog.getByRole("checkbox", { name: "Include desktop-note.txt", exact: true })).toBeChecked();
    const created = page.waitForResponse((response) => response.url().endsWith("/api/collaboration/issues") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "Create collaboration issue", exact: true }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const issue = await response.json();
    expect(issue.source_workspace.id).toBe(workspace.id);
    expect(issue.handler.user_id).toBe(user.id);
    const requestId = response.request().headers()["idempotency-key"];
    expect(requestId).toBeTruthy();
    expect(await owner.requestJSON(`/api/collaboration/creations/${requestId}?source_workspace_id=${workspace.id}`)).toMatchObject({ id: issue.id });
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    expect((await snapshot(page)).accountGroup!.tabs).toHaveLength(1);
    expect((await snapshot(page)).accountGroup!.tabs[0].url).toContain(`issue=${issue.id}`);
    await revealCollaborationDisclosure(page, "Attachments");
    const attachments = page.getByRole("region", { name: "Attachments", exact: true });
    await attachments.getByRole("button", { name: "Preview desktop-note.txt", exact: true }).click();
    await expect(page.getByText(bytes.toString(), { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close preview", exact: true }).click();
    const downloadPath = testInfo.outputPath("desktop-note.txt");
    await app.evaluate(({ session }, path) => {
      const result = new Promise<{ state: string; filename: string }>((resolve) => {
        session.defaultSession.once("will-download", (_event, item) => {
          item.setSavePath(path);
          item.once("done", (_event, state) => resolve({ state, filename: item.getFilename() }));
        });
      });
      (globalThis as unknown as { collaborationNativeDownload: typeof result }).collaborationNativeDownload = result;
    }, downloadPath);
    await attachments.getByRole("button", { name: "Download desktop-note.txt", exact: true }).click();
    const downloaded = await app.evaluate(() => (globalThis as unknown as { collaborationNativeDownload: Promise<{ state: string; filename: string }> }).collaborationNativeDownload);
    expect(downloaded).toEqual({ state: "completed", filename: "desktop-note.txt" });
    expect(readFileSync(downloadPath)).toEqual(bytes);
    await nativeScreenshot(app, page, testInfo.outputPath("desktop-collaboration-created.png"));
    expect(native.errors).toEqual([]);
    expect(native.accountHeaders.every((headers) => !("x-workspace-id" in headers) && !("x-workspace-slug" in headers))).toBe(true);
    await app.close(); app = undefined;

    native = await openDesktop(profile, { token: owner.getToken()! });
    app = native.app; page = native.page;
    await native.start();
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await revealCollaborationDisclosure(page, "Attachments");
    await expect(page.getByRole("region", { name: "Attachments", exact: true }).getByRole("button", { name: "Preview desktop-note.txt", exact: true })).toBeVisible();
    expect((await snapshot(page)).accountGroup!.tabs).toHaveLength(1);
    expect((await snapshot(page)).accountGroup!.tabs[0].url).toContain(`issue=${issue.id}`);
    expect(native.errors).toEqual([]);
    await testInfo.attach("native-creation-delivery", { body: JSON.stringify({ issueId: issue.id, requestId, workspaceId: workspace.id, nativeDownload: downloaded, restored: true }), contentType: "application/json" });
  } catch (error) {
    await attachFailure(app, testInfo);
    throw error;
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});

test("Desktop child links, recorded pages and result notifications survive popouts and restart", async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(240_000);
  const records = await seedCollaborationRecordJourney();
  const sourceProfile = mkdtempSync(join(tmpdir(), "multica-collaboration-record-source-"));
  const viewerProfile = mkdtempSync(join(tmpdir(), "multica-collaboration-record-viewer-"));
  let app: ElectronApplication | undefined;
  try {
    const source = await openDesktop(sourceProfile, { token: records.member.getToken()!, deepLink: `multica://account${recordedAccountPath(records).slice("/account".length)}` });
    app = source.app;
    await source.start();
    await revealCollaborationDisclosure(source.page, "Sub-issues");
    const sourceChildren = source.page.getByRole("region", { name: "Sub-issues", exact: true });
    const childLink = sourceChildren.getByRole("link", { name: `${records.child.identifier} ${records.child.title}`, exact: true });
    await expect(childLink).toBeVisible();
    const href = new URL((await childLink.getAttribute("href"))!);
    expect(href.pathname).toBe(`/${records.workspace.slug}/issues/${records.child.id}`);
    await childLink.click();
    await expect.poll(async () => (await snapshot(source.page)).activeWorkspaceSlug).toBe(records.workspace.slug);
    await expect.poll(async () => (await snapshot(source.page)).byWorkspace[records.workspace.slug]?.tabs.some((tab) => tab.url.endsWith(`/issues/${records.child.identifier}`))).toBe(true);
    await detachRecordedChild(source.page);
    await expect.poll(async () => (await records.member.requestJSON<{ parent_issue_id: string | null }>(`/api/issues/${records.child.id}`)).parent_issue_id).toBeNull();
    await attachRecordedChild(source.page, records);
    await expect.poll(async () => (await records.member.requestJSON<{ parent_issue_id: string | null }>(`/api/issues/${records.child.id}`)).parent_issue_id).toBe(records.issue.id);
    await deepLink(app, recordedAccountPath(records));
    await revealCollaborationDisclosure(source.page, "Sub-issues");
    await expect(childLink).toBeVisible();
    await source.page.keyboard.press("Escape");
    await expect(source.page.getByRole("dialog", { name: "Sub-issues", exact: true })).toBeHidden();
    const copied = await copyNativeAccountLink(app, source.page, recordedAccountPath(records), testInfo, "source-account");
    expect(new URL(copied).pathname + new URL(copied).search).toBe(recordedAccountPath(records));
    const sourcePopupReady = app.waitForEvent("window");
    await source.page.evaluate((path) => {
      const api = (window as unknown as { desktopAPI: { openIssueWindow(input: { path: string; title: string }): Promise<unknown> } }).desktopAPI;
      return api.openIssueWindow({ path, title: "Source run records" });
    }, `/${records.workspace.slug}/issues/${records.issue.id}#run-${records.runId}`);
    const sourcePopup = await sourcePopupReady;
    const sourceRun = sourcePopup.locator("#description");
    await expect(sourceRun).toBeVisible();
    await expect(sourceRun).toBeFocused();
    const accountRunLink = sourcePopup.getByRole("link", { name: "Open in collaboration", exact: true });
    const sourceAccountUrl = new URL((await accountRunLink.getAttribute("href"))!);
    expect(sourceAccountUrl.pathname + sourceAccountUrl.search + sourceAccountUrl.hash).toBe(recordedAccountPath(records, true));
    const copiedRun = new URL(await copyNativeAccountLink(app, sourcePopup, `${recordedAccountPath(records)}#description`, testInfo, "source-run"));
    expect(copiedRun.pathname + copiedRun.search + copiedRun.hash).toBe(`${recordedAccountPath(records)}#description`);
    await revealCollaborationDisclosure(sourcePopup, "Sub-issues");
    await expect(sourcePopup.getByRole("region", { name: "Sub-issues", exact: true }).getByRole("link", { name: `${records.child.identifier} ${records.child.title}`, exact: true })).toBeVisible();
    await sourcePopup.keyboard.press("Escape");
    await expect(sourcePopup.getByRole("dialog", { name: "Sub-issues", exact: true })).toBeHidden();

    await nativeScreenshot(app, sourcePopup, testInfo.outputPath("desktop-record-source-popout.png"));
    await revealCollaborationDisclosure(sourcePopup, "Sub-issues");
    await sourcePopup.getByRole("region", { name: "Sub-issues", exact: true }).getByRole("link", { name: `${records.child.identifier} ${records.child.title}`, exact: true }).click();
    await expect(issueDetailButton(sourcePopup, "Issue actions")).toBeVisible();
    await expect(sourcePopup.getByText(records.child.title, { exact: true }).first()).toBeVisible();
    await Promise.all([sourcePopup.waitForEvent("close"), nativeCloseShortcut(app, sourcePopup)]);
    expect(source.errors).toEqual([]);
    await app.close();
    app = undefined;

    const viewer = await openDesktop(viewerProfile, { token: records.viewer.getToken()!, deepLink: `multica://account${new URL(copied).search}` });
    app = viewer.app;
    await viewer.start();
    await revealCollaborationDisclosure(viewer.page, "Sub-issues");
    const outsideChildren = viewer.page.getByRole("region", { name: "Sub-issues", exact: true });
    await expect(outsideChildren.getByText(records.child.title, { exact: true })).toBeVisible();
    await expect(outsideChildren.getByRole("link")).toHaveCount(0);
    await viewer.page.keyboard.press("Escape");
    await expect(viewer.page.getByRole("dialog", { name: "Sub-issues", exact: true })).toBeHidden();
    const notificationsList = await openCollaborationNotifications(viewer.page, "all");
    const notification = notificationsList.locator("[data-notification-id]").filter({ has: viewer.page.getByText("AI execution failed", { exact: true }) });
    await expect(notification).toHaveCount(1);
    const notificationId = await notification.getAttribute("data-notification-id");
    const notificationLink = notification.getByRole("link", { name: records.issue.title, exact: true });
    const notificationHref = await notificationLink.getAttribute("href");
    if (!notificationId || !notificationHref) throw new Error("The native recorded result notification has no exact destination");
    const notificationUrl = new URL(notificationHref);
    expect(notificationUrl.pathname + notificationUrl.search + notificationUrl.hash).toBe(notificationPath("all", notificationId, records.issue.id, `#run-${records.runId}`));
    await notificationLink.click();
    const selectedNotificationPath = await expectNotificationWindowPath(async () => (await snapshot(viewer.page)).accountGroup!.tabs[0].url,
      "all", notificationId, records.issue.id, `#run-${records.runId}`);
    await expect(notification).toHaveAttribute("data-selected", "true");
    const selectedRun = viewer.page.locator("#description");
    await expect(selectedRun).toBeFocused();
    await expect(viewer.page.getByRole("region", { name: "Run records", exact: true })).toHaveCount(0);
    await expect(notificationsList).toBeVisible();
    await nativeScreenshot(app, viewer.page, testInfo.outputPath("desktop-history-task.png"));
    const beforeRestart = await snapshot(viewer.page);
    expect(await viewer.page.evaluate((input) => Object.values(localStorage).some((value) => value.includes(input)), records.input)).toBe(false);
    expect(viewer.errors).toEqual([]);
    expect(viewer.accountHeaders.every((headers) => !headers["x-workspace-id"] && !headers["x-workspace-slug"])).toBe(true);
    await app.close();
    app = undefined;

    const restarted = await openDesktop(viewerProfile, { token: records.viewer.getToken()! });
    app = restarted.app;
    await restarted.start();
    await expect(restarted.page.locator("#description")).toBeVisible();
    await expect(restarted.page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    await expect(collaborationMessagesTab(restarted.page)).toHaveAttribute("aria-selected", "true");
    await expect(notificationViews(restarted.page).getByRole("link", { name: "All", exact: true })).toHaveAttribute("aria-current", "page");
    const restoredAccount = (await snapshot(restarted.page)).accountGroup!.tabs[0];
    expect(restoredAccount.id).toBe(beforeRestart.accountGroup!.tabs[0].id);
    expect(restoredAccount.url).toBe(selectedNotificationPath);
    expect(restoredAccount.history).toEqual(beforeRestart.accountGroup!.tabs[0].history);
    // Copy link opens canonical content explicitly; notification lists stay in the main tab.
    const participatingRun = new URL(await copyNativeAccountLink(app, restarted.page, `${recordedAccountPath(records)}#description`, testInfo, "outside-notification-run"));
    await deepLink(app, participatingRun.pathname + participatingRun.search + participatingRun.hash);
    await expect.poll(async () => (await snapshot(restarted.page)).accountGroup!.tabs[0].url).toBe(`${recordedAccountPath(records)}#description`);
    await expect(restarted.page.locator("#description")).toBeVisible();
    await restarted.page.getByRole("button", { name: "Go back", exact: true }).click();
    await expect.poll(async () => (await snapshot(restarted.page)).accountGroup!.tabs[0].url).toBe(selectedNotificationPath);
    await expect(restarted.page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    await expect(collaborationMessagesTab(restarted.page)).toHaveAttribute("aria-selected", "true");
    await expect(restarted.page.locator("#description")).toBeVisible();
    await restarted.page.getByRole("button", { name: "Go forward", exact: true }).click();
    await expect.poll(async () => (await snapshot(restarted.page)).accountGroup!.tabs[0].url).toBe(`${recordedAccountPath(records)}#description`);
    const accountTabId = (await snapshot(restarted.page)).accountGroup!.tabs[0].id;
    await restarted.page.locator(`[data-tab-id="${accountTabId}"]`).click({ button: "right" });
    const popupReady = app.waitForEvent("window");
    await restarted.page.getByText("Open as new window", { exact: true }).click();
    const popup = await popupReady;
    await expect(popup.locator("#description")).toBeVisible();
    await revealCollaborationDisclosure(popup, "Sub-issues");
    await expect(popup.getByRole("region", { name: "Sub-issues", exact: true }).getByText(records.child.title, { exact: true })).toBeVisible();
    await expect(popup.getByRole("region", { name: "Sub-issues", exact: true }).getByRole("link")).toHaveCount(0);
    await nativeScreenshot(app, popup, testInfo.outputPath("desktop-records-outside-popout.png"));
    await removeRecordViewer(records);
    for (const page of [restarted.page, popup]) {
      // Sections can each report the loss briefly before the page-level state replaces them.
      const lost = page.getByText("You no longer have access to this issue.", { exact: true });
      await expect(lost).toHaveCount(1);
      await expect(lost).toBeVisible();
      await expect(page.getByText(records.input, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Run records", exact: true })).toHaveCount(0);
    }
    await Promise.all([popup.waitForEvent("close"), nativeCloseShortcut(app, popup)]);
    expect(restarted.errors).toEqual([]);
    await testInfo.attach("native-record-journey", { contentType: "application/json", body: JSON.stringify({ issueId: records.issue.id, childId: records.child.id,
      representativeRunId: records.runId, groupId: records.groupId, copied, accountTabId, restoredAnchor: true, repeatedNotification: true, zoom: 2,
      notificationHref, notificationHistoryRestored: true,
      recordSource: "seeded retained source history; runtime ingestion verified separately", nativePageErrors: restarted.errors }, null, 2) });
  } catch (error) {
    await attachFailure(app, testInfo);
    throw error;
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(sourceProfile, { recursive: true, force: true });
    rmSync(viewerProfile, { recursive: true, force: true });
  }
});

test("Desktop authors initial fields and preserves discussion through shared edit controls", async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(240_000);
  const editing = await seedCollaborationEditing();
  const profile = mkdtempSync(join(tmpdir(), "multica-collaboration-editing-"));
  let app: ElectronApplication | undefined;
  try {
    const native = await openDesktop(profile, { token: editing.source.getToken()!, deepLink: "multica://account" });
    app = native.app;
    await native.start();
    const issue = await createCollaborationWithInitialFields(native.page, editing, "explicit");
    await exerciseCollaborationFields(native.page, editing, issue.id);
    const discussion = await exerciseCollaborationDiscussion(native.page, editing.source, issue.id);
    expect((await snapshot(native.page)).accountGroup!.tabs).toHaveLength(1);
    expect((await snapshot(native.page)).accountGroup!.tabs[0].url).toContain(`issue=${issue.id}`);
    await nativeScreenshot(app, native.page, testInfo.outputPath("desktop-collaboration-editing.png"));
    const window = await app.browserWindow(native.page);
    await window.evaluate((target) => target.webContents.setZoomFactor(2));
    await window.dispose();
    await (await revealCollaborationEditingAction(native.page, "Edit issue")).click();
    const editDescription = native.page.getByLabel("Description", { exact: true });
    await editDescription.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expect(editDescription).toBeInViewport({ ratio: 1 });
    expect(await native.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await nativeScreenshot(app, native.page, testInfo.outputPath("desktop-collaboration-editing-zoom200.png"));
    expect(native.errors).toEqual([]);
    expect(native.accountHeaders.every((headers) => !("x-workspace-id" in headers) && !("x-workspace-slug" in headers))).toBe(true);
    await testInfo.attach("native-editing-evidence", { body: JSON.stringify({ issueId: issue.id, sourceWorkspaceId: editing.workspace.id,
      discussion, zoom: 2, oneAccountTab: true }, null, 2), contentType: "application/json" });
  } catch (error) {
    await attachFailure(app, testInfo);
    throw error;
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});

// The Web suite owns the authority/recovery matrix; this exercises the shared
// resource forms in a real native account window with no executable runtime.


test("Desktop account links retain one tab across workspaces, popouts and restart", async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), "multica-collaboration-desktop-"));
  const overrides: ControlledApi = {};
  const proxy = await controlledApi(overrides);
  let app: ElectronApplication | undefined;
  try {
    const native = await openDesktop(profile, { token: fixture.token, serverUrl: proxy.url });
    app = native.app;
    const page = native.page;
    await native.start();
    await switchToFullMode(page);
    // A fresh sign-in with workspaces opens a workspace; its collaboration
    // directory discloses before an explicit account destination is chosen.
    // The workspace sidebar renders only once a workspace resolves; locator assertions
    // retry across the boot navigation, while page.evaluate would throw mid-navigation.
    await expect(page.locator('[data-sidebar="menu-button"]').first()).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Application navigation", exact: true }).getByRole("button", { name: "Expand collaboration navigation", exact: true })).toBeVisible();
    await expect.poll(async () => (await snapshot(page).catch(() => null))?.activeScope).toBe("workspace");
    await selectDesktopWorkspace(page, fixture.workspaceA);
    await expect.poll(async () => (await snapshot(page)).activeWorkspaceSlug).toBe(fixture.workspaceA.slug);
    const workspaceTabId = (await snapshot(page)).byWorkspace[fixture.workspaceA.slug].tabs[0].id;
    await page.locator(`[data-tab-id="${workspaceTabId}"]`).click({ button: "right" });
    await page.getByText("Pin tab", { exact: true }).click();
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath("desktop-workspace-a.png"), animations: "disabled" });
    const navigation = page.getByRole("navigation", { name: "Application navigation", exact: true });
    await navigation.getByRole("button", { name: "Expand collaboration navigation", exact: true }).click();
    await navigation.getByRole("link", { name: "Current handling", exact: true }).click();
    await page.getByRole("region", { name: "Collaboration issues" }).getByRole("link", { name: new RegExp(fixture.issues[0].title) }).click();
    await expect(page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    const accountTabId = (await snapshot(page)).accountGroup!.tabs[0].id;
    const detail = page.locator('[data-tab-scroll-root="account-detail"]');
    await expect.poll(() => detail.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(500);
    await detail.evaluate((element) => { element.scrollTop = 320; });
    await page.getByRole("link", { name: "Participating", exact: true }).click();
    await detail.evaluate((element) => { element.scrollTop = 560; });
    await page.getByRole("button", { name: "Go back", exact: true }).click();
    await expect.poll(() => detail.evaluate((element) => element.scrollTop)).toBe(320);
    await deepLink(app, accountPath(fixture.issues[1]));
    await expect(page.getByRole("heading", { name: fixture.issues[1].title, exact: true })).toBeVisible();
    expect((await snapshot(page)).accountGroup!.tabs).toHaveLength(1);
    expect((await snapshot(page)).accountGroup!.tabs[0].id).toBe(accountTabId);
    const tabBounds = await page.locator(`[data-tab-id="${accountTabId}"]`).boundingBox();
    const forwardBounds = await page.getByRole("button", { name: "Go forward", exact: true }).boundingBox();
    expect(tabBounds!.x).toBeGreaterThanOrEqual(forwardBounds!.x + forwardBounds!.width);
    await expect(page.locator(`[data-tab-id="${accountTabId}"]`).getByRole("button", { name: "Collaboration", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("desktop-account.png"), animations: "disabled" });

    const mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate((window) => {
      window.setContentSize(900, 1000);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(450);
    await expect(page.getByRole("link", { name: "Back to list", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    // Native capture respects Electron zoom/device scale. CDP screenshots can
    // crop the upper-left quadrant after a native zoom change on Retina.
    await nativeScreenshot(app, page, testInfo.outputPath("desktop-account-200-percent.png"));
    await mainWindow.evaluate((window) => {
      window.webContents.setZoomFactor(1);
      window.setSize(1380, 960);
    });
    await mainWindow.dispose();

    await page.locator(`[data-tab-id="${accountTabId}"]`).click({ button: "right" });
    const childPromise = app.waitForEvent("window");
    await page.getByText("Open as new window", { exact: true }).click();
    const child = await childPromise;
    await expect(child.getByRole("heading", { name: fixture.issues[1].title, exact: true })).toBeVisible();
    await child.screenshot({ path: testInfo.outputPath("desktop-account-popout.png"), animations: "disabled" });
    await child.getByRole("region", { name: "Collaboration issues" }).getByRole("link", { name: new RegExp(fixture.issues[0].title) }).click();
    await expect(child.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: fixture.issues[1].title, exact: true })).toBeVisible();
    await Promise.all([child.waitForEvent("close", { timeout: 10_000 }), nativeCloseShortcut(app, child)]);
    const participants = page.getByRole("button", { name: "Participants", exact: true });
    const roster = page.getByRole("list", { name: "Participants", exact: true });
    await participants.click();
    await expect(roster).toBeVisible();
    await expect(roster.getByText("Desktop source owner", { exact: true })).toBeVisible();
    await selectDesktopWorkspace(page, fixture.workspaceB);
    await expect.poll(async () => (await snapshot(page)).activeWorkspaceSlug).toBe(fixture.workspaceB.slug);
    await expect(roster).toBeHidden();
    await deepLink(app, accountPath(fixture.issues[1]));
    await expect(page.getByRole("heading", { name: fixture.issues[1].title, exact: true })).toBeVisible();
    await expect(participants).toHaveAttribute("aria-expanded", "false");
    await expect(roster).toBeHidden();
    await deepLink(app, accountPath(fixture.issues[0]));
    await expect(page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    const before = await snapshot(page);
    expect(Object.keys(before.byWorkspace)).toEqual(expect.arrayContaining([fixture.workspaceA.slug, fixture.workspaceB.slug]));
    expect(native.accountHeaders.length).toBeGreaterThan(0);
    for (const headers of native.accountHeaders) {
      expect(headers["x-workspace-id"]).toBeUndefined();
      expect(headers["x-workspace-slug"]).toBeUndefined();
    }
    expect(native.errors).toEqual([]);
    expect(await app.evaluate(() => (globalThis as unknown as { desktopAccountAcceptance: NativeHarness }).desktopAccountAcceptance.evidence.daemonStarts)).toBe(0);
    await app.close();
    const restarted = await openDesktop(profile, { token: fixture.token, serverUrl: proxy.url });
    app = restarted.app;
    await restarted.start();
    await expect(restarted.page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    const after = await snapshot(restarted.page);
    expect(after.accountGroup!.tabs[0].id).toBe(accountTabId);
    expect(after.accountGroup!.tabs[0].history).toEqual(before.accountGroup!.tabs[0].history);
    expect(Object.keys(after.byWorkspace)).toEqual(Object.keys(before.byWorkspace));
    expect(after.byWorkspace[fixture.workspaceA.slug]).toEqual(before.byWorkspace[fixture.workspaceA.slug]);
    expect(after.byWorkspace[fixture.workspaceA.slug].tabs[0].pinned).toBe(true);
    await expect.poll(() => restarted.page.locator('[data-tab-scroll-root="account-detail"]').evaluate((element) => element.scrollTop)).toBe(320);
    // A controlled authoritative membership list isolates native eviction:
    // removing workspace A must retain account history and workspace B.
    overrides.workspaces = fixture.workspaces.filter((workspace) => workspace.id !== fixture.workspaceA.id);
    await restarted.page.reload();
    await expect(restarted.page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    await expect.poll(async () => Object.keys((await snapshot(restarted.page)).byWorkspace)).not.toContain(fixture.workspaceA.slug);
    expect((await snapshot(restarted.page)).accountGroup!.tabs[0].id).toBe(accountTabId);
    expect((await snapshot(restarted.page)).byWorkspace[fixture.workspaceB.slug]).toBeDefined();
    expect(restarted.errors).toEqual([]);
  } catch (error) {
    await attachFailure(app, testInfo);
    throw error;
  } finally {
    await app?.close().catch(() => undefined);
    await proxy.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test("Desktop cold account links work without workspaces and survive a controlled list error", async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), "multica-collaboration-empty-"));
  const overrides: ControlledApi = {};
  const proxy = await controlledApi(overrides);
  let app: ElectronApplication | undefined;
  try {
    const path = accountPath(fixture.issues[0], "participating");
    const native = await openDesktop(profile, { token: fixture.emptyToken, serverUrl: proxy.url, deepLink: `multica://account${path.slice(8)}` });
    app = native.app;
    await native.start();
    await expect(native.page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    expect((await snapshot(native.page)).activeScope).toBe("account");
    expect(Object.keys((await snapshot(native.page)).byWorkspace)).toEqual([]);
    await native.page.screenshot({ path: testInfo.outputPath("desktop-zero-workspaces.png"), animations: "disabled" });
    // Only the workspace list is controlled; identity and account content still
    // come from the actual isolated backend.
    overrides.workspaceError = true;
    await native.page.reload();
    await expect(native.page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    const retry = native.page.getByRole("navigation", { name: "Application navigation", exact: true })
      .getByRole("button", { name: "Retry loading workspaces", exact: true });
    await expect(retry).toBeVisible();
    await native.page.screenshot({ path: testInfo.outputPath("desktop-workspace-list-error.png"), animations: "disabled" });
    expect(native.errors).toEqual([]);
    await Promise.all([native.page.waitForEvent("close", { timeout: 10_000 }), nativeCloseShortcut(app, native.page)]);
  } catch (error) {
    await attachFailure(app, testInfo);
    throw error;
  } finally {
    await app?.close().catch(() => undefined);
    await proxy.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test("Desktop login opens the pending account destination while workspace loading is stalled", async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), "multica-collaboration-login-"));
  let app: ElectronApplication | undefined;
  let releaseWorkspaceList = () => {};
  const workspaceList = new Promise<void>((resolve) => { releaseWorkspaceList = resolve; });
  const proxy = await controlledApi({ workspaceWait: workspaceList });
  try {
    const path = accountPath(fixture.issues[0]);
    const native = await openDesktop(profile, { serverUrl: proxy.url, deepLink: `multica://account${path.slice(8)}` });
    app = native.app;
    await native.start();
    await expect(native.page.getByRole("textbox", { name: /email/i })).toBeVisible();
    expect(native.accountHeaders).toHaveLength(0);
    await app.evaluate((_electron, token) => (globalThis as unknown as { desktopAccountAcceptance: NativeHarness })
      .desktopAccountAcceptance.deliverLogin(token), fixture.token);

    await expect(native.page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    expect((await snapshot(native.page)).activeScope).toBe("account");
    expect(native.errors).toEqual([]);
  } catch (error) {
    await attachFailure(app, testInfo);
    throw error;
  } finally {
    releaseWorkspaceList();
    await app?.close().catch(() => undefined);
    await proxy.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

for (const [flag, heading] of [
  ["requires_account_setup", "Set up your account"],
  ["requires_password_change", "Set a new password"],
] as const) {
  test(`Desktop account entry obeys the ${flag} guard`, async ({ browserName: _browserName }, testInfo) => {
    test.setTimeout(60_000);
    const profile = mkdtempSync(join(tmpdir(), "multica-collaboration-guard-"));
    const proxy = await controlledApi({ requiredAccountFlag: flag });
    let app: ElectronApplication | undefined;
    try {
      const path = accountPath(fixture.issues[0]);
      const native = await openDesktop(profile, { token: fixture.token, serverUrl: proxy.url, deepLink: `multica://account${path.slice(8)}` });
      app = native.app;
      await native.start();
      await expect(native.page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      expect(native.accountHeaders).toHaveLength(0);
      await expect(native.page.getByRole("heading", { name: "Collaboration", exact: true })).toHaveCount(0);
      expect(native.errors).toEqual([]);
    } catch (error) {
      await attachFailure(app, testInfo);
      throw error;
    } finally {
      await app?.close().catch(() => undefined);
      await proxy.close();
      rmSync(profile, { recursive: true, force: true });
    }
  });
}

test("Desktop viewer and server changes discard the previous account tab and close popouts", async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), "multica-collaboration-identity-"));
  let app: ElectronApplication | undefined;
  try {
    const native = await openDesktop(profile, { token: fixture.token });
    app = native.app;
    await native.start();
    await deepLink(app, accountPath(fixture.issues[0]));
    await expect(native.page.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    const previousId = (await snapshot(native.page)).accountGroup!.tabs[0].id;
    const popout = app.waitForEvent("window");
    await native.page.evaluate((path) => {
      const api = (window as unknown as { desktopAPI: { openIssueWindow(input: { path: string; title: string }): Promise<unknown> } }).desktopAPI;
      return api.openIssueWindow({ path, title: "Shared task" });
    }, accountPath(fixture.issues[0]));
    const child = await popout;
    await expect(child.getByRole("heading", { name: fixture.issues[0].title, exact: true })).toBeVisible();
    for (const windowPage of [native.page, child]) {
      await windowPage.getByRole("button", { name: "Participants", exact: true }).click();
      const roster = windowPage.getByRole("list", { name: "Participants", exact: true });
      await expect(roster).toBeVisible();
      await expect(roster.getByText("Desktop source owner", { exact: true })).toBeVisible();
    }
    const childClosed = child.waitForEvent("close");
    await native.page.evaluate((token) => localStorage.setItem("multica_token", token), fixture.emptyToken);
    await native.page.reload();
    await childClosed;
    await expect(native.page.getByText("No issues need your handling.", { exact: true })).toBeVisible();
    await expect(native.page.getByRole("list", { name: "Participants", exact: true })).toHaveCount(0);
    await expect(native.page.getByText("Desktop source owner", { exact: true })).toHaveCount(0);
    const newViewer = await snapshot(native.page);
    expect(newViewer.sessionOwner).toBe(JSON.stringify([apiUrl, fixture.emptyViewerId]));
    expect(newViewer.accountGroup!.tabs[0].id).not.toBe(previousId);
    expect(newViewer.accountGroup!.tabs[0].history.stack).toEqual(["/account?view=current"]);
    expect(newViewer.byWorkspace).toEqual({});
    await deepLink(app, accountPath(fixture.issues[1], "participating"));
    await expect(native.page.getByRole("heading", { name: fixture.issues[1].title, exact: true })).toBeVisible();
    await native.page.getByRole("button", { name: "Participants", exact: true }).click();
    await expect(native.page.getByRole("list", { name: "Participants", exact: true })).toBeVisible();
    await app.close();
    const otherURL = new URL(apiUrl!);
    otherURL.hostname = otherURL.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1";
    const otherEndpoint = otherURL.origin;
    expect(otherEndpoint).not.toBe(new URL(apiUrl!).origin);
    const changedServer = await openDesktop(profile, { token: fixture.emptyToken, serverUrl: otherEndpoint });
    app = changedServer.app;
    await changedServer.start();
    await expect(changedServer.page.getByText("No issues need your handling.", { exact: true })).toBeVisible();
    await expect(changedServer.page.getByRole("list", { name: "Participants", exact: true })).toHaveCount(0);
    await expect(changedServer.page.getByText("Desktop source owner", { exact: true })).toHaveCount(0);
    const newServer = await snapshot(changedServer.page);
    expect(newServer.sessionOwner).toBe(JSON.stringify([otherEndpoint, fixture.emptyViewerId]));
    expect(newServer.accountGroup!.tabs[0].history.stack).toEqual(["/account?view=current"]);
    expect(changedServer.errors).toEqual([]);
  } catch (error) {
    await attachFailure(app, testInfo);
    throw error;
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});
