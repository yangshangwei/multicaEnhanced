import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, type Page } from "@playwright/test";
import { CollaborationCommentReceiptSchema, CollaborationNotificationsSchema } from "../../packages/core/collaboration/content-schema";
import { CollaborationIssueSchema } from "../../packages/core/collaboration/schema";
import type { CollaborationNotificationView } from "../../packages/core/collaboration/notification-view";
import { seedCollaborationRecordJourney } from "./collaboration-records";
import { openSidebarNavigation } from "./sidebar-navigation";

// The collaboration outbox polls up to every 10 seconds when idle.
export const collaborationEventTimeout = 15_000;

export const notificationList = (page: Page) => page.locator('[data-tab-scroll-root="account-notifications-list"]');
export const notificationRow = (page: Page, id: string) => notificationList(page).locator(`[data-notification-id="${id}"]`);
export const notificationGroup = (page: Page, id: string) => notificationList(page).locator(`[data-notification-ids~="${id}"]`);
export async function openNotificationTarget(page: Page, id: string, path: string) {
  await expect(notificationGroup(page, id)).toHaveCount(1);
  await page.evaluate((target) => window.dispatchEvent(new CustomEvent("multica:navigate", { detail: { path: target } })), path);
  await expect(notificationRow(page, id)).toHaveAttribute("data-selected", "true");
}
export const notificationViews = (page: Page) => page.getByRole("navigation", { name: "Notification views", exact: true });
export const inboxViewsTablist = (page: Page) => page.getByRole("tablist", { name: "Inbox views", exact: true });
export const inboxAllViewTab = (page: Page) => inboxViewsTablist(page)
  .getByRole("tab", { name: /^All(?:\s|$)/ });
export async function ensureInboxAllView(page: Page) {
  const views = inboxViewsTablist(page);
  await expect(views.getByRole("tab", { selected: true })).toBeVisible();
  const allTab = inboxAllViewTab(page);
  if ((await allTab.getAttribute("aria-selected")) !== "true") {
    await allTab.click();
    await expect(allTab).toHaveAttribute("aria-selected", "true");
  }
}
export const collaborationMessagesTab = (page: Page) => page.getByRole("tablist", { name: "Message sources", exact: true })
  .getByRole("tab", { name: /^Collaboration(?:\s|$)/ });

/** Enter through the single Inbox, then explicitly browse the collaboration source. */
export async function openCollaborationNotifications(page: Page, view: CollaborationNotificationView = "all") {
  const navigation = await openSidebarNavigation(page);
  const link = navigation.getByRole("link", { name: "Inbox", exact: true });
  await expect(link).toHaveCount(1);
  await expect(navigation.getByRole("link", { name: "Collaboration notifications", exact: true })).toHaveCount(0);
  await link.click();
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
  // Clicking the sidebar Inbox link while already on an explicit Inbox view
  // triggers automatic entry (`source=null`) which asynchronously replaces the
  // URL; retry clicking All -> Collaboration -> filter if automatic entry lands mid-step.
  const filter = notificationViews(page).getByRole("link", { name: view === "all" ? "All" : view === "archived" ? "Archived" : "Unread", exact: true });
  await expect(async () => {
    await ensureInboxAllView(page);
    const tab = collaborationMessagesTab(page);
    await expect(tab).toBeVisible();
    if ((await tab.getAttribute("aria-selected")) !== "true") {
      await tab.click();
    }
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(filter).toBeVisible();
    // Explicit filter navigation leaves an automatic anchor window and clears its selection.
    await filter.click();
    await expect(filter).toHaveAttribute("aria-current", "page");
  }).toPass({ timeout: 15_000 });
  await expect(page.locator('[data-slot="popover-content"]').filter({ has: page.getByText("Notifications", { exact: true }) })).toHaveCount(0);
  await expect(notificationList(page)).toBeVisible();
  return notificationList(page);
}

export function notificationPath(view: CollaborationNotificationView, notificationId?: string, issueId?: string, hash = "", windowPosition?: string) {
  const query = new URLSearchParams({ view: "inbox", source: "collaboration", filter: view });
  if (notificationId) query.set("notification", notificationId);
  if (windowPosition) query.set("window", windowPosition);
  if (issueId) query.set("issue", issueId);
  return `/account?${query}${hash}`;
}

