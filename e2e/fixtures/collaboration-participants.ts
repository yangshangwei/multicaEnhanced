import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { expect, type Browser, type BrowserContext, type Page, type Locator } from "@playwright/test";
import pg from "pg";
import type { CollaborationIssue, CollaborationOperation } from "@multica/core/collaboration";
import { TestApiClient } from "../fixtures";
import { offlineHandoffEnvironment } from "./collaboration-offline-handoff";
import { gapWorkflowObservations } from "./collaboration-human-workflow";

interface Account { id: string; username: string; password: string; name: string }
interface Retained {
  api: string; database: string; accounts: Account[];
  workspace?: { id: string; slug: string; name: string };
  roster?: { id: string; title: string };
  sessions?: Record<string, Awaited<ReturnType<BrowserContext["storageState"]>>>;
}
const authenticatedClients = new Map<string, { client: TestApiClient; userId: string }>();
export type ParticipantsFixture = Awaited<ReturnType<typeof participantsFixture>>;
export type Locale = "en" | "zh-Hans";
export const issuePath = (id: string) => `/api/collaboration/issues/${id}`;
export function participantsDirectory() {
  const dir = process.env.PARTICIPANTS_CONTEXT_DIR;
  if (!dir || !isAbsolute(dir)) throw new Error("PARTICIPANTS_CONTEXT_DIR must be an absolute task-private directory");
  return dir;
}
function save(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); chmodSync(path, 0o600);
}
async function authenticatedClient(apiUrl: string, database: string, account: Account) {
  const key = `${apiUrl}:${database}:${account.username}`;
  const retained = authenticatedClients.get(key);
  if (retained) {
    expect(retained.userId).toBe(account.id);
    return retained.client;
  }
  const client = new TestApiClient();
  const user = await client.loginPassword(account.username, account.password);
  expect(user.id).toBe(account.id);
  authenticatedClients.set(key, { client, userId: user.id });
  return client;
}
export async function participantsFixture() {
  const { apiUrl } = offlineHandoffEnvironment();
  const database = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  expect(database).toBe(process.env.TASK_DATABASE_NAME);
  const directory = participantsDirectory(); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, "participants.private.json");
  const saved: Retained = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { api: apiUrl, database, accounts: [] };
  expect(saved.api).toBe(apiUrl); expect(saved.database).toBe(database);
  for (let index = saved.accounts.length; index < 20; index += 1) {
    const client = new TestApiClient();
    const username = `pa${index}${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const password = `Participants-${randomUUID()}!`;
    const name = index === 0 ? "方案 A · Initiator" : index === 1 ? "来源成员 · Source member" : index === 2 ? "很长的协作参与者姓名 · External reviewer with a deliberately long bilingual display name" : index === 3 || index === 4 ? "同名参与者 · Same name" : index === 19 ? "账号不可用 · Unavailable account" : `参与者 ${String(index).padStart(2, "0")} · Collaborator`;
    const user = await client.registerPassword(username, password, name);
    await client.requestJSON("/api/me/onboarding/complete", { method: "POST", body: {} });
    saved.accounts.push({ id: user.id, username, password, name });
    save(file, saved);
  }
  const owner = saved.accounts[0]!;
  const client = await authenticatedClient(apiUrl, database, owner);
  if (!saved.workspace) { saved.workspace = await client.ensureWorkspace("Participants A acceptance", `participants-${owner.username}`); save(file, saved); }
  const member = saved.accounts[1]!;
  const memberClient = await authenticatedClient(apiUrl, database, member);
  if (!(await memberClient.getWorkspaces()).some(workspace => workspace.id === saved.workspace!.id)) {
    const link = await client.requestJSON<{ code: string }>(`/api/workspaces/${saved.workspace.id}/share-links`, { method: "POST", body: { role: "member", expires_in: 1, max_uses: 1 } });
    await memberClient.requestJSON("/api/share-links/join", { method: "POST", body: { code: link.code } });
  }
  if (!saved.roster) {
    const issue = await client.requestJSON<CollaborationIssue>("/api/collaboration/issues", { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      source_workspace_id: saved.workspace.id, handler_user_id: owner.id, title: "参与者方案 A · 20 人真实名单 / Real participant roster", description: "验证页头人员名单、独立滚动和原工作流。The requirements stay in place when the roster opens.", attachment_ids: [],
    } }); saved.roster = { id: issue.id, title: issue.title }; save(file, saved);
  }
  const roster = await client.requestJSON<{ participants: { user_id: string }[] }>(`${issuePath(saved.roster.id)}/participants`);
  for (const target of saved.accounts.slice(1)) {
    if (roster.participants.some(row => row.user_id === target.id)) continue;
    const current = await client.requestJSON<CollaborationIssue>(issuePath(saved.roster.id));
    expect(await client.requestJSON<CollaborationOperation>(`${issuePath(current.id)}/participants`, { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: { ...gapWorkflowObservations(current), target_user_id: target.id } })).toMatchObject({ code: "participant_added" });
  }
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  try {
    expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(database);
    expect((await db.query('UPDATE "user" SET disabled_at=now(), disabled_reason=$2 WHERE id=$1', [saved.accounts[19]!.id, "participants-a synthetic fixture"])).rowCount).toBe(1);
  } finally { await db.end(); }
  const authoritative = await client.requestJSON<{ participants: { user_id: string; name: string; account_active: boolean; external: boolean }[] }>(`${issuePath(saved.roster.id)}/participants`);
  expect(authoritative.participants).toHaveLength(20);
  expect(new Set(authoritative.participants.map(row => row.user_id)).size).toBe(20);
  expect(authoritative.participants.filter(row => row.name === saved.accounts[3]!.name)).toHaveLength(2);
  expect(authoritative.participants.find(row => row.user_id === saved.accounts[19]!.id)?.account_active).toBe(false);
  expect(authoritative.participants.find(row => row.user_id === member.id)?.external).toBe(false);
  return { apiUrl, client, memberClient, owner, accounts: saved.accounts, workspace: saved.workspace, roster: saved.roster, retained: saved, save: () => save(file, saved) };
}
export async function createParticipantIssue(fixture: ParticipantsFixture, label: string, targets: number[] = [1, 2], handlerIndex = 0) {
  const issue = await fixture.client.requestJSON<CollaborationIssue>("/api/collaboration/issues", { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
    source_workspace_id: fixture.workspace.id, handler_user_id: fixture.accounts[handlerIndex]!.id, title: `Participants A ${label} ${randomUUID().slice(0, 8)}`, description: "Real workflow acceptance with a retained original request.", attachment_ids: [],
  } });
  for (const index of targets.filter(index => index !== handlerIndex && index !== 0)) {
    const current = await fixture.client.requestJSON<CollaborationIssue>(issuePath(issue.id));
    await fixture.client.requestJSON(`${issuePath(issue.id)}/participants`, { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: { ...gapWorkflowObservations(current), target_user_id: fixture.accounts[index]!.id } });
  }
  return issue;
}
export async function participantPage(browser: Browser, fixture: ParticipantsFixture, options: { width?: number; locale?: Locale; theme?: "light" | "dark"; actor?: number } = {}) {
  const { width = 1360, locale = "en", theme = "light", actor = 0 } = options;
  const account = fixture.accounts[actor]!;
  const state = fixture.retained.sessions?.[account.id];
  const context = await browser.newContext({ ...(state ? { storageState: state } : {}), viewport: { width, height: width === 320 ? 720 : width === 390 ? 844 : 900 }, hasTouch: width < 768, isMobile: width < 768 });
  await context.addInitScript(({ locale, theme }) => { localStorage.setItem("multica-locale", locale); localStorage.setItem("theme", theme); localStorage.setItem("multica:chat:isOpen", "false"); }, { locale, theme });
  await context.addCookies([{ name: "multica-locale", value: locale, url: process.env.PLAYWRIGHT_BASE_URL! }]);
  const page = await context.newPage();
  if (!state) {
    expect((await page.request.post(`${fixture.apiUrl}/auth/login`, { data: { username: account.username, password: account.password } })).status()).toBe(200);
    fixture.retained.sessions ??= {}; fixture.retained.sessions[account.id] = await context.storageState(); fixture.save();
  }
  return { page, context };
}
export async function showParticipantIssue(page: Page, issue: { id: string; title: string }) {
  const [response] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === issuePath(issue.id) && response.status() === 200),
    page.goto(`${process.env.PLAYWRIGHT_BASE_URL}/account?view=participating&issue=${issue.id}`),
  ]);
  expect(response.status()).toBe(200);
  await expect(page.getByRole("heading", { name: issue.title, exact: true })).toBeVisible();
}
export const participantCopy = (locale: Locale = "en") => JSON.parse(readFileSync(new URL(`../../packages/views/locales/${locale}/collaboration.json`, import.meta.url), "utf8"));
export async function openParticipants(page: Page, locale: Locale = "en") {
  const copy = participantCopy(locale); const trigger = page.getByRole("button", { name: copy.participants.title, exact: true });
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  const list = page.getByRole("list", { name: copy.participants.title, exact: true });
  await expect(list).toBeVisible(); return { trigger, list };
}
export async function selectParticipantRemoval(page: Page, target: { id: string; name: string }, locale: Locale = "en", input: "pointer" | "keyboard" | "touch" = "pointer") {
  const copy = participantCopy(locale); const { trigger, list } = await openParticipants(page, locale);
  const menuTrigger = list.locator(`[data-participant-id="${target.id}"]`).getByRole("button", { name: copy.participants.actions.replace("{{name}}", target.name), exact: true });
  await expect(menuTrigger).toBeEnabled();
  await settleParticipantPaint(page);
  if (input === "keyboard") { await menuTrigger.focus(); await page.keyboard.press("Enter"); }
  else if (input === "touch") await menuTrigger.tap();
  else await menuTrigger.click();
  const removalItem = page.getByRole("menuitem", { name: copy.participants.remove.replace("{{name}}", target.name), exact: true });
  await expect(removalItem).toBeVisible();
  const destructiveContrast = await participantContrast(removalItem);
  if (input === "keyboard") { await expect(removalItem).toBeFocused(); await page.keyboard.press("Enter"); }
  else if (input === "touch") await removalItem.tap();
  else await removalItem.click();
  const dialog = page.getByRole("alertdialog", { name: copy.participants.removeTitle.replace("{{name}}", target.name), exact: true });
  await expect(dialog).toBeVisible(); await expect(dialog.getByRole("button", { name: copy.participants.cancel, exact: true })).toBeFocused();
  return { trigger, dialog, destructiveContrast };
}
export async function settleParticipantPaint(page: Page) {
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getTiming().iterations)).map(animation => animation.finished.catch(() => undefined))); await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
}
export async function participantGeometry(page: Page, popup: Locator) {
  return popup.evaluate(element => {
    const box = element.getBoundingClientRect(); const list = element.querySelector<HTMLElement>("[data-participants-scroll]")!;
    return { viewport: { width: innerWidth, height: innerHeight }, popup: { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }, documentOverflow: document.documentElement.scrollWidth > innerWidth + 1, popupOverflow: element.scrollWidth > element.clientWidth + 1, scroll: { client: list.clientHeight, height: list.scrollHeight }, buttons: [...element.querySelectorAll("button")].filter(button => button.getBoundingClientRect().height > 0).map(button => ({ name: button.getAttribute("aria-label") || button.textContent, width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height })), motion: { reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, animation: getComputedStyle(element).animationName, duration: getComputedStyle(element).animationDuration, transition: getComputedStyle(element).transitionDuration } };
  });
}

/** Convert actual browser CSS colors (including oklch) before contrast math. */
export async function participantContrast(target: Locator) {
  return target.evaluate(element => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    const rgba = (color: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data]; };
    const compose = (foreground: number[], background: number[]) => foreground.slice(0, 3).map((channel, index) => channel * foreground[3]! / 255 + background[index]! * (1 - foreground[3]! / 255));
    const ancestors: Element[] = []; for (let parent: Element | null = element; parent; parent = parent.parentElement) ancestors.unshift(parent);
    let background = [255, 255, 255]; for (const parent of ancestors) background = compose(rgba(getComputedStyle(parent).backgroundColor), background);
    const style = getComputedStyle(element); const foreground = compose(rgba(style.color), background);
    const luminance = (color: number[]) => color.map(channel => { const value = channel / 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index]!, 0);
    const contrast = (color: number[]) => { const a = luminance(color), b = luminance(background); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); };
    const ring = style.getPropertyValue("--ring").trim();
    const paintedRing = style.getPropertyValue("--tw-ring-color").trim();
    return { color: style.color, background, ratio: contrast(foreground), ring, ringTokenRatio: ring ? contrast(compose(rgba(ring), background)) : null, paintedRing, paintedRingRatio: paintedRing ? contrast(compose(rgba(paintedRing), background)) : null, border: { color: style.borderTopColor, width: style.borderTopWidth, style: style.borderTopStyle, ratio: contrast(compose(rgba(style.borderTopColor), background)) }, outline: { color: style.outlineColor, width: style.outlineWidth, style: style.outlineStyle }, boxShadow: style.boxShadow };
  });
}
