import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("platform alert monitoring", () => {
  // Requires an empty, disposable organization. The alert and audit history survive this test.
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_MONITOR_TEST !== "1",
    "Requires an isolated password deployment with external delivery disabled");
  test.use({ locale: "en-US" });

  test("saves the offline limit and traces monitor-only rate and capacity alerts to their executions", async ({ page }, info) => {
    test.setTimeout(210_000);
    const { NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL, TASK_DATABASE_NAME,
      E2E_PLATFORM_ADMIN_USERNAME: username, E2E_PLATFORM_ADMIN_PASSWORD: password } = process.env;
    if (!NEXT_PUBLIC_API_URL || !PLAYWRIGHT_BASE_URL || !DATABASE_URL || !TASK_DATABASE_NAME || !username || !password) {
      throw new Error("Missing isolated platform administrator fixtures");
    }
    for (const url of [NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL]) {
      expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    }
    expect(["multica", "postgres", "template0", "template1"]).not.toContain(TASK_DATABASE_NAME);
    const db = new pg.Client(DATABASE_URL);
    const admin = new TestApiClient();
    const agent = randomUUID();
    let workspace: string | undefined;
    await db.connect();
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      const account = await admin.loginPassword(username, password);
      const settings = () => admin.requestJSON<{ scope: string; aggregate_notifications_enabled: boolean;
        alert_thresholds: { offline_minutes: number; version: string } }>("/api/admin/settings");
      const initial = await settings();
      expect((await db.query("SELECT id FROM organization WHERE internal AND state='active'")).rows[0].id).toBe(initial.scope);
      expect(initial.aggregate_notifications_enabled).toBe(false);
      expect((await admin.requestJSON<{ channels: string[] }>("/api/admin/alert-deliveries")).channels).toEqual([]);
      expect((await db.query("SELECT 1 FROM agent_task_queue WHERE completed_at >= now() - interval '15 minutes' AND status IN ('completed','failed') LIMIT 1")).rowCount).toBe(0);
      expect((await db.query("SELECT 1 FROM admin_alert WHERE rule='failure_rate' AND condition_active LIMIT 1")).rowCount).toBe(0);

      await page.goto("/admin/settings");
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      await expect(page.getByText(/recorded here only/)).toBeVisible();
      await page.getByRole("button", { name: "Edit alert thresholds" }).click();
      const offline = page.getByRole("spinbutton", { name: "Terminal offline (minutes)" });
      await expect(offline).toHaveValue(String(initial.alert_thresholds.offline_minutes));
      const minutes = initial.alert_thresholds.offline_minutes === 45 ? 30 : 45;
      await offline.fill(String(minutes));
      await page.getByRole("spinbutton", { name: "Queue timeout (minutes)" }).fill("5");
      await page.getByLabel("Reason", { exact: true }).fill("Exercise terminal monitoring");
      await page.getByRole("button", { name: "Confirm operation" }).click();
      await expect(page.getByText("Alert thresholds updated.", { exact: true })).toBeVisible();
      const saved = (await settings()).alert_thresholds;
      expect(saved.offline_minutes).toBe(minutes);
      expect(BigInt(saved.version)).toBe(BigInt(initial.alert_thresholds.version) + 1n);
      await page.getByRole("link", { name: "View target audit history" }).click();
      await expect(page.getByText(`Terminal offline ${minutes} min`, { exact: true })).toBeVisible();

      const created = await admin.requestJSON<{ id: string }>("/api/workspaces", { method: "POST",
        body: { name: "Monitoring drill", slug: "monitor-" + randomUUID() } });
      workspace = created.id;
      admin.setWorkspaceId(workspace);
      const runtime = await admin.seedProjectRuntime();
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$2,'Monitor agent','local','{}','private','private',$3,$4)`, [agent, workspace, account.id, runtime.id]);
      // Insert the whole denominator in one statement so no scan can see a partially completed sample.
      await db.query(`INSERT INTO agent_task_queue(agent_id,runtime_id,status,created_at,completed_at)
        SELECT $1,$2,CASE WHEN n<=4 THEN 'failed' ELSE 'completed' END,now()-interval '3 minutes',
          now()-interval '2 minutes'+n*interval '1 second' FROM generate_series(1,20) n`, [agent, runtime.id]);
      const queued = randomUUID();
      await db.query(`INSERT INTO agent_task_queue(id,agent_id,runtime_id,status,created_at)
        VALUES ($1,$2,$3,'queued',now()-interval '8 minutes')`, [queued, agent, runtime.id]);
      const episodes = () => db.query<{ id: string; rule: string; severity: string; trigger_evidence: Record<string, unknown> }>(
        `SELECT id,rule,severity,trigger_evidence FROM admin_alert WHERE organization_id=$1 AND condition_active
         AND ((rule='failure_rate' AND subject_id=$1) OR (rule='capacity_shortage' AND subject_id=$2)) ORDER BY rule`, [initial.scope, agent]);
      await expect.poll(async () => (await episodes()).rowCount, { timeout: 45_000 }).toBe(2);
      const rows = (await episodes()).rows;
      expect(rows).toMatchObject([
        { rule: "capacity_shortage", severity: "warning", trigger_evidence: { queued: 1, reason: "runtime_unavailable" } },
        { rule: "failure_rate", severity: "warning", trigger_evidence: { total: 20, failed: 4, affected_workspaces: 1 } },
      ]);
      const [capacity, rate] = rows;
      await page.goto("/admin/alerts?rule=failure_rate");
      await page.getByRole("link", { name: "High execution failure rate", exact: true }).click();
      await expect(page.getByText("20% (4/20)", { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath("failure-rate.png"), fullPage: true });
      await page.getByRole("link", { name: "View failed executions" }).click();
      await expect(page.locator('main a[href^="/admin/tasks/"]')).toHaveCount(4);
      const filters = new URL(page.url()).searchParams;
      expect(filters.get("time_from")).toBe(rate!.trigger_evidence.window_from);
      expect(filters.get("time_to")).toBe(rate!.trigger_evidence.window_to);

      // Cross the critical threshold without losing the opening sample or creating a new episode.
      await db.query(`INSERT INTO agent_task_queue(agent_id,runtime_id,status,created_at,completed_at)
        SELECT $1,$2,'failed',now()-interval '5 seconds',now() FROM generate_series(1,10)`, [agent, runtime.id]);
      await expect.poll(async () => (await episodes()).rows.find(row => row.rule === "failure_rate"),
        { timeout: 45_000 }).toMatchObject({ id: rate!.id, severity: "critical",
        trigger_evidence: { total: 20, failed: 4, critical_window: { total: 30, failed: 14 } } });
      await page.goto(`/admin/alerts/${rate!.id}`);
      await expect(page.getByText("20% (4/20)", { exact: true })).toBeVisible();
      await expect(page.getByText("46.7% (14/30)", { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath("critical-window.png"), fullPage: true });
      await page.getByRole("link", { name: "View failures in the critical window" }).click();
      await expect(page.locator('main a[href^="/admin/tasks/"]')).toHaveCount(14);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/admin/alerts/${capacity!.id}`);
      await expect(page.getByText("Runtime unavailable", { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("capacity-mobile.png"), fullPage: true });
      await page.getByRole("link", { name: "View current queue" }).click();
      await expect(page.locator(`main a[href^="/admin/tasks/${queued}"]`)).toHaveCount(1);
      await db.query("UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE id=$1", [queued]);
      await expect.poll(async () => (await db.query("SELECT resolution_code FROM admin_alert WHERE id=$1", [capacity!.id])).rows[0].resolution_code,
        { timeout: 45_000 }).toBe("queue_drained");
      await page.getByRole("link", { name: "Back to alert", exact: true }).click();
      await expect(page.getByText("No executions remain queued for the agent")).toBeVisible({ timeout: 15_000 });
      expect((await db.query("SELECT 1 FROM admin_alert_delivery WHERE alert_id=ANY($1::uuid[])", [rows.map(row => row.id)])).rowCount).toBe(0);

      // The ten new failures also trigger a streak. Preserve its real
      // recovery before deleting the temporary workspace, or the independent
      // watchdog would correctly flag missing evidence on subsequent scans.
      await db.query(`INSERT INTO agent_task_queue(agent_id,runtime_id,status,created_at,completed_at)
        VALUES ($1,$2,'completed',now()-interval '1 second',now())`, [agent, runtime.id]);
      await expect.poll(async () => (await db.query(`SELECT 1 FROM admin_alert
        WHERE subject_id=$1 AND rule='consecutive_failures' AND resolution_code='agent_succeeded'`,
      [agent])).rowCount, { timeout: 45_000 }).toBe(1);
    } finally {
      await db.end();
      if (workspace) await admin.deleteFeatureWorkspace(workspace);
    }
  });
});
