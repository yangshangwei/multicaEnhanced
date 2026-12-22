import { randomUUID } from "node:crypto";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { authenticateCollaborationEditor } from "./fixtures/collaboration-editing";
import {
  notificationList,
  notificationPage,
  notificationPath,
  seedCollaborationNotifications,
} from "./fixtures/collaboration-notifications";
import { CollaborationIssueSchema } from "../packages/core/collaboration/schema";
import type { CollaborationNotificationView } from "../packages/core/collaboration/notification-view";
import { compareInboxInstants } from "../packages/core/inbox/time-order";

test.use({ actionTimeout: 15_000, viewport: { width: 1440, height: 960 } });

type Fixture = Awaited<ReturnType<typeof seedCollaborationNotifications>>;

async function issueNotifications(fixture: Fixture, view: CollaborationNotificationView) {
  const items: Awaited<ReturnType<typeof notificationPage>>["items"] = [];
  let cursor: string | undefined;
  do {
    const response = await notificationPage(fixture, view, cursor);
    items.push(...response.items);
    cursor = response.next_cursor ?? undefined;
  } while (cursor);
  return items.filter((item) => item.issue_id === fixture.issue.id);
}

function issueRow(page: Page, title: string) {
  return notificationList(page).locator("li[data-notification-id]").filter({
    has: page.getByRole("link", { name: title, exact: true }),
  });
}

async function navigateView(page: Page, view: CollaborationNotificationView) {
  const loaded = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/me/collaboration-notifications" && url.searchParams.get("view") === view
      && response.request().method() === "GET";
  });
  await page.goto(notificationPath(view));
  expect((await loaded).status()).toBe(200);
  await expect(notificationList(page)).toBeVisible();
}

