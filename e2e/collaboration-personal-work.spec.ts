import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import type { CollaborationIssue } from "../packages/core/collaboration/schema";
import { passwordActor, type HandoffActor } from "./fixtures/collaboration-offline-handoff";
import { deepLink, openDesktop, nativeScreenshot } from "./fixtures/collaboration-native";
import { simpleWorkflow, decideClosureResult } from "./fixtures/collaboration-business-scenarios";
import { resultForm, submitFourRoleResult } from "./fixtures/collaboration-four-role-acceptance";

test.use({ actionTimeout: 20_000, trace: "off" });

type PersonalWorkSession = {
  page: Page;
  navigate(path: string): Promise<void>;
  close(): Promise<void>;
  native?: Awaited<ReturnType<typeof openDesktop>>;
};

async function capture(page: Page, path: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path, animations: "disabled" });
}

for (const platform of ["Web", "Electron"] as const) {
  test(`${platform}: personal Agent creation recovery, reviewed delivery, returned draft and chained handlers`, async ({ browser }, info) => {
    test.setTimeout(300_000);
    test.skip(process.env.MULTICA_PERSONAL_WORK_E2E !== "1", "Requires the personal-work task-owned password API, production Web and native renderer");
    const api = process.env.COLLABORATION_E2E_API_URL!;
    const web = process.env.PLAYWRIGHT_BASE_URL!;
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(process.env.TASK_DATABASE_NAME);
    expect(process.env.TASK_DATABASE_NAME).toMatch(/^multica_personal_work_/);
    const key = randomUUID().replaceAll("-", "").slice(0, 10);
    // Register one actor at a time to respect the password service's bounded capacity.
    const actors: HandoffActor[] = [];
    for (const name of ["zhou", "li", "wang", "zhang"]) {
      actors.push(await passwordActor(api, `pw${key}${name}`, `${name} ${platform}`));
    }
    const [zhou, li, wang, zhang] = actors;
    const spaces = await Promise.all(actors.map(actor => actor.client.ensureWorkspace(`${actor.name} workspace`, `pw-${key}-${actor.name.split(" ")[0]}`)));
    const agents = await Promise.all(actors.map(async actor => {
      const runtime = await actor.client.seedProjectRuntime();
      return actor.client.requestJSON<{ id: string; name: string }>("/api/agents", { method: "POST", body: { name: `${actor.name} controlled Agent`, runtime_id: runtime.id, permission_mode: "private" } });
    }));
    const previousGate = (await db.query("SELECT creation_enabled FROM collaboration_execution_gate WHERE id=1")).rows[0].creation_enabled;
    await db.query("UPDATE collaboration_execution_gate SET creation_enabled=true WHERE id=1");
    const issue = await zhou.client.requestJSON<CollaborationIssue>("/api/collaboration/issues", { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: {
      source_workspace_id: spaces[0].id, handler_user_id: li.id, title: `Personal development ${platform} ${key}`, description: "Fix large exports. Verify 500 MB input. Private source material stays here.", attachment_ids: [],
    } });
    const issuePath = `/api/collaboration/issues/${issue.id}`;
    const account = `/account?view=participating&issue=${issue.id}`;
    const sessions: PersonalWorkSession[] = [];
    const open = async (actor: HandoffActor): Promise<PersonalWorkSession> => {
      if (platform === "Electron") {
        const native = await openDesktop(mkdtempSync(join(tmpdir(), `personal-work-${key}-`)), { token: await actor.login(), deepLink: `multica://account${account.slice(8)}` });
        await actor.authenticateWeb(native.page);
        await native.start();
        const session = { page: native.page, navigate: (path: string) => deepLink(native.app, path), close: () => native.app.close(), native };
        sessions.push(session); return session;
      }
      const context = await browser.newContext();
      const page = await context.newPage(); await actor.authenticateWeb(page);
      const session = { page, navigate: async (path: string) => { await page.goto(new URL(path, web).href); }, close: () => context.close() };
      sessions.push(session); await session.navigate(account); return session;
    };
    const read = () => zhou.client.requestJSON<CollaborationIssue>(issuePath);
    const work = (actor: HandoffActor) => actor.client.requestJSON<{ state: string; work_issue: { id: string; workspace_id: string } }>(`${issuePath}/my-work-issue`);
    let posts = 0;
    try {
      const owner = await open(zhou), handler = await open(li);
      const page = handler.page;
      await expect(page.getByRole("heading", { name: issue.title, exact: true })).toBeVisible();
      await expect(owner.page.getByRole("button", { name: "Develop with my Agent", exact: true })).toHaveCount(0);
      const create = async (session: typeof handler, index: number, loseResponse = false) => {
        const p = session.page;
        let finishDrop: (() => void) | undefined;
        const dropped = new Promise<void>(resolve => { finishDrop = resolve; });
        await p.getByRole("button", { name: "Develop with my Agent", exact: true }).click();
        const dialog = p.getByRole("dialog", { name: "Create my development issue", exact: true });
        const statusCatalogResponse = p.waitForResponse(response =>
          new URL(response.url()).pathname === "/api/issue-statuses"
          && response.request().headers()["x-workspace-id"] === spaces[index].id);
        await dialog.getByRole("button", { name: "Target workspace", exact: true }).click();
        await p.getByRole("option", { name: `${spaces[index].name} ${spaces[index].slug}`, exact: true }).click();
        const statusCatalog = await statusCatalogResponse;
        expect(statusCatalog.status()).toBe(200);
        expect(statusCatalog.request().headers()["x-workspace-slug"] ?? "").toBe("");
        const previewResponse = p.waitForResponse(response =>
          new URL(response.url()).pathname === "/api/issues/preview-trigger"
          && response.request().postDataJSON()?.assignee_id === agents[index].id);
        await dialog.getByRole("button", { name: "Agent", exact: true }).click();
        await p.locator(`[data-actor-key="agent:${agents[index].id}"] button[data-picker-item]`).click();
        const preview = await previewResponse;
        expect(preview.status()).toBe(200);
        expect(preview.request().headers()["x-workspace-id"]).toBe(spaces[index].id);
        expect(preview.request().headers()["x-workspace-slug"] ?? "").toBe("");
        expect(preview.request().postDataJSON()).toMatchObject({ is_create: true, assignee_type: "agent", status: "todo" });
        expect(await preview.json()).toMatchObject({ total_count: 1 });
        await dialog.getByLabel("Issue title", { exact: true }).fill(`Confirmed development ${key} ${index}`);
        await dialog.getByLabel("Requirements and acceptance criteria", { exact: true }).fill("Only this reviewed requirement is shared.");
        if (index === 1) await capture(p, info.outputPath("creation-preview.png"));
        if (loseResponse) await p.route(`**${issuePath}/my-work-issue`, async route => {
          if (route.request().method() !== "POST") return route.continue();
          posts += 1;
          const response = await route.fetch(); expect(response.status()).toBe(201);
          await route.abort("failed");
          finishDrop?.();
        });
        await dialog.getByRole("combobox", { name: "Target project", exact: true }).click();
        await p.getByRole("option", { name: "No project for now", exact: true }).click();
        await dialog.getByRole("checkbox", { name: "I reviewed the target project and final task text.", exact: true }).check();
        await dialog.getByRole("button", { name: "Create and open", exact: true }).click();
        if (loseResponse) {
          await dropped;
          await expect(p.getByRole("button", { name: "Check creation result", exact: true })).toBeVisible();
          await p.unroute(`**${issuePath}/my-work-issue`);
          await p.reload();
          const recovery = p.getByRole("button", { name: "Check creation result", exact: true });
          await expect(recovery).toBeVisible();
          await recovery.click();
        }
        await expect(p.getByRole("button", { name: "Prepare collaboration delivery", exact: true })).toBeVisible();
        const linked = await work(actors[index]);
        expect(linked.state).toBe("available");
        expect(await actors[index].client.countIssueDispatches(linked.work_issue.id)).toBe(1);
        return linked.work_issue;
      };
      const development = await create(handler, 1, true);
      expect(posts).toBe(1);
      expect((await db.query("SELECT count(*)::int AS n FROM collaboration_work_issue WHERE collaboration_issue_id=$1 AND actor_user_id=$2", [issue.id, li.id])).rows[0].n).toBe(1);
      await handler.navigate(account);
      await simpleWorkflow(page, issue.id, "transfer", wang, "Wang continues the same collaboration using their own Agent.");
      const second = await open(wang);
      const secondWork = await create(second, 2);
      expect(secondWork.id).not.toBe(development.id);
      await second.navigate(account);
      await simpleWorkflow(second.page, issue.id, "transfer", zhang, "Zhang continues the same collaboration.");
      const third = await open(zhang);
      const thirdWork = await create(third, 3);
      expect([development.id, secondWork.id]).not.toContain(thirdWork.id);
      await third.navigate(account);
      await simpleWorkflow(third.page, issue.id, "transfer", li, "Return to Li and reuse the original development discussion.");
      await handler.navigate(account);
      expect((await work(li)).work_issue.id).toBe(development.id);
      await resultForm(page, issue.id, "Existing result draft", "Existing evidence draft");
      await page.getByRole("form", { name: "Submit result", exact: true }).getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("button", { name: "Continue development", exact: true }).click();
      await expect(page.getByRole("button", { name: "Prepare collaboration delivery", exact: true })).toBeVisible();
      await li.client.requestJSON(`/api/issues/${development.id}/comments`, { method: "POST", body: { content: "Reviewed fix: bounded export buffering." } });
      await page.getByRole("button", { name: "Prepare collaboration delivery", exact: true }).click();
      const selection = page.getByRole("dialog", { name: "Select delivery content", exact: true });
      await selection.getByRole("button", { name: "Reviewed fix: bounded export buffering.", exact: true }).click();
      await selection.getByRole("button", { name: "Add to result", exact: true }).click();
      await selection.getByLabel("Evidence", { exact: true }).fill("Synthetic fixture: export regression passed. https://git.example.invalid/pull/42");
      await capture(page, info.outputPath("delivery-selection.png"));
      await selection.getByRole("button", { name: "Bring back to delivery draft", exact: true }).click();
      await page.getByRole("button", { name: "Review delivery draft", exact: true }).click();
      const form = page.getByRole("form", { name: "Submit result", exact: true });
      await expect(form.getByLabel("Result", { exact: true })).toHaveValue("Existing result draft");
      await expect(form.getByLabel("Basis", { exact: true })).toHaveValue("Existing evidence draft");
      expect((await read()).delivery?.current).toBeNull();
      await capture(page, info.outputPath("delivery-append-preview.png"));
      await form.getByRole("button", { name: "Confirm append", exact: true }).click();
      await expect(form.getByLabel("Result", { exact: true })).toHaveValue("Existing result draft\n\nReviewed fix: bounded export buffering.");
      await form.getByRole("button", { name: "Submit result", exact: true }).click();
      await expect.poll(async () => (await read()).delivery?.current?.result).toContain("Reviewed fix");
      await owner.navigate(account);
      await decideClosureResult(owner.page, issue.id, li, "Please verify 500 MB input before resubmitting.");
      await handler.navigate(account);
      await page.getByRole("button", { name: "Bring feedback to development", exact: true }).click();
      await page.getByTestId("comment-composer-shell").click();
      const commentDraft = page.getByRole("textbox", { name: "Comment", exact: true });
      await commentDraft.fill("Existing local development note.");
      await page.getByRole("button", { name: "Add returned feedback to your comment draft", exact: true }).click();
      const revision = page.getByRole("dialog", { name: "Add returned feedback to your comment draft", exact: true });
      await expect(revision).toBeVisible();
      await expect(revision.getByText("Existing local development note.", { exact: true })).toBeVisible();
      await revision.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(commentDraft).toHaveText("Existing local development note.");
      await page.getByRole("button", { name: "Add returned feedback to your comment draft", exact: true }).click();
      await capture(page, info.outputPath("return-comment-preview.png"));
      const countBefore = (await db.query("SELECT count(*)::int AS n FROM comment WHERE issue_id=$1", [development.id])).rows[0].n;
      await revision.getByRole("button", { name: "Confirm append", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toContainText("Please verify 500 MB");
      await expect(commentDraft).toContainText("Existing local development note.");
      expect((await db.query("SELECT count(*)::int AS n FROM comment WHERE issue_id=$1", [development.id])).rows[0].n).toBe(countBefore);
      await page.reload();
      await expect(page.getByRole("textbox", { name: "Comment", exact: true })).toContainText("Please verify 500 MB");
      await handler.navigate(account);
      await page.getByRole("button", { name: "Bring feedback to development", exact: true }).click();
      await expect(commentDraft).toContainText("Existing local development note.");
      await expect(page.getByRole("button", { name: "Add returned feedback to your comment draft", exact: true })).toHaveCount(0);
      expect((await commentDraft.innerText()).split("Please verify 500 MB")).toHaveLength(2);
      await page.getByRole("button", { name: "Send", exact: true }).and(page.locator(":enabled")).click();
      await expect.poll(async () => (await db.query("SELECT count(*)::int AS n FROM comment WHERE issue_id=$1", [development.id])).rows[0].n).toBe(countBefore + 1);
      await handler.navigate(account);
      await submitFourRoleResult(page, issue.id, "V2: 500 MB verified in this synthetic fixture", "Second test conclusion");
      await owner.navigate(account);
      await decideClosureResult(owner.page, issue.id);
      expect((await read()).status_category).toBe("done");
      const deliveries = await zhou.client.requestJSON<{ items: unknown[] }>(`${issuePath}/acceptance-submissions`);
      expect(JSON.stringify(deliveries)).toContain("500 MB");
      expect(JSON.stringify(deliveries)).toContain("Reviewed fix: bounded export buffering.");
      expect(JSON.stringify(deliveries)).toContain("Please verify 500 MB input before resubmitting.");
      expect(JSON.stringify(deliveries)).toContain("V2: 500 MB verified");
      expect(await zhou.client.countIssueDispatches(issue.id)).toBe(0);
      await handler.navigate(account);
      await expect(page.getByRole("heading", { name: issue.title, exact: true })).toBeVisible();
      if ("native" in handler && handler.native) await nativeScreenshot(handler.native.app, page, info.outputPath(`${platform}-personal-work.png`));
      else await page.screenshot({ path: info.outputPath(`${platform}-personal-work.png`), fullPage: true });
      await info.attach("personal-work-evidence", { contentType: "application/json", body: JSON.stringify({ platform, issue_id: issue.id, development_id: development.id, lost_response_posts: posts, real_model: false, execution_assertion: "ordinary Agent queue only; selected result is synthetic fixture text" }) });
    } catch (error) {
      for (let index = 0; index < sessions.length; index += 1) {
        const session = sessions[index];
        await info.attach(`page-${index}`, { contentType: "text/plain", body: await session.page.locator("body").innerText().catch(() => "Page closed") });
        await session.page.screenshot({ path: info.outputPath(`failure-${index}.png`), fullPage: true }).catch(() => undefined);
      }
      throw error;
    } finally {
      for (const session of sessions) await session.close().catch(() => undefined);
      await db.query("UPDATE collaboration_execution_gate SET creation_enabled=$1 WHERE id=1", [previousGate]);
      await db.end();
    }
  });
}
