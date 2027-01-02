import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("platform execution batch cancellation", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_BATCH_CANCEL !== "1",
    "Requires an isolated local password deployment with synthetic executions");
  test.use({ locale: "en-US" });

  test("reviews the exact selection, preserves receipts and stops on an uncertain result", async ({ page }, info) => {
    test.setTimeout(120_000);
    const { PLAYWRIGHT_BASE_URL: web, NEXT_PUBLIC_API_URL: api, DATABASE_URL: database, TASK_DATABASE_NAME: allocated,
      E2E_PLATFORM_ADMIN_USERNAME: username, E2E_PLATFORM_ADMIN_PASSWORD: password } = process.env;
    if (!web || !api || !database || !allocated || !username || !password) throw new Error("Explicit test configuration required");
    for (const url of [web, api, database]) expect(["127.0.0.1", "localhost"]).toContain(new URL(url).hostname);
    expect(allocated).toMatch(/^multica_test_[a-z0-9_]+$/);
    const db = new pg.Client(database);
    await db.connect();
    const owner = new TestApiClient();
    const ownerName = "batch" + randomUUID().replaceAll("-", "").slice(0, 15);
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const agent = randomUUID();
    let workspace: string | undefined;
    let registered = false;
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0]?.name).toBe(allocated);
      const account = await owner.registerPassword(ownerName, "fixture-" + randomUUID(), "Batch owner");
      registered = true;
      workspace = (await owner.ensureWorkspace("Batch acceptance", "batch-" + randomUUID())).id;
      const runtime = await owner.seedProjectRuntime();
      // No real daemon or user task is involved. Selection is by the exact
      // synthetic execution IDs, never by status or position in the table.
      await db.query("UPDATE agent_runtime SET status='offline' WHERE id=$1", [runtime.id]);
      await db.query(`INSERT INTO agent (id,workspace_id,name,runtime_mode,runtime_config,visibility,permission_mode,owner_id,runtime_id)
        VALUES ($1,$2,'PRIVATE batch agent','local','{}','private','private',$3,$4)`, [agent, workspace, account.id, runtime.id]);
      await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,status,context)
        SELECT id,$2,$3,'queued','{}' FROM unnest($1::uuid[]) AS t(id)`, [ids, agent, runtime.id]);
      const list = web + "/admin/tasks?workspace_id=" + workspace + "&status=queued";
      await page.goto(list);
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      const preview = async (selection: string[]) => {
        await page.getByRole("button", { name: "Batch cancel", exact: true }).click();
        for (const id of selection) await page.getByRole("checkbox", { name: "Select execution " + id, exact: true }).click();
        await page.getByRole("button", { name: "Review 2 selected" }).click();
        await expect(page.getByRole("heading", { name: "Review cancellations" })).toBeVisible();
        await expect(page.locator("main")).not.toContainText("PRIVATE batch agent");
        await expect(page.getByRole("button", { name: "Confirm cancellation of 2" })).toBeDisabled();
        await page.getByLabel("Reason", { exact: true }).fill("Synthetic batch acceptance");
        await page.getByRole("checkbox", { name: /I reviewed all/ }).click();
      };
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "POST" && /\/api\/admin\/tasks\/[^/]+\/cancel$/.test(request.url())) writes.push(request.headers()["idempotency-key"]!);
      });
      await preview(ids.slice(0, 2));
      expect(writes).toHaveLength(0);
      await page.screenshot({ path: info.outputPath("batch-preview.png"), fullPage: true });
      await page.getByRole("button", { name: "Confirm cancellation of 2" }).click();
      await expect(page.getByRole("link", { name: "Open receipt" })).toHaveCount(2);
      await expect(page.getByText(/No process confirmation required/)).toHaveCount(2);
      expect(writes).toHaveLength(2);
      expect(new Set(writes).size).toBe(2);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.route("**/api/admin/tasks/" + ids[2] + "/cancel", async route => {
        expect((await route.fetch()).status()).toBe(202);
        await route.abort("failed");
      }, { times: 1 });
      await page.route("**/api/admin/operations?idempotency_key=*", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), items: [] } });
      }, { times: 1 });
      await preview(ids.slice(2));
      await page.getByRole("button", { name: "Confirm cancellation of 2" }).click();
      await expect(page.getByText(/The outcome is uncertain/)).toBeVisible();
      await expect(page.getByText("Not submitted", { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("batch-results-mobile.png"), fullPage: true });
      await page.getByRole("link", { name: "Check this execution" }).click();
      await expect(page.getByText(/Cancelled before dispatch/)).toBeVisible();
      expect(writes).toHaveLength(3);
      expect(new Set(writes).size).toBe(3);
      const statuses = (await db.query("SELECT status FROM agent_task_queue WHERE id=ANY($1::uuid[]) ORDER BY array_position($1::uuid[],id)", [ids])).rows;
      expect(statuses.map(row => row.status)).toEqual(["cancelled", "cancelled", "cancelled", "queued"]);
      const receipts = (await db.query("SELECT target_id, idempotency_key FROM admin_operation WHERE kind='task.cancel' AND target_id=ANY($1::uuid[])", [ids])).rows;
      expect(receipts).toHaveLength(3);
      for (const [i, id] of ids.slice(0, 3).entries()) expect(receipts).toContainEqual({ target_id: id, idempotency_key: writes[i] });
    } finally {
      try {
        if (workspace) await owner.deleteFeatureWorkspace(workspace);
        if (registered) await owner.deletePasswordAccount(ownerName);
      } finally { await db.end(); }
    }
  });
});
