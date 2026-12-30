import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { authenticateCollaborationEditor } from "./fixtures/collaboration-editing";
import { deepLink, nativeScreenshot, openDesktop } from "./fixtures/collaboration-native";
import { collaborationEventTimeout, collaborationMessagesTab, notificationList, notificationRow } from "./fixtures/collaboration-notifications";
import { openSidebarNavigation } from "./fixtures/sidebar-navigation";
import { clearUnifiedCollaborationUnread, readUnifiedEntry, seedUnifiedInbox } from "./fixtures/unified-inbox";
import { inboxPath, parseAccountPath } from "../packages/core/paths/account";

test.use({ actionTimeout: 15_000 });

function notificationGeometry(page: Page, notificationId: string) {
  return page.evaluate((id) => {
    const list = document.querySelector<HTMLElement>('[data-tab-scroll-root="account-notifications-list"]');
    const row = list?.querySelector<HTMLElement>(`[data-notification-id="${id}"]`) ?? null;
    const rect = (element: Element | null) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, top: box.top, right: box.right, bottom: box.bottom, left: box.left, width: box.width, height: box.height };
    };
    const style = (element: Element | null) => {
      if (!element) return null;
      const value = getComputedStyle(element);
      return {
        display: value.display, position: value.position, visibility: value.visibility, opacity: value.opacity,
        overflowY: value.overflowY, height: value.height, minHeight: value.minHeight, maxHeight: value.maxHeight,
        flex: value.flex, gridRow: value.gridRow, gridColumn: value.gridColumn, transform: value.transform,
      };
    };
    const ancestors: Record<string, unknown>[] = [];
    let parent = list?.parentElement ?? null;
    for (let depth = 0; parent && depth < 5; depth++, parent = parent.parentElement) {
      ancestors.push({
        tag: parent.tagName.toLowerCase(), className: typeof parent.className === "string" ? parent.className : "",
        rect: rect(parent), style: style(parent),
      });
    }
    return {
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      list: list ? {
        rect: rect(list), style: style(list), scrollTop: list.scrollTop,
        scrollHeight: list.scrollHeight, clientHeight: list.clientHeight,
        rowCount: list.querySelectorAll("[data-notification-id]").length,
      } : null,
      row: row ? {
        id: row.dataset.notificationId, rect: rect(row), style: style(row),
        index: [...(list?.querySelectorAll<HTMLElement>("[data-notification-id]") ?? [])].indexOf(row),
        selected: row.dataset.selected === "true",
      } : null,
      ancestors,
    };
  }, notificationId);
}

