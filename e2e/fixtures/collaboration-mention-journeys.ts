import { commentMenuItem } from "./collaboration-comment-menu";
import { revealCollaborationMentions } from "./collaboration-disclosures";
import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import type { CollaborationActivity, CollaborationCommentInput, CollaborationCommentReceipt, CollaborationComments,
  CollaborationIssue, CollaborationNotification, CollaborationParticipants, CollaborationWorkbench } from "@multica/core/collaboration";
import { TestApiClient } from "../fixtures";
import { revealCollaborationEditingAction } from "./collaboration-editing";
import { collaborationMessagesTab, openCollaborationNotifications, notificationPath } from "./collaboration-notifications";
import { gapWorkflowObservations } from "./collaboration-human-workflow";

interface NotificationsPage { items: CollaborationNotification[]; next_cursor: string | null }
export interface MentionJourneyAdapter {
  navigate(page: Page, path: string): Promise<void>;
  capture?(stage: string, page: Page, focus: Locator): Promise<void>;
}
export const mentionEnvironmentReady = () => Boolean(process.env.COLLABORATION_E2E_API_URL && process.env.DATABASE_URL && process.env.NEXT_PUBLIC_API_URL);
const issuePath = (fixture: { issueId: string }) => `/api/collaboration/issues/${fixture.issueId}`;
export const mentionAccountPath = (fixture: { issueId: string }, view: "current" | "participating" = "participating") => `/account?view=${view}&issue=${fixture.issueId}`;
const personMention = (id: string, name: string) => `[@${name}](mention://member/${id})`;

export async function seedCollaborationMentionJourney() {
  const apiUrl = process.env.COLLABORATION_E2E_API_URL!;
  for (const value of [apiUrl, process.env.DATABASE_URL!, process.env.NEXT_PUBLIC_API_URL!]) expect(["localhost", "127.0.0.1"]).toContain(new URL(value).hostname);
  const suffix = randomUUID().slice(0, 8);
  const actor = async (label: string) => {
    const client = new TestApiClient();
    const name = `Mention ${label} ${suffix}`;
    await client.login(`mention-${label}-${suffix}@example.invalid`, name);
    await client.markUserOnboarded();
    const user = await client.requestJSON<{ id: string }>("/api/me");
    return { client, id: user.id, name };
  };
  const [creator, handler, owner, outside] = await Promise.all([actor("creator"), actor("handler"), actor("participant"), actor("outsider")]);
  const workspace = await creator.client.ensureWorkspace("Mention source", `mention-${suffix}`);
  const issue = await creator.client.requestJSON<CollaborationIssue>("/api/collaboration/issues", { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
    source_workspace_id: workspace.id, handler_user_id: handler.id, title: `Human mentions ${suffix}`, description: "Human mention delivery", attachment_ids: [] } });
  await creator.client.requestJSON(`${issuePath({ issueId: issue.id })}/participants`, { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
    ...gapWorkflowObservations(issue), target_user_id: owner.id } });
  return { apiUrl, issueId: issue.id, title: issue.title, creator: creator.client, creatorId: creator.id,
    handler: handler.client, handlerId: handler.id, handlerName: handler.name, owner: owner.client, ownerId: owner.id,
    outside: outside.client, outsideId: outside.id, outsideName: outside.name };
}
export type CollaborationMentionJourney = Awaited<ReturnType<typeof seedCollaborationMentionJourney>>;

