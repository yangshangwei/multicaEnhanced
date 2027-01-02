import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test.describe("platform agent directory", () => {
  test.skip(process.env.E2E_PLATFORM_ADMIN !== "1" || process.env.E2E_ADMIN_AGENTS_TEST !== "1",
    "Requires a dedicated password deployment with all alert channels disabled");
  test.use({ locale: "en-US" });

  test("keeps original alert evidence while agent metrics and workspace access change", async ({ page }, info) => {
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
    const owner = new TestApiClient(), admin = new TestApiClient();
    const account = "agents" + randomUUID().slice(0, 8);
    const agent = randomUUID(), idle = randomUUID();
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.name));
    const main = page.locator("main");
    const link = (name: string) => main.getByRole("link", { name, exact: true });
    let workspace: string | undefined;
    let registered = false;
    await db.connect();
    try {
      expect((await db.query("SELECT current_database() AS name")).rows[0].name).toBe(TASK_DATABASE_NAME);
      const viewer = await admin.loginPassword(username, password);
      const settings = await admin.requestJSON<{ channels: string[]; scope: string }>("/api/admin/alert-deliveries");
      expect(settings.channels).toEqual([]);
      expect((await db.query("SELECT id FROM organization WHERE internal AND state='active'")).rows[0].id).toBe(settings.scope);
      const creator = await owner.registerPassword(account, "fixture-" + randomUUID(), "Agent owner");
      registered = true;
      const space = await owner.ensureWorkspace("Directory fixture", "directory-" + randomUUID());
      workspace = space.id;
      const runtime = await owner.seedProjectRuntime();
      await db.query("UPDATE agent_runtime SET status='offline',custom_name='PRIVATE runtime' WHERE id=$1", [runtime.id]);
      await db.query(`INSERT INTO agent (id,workspace_id,name,model,runtime_mode,runtime_id,permission_mode,owner_id,created_at)
        VALUES ($1,$2,'PRIVATE reviewer','fixture-model','local',$3,'private',$4,now()-interval '1 hour'),
               ($5,$2,'PRIVATE idle',NULL,'local',$3,'private',$4,now())`, [agent, workspace, runtime.id, creator.id, idle]);
      const finish = async (status: "failed" | "completed") => {
        const id = randomUUID();
        await db.query(`INSERT INTO agent_task_queue (id,agent_id,runtime_id,status,created_at,started_at,completed_at,context)
          VALUES ($1,$2,$3,$4,now()-interval '1 minute',now()-interval '5 seconds',now(),'{"prompt":"PRIVATE prompt"}')`,
        [id, agent, runtime.id, status]);
        return id;
      };
      const first = await finish("failed"), second = await finish("failed"), third = await finish("failed");
      await db.query(`INSERT INTO task_usage (task_id,provider,model,input_tokens,cost_usd_ticks)
        VALUES ($1,'fixture','one',10,0),($1,'fixture','two',20,NULL)`, [first]);
      const episode = async () => (await db.query<{ id: string; status: string; failure_task_ids: string[] }>(
        "SELECT id,status,failure_task_ids FROM admin_alert WHERE organization_id=$1 AND rule='consecutive_failures' AND subject_id=$2",
        [settings.scope, agent])).rows;
      const original = [third, second, first];
      await expect.poll(episode, { timeout: 35_000 }).toMatchObject([{ status: "open", failure_task_ids: original }]);
      const alert = (await episode())[0]!.id;
      const fourth = await finish("failed");

      await page.goto("/admin/alerts/" + alert);
      await page.locator("#password-username").fill(username);
      await page.locator("#password-value").fill(password);
      await page.locator('button[type="submit"]').click();
      const triggers = main.locator('a[href^="/admin/tasks/"]');
      await expect(triggers).toHaveCount(3);
      for (const [index, id] of original.entries()) {
        await expect(triggers.nth(index)).toHaveAttribute("href", new RegExp("^/admin/tasks/" + id));
      }
      const getAgent = () => page.waitForResponse(r => new URL(r.url()).pathname === "/api/admin/agents/" + agent && r.status() === 200);
      const restricted = getAgent();
      await link("View agent details").click();
      const projection = await (await restricted).json();
      expect(JSON.stringify(projection)).not.toMatch(/PRIVATE|Directory fixture|fixture-model/);
      expect(projection.agent).toMatchObject({
        id: agent, failed: 4, success_rate: 0, last_failure: { id: fourth },
        run_seconds: { samples: 4, p50: 5, p95: 5 },
        usage: { reported_tasks: 1, missing_tasks: 3, unpriced_tasks: 1, total_tokens: 30, reported_cost_usd_ticks: "0" },
      });
      await expect(link("Back to alert")).toBeVisible();
      await expect(link("Open workspace")).toHaveCount(0);
      await expect(main).not.toContainText("PRIVATE");
      await link("Back to alert").click();
      await expect(triggers).toHaveCount(3);

      // Workspace admins can view agent names but still need access to a private runtime.
      await db.query("INSERT INTO member (workspace_id,user_id,role) VALUES ($1,$2,'admin')", [workspace, viewer.id]);
      const reads: string[] = [];
      page.on("request", request => {
        const url = new URL(request.url());
        if (url.pathname === "/api/admin/agents" || url.pathname === "/api/agents") reads.push(url.pathname);
      });
      await page.goto("/admin/agents?limit=1&timezone=Asia%2FShanghai&workspace_id=" + workspace);
      await expect(link("PRIVATE idle")).toBeVisible();
      await expect(main).toContainText("No samples");
      expect(reads).toEqual(["/api/admin/agents"]);
      await main.getByRole("button", { name: "Next page" }).click();
      await expect(link("PRIVATE reviewer")).toBeVisible();
      const directory = new URL(page.url());
      expect(directory.searchParams.get("cursor")).toBeTruthy();
      const opened = getAgent();
      await link("PRIVATE reviewer").click();
      const data = await (await opened).json();
      expect(data.agent).toMatchObject({ name: "PRIVATE reviewer", workspace_slug: space.slug, runtime_id: null });
      await expect(link("Open workspace")).toHaveAttribute("href", "/" + space.slug + "/issues");
      await expect(main).not.toContainText("PRIVATE runtime");
      await expect(main).not.toContainText("PRIVATE prompt");
      await expect(link("View latest failure")).toHaveAttribute("href", new RegExp("^/admin/tasks/" + fourth));
      const tasks = new URL((await link("View executions").getAttribute("href"))!, PLAYWRIGHT_BASE_URL);
      expect(Object.fromEntries(tasks.searchParams)).toMatchObject({ agent_id: agent, time_basis: "finished", ...data.window });
      await link("View executions").click();
      await expect(link("Back to agent details")).toBeVisible();
      await link("Back to agent details").click();
      await link("Back to agents").click();
      await expect(link("PRIVATE reviewer")).toBeVisible();
      expect(new URL(page.url()).searchParams.get("cursor")).toBe(directory.searchParams.get("cursor"));
      await link("PRIVATE reviewer").click();
      await link("View active alerts").click();
      await expect(link("Consecutive failures")).toBeVisible();
      await link("Back to agent details").click();
      await expect(link("Open workspace")).toBeVisible();
      await page.screenshot({ path: info.outputPath("agent-details.png"), fullPage: true });

      await db.query("DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", [workspace, viewer.id]);
      await expect(link("Open workspace")).toHaveCount(0, { timeout: 25_000 });
      await expect(main).not.toContainText("PRIVATE");
      await finish("completed");
      await expect.poll(episode, { timeout: 35_000 }).toMatchObject([{ id: alert, status: "resolved", failure_task_ids: original }]);
      await owner.deleteFeatureWorkspace(workspace);
      workspace = undefined;
      await page.goto("/admin/alerts/" + alert);
      await expect(link("View successful execution")).toBeVisible();
      await expect(link("View agent details")).toHaveCount(0);
      await expect(triggers).toHaveCount(4);
      expect(errors).toEqual([]);
    } finally {
      try {
        if (workspace) await owner.deleteFeatureWorkspace(workspace);
        if (registered) await owner.deletePasswordAccount(account);
      } finally { await db.end(); }
    }
  });
});