for (const platform of ["Web", "Desktop"] as const) {
  test(`${platform} unified inbox: oldest across pages, stable processed selection, scoped requests and history`, async ({ page: webPage }, info) => {
    test.setTimeout(240_000);
    test.skip(!process.env.COLLABORATION_E2E_API_URL || !process.env.DATABASE_URL || !process.env.TASK_DATABASE_NAME ||
      platform === "Desktop" && !process.env.COLLABORATION_ELECTRON_RENDERER_URL,
    "Requires the allocated task API database, production Web and built Electron renderer/preload");
    const fixture = await seedUnifiedInbox();
    const profile = platform === "Desktop" ? mkdtempSync(join(tmpdir(), "multica-unified-inbox-")) : null;
    let native: Awaited<ReturnType<typeof openDesktop>> | undefined;
    let page = webPage;
    const requests: { path: string; method: string; workspace: string | null; slug: string | null; at: number }[] = [];
    const failedWindows: number[] = [];
    const entryResponses: { status: number; body: unknown }[] = [];
    const collaborationPrivateResponses: { path: string; status: number; at: number }[] = [];
    const frames: { type: string; issueId?: string; at: number }[] = [];
    const issueSubscriptionFrames: { type: "subscribe" | "unsubscribe"; issueId: string; at: number }[] = [];
    const errors: string[] = [];
    const navigation: { url: string; at: string }[] = [];
    const requestFailures: { path: string; method: string; errorText: string | null }[] = [];
    const diagnosticFailures: string[] = [];
    const consoleMessages: { type: string; text: string }[] = [];
    const captures: Record<string, unknown>[] = [];
    let primaryError: unknown;
    const errorDetails = (error: unknown) => error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : { name: typeof error, message: String(error) };
    const retainSafely = async (step: string, action: () => Promise<void>) => {
      try { await action(); } catch (error) { diagnosticFailures.push(`${step}: ${JSON.stringify(errorDetails(error))}`); }
    };
    const retain = async (name: string, data: unknown) => {
      const path = info.outputPath(`${name}.json`);
      writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
      await info.attach(name, { contentType: "application/json", path });
    };
    const observe = () => {
      const observedPage = page;
      observedPage.on("framenavigated", (frame) => {
        if (frame === observedPage.mainFrame()) navigation.push({ url: frame.url(), at: new Date().toISOString() });
      });
      observedPage.on("close", () => navigation.push({ url: observedPage.url(), at: `closed ${new Date().toISOString()}` }));
      observedPage.on("crash", () => navigation.push({ url: observedPage.url(), at: `crashed ${new Date().toISOString()}` }));
      page.on("websocket", (socket) => socket.on("framereceived", (frame) => {
        try { const event = JSON.parse(String(frame.payload)); frames.push({ type: event.type, issueId: event.payload?.issue_id, at: performance.now() }); } catch { /* Non-JSON heartbeat. */ }
      }));
      page.on("websocket", (socket) => socket.on("framesent", (frame) => {
        try {
          const event = JSON.parse(String(frame.payload));
          if ((event.type === "subscribe" || event.type === "unsubscribe") && event.payload?.scope === "issue" && typeof event.payload.id === "string") {
            issueSubscriptionFrames.push({ type: event.type, issueId: event.payload.id, at: performance.now() });
          }
        } catch { /* Auth and non-JSON frames contain no subscription facts. */ }
      }));
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("requestfailed", (request) => requestFailures.push({
        path: new URL(request.url()).pathname, method: request.method(), errorText: request.failure()?.errorText ?? null,
      }));
      page.on("console", (message) => {
        if (message.type() === "error" || message.type() === "warning") consoleMessages.push({ type: message.type(), text: message.text() });
      });
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (!url.pathname.startsWith("/api/")) return;
        const headers = request.headers();
        requests.push({
          path: url.pathname + url.search, method: request.method(),
          workspace: headers["x-workspace-id"] ?? null, slug: headers["x-workspace-slug"] ?? null, at: performance.now(),
        });
      });
      page.on("response", async (response) => {
        const url = new URL(response.url());
        if (url.pathname === "/api/me/collaboration-notifications" && response.status() >= 400) failedWindows.push(response.status());
        if (url.pathname === "/api/me/inbox-entry") entryResponses.push({ status: response.status(), body: await response.json().catch(() => null) });
        if (url.pathname === `/api/collaboration/issues/${fixture.issue.id}` ||
          url.pathname.startsWith(`/api/collaboration/issues/${fixture.issue.id}/`)) {
          collaborationPrivateResponses.push({ path: url.pathname, status: response.status(), at: performance.now() });
        }
      });
    };
    try {
      if (profile) { native = await openDesktop(profile, { token: fixture.records.viewer.getToken()! }); page = native.page; }
      else await authenticateCollaborationEditor(page, fixture.records.viewer.getToken()!);
      observe();
      if (native) await native.start();
      const navigate = async (path: string) => {
        if (native) await page.evaluate((value) => window.dispatchEvent(new CustomEvent("multica:navigate", { detail: { path: value } })), path);
        else await page.goto(path);
      };
      const currentPath = () => native ? page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem("multica_tabs") ?? "null")?.state;
        return state?.activeScope === "account" ? state.accountGroup?.tabs[0]?.url ?? "" : "";
      }) : Promise.resolve(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash);
      const destination = async () => parseAccountPath(await currentPath());
      const selected = async (source: "workspace" | "collaboration", id: string) => expect.poll(destination).toMatchObject({
        view: "inbox", source, ...(source === "workspace" ? { issueId: id } : { notificationId: id }),
      });
      const history = async (direction: "back" | "forward") => {
        if (native) await page.locator('[data-slot="window-toolbar"]').getByRole("button", { name: direction === "back" ? "Go back" : "Go forward", exact: true }).click();
        else if (direction === "back") await page.goBack(); else await page.goForward();
      };
      const capture = async (name: string) => {
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        });
        const geometry = await page.evaluate(() => ({
          viewport: { width: innerWidth, height: innerHeight }, documentWidth: document.documentElement.scrollWidth,
          tabs: [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => {
            const box = tab.getBoundingClientRect();
            return { label: tab.textContent, left: box.left, right: box.right, scrollWidth: tab.scrollWidth, width: tab.clientWidth };
          }),
        }));
        expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewport.width + 1);
        for (const tab of geometry.tabs) {
          expect(tab.left).toBeGreaterThanOrEqual(0); expect(tab.right).toBeLessThanOrEqual(geometry.viewport.width + 1);
          expect(tab.scrollWidth).toBeLessThanOrEqual(tab.width + 1);
        }
        const path = info.outputPath(`${platform.toLowerCase()}-${name}.png`);
        if (native) await nativeScreenshot(native.app, page, path); else await page.screenshot({ path });
        captures.push({ name, ...geometry });
      };
      const resize = async (width: number, zoom = 1) => {
        if (native) {
          const window = await native.app.browserWindow(page);
          await window.evaluate((target, dimensions) => {
            target.webContents.setZoomFactor(dimensions.zoom);
            target.setContentSize(dimensions.width * dimensions.zoom, 960);
          }, { width, zoom });
          await window.dispose();
        } else await page.setViewportSize({ width, height: 844 });
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      };
      await resize(1440);
      if (native) await openSidebarNavigation(page);
      await navigate(`/${fixture.workspace.slug}/issues/${fixture.ordinary.id}`);
      await expect(page.getByRole("button", { name: fixture.ordinary.title, exact: true })).toBeVisible();
      await test.step("One sidebar entry locates the true oldest of 120 collaboration rows", async () => {
        const sidebar = await openSidebarNavigation(page);
        await expect(sidebar.getByRole("link", { name: "Collaboration notifications", exact: true })).toHaveCount(0);
        await expect(sidebar.getByRole("link", { name: "Inbox", exact: true })).toHaveCount(1);
        await sidebar.getByRole("link", { name: "Inbox", exact: true }).click();
        await selected("collaboration", fixture.oldestId);
        await expect(collaborationMessagesTab(page)).toHaveAttribute("aria-selected", "true");
        await expect(collaborationMessagesTab(page)).toHaveAccessibleName("Collaboration 120");
        await retain("oldest-collaboration-geometry", await notificationGeometry(page, fixture.oldestId));
        await expect(notificationRow(page, fixture.oldestId)).toBeInViewport();
        await expect(notificationRow(page, fixture.oldestId)).toHaveAttribute("data-selected", "true");
        await expect(page.locator(`#comment-${fixture.commentId}`)).toBeFocused();
        await expect(page.locator(`#comment-${fixture.commentId}`)).toContainText(fixture.commentBody);
        const target = await destination();
        expect(target?.view === "inbox" && target.windowPosition).toBeTruthy();
        expect(requests.some((request) => request.path.includes(`anchor=${fixture.oldestId}`))).toBe(true);
        expect(requests.filter((request) => request.path.includes("/api/me/collaboration-notifications?") && request.path.includes("cursor=")).length).toBe(0);
        await capture("oldest-collaboration");
      });
      const anchoredPath = await currentPath();
      await test.step("Explicit read, archive and refresh keep the processed target without repeated anchor failures", async () => {
        const row = notificationRow(page, fixture.oldestId);
        const [read] = await Promise.all([
          page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === `/api/me/collaboration-notifications/issues/${fixture.issue.id}/read`),
          row.getByRole("button", { name: "Mark read", exact: true }).click(),
        ]);
        expect(read.status()).toBe(200);
        expect(await read.json()).toMatchObject({ updated_count: 120, unread_count: 0 });
        await expect(row).toHaveCount(0);
        await selected("collaboration", fixture.oldestId);
        await expect.poll(async () => (await readUnifiedEntry(fixture.records.viewer, fixture.workspace.id)).collaboration.unread_count).toBe(0);
        const current = await fixture.records.source.requestJSON<{ lifecycle_epoch: string; write_context: { participant_epoch: string; account_epoch: string } }>(`/api/collaboration/issues/${fixture.issue.id}`);
        const frameStart = frames.length;
        await fixture.records.source.requestJSON(`/api/collaboration/issues/${fixture.issue.id}/comments`, { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
          content: "A real new notification must update its count without replacing the selected message.", parent_id: null,
          suppressed_target_ids: [], attachment_ids: [], target_versions: [], expected_lifecycle_epoch: current.lifecycle_epoch,
          expected_participant_epoch: current.write_context.participant_epoch, expected_account_epoch: current.write_context.account_epoch,
        } });
        await expect.poll(() => frames.slice(frameStart).some((frame) => frame.type === "collaboration:workbench_changed"), {
          timeout: collaborationEventTimeout,
        }).toBe(true);
        await expect(collaborationMessagesTab(page)).toHaveAccessibleName("Collaboration 1");
        await selected("collaboration", fixture.oldestId);
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await selected("collaboration", fixture.oldestId);
        await fixture.records.viewer.requestJSON(`/api/me/collaboration-notifications/${fixture.oldestId}/archive`, { method: "POST" });
        await page.reload();
        await selected("collaboration", fixture.oldestId);
        await expect(page.locator(`#comment-${fixture.commentId}`)).toContainText(fixture.commentBody);
        expect(await currentPath()).toBe(anchoredPath);
        expect(failedWindows).toEqual([]);
      });
      await test.step("Processed collaboration selection survives source switches and history with its stable position", async () => {
        const anchorReads = requests.filter((request) => request.path.includes(`anchor=${fixture.oldestId}`)).length;
        await page.getByRole("tab", { name: /^Workspace\s/ }).click();
        await expect.poll(destination).toMatchObject({ source: "workspace", workspaceId: fixture.workspace.id });
        const workspacePath = await currentPath();
        await collaborationMessagesTab(page).click();
        await selected("collaboration", fixture.oldestId);
        expect(await currentPath()).toBe(anchoredPath);
        await expect(page.locator(`#comment-${fixture.commentId}`)).toContainText(fixture.commentBody);
        await history("back");
        await expect.poll(currentPath).toBe(workspacePath);
        await history("forward");
        await selected("collaboration", fixture.oldestId);
        expect(await currentPath()).toBe(anchoredPath);
        await expect(page.locator(`#comment-${fixture.commentId}`)).toContainText(fixture.commentBody);
        expect(requests.filter((request) => request.path.includes(`anchor=${fixture.oldestId}`))).toHaveLength(anchorReads);
        expect(failedWindows).toEqual([]);
      });
      if (native && profile) await test.step("Native process restart restores the same processed account destination", async () => {
        await native!.app.close();
        native = undefined;
        native = await openDesktop(profile);
        page = native.page;
        observe();
        await native.start();
        await selected("collaboration", fixture.oldestId);
        expect(await currentPath()).toBe(anchoredPath);
        await expect(page.locator(`#comment-${fixture.commentId}`)).toContainText(fixture.commentBody);
      });
      await test.step("Ordinary opens auto-read once and workspace switches bind the entire request chain", async () => {
        await navigate(inboxPath({ source: "workspace", workspaceId: fixture.workspace.id, inboxFilter: "all", itemId: fixture.siblingNotice, issueId: fixture.ordinary.id }));
        await selected("workspace", fixture.ordinary.id);
        await expect(page.locator(`[data-inbox-selection="${fixture.siblingNotice}"]`)).toHaveAttribute("aria-current", "true");
        await expect.poll(async () => (await readUnifiedEntry(fixture.records.viewer, fixture.workspace.id)).workspace.unread_count).toBe(1);
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await selected("workspace", fixture.ordinary.id);
        await page.getByRole("combobox", { name: "Choose workspace", exact: true }).selectOption(fixture.secondWorkspace.id);
        await page.locator(`[data-inbox-selection="${fixture.secondNotice}"]`).click();
        await selected("workspace", fixture.secondIssue.id);
        await expect(page.locator(`[data-tab-scroll-root="main:${fixture.secondIssue.id}"]`).getByRole("button", { name: fixture.secondIssue.title, exact: true })).toBeVisible();
        await history("back");
        await expect.poll(destination).toMatchObject({ source: "workspace", workspaceId: fixture.secondWorkspace.id, issueId: null });
        await history("back");
        await selected("workspace", fixture.ordinary.id);
        await history("forward"); await history("forward");
        await selected("workspace", fixture.secondIssue.id);
        const ordinary = requests.filter((request) => request.path.startsWith(`/api/issues/${fixture.ordinary.id}`));
        const second = requests.filter((request) => request.path.startsWith(`/api/issues/${fixture.secondIssue.id}`));
        expect(ordinary.length).toBeGreaterThan(0); expect(second.length).toBeGreaterThan(0);
        expect(ordinary.every((request) => request.workspace === fixture.workspace.id && !request.slug)).toBe(true);
        expect(second.every((request) => request.workspace === fixture.secondWorkspace.id && !request.slug)).toBe(true);
        expect(requests.filter((request) => /^\/api\/(collaboration\/|me\/inbox-entry|me\/collaboration-notifications)/.test(request.path)).every((request) => request.workspace === null && request.slug === null)).toBe(true);
        await capture("workspace-isolation");
      });
      await test.step("A manual source change wins against an in-flight automatic entry", async () => {
        let release!: () => void;
        const gate = new Promise<void>((done) => { release = done; });
        let arrived!: () => void;
        const entered = new Promise<void>((done) => { arrived = done; });
        await page.route("**/api/me/inbox-entry?*", async (route) => { const response = await route.fetch(); arrived(); await gate; await route.fulfill({ response }); }, { times: 1 });
        try {
          await navigate(inboxPath({ workspaceId: fixture.workspace.id }));
          await entered;
          await page.getByRole("tab", { name: /^Workspace\s/ }).click();
        } finally { release(); }
        await expect.poll(destination).toMatchObject({ source: "workspace", workspaceId: fixture.workspace.id });
        await expect(page.getByRole("tab", { name: /^Workspace\s/ })).toHaveAttribute("aria-selected", "true");
      });
      await navigate(anchoredPath);
      await selected("collaboration", fixture.oldestId);
      await test.step("Compact detail and native deep links preserve the same explicit message", async () => {
        if (native) await deepLink(native.app, anchoredPath);
        await resize(1024); await capture("1024-collaboration");
        await resize(375, 2);
        await selected("collaboration", fixture.oldestId);
        await expect(notificationList(page)).toBeHidden();
        const back = page.getByRole("link", { name: "Back to notifications", exact: true });
        // DOM visibility alone misses a return action scrolled out by the
        // focused comment; focusing it would mask the regression.
        await expect(back).toBeInViewport();
        await capture("compact-detail");
        await back.focus();
        await page.keyboard.press("Enter");
        await expect(notificationList(page)).toBeVisible();
        await expect(notificationList(page)).toBeFocused();
        await capture("compact-list");
        await navigate(inboxPath({ source: "workspace", workspaceId: fixture.workspace.id, inboxFilter: "all", itemId: fixture.siblingNotice, issueId: fixture.ordinary.id }));
        await selected("workspace", fixture.ordinary.id);
        await expect(page.getByRole("button", { name: fixture.ordinary.title, exact: true })).toBeVisible();
        await page.locator("[data-inbox-page]").getByRole("button", { name: "Inbox", exact: true }).click();
        await expect(page.locator(`[data-inbox-selection="${fixture.siblingNotice}"]`)).toBeInViewport();
        await expect(page.locator('[data-slot="sidebar-trigger"]:visible')).toHaveCount(1);
        const filters = page.locator("[data-inbox-page] button[aria-pressed]").and(page.getByRole("button", { name: /^(All|Unread|Snoozed|Archived)$/ }));
        await expect(filters).toHaveCount(4);
        for (const filter of await filters.all()) await expect(filter).toBeInViewport();
        for (const name of ["Filter inbox", "Inbox bulk actions"]) {
          const action = page.getByRole("button", { name, exact: true });
          await expect(action).toBeInViewport();
          await action.click();
          await expect(page.getByRole("menu")).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(page.getByRole("menu")).toHaveCount(0);
        }
        await capture("compact-workspace-list");
      });
      await test.step("Permission revocation clears the selected private detail after a real account event", async () => {
        await navigate(anchoredPath);
        await expect(page.locator(`#comment-${fixture.commentId}`)).toContainText(fixture.commentBody);
        const current = await fixture.records.source.requestJSON<{ collaboration_revision: string; lifecycle_epoch: string;
          write_context: { participant_epoch: string; account_epoch: string } }>(`/api/collaboration/issues/${fixture.issue.id}`);
        const frameStart = frames.length;
        const revokeStartedAt = performance.now();
        await fixture.records.source.requestJSON(`/api/collaboration/issues/${fixture.issue.id}/participants/${fixture.records.viewerId}/remove`, {
          method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
            expected_collaboration_revision: current.collaboration_revision, expected_lifecycle_epoch: current.lifecycle_epoch,
            expected_participant_epoch: current.write_context.participant_epoch, expected_account_epoch: current.write_context.account_epoch,
          },
        });
        await expect.poll(() => frames.slice(frameStart).some((frame) => frame.type === "collaboration:access_changed" && frame.issueId === fixture.issue.id), {
          timeout: collaborationEventTimeout,
        }).toBe(true);
        await expect(page.locator(`#comment-${fixture.commentId}`)).toHaveCount(0);
        await expect(page.getByRole("heading", { name: fixture.title, exact: true })).toHaveCount(0);
        await expect(page.getByText("You no longer have access to this issue.", { exact: true })).toBeVisible();
        await selected("collaboration", fixture.oldestId);
        const redactedEntry = await readUnifiedEntry(fixture.records.viewer, fixture.workspace.id);
        expect(redactedEntry.collaboration.oldest_unread?.notification).toMatchObject({
          can_open: false, issue_id: null, issue_title: null, source_kind: "issue", source_id: null,
        });
        expect(redactedEntry.collaboration.oldest_unread?.notification).not.toHaveProperty("run_id");
        expect(redactedEntry.collaboration.oldest_unread?.notification).not.toHaveProperty("information_preview");
        const accessChangedAt = frames.slice(frameStart).find((frame) =>
          frame.type === "collaboration:access_changed" && frame.issueId === fixture.issue.id)?.at;
        expect(accessChangedAt).toBeGreaterThanOrEqual(revokeStartedAt);
        await expect.poll(() => collaborationPrivateResponses.some((response) =>
          response.path === `/api/collaboration/issues/${fixture.issue.id}` && response.status === 404 &&
          response.at >= revokeStartedAt)).toBe(true);
        await page.waitForTimeout(300);
        const deniedAt = Math.min(...collaborationPrivateResponses.filter((response) =>
          response.path === `/api/collaboration/issues/${fixture.issue.id}` && response.status === 404 &&
          response.at >= revokeStartedAt).map((response) => response.at));
        expect(requests.filter((request) => request.at > deniedAt && request.method === "GET" &&
          (request.path.split("?")[0] === `/api/collaboration/issues/${fixture.issue.id}` ||
            request.path.split("?")[0]?.startsWith(`/api/collaboration/issues/${fixture.issue.id}/`)))).toEqual([]);
        expect(collaborationPrivateResponses.filter((response) => response.at > deniedAt &&
          (response.path === `/api/collaboration/issues/${fixture.issue.id}` ||
            response.path.startsWith(`/api/collaboration/issues/${fixture.issue.id}/`)) &&
          response.status < 400)).toEqual([]);
        expect(issueSubscriptionFrames.filter((frame) =>
          frame.at >= Math.min(deniedAt, accessChangedAt!) && frame.type === "subscribe" && frame.issueId === fixture.issue.id)).toEqual([]);
      });
      await test.step("Workspace-only fresh entry ignores this fixture's processed collaboration history", async () => {
        expect(await clearUnifiedCollaborationUnread(fixture)).toBeGreaterThan(0);
        const entry = await readUnifiedEntry(fixture.records.viewer, fixture.workspace.id);
        expect(entry.collaboration).toMatchObject({ unread_count: 0, oldest_unread: null });
        expect(entry.workspace).toMatchObject({
          unread_count: 1, oldest_unread: { id: fixture.nextNotice, item: { issue_id: fixture.nextIssue.id } },
        });
        const sidebar = await openSidebarNavigation(page);
        await sidebar.getByRole("link", { name: "Inbox", exact: true }).click();
        await selected("workspace", fixture.nextIssue.id);
        await resize(1440);
        // Opening the sole unread workspace item auto-reads it, settling the tab counter to 0.
        await expect(page.getByRole("tab", { name: /^Workspace\s/ })).toHaveAccessibleName("Workspace 0");
        await expect(collaborationMessagesTab(page)).toHaveAccessibleName("Collaboration 0");
      });
      await test.step("Fresh entry temporarily bypasses advanced filters and restores the saved preference on request", async () => {
        // Step 9 auto-read nextNotice when opening it; mark it unread again via the real API
        // so fresh entry exercises unread filter-bypass and restore.
        fixture.records.viewer.setWorkspaceId(fixture.workspace.id);
        fixture.records.viewer.setWorkspaceSlug(fixture.workspace.slug);
        await fixture.records.viewer.requestJSON(`/api/inbox/${fixture.nextNotice}/unread`, { method: "POST" });
        await navigate(inboxPath({ source: "workspace", workspaceId: fixture.workspace.id, inboxFilter: "all" }));
        await expect(page.locator(`[data-inbox-selection="${fixture.nextNotice}"]`)).toBeInViewport();
        await page.getByRole("button", { name: "Filter inbox", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Status/ }).click();
        await page.getByRole("menuitemcheckbox", { name: /^Done/ }).click();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(page.getByText("No notifications match your filters", { exact: true })).toBeVisible();
        const sidebar = await openSidebarNavigation(page);
        await sidebar.getByRole("link", { name: "Inbox", exact: true }).click();
        await selected("workspace", fixture.nextIssue.id);
        await expect(page.locator(`[data-inbox-selection="${fixture.nextNotice}"]`)).toBeInViewport();
        const restore = page.getByRole("button", { name: "Restore filters", exact: true });
        await expect(restore).toBeVisible();
        await capture("saved-filter-bypass");
        await restore.click();
        await expect(restore).toHaveCount(0);
        await expect(page.getByText("No notifications match your filters", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "1 active filter", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Status/ }).click();
        await expect(page.getByRole("menuitemcheckbox", { name: /^Done/ })).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("Escape");
        await page.getByRole("menuitem", { name: "Clear filters", exact: true }).click();
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(page.locator(`[data-inbox-selection="${fixture.nextNotice}"]`)).toBeInViewport();
      });
      await test.step("English and Chinese themes keep both sources usable by keyboard", async () => {
        for (const locale of ["en", "zh-Hans"] as const) {
          if (locale === "zh-Hans") {
            await fixture.records.viewer.requestJSON("/api/me", { method: "PATCH", body: { language: locale } });
            await page.addInitScript((language) => {
              localStorage.setItem("multica-locale", language);
              document.cookie = `multica-locale=${language}; path=/; SameSite=Lax`;
            }, locale);
            await page.reload();
            await expect(page.getByRole("tab", { name: /^工作空间\s/ })).toBeVisible();
            await expect.poll(destination).toMatchObject({ source: "workspace" });
          }
          const labels = locale === "en"
            ? { workspace: "Workspace", collaboration: "Collaboration", search: "Search", bulk: "Inbox bulk actions", light: "Switch to Light Theme", dark: "Switch to Dark Theme" }
            : { workspace: "工作空间", collaboration: "协作", search: "搜索", bulk: "收件箱批量操作", light: "切换到浅色主题", dark: "切换到深色主题" };
          for (const theme of ["light", "dark"] as const) {
            await resize(1440);
            // Theme is an application preference owned by the workspace shell's
            // existing command palette; set it there, then inspect the same
            // preference on the account-scoped Inbox route.
            await navigate(`/${fixture.workspace.slug}/issues/${fixture.ordinary.id}`);
            await expect(page.getByRole("button", { name: fixture.ordinary.title, exact: true })).toBeVisible();
            await page.keyboard.press("ControlOrMeta+k");
            const palette = page.getByRole("dialog", { name: labels.search, exact: true });
            await expect(palette).toBeVisible();
            await palette.getByRole("combobox").fill(labels[theme]);
            const command = palette.getByRole("option", { name: new RegExp(`^${labels[theme]}`) });
            await expect(command).toBeVisible();
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("Enter");
            await expect(palette).toHaveCount(0);
            await expect.poll(() => page.evaluate((value) => document.documentElement.classList.contains(value), theme)).toBe(true);
            await navigate(inboxPath({ source: "workspace", workspaceId: fixture.workspace.id, inboxFilter: "all" }));
            const workspaceTab = page.getByRole("tab", { name: new RegExp(labels.workspace) });
            await expect(workspaceTab).toBeVisible();
            await capture(`${locale}-${theme}-wide-workspace`);
            const bulk = page.getByRole("button", { name: labels.bulk, exact: true });
            await bulk.focus(); await page.keyboard.press("Enter");
            await expect(page.getByRole("menu")).toBeVisible();
            await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="menu"]')))).toBe(true);
            await page.keyboard.press("Escape"); await expect(bulk).toBeFocused();
            await resize(375, 2);
            await capture(`${locale}-${theme}-compact-workspace`);
            const collaborationTab = page.getByRole("tab", { name: new RegExp(labels.collaboration) });
            await collaborationTab.focus(); await page.keyboard.press("Enter");
            await expect.poll(destination).toMatchObject({ view: "inbox", source: "collaboration" });
            const restored = await destination();
            if (restored?.view === "inbox" && restored.notificationId) {
              expect(restored.notificationId).toBe(fixture.oldestId);
              await expect(notificationList(page)).toBeHidden();
              await expect(page.locator(`#comment-${fixture.commentId}`)).toHaveCount(0);
              const back = page.getByRole("link", { name: locale === "en" ? "Back to notifications" : "返回通知列表", exact: true });
              await expect(back).toBeInViewport();
              await back.focus(); await page.keyboard.press("Enter");
              await expect(notificationList(page)).toBeFocused();
            }
            await expect(collaborationTab).toHaveAttribute("aria-selected", "true");
            await capture(`${locale}-${theme}-compact-collaboration`);
            await workspaceTab.focus(); await page.keyboard.press("Enter");
            await expect(workspaceTab).toHaveAttribute("aria-selected", "true");
          }
        }
      });
      expect(failedWindows).toEqual([]); expect(errors).toEqual([]);
      await retain("unified-inbox-evidence", { platform, requests, frames, failedWindows, anchoredPath, captures });
    } catch (error) {
      primaryError = error;
      if (!page.isClosed()) {
        await retainSafely("failure-state", async () => {
          let renderedState: unknown = null;
          try {
            renderedState = await page.evaluate(() => ({
              url: location.href, text: document.body.innerText,
              tabs: JSON.parse(localStorage.getItem("multica_tabs") ?? "null"),
              focus: document.activeElement === document.body ? "body" : document.activeElement?.outerHTML,
            }));
          } catch (diagnosticError) {
            diagnosticFailures.push(`failure-state page evaluation: ${JSON.stringify(errorDetails(diagnosticError))}`);
          }
          await retain("unified-inbox-failure-state", {
            platform, primaryError: errorDetails(error), url: page.url(), renderedState, navigation, requestFailures,
            oldestNotificationGeometry: await notificationGeometry(page, fixture.oldestId),
          });
        });
        const path = info.outputPath(`${platform.toLowerCase()}-failure.png`);
        await retainSafely("failure-screenshot", async () => {
          if (native) await nativeScreenshot(native.app, page, path); else await page.screenshot({ path });
        });
      }
      throw error;
    } finally {
      await retainSafely("observations", async () => retain("unified-inbox-observations", {
        platform, primaryError: primaryError === undefined ? null : errorDetails(primaryError),
        requests, requestFailures, navigation, frames, issueSubscriptionFrames, entryResponses, failedWindows, errors, consoleMessages, captures, diagnosticFailures,
      }));
      if (native) await retainSafely("Electron cleanup", () => native!.app.close());
      if (profile) {
        try { rmSync(profile, { recursive: true, force: true }); } catch (error) {
          diagnosticFailures.push(`profile cleanup: ${JSON.stringify(errorDetails(error))}`);
        }
      }
      if (diagnosticFailures.length > 0) {
        info.annotations.push({ type: "unified-inbox-diagnostic-errors", description: diagnosticFailures.join("\n") });
        if (primaryError === undefined) throw new Error(`Unified inbox evidence or cleanup failed:\n${diagnosticFailures.join("\n")}`);
      }
    }
  });
}
