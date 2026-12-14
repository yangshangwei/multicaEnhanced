import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { CollaborationIssueSchema, CollaborationOperationSchema } from "../packages/core/collaboration/schema";
import { CollaborationNotificationsSchema } from "../packages/core/collaboration/content-schema";
import { CollaborationInformationExchangeSchema } from "../packages/core/collaboration/information-exchange";
import { TestApiClient } from "./fixtures";
import { authenticateCollaborationEditor } from "./fixtures/collaboration-editing";
import { gapWorkflowObservations, selectWorkflowStatus } from "./fixtures/collaboration-human-workflow";
import { notificationGroup, notificationPath, notificationRow, openNotificationTarget } from "./fixtures/collaboration-notifications";
import { openDesktop, nativeScreenshot } from "./fixtures/collaboration-native";

/** Prove the fixture is confined before TestApiClient performs any writes. */
async function verifyEnvironment() {
  const database = process.env.TASK_DATABASE_NAME;
  const configured = process.env.DATABASE_URL;
  const api = process.env.COLLABORATION_E2E_API_URL;
  if (!database || !configured || !api || ["multica", "postgres", "template0", "template1"].includes(database)) {
    throw new Error("Information visibility requires an explicitly owned task database and API");
  }
  const url = new URL(configured);
  expect(["localhost", "127.0.0.1"]).toContain(url.hostname);
  expect(decodeURIComponent(url.pathname.slice(1))).toBe(database);
  expect(new URL(api).origin).toBe(new URL(process.env.NEXT_PUBLIC_API_URL!).origin);
  expect(["localhost", "127.0.0.1"]).toContain(new URL(api).hostname);
  const db = new pg.Client({ connectionString: configured, connectionTimeoutMillis: 5000 });
  try {
    await db.connect();
    expect((await db.query("SELECT current_database() AS database")).rows).toEqual([{ database }]);
  } finally { await db.end(); }
}

const issuePath = (id: string) => `/api/collaboration/issues/${id}`;
const readIssue = async (actor: TestApiClient, id: string) => CollaborationIssueSchema.parse(await actor.requestJSON(issuePath(id)));
const notices = async (actor: TestApiClient) => CollaborationNotificationsSchema.parse(await actor.requestJSON("/api/me/collaboration-notifications?view=all&limit=50"));

async function ask(actor: TestApiClient, id: string, recipientId: string, note: string) {
  const issue = await readIssue(actor, id);
  const options = await actor.requestJSON<{ default_status: string; status_options_version: string }>(`${issuePath(id)}/status-options?action=request_information`);
  const result = CollaborationOperationSchema.parse(await actor.requestJSON(`${issuePath(id)}/handoffs`, {
    method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      ...gapWorkflowObservations(issue), purpose: "information", target_user_id: recipientId, note,
      expected_status: options.default_status, status_options_version: options.status_options_version,
    },
  }));
  expect(result.code).toBe("information_requested");
  const current = await readIssue(actor, id);
  expect(current.current_information_request?.note).toBe(note);
  return current.current_information_request!.id;
}

async function reply(actor: TestApiClient, id: string, note: string) {
  const issue = await readIssue(actor, id);
  const options = await actor.requestJSON<{ default_status: string; status_options_version: string }>(`${issuePath(id)}/status-options?action=return_information`);
  const result = CollaborationOperationSchema.parse(await actor.requestJSON(`${issuePath(id)}/information-returns`, {
    method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      ...gapWorkflowObservations(issue), information_request_id: issue.current_information_request!.id, note,
      expected_status: options.default_status, status_options_version: options.status_options_version,
    },
  }));
  expect(result.code).toBe("information_returned");
}

