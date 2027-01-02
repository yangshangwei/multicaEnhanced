import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

async function login(page: Page, path: string, username: string, password: string) {
  await page.goto(path);
  await page.locator("#password-username").fill(username);
  await page.locator("#password-value").fill(password);
  await page.locator('button[type="submit"]').click();
}

// The simulated runtime has no daemon process or usable credential.
async function seedTerminal(db: pg.Client, admin: TestApiClient, fixture: {
  terminal: string; binding: string; scope: string; deployment: string; workspace: string; owner: string; label: string;
}) {
  const { terminal, binding, scope, deployment, workspace, owner, label } = fixture;
  const runtime = await admin.seedProjectRuntime();
  await db.query(`INSERT INTO managed_installation (id,organization_id,deployment_id,public_key,key_fingerprint,
    responsible_user_id,display_name,client_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
  [terminal, scope, deployment, randomBytes(32), randomBytes(32).toString("hex"), owner, label]);
  await db.query(`INSERT INTO installation_daemon_binding (id,installation_id,workspace_id,daemon_id,
    principal_user_id,auth_version,binding_epoch,authenticated_at)
    SELECT $1,$2,$3,$4,user_id,session_version,1,now()-interval '1 hour' FROM user_password_credential WHERE user_id=$5`,
  [binding, terminal, workspace, runtime.daemon_id, owner]);
  await db.query(`INSERT INTO daemon_token (token_hash,workspace_id,daemon_id,user_id,auth_version,
    installation_binding_id,installation_binding_epoch,expires_at)
    SELECT $1,workspace_id,daemon_id,principal_user_id,auth_version,id,binding_epoch,now()+interval '1 hour'
    FROM installation_daemon_binding WHERE id=$2`, [randomBytes(32).toString("hex"), binding]);
  await db.query(`UPDATE agent_runtime SET metadata=metadata||'{"capabilities":["admin_cancel_ack_v1"]}'::jsonb
    WHERE id=$1`, [runtime.id]);
  const agent = randomUUID();
  await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_id,permission_mode,owner_id)
    VALUES ($1,$2,'Maintenance fixture','local',$3,'private',$4)`, [agent, workspace, runtime.id, owner]);
  return { agent, runtime: runtime.id };
}

