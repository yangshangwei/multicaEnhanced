import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { expect, type Page } from "@playwright/test";
import { InboxItemListSchema } from "../packages/core/api/schemas";
import { inboxPath } from "../packages/core/paths/account";
import {
  authenticate, callJSON, join, test, type Actor, type Issue,
} from "./fixtures/core-journeys";
import { nativeScreenshot, openDesktop } from "./fixtures/collaboration-native";

const row = (page: Page, issue: Issue) => page.getByRole("listitem").filter({
  has: page.getByRole("button", { name: issue.title, exact: true }),
});
const notices = async (owner: Actor, suffix = "") =>
  InboxItemListSchema.parse(await owner.api.requestJSON(`/api/inbox${suffix}`));

async function seed(owner: Actor, member: Actor) {
  await join(owner, member);
  const issues: Issue[] = [];
  for (const title of ["Pinned conversation", "Another update", "Currently reading"]) {
    const issue = await owner.api.createIssue(`${title} ${owner.workspace.slug}`, { status: "todo" }) as Issue;
    await callJSON(member, `/api/issues/${issue.id}/comments`, "POST", {
      content: `[@${owner.name}](mention://member/${owner.userId}) Please review this update.`,
    }, owner.workspace.id);
    issues.push(issue);
  }
  await expect.poll(async () => new Set((await notices(owner)).filter((item) =>
    issues.some((issue) => issue.id === item.issue_id)).map((item) => item.issue_id)).size).toBe(3);
  return issues as [Issue, Issue, Issue];
}

