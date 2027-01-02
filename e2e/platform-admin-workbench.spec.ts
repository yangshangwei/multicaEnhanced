import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("operations workbench", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_LOOPBACK_DELIVERY !== "1",
    "Requires a dedicated password database and an API with only the local test webhook");
  test.use({ locale: "en-US" });

  test("detects and delivers without a console, then drills into the rolling and fixed windows", async ({ page }) => {
    test.setTimeout(180_000);
    const { NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL, TASK_DATABASE_NAME } = process.env;
    for (const value of [NEXT_PUBLIC_API_URL, PLAYWRIGHT_BASE_URL, DATABASE_URL]) {
      expect(["localhost", "127.0.0.1"]).toContain(new URL(value!).hostname);
    }
    expect(TASK_DATABASE_NAME).toBeTruthy();
    expect(["multica", "postgres", "template0", "template1"]).not.toContain(TASK_DATABASE_NAME);
    const db = new pg.Client(DATABASE_URL);
    await db.connect();
    const owner = new TestApiClient();
    const key = randomUUID(), name = "wb" + key.replaceAll("-", "").slice(0, 20);
    const agent = randomUUID(), queued = randomUUID();
    const dir = resolve(process.env.MULTICA_E2E_RESULTS_DIR ?? "test-results", "workbench");
    let workspace: string | undefined;
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      const account = await owner.registerPassword(name, "fixture-" + key, "Workbench owner");
      workspace = (await owner.ensureWorkspace("Test operations", "ops-" + key)).id;
      const runtime = await owner.seedProjectRuntime();
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$2,'Restricted test agent','local','{}','private','private',$3,$4)`, [agent, workspace, account.id, runtime.id]);
      await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,status,created_at,context)
        VALUES ($1,$2,$3,'queued',now()-interval '40 days','{}')`, [queued, agent, runtime.id]);
      const events = async () => (await db.query<{ event: string; alert_id: string }>(`
        SELECT d.event,d.alert_id FROM admin_alert_delivery d JOIN admin_alert a ON d.alert_id=a.id
        WHERE a.subject_id=$1 AND d.channel='webhook' AND d.status='delivered' ORDER BY d.created_at`, [queued])).rows;
      // No admin page or administration API is opened until both transitions reach the local receiver.
      await expect.poll(async () => (await events()).map(row => row.event), { timeout: 70_000 }).toEqual(["opened"]);
      await db.query("UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE id=$1", [queued]);
      await expect.poll(async () => (await events()).map(row => row.event), { timeout: 55_000 }).toEqual(["opened", "recovered"]);
      const alert = (await events())[0]!.alert_id;
      await db.query(`INSERT INTO agent_task_queue (agent_id,runtime_id,status,created_at,completed_at,failure_reason,context)
        SELECT $1,$2,'failed',now()-interval '3 hours',now()-i*interval '10 minutes','timeout','{}' FROM generate_series(1,3) i`, [agent, runtime.id]);
      await page.goto(PLAYWRIGHT_BASE_URL + "/admin");
      await page.locator("#password-username").fill(process.env.E2E_PLATFORM_ADMIN_USERNAME!);
      await page.locator("#password-value").fill(process.env.E2E_PLATFORM_ADMIN_PASSWORD!);
      await page.locator('button[type="submit"]').click();
      await expect(page.getByText(/Rolling window/)).toBeVisible();
      await page.getByRole("button", { name: /7 days/i }).click();
      await expect(page).toHaveURL(/range=7d/);
      await page.getByRole("link", { name: "Freeze this window" }).click();
      await expect(page.getByText(/Fixed window/)).toBeVisible();
      const fixed = new URL(page.url()).searchParams;
      expect(Date.parse(fixed.get("time_to")!) - Date.parse(fixed.get("time_from")!)).toBe(7 * 86400000);
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: resolve(dir, "overview.png"), fullPage: true });
      const rankings = page.getByRole("region", { name: "Most failed attempts" });
      await expect(rankings).not.toContainText("Restricted test agent");
      await rankings.locator('a[href*="agent_id=' + agent + '"]').click();
      await expect(page).toHaveURL(url => url.pathname === "/admin/tasks" && url.searchParams.get("agent_id") === agent);
      const drilldown = new URL(page.url()).searchParams;
      expect(drilldown.get("status")).toBe("failed");
      expect(drilldown.get("time_basis")).toBe("finished");
      for (const key of ["time_from", "time_to", "timezone"]) expect(drilldown.get(key)).toBe(fixed.get(key));
      await expect(page.locator("main table tbody tr")).toHaveCount(3);
      await page.goBack();
      await page.getByRole("link", { name: "Last 3 outcomes failed" }).click();
      await expect(page).toHaveURL(/problem=consecutive/);
      await expect(page.locator("main table tbody tr")).toHaveCount(3);
      await expect(page.getByText("Restricted test agent")).toHaveCount(0);
      await page.goto(PLAYWRIGHT_BASE_URL + "/admin/alert-deliveries?alert_id=" + alert);
      await expect(page.locator("main li")).toHaveCount(2);
      await page.setViewportSize({ width: 390, height: 844 });
      for (const [slug, path] of [["deliveries", "/admin/alert-deliveries?alert_id=" + alert], ["overview", "/admin?range=30d"]] as const) {
        await page.goto(PLAYWRIGHT_BASE_URL + path);
        if (slug === "overview") await expect(page.getByText(/Rolling window/)).toBeVisible();
        else await expect(page.locator("main li")).toHaveCount(2);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
        await page.screenshot({ path: resolve(dir, slug + "-mobile.png"), fullPage: true });
      }
    } finally {
      try {
        if (workspace) await owner.deleteFeatureWorkspace(workspace);
        if (workspace) await owner.deletePasswordAccount(name);
      } finally { await db.end(); }
    }
  });
});
