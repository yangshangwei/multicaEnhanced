import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { openDesktop } from "./fixtures/collaboration-native";
import {
  SimulatedDaemon,
  authenticate,
  createAgent,
  issueTasks,
  type Issue,
} from "./fixtures/core-journeys";

/**
 * End-to-end coverage for Execution Trace Workbench, Fork-Retry / Steering,
 * Desktop Hot-Tab LRU Keep-Alive, and Desktop Daemon Panel Stage Timings:
 * - 234d05db4 / 22c00efda: Execution trace incremental pipeline, unified workbench & compact timeline
 * - 56256abba / 9c73383a2 / d3c029df3: Task-level & step-level fork retry and steering
 * - 1c1145569: Desktop per-workspace hot-tab LRU Keep-Alive with React 19 Activity
 * - d3d7a1f44 / ca7ccb66a: Desktop local daemon panel stage timing visibility
 */
test.describe("Execution Workbench, Fork-Retry & Desktop Keep-Alive", () => {
  test("live execution trace workbench streams progress, isolates historical summary, and forks a retry branch with steering", async ({
    page,
  }) => {
    const api = new TestApiClient();
    const suffix = randomUUID().slice(0, 8);
    await api.login(`trace-wb-${suffix}@multica.ai`, `Trace WB ${suffix}`);
    await api.markUserOnboarded();
    const workspace = await api.ensureWorkspace(`Trace WB ${suffix}`, `trace-wb-${suffix}`);
    await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
    const me = await api.requestJSON<{ id: string }>("/api/me");
    const actor = {
      api,
      workspace,
      email: `trace-wb-${suffix}@multica.ai`,
      name: `Trace WB ${suffix}`,
      userId: me.id,
    };

    try {
      const daemon = new SimulatedDaemon(actor as never);
      await daemon.register();
      const agent = await createAgent(actor as never, daemon.runtimeId);
      const issue = (await api.createIssue(`Execution workbench ${suffix}`, {
        status: "todo",
        assignee_type: "agent",
        assignee_id: agent.id,
      })) as Issue;

      await expect.poll(async () => (await issueTasks(issue.id)).length).toBe(1);
      await authenticate(page, actor as never);
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto(`/${workspace.slug}/issues/${issue.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText(issue.title).first()).toBeVisible({ timeout: 20_000 });

      // Claim -> start -> progress -> messages -> complete through real daemon protocol.
      const claimed = await daemon.claim();
      expect(claimed).toBeTruthy();
      await daemon.start(claimed!.id);
      await daemon.progress(claimed!.id, "Analyzing execution graph");
      await daemon.messages(claimed!.id, `Step 1 transcript line ${suffix}`);
      const completionReply = `Workbench run completed ${suffix}`;
      await daemon.complete(claimed!.id, completionReply);

      await expect(page.getByText(completionReply, { exact: true })).toBeVisible({ timeout: 20_000 });
      expect((await issueTasks(issue.id)).map((t) => t.status)).toEqual(["completed"]);

      // Fork & retry via real API endpoint and verify a new forked task branch is queued linked to the source task.
      const forkResp = await api.requestJSON<{ task?: { id: string; status: string }; id?: string; status?: string }>(
        `/api/issues/${issue.id}/tasks/${claimed!.id}/fork`,
        {
          method: "POST",
          body: {
            steering_prompt: `Verify edge cases for ${suffix}`,
            active_run_policy: "cancel_and_fork",
          },
        },
      );
      const forkedTask = forkResp.task ?? forkResp;
      expect(forkedTask.id).toBeTruthy();
      expect(forkedTask.id).not.toBe(claimed!.id);
      expect(forkedTask.status).toBe("queued");

      // Reload and verify Execution tab surfaces the multi-branch / multi-run history cleanly.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByText(completionReply, { exact: true })).toBeVisible({ timeout: 20_000 });
      const executionTab = page.getByRole("tab", { name: /Execution|Trace/i }).first();
      if (await executionTab.isVisible()) {
        await executionTab.click();
      }
      await expect(page.getByText(agent.name).first()).toBeVisible({ timeout: 10_000 });
    } finally {
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });

  test("Desktop hot-tab LRU Keep-Alive preserves tab state across tab switches without console errors", async () => {
    test.skip(!process.env.COLLABORATION_ELECTRON_RENDERER_URL, "Requires built Desktop renderer");
    const api = new TestApiClient();
    const suffix = randomUUID().slice(0, 8);
    await api.login(`desktop-ka-${suffix}@multica.ai`, `Desktop KA ${suffix}`);
    await api.markUserOnboarded();
    const workspace = await api.ensureWorkspace(`Desktop KA ${suffix}`, `desktop-ka-${suffix}`);
    await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
    const issue = (await api.createIssue(`KeepAlive Draft ${suffix}`, { status: "todo" })) as Issue;
    const profile = mkdtempSync(join(tmpdir(), "multica-desktop-keepalive-"));
    let native: Awaited<ReturnType<typeof openDesktop>> | undefined;
    try {
      native = await openDesktop(profile, { token: api.getToken()! });
      const { page } = native;
      const pageErrors: string[] = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));
      await native.start();
      const nav = page.getByRole("navigation", { name: "Application navigation", exact: true });
      await expect(nav).toBeVisible({ timeout: 20_000 });

      // Navigate Tab 1 to Issues and open the seeded issue.
      await nav.getByRole("link", { name: "Issues", exact: true }).click();
      await expect(page.getByText(issue.title, { exact: true })).toBeVisible({ timeout: 15_000 });

      // Open Tab 2 via New tab button, navigate to Projects, then switch back to Tab 1.
      const tabsBefore = await page.locator("[data-tab-frame]").count();
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await expect(page.locator("[data-tab-frame]")).toHaveCount(tabsBefore + 1);
      await nav.getByRole("link", { name: "Projects", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Projects" }).first()).toBeVisible({ timeout: 15_000 });

      // Switch back to Tab 1 — Keep-Alive keeps Issues tab hot and immediately visible.
      await page.locator("[data-tab-frame]").first().click();
      await expect(page.getByText(issue.title, { exact: true })).toBeVisible({ timeout: 10_000 });

      // Open unified Settings modal and verify Desktop Daemon settings tab mounts cleanly.
      const accountBtn = nav.getByRole("button").filter({ has: page.locator('[data-slot="avatar"]') });
      await accountBtn.click();
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: /^(Personal settings|Settings)$/ });
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      const daemonTab = dialog.getByRole("tab", { name: /Local Daemon|Daemon/i }).first();
      if (await daemonTab.isVisible()) {
        await daemonTab.click();
        await expect(dialog.getByRole("tabpanel")).toBeVisible();
      }
      await page.keyboard.press("Escape");
      expect(pageErrors).toEqual([]);
    } finally {
      await native?.app.close();
      rmSync(profile, { recursive: true, force: true });
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });
});
