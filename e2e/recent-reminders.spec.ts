import { expect, test, type Page } from "@playwright/test";
import { ChatSessionSchema, InboxItemListSchema } from "../packages/core/api/schemas";
import type { IssueReminder } from "../packages/core/types";
import { TestApiClient } from "./fixtures";
import { isolatedServicesMissing, loginLegacyOwner, openLegacySession, sql } from "./fixtures/lane-guards";

test.use({ locale: "en-US", timezoneId: "UTC", viewport: { width: 1440, height: 1000 }, trace: "retain-on-failure", screenshot: "only-on-failure" });
test.setTimeout(120_000);

async function setup(page: Page, baseURL: string | undefined) {
  const missing = isolatedServicesMissing();
  if (missing) throw new Error(missing);
  const database = process.env.TASK_DATABASE_NAME;
  if (!database || decodeURIComponent(new URL(process.env.DATABASE_URL!).pathname.slice(1)) !== database) {
    throw new Error("Reminder acceptance requires an explicitly matching isolated task database");
  }
  const [identity] = await sql<{ database: string }>("SELECT current_database() AS database");
  expect(identity?.database).toBe(database);
  if (!baseURL) throw new Error("Reminder acceptance requires the owned production Web origin");
  const actor = await loginLegacyOwner("recent-reminders", "Reminder acceptance owner");
  await openLegacySession(page, baseURL, actor.token);
  return actor;
}

function writeResponse(page: Page, path: string, method: string) {
  return page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === method);
}

const picker = (page: Page) => page.locator('[data-slot="popover-content"]').filter({ has: page.getByLabel("Reminder date and time", { exact: true }) });
const chatRow = (page: Page, sessionId: string) => page.locator(`[data-chat-session-row="${sessionId}"]`);
const reminders = async (api: TestApiClient) => (await api.requestJSON<{ reminders: IssueReminder[] }>("/api/issues/reminders")).reminders;
const chatSession = async (api: TestApiClient, sessionId: string) => ChatSessionSchema.parse(await api.requestJSON(`/api/chat/sessions/${sessionId}`));

async function customTime(page: Page, noteLabel: string, note: string, hours: number) {
  await page.getByLabel(noteLabel, { exact: true }).fill(note);
  await page.getByRole("button", { name: "Choose date and time...", exact: true }).click();
  const time = new Date(Math.ceil((Date.now() + hours * 3_600_000) / 60_000) * 60_000);
  await picker(page).getByLabel("Reminder date and time", { exact: true }).fill(time.toISOString().slice(0, 16));
  return time.toISOString();
}

async function createConversation(api: TestApiClient) {
  const runtime = await api.seedProjectRuntime();
  const agent = await api.requestJSON<{ id: string }>("/api/agents", {
    method: "POST", body: { name: "Reminder test agent", runtime_id: runtime.id, visibility: "workspace" },
  });
  return ChatSessionSchema.parse(await api.requestJSON("/api/chat/sessions", {
    method: "POST", body: { agent_id: agent.id, title: "Conversation to revisit" },
  }));
}

