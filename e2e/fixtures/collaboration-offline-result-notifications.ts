import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import pg from "pg";
import type { TestApiClient } from "../fixtures";
import { CollaborationIssueSchema, CollaborationOperationSchema, CollaborationStatusOptionsSchema,
  CollaborationWorkbenchSchema, type CollaborationIssue } from "../../packages/core/collaboration/schema";
import { CollaborationNotificationsSchema } from "../../packages/core/collaboration/content-schema";
import { processOfflineGroup, seedOfflineHandoff, type HandoffClients } from "./collaboration-offline-handoff";
import { revealCollaborationDisclosure } from "./collaboration-disclosures";
import { collaborationMessagesTab, notificationGroup, openCollaborationNotifications, notificationPath, notificationRow, openNotificationTarget } from "./collaboration-notifications";

const rootFor = (id: string) => `/api/collaboration/issues/${id}`;
const requiredKinds = ["information_requested", "information_returned", "acceptance_submitted"] as const;
const labels: Record<typeof requiredKinds[number], string> = { information_requested: "Information requested", information_returned: "Information returned",
  acceptance_submitted: "Submitted for acceptance" };
const readIssue = async (actor: TestApiClient, issueId: string) => CollaborationIssueSchema.parse(await actor.requestJSON(rootFor(issueId)));
function observations(issue: CollaborationIssue) {
  if (!issue.write_context) throw new Error("Notification workflow requires current human observations");
  return { expected_collaboration_revision: issue.collaboration_revision, expected_lifecycle_epoch: issue.lifecycle_epoch,
    expected_participant_epoch: issue.write_context.participant_epoch, expected_account_epoch: issue.write_context.account_epoch };
}

async function notifications(actor: TestApiClient, issueId: string) {
  const page = CollaborationNotificationsSchema.parse(await actor.requestJSON("/api/me/collaboration-notifications?include_archived=true&limit=100"));
  expect(page.next_cursor).toBeNull();
  return page.items.filter((item) => item.issue_id === issueId);
}

export async function seedOfflineResultNotifications() {
  const source = await seedOfflineHandoff();
  const offline = await seedOfflineHandoff();
  const recipient = offline.recipient;
  const fixture = { ...source, webActor: source.creator, desktopActor: source.recipient, sourceWorkspace: source.workspace };
  const root = rootFor(fixture.issueId);
  const issue = await readIssue(fixture.webActor.client, fixture.issueId);
  const transfer = CollaborationOperationSchema.parse(await fixture.webActor.client.requestJSON(`${root}/handoffs`, {
    method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      ...observations(issue), purpose: "transfer", target_user_id: fixture.desktopActor.id,
      note: "Human delivery handler",
    },
  }));
  expect(transfer.code).toBe("transferred");
  expect(await recipient.client.getWorkspaces()).toEqual([]);
  const invitation = CollaborationOperationSchema.parse(await fixture.webActor.client.requestJSON(`${rootFor(fixture.issueId)}/participants`, {
    method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      ...observations(await readIssue(fixture.webActor.client, fixture.issueId)), target_user_id: recipient.id,
    },
  }));
  expect(invitation.code).toBe("participant_added");
  expect((await notifications(recipient.client, fixture.issueId)).map((item) => item.kind)).toEqual(["participant_added"]);
  return { fixture, recipient, accountPath: `/account?view=participating&issue=${fixture.issueId}` };
}
export type OfflineResultFixture = Awaited<ReturnType<typeof seedOfflineResultNotifications>>;

/** One concrete all-event receipt checks source-member/outsider isolation;
 * canonical service suites own its complete persistence/failure matrix. */
async function sourceIsolation(state: OfflineResultFixture) {
  const db = new pg.Client(process.env.DATABASE_URL!);
  await db.connect();
  try {
    const result = await db.query<{ creator_source_membership: number; recipient_source_membership: number; inbox_rows: number; subscriber_rows: number }>(
      `SELECT (SELECT count(*)::integer FROM member WHERE workspace_id=$1 AND user_id=$3) AS creator_source_membership,
        (SELECT count(*)::integer FROM member WHERE workspace_id=$1 AND user_id=$4) AS recipient_source_membership,
        (SELECT count(*)::integer FROM inbox_item WHERE issue_id=$2) AS inbox_rows,
        (SELECT count(*)::integer FROM issue_subscriber WHERE issue_id=$2) AS subscriber_rows`,
      [state.fixture.sourceWorkspace.id, state.fixture.issueId, state.fixture.webActor.id, state.recipient.id],
    );
    expect(result.rows).toEqual([{ creator_source_membership: 1, recipient_source_membership: 0, inbox_rows: 0, subscriber_rows: 0 }]);
    return result.rows[0]!;
  } finally { await db.end(); }
}

