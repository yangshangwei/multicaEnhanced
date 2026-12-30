import { test, expect } from "@playwright/test";
import { authenticateCollaborationEditor } from "./fixtures/collaboration-editing";
import { revealCollaborationDisclosure } from "./fixtures/collaboration-disclosures";
import { attachRecordedChild, detachRecordedChild,  recordedAccountPath,
  removeRecordViewer, seedCollaborationRecordJourney } from "./fixtures/collaboration-records";
import { collaborationEventTimeout, collaborationMessagesTab, expectNotificationWindowPath, openCollaborationNotifications, notificationList, notificationPath } from "./fixtures/collaboration-notifications";

test("Web preserves ordinary child references and sends retained run links to the human task", async ({ page, browser }, testInfo) => {
  test.setTimeout(180_000);
  const apiUrl = process.env.COLLABORATION_E2E_API_URL;
  test.skip(!apiUrl || !process.env.DATABASE_URL || !process.env.NEXT_PUBLIC_API_URL,
    "Requires the task-owned collaboration API/database and production Web");
  for (const value of [apiUrl!, process.env.DATABASE_URL!, process.env.NEXT_PUBLIC_API_URL!]) {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(value).hostname);
  }
  expect(new URL(process.env.NEXT_PUBLIC_API_URL!).origin).toBe(new URL(apiUrl!).origin);
  const fixture = await seedCollaborationRecordJourney();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await authenticateCollaborationEditor(page, fixture.member.getToken()!);
  await page.goto(`/${fixture.workspace.slug}/issues/${fixture.issue.id}`);
  await expect(page.getByRole("heading", { name: fixture.issue.title, exact: true })).toBeVisible();
  await revealCollaborationDisclosure(page, "Sub-issues");
  const children = page.getByRole("region", { name: "Sub-issues", exact: true });
  const childLink = children.getByRole("link", { name: `${fixture.child.identifier} ${fixture.child.title}`, exact: true });
  await expect(childLink).toHaveAttribute("href", `/${fixture.workspace.slug}/issues/${fixture.child.id}`);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Sub-issues", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Edit source fields", exact: true })).toHaveCount(0);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.bringToFront();
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  const sharedLink = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(sharedLink).pathname + new URL(sharedLink).search).toBe(recordedAccountPath(fixture));
  await page.screenshot({ path: testInfo.outputPath("web-record-source-children.png"), animations: "disabled" });
  await page.goto(`/${fixture.workspace.slug}/issues/${fixture.issue.id}#run-${fixture.runId}`);
  await expect(page).toHaveURL(new RegExp(`/${fixture.workspace.slug}/issues/${fixture.issue.identifier}#run-${fixture.runId}$`));
  await expect(page.locator("#description")).toBeFocused();
  await expect(page.getByRole("region", { name: "AI execution", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  const runLink = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(runLink).hash).toBe("#description");
  await page.goto(`/${fixture.workspace.slug}/issues/${fixture.issue.id}`);
  await revealCollaborationDisclosure(page, "Sub-issues");
  await expect(childLink).toBeVisible();

  const outsideContext = await browser.newContext();
  try {
    const outside = await outsideContext.newPage();
    const catalogRequests: string[] = [];
    const frames: { type: string; payload?: Record<string, unknown>; at: number }[] = [];
    outside.on("pageerror", (error) => errors.push(error.message));
    outside.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/(issues|members|projects|properties|labels)(\/|$)/.test(path)) catalogRequests.push(path);
    });
    outside.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
      try { frames.push({ ...JSON.parse(payload.toString()), at: performance.now() }); } catch { /* Ignore non-JSON heartbeats. */ }
    }));
    await authenticateCollaborationEditor(outside, fixture.viewer.getToken()!);
    await outside.goto(sharedLink);
    await revealCollaborationDisclosure(outside, "Sub-issues");
    const outsideChildren = outside.getByRole("region", { name: "Sub-issues", exact: true });
    await expect(outsideChildren.getByText(fixture.child.title, { exact: true })).toBeVisible();
    await expect(outsideChildren.getByRole("link")).toHaveCount(0);
    await expect(outside.getByText("PRIVATE_ORDINARY_CHILD_BODY_DO_NOT_PROJECT", { exact: true })).toHaveCount(0);
    await expect.poll(() => frames.some((frame) => frame.type === "subscribe_ack" && frame.payload?.scope === "issue" && frame.payload.id === fixture.issue.id)).toBe(true);
    const before = await fixture.source.requestJSON<{ collaboration_revision: string }>(`/api/collaboration/issues/${fixture.issue.id}`);

    await childLink.click();
    await expect(page).toHaveURL(new RegExp(`/${fixture.workspace.slug}/issues/${fixture.child.identifier}$`));
    await detachRecordedChild(page);
    await expect(outsideChildren.getByText(fixture.child.title, { exact: true })).toHaveCount(0, { timeout: 5000 });
    await attachRecordedChild(page, fixture);
    await expect(outsideChildren.getByText(fixture.child.title, { exact: true })).toBeVisible({ timeout: 5000 });
    const hints = frames.filter((frame) => frame.type === "collaboration:children_changed");
    expect(hints.length).toBeGreaterThanOrEqual(2);
    for (const hint of hints) expect(hint.payload).toEqual({ issue_id: fixture.issue.id });
    expect(await fixture.source.requestJSON(`/api/collaboration/issues/${fixture.issue.id}`)).toMatchObject({ collaboration_revision: before.collaboration_revision });

    await outside.reload();
    await revealCollaborationDisclosure(outside, "Sub-issues");
    await expect(outsideChildren.getByText(fixture.child.title, { exact: true })).toBeVisible();
    await outside.keyboard.press("Escape");
    await expect(outside.getByRole("dialog", { name: "Sub-issues", exact: true })).toBeHidden();
    const notificationsList = await openCollaborationNotifications(outside, "all");
    const notification = notificationsList.locator("[data-notification-id]").filter({ has: outside.getByText("AI execution failed", { exact: true }) });
    await expect(notification).toHaveCount(1);
    const notificationId = await notification.getAttribute("data-notification-id");
    const notificationLink = notification.getByRole("link", { name: fixture.issue.title, exact: true });
    const href = await notificationLink.getAttribute("href");
    if (!notificationId || !href) throw new Error("The recorded result notification has no exact destination");
    const selectedUrl = new URL(href, outside.url());
    expect(selectedUrl.pathname + selectedUrl.search + selectedUrl.hash).toBe(notificationPath("all", notificationId, fixture.issue.id, `#run-${fixture.runId}`));
    await notificationLink.click();
    await expectNotificationWindowPath(async () => {
      const url = new URL(outside.url());
      return url.pathname + url.search + url.hash;
    }, "all", notificationId, fixture.issue.id, `#run-${fixture.runId}`);
    await expect(outside.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    await expect(collaborationMessagesTab(outside)).toHaveAttribute("aria-selected", "true");
    await expect(notification).toHaveAttribute("data-selected", "true");
    await expect(notificationsList).toBeVisible();
    await expect(outside.locator('[data-slot="popover-content"]').filter({ has: outside.getByText("Notifications", { exact: true }) })).toHaveCount(0);
    await expect(outside.locator("#description")).toBeFocused();
    await expect(outside.getByRole("region", { name: "Run records", exact: true })).toHaveCount(0);
    await outside.setViewportSize({ width: 390, height: 844 });
    await expect(notificationList(outside)).toBeHidden();
    await expect(outside.getByRole("link", { name: "Back to notifications", exact: true })).toBeVisible();
    expect(await outside.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await outside.screenshot({ path: testInfo.outputPath("web-history-task-narrow.png"), animations: "disabled" });
    await outside.locator("#description").evaluate((element) => {
      const range = document.createRange(); range.selectNodeContents(element);
      const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await expect(outside.getByText("Create sub-issue from here", { exact: true })).toHaveCount(0);
    expect(catalogRequests).toEqual([]);
    expect(await outside.evaluate((input) => Object.values(localStorage).some((value) => value.includes(input)), fixture.input)).toBe(false);

    const frameStart = frames.length;
    const removalStarted = performance.now();
    await removeRecordViewer(fixture);
    // The outbox can poll every 10 seconds when idle. Check the real event
    // separately so the UI still has its usual deadline to clear the detail.
    const accessChanged = () => frames.slice(frameStart).find((frame) =>
      frame.type === "collaboration:access_changed" && frame.payload?.issue_id === fixture.issue.id);
    await expect.poll(() => accessChanged()?.at, { timeout: collaborationEventTimeout }).toBeDefined();
    await expect(outside.locator('[data-tab-scroll-root="account-detail"]').getByText("Issue unavailable", { exact: true })).toBeVisible();
    await expect(outside.getByText(fixture.input, { exact: true })).toHaveCount(0);
    await expect(outside.getByRole("region", { name: "Run records", exact: true })).toHaveCount(0);
    await outside.goto(sharedLink);
    await expect(outside.getByText("You no longer have access to this issue.", { exact: true })).toBeVisible();
    await outside.reload();
    await expect(outside.getByText("You no longer have access to this issue.", { exact: true })).toBeVisible();
    const denied = await fetch(`${apiUrl}/api/collaboration/issues/${fixture.issue.id}/runs/${fixture.runId}/records`, { headers: { Authorization: `Bearer ${fixture.viewer.getToken()!}` } });
    expect(denied.status).toBe(404);
    const notifications = await fixture.viewer.requestJSON<{ items: { kind: string; can_open: boolean; run_id?: string }[] }>("/api/me/collaboration-notifications");
    const oldResult = notifications.items.find((item) => item.kind === "ai_failed");
    expect(oldResult).toMatchObject({ can_open: false });
    expect(oldResult?.run_id).toBeUndefined();
    await testInfo.attach("record-journey-evidence", { contentType: "application/json", body: JSON.stringify({ issueId: fixture.issue.id,
      childId: fixture.child.id, groupId: fixture.groupId, representativeRunId: fixture.runId, sharedLink, childrenHints: hints,
      accessChangedMs: Math.round(accessChanged()!.at - removalStarted),
      notificationHref: selectedUrl.href,
      catalogRequests, recordSource: "seeded retained source history; runtime ingestion verified separately", pageErrors: errors }, null, 2) });
  } finally { await outsideContext.close(); }
  expect(errors).toEqual([]);
});