/** Retain old URLs as compatibility inputs; all visible links use notificationPath. */
export function legacyNotificationPath(view: CollaborationNotificationView, notificationId?: string, issueId?: string, hash = "") {
  const query = new URLSearchParams({ view: "notifications", filter: view });
  if (notificationId) query.set("notification", notificationId);
  if (issueId) query.set("issue", issueId);
  return `/account?${query}${hash}`;
}

/** A first exact target must settle to a signed window without changing its identity. */
export async function expectNotificationWindowPath(readPath: () => Promise<string | null>, view: CollaborationNotificationView,
  notificationId: string, issueId?: string, hash = "") {
  let settled = "";
  await expect(async () => {
    const actual = await readPath();
    expect(actual).not.toBeNull();
    const url = new URL(actual!, "https://notification.invalid");
    const position = url.searchParams.get("window");
    expect(position).toMatch(/^ni1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(position!.length).toBeLessThanOrEqual(2048);
    expect(actual).toBe(notificationPath(view, notificationId, issueId, hash, position!));
    settled = actual!;
  }).toPass({ timeout: 15_000 });
  return settled;
}

interface NotificationFact {
  id: string;
  issue_id: string;
  kind: string;
  source_kind: string;
  source_id: string | null;
  run_id: string | null;
  created_at: Date;
  read_at: Date | null;
  archived_at: Date | null;
}

/** Verify the recorded API database before TestApiClient can perform any write. */
async function notificationDatabase() {
  const expected = process.env.TASK_DATABASE_NAME;
  const configured = process.env.DATABASE_URL;
  if (!expected || !configured || ["multica", "postgres", "template0", "template1"].includes(expected)) {
    throw new Error("Notification acceptance requires its recorded task API database");
  }
  const url = new URL(configured);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1"].includes(url.hostname)
    || url.hash !== "" || ["host", "hostaddr", "port", "dbname", "service"].some((key) => url.searchParams.has(key))
    || decodeURIComponent(url.pathname.slice(1)) !== expected) throw new Error("Notification fixture database differs from its allocation");
  const apiUrl = process.env.COLLABORATION_E2E_API_URL;
  if (!apiUrl || new URL(apiUrl).origin !== new URL(process.env.NEXT_PUBLIC_API_URL ?? "").origin) {
    throw new Error("Notification fixture API differs from TestApiClient's configured origin");
  }
  const db = new pg.Client({ connectionString: configured, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    expect((await db.query<{ database: string }>("SELECT current_database() AS database")).rows).toEqual([{ database: expected }]);
  } catch (error) {
    await db.end();
    throw error;
  }
  return db;
}

/** Public human setup plus synthetic retained notification/run history.
 * These rows exercise paging and navigation, without an agent process or provider.
 * The task-owned database retains this history for acceptance inspection.
 */
export async function seedCollaborationNotifications({ groupedHistory = false } = {}) {
  const db = await notificationDatabase();
  try {
    const records = await seedCollaborationRecordJourney();
    expect(await records.viewer.getWorkspaces()).toEqual([]);
    const key = randomUUID().slice(0, 8);
    const workspace = await records.viewer.ensureWorkspace("Notification return workspace", `notification-return-${key}`);
    const ordinary = await records.viewer.createIssue(`Return to workspace ${key}`);
    const createIssue = async (title: string, description: string) => CollaborationIssueSchema.parse(await records.source.requestJSON("/api/collaboration/issues", { method: "POST",
      headers: { "Idempotency-Key": randomUUID() }, body: { source_workspace_id: records.workspace.id,
        handler_user_id: records.viewerId, title, description, ai_policy: "manual", attachment_ids: [] } }));
    if (groupedHistory) {
      for (let index = 0; index < 20; index++) {
        await createIssue(`Notification history ${key} ${index + 1}`, "Independent collaboration for notification list scrolling.");
      }
    }
    const title = `Notification review ${key}: ${"preserve exact discussion and recorded execution targets ".repeat(4)}${"long_notification_identifier_".repeat(4)}`;
    const description = Array.from({ length: 65 }, (_, index) => `Notification requirement ${index + 1}. Retain the selected notification, preserve independent list and detail scrolling, and keep the original source target available.`).join("\n\n");
    const issue = await createIssue(title, description);
    const commentIssue = groupedHistory ? await createIssue(`Notification discussion ${key}`, description) : issue;
    const commentBody = `Exact notification comment ${key}. Opening this target must not mark it read.`;
    const comment = CollaborationCommentReceiptSchema.parse(await records.source.requestJSON(`/api/collaboration/issues/${commentIssue.id}/comments`, {
      method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: { content: commentBody, parent_id: null,
        suppressed_target_ids: [], expected_lifecycle_epoch: commentIssue.lifecycle_epoch,
        expected_participant_epoch: commentIssue.write_context!.participant_epoch, expected_account_epoch: commentIssue.write_context!.account_epoch, target_versions: [] },
    }));
    const bodyId = randomUUID(), issueNoticeId = randomUUID(), unavailableId = randomUUID(), unavailableIssueId = randomUUID();
    await db.query("BEGIN");
    const session = await db.query<{ event_seq: string }>("UPDATE collaboration_session SET event_seq=event_seq+117 WHERE issue_id=$1 RETURNING event_seq::text", [issue.id]);
    const firstSequence = BigInt(session.rows[0]!.event_seq) - 116n;
    let index = 0;
    for (const [state, count] of [["unread", 55], ["read", 8], ["archived", 53]] as const) {
      for (let offset = 0; offset < count; offset++, index++) {
        const id = index === 0 ? bodyId : index === 1 ? issueNoticeId : randomUUID();
        const sourceId = index === 0 ? randomUUID() : null;
        const kind = index === 0 ? "issue_edited" : "information_requested";
        const sourceKind = index === 0 ? "body" : "issue";
        await db.query(`INSERT INTO collaboration_notification
          (id,recipient_user_id,issue_id,event_seq,kind,source_kind,source_id,created_at,read_at,archived_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,now()-interval '10 minutes'-($8::int/2)*interval '1 second',
            CASE WHEN $9='read' THEN now() ELSE NULL END, CASE WHEN $9='archived' THEN now() ELSE NULL END)`,
        [id, records.viewerId, issue.id, (firstSequence + BigInt(index)).toString(), kind, sourceKind, sourceId, index, state]);
      }
    }
    if (groupedHistory) await db.query("UPDATE collaboration_notification SET created_at=now() WHERE id=$1", [bodyId]);
    await db.query(`INSERT INTO collaboration_notification (id,recipient_user_id,issue_id,event_seq,kind,source_kind,created_at)
      VALUES ($1,$2,$3,1,'removed','issue',now()-interval '11 minutes')`, [unavailableId, records.viewerId, unavailableIssueId]);
    await db.query("COMMIT");
    if (groupedHistory) {
      for (let index = 0; index < 3; index++) {
        await createIssue(`Newer notification ${key} ${index + 1}`, "An independent unread item ahead of the selection.");
      }
    }
    const rows = (await db.query<NotificationFact>(`SELECT id,issue_id,kind,source_kind,source_id,run_id,created_at,read_at,archived_at
      FROM collaboration_notification WHERE recipient_user_id=$1 ORDER BY created_at DESC,id DESC`, [records.viewerId])).rows;
    const runNotice = rows.find((row) => row.run_id === records.runId);
    const commentNotice = rows.find((row) => row.source_id === comment.comment_id);
    if (!runNotice || !commentNotice) throw new Error("Public and retained fixture notifications did not preserve their exact targets");
    return { records, workspace, ordinary, issue, title, description, commentIssue, commentBody, commentId: comment.comment_id,
      runNotice, commentNotice, bodyId, issueNoticeId, unavailableId, unavailableIssueId, rows };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally { await db.end(); }
}

export async function notificationPage(fixture: Awaited<ReturnType<typeof seedCollaborationNotifications>>, view: CollaborationNotificationView, cursor?: string) {
  const query = new URLSearchParams({ view, limit: "50" });
  if (cursor) query.set("cursor", cursor);
  return CollaborationNotificationsSchema.parse(await fixture.records.viewer.requestJSON(`/api/me/collaboration-notifications?${query}`));
}