async function screenshot(page: Page, path: string, native?: Awaited<ReturnType<typeof openDesktop>>, target?: Locator) {
  if (target) await target.evaluate((element) => {
    const container = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]');
    if (!container) throw new Error("Information screenshot requires the actual detail scroll root");
    container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top - 8;
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  if (target) expect(await target.evaluate((element) => {
    const root = element.closest<HTMLElement>('[data-tab-scroll-root="account-detail"]')!;
    const heading = element.querySelector(":scope > button[aria-expanded]")!.getBoundingClientRect();
    return heading.top >= root.getBoundingClientRect().top && heading.bottom <= innerHeight;
  })).toBe(true);
  if (native) await nativeScreenshot(native.app, page, path);
  else await page.screenshot({ path, fullPage: false });
}

for (const platform of ["Web", "Desktop"] as const) {
test(`${platform} information exchanges stay visible and notifications open their exact round`, async ({ page: webPage, browser }, info) => {
  test.setTimeout(180_000);
  test.skip(!process.env.COLLABORATION_E2E_API_URL || !process.env.TASK_DATABASE_NAME || platform === "Desktop" && !process.env.COLLABORATION_ELECTRON_RENDERER_URL,
    "Requires the owned API/database, production Web and native renderer for Desktop");
  await verifyEnvironment();
  const suffix = randomUUID().slice(0, 8);
  const owner = new TestApiClient();
  const developer = new TestApiClient();
  await owner.login(`information-owner-${suffix}@example.invalid`, "11052");
  await developer.login(`information-developer-${suffix}@example.invalid`, "yanfa1");
  const workspace = await owner.ensureWorkspace("Information visibility", `information-${suffix}`);
  await owner.markUserOnboarded();
  await developer.markUserOnboarded();
  const ownerId = (await owner.requestJSON<{ id: string }>("/api/me")).id;
  const developerId = (await developer.requestJSON<{ id: string }>("/api/me")).id;
  const issue = CollaborationIssueSchema.parse(await owner.requestJSON("/api/collaboration/issues", {
    method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      source_workspace_id: workspace.id, handler_user_id: developerId, title: `增加登录的二次验证 ${suffix}`,
      description: "增加登录的二次验证。开发过程中如有疑问，请发起补充信息请求。", attachment_ids: [],
    },
  }));
  const question = "二次验证码是支持数字、数字和字母，还是图片？有没有具体要求？";
  const answer = "只需要支持数字就可以了。";
  const firstRequest = await ask(developer, issue.id, ownerId, question);
  const recipientContext = await browser.newContext();
  const nativeProfile = platform === "Desktop" ? mkdtempSync(join(tmpdir(), "information-visibility-native-")) : null;
  const nativeRecipientProfile = platform === "Desktop" ? mkdtempSync(join(tmpdir(), "information-recipient-native-")) : null;
  let native: Awaited<ReturnType<typeof openDesktop>> | undefined;
  let nativeRecipient: Awaited<ReturnType<typeof openDesktop>> | undefined;
  if (nativeProfile && nativeRecipientProfile) {
    native = await openDesktop(nativeProfile, { token: developer.getToken()! });
    nativeRecipient = await openDesktop(nativeRecipientProfile, { token: owner.getToken()! });
  }
  const page = native?.page ?? webPage;
  const recipientPage = nativeRecipient?.page ?? await recipientContext.newPage();
  const navigate = async (target: Page, path: string, desktop?: Awaited<ReturnType<typeof openDesktop>>) => {
    if (desktop) await target.evaluate((value) => window.dispatchEvent(new CustomEvent("multica:navigate", { detail: { path: value } })), path);
    else await target.goto(path);
  };
  const currentPath = () => native ? page.evaluate(() => JSON.parse(localStorage.getItem("multica_tabs") ?? "null")?.state?.accountGroup?.tabs[0]?.url ?? "")
    : Promise.resolve(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  recipientPage.on("pageerror", (error) => errors.push(error.message));
  const taskUrl = `/account?view=participating&issue=${issue.id}`;
  try {
    if (nativeRecipient) {
      await nativeRecipient.start();
      await expect(recipientPage.getByRole("navigation", { name: "Application navigation", exact: true })).toBeVisible();
    } else await authenticateCollaborationEditor(recipientPage, owner.getToken()!);
    await navigate(recipientPage, taskUrl, nativeRecipient);
    const pending = recipientPage.locator(`section[data-information-thread="${firstRequest}"]`);
    const returnAction = recipientPage.getByRole("region", { name: "Issue actions", exact: true }).getByRole("button", { name: "Submit information", exact: true });
    await expect(pending).toContainText(question);
    await expect(returnAction).toBeVisible();
    await screenshot(recipientPage, info.outputPath("recipient-question.png"), nativeRecipient);
    const statusResponse = recipientPage.waitForResponse((response) => new URL(response.url()).pathname === `${issuePath(issue.id)}/status-options`
      && new URL(response.url()).searchParams.get("action") === "return_information");
    await returnAction.click();
    const status = await (await statusResponse).json() as { default_status: string; options: { key: string; name: string }[] };
    const form = recipientPage.getByRole("form", { name: "Submit information", exact: true });
    await form.getByLabel("Note", { exact: true }).fill(answer);
    if (await form.getByRole("combobox").count()) await selectWorkflowStatus(recipientPage, form, status.default_status, status.options);
    const returned = recipientPage.waitForResponse((response) => new URL(response.url()).pathname === `${issuePath(issue.id)}/information-returns` && response.request().method() === "POST");
    await form.getByRole("button", { name: "Submit information", exact: true }).click();
    expect((await returned).status()).toBe(200);
    await expect(form).toHaveCount(0);

    if (native) {
      await native.start();
      await expect(page.getByRole("navigation", { name: "Application navigation", exact: true })).toBeVisible();
    } else {
      await page.addInitScript((token) => {
        localStorage.setItem("multica_token", token);
        if (!localStorage.getItem("multica-locale")) localStorage.setItem("multica-locale", "en");
        localStorage.setItem("multica:chat:isOpen", "false");
      }, developer.getToken()!);
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
    await navigate(page, taskUrl, native);
    const panel = page.locator(`section[data-information-thread="${firstRequest}"]`);
    await expect(panel).toContainText(question);
    await expect(panel).toContainText(answer);
    await expect(panel).toContainText("11052");
    await expect(page.getByRole("region", { name: "Issue actions", exact: true }).getByRole("button", { name: "Request information", exact: true })).toBeVisible();
    await screenshot(page, info.outputPath("requester-paired-reply.png"), native);
    const firstNotice = (await notices(developer)).items.find((item) => item.issue_id === issue.id && item.kind === "information_returned")!;
    expect(firstNotice.information_preview).toBe(answer);
    expect(firstNotice.information_handoff_id).toBeTruthy();
    const firstReturn = firstNotice.information_handoff_id!;
    const requestExchange = CollaborationInformationExchangeSchema.parse(await developer.requestJSON(`${issuePath(issue.id)}/information-exchange?handoff_id=${firstRequest}`));
    expect(requestExchange.response?.handoff_id).toBe(firstReturn);

    const secondQuestion = "验证码需要几位数字？";
    const secondAnswer = "使用 6 位数字验证码。";
    const secondRequest = await ask(developer, issue.id, ownerId, secondQuestion);
    await reply(owner, issue.id, secondAnswer);
    await page.reload();
    const secondPanel = page.locator(`section[data-information-thread="${secondRequest}"]`);
    await expect(secondPanel).toContainText(secondQuestion);
    await expect(secondPanel).toContainText(secondAnswer);
    await expect(secondPanel).not.toContainText(answer);
    const secondNotice = (await notices(developer)).items.find((item) => item.issue_id === issue.id && item.kind === "information_returned" && item.id !== firstNotice.id)!;
    const notificationWrites: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/me/collaboration-notifications/")) notificationWrites.push(request.url());
    });
    await navigate(page, notificationPath("all"), native);
    const group = notificationGroup(page, firstNotice.id);
    await expect(group).toHaveAttribute("data-notification-id", secondNotice.id);
    await expect(group).toContainText(secondAnswer);
    const firstPath = notificationPath("all", firstNotice.id, issue.id, `#information-${firstReturn}`);
    await openNotificationTarget(page, firstNotice.id, firstPath);
    const oldPanel = page.locator(`section[data-information-thread="${firstRequest}"]`);
    await expect(oldPanel.locator(`[id="information-${firstReturn}"]`)).toContainText(answer);
    await expect(oldPanel).toContainText(question);
    await expect(oldPanel).toContainText(answer);
    await expect(oldPanel).not.toContainText(secondAnswer);
    await expect(oldPanel).toBeFocused();
    await expect.poll(currentPath).toContain(`#information-${firstReturn}`);
    const draft = page.locator("#discussion textarea").first();
    await draft.fill("Retain this unsent discussion while reviewing both rounds.");
    await group.getByRole("link", { name: issue.title, exact: true }).click();
    await expect(notificationRow(page, secondNotice.id)).toHaveAttribute("data-selected", "true");
    await expect.poll(currentPath).toContain(`#information-${secondNotice.information_handoff_id}`);
    await expect(secondPanel).toContainText(secondAnswer);
    await expect(draft).toHaveValue("Retain this unsent discussion while reviewing both rounds.");
    const position = new URL(await currentPath(), "https://notification.invalid").searchParams.get("window");
    expect(position).toBeTruthy();
    await openNotificationTarget(page, firstNotice.id, notificationPath("all", firstNotice.id, issue.id, `#information-${firstReturn}`, position!));
    await expect(oldPanel).toBeFocused();
    expect(notificationWrites).toEqual([]);
    expect((await notices(developer)).items.find((item) => item.id === firstNotice.id)?.read_at).toBeNull();
    await screenshot(page, info.outputPath("notification-exact-earlier-reply.png"), native);
    await page.evaluate(() => {
      localStorage.setItem("multica-locale", "zh-Hans");
      document.cookie = "multica-locale=zh-Hans; path=/; SameSite=Lax";
    });
    await page.reload();
    await expect(oldPanel.getByText("已提交补充", { exact: true })).toBeVisible();
    await expect(oldPanel).toContainText(question);
    await expect(oldPanel).toContainText(answer);
    await screenshot(page, info.outputPath("notification-chinese.png"), native, oldPanel);
    if (native) {
      const window = await native.app.browserWindow(page);
      await window.evaluate((target) => { target.webContents.setZoomFactor(2); target.setContentSize(780, 1000); });
      await window.dispose();
    } else await page.setViewportSize({ width: 390, height: 900 });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(390);
    await expect(oldPanel).toContainText(answer);
    await expect(oldPanel).toContainText(question);
    await screenshot(page, info.outputPath("notification-narrow.png"), native, oldPanel);
    expect(errors).toEqual([]);
    await info.attach("exchange-identities", { body: JSON.stringify({ issue: issue.id, firstRequest, firstReturn, secondRequest, secondReturn: secondNotice.information_handoff_id,
      notificationWrites: notificationWrites.length, errors, workspace: workspace.id }, null, 2), contentType: "application/json" });
  } finally {
    await recipientContext.close();
    await native?.app.close();
    await nativeRecipient?.app.close();
    if (nativeProfile) rmSync(nativeProfile, { recursive: true, force: true });
    if (nativeRecipientProfile) rmSync(nativeRecipientProfile, { recursive: true, force: true });
  }
});
}