export async function authenticateMentionPage(page: Page, actor: TestApiClient) {
  await page.addInitScript((token) => { localStorage.setItem("multica_token", token); localStorage.setItem("multica-locale", "en");
    localStorage.setItem("multica:chat:isOpen", "false"); }, actor.getToken()!);
}
function actors(fixture: Pick<CollaborationMentionJourney, "creator" | "creatorId" | "handler" | "handlerId" | "owner" | "ownerId" | "outside" | "outsideId">) {
  return [[fixture.creator, fixture.creatorId], [fixture.handler, fixture.handlerId], [fixture.owner, fixture.ownerId], [fixture.outside, fixture.outsideId]] as const;
}
async function readNotifications(fixture: CollaborationMentionJourney) {
  const entries = await Promise.all(actors(fixture).map(async ([actor, id]) => {
    const page = await actor.requestJSON<NotificationsPage>("/api/me/collaboration-notifications?include_archived=true&limit=100");
    expect(page.next_cursor).toBeNull();
    return [id, page.items.filter((item) => item.issue_id === fixture.issueId)] as const;
  }));
  return Object.fromEntries(entries);
}
async function readJourneyState(fixture: CollaborationMentionJourney) {
  const root = issuePath(fixture);
  const [issue, comments, participants, notifications, current, participating] = await Promise.all([
    fixture.creator.requestJSON<CollaborationIssue>(root),
    fixture.creator.requestJSON<CollaborationComments>(`${root}/comments`),
    fixture.creator.requestJSON<CollaborationParticipants>(`${root}/participants`),
    readNotifications(fixture),
    fixture.handler.requestJSON<CollaborationWorkbench>("/api/me/workbench?view=current"),
    fixture.creator.requestJSON<CollaborationWorkbench>("/api/me/workbench?view=participating"),
  ]);
  expect(current.items.map((item) => item.id)).toEqual([fixture.issueId]);
  expect(participating.items.map((item) => item.id)).toEqual([fixture.issueId]);
  expect(participating.total).toBe(1);
  return { issue, comments, participants: participants.participants, notifications,
    current: current.items.map(({ id, handler, status, status_category }) => ({ id, handler, status, status_category })) };
}
type JourneyState = Awaited<ReturnType<typeof readJourneyState>>;

function assertHumanState(before: JourneyState, after: JourneyState) {
  expect(after.issue.id).toBe(before.issue.id);
  expect(after.issue.creator).toEqual(before.issue.creator);
  expect(after.issue.handler).toEqual(before.issue.handler);
  expect(after.issue.status).toBe(before.issue.status);
  expect(after.issue.status_category).toBe(before.issue.status_category);
  expect(after.issue.session).toEqual(before.issue.session);
  expect(after.participants).toEqual(before.participants);
  expect(after.current).toEqual(before.current);
}
function addedNotifications(before: JourneyState["notifications"], after: JourneyState["notifications"], actorId: string) {
  const oldIds = new Set(before[actorId]!.map((item) => item.id));
  return after[actorId]!.filter((item) => !oldIds.has(item.id));
}
async function assertOutsideRemainsOutside(fixture: CollaborationMentionJourney) {
  const participating = await fixture.outside.requestJSON<CollaborationWorkbench>("/api/me/workbench?view=participating");
  expect(participating.items).toEqual([]);
  const response = await fetch(`${fixture.apiUrl}${issuePath(fixture)}`, { headers: { Authorization: `Bearer ${fixture.outside.getToken()}` } });
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain(fixture.title);
  expect((await readNotifications(fixture))[fixture.outsideId]).toEqual([]);
}
const composerFor = (page: Page) => page.getByRole("form", { name: "Comments", exact: true });
async function openCreator(page: Page, fixture: CollaborationMentionJourney, adapter: MentionJourneyAdapter) {
  await adapter.navigate(page, mentionAccountPath(fixture));
  await expect(page.getByRole("heading", { name: fixture.title, exact: true })).toBeVisible();
}
async function locatedNotificationRow(page: Page, hash: string) {
  const list = await openCollaborationNotifications(page, "all");
  const row = list.locator("[data-notification-id]").filter({ has: page.locator(`a[href$="${hash}"]`) });
  await expect(row).toHaveCount(1);
  await expect(row.getByText("Mentioned you", { exact: true })).toBeVisible();
  return row;
}
async function openLocatedNotification(page: Page, fixture: CollaborationMentionJourney, hash: string) {
  const row = await locatedNotificationRow(page, hash);
  const link = row.getByRole("link", { name: fixture.title, exact: true });
  const href = await link.getAttribute("href");
  const notificationId = await row.getAttribute("data-notification-id");
  if (!href || !notificationId) throw new Error("The located notification has no exact navigation identity");
  const destination = new URL(href, page.url());
  expect(destination.pathname + destination.search + destination.hash).toBe(notificationPath("all", notificationId, fixture.issueId, hash));
  await link.click();
  await expect(row).toHaveAttribute("data-selected", "true");
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
  await expect(collaborationMessagesTab(page)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-slot="popover-content"]').filter({ has: page.getByText("Notifications", { exact: true }) })).toHaveCount(0);
  const anchor = page.locator(`[id="${hash.slice(1)}"]`);
  await expect(anchor).toBeFocused();
  await expect(anchor).toBeVisible();
  return anchor;
}

