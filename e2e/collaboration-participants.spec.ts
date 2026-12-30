import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { expect, test, type Route } from "@playwright/test";
import type { CollaborationIssue, CollaborationOperation } from "@multica/core/collaboration";
import { selectCollaborationRecipient } from "./fixtures/collaboration-offline-handoff";
import { commentThroughUI, gapWorkflowObservations } from "./fixtures/collaboration-human-workflow";
import { chooseView } from "./fixtures/collaboration-source-surface";
import { removeParticipantInUI } from "./fixtures/collaboration-business-scenarios";
import { createParticipantIssue, issuePath, openParticipants, participantCopy, participantContrast, participantGeometry, participantPage, participantsFixture, selectParticipantRemoval, settleParticipantPaint, showParticipantIssue } from "./fixtures/collaboration-participants";

test.use({ actionTimeout: 15_000, trace: "off", screenshot: "only-on-failure" });
test.beforeEach(() => test.skip(process.env.E2E_PASSWORD_AUTH !== "1", "Requires the isolated password API and production Web"));

// The pure authority/recovery matrix stays in Core. These cases own real
// Chromium geometry, animation focus handoff and the actual source form.
test("Participants A real 20-person bilingual theme and touch matrix", async ({ browser }, info) => {
  test.setTimeout(240_000);
  const fixture = await participantsFixture();
  const evidence: unknown[] = [];
  for (const locale of ["en", "zh-Hans"] as const) for (const theme of ["light", "dark"] as const) for (const width of [1360, 390, 320]) {
    const { page, context } = await participantPage(browser, fixture, { width, locale, theme });
    const copy = participantCopy(locale); const reads: string[] = []; const errors: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname === `${issuePath(fixture.roster.id)}/participants`) reads.push(request.method()); });
    page.on("pageerror", error => errors.push(error.message));
    try {
      // The initial comments read removes the temporary unknown-discussion
      // notice above these sections. It is not a roster-induced layout shift.
      const waitForRead = (resource: "comments" | "participants") => page.waitForResponse(response =>
        response.request().method() === "GET" && new URL(response.url()).pathname === `${issuePath(fixture.roster.id)}/${resource}` && response.status() === 200);
      const noComments = page.locator("#discussion").getByText(copy.detail.noComments, { exact: true });
      await Promise.all([waitForRead("comments"), showParticipantIssue(page, fixture.roster)]);
      await expect(noComments).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      const trigger = page.getByRole("button", { name: copy.participants.title, exact: true, includeHidden: true });
      await expect(trigger).toBeVisible(); expect(reads).toEqual([]);
      await expect(trigger).not.toHaveAttribute("aria-describedby");
      const coordinates = () => page.evaluate(() => {
        const top = (selector: string) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) throw new Error(`Required detail section is missing: ${selector}`);
          const scroll = element.closest<HTMLElement>("[data-tab-scroll-root]");
          return element.getBoundingClientRect().top + (scroll?.scrollTop ?? window.scrollY);
        };
        return { description: top("#description"), delivery: top("#delivery") };
      });
      const settledCoordinates = async () => {
        await settleParticipantPaint(page);
        let sample = await coordinates(), stableSamples = 0;
        await expect.poll(async () => {
          await settleParticipantPaint(page);
          const current = await coordinates();
          stableSamples = current.description === sample.description && current.delivery === sample.delivery ? stableSamples + 1 : 0;
          sample = current;
          return stableSamples;
        }, { intervals: [100], message: "Both detail sections must settle before measuring" }).toBeGreaterThanOrEqual(3);
        return sample;
      };
      const baseline = await settledCoordinates();
      const before = baseline.description;
      const deliveryBefore = baseline.delivery;
      const triggerBefore = await trigger.boundingBox();
      if (width < 768) await trigger.tap(); else { await trigger.focus(); await page.keyboard.press("Enter"); }
      const popup = page.getByRole("dialog", { name: copy.participants.title, exact: true });
      const list = popup.getByRole("list", { name: copy.participants.title, exact: true });
      await expect(list.locator("[data-participant-id]")).toHaveCount(20);
      await expect(trigger).toHaveAccessibleDescription(new RegExp("20"));
      expect(reads.length).toBeGreaterThan(0);
      await expect(list.locator(`[data-participant-id="${fixture.owner.id}"]`)).toHaveCount(1);
      await expect(list.locator(`[data-participant-id="${fixture.owner.id}"]`)).toContainText(copy.participants.creator);
      await expect(list.locator(`[data-participant-id="${fixture.owner.id}"]`)).toContainText(copy.participants.handler);
      for (const index of [3, 4]) await expect(list.locator(`[data-participant-id="${fixture.accounts[index]!.id}"]`)).toContainText(fixture.accounts[index]!.name);
      await settleParticipantPaint(page);
      const openCoordinates = await coordinates();
      const after = openCoordinates.description;
      const deliveryAfter = openCoordinates.delivery;
      const triggerAfter = await trigger.boundingBox();
      writeFileSync(info.outputPath(`geometry-${width}-${locale}-${theme}.json`), JSON.stringify({ before, after, deliveryBefore, deliveryAfter, triggerBefore, triggerAfter }, null, 2));
      expect.soft(Math.abs(after - before), `${width}/${locale}/${theme}: opening must preserve document coordinates`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(deliveryAfter - deliveryBefore), `${width}/${locale}/${theme}: opening must preserve formal-result coordinates`).toBeLessThanOrEqual(1);
      const geometry = await participantGeometry(page, popup);
      const normalContrast = await participantContrast(list.locator(`[data-participant-id="${fixture.owner.id}"] p`).first());
      const mutedContrast = await participantContrast(list.locator(`[data-participant-id="${fixture.owner.id}"]`).getByText(copy.participants.creator, { exact: true }));
      expect(normalContrast.ratio).toBeGreaterThanOrEqual(4.5); expect(mutedContrast.ratio).toBeGreaterThanOrEqual(4.5);
      expect(geometry.documentOverflow).toBe(false); expect(geometry.popupOverflow).toBe(false);
      expect(geometry.popup.x).toBeGreaterThanOrEqual(-1); expect(geometry.popup.right).toBeLessThanOrEqual(geometry.viewport.width + 1);
      expect(geometry.popup.y).toBeGreaterThanOrEqual(-1); expect(geometry.popup.bottom).toBeLessThanOrEqual(geometry.viewport.height + 1);
      expect(geometry.scroll.height).toBeGreaterThan(geometry.scroll.client);
      if (width < 768) {
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
        expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        for (const target of geometry.buttons) { expect(target.height, target.name ?? "touch target").toBeGreaterThanOrEqual(44); expect(target.width, target.name ?? "touch target").toBeGreaterThanOrEqual(44); }
      } else {
        expect(geometry.popup.width).toBeCloseTo(400, 0);
        const primary = await page.getByRole("region", { name: copy.workflow.title, exact: true }).locator("button").first().boundingBox();
        if (!primary) throw new Error("The desktop baseline requires a real workflow primary action");
        const overlap = Math.min(geometry.popup.right, primary.x + primary.width) > Math.max(geometry.popup.x, primary.x) && Math.min(geometry.popup.bottom, primary.y + primary.height) > Math.max(geometry.popup.y, primary.y);
        expect(overlap, "The anchored desktop roster must not cover the main workflow action").toBe(false);
      }
      await expect(popup.getByRole("button", { name: copy.workflow.invite, exact: true })).toBeInViewport();
      await expect(popup.getByRole("button", { name: copy.participants.close, exact: true })).toBeInViewport();
      const shot = info.outputPath(`web-${width}-${locale}-${theme}.png`);
      await page.screenshot({ path: shot });
      const unavailable = list.locator(`[data-participant-id="${fixture.accounts[19]!.id}"]`);
      await unavailable.scrollIntoViewIfNeeded(); await expect(unavailable).toContainText(copy.participants.accountUnavailable);
      await expect(popup.getByRole("button", { name: copy.workflow.invite, exact: true })).toBeInViewport();
      // Refresh invalidates the entire issue, including the discussion above the requirements.
      const refresh = popup.getByRole("button", { name: copy.page.refresh, exact: true });
      await Promise.all([waitForRead("participants"), waitForRead("comments"), width < 768 ? refresh.tap() : refresh.click()]);
      await expect(trigger).toHaveAccessibleDescription(new RegExp("20"));
      const closeRoster = popup.getByRole("button", { name: copy.participants.close, exact: true });
      if (width < 768) await closeRoster.tap(); else await closeRoster.click();
      await expect(popup).toHaveCount(0); await expect(trigger).toBeFocused();
      await expect(noComments).toBeVisible();
      const closedCoordinates = await settledCoordinates();
      const closed = closedCoordinates.description;
      const deliveryClosed = closedCoordinates.delivery;
      const documentCoordinates = { description: { before, open: after, closed }, delivery: { before: deliveryBefore, open: deliveryAfter, closed: deliveryClosed } };
      writeFileSync(info.outputPath(`geometry-${width}-${locale}-${theme}.json`), JSON.stringify({ before, after, closed, deliveryBefore, deliveryAfter, deliveryClosed, documentCoordinates, triggerBefore, triggerAfter }, null, 2));
      expect.soft(Math.abs(closed - before), `${width}/${locale}/${theme}: closing must preserve requirements coordinates`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(deliveryClosed - deliveryBefore), `${width}/${locale}/${theme}: closing must preserve formal-result coordinates`).toBeLessThanOrEqual(1);
      await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab"); await expect(trigger).toBeFocused();
      await settleParticipantPaint(page);
      const focusContrast = await participantContrast(trigger);
      expect(await trigger.evaluate(element => element.matches(":focus-visible"))).toBe(true);
      expect(parseFloat(focusContrast.border.width)).toBeGreaterThan(0);
      expect(focusContrast.border.style).not.toBe("none");
      expect(focusContrast.border.ratio).toBeGreaterThanOrEqual(3);
      const { dialog, destructiveContrast } = await selectParticipantRemoval(page, fixture.accounts[2]!, locale, width < 768 ? "touch" : "keyboard");
      expect(destructiveContrast.ratio).toBeGreaterThanOrEqual(4.5);
      await expect(dialog).toContainText(fixture.accounts[2]!.name);
      await settleParticipantPaint(page);
      if (width < 768) for (const button of await dialog.getByRole("button").all()) expect(Number((await button.boundingBox())!.height.toFixed(3))).toBeGreaterThanOrEqual(44);
      if (width < 768) await dialog.getByRole("button", { name: copy.participants.cancel, exact: true }).tap();
      else await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
      expect(errors).toEqual([]);
      const maxDocumentShift = Math.max(...Object.values(documentCoordinates).flatMap(value => [Math.abs(value.open - value.before), Math.abs(value.closed - value.before)]));
      evidence.push({ locale, theme, width, geometry, documentCoordinates, contrast: { normal: normalContrast, muted: mutedContrast, destructive: destructiveContrast, focus: focusContrast }, screenshot: shot, rosterReads: reads.length, result: maxDocumentShift <= 1 ? "passed" : "failed-document-shift", touch: width < 768 ? "Chromium emulated coarse pointer with actual tap" : "keyboard Enter" });
    } catch (error) {
      evidence.push({ locale, theme, width, result: "failed", error: error instanceof Error ? error.message : String(error) });
      expect.soft(false, `${width}/${locale}/${theme}: ${error instanceof Error ? error.message : String(error)}`).toBe(true);
    } finally { await context.close(); writeFileSync(info.outputPath("web-visual-evidence.json"), JSON.stringify(evidence, null, 2)); }
  }
});

