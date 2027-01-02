import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("prolonged terminal outages", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_OFFLINE_TEST !== "1",
    "Requires an isolated managed installation deployment with external delivery disabled");
  test.use({ locale: "en-US" });

  test("requires a recent daemon heartbeat to recover a paused terminal", async ({ page }, info) => {
    test.setTimeout(180_000);
    const { NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL, TASK_DATABASE_NAME, MULTICA_DEPLOYMENT_ID: deployment,
      E2E_PLATFORM_ADMIN_USERNAME: username, E2E_PLATFORM_ADMIN_PASSWORD: password } = process.env;
    if (!NEXT_PUBLIC_API_URL || !PLAYWRIGHT_BASE_URL || !DATABASE_URL || !TASK_DATABASE_NAME || !deployment || !username || !password) {
      throw new Error("Missing isolated managed installation fixtures");
    }
    for (const url of [NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL]) {
      expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    }
    expect(["multica", "postgres", "template0", "template1"]).not.toContain(TASK_DATABASE_NAME);
    const admin = new TestApiClient();
    const db = new pg.Client(DATABASE_URL);
    const terminal = randomUUID(), binding = randomUUID();
    const label = "Offline drill " + terminal.slice(0, 8);
    let workspace: string | undefined;
    let seeded = false;
    await db.connect();
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      const account = await admin.loginPassword(username, password);
      expect(await admin.requestJSON("/api/config")).toMatchObject({
        auth_mode: "password", managed_installation_supported: true, deployment_id: deployment,
      });
      const settings = await admin.requestJSON<{ scope: string; alert_thresholds: { offline_minutes: number } }>("/api/admin/settings");
      expect((await db.query("SELECT id FROM organization WHERE internal AND state='active'")).rows[0].id).toBe(settings.scope);
      expect((await admin.requestJSON<{ channels: string[] }>("/api/admin/alert-deliveries")).channels).toEqual([]);
      const minutes = settings.alert_thresholds.offline_minutes;
      expect(minutes).toBeGreaterThanOrEqual(30);
      const created = await admin.requestJSON<{ id: string }>("/api/workspaces", { method: "POST",
        body: { name: "Offline drill", slug: "offline-" + randomUUID() } });
      workspace = created.id;
      admin.setWorkspaceId(workspace);
      const runtime = await admin.seedProjectRuntime();
      // Match the service fixture's binding and active credential checks. No usable daemon token is issued.
      await db.query("BEGIN");
      try {
        await db.query(`INSERT INTO managed_installation(id,organization_id,deployment_id,public_key,key_fingerprint,
          responsible_user_id,display_name,client_seen_at,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,now(),now()-interval '2 days')`,
        [terminal, settings.scope, deployment, randomBytes(32), randomBytes(32).toString("hex"), account.id, label]);
        await db.query(`INSERT INTO installation_daemon_binding(id,installation_id,workspace_id,daemon_id,
          principal_user_id,auth_version,binding_epoch,authenticated_at,created_at)
          SELECT $1,$2,$3,$4,user_id,session_version,1,now()-interval '1 day',now()-interval '1 day'
          FROM user_password_credential WHERE user_id=$5`, [binding, terminal, workspace, runtime.daemon_id, account.id]);
        const credential = await db.query(`INSERT INTO daemon_token(token_hash,workspace_id,daemon_id,user_id,auth_version,
          installation_binding_id,installation_binding_epoch,expires_at)
          SELECT $1,workspace_id,daemon_id,principal_user_id,auth_version,id,binding_epoch,now()+interval '1 hour'
          FROM installation_daemon_binding WHERE id=$2`, [randomBytes(32).toString("hex"), binding]);
        expect(credential.rowCount).toBe(1);
        await db.query("UPDATE agent_runtime SET status='offline',last_seen_at=now()-$2::int*interval '1 minute' WHERE id=$1",
          [runtime.id, minutes - 2]);
        await db.query("COMMIT");
        seeded = true;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
      const nextScan = async () => {
        const mark = (await db.query("SELECT clock_timestamp() AS at")).rows[0].at;
        await expect.poll(async () => (await db.query(`SELECT 1 FROM admin_alert_detector_state
          WHERE organization_id=$1 AND rule='installation_offline' AND cycle_started_at>$2
            AND scan_complete AND source_state='healthy' AND last_successful_at>=cycle_started_at`, [settings.scope, mark])).rowCount,
        { timeout: 40_000 }).toBe(1);
      };
      const episodes = async () => (await db.query(`SELECT id,rule,status,condition_active,resolution_code,
        trigger_evidence FROM admin_alert WHERE subject_id=$1 AND organization_id=$2`, [terminal, settings.scope])).rows;
      await nextScan();
      expect(await episodes()).toEqual([]);
      await db.query("UPDATE agent_runtime SET last_seen_at=now()-$2::int*interval '1 minute' WHERE id=$1", [runtime.id, minutes + 2]);
      await nextScan();
      const opened = await episodes();
      expect(opened).toMatchObject([{ rule: "installation_offline", status: "open", condition_active: true,
        trigger_evidence: { offline_minutes: minutes } }]);

      await page.goto(`/admin/alerts?rule=installation_offline&subject_id=${terminal}`);
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      await page.getByRole("link", { name: "Prolonged terminal outage", exact: true }).click();
      await expect(page.getByText(`${minutes} min`, { exact: true })).toBeVisible();
      await expect(page.getByText("Last daemon heartbeat", { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath("offline.png"), fullPage: true });
      await page.getByRole("link", { name: "Terminal · " + label, exact: true }).click();
      await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Stop new claims", exact: true }).click();
      await page.getByLabel("Reason", { exact: true }).fill("Verify paused terminal recovery");
      await page.getByRole("button", { name: "Confirm operation", exact: true }).click();
      await expect(page.getByText("The server has stopped new claims. In-flight work continues.", { exact: true })).toBeVisible();
      await nextScan();
      expect(await episodes()).toEqual(opened);

      await db.query("UPDATE agent_runtime SET status='online',last_seen_at=now() WHERE id=$1", [runtime.id]);
      await nextScan();
      expect(await episodes()).toEqual([{ ...opened[0], status: "resolved", condition_active: false, resolution_code: "daemon_reachable" }]);
      expect((await db.query("SELECT admission FROM managed_installation WHERE id=$1", [terminal])).rows[0].admission).toBe("stopped");
      await page.getByRole("link", { name: "Back to alert", exact: true }).click();
      await expect(page.getByText("The daemon is reachable again", { exact: true })).toBeVisible({ timeout: 15_000 });
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("offline-recovered-mobile.png"), fullPage: true });
    } finally {
      try {
        if (seeded) {
          await db.query("DELETE FROM daemon_token WHERE installation_binding_id=$1", [binding]);
          await db.query("DELETE FROM installation_daemon_binding WHERE id=$1 AND installation_id=$2", [binding, terminal]);
          await db.query("DELETE FROM managed_installation WHERE id=$1 AND deployment_id=$2", [terminal, deployment]);
        }
        if (workspace) await admin.deleteFeatureWorkspace(workspace);
      } finally {
        await db.end();
      }
    }
  });
});
