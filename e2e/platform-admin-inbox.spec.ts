import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { expect, test } from "@playwright/test";

test.describe("platform operations inbox", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1", "Requires the isolated password-mode production snapshot");
  test.use({ locale: "en-US" });
  test("claim, handover and review preserve pending evidence until a late acknowledgement", async ({ page }) => {
    test.setTimeout(120_000);
    const web = process.env.PLAYWRIGHT_BASE_URL ?? process.env.FRONTEND_ORIGIN;
    const api = process.env.NEXT_PUBLIC_API_URL;
    const database = process.env.DATABASE_URL;
    const allocated = process.env.TASK_DATABASE_NAME;
    const username = process.env.E2E_PLATFORM_ADMIN_USERNAME;
    const password = process.env.E2E_PLATFORM_ADMIN_PASSWORD;
    expect(web && api && database && allocated && username && password, "An explicit task database and administrator are required").toBeTruthy();
    for (const value of [web!, api!, database!]) expect(["localhost", "127.0.0.1"]).toContain(new URL(value).hostname);
    expect(["multica", "postgres", "template0", "template1"]).not.toContain(allocated);
    const db = new pg.Client(database);
    await db.connect();
    const pending = randomUUID(), late = randomUUID(), unconfirmed = randomUUID(), unavailable = randomUUID();
    const ids = [pending, late, unconfirmed, unavailable];
    const dir = resolve(".omx/reports/platform-admin-inbox");
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    let seeded = false;
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0]?.name).toBe(allocated);
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`${web}/admin/operations`);
      await page.locator("#password-username").fill(username!);
      await page.locator("#password-value").fill(password!);
      const me = page.waitForResponse(response => new URL(response.url()).pathname === "/api/admin/me" && response.ok());
      await page.locator('button[type="submit"]').click();
      const identity: { organization_id: string; user_id: string } = await (await me).json();
      const { rows } = await db.query(`SELECT c.session_version FROM user_password_credential c
        JOIN organization o ON o.id=$1 AND o.internal WHERE c.user_id=$2`, [identity.organization_id, identity.user_id]);
      expect(rows).toHaveLength(1);
      // Synthetic receipts have no attached daemon or scheduled reconciler.
      await db.query(`INSERT INTO admin_operation
        (id,organization_id,actor_kind,actor_id,actor_auth_version,target_kind,target_id,kind,idempotency_key,payload_hash,reason,
         state,result_code,confirmation,ack_deadline,accepted_at)
        SELECT x.id,$2,'user',$3,$4,'task',gen_random_uuid(),'task.cancel',gen_random_uuid(),'fixture','Synthetic inbox fixture',
          CASE WHEN n=4 THEN 'succeeded' ELSE 'applied' END,
          CASE WHEN n=4 THEN 'already_cancelled_unverified' ELSE 'awaiting_daemon_confirmation' END,
          CASE WHEN n=4 THEN 'unavailable' WHEN n=3 THEN 'unconfirmed' ELSE 'pending' END,
          CASE WHEN n=1 THEN now()+interval '10 minutes' WHEN n<>4 THEN now()-interval '1 hour' END,
          CASE WHEN n=1 THEN now() ELSE now()-interval '40 days' END
        FROM unnest($1::uuid[]) WITH ORDINALITY AS x(id,n)`, [ids, identity.organization_id, identity.user_id, rows[0].session_version]);
      seeded = true;
      const link = (id: string) => page.locator(`main a[href^="/admin/operations/${id}/review?"]`);
      const visit = async (id: string, category: string) => {
        await page.goto(`${web}/admin/operations?category=${category}&operation_id=${id}&timezone=Asia%2FShanghai`);
        await expect(link(id)).toBeVisible();
      };
      await mkdir(dir, { recursive: true });
      await visit(late, "overdue");
      await expect(page.getByText("Confirmation overdue", { exact: true }).filter({ visible: true }).first()).toBeVisible();
      await visit(unconfirmed, "overdue");
      await expect(page.getByText("Process stop unconfirmed", { exact: true })).toBeVisible();
      await visit(unavailable, "unavailable");
      await expect(page.getByText("Process confirmation unavailable", { exact: true })).toBeVisible();
      await visit(pending, "pending");
      await page.screenshot({ path: resolve(dir, "inbox-desktop.png"), fullPage: true });
      await link(pending).click();
      await expect(page.getByRole("heading", { name: "Operation review", exact: true })).toBeVisible();
      const perform = async (action: string, reason: string, result: string) => {
        await page.getByRole("button", { name: action, exact: true }).click();
        await page.getByLabel("Reason", { exact: true }).fill(reason);
        await page.getByRole("button", { name: "Confirm operation", exact: true }).click();
        await expect(page.getByText(result, { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Close", exact: true }).click();
      };
      let claims = 0;
      await page.route(`**/api/admin/operation-inbox/${pending}/claim`, async route => {
        claims++;
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.abort("failed");
      }, { times: 1 });
      await perform("Take ownership", "Start investigation", "Ownership taken");
      expect(claims).toBe(1);
      await perform("Hand over", "Check latest daemon evidence", "Ready for handover");
      await perform("Take ownership", "Resume after shift change", "Ownership taken");
      await perform("Record review", "Machine confirmation still outstanding", "Manual review recorded");
      await expect(page.getByText(/Reviewed ·/)).toBeVisible();
      expect((await db.query("SELECT confirmation FROM admin_operation WHERE id=$1", [pending])).rows[0].confirmation).toBe("pending");
      expect((await db.query("SELECT count(*)::int AS n FROM admin_audit_event WHERE target_kind='operation' AND target_id=$1", [pending])).rows[0].n).toBe(4);
      const history = page.getByRole("link", { name: "Review and handover history", exact: true });
      expect(new URL((await history.getAttribute("href"))!, web).searchParams.get("target_id")).toBe(pending);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.screenshot({ path: resolve(dir, "inbox-mobile.png"), fullPage: true });
      await history.click();
      await expect(page.getByRole("heading", { name: "Hand over operation", exact: true })).toBeVisible();
      // The service tests cover the daemon protocol. Simulate its committed state
      // change here so the browser can demonstrate its independent read path.
      await db.query("UPDATE admin_operation SET confirmation='confirmed',state='succeeded',result_code='daemon_stopped',confirmed_at=now(),version=version+1 WHERE id=$1", [pending]);
      await page.goto(`${web}/admin/operations/${pending}/review`);
      await expect(page.getByText("Confirmed by daemon", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Take ownership" })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      try {
        if (seeded) {
          await db.query("DELETE FROM admin_audit_event WHERE target_kind='operation' AND target_id=ANY($1::uuid[])", [ids]);
          await db.query("DELETE FROM admin_operation WHERE (target_kind='operation' AND target_id=ANY($1::uuid[])) OR id=ANY($1::uuid[])", [ids]);
        }
      } finally { await db.end(); }
    }
  });
});