export async function publishOfflineWorkflow(state: OfflineResultFixture) {
  const { fixture, recipient } = state;
  const root = rootFor(fixture.issueId);
  const events: { kind: string; actor_id: string; request_id: string; notification_id: string; event_seq: string }[] = [];
  for (const [action, actor, fields] of [
    ["request_information", fixture.desktopActor, { purpose: "information", target_user_id: fixture.webActor.id }],
    ["return_information", fixture.webActor, {}], ["submit_acceptance", fixture.desktopActor, {}],
  ] as const) {
    const before = await readIssue(actor.client, fixture.issueId);
    const options = CollaborationStatusOptionsSchema.parse(await actor.client.requestJSON(`${root}/status-options?action=${action}`));
    expect(options.action).toBe(action);
    const requestId = randomUUID();
    const input = { ...observations(before), ...fields, expected_status: options.default_status, status_options_version: options.status_options_version,
      note: `Offline ${action} fixture`, ...(action === "return_information" ? { information_request_id: before.current_information_request!.id } : {}),
      ...(action === "submit_acceptance" ? { basis: "The requested information was explicitly returned; the handler submits this exact offline result.", attachment_ids: [] } : {}) };
    const path = `${root}/${action === "request_information" ? "handoffs" : action === "return_information" ? "information-returns" : "acceptance-submissions"}`;
    const receipt = CollaborationOperationSchema.parse(await actor.client.requestJSON(path, { method: "POST", headers: { "Idempotency-Key": requestId }, body: input }));
    const kind = action === "request_information" ? "information_requested" : action === "return_information" ? "information_returned" : "acceptance_submitted";
    expect(receipt.code).toBe(kind);
    const after = await readIssue(actor.client, fixture.issueId);
    expect(after.session).toEqual(before.session);
    expect(after.execution).toEqual(before.execution);
    if (action === "submit_acceptance") {
      const submission = after.delivery!.current!;
      expect(submission).toMatchObject({ author_user_id: actor.id, result: input.note, basis: input.basis,
        evidence_state: "available", decision: null });
      expect(receipt.delivery_confirmation).toEqual({ submission_id: submission.id, attachment_ids: [] });
    }
    const received = (await notifications(recipient.client, fixture.issueId)).filter((item) => item.kind === kind);
    expect(received).toHaveLength(1);
    const notice = received[0]!;
    expect((await notifications(actor.client, fixture.issueId)).filter((item) => item.event_seq === notice.event_seq)).toEqual([]);
    const other = actor.id === fixture.webActor.id ? fixture.desktopActor : fixture.webActor;
    expect((await notifications(other.client, fixture.issueId)).filter((item) => item.event_seq === notice.event_seq)).toHaveLength(1);
    const beforeReplay = await notifications(recipient.client, fixture.issueId);
    expect(CollaborationOperationSchema.parse(await actor.client.requestJSON(path, { method: "POST", headers: { "Idempotency-Key": requestId }, body: input }))).toEqual(receipt);
    expect(await notifications(recipient.client, fixture.issueId)).toEqual(beforeReplay);
    expect(await readIssue(actor.client, fixture.issueId)).toEqual(after);
    events.push({ kind, actor_id: actor.id, request_id: requestId, notification_id: notice.id, event_seq: notice.event_seq });
  }
  expect((await readIssue(fixture.webActor.client, fixture.issueId)).handler.user_id).toBe(fixture.webActor.id);
  return { events, source_isolation: await sourceIsolation(state) };
}

