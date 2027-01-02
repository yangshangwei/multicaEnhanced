import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("installation history", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_INSTALLATION_TELEMETRY !== "1",
    "Requires a dedicated password deployment with monitoring enabled and alert delivery disabled");
  test.use({ locale: "en-US" });

  test("keeps incomplete coverage, zero measurements and live controls separate", async ({ page }) => {
    const { NEXT_PUBLIC_API_URL: api, PLAYWRIGHT_BASE_URL: web, DATABASE_URL: database, TASK_DATABASE_NAME: allocated,
      MULTICA_DEPLOYMENT_ID: deployment, E2E_PLATFORM_ADMIN_USERNAME: username, E2E_PLATFORM_ADMIN_PASSWORD: password } = process.env;
    if (!api || !web || !database || !allocated || !deployment || !username || !password) throw new Error("Missing telemetry fixtures");
    for (const url of [api, web, database]) expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    expect(allocated).toMatch(/^multica_test_[a-z0-9_]+$/);
    expect(new URL(database).pathname).toBe("/" + allocated);

    const db = new pg.Client(database), admin = new TestApiClient();
    const id = randomUUID(), name = "Sampling " + id.slice(0, 8);
    const origin = "/admin/installations?group=QA";
    const detail = "/admin/installations/" + id;
    const to = Math.floor(Date.now() / 60_000) * 60_000 - 60_000;
    const from = new Date(to - 600_000);
    const params = new URLSearchParams({ time_from: from.toISOString(), time_to: new Date(to).toISOString(),
      timezone: "UTC", return_to: origin });
    let cleanup = false;
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.name));
    await db.connect();
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(allocated);
      await admin.loginPassword(username, password);
      expect(await admin.requestJSON("/api/config")).toMatchObject({
        auth_mode: "password", managed_installation_supported: true, deployment_id: deployment,
      });
      const { scope, channels } = await admin.requestJSON<{ scope: string; channels: string[] }>("/api/admin/alert-deliveries");
      expect(channels).toEqual([]);
      expect((await db.query("SELECT id FROM organization WHERE internal AND state='active'")).rows[0].id).toBe(scope);
      const monitor = await db.query<{ started: string; adjust: boolean }>(
        "SELECT monitoring_started_at::text AS started, monitoring_started_at > $1 AS adjust FROM installation_telemetry_state WHERE organization_id=$2 AND deployment_id=$3",
        [from, scope, deployment]);
      const previous = monitor.rows[0];
      if (!previous) throw new Error("Wait for the test deployment's telemetry collector before starting");
      cleanup = true;
      try {
        // Move only this test deployment's startup boundary, then restore its exact timestamp.
        if (previous.adjust) {
          await db.query("UPDATE installation_telemetry_state SET monitoring_started_at=$1 WHERE organization_id=$2 AND deployment_id=$3",
            [from, scope, deployment]);
        }
        await db.query(`INSERT INTO managed_installation (id, organization_id, deployment_id, public_key, key_fingerprint,
            display_name, groups, created_at) VALUES ($1,$2,$3,$4,$5,$6,ARRAY['QA'],$7)`,
        [id, scope, deployment, randomBytes(32), randomBytes(32).toString("hex"), name, from]);
        await db.query(`INSERT INTO installation_telemetry
          (organization_id,deployment_id,installation_id,minute,observed_at,status,reason,resource_received_at,cpu_busy_ratio)
          SELECT $1,$2,$3,t,t+interval '10 seconds',
            CASE WHEN i<6 THEN 'reachable' WHEN i<8 THEN 'unreachable' ELSE 'unknown' END,
            CASE WHEN i<6 THEN 'heartbeat_recent' WHEN i<8 THEN 'heartbeat_stale' ELSE 'heartbeat_missing' END,
            CASE WHEN i=3 THEN t END, CASE WHEN i=3 THEN 0 END
          FROM generate_series(0,8) i CROSS JOIN LATERAL (SELECT $4::timestamptz+i*interval '1 minute' AS t) minutes`,
        [scope, deployment, id, from]);
        await page.goto(detail + "?" + params);
        await page.locator("#password-username").fill(username);
        await page.locator("#password-value").fill(password);
        await page.locator('button[type="submit"]').click();
        const history = page.getByRole("region", { name: "Daemon history" });
        await expect(history.getByText("75%", { exact: true })).toBeVisible();
        await expect(history.getByText("80%", { exact: true })).toBeVisible();
        await expect(history.locator("dt:text-is('CPU usage') + dd")).toHaveText("0%");
        await expect(history.locator("dt:text-is('Memory usage') + dd")).toHaveText("Not reported");
        await expect(history.getByText("Historical", { exact: true })).toBeVisible();
        await history.getByText("Gaps (2)", { exact: true }).press("Enter");
        await expect(history.getByText("No observation recorded")).toBeVisible();
        await expect(history.getByText("No verified heartbeat")).toBeVisible();
        const next = page.waitForResponse(r => r.url().includes("/telemetry?") && new URL(r.url()).searchParams.get("range") === "7d");
        await history.getByRole("button", { name: "Last 7 days" }).press("Enter");
        expect((await next).ok()).toBe(true);
        await expect(history.getByRole("button", { name: "Last 7 days" })).toHaveAttribute("aria-pressed", "true");
        expect(new URL(page.url()).searchParams.get("return_to")).toBe(origin);
        await page.route("**/telemetry?**", route => route.fulfill({ status: 404, json: {} }));
        await history.getByRole("button", { name: "Refresh history" }).click();
        await expect(history.getByText("This server does not provide history for this installation.")).toBeVisible();
        await expect(history.getByText("75%", { exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Stop new claims" })).toBeEnabled();
        await page.unroute("**/telemetry?**");
        await history.getByRole("button", { name: "Refresh history" }).click();
        await expect(history.getByText("Online rate", { exact: true })).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        if (previous.adjust) {
          await db.query("UPDATE installation_telemetry_state SET monitoring_started_at=$1 WHERE organization_id=$2 AND deployment_id=$3 AND monitoring_started_at=$4",
            [previous.started, scope, deployment, from]);
        }
      }
    } finally {
      if (cleanup) {
        await db.query("DELETE FROM installation_telemetry WHERE installation_id=$1", [id]);
        await db.query("DELETE FROM managed_installation WHERE id=$1", [id]);
      }
      await db.end();
    }
  });
});
