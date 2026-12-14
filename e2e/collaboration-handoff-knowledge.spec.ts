import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import type { CollaborationIssue } from "../packages/core/collaboration/schema";
import { passwordActor } from "./fixtures/collaboration-offline-handoff";
import { deepLink, nativeScreenshot, openDesktop } from "./fixtures/collaboration-native";
import { revealCollaborationDisclosure } from "./fixtures/collaboration-disclosures";
import { saveMemoryInUI } from "./fixtures/collaboration-memory";
import { resultForm } from "./fixtures/collaboration-four-role-acceptance";
import { refreshDirectedIssue } from "./fixtures/collaboration-handoff-chain";
import { selectKnowledgeOption } from "./fixtures/collaboration-knowledge";
import { prepareHandoffKnowledgeHistory } from "./fixtures/handoff-knowledge-history";
import { memoryAuthority } from "./fixtures/collaboration-memory";

test.use({ actionTimeout: 20_000, trace: "off", viewport: { width: 1440, height: 1000 } });

for (const platform of ["Web", "Electron"] as const) {
  test(`${platform}: reviewed handoff versions, target project, private text copy and delivery draft`, async ({ browser }, info) => {
    test.setTimeout(300_000);
    test.skip(process.env.MULTICA_PERSONAL_WORK_E2E !== "1", "Requires this task's isolated password API and built clients");
    const api = process.env.COLLABORATION_E2E_API_URL!, web = process.env.PLAYWRIGHT_BASE_URL!;
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(process.env.TASK_DATABASE_NAME);
    expect(process.env.TASK_DATABASE_NAME).toMatch(/^multica_personal_work_handoff_/);
    const key = randomUUID().replaceAll("-", "").slice(0, 10);
    const owner = await passwordActor(api, `handoff${key}owner`, `Handoff owner ${platform}`);
    const actor = await passwordActor(api, `handoff${key}actor`, `Handoff actor ${platform}`);
    const source = await owner.client.ensureWorkspace(`Source ${key}`, `handoff-source-${key}`);
    const target = await actor.client.ensureWorkspace(`Target ${key}`, `handoff-target-${key}`);
    const sourceProject = await owner.client.requestJSON<{ id: string }>("/api/projects", { method: "POST", body: { title: `Source project ${key}` } });
    const project = await actor.client.requestJSON<{ id: string; title: string }>("/api/projects", { method: "POST", body: { title: `Target project ${key}` } });
    const runtime = await actor.client.seedProjectRuntime();
    const agent = await actor.client.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: { name: `Controlled handoff ${key}`, runtime_id: runtime.id, permission_mode: "private" } });
    const gate = (await db.query("SELECT creation_enabled FROM collaboration_execution_gate WHERE id=1")).rows[0].creation_enabled;
    await db.query("UPDATE collaboration_execution_gate SET creation_enabled=true WHERE id=1");
    const issue = await owner.client.requestJSON<CollaborationIssue>("/api/collaboration/issues", { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      source_workspace_id: source.id, project_id: sourceProject.id, handler_user_id: actor.id,
      title: `Reviewed handoff ${platform} ${key}`, description: "Preserve the original requirements.", attachment_ids: [],
    } });
    const account = `/account?view=participating&issue=${issue.id}`;
    const context = platform === "Web" ? await browser.newContext() : null;
    const native = platform === "Electron" ? await openDesktop(mkdtempSync(join(tmpdir(), `handoff-${key}-`)), { token: await actor.login(), deepLink: `multica://account${account.slice(8)}` }) : null;
    const page = native?.page ?? await context!.newPage();
    const navigate = async (path = account) => { if (native) await deepLink(native.app, path); else await page.goto(new URL(path, web).href); };
    const capture = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      if (native) await nativeScreenshot(native.app, page, info.outputPath(name));
      else await page.screenshot({ path: info.outputPath(name), animations: "disabled" });
    };
    const selectTargetWorkspace = async (dialog: ReturnType<Page["getByRole"]>, label: string) => {
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveCSS("opacity", "1");
      await dialog.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
      await dialog.getByRole("button", { name: "Target workspace", exact: true }).click();
      const listbox = page.getByRole("listbox", { name: "Target workspace", exact: true });
      await expect(listbox).toBeVisible();
      await listbox.getByRole("option", { name: label, exact: true }).click();
    };
    try {
      await actor.authenticateWeb(page);
      if (native) await native.start(); else await navigate();
      await expect(page.getByRole("heading", { name: issue.title, exact: true })).toBeVisible();
      await revealCollaborationDisclosure(page, "Handoff notes");
      const panel = page.locator("#memory");
      await panel.getByRole("button", { name: "Add handoff notes", exact: true }).click();
      await panel.getByRole("button", { name: "Insert handoff template", exact: true }).click();
      expect(await panel.getByLabel("Handoff notes (Markdown)", { exact: true }).inputValue()).toContain("## Current progress");
      const before = await actor.client.requestJSON<{ version: string }>(`/api/collaboration/issues/${issue.id}/memory`);
      expect(before.version).toBe("0");
      await panel.getByRole("button", { name: "Cancel", exact: true }).click();
      const notes = `Verified handoff ${key}: keep the original request identity.\nOpen question: confirm the export limit.\n[private attachment](/api/collaboration/issues/${issue.id}/attachments/${randomUUID()})`;
      await saveMemoryInUI(page, notes, "0");
      const commentText = `Selected comment ${key}: verify the original key after a timeout.`;
      const snapshot = await actor.client.requestJSON<CollaborationIssue>(`/api/collaboration/issues/${issue.id}`);
      const authority = memoryAuthority(snapshot);
      const comment = await actor.client.requestJSON<{ comment_id: string }>(`/api/collaboration/issues/${issue.id}/comments`, { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
        content: commentText, target_versions: [], expected_lifecycle_epoch: authority.expected_lifecycle_epoch,
        expected_participant_epoch: authority.expected_participant_epoch, expected_account_epoch: authority.expected_account_epoch,
      } });
      await capture("handoff-notes.png");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Develop with my Agent", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Create my development issue", exact: true });
      await selectTargetWorkspace(dialog, `${target.name} ${target.slug}`);
      await expect(dialog.getByRole("combobox", { name: "Target project", exact: true })).toContainText("Choose a project or no project");
      await selectKnowledgeOption(page, dialog, "Target project", project.title);
      await dialog.getByRole("button", { name: "Agent", exact: true }).click();
      await page.locator(`[data-actor-key="agent:${agent.id}"] button[data-picker-item]`).click();
      await dialog.getByRole("button", { name: "Initial status", exact: true }).click();
      await page.getByRole("option", { name: /^Backlog/ }).click();
      await dialog.getByRole("button", { name: "Choose handoff notes and comments", exact: true }).click();
      const materials = dialog.getByRole("region", { name: "Choose handoff notes and comments", exact: true });
      await expect(materials.getByRole("checkbox", { name: /^Handoff notes ·/ }).first()).not.toBeChecked();
      await materials.getByRole("checkbox", { name: /^Handoff notes ·/ }).first().check();
      await expect(materials.locator("[data-source-preview]")).toHaveText(notes);
      await selectKnowledgeOption(page, materials, "Sources", "Comment");
      await materials.getByRole("checkbox", { name: new RegExp(`^Comment ·.*${comment.comment_id.slice(0, 8)}`) }).check();
      await expect(materials.locator("[data-source-preview]")).toHaveText([notes, commentText]);
      await materials.getByRole("checkbox", { name: /^I reviewed the complete text/ }).check();
      await materials.getByRole("button", { name: "Copy this preview to my requirements", exact: true }).click();
      const requirements = dialog.getByLabel("Requirements and acceptance criteria", { exact: true });
      const copied = await requirements.inputValue();
      expect(copied).toContain(`Verified handoff ${key}`);
      expect(copied).not.toContain("/api/collaboration");
      expect(copied).toContain(commentText);
      const finalText = `${copied}\nHuman confirmation ${key}`;
      await requirements.fill(finalText);
      // Closing preserves confirmed copied text; reopening does not create or send.
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole("button", { name: "Develop with my Agent", exact: true }).click();
      await selectTargetWorkspace(dialog, `${target.name} ${target.slug}`);
      await expect(requirements).toHaveValue(finalText);
      await expect(dialog.getByRole("combobox", { name: "Target project", exact: true })).toContainText(project.title);
      const confirmation = dialog.getByRole("checkbox", { name: "I reviewed the target project and final task text.", exact: true });
      await confirmation.focus(); await page.keyboard.press("Space");
      await expect(confirmation).toBeChecked();
      await capture("target-and-materials-preview.png");
      const createdResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/api/collaboration/issues/${issue.id}/my-work-issue` && response.request().method() === "POST");
      await dialog.getByRole("button", { name: "Create and open", exact: true }).click();
      const response = await createdResponse;
      expect(response.status()).toBe(201);
      expect(response.request().headers()["x-multica-personal-work-inputs-version"]).toBe("1");
      const body = response.request().postDataJSON();
      expect(body).toMatchObject({ project_id: project.id, status: "backlog", description: finalText, source_refs: [{ kind: "memory", version: "1" }, { kind: "comment", comment_id: comment.comment_id, version: "1" }] });
      expect(body.project_id).not.toBe(sourceProject.id);
      await expect(page.getByRole("button", { name: "Prepare collaboration delivery", exact: true })).toBeVisible();
      const mapping = await actor.client.requestJSON<{ work_issue: { id: string; project_id: string } }>(`/api/collaboration/issues/${issue.id}/my-work-issue`);
      const ordinary = await actor.client.requestJSON<{ description: string; project_id: string }>(`/api/issues/${mapping.work_issue.id}`);
      expect(ordinary.description).toBe(finalText); expect(ordinary.project_id).toBe(project.id);
      expect(JSON.stringify(ordinary)).not.toContain("source_refs");
      expect(await actor.client.countIssueDispatches(mapping.work_issue.id)).toBe(0);
      await navigate();
      await expect(page.getByRole("button", { name: "Continue development", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Develop with my Agent", exact: true })).toHaveCount(0);
      await resultForm(page, issue.id, "Existing result", "Existing basis");
      const form = page.getByRole("form", { name: "Submit result", exact: true });
      await form.getByRole("button", { name: "Select from handoff notes", exact: true }).click();
      const text = form.getByLabel(/^Select the excerpt in the notes below/);
      await expect(text).toHaveValue(notes);
      const excerpt = notes.split("\n")[0]!;
      await text.focus();
      await text.evaluate((element, length) => (element as HTMLTextAreaElement).setSelectionRange(0, length - 1), excerpt.length);
      await text.press("Shift+ArrowRight");
      expect(await text.evaluate((element) => { const field = element as HTMLTextAreaElement; return field.value.slice(field.selectionStart, field.selectionEnd); })).toBe(excerpt);
      await form.getByRole("button", { name: "Preview merged draft", exact: true }).click();
      await expect(form.getByLabel("Result", { exact: true })).toHaveValue("Existing result");
      await form.getByRole("button", { name: "Confirm and append to draft", exact: true }).click();
      await expect(form.getByLabel("Result", { exact: true })).toHaveValue(`Existing result\n\n${excerpt}`);
      await expect(form.getByLabel("Basis", { exact: true })).toHaveValue("Existing basis");
      await capture("reviewed-delivery-append.png");
      await form.getByRole("button", { name: "Close", exact: true }).click();
      await page.reload();
      await refreshDirectedIssue(page, issue.id);
      const reopen = page.getByRole("button", { name: "Submit result", exact: true }).or(page.getByRole("menuitem", { name: "Submit result", exact: true }));
      if (!await reopen.isVisible()) await revealCollaborationDisclosure(page, "More actions");
      await reopen.click();
      await expect(page.getByRole("form", { name: "Submit result", exact: true }).getByLabel("Result", { exact: true })).toHaveValue(`Existing result\n\n${excerpt}`);
      const current = await actor.client.requestJSON<CollaborationIssue>(`/api/collaboration/issues/${issue.id}`);
      expect(current.delivery?.current).toBeNull();
      await page.getByRole("form", { name: "Submit result", exact: true }).getByRole("button", { name: "Close", exact: true }).click();
      // A second genuine collaboration checks same-space preselection without creating a second personal mapping.
      const sameSpace = await actor.client.requestJSON<CollaborationIssue>("/api/collaboration/issues", { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
        source_workspace_id: target.id, project_id: project.id, handler_user_id: actor.id, title: `Same space ${key}`, description: "Confirm a lawful source project is preselected.", attachment_ids: [],
      } });
      await navigate(`/account?view=participating&issue=${sameSpace.id}`);
      await expect(page.getByRole("heading", { name: sameSpace.title, exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Develop with my Agent", exact: true }).click();
      await selectTargetWorkspace(dialog, `${target.name} ${target.slug}`);
      await expect(dialog.getByRole("combobox", { name: "Target project", exact: true })).toContainText(project.title);
      await expect(dialog.getByRole("button", { name: "Create and open", exact: true })).toBeDisabled();
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(await actor.client.requestJSON(`/api/collaboration/issues/${sameSpace.id}/my-work-issue`)).toMatchObject({ state: "create" });
      if (native) { const window = await native.app.browserWindow(page); await window.evaluate(w => w.setContentSize(390, 844)); await window.dispose(); }
      else await page.setViewportSize({ width: 390, height: 844 });
      await navigate();
      await revealCollaborationDisclosure(page, "Handoff notes");
      await panel.scrollIntoViewIfNeeded();
      await expect(panel).toBeVisible();
      await capture("handoff-narrow.png");
      await page.keyboard.press("Escape");
      await info.attach("business-evidence", { body: JSON.stringify({ platform, source_issue: issue.id, target_issue: mapping.work_issue.id, project: project.id, selected_version: "1", dispatches: 0, draft_only: true }), contentType: "application/json" });
    } catch (error) {
      await info.attach("failure-dom", { body: await page.locator("body").innerText(), contentType: "text/plain" });
      await page.screenshot({ path: info.outputPath("failure.png") }); throw error;
    } finally {
      if (native) await native.app.close(); else await context?.close();
      await db.query("UPDATE collaboration_execution_gate SET creation_enabled=$1 WHERE id=1", [gate]);
      await db.end();
    }
  });

  test(`${platform}: exact controlled knowledge history and restricted, empty, missing records`, async ({ browser }, info) => {
    test.setTimeout(240_000);
    test.skip(process.env.MULTICA_PERSONAL_WORK_E2E !== "1", "Requires this task's owned password API and production clients");
    const api = process.env.COLLABORATION_E2E_API_URL!, web = process.env.PLAYWRIGHT_BASE_URL!;
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
    expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(process.env.TASK_DATABASE_NAME);
    expect(process.env.TASK_DATABASE_NAME).toMatch(/^multica_personal_work_handoff_/);
    const key = randomUUID().slice(0, 8);
    const actor = await passwordActor(api, `history${key.replaceAll("-", "")}`, `History ${platform}`);
    const workspace = await actor.client.ensureWorkspace(`History ${key}`, `history-${key}`);
    const runtime = await actor.client.seedProjectRuntime();
    const agent = await actor.client.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: { name: `Controlled historical agent ${key}`, runtime_id: runtime.id, permission_mode: "private" } });
    const gate = (await db.query("SELECT creation_enabled FROM collaboration_execution_gate WHERE id=1")).rows[0].creation_enabled;
    await db.query("UPDATE collaboration_execution_gate SET creation_enabled=true WHERE id=1");
    const context = platform === "Web" ? await browser.newContext() : null;
    const native = platform === "Electron" ? await openDesktop(mkdtempSync(join(tmpdir(), `history-${key}-`)), { token: await actor.login() }) : null;
    const page = native?.page ?? await context!.newPage();
    try {
      const history = await prepareHandoffKnowledgeHistory(actor.client, db, { workspaceId: workspace.id, actorId: actor.id, runtimeId: runtime.id, agentId: agent.id, marker: key });
      await actor.authenticateWeb(page);
      if (native) await native.start(); else await page.goto(web);
      const path = `/${workspace.slug}/issues/${history.issue.id}`;
      if (native) {
        await deepLink(native.app, `/account?view=participating&issue=${history.source.id}`);
        const children = await revealCollaborationDisclosure(page, "Sub-issues");
        await children.getByRole("link", { name: `${history.issue.identifier} ${history.issue.title}`, exact: true }).click();
      }
      else await page.goto(new URL(path, web).href);
      const openRecord = async () => {
        const past = page.getByRole("button", { name: /^Show past runs/ });
        const hidePast = page.getByRole("button", { name: /^Hide past runs/ });
        const sidebar = page.getByRole("button", { name: "Toggle right sidebar", exact: true });
        await expect(sidebar).toBeVisible();
        if (await sidebar.getAttribute("aria-expanded") !== "true") await sidebar.click();
        if (!await hidePast.isVisible()) { await expect(past).toBeVisible(); await past.click(); }
        await page.locator('[class*="group/execution-log-row"]').first().hover();
        await page.getByRole("button", { name: "View transcript", exact: true }).first().click();
        const summary = page.locator("summary").filter({ hasText: "Knowledge prepared for this run" });
        await summary.click();
        return summary.locator("..");
      };
      let panel = await openRecord();
      await expect(panel.getByText(history.original.summary, { exact: true })).toBeVisible();
      expect(history.latest).not.toBeNull();
      await expect(panel.getByText(history.latest!.summary, { exact: true })).toHaveCount(0);
      for (const label of ["Prepared on the server", "Launch authorized", "Process started", "Session confirmed", "Execution ended", "Version 1 · Workspace knowledge · Prepared then; now superseded"]) await expect(panel.getByText(label, { exact: label !== "Prepared on the server" })).toBeVisible();
      expect(await panel.innerText()).not.toMatch(/controlled-private|12345|manifest_sha256|prompt_sha256/);
      const capture = async (name: string) => { await panel.scrollIntoViewIfNeeded(); await page.evaluate(() => document.fonts.ready); if (native) await nativeScreenshot(native.app, page, info.outputPath(name)); else await page.screenshot({ path: info.outputPath(name), animations: "disabled" }); };
      await capture("exact-old-preparation.png");
      await history.restrict();
      await expect.poll(async () => (await history.read()).preparations).toMatchObject([{ entries_access: "restricted", entries: [] }]);
      await expect(panel.getByText("Reference material cannot currently be viewed.", { exact: true })).toBeVisible({ timeout: 25_000 });
      await expect(panel.getByText(history.original.summary, { exact: true })).toHaveCount(0);
      await expect(panel.getByRole("link", { name: "Open source", exact: true })).toHaveCount(0);
      const restricted = JSON.stringify(await history.read());
      for (const secret of [history.original.candidate_id, history.original.summary, history.source.id, "content_sha256"]) expect(restricted).not.toContain(secret);
      await capture("restricted-preparation.png");
      for (const [state, expected] of [["empty", "No available knowledge was prepared."], ["claimed", "Preparation has not been recorded for this claim."], ["invalid", "Preparation information is unavailable."], ["absent", "This run has no recorded knowledge preparation."]] as const) {
        await page.keyboard.press("Escape"); await history.state(state);
        panel = await openRecord();
        await expect(panel.getByText(expected, { exact: true })).toBeVisible();
        if (state !== "empty") await expect(panel.getByText("No available knowledge was prepared.", { exact: true })).toHaveCount(0);
        await capture(`knowledge-${state}.png`);
      }
      await info.attach("controlled-history-evidence", { contentType: "application/json", body: JSON.stringify({ platform, syntheticStoredHistory: true, modelInvoked: false, task: history.taskId, source: history.source.id, candidate: history.original.candidate_id, exactVersion: "1", states: ["superseded", "restricted", "empty", "claimed", "invalid", "absent"] }) });
    } catch (error) {
      await info.attach("failure-dom", { body: await page.locator("body").innerText(), contentType: "text/plain" });
      await page.screenshot({ path: info.outputPath("failure.png") }); throw error;
    } finally {
      if (native) await native.app.close(); else await context?.close();
      await db.query("UPDATE collaboration_execution_gate SET creation_enabled=$1 WHERE id=1", [gate]); await db.end();
    }
  });

  test(`${platform}: exact execution history crosses real expiry before source restriction`, async ({ browser }, info) => {
    test.setTimeout(120_000);
    test.skip(process.env.MULTICA_PERSONAL_WORK_E2E !== "1", "Requires this task's owned password API and production clients");
    const api = process.env.COLLABORATION_E2E_API_URL!, web = process.env.PLAYWRIGHT_BASE_URL!;
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    let gate: boolean | undefined;
    let context: Awaited<ReturnType<typeof browser.newContext>> | null = null;
    let native: Awaited<ReturnType<typeof openDesktop>> | null = null;
    let pageForEvidence: Page | undefined;
    try {
      await db.connect();
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(process.env.TASK_DATABASE_NAME);
      expect(process.env.TASK_DATABASE_NAME).toMatch(/^multica_personal_work_handoff_/);
      const key = randomUUID().replaceAll("-", "").slice(0, 10);
      const actor = await passwordActor(api, `expiry${key}`, `History expiry ${platform}`);
      const workspace = await actor.client.ensureWorkspace(`Expiry ${key}`, `expiry-${key}`);
      const runtime = await actor.client.seedProjectRuntime();
      const agent = await actor.client.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: { name: `Controlled expiry ${key}`, runtime_id: runtime.id, permission_mode: "private" } });
      gate = (await db.query("SELECT creation_enabled FROM collaboration_execution_gate WHERE id=1")).rows[0].creation_enabled;
      await db.query("UPDATE collaboration_execution_gate SET creation_enabled=true WHERE id=1");
      context = platform === "Web" ? await browser.newContext() : null;
      native = platform === "Electron" ? await openDesktop(mkdtempSync(join(tmpdir(), `expiry-${key}-`)), { token: await actor.login() }) : null;
      const page = native?.page ?? await context!.newPage();
      pageForEvidence = page;
      // Bootstrap the production client before starting the 12-second lease.
      await actor.authenticateWeb(page);
      if (native) await native.start(); else await page.goto(web);
      const history = await prepareHandoffKnowledgeHistory(actor.client, db, { workspaceId: workspace.id, actorId: actor.id, runtimeId: runtime.id, agentId: agent.id, marker: key, historyKind: "expiring" });
      const path = `/${workspace.slug}/issues/${history.issue.id}`;
      if (native) {
        await deepLink(native.app, `/account?view=participating&issue=${history.source.id}`);
        const children = await revealCollaborationDisclosure(page, "Sub-issues");
        await children.getByRole("link", { name: `${history.issue.identifier} ${history.issue.title}`, exact: true }).click();
      } else await page.goto(new URL(path, web).href);
      const sidebar = page.getByRole("button", { name: "Toggle right sidebar", exact: true });
      await expect(sidebar).toBeVisible();
      if (await sidebar.getAttribute("aria-expanded") !== "true") await sidebar.click();
      await page.getByRole("button", { name: /^Show past runs/ }).click();
      await page.locator('[class*="group/execution-log-row"]').first().hover();
      await page.getByRole("button", { name: "View transcript", exact: true }).first().click();
      const summary = page.locator("summary").filter({ hasText: "Knowledge prepared for this run" });
      await summary.click();
      const panel = summary.locator("..");
      const exactEntry = { candidate_id: history.original.candidate_id, version: "1", summary: history.original.summary, source_issue_id: history.source.id };
      await expect(panel.getByText(history.original.summary, { exact: true })).toBeVisible();
      await expect(panel.getByText("Version 1 · Workspace knowledge · Currently active", { exact: true })).toBeVisible();
      const initial = await history.read();
      expect(initial).toMatchObject({ record_state: "recorded", preparations: [{ entries_access: "available", entries: [{ ...exactEntry, current_status: "active" }] }] });
      expect(Date.parse(initial.next_expiry_at as string)).toBe(Date.parse(history.expiresAt!));
      expect(Date.parse(history.expiresAt!) - Date.now()).toBeGreaterThan(3000);
      const capture = async (name: string) => {
        await panel.scrollIntoViewIfNeeded(); await page.evaluate(() => document.fonts.ready);
        if (native) await nativeScreenshot(native.app, page, info.outputPath(name));
        else await page.screenshot({ path: info.outputPath(name), animations: "disabled" });
      };
      await capture("history-before-expiry.png");
      const clocks = await history.waitForExpiry();
      await expect.poll(async () => (await history.read()).preparations).toMatchObject([{ entries_access: "available", entries: [{ ...exactEntry, current_status: "expired" }] }]);
      // Expiry changes current usability, not lawful historical disclosure.
      await expect(panel.getByText("Version 1 · Workspace knowledge · Prepared then; now expired", { exact: true })).toBeVisible({ timeout: 25_000 });
      await expect(panel.getByText(history.original.summary, { exact: true })).toBeVisible();
      await expect(panel.getByText("Reference material cannot currently be viewed.", { exact: true })).toHaveCount(0);
      await capture("history-after-expiry.png");
      await history.restrict();
      await expect.poll(async () => (await history.read()).preparations).toMatchObject([{ entries_access: "restricted", entries: [] }]);
      await expect(panel.getByText("Reference material cannot currently be viewed.", { exact: true })).toBeVisible({ timeout: 25_000 });
      await expect(panel.getByText(history.original.summary, { exact: true })).toHaveCount(0);
      await expect(panel.getByRole("link", { name: "Open source", exact: true })).toHaveCount(0);
      const restricted = JSON.stringify(await history.read());
      for (const secret of [history.original.candidate_id, history.original.summary, history.source.id, "content_sha256"]) expect(restricted).not.toContain(secret);
      await capture("expired-history-source-restricted.png");
      await info.attach("controlled-history-expiry-evidence", { contentType: "application/json", body: JSON.stringify({ platform, syntheticStoredHistory: true, modelInvoked: false, task: history.taskId, candidate: history.original.candidate_id, exactVersion: "1", initialReadable: true, ...clocks, states: ["active", "expired", "restricted"] }) });
    } catch (error) {
      if (pageForEvidence && !pageForEvidence.isClosed()) {
        await info.attach("failure-dom", { body: await pageForEvidence.locator("body").innerText(), contentType: "text/plain" });
        await pageForEvidence.screenshot({ path: info.outputPath("failure.png") });
      }
      throw error;
    } finally {
      try {
        if (native) await native.app.close(); else await context?.close();
      } finally {
        try {
          if (gate !== undefined) await db.query("UPDATE collaboration_execution_gate SET creation_enabled=$1 WHERE id=1", [gate]);
        } finally { await db.end(); }
      }
    }
  });
}