export async function readOfflineResults(state: OfflineResultFixture, clients: HandoffClients) {
  const { fixture, recipient } = state;
  const session = await clients.open(recipient, "/account?view=participating");
  const page = session.page;
  const notices = await notifications(recipient.client, fixture.issueId);
  const received = notices.filter((item) => requiredKinds.includes(item.kind as typeof requiredKinds[number]));
  expect(received).toHaveLength(3);
  for (const kind of requiredKinds) expect(received.filter((item) => item.kind === kind)).toHaveLength(1);
  expect(await recipient.client.getWorkspaces()).toEqual([]);
  const participating = CollaborationWorkbenchSchema.parse(await recipient.client.requestJSON("/api/me/workbench?view=participating"));
  const current = CollaborationWorkbenchSchema.parse(await recipient.client.requestJSON("/api/me/workbench?view=current"));
  expect(participating.items.map((item) => item.id)).toEqual([fixture.issueId]);
  expect(current.items).toEqual([]);
  const archived: { kind: string; id: string; href: string; run_id?: string }[] = [];
  const submitted = received.find((item) => item.kind === "acceptance_submitted")!;
  const request = received.find((item) => item.kind === "information_requested")!;
  const thread = page.locator(`section[data-information-thread="${request.information_handoff_id}"]`);
  const list = await openCollaborationNotifications(page, "all");
  const group = notificationGroup(page, submitted.id);
  await expect(group).toHaveAttribute("data-notification-id", submitted.id);
  await expect(group.getByText(labels.acceptance_submitted, { exact: true })).toBeVisible();
  const link = group.getByRole("link", { name: fixture.title, exact: true });
  const target = new URL((await link.getAttribute("href"))!, fixture.apiUrl);
  expect(target.pathname + target.search + target.hash).toBe(notificationPath("all", submitted.id, fixture.issueId, submitted.run_id ? `#run-${submitted.run_id}` : ""));
  for (const kind of requiredKinds) {
    const notice = received.find((item) => item.kind === kind)!;
    const informationNotice = notice.kind === "information_requested" || notice.kind === "information_returned";
    if (informationNotice) expect(notice.information_handoff_id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
    const expectedAnchor = informationNotice ? `#information-${notice.information_handoff_id}` : notice.run_id ? `#run-${notice.run_id}` : "";
    const href = notificationPath("all", notice.id, fixture.issueId, expectedAnchor);
    if (informationNotice) {
      await openNotificationTarget(page, notice.id, href);
      await expect(thread).toBeFocused();
      await expect(thread).toContainText("Offline request_information fixture");
      if (kind === "information_returned") await expect(thread.locator(expectedAnchor)).toContainText("Offline return_information fixture");
    } else await link.click();
    await expect(notificationRow(page, notice.id)).toHaveAttribute("data-selected", "true");
    await expect(list).toBeVisible();
    await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    await expect(collaborationMessagesTab(page)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-slot="popover-content"]').filter({ has: page.getByText("Notifications", { exact: true }) })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: fixture.title, exact: true })).toBeVisible();
    archived.push({ kind, id: notice.id, href, ...(notice.run_id ? { run_id: notice.run_id } : {}) });
  }
  const activity = await revealCollaborationDisclosure(page, "Activity");
  for (const kind of requiredKinds) await expect(activity.locator("[data-activity-id]").getByText(labels[kind], { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(activity).toBeHidden();
  const before = await readIssue(fixture.webActor.client, fixture.issueId);
  await processOfflineGroup(page, recipient, fixture.issueId, submitted.id, notices, async () => {
    expect(await readIssue(fixture.webActor.client, fixture.issueId)).toEqual(before);
    expect(CollaborationWorkbenchSchema.parse(await recipient.client.requestJSON("/api/me/workbench?view=participating"))).toEqual(participating);
    expect(CollaborationWorkbenchSchema.parse(await recipient.client.requestJSON("/api/me/workbench?view=current"))).toEqual(current);
  });
  for (const notice of received) await expect(notificationGroup(page, notice.id)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: fixture.title, exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "This notification is outside the current view. You can continue viewing its issue here." })).toBeVisible();
  return { session, archived, recipient_notices: await notifications(recipient.client, fixture.issueId), source_isolation: await sourceIsolation(state) };
}

export async function removeOfflineResultViewer(state: OfflineResultFixture, session: Awaited<ReturnType<typeof readOfflineResults>>["session"], oldNotices: { href: string; run_id?: string }[]) {
  const { fixture, recipient } = state;
  const root = rootFor(fixture.issueId);
  const removal = CollaborationOperationSchema.parse(await fixture.webActor.client.requestJSON(`${root}/participants/${recipient.id}/remove`, {
    method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: observations(await readIssue(fixture.webActor.client, fixture.issueId)),
  }));
  expect(removal.code).toBe("participant_removed");
  const deniedDetail = session.page.locator('[data-tab-scroll-root="account-detail"]').getByText("You no longer have access to this issue.", { exact: true });
  await expect(deniedDetail).toBeVisible({ timeout: 15_000 });
  await expect(session.page.getByRole("heading", { name: fixture.title, exact: true })).toHaveCount(0);
  const redacted = await notifications(recipient.client, fixture.issueId);
  expect(redacted.filter((item) => item.kind === "removed")).toHaveLength(1);
  for (const item of redacted) expect(item).toMatchObject({ issue_title: null, can_open: false, source_kind: "issue", source_id: null });
  expect(redacted.every((item) => item.run_id === undefined)).toBe(true);
  const old = oldNotices[0]!;
  const url = new URL(old.href, fixture.apiUrl);
  await session.navigate(`${url.pathname}${url.search}${url.hash}`);
  await expect(deniedDetail).toBeVisible();
  await expect(session.page.getByRole("heading", { name: fixture.title, exact: true })).toHaveCount(0);
  for (const path of [root, `${root}/comments?limit=50`]) {
    const denied = await fetch(`${fixture.apiUrl}${path}`, { headers: { Authorization: `Bearer ${recipient.client.getToken()!}` } });
    expect(denied.status).toBe(404);
  }
  expect(CollaborationWorkbenchSchema.parse(await recipient.client.requestJSON("/api/me/workbench?view=participating")).items).toEqual([]);
  expect((await readIssue(fixture.webActor.client, fixture.issueId)).id).toBe(fixture.issueId);
  return { removal, redacted, old_result_href: old.href, old_entry_denied: true, source_isolation: await sourceIsolation(state) };
}
