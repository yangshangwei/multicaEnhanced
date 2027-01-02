import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("consecutive execution failures", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_CONSECUTIVE_TEST !== "1" ||
    process.env.E2E_ADMIN_LOOPBACK_DELIVERY !== "1",
  "Requires an isolated password deployment with grouping, one-minute escalation and local webhooks");
  test.use({ locale: "en-US" });

  test("keeps one episode and its original evidence until the same agent succeeds", async ({ page }, info) => {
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
    const name = "streak" + randomUUID().replaceAll("-", "").slice(0, 16);
    const agent = randomUUID();
    let workspace: string | undefined;
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      await page.goto("/admin/alert-deliveries");
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      const configuration = page.waitForResponse(response => response.request().method() === "GET" &&
        new URL(response.url()).pathname === "/api/admin/alert-deliveries");
      await page.locator('button[type="submit"]').click();
      const config = await (await configuration).json();
      expect(config.channels.sort()).toEqual(["escalation", "webhook"]);
      expect(config.escalation_minutes).toBe(1);

      const account = await owner.registerPassword(name, "fixture-" + randomUUID(), "Failure test");
      workspace = (await owner.ensureWorkspace("Streak workspace", "streak-" + randomUUID())).id;
      const issue = await owner.createIssue("PRIVATE failure fixture");
      const runtime = await owner.seedProjectRuntime();
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$2,'PRIVATE agent','local','{}','private','private',$3,$4)`, [agent, workspace, account.id, runtime.id]);
      const finish = async (status: "failed" | "completed") => {
        const id = randomUUID();
        await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,issue_id,status,created_at,completed_at,context)
          VALUES ($1,$2,$3,$4,$5,now()-interval '1 minute',now(),'{"prompt":"PRIVATE prompt"}')`,
        [id, agent, runtime.id, issue.id, status]);
        return id;
      };
      // A negative assertion is meaningful only after a complete sweep including the new result.
      const scanned = (task: string) => expect.poll(async () => (await db.query(`
        SELECT 1 FROM admin_alert_detector_state d
        JOIN organization_workspace ow ON ow.organization_id=d.organization_id
        JOIN agent_task_queue t ON t.id=$1
        WHERE ow.workspace_id=$2 AND d.rule='consecutive_failures' AND d.scan_complete
          AND d.cycle_started_at>t.completed_at AND d.last_successful_at>=d.cycle_started_at`, [task, workspace])).rowCount,
      { timeout: 35_000 }).toBe(1);
      const episodes = async () => (await db.query<{
        id: string; status: string; condition_active: boolean; failure_task_ids: string[];
        related_task_id: string | null; resolution_code: string | null;
      }>(`SELECT id,status,condition_active,failure_task_ids,related_task_id,resolution_code FROM admin_alert
        WHERE rule='consecutive_failures' AND subject_kind='agent' AND subject_id=$1`, [agent])).rows;
      const first = await finish("failed"), second = await finish("failed");
      await scanned(second);
      expect(await episodes()).toEqual([]);
      const third = await finish("failed");
      await scanned(third);
      const opened = await episodes();
      const evidence = [third, second, first];
      expect(opened).toMatchObject([{ status: "open", condition_active: true, failure_task_ids: evidence }]);
      const alert = opened[0]!.id;
      const history = async () => (await db.query<{
        id: string; channel: string; event: string; status: string; attempts: number; issue_id: string;
      }>(`SELECT id,channel,event,status,attempts,issue_id FROM admin_alert_delivery
        WHERE alert_id=$1 ORDER BY channel,event`, [alert])).rows;
      expect(await history()).toMatchObject([
        { channel: "escalation", event: "escalated", status: "queued", attempts: 0, issue_id: issue.id },
        { channel: "webhook", event: "opened", issue_id: issue.id },
      ]);

      await page.goto(`/admin/alerts?rule=consecutive_failures&subject_kind=agent&subject_id=${agent}`);
      const link = page.getByRole("link", { name: "Consecutive failures", exact: true });
      await expect(link).toHaveAttribute("href", new RegExp("^/admin/alerts/" + alert));
      await link.click();
      await expect(page.getByRole("heading", { name: "Consecutive failures" })).toBeVisible();
      const main = page.locator("main");
      await expect(main.locator('a[href^="/admin/tasks?"]')).toHaveAttribute("href", new RegExp("agent_id=" + agent));
      const failures = main.locator('a[href^="/admin/tasks/"]');
      await expect(failures).toHaveCount(3);
      for (const [index, id] of evidence.entries()) {
        await expect(failures.nth(index)).toHaveAttribute("href", new RegExp("^/admin/tasks/" + id));
      }
      await expect(main).not.toContainText("PRIVATE");
      await page.screenshot({ path: info.outputPath("consecutive-desktop.png"), fullPage: true });
      await page.getByRole("button", { name: "Acknowledge alert", exact: true }).click();
      await page.getByLabel("Reason", { exact: true }).fill("Investigating repeated failures");
      await page.getByRole("button", { name: "Confirm operation", exact: true }).click();
      await expect(page.getByText("The alert was acknowledged. Recovery remains a separate observation.", { exact: true })).toBeVisible();

      const fourth = await finish("failed");
      await failures.first().click();
      await expect(page.getByRole("heading", { name: "Execution details" })).toBeVisible();
      await expect(main.getByText("Failed", { exact: true })).toBeVisible();
      await expect(main).not.toContainText("PRIVATE");
      await page.getByRole("link", { name: "Back to alert", exact: true }).click();
      await scanned(fourth);
      expect(await episodes()).toEqual([{ ...opened[0], status: "acknowledged" }]);
      const suppressed = { event: "escalated", status: "suppressed", attempts: 0 };
      const accepted = { channel: "webhook", status: "delivered", attempts: 1, issue_id: issue.id };
      await expect.poll(history, { timeout: 35_000 }).toMatchObject([suppressed, { ...accepted, event: "opened" }]);
      const [escalation, opening] = await history();

      const success = await finish("completed");
      await scanned(success);
      expect(await episodes()).toEqual([{ ...opened[0], status: "resolved", condition_active: false,
        resolution_code: "agent_succeeded", related_task_id: success }]);
      await expect.poll(history, { timeout: 35_000 }).toMatchObject([escalation, opening, { ...accepted, event: "recovered" }]);
      expect((await history())[2]!.id).not.toBe(opening!.id);
      await page.setViewportSize({ width: 390, height: 844 });
      const recovered = main.getByRole("link", { name: "View successful execution" });
      await expect(recovered).toHaveAttribute("href", new RegExp("^/admin/tasks/" + success), { timeout: 15_000 });
      await expect(main).not.toContainText("PRIVATE");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("consecutive-mobile.png"), fullPage: true });
      await recovered.click();
      await expect(main.getByText("Completed", { exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Back to alert", exact: true }).click();
      await main.getByRole("link", { name: "Notification history", exact: true }).click();
      const rows = main.locator("li");
      await expect(rows).toHaveCount(3);
      for (const event of ["Alert opened", "Recovery observed"]) {
        await expect(rows.filter({ hasText: "Consecutive failures · " + event })).toContainText("Accepted by channel");
      }
      await expect(rows.filter({ hasText: "Consecutive failures · Escalation" })).toContainText("Suppressed");
    } finally {
      await db.end();
      if (workspace) {
        await owner.deleteFeatureWorkspace(workspace);
        await owner.deletePasswordAccount(name);
      }
    }
  });
});