test.describe("single installation maintenance", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_MAINTENANCE_TEST !== "1",
    "Requires an isolated password deployment with managed installations and all alert channels disabled");
  test.use({ locale: "en-US" });

  test("checks daemon contact, active executions and cancellation evidence before maintenance", async ({ page, browser }, info) => {
    test.setTimeout(120_000);
    const { NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL, TASK_DATABASE_NAME, MULTICA_DEPLOYMENT_ID: deployment,
      E2E_PLATFORM_ADMIN_USERNAME: username, E2E_PLATFORM_ADMIN_PASSWORD: password } = process.env;
    if (!NEXT_PUBLIC_API_URL || !PLAYWRIGHT_BASE_URL || !DATABASE_URL || !TASK_DATABASE_NAME || !deployment || !username || !password) {
      throw new Error("Missing isolated maintenance fixtures");
    }
    for (const url of [NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL]) {
      expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    }
    expect(["multica", "postgres", "template0", "template1"]).not.toContain(TASK_DATABASE_NAME);
    expect(new URL(DATABASE_URL).pathname).toBe("/" + TASK_DATABASE_NAME);
    const db = new pg.Client(DATABASE_URL);
    const admin = new TestApiClient(), observer = new TestApiClient();
    const terminal = randomUUID(), binding = randomUUID(), first = randomUUID(), second = randomUUID();
    const label = "Maintenance " + terminal.slice(0, 8);
    const readerName = "observer" + terminal.slice(0, 8), readerPassword = "fixture-" + randomUUID();
    const detail = "/admin/installations/" + terminal;
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.name));
    let workspace: string | undefined, readerId: string | undefined;
    await db.connect();
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      const owner = (await admin.loginPassword(username, password)).id;
      expect(await admin.requestJSON("/api/config")).toMatchObject({
        auth_mode: "password", managed_installation_supported: true, deployment_id: deployment,
      });
      const settings = await admin.requestJSON<{ scope: string; channels: string[] }>("/api/admin/alert-deliveries");
      expect(settings.channels).toEqual([]);
      expect((await db.query("SELECT id FROM organization WHERE internal AND state='active'")).rows[0].id).toBe(settings.scope);
      workspace = (await admin.requestJSON<{ id: string }>("/api/workspaces", {
        method: "POST", body: { name: label, slug: "maintenance-" + terminal },
      })).id;
      admin.setWorkspaceId(workspace);
      const { agent, runtime } = await seedTerminal(db, admin, { terminal, binding, scope: settings.scope, deployment, workspace, owner, label });
      const start = async (id: string) => {
        const result = await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,status,context,dispatched_at,
          started_at,execution_installation_id,execution_binding_id,execution_binding_epoch,execution_admission_version)
          SELECT $1,$2,$3,'running','{}',now(),now(),id,$4,1,admission_version FROM managed_installation
          WHERE id=$5 AND admission='accepting'`, [id, agent, runtime, binding, terminal]);
        expect(result.rowCount).toBe(1);
      };
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const change = async (action: "Stop" | "Resume") => {
        await button(action + " new claims").click();
        await page.getByLabel("Reason", { exact: true }).fill(action + " for maintenance drill");
        await button("Confirm operation").click();
        await expect(page.getByText(action === "Stop"
          ? "The server has stopped new claims. In-flight work continues." : "The server permits new claims again.", { exact: true })).toBeVisible();
        await button("Close").click();
        await expect(button(action === "Stop" ? "Resume new claims" : "Stop new claims")).toBeEnabled();
      };
      const maintenance = page.getByRole("region", { name: "Maintenance", exact: true });
      const check = async (state: string, inflight: number, unconfirmed: number) => {
        await expect(maintenance.getByText(state, { exact: true })).toBeVisible({ timeout: 15_000 });
        await expect(maintenance.locator("dt:text-is('In-flight executions') + dd")).toHaveText(String(inflight));
        await expect(maintenance.locator("dt:text-is('Unconfirmed cancellations') + dd")).toHaveText(String(unconfirmed));
      };

      await start(first);
      await login(page, detail, username, password);
      await change("Stop");
      await check("Waiting for executions to finish", 1, 0);
      await db.query("UPDATE agent_runtime SET status='offline',last_seen_at=now()-interval '5 minutes' WHERE id=$1", [runtime]);
      await button("Refresh").click();
      await check("Unable to confirm", 1, 0);
      await expect(page.getByText("Unreachable", { exact: true })).toBeVisible();
      expect(await admin.requestJSON("/api" + detail)).toMatchObject({
        installation: { client_activity: { state: "active" }, maintenance: { reason_code: "heartbeat_unverified", inflight_count: 1 } },
      });
      await db.query("UPDATE agent_runtime SET status='online',last_seen_at=now() WHERE id=$1", [runtime]);
      await button("Refresh").click();
      await check("Waiting for executions to finish", 1, 0);
      expect((await db.query(`UPDATE agent_task_queue SET status='completed',completed_at=now()
        WHERE id=$1 AND status='running'`, [first])).rowCount).toBe(1);
      // Leave the tab open and let the next foreground poll detect completion.
      await check("Ready for maintenance", 0, 0);
      await page.screenshot({ path: info.outputPath("drained.png"), fullPage: true });
      const installationRead = "**/api" + detail;
      await page.route(installationRead, route => route.fulfill({ status: 503, json: {} }));
      await button("Refresh").click();
      await expect(page.getByText(/^Refresh failed\./)).toBeVisible();
      await expect(maintenance).toHaveCount(0);
      await expect(button("Resume new claims")).toBeDisabled();
      await page.unroute(installationRead);
      await button("Refresh").click();
      await check("Ready for maintenance", 0, 0);
      await change("Resume");
      await expect(maintenance).toHaveCount(0);

      await start(second);
      await change("Stop");
      await check("Waiting for executions to finish", 1, 0);
      const taskPath = "/api/admin/tasks/" + second;
      const task = await admin.requestJSON<{ execution_fence: unknown }>(taskPath);
      const receipt = await admin.requestJSON<{ operation: { id: string; confirmation: string } }>(taskPath + "/cancel", {
        method: "POST", headers: { "Idempotency-Key": randomUUID() },
        body: { expected_execution_fence: task.execution_fence, reason: "Await terminal confirmation" },
      });
      expect(receipt.operation.confirmation).toBe("pending");
      await button("Refresh").click();
      await check("Unable to confirm", 0, 1);
      await expect(maintenance).toContainText("The daemon has not confirmed");
      await page.screenshot({ path: info.outputPath("pending.png"), fullPage: true });
      await db.query("UPDATE admin_operation SET ack_deadline=now()-interval '1 minute' WHERE id=$1", [receipt.operation.id]);

      readerId = (await observer.registerPassword(readerName, readerPassword, "Maintenance observer")).id;
      await db.query("INSERT INTO platform_role_binding (user_id,role) VALUES ($1,'platform_observer')", [readerId]);
      const reader = await browser.newPage({ baseURL: PLAYWRIGHT_BASE_URL, locale: "en-US", viewport: { width: 390, height: 844 } });
      try {
        reader.on("pageerror", e => errors.push(e.name));
        await login(reader, "/admin/installations?condition=stopped&q=" + terminal, readerName, readerPassword);
        await expect(reader.getByRole("table").getByText("Unable to confirm", { exact: true })).toBeVisible();
        await reader.getByRole("link", { name: label, exact: true }).click();
        await expect(reader.getByRole("region", { name: "Maintenance", exact: true })).toContainText("Unable to confirm");
        await expect(reader.getByRole("button", { name: /new claims/ })).toHaveCount(0);
        // Simulate the committed late receipt. The authenticated daemon protocol is exercised in Go.
        expect((await db.query(`UPDATE admin_operation SET confirmation='confirmed',state='succeeded',result_code='daemon_stopped',
          reconciliation_state='complete',confirmed_at=now(),version=version+1
          WHERE id=$1 AND target_installation_id=$2 AND ack_deadline<now() AND confirmation IN ('pending','unconfirmed')`,
        [receipt.operation.id, terminal])).rowCount).toBe(1);
        await expect(reader.getByText("Ready for maintenance", { exact: true })).toBeVisible({ timeout: 15_000 });
        await reader.screenshot({ path: info.outputPath("observer-mobile.png"), fullPage: true });
      } finally { await reader.close(); }
      await check("Ready for maintenance", 0, 0);
      await change("Resume");
      await expect(maintenance).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      try {
        if (readerId) {
          await db.query("DELETE FROM platform_role_binding WHERE user_id=$1", [readerId]);
          await observer.deletePasswordAccount(readerName);
        }
        if (workspace) {
          const targets = [terminal, first, second];
          await db.query("DELETE FROM admin_audit_event WHERE target_id=ANY($1::uuid[])", [targets]);
          await db.query("DELETE FROM admin_operation WHERE target_id=ANY($1::uuid[])", [targets]);
          await db.query("DELETE FROM daemon_token WHERE installation_binding_id=$1", [binding]);
          await db.query("DELETE FROM installation_daemon_binding WHERE id=$1 AND installation_id=$2", [binding, terminal]);
          await db.query("DELETE FROM managed_installation WHERE id=$1 AND deployment_id=$2", [terminal, deployment]);
          await admin.deleteFeatureWorkspace(workspace);
        }
      } finally { await db.end(); }
    }
  });
});
