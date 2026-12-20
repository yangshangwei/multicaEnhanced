import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { expect, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";
import { TestApiClient } from "../fixtures";
import { CollaborationIssueSchema, CollaborationOperationSchema } from "../../packages/core/collaboration/schema";
import { ConversionMaterialsPageSchema, ConversionPreparationSchema, ConversionResultSchema } from "../../packages/core/collaboration/conversion-schema";
import { deepLink, nativeScreenshot, openDesktop, selectDesktopWorkspace } from "./collaboration-native";
import type { DetailJourneySession } from "./collaboration-detail-journey";
import { iterationDateRange } from "./iterations-i1";
import { revealCollaborationDisclosure } from "./collaboration-disclosures";
import { selectCollaborationRecipient, selectHandoffRecipient } from "./collaboration-offline-handoff";
import { switchToFullMode } from "./sidebar-navigation";
import { assertDispatchAllocation, dispatchOtherOrigin } from "./collaboration-conversion-allocation";
import { settleParticipantPaint } from "./collaboration-participants";

export const dispatchAPI = process.env.COLLABORATION_E2E_API_URL!;
export const dispatchIssuePath = (id: string) => `/api/collaboration/issues/${id}`;
export const readDispatchIssue = async (api: TestApiClient, id: string) => CollaborationIssueSchema.parse(await api.requestJSON(dispatchIssuePath(id)));
export type DispatchPlatform = "web" | "desktop";
export interface DispatchIssue { id: string; number: number; identifier: string; title: string; revision: number; admission_status: string; creator_id: string; current_iteration_id: string | null; project_id: string | null; status: string; collaboration?: unknown }
export interface DispatchPeriod { id: string; name: string; revision: number; scope_revision: number; status: string }
export interface DispatchPeriodDetail { iteration: DispatchPeriod; statistics: { current: number; original: number; completed: number; remaining: number } }

async function createActor(role: string) {
  const api = new TestApiClient();
  const username = `dispatch_${role}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const password = `Local-${randomUUID()}-9a!`;
  const name = `Dispatch ${role}`;
  const user = await api.registerPassword(username, password, name);
  await api.requestJSON("/api/me/onboarding", { method: "PATCH", body: { questionnaire: { source: ["friends_colleagues"] } } });
  await api.requestJSON("/api/me/onboarding/complete", { method: "POST" });
  const onboarded = await api.requestJSON<{ id: string; onboarded_at: string | null }>("/api/me");
  expect(onboarded.id).toBe(user.id); expect(onboarded.onboarded_at).not.toBeNull();
  return { api, id: user.id, name, username, password };
}
export type DispatchActor = Awaited<ReturnType<typeof createActor>>;

export async function dispatchFixture() {
  const expectedDatabase = assertDispatchAllocation(process.env);
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(expectedDatabase);
    const actor = await createActor("reviewer");
    const workspace = await actor.api.ensureWorkspace(`Dispatch ${randomUUID().slice(0, 8)}`, `dispatch-${randomUUID().slice(0, 12)}`);
    actor.api.setWorkspaceSlug(""); actor.api.setWorkspaceId(workspace.id);
    await db.query("UPDATE collaboration_execution_gate SET creation_enabled=true");
    const periodBase = `/api/workspaces/${workspace.id}`;
    const periodDetail = (id: string) => actor.api.requestJSON<DispatchPeriodDetail>(`${periodBase}/iterations/${id}`);
    const createPeriod = async (name: string) => {
      const settings = await actor.api.requestJSON<{ effective_timezone: string }>(`${periodBase}/iteration-settings`);
      const dates = iterationDateRange(settings.effective_timezone);
      const created = await actor.api.requestJSON<{ iteration_ids: string[] }>(`${periodBase}/iterations`, { method: "POST", body: {
        request_id: randomUUID(), name, start_date: dates.startDate, end_date: dates.endDate, confirmed_timezone: settings.effective_timezone,
      } });
      expect(created.iteration_ids).toHaveLength(1);
      return (await periodDetail(created.iteration_ids[0]!)).iteration;
    };
    const startPeriod = async (id: string) => {
      const { iteration } = await periodDetail(id);
      const settings = await actor.api.requestJSON<{ revision: number }>(`${periodBase}/iteration-settings`);
      const preview = await actor.api.requestJSON<{ draft: unknown; preview_hash: string; invalid_items: unknown[] }>(`${periodBase}/iteration-previews`, { method: "POST", body: {
        operation: "start", iteration_id: id, expected_iteration_revision: iteration.revision, expected_scope_revision: iteration.scope_revision,
        expected_settings_revision: settings.revision, reason: "Conversion preserves commitments", moves: [], start: { target_id: id, mode: "scheduled", terminal_choices: [] },
      } });
      expect(preview.invalid_items).toEqual([]);
      await actor.api.requestJSON(`${periodBase}/iteration-operations`, { method: "POST", body: { request_id: randomUUID(), draft: preview.draft, preview_hash: preview.preview_hash } });
      return periodDetail(id);
    };
    const createIssue = (title: string, fields: Record<string, unknown> = {}) => actor.api.requestJSON<DispatchIssue>("/api/issues", { method: "POST", body: { title, status: "todo", ...fields } });
    const pending = async (title: string) => {
      const settings = await actor.api.requestJSON<{ revision: number }>("/api/triage/settings");
      await actor.api.requestJSON("/api/triage/settings", { method: "PUT", body: { enabled: true, acceptance_status: "todo", require_priority: true, responsibility_mode: "none", responsibility_member_id: null, expected_revision: settings.revision } });
      return (await actor.api.requestJSON<{ issue: DispatchIssue }>("/api/triage/items", { method: "POST", body: { request_id: randomUUID(), title, description: "Triage original requirements" } })).issue;
    };
    return { actor, api: actor.api, workspace, db, createActor, createPeriod, startPeriod, periodDetail, createIssue, pending,
      async issue(id: string) { return actor.api.requestJSON<DispatchIssue>(`/api/issues/${id}`); },
      async countIssues() { return Number((await db.query("SELECT count(*) FROM issue WHERE workspace_id=$1", [workspace.id])).rows[0].count); },
      async close() { await db.end(); } };
  } catch (error) { await db.end(); throw error; }
}
export type DispatchFixture = Awaited<ReturnType<typeof dispatchFixture>>;
export interface DispatchSession extends DetailJourneySession { nativeProfile?: string; requests: { origin: string; path: string; method: string }[]; navigateWorkspace(section: "issues" | "triage" | "iterations", id?: string, title?: string): Promise<void> }

export async function openDispatchSession(browser: Browser, f: DispatchFixture, platform: DispatchPlatform, actor = f.actor, nativeSettings: { profile?: string; api?: string; token?: string } = {}): Promise<DispatchSession> {
  const context = platform === "web" ? await browser.newContext({ viewport: { width: 1280, height: 900 } }) : null;
  const nativeProfile = platform === "desktop" ? nativeSettings.profile ?? mkdtempSync(join(tmpdir(), "dispatch-native-")) : undefined;
  const native = nativeProfile ? await openDesktop(nativeProfile, { token: nativeSettings.token ?? actor.api.getToken()!, serverUrl: nativeSettings.api ?? dispatchAPI }) : undefined;
  const page = native ? native.page : await context!.newPage();
  const errors = native?.errors ?? [];
  const requests: { origin: string; path: string; method: string }[] = [];
  page.on("request", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/")) requests.push({ origin: url.origin, path: url.pathname, method: request.method() }); });
  page.setDefaultTimeout(20_000); page.setDefaultNavigationTimeout(30_000);
  if (!native) {
    page.on("pageerror", error => errors.push(error.message));
    const login = await page.request.post(`${dispatchAPI}/auth/login`, { data: { username: actor.username, password: actor.password } });
    expect(login.status()).toBe(200);
    const cookies = await context!.cookies(dispatchAPI);
    expect(cookies.some(cookie => cookie.name === "multica_auth" && cookie.httpOnly)).toBe(true);
    expect(cookies.some(cookie => cookie.name === "multica_csrf" && !cookie.httpOnly)).toBe(true);
    await page.addInitScript(() => { localStorage.setItem("multica-locale", "en"); localStorage.setItem("multica:chat:isOpen", "false"); });
  } else await native.start();
  const session: DispatchSession = { page, platform, locale: "en", native, nativeProfile, errors, requests,
    async openAccount(id) {
      const path = `/account?view=participating&issue=${id}`;
      if (native) await deepLink(native.app, path); else await page.goto(`${process.env.PLAYWRIGHT_BASE_URL}${path}`);
      await expect(page.getByRole("heading", { name: (await readDispatchIssue(actor.api, id)).title, exact: true })).toBeVisible();
    },
    async openSource(id, title) { await session.navigateWorkspace("issues", id, title); },
    async navigateWorkspace(section, id, title) {
      if (!native) { await page.goto(`${process.env.PLAYWRIGHT_BASE_URL}/${f.workspace.slug}/${section}${id ? `/${id}` : ""}`); return; }
      await selectDesktopWorkspace(page, f.workspace);
      await switchToFullMode(page);
      const direct = page.locator(`a[data-sidebar="menu-button"][href$="/${f.workspace.slug}/${section}"]`);
      const more = page.getByRole("button", { name: "More navigation", exact: true });
      await expect.poll(async () => await direct.isVisible() || await more.isVisible()).toBe(true);
      if (await direct.isVisible()) await direct.click();
      else {
        await more.click();
        const menu = page.getByRole("menu");
        await expect(menu).toBeVisible();
        await page.getByRole("menuitem", { name: "Work", exact: true }).hover();
        await page.getByRole("menuitem", { name: { issues: "Workspace issues", triage: /^Triage/, iterations: "Iterations" }[section], exact: section !== "triage" }).click();
      }
      if (id) {
        if (!title) throw new Error("Native workspace entry requires a visible title");
        await page.getByRole("link").filter({ hasText: title }).first().click();
      }
    },
    async close() { if (page.isClosed()) return; if (native) await native.app.close(); else await context!.close(); },
  };
  return session;
}

export async function openConversion(session: DispatchSession, f: DispatchFixture, issue: DispatchIssue, triage = false) {
  // The summary is authorized description data, so observe that exact read
  // before applying the usual DOM assertion budget to its rendered title.
  const descriptionReady = session.page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && url.pathname === `/api/issues/${issue.id}/collaboration-conversion/materials` && url.searchParams.get("section") === "description" && response.status() === 200;
  });
  if (triage) {
    await session.navigateWorkspace("triage");
    await session.page.getByRole("button").filter({ hasText: issue.title }).first().click();
    await session.page.getByRole("button", { name: "Acceptance options", exact: true }).click();
    await session.page.getByRole("menuitem", { name: "Accept and dispatch as collaboration", exact: true }).click();
  } else {
    await session.openSource(issue.id, issue.title);
    await session.page.getByRole("button", { name: /Issue actions|More actions|Task actions/i }).first().click();
    await session.page.getByRole("menuitem", { name: "Convert and dispatch", exact: true }).click();
  }
  const dialog = session.page.getByRole("dialog", { name: "Dispatch as collaboration", exact: true });
  const description = ConversionMaterialsPageSchema.parse(await (await descriptionReady).json());
  expect(description).toMatchObject({ section: "description", issue_id: issue.id, source_workspace_id: f.workspace.id, items: [{ issue_id: issue.id, title: issue.title }] });
  await expect(dialog.getByRole("heading", { name: issue.title, exact: true })).toBeVisible();
  await expect(dialog.getByText(`${f.workspace.name} · Original author:`, { exact: false })).toBeVisible();
  return dialog;
}

export async function prepareMaterials(dialog: Locator) {
  const [preparation] = await Promise.all([
    dialog.page().waitForResponse(response => response.request().method() === "GET" && /\/collaboration-conversion\/preparations\/[^/]+$/.test(new URL(response.url()).pathname) && response.status() === 200),
    dialog.getByRole("button", { name: "Prepare shared materials", exact: true }).click(),
  ]);
  ConversionPreparationSchema.parse(await preparation.json());
  const confirm = dialog.getByRole("checkbox", { name: "I reviewed and confirm sharing all task materials", exact: true });
  for (let batch = 0; batch < 8; batch++) {
    const next = dialog.getByRole("button", { name: "Prepare next batch", exact: true });
    await expect(confirm.or(next)).toBeVisible();
    if (await confirm.isVisible()) break;
    const [response] = await Promise.all([
      dialog.page().waitForResponse(response => /\/collaboration-conversion\/preparations\/[^/]+\/advance$/.test(new URL(response.url()).pathname) && response.request().method() === "POST"),
      next.click(),
    ]);
    expect(response.status()).toBe(200);
    const result = ConversionResultSchema.parse(await response.json());
    if ("preparation_state" in result && result.preparation_state === "ready") break;
  }
  await expect(confirm).toBeEnabled();
  await expect(confirm).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: "Confirm and dispatch", exact: true })).toBeDisabled();
  await confirm.check();
  await expect(dialog.getByRole("button", { name: "Confirm and dispatch", exact: true })).toBeEnabled();
}

export async function revealDispatchMaterials(dialog: Locator, name: "Historical comments" | "Attachments") {
  const summary = dialog.locator("details > summary").filter({ hasText: name });
  await expect(summary).toBeVisible();
  const section = summary.locator("..");
  if (await section.getAttribute("open") === null) await summary.click();
  await expect(section).toHaveAttribute("open", "");
  return section;
}

export async function captureDispatchDialogLayouts(session: DispatchSession, dialog: Locator, info: TestInfo) {
  const page = session.page;
  const original = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const nativeWindow = session.native ? await session.native.app.browserWindow(page) : null;
  try {
    for (const [name, width, height] of [["wide", 1280, 900], ["narrow", 430, 850]] as const) {
      if (nativeWindow) await nativeWindow.evaluate((window, size) => window.setContentSize(size.width, size.height), { width, height });
      else await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      const settings = dialog.getByRole("region", { name: "Collaboration settings", exact: true });
      const materials = dialog.getByRole("region", { name: "Shared materials", exact: true });
      await expect(settings).toBeVisible(); await expect(materials).toBeVisible();
      await settleParticipantPaint(page);
      const geometry = await dialog.evaluate(element => {
        const box = (node: Element) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
        return { dialog: box(element), settings: box(element.querySelector('[aria-label="Collaboration settings"]')!),
          materials: box(element.querySelector('[aria-label="Shared materials"]')!), viewport: { width: innerWidth, height: innerHeight } };
      });
      expect(geometry.dialog.x).toBeGreaterThanOrEqual(0);
      expect(geometry.dialog.y).toBeGreaterThanOrEqual(0);
      expect(geometry.dialog.right).toBeLessThanOrEqual(width + 1);
      expect(geometry.dialog.bottom).toBeLessThanOrEqual(height + 1);
      if (name === "wide") {
        expect(Math.abs(geometry.settings.y - geometry.materials.y)).toBeLessThan(2);
        expect(geometry.materials.x).toBeGreaterThanOrEqual(geometry.settings.right - 1);
      } else {
        expect(Math.abs(geometry.settings.x - geometry.materials.x)).toBeLessThan(2);
        expect(geometry.materials.y).toBeGreaterThanOrEqual(geometry.settings.bottom - 1);
      }
      const prepare = dialog.getByRole("button", { name: "Prepare shared materials", exact: true });
      await expect(prepare).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport({ ratio: 1 });
      await materials.getByText("Kept private", { exact: true }).scrollIntoViewIfNeeded();
      await expect(prepare).toBeInViewport({ ratio: 1 });
      writeFileSync(info.outputPath(`${session.platform}-split-dialog-${name}-geometry.json`), JSON.stringify(geometry, null, 2));
      await captureDispatch(session, info, `${session.platform}-split-dialog-${name}`);
    }
  } finally {
    if (nativeWindow) { await nativeWindow.evaluate((window, size) => window.setContentSize(size.width, size.height), original); await nativeWindow.dispose(); }
    else await page.setViewportSize(original);
  }
}

export async function confirmConversion(session: DispatchSession, dialog: Locator, f: DispatchFixture, issue: DispatchIssue) {
  const prefix = `/api/issues/${issue.id}/collaboration-conversion`;
  const [response] = await Promise.all([
    session.page.waitForResponse(response => new URL(response.url()).pathname === prefix && response.request().method() === "POST"),
    dialog.getByRole("button", { name: "Confirm and dispatch", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  const receipt = ConversionResultSchema.parse(await response.json());
  expect(receipt).toMatchObject({ outcome: "converted", issue_id: issue.id, actor_user_id: f.actor.id, source_workspace_id: f.workspace.id });
  const key = response.request().headers()["idempotency-key"];
  expect(key).toBeTruthy();
  const replay = ConversionResultSchema.parse(await f.api.requestJSON(prefix, { method: "POST", headers: { "Idempotency-Key": key! }, body: response.request().postDataJSON() }));
  expect(replay).toEqual(receipt);
  expect(ConversionResultSchema.parse(await f.api.requestJSON(`${prefix}/operations/${key}/result`))).toEqual(receipt);
  await expect(dialog.getByRole("heading", { name: "Dispatched as collaboration", exact: true })).toBeVisible();
  const after = await f.issue(issue.id);
  expect(after).toMatchObject({ id: issue.id, number: issue.number }); expect(after.collaboration).toBeTruthy();
  expect(await f.api.countIssueDispatches(issue.id)).toBe(0);
  return { receipt, key, after };
}

export async function captureDispatch(session: DispatchSession, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  expect(await session.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  if (session.native) await nativeScreenshot(session.native.app, session.page, path);
  else await session.page.screenshot({ path, fullPage: false });
  await info.attach(name, { path, contentType: "image/png" });
}

export async function dispatchFailureEvidence(session: DispatchSession, info: TestInfo) {
  if (session.page.isClosed()) return;
  writeFileSync(info.outputPath(`${session.platform}-failure.aria.txt`), await session.page.locator("body").ariaSnapshot());
  await captureDispatch(session, info, `${session.platform}-failure`);
}

export async function downloadDispatchFile(session: DispatchSession, info: TestInfo, name: string, bytes: Buffer) {
  await revealCollaborationDisclosure(session.page, "Attachments");
  const panel = session.page.getByRole("region", { name: "Attachments", exact: true });
  const button = panel.getByRole("button", { name: `Download ${name}`, exact: true });
  const destination = info.outputPath(name);
  if (session.native) {
    await session.native.app.evaluate(({ session: nativeSession }, path) => {
      const receipt: { state: string | null; filename: string | null } = { state: null, filename: null };
      (globalThis as unknown as { dispatchDownload: typeof receipt }).dispatchDownload = receipt;
      nativeSession.defaultSession.once("will-download", (_event, item) => { item.setSavePath(path); item.once("done", (_event, state) => { receipt.state = state; receipt.filename = item.getFilename(); }); });
    }, destination);
    await button.click();
    await expect.poll(() => session.native!.app.evaluate(() => (globalThis as unknown as { dispatchDownload: { state: string; filename: string } }).dispatchDownload)).toEqual({ state: "completed", filename: name });
  } else {
    const [download] = await Promise.all([session.page.waitForEvent("download"), button.click()]);
    expect(download.suggestedFilename()).toBe(name); await download.saveAs(destination);
  }
  expect(readFileSync(destination)).toEqual(bytes);
  await session.page.keyboard.press("Escape");
  await expect(session.page.getByRole("dialog", { name: "Attachments", exact: true })).toBeHidden();
  return { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** The conversion panel announces acceptance responsibility rather than creation feedback. */
export async function selectDispatchRecipient(page: Page, form: Locator, recipient: { id: string; name: string }) {
  await selectCollaborationRecipient(page, form, recipient);
  await expect(form.getByRole("button", { name: "Recipient", exact: true })).toContainText(`Account ID: ${recipient.id}`);
  await expect(form.getByRole("status").filter({ hasText: "The recipient submits the result; you accept it or return it for changes." })).toBeVisible();
}

/** Drive the actual logout/password form so scope cleanup and return recovery run. */
export async function switchDispatchAccount(session: DispatchSession, previous: DispatchActor, next: DispatchActor) {
  await session.page.getByRole("button", { name: previous.name, exact: true }).first().click();
  await session.page.getByRole("menuitem", { name: "Log out", exact: true }).click();
  await expect(session.page.locator("#password-username")).toBeVisible();
  await session.page.locator("#password-username").fill(next.username);
  await session.page.locator("#password-value").fill(next.password);
  const [response] = await Promise.all([
    session.page.waitForResponse(response => new URL(response.url()).pathname === "/auth/login" && response.request().method() === "POST"),
    session.page.locator("#password-form").getByRole("button", { name: "Sign in", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  expect((await response.json()).user.id).toBe(next.id);
  await expect(session.page.locator("#password-username")).toHaveCount(0);
  // Onboarded accounts with no workspaces may land on the optional welcome flow.
  // Account collaboration remains directly reachable without creating a workspace.
  if (session.platform === "web") await session.page.goto(`${process.env.PLAYWRIGHT_BASE_URL}/account`);
  await expect(session.page.getByRole("button", { name: next.name, exact: true, includeHidden: true }).first()).toBeVisible();
}

export async function captureRecoveryLayouts(session: DispatchSession, info: TestInfo) {
  const page = session.page;
  await expect(page.getByRole("heading", { name: /^Historical files /, exact: false })).toBeVisible();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const nativeWindow = session.native ? await session.native.app.browserWindow(page) : null;
  try {
    for (const [name, width, height] of [["wide", viewport.width, viewport.height], ["narrow", 430, 850]] as const) {
      if (nativeWindow) await nativeWindow.evaluate((window, size) => window.setContentSize(size.width, size.height), { width, height });
      else await page.setViewportSize({ width, height });
      await expect(page.getByRole("heading", { name: /^Historical files /, exact: false })).toBeVisible();
      await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
      const recovery = page.getByRole("button", { name: "Check original result", exact: true });
      await expect(recovery).toBeInViewport({ ratio: 1 });
      await recovery.focus(); await expect(recovery).toBeFocused();
      const geometry = await recovery.evaluate(element => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return { viewport: { width: innerWidth, height: innerHeight }, box: { x: box.x, y: box.y, width: box.width, height: box.height }, unobstructed: hit !== null && element.contains(hit) };
      });
      expect(geometry.unobstructed).toBe(true);
      writeFileSync(info.outputPath(`${session.platform}-recovery-${name}-geometry.json`), JSON.stringify(geometry, null, 2));
      await captureDispatch(session, info, `${session.platform}-recovery-${name}`);
    }
  } finally {
    if (nativeWindow) { await nativeWindow.evaluate((window, size) => window.setContentSize(size.width, size.height), viewport); await nativeWindow.dispose(); }
    else await page.setViewportSize(viewport);
  }
}

export async function transferDispatch(session: DispatchSession, id: string, target: DispatchActor) {
  await session.page.reload();
  await expect(session.page.getByRole("region", { name: "Issue actions", exact: true })).toBeVisible();
  let trigger = session.page.getByRole("button", { name: "Transfer", exact: true });
  if (!await trigger.isVisible()) {
    await revealCollaborationDisclosure(session.page, "More actions");
    trigger = session.page.getByRole("menuitem", { name: "Transfer", exact: true });
  }
  await trigger.click();
  const form = session.page.getByRole("form", { name: "Transfer", exact: true });
  await selectHandoffRecipient(session.page, form, { id: target.id, name: target.name });
  await form.getByLabel("Note", { exact: true }).fill("Transfer the same converted task without changing initiation or acceptance.");
  const [response] = await Promise.all([
    session.page.waitForResponse(response => new URL(response.url()).pathname === `${dispatchIssuePath(id)}/handoffs` && response.request().method() === "POST"),
    form.getByRole("button", { name: "Confirm", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  expect(CollaborationOperationSchema.parse(await response.json()).code).toBe("transferred");
  await expect(form).toHaveCount(0);
}

export async function createOtherServerActor() {
  const origin = dispatchOtherOrigin(process.env);
  const username = `dispatch_b_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const password = `Local-${randomUUID()}-9a!`;
  const name = "Dispatch other server";
  const response = await fetch(`${origin}/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password, name }) });
  expect(response.status).toBe(201);
  const actor: { token: string; user: { id: string } } = await response.json();
  for (const [path, method, body] of [["/api/me/onboarding", "PATCH", { questionnaire: { source: ["friends_colleagues"] } }], ["/api/me/onboarding/complete", "POST", {}]] as const) {
    const result = await fetch(`${origin}${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${actor.token}` }, body: JSON.stringify(body) });
    expect(result.status).toBe(200);
  }
  return { origin, name, id: actor.user.id, token: actor.token };
}

export async function pendingDispatchFingerprint(page: Page, requestId: string) {
  const record = await page.evaluate(id => Object.entries(localStorage).find(([key]) => key.startsWith("multica_collaboration_conversion:") && key.endsWith(`:request:${id}`)), requestId);
  expect(record).toBeDefined();
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}