async function writeFromUI(page: Page, info: TestInfo, issueId: string, action: string, click: () => Promise<void>) {
  const responsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/me/collaboration-notifications/issues/${issueId}/${action}`
      && ["PUT", "POST"].includes(response.request().method()));
  await click();
  const response = await responsePromise;
  expect(response.status(), `${action} must persist through the real API`).toBe(200);
  const receipt = await response.json();
  await info.attach(`${action}-receipt`, { body: JSON.stringify(receipt, null, 2), contentType: "application/json" });
  return receipt;
}

test("recent collaboration inbox: attention groups, persistent pin, snooze, remind, archive and unarchive", async ({ page }, info) => {
  test.setTimeout(240_000);
  test.skip(!process.env.COLLABORATION_E2E_API_URL || !process.env.DATABASE_URL || !process.env.TASK_DATABASE_NAME,
    "Requires the allocated local API database and production Web server");
  const fixture = await seedCollaborationNotifications();
  const waitingTitle = `Waiting collaboration ${randomUUID().slice(0, 8)}`;
  await CollaborationIssueSchema.parseAsync(await fixture.records.source.requestJSON("/api/collaboration/issues", {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: {
      source_workspace_id: fixture.records.workspace.id,
      handler_user_id: fixture.records.viewerId,
      title: waitingTitle,
      description: "Assigned collaboration to exercise the waiting attention group.",
      ai_policy: "manual",
      attachment_ids: [],
    },
  }));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await authenticateCollaborationEditor(page, fixture.records.viewer.getToken()!);
  const target = issueRow(page, fixture.title);
  const waitingRow = issueRow(page, waitingTitle);

  await test.step("Three attention groups retain their semantic order and collapse independently", async () => {
    await navigateView(page, "all");
    await expect(target).toBeVisible();
    const list = notificationList(page);
    while (await list.getByRole("button", { name: "Load more", exact: true }).isVisible()) {
      const nextPage = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === "/api/me/collaboration-notifications" && url.searchParams.has("cursor");
      });
      await list.getByRole("button", { name: "Load more", exact: true }).click();
      expect((await nextPage).status()).toBe(200);
      await expect(list.getByRole("button", { name: "Loading notifications...", exact: true })).toHaveCount(0);
    }
    const actionRequired = list.locator('[data-collaboration-group="action_required"]');
    const waiting = list.locator('[data-collaboration-group="waiting"]');
    const other = list.locator('[data-collaboration-group="other"]');
    await expect(actionRequired).toBeVisible();
    await expect(waiting).toBeVisible();
    await expect(other).toBeVisible();
    await expect(issueRow(page, fixture.records.issue.title)).toHaveAttribute("data-collaboration-attention", "action_required");
    await expect(issueRow(page, fixture.records.issue.title)).toHaveAttribute("data-collaboration-attention-kind", "blocking");
    await expect(target).toHaveAttribute("data-collaboration-attention", "action_required");
    await expect(target).toHaveAttribute("data-collaboration-attention-kind", "decision");
    await expect(waitingRow).toHaveAttribute("data-collaboration-attention", "waiting");
    await expect(waitingRow).toHaveAttribute("data-collaboration-attention-kind", "follow_up");
    expect(await list.locator("[data-collaboration-group]").evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-collaboration-group")))).toEqual(["action_required", "waiting", "other"]);
    await waiting.click();
    await expect(waiting).toHaveAttribute("aria-expanded", "false");
    await expect(waitingRow).toHaveCount(0);
    await expect(issueRow(page, fixture.records.issue.title)).toBeVisible();
    await expect(target).toBeVisible();
    await waiting.click();
    await expect(waitingRow).toBeVisible();
    await page.screenshot({ path: info.outputPath("attention-groups.png") });
  });

  await test.step("Pin is persisted and stays ahead of action-required notifications after reload", async () => {
    const receipt = await writeFromUI(page, info, fixture.issue.id, "pin", () => target.getByRole("button", { name: "Pin", exact: true }).click());
    expect(receipt).toMatchObject({ group_id: fixture.issue.id, group_kind: "issue" });
    expect(receipt.pinned_at).toEqual(expect.any(String));
    expect(receipt.pin_revision).toBeGreaterThan(0);
    await expect.poll(async () => {
      const notifications = await issueNotifications(fixture, "all");
      return notifications.length > 0 && notifications.every((item) => item.pinned_at != null
        && item.pin_revision === receipt.pin_revision && compareInboxInstants(item.pinned_at, receipt.pinned_at) === 0);
    }).toBe(true);
    await page.reload();
    await expect(target.getByRole("button", { name: "Unpin", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(notificationList(page).locator("[data-collaboration-group]").first()).toHaveAttribute("data-collaboration-group", "pinned");
    await expect(notificationList(page).locator("li[data-notification-id]").first()).toContainText(fixture.title);
  });

  await test.step("Snooze removes a pinned group from All and survives a new page load", async () => {
    await target.getByRole("button", { name: "Snooze...", exact: true }).click();
    const receipt = await writeFromUI(page, info, fixture.issue.id, "snooze", () =>
      page.getByRole("group", { name: "Snooze notification", exact: true }).getByRole("button", { name: /^In 1 hour/ }).click());
    expect(receipt.group_id).toBe(fixture.issue.id);
    expect(Date.parse(receipt.snoozed_until)).toBeGreaterThan(Date.now());
    await expect(target).toHaveCount(0);
    expect(await issueNotifications(fixture, "all")).toEqual([]);
    const snoozed = await issueNotifications(fixture, "snoozed");
    expect(snoozed.length).toBeGreaterThan(1);
    expect(snoozed.every((item) => item.snoozed_until != null
      && compareInboxInstants(item.snoozed_until, receipt.snoozed_until) === 0 && item.pinned_at != null)).toBe(true);
    await navigateView(page, "snoozed");
    await expect(target.getByRole("button", { name: "Remind now", exact: true })).toBeVisible();
    await page.reload();
    await expect(target.getByRole("button", { name: "Change time...", exact: true })).toBeVisible();
  });

  await test.step("Remind now restores the persisted pin and the complete group", async () => {
    const receipt = await writeFromUI(page, info, fixture.issue.id, "unsnooze", () => target.getByRole("button", { name: "Remind now", exact: true }).click());
    expect(receipt).toMatchObject({ group_id: fixture.issue.id, snoozed_until: null });
    await expect(target).toHaveCount(0);
    expect(await issueNotifications(fixture, "snoozed")).toEqual([]);
    await navigateView(page, "all");
    await expect(target.getByRole("button", { name: "Unpin", exact: true })).toBeVisible();
    expect((await issueNotifications(fixture, "all")).length).toBeGreaterThan(1);
  });

  await test.step("Archive and unarchive operate on the whole issue and persist across reload", async () => {
    await writeFromUI(page, info, fixture.issue.id, "archive", () => target.getByRole("button", { name: "Archive", exact: true }).click());
    await expect(target).toHaveCount(0);
    expect(await issueNotifications(fixture, "all")).toEqual([]);
    await navigateView(page, "archived");
    await expect(target.getByRole("button", { name: "Unarchive", exact: true })).toBeVisible();
    await page.reload();
    await expect(target.getByRole("button", { name: "Unarchive", exact: true })).toBeVisible();
    await writeFromUI(page, info, fixture.issue.id, "unarchive", () => target.getByRole("button", { name: "Unarchive", exact: true }).click());
    await expect(target).toHaveCount(0);
    expect(await issueNotifications(fixture, "archived")).toEqual([]);
    await navigateView(page, "all");
    await expect(target).toBeVisible();
    await page.reload();
    await expect(target).toBeVisible();
    const restored = await issueNotifications(fixture, "all");
    expect(restored.length).toBeGreaterThan(1);
    expect(restored.every((item) => item.archived_at === null)).toBe(true);
    await writeFromUI(page, info, fixture.issue.id, "pin", () => target.getByRole("button", { name: "Unpin", exact: true }).click());
    await expect(target.getByRole("button", { name: "Pin", exact: true })).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    await expect(target.getByRole("button", { name: "Pin", exact: true })).toHaveAttribute("aria-pressed", "false");
  });
  expect(errors).toEqual([]);
});
