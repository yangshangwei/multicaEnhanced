import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("alert notifications grouped by issue", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_GROUP_TEST !== "1" ||
    process.env.E2E_ADMIN_LOOPBACK_DELIVERY !== "1",
  "Requires an isolated password deployment grouping by issue and a local Webhook returning 503 on the first grouped opening");
  test.use({ locale: "en-US" });

  test("retries one opening group and keeps both alerts and their recoveries in history", async ({ page }, info) => {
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
    const name = "group" + randomUUID().replaceAll("-", "").slice(0, 16);
    const tasks = [randomUUID(), randomUUID()];
    let workspace: string | undefined;
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      const account = await owner.registerPassword(name, "fixture-" + randomUUID(), "Alert group test");
      workspace = (await owner.ensureWorkspace("Group test", "group-" + randomUUID())).id;
      const issue = await owner.createIssue("PRIVATE grouped notification test");
      expect(issue.id).toBeTruthy();
      const runtime = await owner.seedProjectRuntime();
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      // Each agent may have only one pending execution per issue. Queue both in a single statement.
      const agents = [randomUUID(), randomUUID()];
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$3,'First agent','local','{}','private','private',$4,$5),
               ($2,$3,'Second agent','local','{}','private','private',$4,$5)`, [...agents, workspace, account.id, runtime.id]);
      await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,issue_id,status,created_at,context)
        VALUES ($1,$3,$5,$6,'queued',now()-interval '40 days','{}'),
               ($2,$4,$5,$6,'queued',now()-interval '40 days','{}')`, [...tasks, ...agents, runtime.id, issue.id]);

      const events = async (event: "opened" | "recovered") => (await db.query<{
        id: string; alert_id: string; group_id: string | null; group_size: number | null;
        status: string; attempts: number; last_error: string | null;
      }>(`SELECT d.id,d.alert_id,d.group_id,d.group_size,d.status,d.attempts,d.last_error
        FROM admin_alert_delivery d JOIN admin_alert a ON a.id=d.alert_id AND a.organization_id=d.organization_id
        WHERE a.subject_id=ANY($1::uuid[]) AND d.channel='webhook' AND d.rule='queue_timeout' AND d.event=$2
        ORDER BY a.subject_id`, [tasks, event])).rows;
      // Wait for the detector, window and retry timer without opening an admin page or altering any clock.
      const retry = { group_size: 2, group_id: expect.any(String), status: "queued", attempts: 1, last_error: "server_error" };
      await expect.poll(() => events("opened"), { timeout: 60_000 }).toMatchObject([retry, retry]);
      const openings = await events("opened");
      expect(openings[0]!.group_id).toBe(openings[1]!.group_id);
      expect(openings[0]!.alert_id).not.toBe(openings[1]!.alert_id);
      await expect.poll(() => events("opened"), { timeout: 40_000 }).toEqual(
        openings.map(row => ({ ...row, status: "delivered", attempts: 2, last_error: null })),
      );

      await db.query("UPDATE agent_task_queue SET status='cancelled',completed_at=now() WHERE id=ANY($1::uuid[])", [tasks]);
      await expect.poll(() => events("recovered"), { timeout: 55_000 }).toMatchObject(
        openings.map(row => ({ alert_id: row.alert_id, group_id: expect.any(String), group_size: 2, status: "delivered", attempts: 1 })),
      );
      const recoveries = await events("recovered");
      expect(recoveries[0]!.group_id).toBe(recoveries[1]!.group_id);
      expect(recoveries[0]!.group_id).not.toBe(openings[0]!.group_id);
      expect(new Set([...openings, ...recoveries].map(row => row.id)).size).toBe(4);

      await page.goto("/admin/alert-deliveries");
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      await expect(page.getByRole("heading", { name: "Notification history" })).toBeVisible();
      for (const [index, opening] of openings.entries()) {
        await page.setViewportSize(index === 0 ? { width: 1366, height: 768 } : { width: 390, height: 844 });
        await page.goto("/admin/alert-deliveries?alert_id=" + opening.alert_id);
        const rows = page.locator("main li");
        await expect(rows).toHaveCount(2);
        for (const [event, delivery] of [["Alert opened", opening], ["Recovery observed", recoveries[index]!]] as const) {
          const row = rows.filter({ hasText: event });
          await expect(row.getByRole("link")).toHaveAttribute("href", new RegExp("^/admin/alerts/" + opening.alert_id + "\\?"));
          await expect(row.getByText("Grouped notification · 2 events", { exact: true })).toBeVisible();
          await expect(row.getByText("Accepted by channel")).toBeVisible();
          await row.getByText("Technical details", { exact: true }).click();
          await expect(row.getByText(delivery.id, { exact: true })).toBeVisible();
          await expect(row.getByText(delivery.group_id!, { exact: true })).toBeVisible();
        }
        await expect(page.locator("main")).not.toContainText("PRIVATE grouped notification test");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        await page.screenshot({ path: info.outputPath(index === 0 ? "group-desktop.png" : "group-mobile.png"), fullPage: true });
      }
    } finally {
      await db.end();
      if (workspace) {
        await owner.deleteFeatureWorkspace(workspace);
        await owner.deletePasswordAccount(name);
      }
    }
  });
});
