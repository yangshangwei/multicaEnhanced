import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("organization alert silences", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_SILENCE_TEST !== "1" ||
    process.env.E2E_ADMIN_LOOPBACK_DELIVERY !== "1",
  "Requires a disposable password deployment with only a local Webhook");
  test.use({ locale: "en-US" });

  test("keeps detector evidence and releases only the outstanding opening at expiry", async ({ page }, info) => {
    test.setTimeout(180_000);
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
    const owner = new TestApiClient();
    const name = "mute" + randomUUID().replaceAll("-", "").slice(0, 16);
    const agent = randomUUID(), active = randomUUID(), transient = randomUUID();
    let workspace: string | undefined;
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      const account = await owner.registerPassword(name, "fixture-" + randomUUID(), "Silence test");
      workspace = (await owner.ensureWorkspace("Maintenance", "maintenance-" + randomUUID())).id;
      const runtime = await owner.seedProjectRuntime();
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$2,'Maintenance task','local','{}','private','private',$3,$4)`, [agent, workspace, account.id, runtime.id]);

      await page.goto("/admin/settings");
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      const start = page.getByRole("button", { name: "Silence Queue timeout" });
      const confirm = page.getByRole("button", { name: "Confirm operation" });
      const reason = page.getByLabel("Reason", { exact: true });
      await start.click();
      await page.getByRole("spinbutton", { name: "Silence duration (minutes)" }).fill("1");
      await reason.fill("Scheduled maintenance");
      await page.screenshot({ path: info.outputPath("silence.png"), fullPage: true });
      await confirm.click();
      await expect(page.getByText("Alert notifications silenced.", { exact: true })).toBeVisible();
      const deadline = (await db.query(`SELECT silenced_until FROM admin_alert_detector_state
        WHERE rule='queue_timeout' AND silenced_until>now() AND organization_id IN
        (SELECT id FROM organization WHERE internal AND state='active')`)).rows[0].silenced_until as Date;

      // Older than the largest configurable queue timeout, including on a reused threshold fixture.
      await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,status,created_at,context)
        VALUES ($1,$3,$4,'queued',now()-interval '40 days','{}'),($2,$3,$4,'queued',now()-interval '40 days','{}')`,
      [active, transient, agent, runtime.id]);
      await page.getByRole("link", { name: "View target audit history" }).click();
      await expect(page).toHaveURL(/operation_id=/);
      await expect(page.locator("main ol > li")).toHaveCount(1);
      await expect(page.locator("main ol > li")).toContainText("Scheduled maintenance");
      await expect(page.locator("main ol > li")).toContainText("Queue timeout · Silenced until");

      const events = async (task: string) => (await db.query<{
        id: string; alert_id: string; event: string; status: string; attempts: number; finished_at: Date | null; condition_active: boolean;
      }>(`SELECT d.id,d.alert_id,d.event,d.status,d.attempts,d.finished_at,a.condition_active
        FROM admin_alert_delivery d JOIN admin_alert a ON a.id=d.alert_id AND a.organization_id=d.organization_id
        WHERE a.subject_id=$1 AND d.channel='webhook' ORDER BY d.event`, [task])).rows;
      const finish = (id: string) => db.query("UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE id=$1", [id]);
      await expect.poll(async () => (await events(transient)).length, { timeout: 30_000 }).toBe(1);
      await finish(transient);
      const [waiting] = await events(active);
      expect(waiting).toMatchObject({ status: "queued", attempts: 0, condition_active: true });
      await page.goto("/admin/alert-deliveries?alert_id=" + waiting!.alert_id);
      await expect(page.locator("main li")).toContainText("Silenced until");
      await expect.poll(() => events(transient), { timeout: 30_000 }).toMatchObject([
        { event: "opened", status: "suppressed", attempts: 0, condition_active: false },
        { event: "recovered", status: "suppressed", attempts: 0, condition_active: false },
      ]);
      const [suppressed] = await events(transient);
      await page.goto("/admin/alert-deliveries?status=suppressed&alert_id=" + suppressed!.alert_id);
      await expect(page.locator("main li")).toHaveCount(2);
      await expect(page.locator("main li").first()).toContainText("Suppressed");
      await page.screenshot({ path: info.outputPath("suppressed.png"), fullPage: true });

      // Wait for the real database clock and background worker without changing the deadline.
      await expect.poll(() => events(active), { timeout: 95_000 }).toMatchObject([
        { id: waiting!.id, event: "opened", status: "delivered", condition_active: true },
      ]);
      expect((await events(active))[0]!.finished_at!.getTime()).toBeGreaterThanOrEqual(deadline.getTime());
      await finish(active);
      await expect.poll(() => events(active), { timeout: 35_000 }).toMatchObject([
        { id: waiting!.id, event: "opened", status: "delivered" }, { event: "recovered", status: "delivered" },
      ]);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/admin/settings");
      await expect(start).toBeVisible();
      await start.click();
      await reason.fill("Second maintenance window");
      await confirm.click();
      await expect(page.getByText("Alert notifications silenced.", { exact: true })).toBeVisible();
      await page.reload();
      await page.getByRole("button", { name: "End silence for Queue timeout" }).click();
      await reason.fill("Maintenance finished early");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("end-silence-mobile.png"), fullPage: true });
      await confirm.click();
      await expect(page.getByText("Alert silence ended.", { exact: true })).toBeVisible();
    } finally {
      await db.end();
      if (workspace) {
        await owner.deleteFeatureWorkspace(workspace);
        await owner.deletePasswordAccount(name);
      }
    }
  });
});