async function conversationAction(page: Page, sessionId: string, action: string) {
  await chatRow(page, sessionId).click();
  await page.getByRole("button", { name: "Conversation actions", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

async function saveChatTime(page: Page, sessionId: string, button: string) {
  const saved = writeResponse(page, `/api/chat/sessions/${sessionId}/snooze`, "POST");
  await picker(page).getByRole("button", { name: button, exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  return ChatSessionSchema.parse(await response.json());
}

async function saveIssueTime(page: Page, issueId: string, button: string) {
  const saved = writeResponse(page, `/api/issues/${issueId}/reminder`, "PUT");
  await picker(page).getByRole("button", { name: button, exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  return response.json() as Promise<IssueReminder>;
}

async function openSnoozedConversation(page: Page, sessionId: string) {
  await page.getByRole("button", { name: /^Snoozed\s*1$/ }).click();
  await expect(chatRow(page, sessionId)).toBeVisible();
}

test("chat snooze persists its note, survives reload, changes time and returns through Remind now", async ({ page, baseURL }, info) => {
  const actor = await setup(page, baseURL);
  try {
    const session = await createConversation(actor.api);
    await page.goto(`/${actor.workspace.slug}/chat`);
    await conversationAction(page, session.id, "Snooze...");
    const firstTime = await customTime(page, "Snooze note (optional)", "Revisit the original conversation", 2);
    const first = await saveChatTime(page, session.id, "Snooze");
    expect(Date.parse(first.snoozed_until!)).toBe(Date.parse(firstTime));
    expect(first.snooze_note).toBe("Revisit the original conversation");
    await expect(chatRow(page, session.id)).toHaveCount(0);
    await page.reload();
    await openSnoozedConversation(page, session.id);
    await expect(chatRow(page, session.id)).toContainText(first.snooze_note!);
    expect(await chatSession(actor.api, session.id)).toMatchObject({ snoozed_until: first.snoozed_until, snooze_note: first.snooze_note });

    await conversationAction(page, session.id, "Change time...");
    await expect(page.getByLabel("Snooze note (optional)", { exact: true })).toHaveValue(first.snooze_note!);
    const nextTime = await customTime(page, "Snooze note (optional)", "Updated conversation reminder", 4);
    const changed = await saveChatTime(page, session.id, "Save time");
    expect(Date.parse(changed.snoozed_until!)).toBe(Date.parse(nextTime));
    expect(changed.snooze_note).toBe("Updated conversation reminder");
    await page.reload();
    await openSnoozedConversation(page, session.id);
    await expect(chatRow(page, session.id)).toContainText(changed.snooze_note!);
    const restored = writeResponse(page, `/api/chat/sessions/${session.id}/unsnooze`, "POST");
    await conversationAction(page, session.id, "Remind now");
    expect((await restored).status()).toBe(200);
    await expect.poll(async () => (await chatSession(actor.api, session.id)).snoozed_until ?? null).toBeNull();
    await page.reload();
    await expect(chatRow(page, session.id)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Snoozed\s*1$/ })).toHaveCount(0);
    await info.attach("chat-reminder-persistence", { body: JSON.stringify({ first, changed, restored: await chatSession(actor.api, session.id) }), contentType: "application/json" });
  } finally {
    await actor.api.deleteFeatureWorkspace(actor.workspace.id);
  }
});

test("personal issue reminder persists its note, survives reload, changes time and clears", async ({ page, baseURL }, info) => {
  const actor = await setup(page, baseURL);
  try {
    const issue = await actor.api.createIssue("Review the delivery tomorrow", { status: "todo" });
    await page.goto(`/${actor.workspace.slug}/issues/${issue.id}`);
    const reminderButton = page.getByTestId("issue-floating-reminder-button");
    await reminderButton.click();
    const originalNote = "Check the reviewed revision";
    const firstTime = await customTime(page, "Reminder note (optional)", originalNote, 2);
    const first = await saveIssueTime(page, issue.id, "Set reminder");
    expect(Date.parse(first.remind_at)).toBe(Date.parse(firstTime));
    expect(first).toMatchObject({ issue_id: issue.id, note: originalNote, user_id: actor.userId });
    expect((await reminders(actor.api)).filter((item) => item.issue_id === issue.id)).toHaveLength(1);
    await page.reload();
    await expect(reminderButton).toHaveAttribute("title", originalNote);
    await reminderButton.click();
    await expect(page.getByLabel("Reminder note (optional)", { exact: true })).toHaveValue(originalNote);
    const nextTime = await customTime(page, "Reminder note (optional)", "Check the updated delivery", 4);
    const changed = await saveIssueTime(page, issue.id, "Update reminder");
    expect(changed.id).toBe(first.id);
    expect(Date.parse(changed.remind_at)).toBe(Date.parse(nextTime));
    await page.reload();
    await expect(reminderButton).toHaveAttribute("title", "Check the updated delivery");
    await reminderButton.click();
    const cleared = writeResponse(page, `/api/issues/${issue.id}/reminder`, "DELETE");
    await page.locator('[data-slot="popover-content"]').filter({ has: page.getByLabel("Reminder note (optional)", { exact: true }) }).getByRole("button", { name: "Clear reminder", exact: true }).click();
    expect((await cleared).status()).toBe(204);
    await expect.poll(async () => (await reminders(actor.api)).filter((item) => item.issue_id === issue.id)).toEqual([]);
    await page.reload();
    await expect(reminderButton).toContainText("Remind");
    await expect(reminderButton).not.toHaveAttribute("title", "Check the updated delivery");
    await info.attach("issue-reminder-persistence", { body: JSON.stringify({ first, changed, remaining: await reminders(actor.api) }), contentType: "application/json" });
  } finally {
    await actor.api.deleteFeatureWorkspace(actor.workspace.id);
  }
});

test("real reminder workers surface a due chat and one unread issue notification", async ({ page, baseURL }, info) => {
  const actor = await setup(page, baseURL);
  try {
    const issue = await actor.api.createIssue("Scheduled delivery follow-up", { status: "todo" });
    const session = await createConversation(actor.api);
    await page.goto(`/${actor.workspace.slug}/issues/${issue.id}`);
    await page.getByTestId("issue-floating-reminder-button").click();
    await customTime(page, "Reminder note (optional)", "Due delivery note", 2);
    const reminder = await saveIssueTime(page, issue.id, "Set reminder");
    await page.goto(`/${actor.workspace.slug}/chat`);
    await conversationAction(page, session.id, "Snooze...");
    await customTime(page, "Snooze note (optional)", "Due conversation note", 2);
    await saveChatTime(page, session.id, "Snooze");
    await sql("UPDATE issue_reminder SET remind_at = now() - interval '1 second' WHERE id = $1 AND workspace_id = $2 AND user_id = $3", [reminder.id, actor.workspace.id, actor.userId]);
    await sql("UPDATE chat_session SET snoozed_until = now() - interval '1 second' WHERE id = $1 AND workspace_id = $2 AND creator_id = $3", [session.id, actor.workspace.id, actor.userId]);
    await info.attach("due-clock-fixture", { body: JSON.stringify({ technique: "Advance only the two test-owned database deadlines; production 15-second workers remain unchanged", issueId: issue.id, sessionId: session.id, reminderId: reminder.id }), contentType: "application/json" });
    await expect.poll(async () => (await chatSession(actor.api, session.id)).snoozed_until ?? null, { timeout: 30_000 }).toBeNull();
    expect((await chatSession(actor.api, session.id)).reminded_at).toBeTruthy();
    await expect(chatRow(page, session.id)).toBeVisible({ timeout: 30_000 });
    await expect(chatRow(page, session.id)).toContainText("Snoozed reminder");
    const dueNotices = async () => InboxItemListSchema.parse(await actor.api.requestJSON("/api/inbox")).filter((notice) => notice.issue_id === issue.id && notice.type === "issue_reminder");
    await expect.poll(async () => (await dueNotices()).length, { timeout: 30_000 }).toBe(1);
    const notices = await dueNotices();
    expect(notices[0]).toMatchObject({ read: false, body: "Due delivery note" });
    expect((await reminders(actor.api)).find((item) => item.id === reminder.id)?.reminded_at).toBeTruthy();
    await page.goto(`/${actor.workspace.slug}/inbox`);
    await expect(page.getByRole("listitem").filter({ has: page.getByRole("button", { name: issue.title, exact: true }) })).toBeVisible();
    await info.attach("due-reminder-results", { body: JSON.stringify({ conversation: await chatSession(actor.api, session.id), notifications: notices }), contentType: "application/json" });
  } finally {
    await actor.api.deleteFeatureWorkspace(actor.workspace.id);
  }
});
