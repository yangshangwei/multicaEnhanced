import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as proxyRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import type { CollaborationIssue } from "../packages/core/collaboration/schema";
import { passwordActor, type HandoffActor } from "./fixtures/collaboration-offline-handoff";
import { deepLink, openDesktop } from "./fixtures/collaboration-native";
import { simpleWorkflow, decideClosureResult } from "./fixtures/collaboration-business-scenarios";
import { submitFourRoleResult } from "./fixtures/collaboration-four-role-acceptance";

test.use({ actionTimeout: 20_000, trace: "off" });
for (const platform of ["Web", "Electron"] as const) {
  test(`${platform}: same-space backlog, self completion, compatibility and final handler acceptance`, async ({ browser }, info) => {
    test.setTimeout(240_000);
    test.skip(process.env.MULTICA_PERSONAL_WORK_E2E !== "1", "Requires task-owned personal-work API and built clients");
    const api = process.env.COLLABORATION_E2E_API_URL!;
    const web = process.env.PLAYWRIGHT_BASE_URL!;
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
    expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(process.env.TASK_DATABASE_NAME);
    expect(process.env.TASK_DATABASE_NAME).toMatch(/^multica_personal_work_/);
    const previousGate = (await db.query("SELECT creation_enabled FROM collaboration_execution_gate WHERE id=1")).rows[0].creation_enabled;
    await db.query("UPDATE collaboration_execution_gate SET creation_enabled=true WHERE id=1");
    const key = randomUUID().replaceAll("-", "").slice(0, 10);
    const actor = (name: string) => passwordActor(api, `compat${key}${name}`, `${name} compat ${platform}`);
    // Register one actor at a time to respect the password service's bounded capacity.
    const zhou = await actor("zhou");
    const li = await actor("li");
    const wang = await actor("wang");
    const zhang = await actor("zhang");
    const workspace = await zhou.client.ensureWorkspace(`Self ${key}`, `compat-${key}`);
    const runtime = await zhou.client.seedProjectRuntime();
    const agent = await zhou.client.requestJSON<{ id: string; name: string }>("/api/agents", { method: "POST", body: { name: `Controlled ${key}`, runtime_id: runtime.id, permission_mode: "private" } });
    const create = (handler: HandoffActor, title: string) => zhou.client.requestJSON<CollaborationIssue>("/api/collaboration/issues", { method: "POST", headers: { "Idempotency-Key": randomUUID() }, body: { source_workspace_id: workspace.id, handler_user_id: handler.id, title, description: "Synthetic reviewed requirement", attachment_ids: [] } });
    const self = await create(zhou, `Same-space self ${key}`);
    const chain = await create(li, `Final handler result ${key}`);
    const detail = `/api/collaboration/issues/${chain.id}`;
    let mode: "normal" | "personal-missing" | "human-missing" = "normal";
    // Native fetch may bypass Chromium routing. Modify actual task-owned HTTP
    // responses, keeping the deployed server and its database unchanged.
    const proxy = createServer((incoming, outgoing) => {
      const upstream = proxyRequest(new URL(incoming.url ?? "/", api), {
        method: incoming.method, headers: { ...incoming.headers, host: new URL(api).host, "accept-encoding": "identity" },
      }, response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          let body = Buffer.concat(chunks);
          if (mode !== "normal" && incoming.method === "GET" && new URL(incoming.url ?? "/", api).pathname === detail && response.statusCode === 200) {
            const value = JSON.parse(body.toString()); delete value.personal_work_issue_version;
            if (mode === "human-missing") delete value.human_delivery_version;
            body = Buffer.from(JSON.stringify(value));
          }
          const headers = { ...response.headers };
          delete headers["transfer-encoding"]; delete headers["content-length"];
          outgoing.writeHead(response.statusCode ?? 502, { ...headers, "content-length": body.length });
          outgoing.end(body);
        });
      });
      upstream.on("error", () => { outgoing.writeHead(502); outgoing.end(); });
      incoming.pipe(upstream);
    });
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
    const proxyUrl = `http://localhost:${(proxy.address() as AddressInfo).port}`;
    const route = (id: string) => `/account?view=participating&issue=${id}`;
    const sessions: { page: Page; navigate(path: string): Promise<void>; close(): Promise<void> }[] = [];
    const open = async (actor: HandoffActor, issue: CollaborationIssue) => {
      if (platform === "Electron") {
        const native = await openDesktop(mkdtempSync(join(tmpdir(), `personal-compat-${key}-`)), { token: await actor.login(), serverUrl: proxyUrl, deepLink: `multica://account${route(issue.id).slice(8)}` });
        await actor.authenticateWeb(native.page); await native.start();
        const session = { page: native.page, navigate: (path: string) => deepLink(native.app, path), close: () => native.app.close() };
        sessions.push(session);
        // Document load precedes auth recovery and the native link commit.
        // The workflow's reload must preserve an already opened destination.
        await expect(native.page.getByRole("heading", { name: issue.title, exact: true })).toBeVisible();
        return session;
      }
      const context = await browser.newContext(), page = await context.newPage(); await actor.authenticateWeb(page);
      const session = { page, navigate: async (path: string) => { await page.goto(new URL(path, web).href); }, close: () => context.close() };
      sessions.push(session); await session.navigate(route(issue.id)); return session;
    };
    try {
      const owner = await open(zhou, self), page = owner.page;
      await page.getByRole("button", { name: "Develop with my Agent", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Create my development issue", exact: true });
      await dialog.getByRole("button", { name: "Target workspace", exact: true }).click();
      await page.getByRole("option", { name: `${workspace.name} ${workspace.slug}`, exact: true }).click();
      await dialog.getByRole("button", { name: "Agent", exact: true }).click();
      await page.locator(`[data-actor-key="agent:${agent.id}"] button[data-picker-item]`).click();
      await dialog.getByRole("button", { name: "Initial status", exact: true }).click();
      const backlogPreviewResponse = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/issues/preview-trigger"
        && response.request().postDataJSON()?.status === "backlog");
      await page.getByRole("option", { name: /^Backlog/ }).click();
      const backlogPreview = await backlogPreviewResponse;
      expect(backlogPreview.status()).toBe(200);
      expect(backlogPreview.request().headers()["x-workspace-id"]).toBe(workspace.id);
      expect(backlogPreview.request().headers()["x-workspace-slug"] ?? "").toBe("");
      expect(await backlogPreview.json()).toMatchObject({ total_count: 0, triggers: [] });
      await expect(dialog.getByText("Only the issue will be created; the Agent will not be triggered.", { exact: true })).toBeVisible();
      await dialog.getByRole("combobox", { name: "Target project", exact: true }).click();
        await page.getByRole("option", { name: "No project for now", exact: true }).click();
        await dialog.getByRole("checkbox", { name: "I reviewed the target project and final task text.", exact: true }).check();
        await dialog.getByRole("button", { name: "Create and open", exact: true }).click();
      await expect(page.getByRole("button", { name: "Prepare collaboration delivery", exact: true })).toBeVisible();
      const linked = await zhou.client.requestJSON<{ work_issue: { id: string; workspace_id: string } }>(`/api/collaboration/issues/${self.id}/my-work-issue`);
      expect(linked.work_issue.workspace_id).toBe(workspace.id);
      expect(await zhou.client.countIssueDispatches(linked.work_issue.id)).toBe(0);
      await owner.navigate(route(self.id));
      await submitFourRoleResult(page, self.id, "Self-reviewed synthetic completion note", "", undefined, true);
      const complete = await zhou.client.requestJSON<CollaborationIssue>(`/api/collaboration/issues/${self.id}`);
      expect(complete.status_category).toBe("done");
      expect(complete.delivery?.latest).toMatchObject({ result: "Self-reviewed synthetic completion note", decision: { kind: "accepted", actor_user_id: zhou.id } });
      expect(await zhou.client.countIssueDispatches(self.id)).toBe(0);
      const first = await open(li, chain);
      await expect(first.page.getByRole("heading", { name: chain.title, exact: true })).toBeVisible();
      {
        mode = "personal-missing";
        const matchDetail = (url: URL) => url.pathname === detail;
        if (platform === "Web") await first.page.route(matchDetail, async intercepted => {
          if (intercepted.request().method() !== "GET") return intercepted.continue();
          const response = await intercepted.fetch();
          const body = await response.json(); delete body.personal_work_issue_version;
          if (mode === "human-missing") delete body.human_delivery_version;
          await intercepted.fulfill({ response, json: body });
        });
        await first.page.reload();
        await expect(first.page.getByRole("heading", { name: chain.title, exact: true })).toBeVisible();
        await expect(first.page.getByRole("button", { name: "Develop with my Agent", exact: true })).toHaveCount(0);
        await expect(first.page.getByRole("button", { name: "Start work", exact: true })).toBeVisible();
        mode = "human-missing"; await first.page.reload();
        await expect(first.page.getByText("Upgrade the server to modify collaboration tasks. Your drafts are saved.", { exact: true })).toBeVisible();
        await expect(first.page.getByRole("button", { name: "Start work", exact: true })).toHaveCount(0);
        await expect(first.page.getByRole("button", { name: "Submit result", exact: true })).toHaveCount(0);
        mode = "normal";
        if (platform === "Web") await first.page.unroute(matchDetail);
        await first.page.reload();
      }
      await simpleWorkflow(first.page, chain.id, "transfer", wang, "Li hands to Wang");
      const second = await open(wang, chain);
      await simpleWorkflow(second.page, chain.id, "transfer", zhang, "Wang hands to Zhang");
      const last = await open(zhang, chain);
      await submitFourRoleResult(last.page, chain.id, "Zhang's final reviewed result", "Synthetic verification by final handler");
      const pending = await zhou.client.requestJSON<CollaborationIssue>(detail);
      expect(pending.delivery?.current?.author_user_id).toBe(zhang.id);
      await owner.navigate(route(chain.id));
      await decideClosureResult(owner.page, chain.id);
      const accepted = await zhou.client.requestJSON<CollaborationIssue>(detail);
      expect(accepted.status_category).toBe("done");
      expect(accepted.delivery?.latest).toMatchObject({ author_user_id: zhang.id, decision: { kind: "accepted", actor_user_id: zhou.id } });
      expect(await zhou.client.countIssueDispatches(chain.id)).toBe(0);
      await info.attach("compatibility-evidence", { contentType: "application/json", body: JSON.stringify({ platform, self_issue: self.id, work_issue: linked.work_issue.id, backlog_dispatches: 0, chain_issue: chain.id, final_author: zhang.id, acceptor: zhou.id, compatibility: platform === "Web" ? "controlled response-marker omission" : "task-owned HTTP proxy response-marker omission", real_model: false }) });
      await page.screenshot({ path: info.outputPath(`${platform}-compatibility.png`), fullPage: true });
    } catch (error) {
      for (const [index, session] of sessions.entries()) {
        await info.attach(`failure-page-${index}`, { contentType: "text/plain", body: await session.page.locator("body").innerText().catch(() => "Page closed") });
        await session.page.screenshot({ path: info.outputPath(`failure-${index}.png`), fullPage: true }).catch(() => undefined);
      }
      throw error;
    } finally { for (const session of sessions) await session.close(); proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve())); await db.query("UPDATE collaboration_execution_gate SET creation_enabled=$1 WHERE id=1", [previousGate]); await db.end(); }
  });
}
