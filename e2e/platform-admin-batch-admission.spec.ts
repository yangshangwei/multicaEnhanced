import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("batch installation admission", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_BATCH_ADMISSION !== "1",
    "Requires a dedicated local password deployment, synthetic installations and disabled delivery");
  test.use({ locale: "en-US" });

  test("keeps each receipt, retries only the conflict and reconciles a lost response without another write", async ({ page }, info) => {
    test.setTimeout(120_000);
    const { NEXT_PUBLIC_API_URL: api, PLAYWRIGHT_BASE_URL: web, DATABASE_URL: database, TASK_DATABASE_NAME: allocated,
      MULTICA_DEPLOYMENT_ID: deployment, E2E_PLATFORM_ADMIN_USERNAME: username, E2E_PLATFORM_ADMIN_PASSWORD: password } = process.env;
    if (!api || !web || !database || !allocated || !deployment || !username || !password) throw new Error("Missing batch test configuration");
    for (const url of [api, web, database]) expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    expect(allocated).toMatch(/^multica_test_[a-z0-9_]+$/);
    expect(new URL(database).pathname).toBe("/" + allocated);

    const db = new pg.Client(database);
    const admin = new TestApiClient(), other = new TestApiClient();
    const group = "Batch " + randomUUID().slice(0, 8);
    const [a, b, c, excluded] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
    const targets = [a, b, c], ids = [...targets, excluded];
    const secondName = "ops" + b.slice(0, 8);
    const path = "/admin/installations?group=" + encodeURIComponent(group);
    const writes: { id: string; key: string; version: string; actor: string; group: string }[] = [];
    const errors: string[] = [];
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const preview = page.getByRole("region", { name: "Review selected installations" });
    const results = page.getByRole("region", { name: "Batch results" });
    const links = results.getByRole("link", { name: "Open receipt", exact: true });
    const review = async (direction: "stop" | "resume", selected: string[]) => {
      await button("Batch " + direction).click();
      for (const id of selected) await page.getByRole("checkbox", { name: "Select installation " + id }).press("Space");
      await button(`Review ${selected.length} selected`).click();
      await expect(preview.getByRole("listitem")).toHaveCount(selected.length);
      for (const id of selected) await expect(preview).toContainText(id);
      await expect(preview).not.toContainText(excluded);
    };
    const confirm = async (action: "stop" | "resume", count: number) => {
      const submit = button(`Confirm ${action} (${count})`);
      await expect(submit).toBeDisabled();
      await page.getByLabel("Reason", { exact: true }).fill("Scheduled maintenance drill");
      await page.getByRole("checkbox", { name: /^I reviewed all/ }).press("Space");
      await submit.click();
    };
    let secondId: string | undefined;
    let seeded = false;
    await db.connect();
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(allocated);
      const actor = (await admin.loginPassword(username, password)).id;
      expect(await admin.requestJSON("/api/config")).toMatchObject({
        auth_mode: "password", managed_installation_supported: true, deployment_id: deployment,
      });
      const { scope, channels } = await admin.requestJSON<{ scope: string; channels: string[] }>("/api/admin/alert-deliveries");
      expect(channels).toEqual([]);
      expect((await db.query("SELECT id FROM organization WHERE internal AND state='active'")).rows[0].id).toBe(scope);
      secondId = (await other.registerPassword(secondName, "fixture-" + randomUUID(), "Second operator")).id;
      await db.query("INSERT INTO platform_role_binding (user_id, role) VALUES ($1, 'ops_admin')", [secondId]);
      expect(await other.requestJSON("/api/admin/me")).toMatchObject({ user_id: secondId, role: "ops_admin", organization_id: scope });
      // Two names coincide and one target belongs to multiple groups. Selection must use IDs.
      seeded = true;
      for (const [index, id] of ids.entries()) {
        await db.query(`INSERT INTO managed_installation
          (id, organization_id, deployment_id, public_key, key_fingerprint, display_name, groups)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, scope, deployment, randomBytes(32), randomBytes(32).toString("hex"),
          index < 2 ? "Test station" : "Runner " + index, id === excluded ? [group + " East"] : [group, "Engineering"]]);
      }
      page.on("pageerror", error => errors.push(error.name));
      page.on("request", request => {
        const match = new URL(request.url()).pathname.match(/^\/api\/admin\/installations\/([^/]+)\/admission$/);
        if (request.method() !== "POST" || !match) return;
        const body = request.postDataJSON();
        writes.push({ id: match[1]!, key: request.headers()["idempotency-key"]!, version: body.expected_admission_version,
          actor: body.batch_item?.actor_id, group: body.batch_item?.group });
      });
      await page.goto(path);
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      await expect(page.getByRole("table").getByRole("link")).toHaveCount(3);
      await review("stop", targets);
      expect(writes).toHaveLength(0);
      await page.screenshot({ path: info.outputPath("preview.png"), fullPage: true });

      // Race only the second item, after the browser has finished its preflight read.
      const endpoint = "/api/admin/installations/" + b + "/admission";
      await page.route("**" + endpoint, async route => {
        for (const [version, admission] of [["1", "stopped"], ["2", "accepting"]]) {
          await other.requestJSON(endpoint, { method: "POST", headers: { "Idempotency-Key": randomUUID() },
            body: { admission, expected_admission_version: version, reason: "Interleaved maintenance" } });
        }
        await route.continue();
      }, { times: 1 });
      await confirm("stop", 3);
      await expect(links).toHaveCount(3);
      expect(writes.map(row => row.id)).toEqual(targets);
      await expect(results.getByText("Operation failed", { exact: false })).toBeVisible();
      await page.screenshot({ path: info.outputPath("mixed.png"), fullPage: true });
      await button("Review failed installations").click();
      await expect(preview.getByRole("listitem")).toHaveCount(1);
      await expect(preview).toContainText(b);
      await expect(preview).not.toContainText(a);
      await expect(preview).not.toContainText(c);
      expect(writes).toHaveLength(3);
      await confirm("stop", 1);
      await expect(links).toHaveCount(4);
      await expect(button("Review failed installations")).toHaveCount(0);
      expect(writes.map(row => [row.id, row.version])).toEqual([[a, "1"], [b, "1"], [c, "1"], [b, "3"]]);
      const receipts = await db.query(`SELECT o.id, o.idempotency_key, o.state, o.result_code, o.target_id,
        array_agg(e.phase ORDER BY e.phase) AS phases FROM admin_operation o JOIN admin_audit_event e ON e.operation_id=o.id
        WHERE o.actor_id=$1 AND o.target_id=ANY($2::uuid[]) GROUP BY o.id, o.idempotency_key, o.state, o.result_code, o.target_id`,
      [actor, ids]);
      expect(receipts.rows).toHaveLength(4);
      for (const [index, write] of writes.entries()) {
        const receipt = receipts.rows.find(row => row.idempotency_key === write.key);
        expect(receipt).toMatchObject({ target_id: write.id, state: index === 1 ? "failed" : "succeeded",
          result_code: index === 1 ? "admission_version_conflict" : "admission_stopped",
          phases: index === 1 ? ["failed", "request"] : ["applied", "request", "succeeded"] });
        await expect(results.locator(`a[href*="/admin/operations/${receipt.id}"]`)).toHaveCount(1);
      }
      expect(await other.requestJSON("/api/admin/operations?idempotency_key=" + writes[1]!.key)).toMatchObject({ items: [] });

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(path + "&condition=stopped");
      await review("resume", targets);
      await page.route("**" + endpoint, async route => {
        expect((await route.fetch()).status()).toBe(202);
        await route.abort("failed");
      }, { times: 1 });
      await page.route("**/api/admin/operations?idempotency_key=*", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), items: [] } });
      }, { times: 1 });
      await confirm("resume", 3);
      await expect(results).toContainText("The outcome is uncertain");
      await expect(results).toContainText("Not submitted");
      await expect(links).toHaveCount(1);
      await expect(button("Review failed installations")).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("uncertain-mobile.png"), fullPage: true });
      await results.getByRole("link", { name: "Check this installation" }).click();
      await expect(page.getByText("The server permits new claims again.", { exact: true })).toBeVisible();
      expect(writes.map(row => row.id)).toEqual([a, b, c, b, a, b]);

      // Refreshing an empty filtered list must leave the last receipt accessible.
      await page.goto(path + "&condition=stopped");
      await review("resume", [c]);
      await confirm("resume", 1);
      await expect(page.getByText("No installations found", { exact: true })).toBeVisible();
      await expect(links).toHaveCount(1);
      expect(writes.map(row => row.id)).toEqual([a, b, c, b, a, b, c]);
      expect(new Set(writes.map(row => row.key)).size).toBe(7);
      for (const row of writes) expect(row).toMatchObject({ actor, group });
      const versions = await db.query(`SELECT admission, admission_version FROM managed_installation
        WHERE id=ANY($1::uuid[]) ORDER BY array_position($1::uuid[],id)`, [ids]);
      expect(versions.rows.map(row => [row.admission, row.admission_version])).toEqual(
        ["3", "5", "3", "1"].map(version => ["accepting", version]));
      expect((await db.query("SELECT id FROM admin_operation WHERE actor_id=$1 AND target_id=ANY($2::uuid[])", [actor, ids])).rowCount).toBe(7);
      expect(errors).toEqual([]);
    } finally {
      try {
        if (seeded) {
          await db.query("DELETE FROM admin_audit_event WHERE target_id=ANY($1::uuid[])", [ids]);
          await db.query("DELETE FROM admin_operation WHERE target_id=ANY($1::uuid[])", [ids]);
          await db.query("DELETE FROM managed_installation WHERE id=ANY($1::uuid[]) AND deployment_id=$2", [ids, deployment]);
        }
        if (secondId) {
          await db.query("DELETE FROM platform_role_binding WHERE user_id=$1", [secondId]);
          await other.deletePasswordAccount(secondName);
        }
      } finally { await db.end(); }
    }
  });
});