test("Participants A real invitation, source access, frozen refusal and original-request recovery", async ({ browser }, info) => {
  test.setTimeout(180_000);
  const fixture = await participantsFixture(); const issue = await createParticipantIssue(fixture, "workflow", [1, 2], 2);
  const { page, context } = await participantPage(browser, fixture); const facts: Record<string, unknown> = {};
  try {
    await showParticipantIssue(page, issue);
    const invitationPosts: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname === `${issuePath(issue.id)}/participants` && request.method() === "POST") invitationPosts.push(request.headers()["idempotency-key"]!); });
    const { trigger } = await openParticipants(page);
    await page.getByRole("dialog", { name: "Participants", exact: true }).getByRole("button", { name: "Add participant", exact: true }).click();
    const invitation = page.getByRole("dialog", { name: "Add participant", exact: true });
    await expect(invitation).toBeVisible(); await expect(page.getByRole("dialog", { name: "Participants", exact: true })).toHaveCount(0);
    await selectCollaborationRecipient(page, invitation, fixture.accounts[5]!);
    const formHandle = await invitation.locator("form").elementHandle();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await formHandle!.evaluate(element => element.isConnected)).toBe(true);
    await expect(invitation).toContainText(fixture.accounts[5]!.name);
    const added = page.waitForResponse(response => new URL(response.url()).pathname === `${issuePath(issue.id)}/participants` && response.request().method() === "POST");
    await invitation.getByRole("button", { name: "Confirm", exact: true }).click();
    expect(await (await added).json()).toMatchObject({ code: "participant_added" });
    expect(invitationPosts).toHaveLength(1);
    await expect(invitation).toHaveCount(0); await expect(trigger).toBeFocused();
    const current = await fixture.client.requestJSON<CollaborationIssue>(issuePath(issue.id)); expect(current.handler.user_id).toBe(fixture.accounts[2]!.id);
    facts.invitation = "Header → existing form → one participant_added; handler unchanged; form preserved at breakpoint";
    await page.setViewportSize({ width: 1360, height: 900 });
    await openParticipants(page); await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("dialog", { name: "Participants", exact: true })).toHaveCount(0); await expect(trigger).toBeFocused();
    await page.setViewportSize({ width: 1360, height: 900 });
    await removeParticipantInUI(page, issue.id, fixture.accounts[1]!);
    const sourceView = await fixture.memberClient.requestJSON<CollaborationIssue>(issuePath(issue.id));
    expect(sourceView.write_context ?? null).toBeNull(); expect(sourceView.capabilities).toMatchObject({ read: true, comment: true, remove_participants: false });
    const source = await participantPage(browser, fixture, { actor: 1 });
    try { await showParticipantIssue(source.page, issue); await commentThroughUI(source.page, issue.id, "Source membership still permits this real discussion after participation removal."); }
    finally { await source.context.close(); }
    facts.sourceAccess = "Removed participant retains independent source membership read/comment; real comment succeeded";

    // A newer real server revision does not rewrite an already selected removal.
    await showParticipantIssue(page, issue);
    const refusal = await selectParticipantRemoval(page, fixture.accounts[5]!);
    const frozen = await fixture.client.requestJSON<CollaborationIssue>(issuePath(issue.id));
    await fixture.client.requestJSON(`${issuePath(issue.id)}/participants`, { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: { ...gapWorkflowObservations(frozen), target_user_id: fixture.accounts[6]!.id } });
    const rejected = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/participants/${fixture.accounts[5]!.id}/remove`) && response.request().method() === "POST");
    await refusal.dialog.getByRole("button", { name: "Remove participant", exact: true }).click();
    const rejectedResponse = await rejected; expect(rejectedResponse.status()).toBe(409);
    expect(rejectedResponse.request().postDataJSON().expected_collaboration_revision).toBe(frozen.collaboration_revision);
    await expect(refusal.dialog).toBeVisible(); await expect(refusal.dialog.getByRole("button", { name: "Remove participant", exact: true })).toBeDisabled();
    await refusal.dialog.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(trigger).toBeFocused();
    facts.refusal = { code: (await rejectedResponse.json()).code, frozenRevision: frozen.collaboration_revision };

    await showParticipantIssue(page, issue);
    const removal = await selectParticipantRemoval(page, fixture.accounts[2]!);
    const path = `${issuePath(issue.id)}/participants/${fixture.accounts[2]!.id}/remove`;
    const posts: string[] = []; page.on("request", request => { if (new URL(request.url()).pathname === path && request.method() === "POST") posts.push(request.headers()["idempotency-key"]!); });
    let resolveCapture!: (value: { key: string; receipt: CollaborationOperation }) => void, rejectCapture!: (error: unknown) => void;
    const captured = new Promise<{ key: string; receipt: CollaborationOperation }>((resolve, reject) => { resolveCapture = resolve; rejectCapture = reject; });
    const matches = (url: URL) => url.pathname === path;
    const lose = async (route: Route) => {
      if (route.request().method() !== "POST") { await route.continue(); return; }
      try { const response = await route.fetch({ maxRetries: 0 }); expect(response.status()).toBe(200); const receipt = await response.json(); expect(receipt.code).toBe("participant_removed"); await response.dispose(); await route.abort("failed"); resolveCapture({ key: route.request().headers()["idempotency-key"]!, receipt }); }
      catch (error) { await route.abort("failed").catch(() => undefined); rejectCapture(error); }
    };
    await page.route(matches, lose);
    await removal.dialog.getByRole("button", { name: "Remove participant", exact: true }).click();
    const original = await captured; await page.unroute(matches, lose);
    const recovery = removal.dialog.getByRole("button", { name: "Check original result", exact: true });
    await expect(recovery).toBeVisible(); await expect(removal.dialog.getByRole("button", { name: "Remove participant", exact: true })).toBeDisabled();
    await page.setViewportSize({ width: 390, height: 844 }); await expect(removal.dialog).toBeVisible();
    const recovered = page.waitForResponse(response => new URL(response.url()).pathname === `${issuePath(issue.id)}/operations/${original.key}` && response.request().method() === "GET");
    await recovery.click(); expect(await (await recovered).json()).toEqual(original.receipt);
    await expect(removal.dialog).toHaveCount(0); await expect(trigger).toBeFocused(); expect(posts).toEqual([original.key]);
    expect((await fixture.client.requestJSON<CollaborationIssue>(issuePath(issue.id))).handler.user_id).toBe(fixture.owner.id);
    await openParticipants(page); await expect(page.locator(`[data-participant-id="${fixture.accounts[2]!.id}"]`)).toHaveCount(0);
    facts.recovery = { originalKey: original.key, postCount: posts.length, method: "GET", receipt: original.receipt, handlerReturnedToInitiator: true };
    await page.screenshot({ path: info.outputPath("web-recovery-confirmed.png") });
  } finally { writeFileSync(info.outputPath("web-workflow-evidence.json"), JSON.stringify(facts, null, 2)); await context.close(); }
});

test("Participants A real source quick edit retains input through removal cancellation and busy dismissal", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const fixture = await participantsFixture(); const issue = await createParticipantIssue(fixture, "source editor");
  const { page, context } = await participantPage(browser, fixture);
  try {
    await page.goto(`${process.env.PLAYWRIGHT_BASE_URL}/${fixture.workspace.slug}/issues`);
    await chooseView(page, "Table");
    const row = page.getByRole("row").filter({ hasText: issue.title }); await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: /^Priority:/ }).click();
    const outer = page.getByRole("dialog", { name: "Issue actions", exact: true }); await expect(outer).toBeVisible();
    const form = outer.getByRole("form", { name: "Edit issue", exact: true }); const title = form.getByLabel("Title", { exact: true });
    const draft = `Unsent source draft ${randomUUID().slice(0, 8)}`; await title.fill(draft);
    const handles = await Promise.all([outer.elementHandle(), form.elementHandle(), title.elementHandle()]);
    const { dialog, trigger } = await selectParticipantRemoval(page, fixture.accounts[2]!);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(outer).toBeVisible(); await expect(title).toHaveValue(draft); await expect(trigger).toBeFocused();
    for (const handle of handles) expect(await handle!.evaluate(element => element.isConnected)).toBe(true);
    expect(await title.evaluate((element, original) => element === original, handles[2]!)).toBe(true);
    const selected = await selectParticipantRemoval(page, fixture.accounts[2]!);
    const path = `${issuePath(issue.id)}/participants/${fixture.accounts[2]!.id}/remove`;
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    let reached!: () => void; const started = new Promise<void>(resolve => { reached = resolve; });
    await page.route(url => url.pathname === path, async route => { reached(); await held; await route.continue(); });
    await selected.dialog.getByRole("button", { name: "Remove participant", exact: true }).click(); await started;
    await expect(selected.dialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape"); expect(await handles[0]!.isVisible()).toBe(true); expect(await handles[0]!.evaluate(element => element.isConnected)).toBe(true); await expect(selected.dialog).toBeVisible();
    const removed = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === "POST");
    release(); const response = await removed; expect(response.status()).toBe(200); expect(await response.json()).toMatchObject({ code: "participant_removed" });
    await expect(outer).toHaveCount(0);
    const roster = await fixture.client.requestJSON<{ participants: { user_id: string }[] }>(`${issuePath(issue.id)}/participants`);
    expect(roster.participants.some(person => person.user_id === fixture.accounts[2]!.id)).toBe(false);
    expect((await fixture.client.requestJSON<CollaborationIssue>(issuePath(issue.id))).title).toBe(issue.title);
    writeFileSync(info.outputPath("source-form-evidence.json"), JSON.stringify({ originalNodesRetained: true, unsentInputRetained: true, pendingEscapeBlocked: true, successClosedOuter: true, receipt: "participant_removed", removedTargetAbsent: true, unsentTitleNotSubmitted: true }, null, 2));
  } finally { await context.close(); }
});