function editOnlyMentions(fixture: CollaborationMentionJourney) {
  return [personMention(fixture.creatorId, "Creator"), personMention(fixture.outsideId, fixture.outsideName)].join(" ");
}

/** Called only after the recipient's first browser context has closed. */
export async function sendOfflineHumanMention(page: Page, fixture: CollaborationMentionJourney, adapter: MentionJourneyAdapter) {
  await openCreator(page, fixture, adapter);
  const before = await readJourneyState(fixture);
  const composer = composerFor(page);
  await composer.getByLabel("Add comment", { exact: true }).fill("Durable offline comment. ");
  await revealCollaborationMentions(composer);
  await composer.getByRole("button", { name: fixture.handlerName, exact: true }).click();
  const input = composer.getByLabel("Add comment", { exact: true });
  await input.fill(`${await input.inputValue()} ${editOnlyMentions(fixture)}`);
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === `${issuePath(fixture)}/comments` && response.request().method() === "POST");
  await composer.getByRole("button", { name: "Send comment", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(201);
  const receipt: CollaborationCommentReceipt = await response.json();
  expect(receipt.targets).toEqual([]);
  if (!receipt.comment_id) throw new Error("Human mention must persist a comment");
  const body: CollaborationCommentInput = response.request().postDataJSON();
  const requestId = response.request().headers()["idempotency-key"]!;
  const after = await readJourneyState(fixture);
  assertHumanState(before, after);
  expect(after.comments.items).toHaveLength(1);
  expect(after.comments.items[0]).toMatchObject({ id: receipt.comment_id, content: body.content });
  for (const [, actorId] of actors(fixture)) {
    const added = addedNotifications(before.notifications, after.notifications, actorId);
    const recipient = actorId === fixture.handlerId || actorId === fixture.ownerId;
    expect(added).toHaveLength(recipient ? 1 : 0);
    if (recipient) expect(added[0]).toMatchObject({ issue_id: fixture.issueId, source_kind: "comment", source_id: receipt.comment_id,
      event_seq: receipt.event_seq, kind: "comment_created", is_mention: actorId === fixture.handlerId, can_open: true });
  }
  // Replaying the exact immutable request must preserve the original comment and notifications.
  expect(await fixture.creator.requestJSON(`${issuePath(fixture)}/comments`, { method: "POST", headers: { "Idempotency-Key": requestId }, body })).toEqual(receipt);
  const replay = await readJourneyState(fixture);
  expect(replay.comments.items.map(item => item.id)).toEqual(after.comments.items.map(item => item.id));
  expect(replay.notifications).toEqual(after.notifications);
  return { sent: { receipt, body, requestId }, before, after };
}

async function editComment(page: Page, fixture: CollaborationMentionJourney, commentId: string, content: string) {
  const row = page.locator(`[id="comment-${commentId}"]`);
  await (await commentMenuItem(row, "Edit comment")).click();
  await row.getByLabel("Edit comment text", { exact: true }).fill(content);
  const responsePending = page.waitForResponse((response) => new URL(response.url()).pathname === `${issuePath(fixture)}/comments/${commentId}`
    && response.request().method() === "PATCH");
  await row.getByRole("button", { name: "Save comment", exact: true }).click();
  const response = await responsePending;
  expect(response.status()).toBe(200);
  const receipt: CollaborationCommentReceipt = await response.json();
  expect(receipt).toMatchObject({ issue_id: fixture.issueId, comment_id: commentId, targets: [] });
  await expect(row.getByRole("form", { name: "Edit comment", exact: true })).toHaveCount(0);
  expect((await fixture.creator.requestJSON<CollaborationComments>(`${issuePath(fixture)}/comments`)).items[0]?.content).toBe(content);
  return receipt;
}
async function editBody(page: Page, fixture: CollaborationMentionJourney, description: string) {
  await (await revealCollaborationEditingAction(page, "Edit issue")).click();
  const form = page.locator("form").filter({ has: page.getByRole("heading", { name: "Edit issue", exact: true }) });
  await form.getByLabel("Description", { exact: true }).fill(description);
  const responsePending = page.waitForResponse((response) => new URL(response.url()).pathname === issuePath(fixture) && response.request().method() === "PATCH");
  await form.getByRole("button", { name: "Confirm", exact: true }).click();
  expect((await responsePending).status()).toBe(200);
  await expect(form).toHaveCount(0);
  expect((await fixture.creator.requestJSON<CollaborationIssue>(issuePath(fixture))).description).toBe(description);
}
function assertEditRecipients(fixture: CollaborationMentionJourney, before: JourneyState, after: JourneyState, recipientId: string | null) {
  assertHumanState(before, after);
  expect(after.issue.capabilities).toMatchObject({ control_ai: false, submit_command: false });
  expect(after.issue.execution).toEqual(before.issue.execution);
  for (const [, actorId] of actors(fixture)) {
    const added = addedNotifications(before.notifications, after.notifications, actorId);
    expect(added).toHaveLength(actorId === recipientId ? 1 : 0);
    for (const item of added) expect(item).toMatchObject({ issue_id: fixture.issueId, kind: "mention_added", is_mention: true, can_open: true });
  }
}
async function assertBodyEvent(fixture: CollaborationMentionJourney, notification: CollaborationNotification, before: string, after: string) {
  expect(notification.source_kind).toBe("body");
  expect(notification.source_id).toMatch(/^[0-9a-f-]{36}$/i);
  const history = await fixture.creator.requestJSON<CollaborationActivity>(`${issuePath(fixture)}/activity?limit=100`);
  expect(history.items.find((event) => event.id === notification.source_id)).toMatchObject({ issue_id: fixture.issueId,
    kind: "issue_edited", event_seq: notification.event_seq, actor: { user_id: fixture.creatorId },
    changes: expect.arrayContaining([{ field: "description", before, after }]) });
}

export async function exerciseDurableMentionNotifications(page: Page, humanPage: Page, fixture: CollaborationMentionJourney,
  offline: Awaited<ReturnType<typeof sendOfflineHumanMention>>, adapter: MentionJourneyAdapter) {
  await adapter.navigate(humanPage, mentionAccountPath(fixture, "current"));
  await expect(humanPage.getByRole("heading", { name: fixture.title, exact: true })).toBeVisible();
  const commentId = offline.sent.receipt.comment_id;
  const hash = `#comment-${commentId}`;
  const comment = await openLocatedNotification(humanPage, fixture, hash);
  await expect(comment).toContainText("Durable offline comment.");
  await adapter.capture?.("durable-mention-comment", humanPage, comment);
  const notification = addedNotifications(offline.before.notifications, offline.after.notifications, fixture.handlerId)[0]!;
  const row = await locatedNotificationRow(humanPage, hash);
  const group = offline.after.notifications[fixture.handlerId]!.filter((item) => !item.archived_at);
  expect((await row.getAttribute("data-notification-ids"))?.split(" ").sort()).toEqual(group.map((item) => item.id).sort());
  await expect(row).toHaveAttribute("data-notification-id", notification.id);
  for (const [action, label] of [["read", "Mark read"], ["archive", "Archive"]] as const) {
    const responsePending = humanPage.waitForResponse((response) => new URL(response.url()).pathname === `/api/me/collaboration-notifications/issues/${fixture.issueId}/${action}`
      && response.request().method() === "POST");
    await row.getByRole("button", { name: label, exact: true }).click();
    const response = await responsePending;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ updated_count: action === "read" ? group.filter((item) => !item.read_at).length : group.length, unread_count: 0 });
    const current = await readJourneyState(fixture);
    for (const [, actorId] of actors(fixture)) {
      if (actorId !== fixture.handlerId) expect(current.notifications[actorId]).toEqual(offline.after.notifications[actorId]);
    }
    const persisted = current.notifications[fixture.handlerId]!;
    expect(persisted.map((item) => item.id).sort()).toEqual(group.map((item) => item.id).sort());
    for (const item of persisted) {
      expect(item).toMatchObject({ read_at: expect.any(String), archived_at: action === "read" ? null : expect.any(String) });
    }
    assertHumanState(offline.after, current);
    expect(current.issue.capabilities).toMatchObject({ control_ai: false, submit_command: false });
    if (action === "read") await expect(row.getByRole("button", { name: "Mark read", exact: true })).toHaveCount(0);
  }
  await expect(row).toHaveCount(0);
  await adapter.navigate(humanPage, mentionAccountPath(fixture));
  await expect(humanPage.getByRole("heading", { name: fixture.title, exact: true })).toBeVisible();
  await expect(humanPage.getByRole("heading", { name: "Inbox", exact: true })).toHaveCount(0);
  await expect(collaborationMessagesTab(humanPage)).toHaveCount(0);

  let before = await readJourneyState(fixture);
  const firstEdit = `${offline.sent.body.content} Added owner D. ${personMention(fixture.ownerId, "Owner D")} ${editOnlyMentions(fixture)}`;
  const editReceipt = await editComment(page, fixture, commentId, firstEdit);
  let after = await readJourneyState(fixture);
  assertEditRecipients(fixture, before, after, fixture.ownerId);
  const ownerCommentNotification = addedNotifications(before.notifications, after.notifications, fixture.ownerId)[0]!;
  expect(ownerCommentNotification).toMatchObject({ source_kind: "comment", source_id: commentId, event_seq: editReceipt.event_seq });
  before = after;
  await editComment(page, fixture, commentId, `${firstEdit} Only surrounding wording changes.`);
  after = await readJourneyState(fixture);
  assertEditRecipients(fixture, before, after, null);

  before = after;
  const firstBody = `Located body update. ${personMention(fixture.handlerId, fixture.handlerName)} ${editOnlyMentions(fixture)}`;
  await editBody(page, fixture, firstBody);
  after = await readJourneyState(fixture);
  assertEditRecipients(fixture, before, after, fixture.handlerId);
  const humanBodyNotification = addedNotifications(before.notifications, after.notifications, fixture.handlerId)[0]!;
  await assertBodyEvent(fixture, humanBodyNotification, before.issue.description, firstBody);
  const body = await openLocatedNotification(humanPage, fixture, "#description");
  await expect(body).toContainText("Located body update.");
  await adapter.capture?.("durable-mention-body", humanPage, body);

  before = after;
  const secondBody = `${firstBody} ${personMention(fixture.ownerId, "Owner D")}`;
  await editBody(page, fixture, secondBody);
  after = await readJourneyState(fixture);
  assertEditRecipients(fixture, before, after, fixture.ownerId);
  const ownerBodyNotification = addedNotifications(before.notifications, after.notifications, fixture.ownerId)[0]!;
  await assertBodyEvent(fixture, ownerBodyNotification, firstBody, secondBody);
  before = after;
  await editBody(page, fixture, `${secondBody} Only surrounding wording changes.`);
  after = await readJourneyState(fixture);
  assertEditRecipients(fixture, before, after, null);
  expect(after.comments.items).toHaveLength(1);
  expect(after.comments.items[0]?.id).toBe(commentId);
  await assertOutsideRemainsOutside(fixture);
  expect(await fixture.owner.countIssueDispatches(fixture.issueId)).toBe(0);
  return { issue_id: fixture.issueId, offline_comment_id: commentId, comment_notification_id: notification.id,
    read_and_archived: after.notifications[fixture.handlerId]!.find((item) => item.id === notification.id),
    comment_edit_receipt: editReceipt, owner_comment_notification: ownerCommentNotification,
    human_body_notification: humanBodyNotification, owner_body_notification: ownerBodyNotification,
    retained_participant_ids: after.participants.map((person) => person.user_id), ai_commands: 0, ai_runs: 0 };
}
