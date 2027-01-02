import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("on-call alert escalation", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_ESCALATION_TEST !== "1" ||
    process.env.E2E_ADMIN_LOOPBACK_DELIVERY !== "1",
  "Requires an isolated password deployment with grouping, a one-minute delay and local webhooks returning 503 on the first escalation only");
  test.use({ locale: "en-US" });

  test("acknowledgement cancels one escalation while its peer retries and recovers", async ({ page }, info) => {
    test.setTimeout(240_000);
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
    const name = "esc" + randomUUID().replaceAll("-", "").slice(0, 16);
    const active = randomUUID(), acknowledged = randomUUID();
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
      expect(config.escalation_minutes).toBe(1);
      expect(config.channels.sort()).toEqual(["escalation", "webhook"]);
      await expect(page.getByRole("heading", { name: "Notification history" })).toBeVisible();
      await expect(page.getByText("New alerts escalate once after 1 min without acknowledgement.")).toBeVisible();

      const account = await owner.registerPassword(name, "fixture-" + randomUUID(), "On-call test");
      workspace = (await owner.ensureWorkspace("On-call test", "esc-" + randomUUID())).id;
      const issue = await owner.createIssue("PRIVATE escalation fixture");
      const runtime = await owner.seedProjectRuntime();
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      // Two executions on one issue share a window. Only one remains unacknowledged.
      const agents = [randomUUID(), randomUUID()];
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$3,'First agent','local','{}','private','private',$4,$5),
               ($2,$3,'Second agent','local','{}','private','private',$4,$5)`, [...agents, workspace, account.id, runtime.id]);
      await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,issue_id,status,created_at,context)
        VALUES ($1,$3,$5,$6,'queued',now()-interval '40 days','{}'),
               ($2,$4,$5,$6,'queued',now()-interval '40 days','{}')`, [active, acknowledged, ...agents, runtime.id, issue.id]);

      const history = async (task: string) => (await db.query<{
        id: string; alert_id: string; event: string; status: string; attempts: number; last_error: string | null;
        available_at: Date; created_at: Date; finished_at: Date | null; group_id: string | null; issue_id: string | null;
      }>(`SELECT d.id,d.alert_id,d.event,d.status,d.attempts,d.last_error,d.available_at,d.created_at,d.finished_at,d.group_id,d.issue_id
        FROM admin_alert_delivery d JOIN admin_alert a ON a.id=d.alert_id AND a.organization_id=d.organization_id
        WHERE a.subject_id=$1 AND d.channel='escalation' AND d.rule='queue_timeout' ORDER BY d.event`, [task])).rows;
      const scheduled = { event: "escalated", status: "queued", attempts: 0, issue_id: issue.id };
      await expect.poll(() => history(active), { timeout: 35_000 }).toMatchObject([scheduled]);
      await expect.poll(() => history(acknowledged), { timeout: 35_000 }).toMatchObject([scheduled]);
      const [pending] = await history(active), [other] = await history(acknowledged);
      const due = pending!.available_at.getTime();
      expect(due - pending!.created_at.getTime()).toBeGreaterThanOrEqual(60_000);
      expect(due - pending!.created_at.getTime()).toBeLessThanOrEqual(75_000);
      await page.goto("/admin/alerts/" + other!.alert_id);
      await page.getByRole("button", { name: "Acknowledge alert", exact: true }).click();
      await page.getByLabel("Reason", { exact: true }).fill("On-call engineer investigating");
      await page.getByRole("button", { name: "Confirm operation", exact: true }).click();
      await expect(page.getByText("The alert was acknowledged. Recovery remains a separate observation.", { exact: true })).toBeVisible();
      const suppressed = { id: other!.id, event: "escalated", status: "suppressed", attempts: 0 };
      const cancelled = await history(acknowledged);
      expect(cancelled).toMatchObject([suppressed]);
      expect(cancelled[0]!.finished_at!.getTime()).toBeLessThan(other!.available_at.getTime());

      const url = "/admin/alert-deliveries?channel=escalation&alert_id=";
      const rows = page.locator("main li");
      await page.goto(url + pending!.alert_id);
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("On-call webhook");
      await expect(rows).toContainText("Pending");
      const scheduledTime = rows.getByText("Scheduled escalation").locator("time");
      await expect(scheduledTime).toBeVisible();
      expect(Date.parse((await scheduledTime.getAttribute("datetime"))!)).toBe(due);
      await page.screenshot({ path: info.outputPath("scheduled-desktop.png"), fullPage: true });

      // Wait for the actual delay and retry without manipulating the queue or its clock.
      const escalation = { id: pending!.id, event: "escalated", group_id: null };
      await expect.poll(() => history(active), { timeout: 90_000 }).toMatchObject([
        { ...escalation, attempts: 1, status: "queued", last_error: "server_error" },
      ]);
      expect((await history(active))[0]!.available_at.getTime()).toBeGreaterThanOrEqual(due + 15_000);
      await expect.poll(() => history(active), { timeout: 40_000 }).toMatchObject([
        { ...escalation, attempts: 2, status: "delivered", last_error: null },
      ]);
      await db.query("UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE id=ANY($1::uuid[])", [[active, acknowledged]]);
      await expect.poll(() => history(active), { timeout: 55_000 }).toMatchObject([
        { ...escalation, attempts: 2, status: "delivered" }, { event: "recovered", status: "delivered", attempts: 1 },
      ]);
      const recovery = (await history(active))[1]!;
      expect(recovery.id).not.toBe(pending!.id);
      // The original webhook still receives both openings and both recoveries.
      await expect.poll(async () => (await db.query(`SELECT event FROM admin_alert_delivery
        WHERE alert_id=ANY($1::uuid[]) AND channel='webhook' AND status='delivered' ORDER BY event`,
      [[pending!.alert_id, other!.alert_id]])).rows.map(row => row.event), { timeout: 35_000 })
        .toEqual(["opened", "opened", "recovered", "recovered"]);
      expect(await history(acknowledged)).toMatchObject([suppressed]);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(url + pending!.alert_id);
      await expect(rows).toHaveCount(2);
      for (const [event, id] of [["Escalation", pending!.id], ["Recovery observed", recovery.id]] as const) {
        const row = rows.filter({ hasText: event });
        await expect(row).toContainText("Accepted by channel");
        await row.getByText("Technical details", { exact: true }).click();
        await expect(row.getByText(id, { exact: true })).toBeVisible();
      }
      await expect(page.locator("main")).not.toContainText("PRIVATE escalation fixture");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("escalation-mobile.png"), fullPage: true });
      await page.goto(url + other!.alert_id);
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("Suppressed");
    } finally {
      await db.end();
      if (workspace) {
        await owner.deleteFeatureWorkspace(workspace);
        await owner.deletePasswordAccount(name);
      }
    }
  });
});