test("Inbox pins persist, share menu actions, preserve reading and recover failures", async ({ page, browser, owner, member }, info) => {
  test.setTimeout(180_000);
  const [target, other, reading] = await seed(owner, member);
  await authenticate(page, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const workspaceInbox = inboxPath({ source: "workspace", workspaceId: owner.workspace.id });
  await page.goto(workspaceInbox);
  await row(page, reading).getByRole("button", { name: reading.title, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(reading.id);
  const selectedURL = page.url();
  const original = (await notices(owner)).find((item) => item.issue_id === target.id)!;
  expect(original.read).toBe(false);
  await row(page, target).hover();
  await row(page, target).getByRole("button", { name: "Pin", exact: true }).click();
  await expect(row(page, target).getByRole("button", { name: "Unpin", exact: true, includeHidden: true })).toBeAttached();
  await expect(page.getByRole("button", { name: /^Pinned \d+$/ })).toHaveAttribute("aria-expanded", "true");
  expect(page.url()).toBe(selectedURL);
  const pinned = (await notices(owner)).find((item) => item.id === original.id)!;
  expect(pinned.pinned_at).toBeTruthy();
  expect(pinned.read).toBe(false);
  expect(pinned.issue_status).toBe(original.issue_status);

  // The second real browser client observes the persisted state and private updates.
  const secondContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const second = await secondContext.newPage();
  await authenticate(second, owner);
  try {
    await second.goto(workspaceInbox);
    await expect(row(second, target).getByRole("button", { name: "Unpin", exact: true, includeHidden: true })).toBeAttached();
    await page.reload();
    await expect(row(page, target).getByRole("button", { name: "Unpin", exact: true, includeHidden: true })).toBeAttached();
    expect(page.url()).toBe(selectedURL);

    // A new notification replaces the representative without losing the group pin.
    const previousNotifications = (await notices(owner)).filter((item) => item.issue_id === target.id);
    await callJSON(member, `/api/issues/${target.id}/comments`, "POST", {
      content: `[@${owner.name}](mention://member/${owner.userId}) A newer notification.`,
    }, owner.workspace.id);
    await expect.poll(async () => (await notices(owner)).filter((item) => item.issue_id === target.id).length)
      .toBeGreaterThan(previousNotifications.length);
    const newest = (await notices(owner)).find((item) => item.issue_id === target.id)!;
    await expect(row(page, target).getByRole("button", { name: target.title, exact: true }))
      .toHaveAttribute("data-inbox-selection", newest.id);
    expect((await notices(owner)).filter((item) => item.issue_id === target.id)
      .every((item) => item.pinned_at === pinned.pinned_at)).toBe(true);

    // Collapsing affects rows only; the selected issue and URL stay intact.
    await row(page, target).getByRole("button", { name: target.title, exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(target.id);
    const pinnedURL = page.url();
    const heading = page.getByRole("button", { name: /^Pinned \d+$/ });
    await heading.click();
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(row(page, target)).toHaveCount(0);
    expect(page.url()).toBe(pinnedURL);
    await expect(heading).toBeFocused();
    await row(page, other).getByRole("button", { name: other.title, exact: true }).focus();
    await page.keyboard.press("ArrowUp");
    await expect(row(page, reading).getByRole("button", { name: reading.title, exact: true })).toBeFocused();
    await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(reading.id);
    await heading.click();
    await expect(row(page, target)).toBeVisible();

    // The context action is the inverse of the quick action, without selecting.
    const beforeContextURL = page.url();
    await row(page, target).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Unpin", exact: true })).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
    await page.screenshot({ path: info.outputPath("web-context-menu.png") });
    await page.getByRole("menuitem", { name: "Unpin", exact: true }).click();
    await expect(row(page, target).getByRole("button", { name: "Pin", exact: true, includeHidden: true })).toBeAttached();
    expect(page.url()).toBe(beforeContextURL);
    await expect(row(second, target).getByRole("button", { name: "Pin", exact: true, includeHidden: true })).toBeAttached();
    await expect(heading).toHaveCount(0);

    // Failure does not move the row or silently report a successful persisted pin.
    const pinPattern = "**/api/inbox/*/pin";
    await page.route(pinPattern, (route) => route.fulfill({
      status: 500, contentType: "application/json", body: JSON.stringify({ error: "synthetic pin failure" }),
    }));
    await row(page, target).hover();
    await row(page, target).getByRole("button", { name: "Pin", exact: true }).click();
    await expect(page.getByText("Could not save this pin. Try again.", { exact: true })).toBeVisible();
    await expect(heading).toHaveCount(0);
    expect((await notices(owner)).find((item) => item.issue_id === target.id)?.pinned_at).toBeNull();
    await page.unroute(pinPattern);

    // Retry and keyboard activation move focus with the same message.
    const pinButton = row(page, target).getByRole("button", { name: "Pin", exact: true });
    await pinButton.focus();
    await page.keyboard.press("Enter");
    await expect(row(page, target).getByRole("button", { name: "Unpin", exact: true })).toBeFocused();
    await row(page, target).hover();
    await page.screenshot({ path: info.outputPath("web-pinned-hover.png") });
    await row(page, target).getByRole("button", { name: target.title, exact: true }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(row(page, reading).getByRole("button", { name: reading.title, exact: true })).toBeFocused();
    await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(reading.id);
    await heading.click();
    await row(page, other).hover();
    await row(page, other).getByRole("button", { name: "Pin", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(heading).toHaveAttribute("aria-expanded", "true");
    await expect(row(page, other).getByRole("button", { name: "Unpin", exact: true })).toBeFocused();
    expect(new URL(page.url()).searchParams.get("issue")).toBe(reading.id);
    expect(errors).toEqual([]);
  } finally {
    await secondContext.close();
  }
});

test("Touch row menu provides localized pin and unpin", async ({ browser, owner, member }, info) => {
  const [target] = await seed(owner, member);
  await owner.api.requestJSON("/api/me", { method: "PATCH", body: { language: "zh-Hans" } });
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await authenticate(page, owner);
  await context.addInitScript(() => {
    localStorage.setItem("multica-locale", "zh-Hans");
    document.cookie = "multica-locale=zh-Hans; path=/; SameSite=Lax";
  });
  try {
    await page.goto(`/${owner.workspace.slug}/inbox`);
    const targetRow = row(page, target);
    await targetRow.getByRole("button", { name: "通知操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "置顶", exact: true }).click();
    await expect(page.getByRole("button", { name: /^已置顶/ })).toBeVisible();
    await targetRow.getByRole("button", { name: "通知操作", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "取消置顶", exact: true })).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
    await page.screenshot({ path: info.outputPath("touch-zh-pin-menu.png") });
    await page.getByRole("menuitem", { name: "取消置顶", exact: true }).click();
    await expect(page.getByRole("button", { name: /^已置顶/ })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("Long Inbox keeps virtualized pin focus and keyboard navigation", async ({ page, owner, member }) => {
  test.setTimeout(180_000);
  await join(owner, member);
  const issues: Issue[] = [];
  for (let index = 0; index < 60; index++) {
    const issue = await owner.api.createIssue(`Virtual message ${index} ${owner.workspace.slug}`) as Issue;
    await callJSON(member, `/api/issues/${issue.id}/comments`, "POST", {
      content: `[@${owner.name}](mention://member/${owner.userId}) Please review.`,
    }, owner.workspace.id);
    issues.push(issue);
  }
  await expect.poll(async () => new Set((await notices(owner)).map((item) => item.issue_id)).size).toBe(60);
  const oldest = issues[0]!;
  const newest = issues.at(-1)!;
  await authenticate(page, owner);
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto(inboxPath({ source: "workspace", workspaceId: owner.workspace.id }));
  const list = page.getByRole("list", { name: "Inbox", exact: true });
  await row(page, newest).getByRole("button", { name: newest.title, exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(newest.id);
  await expect(row(page, oldest)).toHaveCount(0);
  await expect.poll(() => list.getByRole("listitem").count()).toBeLessThan(60);
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await row(page, oldest).hover();
  await row(page, oldest).getByRole("button", { name: "Pin", exact: true }).focus();
  await page.keyboard.press("Enter");
  const unpin = row(page, oldest).getByRole("button", { name: "Unpin", exact: true });
  await expect(unpin).toBeFocused();
  await expect(unpin).toBeInViewport();
  expect(new URL(page.url()).searchParams.get("issue")).toBe(newest.id);
  await page.keyboard.press("Enter");
  const pin = row(page, oldest).getByRole("button", { name: "Pin", exact: true });
  await expect(pin).toBeFocused();
  await expect(pin).toBeInViewport();
  expect(new URL(page.url()).searchParams.get("issue")).toBe(newest.id);
  await expect(page.getByRole("button", { name: /^Pinned \d+$/ })).toHaveCount(0);
  expect((await notices(owner)).filter((item) => item.issue_id === oldest.id).every((item) => !item.read)).toBe(true);

  // Cross several actual Virtuoso mount boundaries using only the keyboard.
  await row(page, oldest).getByRole("button", { name: oldest.title, exact: true }).focus();
  for (const issue of issues.slice(1, 26)) {
    await page.keyboard.press("ArrowUp");
    await expect(row(page, issue).getByRole("button", { name: issue.title, exact: true })).toBeFocused();
    await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(issue.id);
  }
  await expect.poll(() => list.getByRole("listitem").count()).toBeLessThan(60);
});

test("Native Desktop and Web share durable Inbox pin state", async ({ page, owner, member }, info) => {
  test.skip(!process.env.COLLABORATION_ELECTRON_RENDERER_URL, "Requires an explicitly built Desktop renderer");
  test.setTimeout(120_000);
  const [target] = await seed(owner, member);
  await authenticate(page, owner);
  await page.goto(`/${owner.workspace.slug}/inbox`);
  const profile = mkdtempSync(joinPath(tmpdir(), "inbox-pin-native-"));
  const native = await openDesktop(profile, { token: owner.api.getToken()! });
  try {
    await native.start();
    await expect(native.page.getByRole("navigation", { name: "Application navigation", exact: true })).toBeVisible();
    await native.page.evaluate((path) => window.dispatchEvent(
      new CustomEvent("multica:navigate", { detail: { path } }),
    ), `/${owner.workspace.slug}/inbox`);
    await expect(row(native.page, target)).toBeVisible();
    await row(page, target).hover();
    await row(page, target).getByRole("button", { name: "Pin", exact: true }).click();
    await expect(row(native.page, target).getByRole("button", { name: "Unpin", exact: true, includeHidden: true })).toBeAttached();
    await native.page.evaluate(async () => {
      const host = window as unknown as { desktopAPI: { appearance: { set(value: { colorMode: string; skin: string }): Promise<unknown> } } };
      await host.desktopAPI.appearance.set({ colorMode: "light", skin: "nord" });
    });
    await row(native.page, target).hover();
    await nativeScreenshot(native.app, native.page, info.outputPath("desktop-nord-pinned.png"));
    await row(native.page, target).click({ button: "right" });
    await expect(native.page.getByRole("menuitem", { name: "Unpin", exact: true })).toBeVisible();
    await expect(native.page.getByRole("menu")).toHaveCSS("opacity", "1");
    await nativeScreenshot(native.app, native.page, info.outputPath("desktop-nord-context.png"));
    await native.page.getByRole("menuitem", { name: "Unpin", exact: true }).click();
    await expect(row(page, target).getByRole("button", { name: "Pin", exact: true, includeHidden: true })).toBeAttached();
    await page.reload();
    await expect(page.getByRole("button", { name: /^Pinned \d+$/ })).toHaveCount(0);
    expect(native.errors).toEqual([]);
  } finally {
    await native.app.close();
  }
});
