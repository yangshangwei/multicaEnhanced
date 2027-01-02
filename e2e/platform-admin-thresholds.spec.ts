import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("organization alert thresholds", () => {
  // The organization override and its audit history survive the test.
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_THRESHOLD_TEST !== "1",
    "Requires a disposable password deployment with no external notification channels");
  test.use({ locale: "en-US" });

  test("saves both timeouts, links the audit, and rejects an edit racing the detector", async ({ page }, info) => {
    test.setTimeout(150_000);
    const { NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL, TASK_DATABASE_NAME,
      E2E_PLATFORM_ADMIN_USERNAME: username, E2E_PLATFORM_ADMIN_PASSWORD: password } = process.env;
    if (!NEXT_PUBLIC_API_URL || !PLAYWRIGHT_BASE_URL || !DATABASE_URL || !TASK_DATABASE_NAME || !username || !password) {
      throw new Error("Missing isolated platform administrator fixtures");
    }
    for (const url of [NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL]) {
      expect(["127.0.0.1", "localhost"]).toContain(new URL(url).hostname);
    }
    expect(["multica", "postgres", "template0", "template1"]).not.toContain(TASK_DATABASE_NAME);
    const db = new pg.Client(DATABASE_URL);
    await db.connect();
    const admin = new TestApiClient();
    const owner = new TestApiClient();
    const name = "limits" + randomUUID().replaceAll("-", "").slice(0, 16);
    let workspace: string | undefined;
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      await admin.loginPassword(username, password);
      const settings = () => admin.requestJSON<{ scope: string; alert_thresholds: {
        queue_minutes: number; run_minutes: number; version: string; source: string;
      } }>("/api/admin/settings");
      const initial = await settings();
      expect((await db.query("SELECT id FROM organization WHERE internal AND state='active'")).rows[0].id).toBe(initial.scope);
      const update = (version: string, queue: number, run: number) => admin.requestJSON("/api/admin/alert-thresholds", {
        method: "POST", headers: { "Idempotency-Key": randomUUID() },
        body: { organization_id: initial.scope, expected_version: version, queue_minutes: queue, run_minutes: run, reason: "Detector boundary check" },
      });

      await page.goto("/admin/settings");
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      const edit = page.getByRole("button", { name: "Edit alert thresholds" });
      const confirm = page.getByRole("button", { name: "Confirm operation" });
      const queue = page.getByRole("spinbutton", { name: "Queue timeout (minutes)" });
      const run = page.getByRole("spinbutton", { name: "Run timeout (minutes)" });
      await edit.click();
      await expect(queue).toHaveValue(String(initial.alert_thresholds.queue_minutes));
      await expect(run).toHaveValue(String(initial.alert_thresholds.run_minutes));
      await queue.fill("30");
      await run.fill("90");
      await page.getByLabel("Reason", { exact: true }).fill("Review before the shift");
      await page.screenshot({ path: info.outputPath("thresholds.png"), fullPage: true });
      await confirm.click();
      await expect(page.getByText("Alert thresholds updated.", { exact: true })).toBeVisible();
      const saved = (await settings()).alert_thresholds;
      expect(saved).toMatchObject({ queue_minutes: 30, run_minutes: 90, source: "organization" });
      expect(BigInt(saved.version)).toBe(BigInt(initial.alert_thresholds.version) + 1n);
      await page.getByRole("link", { name: "View target audit history" }).click();
      await expect(page).toHaveURL(/operation_id=/);
      await expect(page.locator("main ol > li")).toHaveCount(1);
      await expect(page.getByText("Queue 30 min, run 90 min", { exact: true }).last()).toBeVisible();

      const account = await owner.registerPassword(name, "fixture-" + randomUUID(), "Threshold test");
      workspace = (await owner.ensureWorkspace("Thresholds", "thresholds-" + randomUUID())).id;
      const runtime = await owner.seedProjectRuntime();
      const agent = randomUUID(), queued = randomUUID(), running = randomUUID();
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$2,'Timeout test','local','{}','private','private',$3,$4)`, [agent, workspace, account.id, runtime.id]);
      await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,status,created_at,started_at,context)
        VALUES ($1,$3,$4,'queued',now()-interval '8 minutes',NULL,'{}'),
               ($2,$3,$4,'running',now()-interval '8 minutes',now()-interval '8 minutes','{}')`, [queued, running, agent, runtime.id]);
      const alerts = async () => (await db.query(`SELECT rule,status FROM admin_alert
        WHERE organization_id=$1 AND subject_id IN ($2,$3) ORDER BY rule`, [initial.scope, queued, running])).rows;
      expect(await alerts()).toEqual([]);

      await page.goto("/admin/settings");
      await page.setViewportSize({ width: 390, height: 844 });
      await edit.click();
      await expect(queue).toHaveValue("30");
      await run.fill("80");
      await page.getByLabel("Reason", { exact: true }).fill("Outdated edit");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("thresholds-mobile.png"), fullPage: true });
      // Commit a competing real request after the browser has sent its original version.
      await page.route("**/api/admin/alert-thresholds", async route => {
        if (route.request().method() === "POST") await update(saved.version, 2, 4);
        await route.continue();
      });
      await confirm.click();
      await expect(page.getByText(/The thresholds changed before you saved/)).toBeVisible();
      const winner = (await settings()).alert_thresholds;
      expect(winner).toMatchObject({ queue_minutes: 2, run_minutes: 4 });
      expect(BigInt(winner.version)).toBe(BigInt(saved.version) + 1n);
      await expect.poll(alerts, { timeout: 45_000 }).toEqual([
        { rule: "queue_timeout", status: "open" }, { rule: "run_timeout", status: "open" },
      ]);
      await update(winner.version, 30, 90);
      await expect.poll(alerts, { timeout: 45_000 }).toEqual([
        { rule: "queue_timeout", status: "resolved" }, { rule: "run_timeout", status: "resolved" },
      ]);
    } finally {
      await db.end();
      if (workspace) {
        await owner.deleteFeatureWorkspace(workspace);
        await owner.deletePasswordAccount(name);
      }
    }
  });
});
