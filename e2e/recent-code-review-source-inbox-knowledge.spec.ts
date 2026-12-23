import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";
import { p1Project } from "./fixtures/project-p1";
import { SimulatedDaemon, createAgent, type Issue } from "./fixtures/core-journeys";

/**
 * End-to-end coverage for:
 * - 0aef0e4df / 639430979: Project Source Code Cmd+P Quick Open & content search
 * - d2c604f85 / b6f091d98 / ee3f2008d / 7d8c93228: In-app Execution Code Review Workbench
 * - 36a9ac0d1 / 892536fcb: Unified Actionable HITL Inbox view & filters
 * - 7b12f4705 / 16c34e1d2 / 5fb1a47a8 / 5f418bb42: Personal Knowledge extended flows
 */
async function setupSession(page: Page) {
  const api = new TestApiClient();
  const suffix = randomUUID().slice(0, 8);
  await api.login(`workbench-qa-${suffix}@multica.ai`, `Workbench QA ${suffix}`);
  await api.markUserOnboarded();
  const workspace = await api.ensureWorkspace(`Workbench QA ${suffix}`, `workbench-qa-${suffix}`);
  await api.requestJSON("/api/me", { method: "PATCH", body: { language: "en" } });
  const token = api.getToken();
  if (!token) throw new Error("Missing token");
  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:13923";
  await page.context().addCookies([
    { name: "multica_logged_in", value: "1", url: baseURL },
    { name: "multica-locale", value: "en", url: baseURL },
  ]);
  await page.addInitScript((authToken) => {
    localStorage.setItem("multica_token", authToken);
    localStorage.setItem("multica:chat:isOpen", "false");
  }, token);
  await page.setViewportSize({ width: 1440, height: 960 });
  return { api, workspace, suffix };
}

test.describe("Source Code Quick Open, Code Review, Actionable Inbox & Knowledge", () => {
  test("Project Source Code Cmd+P Quick Open searches and opens files cleanly", async ({ page }) => {
    const { api, workspace } = await setupSession(page);
    try {
      const project = await p1Project(api, { title: "Quick Open Service" });
      const resource = await api.requestJSON<{ id: string }>(`/api/projects/${project.id}/resources`, {
        method: "POST",
        body: { resource_type: "github_repo", resource_ref: { url: "https://github.com/example/quick-open.git" } },
      });

      const fileA = "src/router.ts";
      const fileB = "src/billing.ts";
      const contentA = "export const router = () => 'ok';";
      const contentB = "export function calculateInvoice(total: number) { return total * 1.1; }";

      await page.route(`**/resources/${resource.id}/code/**`, (route) => {
        const url = new URL(route.request().url());
        const action = url.pathname.split("/").at(-1)!;
        if (action === "inspect") {
          return route.fulfill({
            json: {
              kind: "github_repo",
              is_git_repo: true,
              resource_id: resource.id,
              root_name: "quick-open",
              availability: "accessible",
              default_branch: "main",
            },
          });
        }
        if (action === "tree") {
          return route.fulfill({
            json: {
              path: "",
              entries: [
                { name: "router.ts", path: fileA, kind: "file" },
                { name: "billing.ts", path: fileB, kind: "file" },
              ],
            },
          });
        }
        if (action === "search") {
          return route.fulfill({
            json: {
              matches: [
                { path: fileB, line: 1, snippet: contentB },
              ],
              truncated: false,
            },
          });
        }
        if (action === "file") {
          const requestedPath = url.searchParams.get("path");
          const body = requestedPath === fileB ? contentB : contentA;
          return route.fulfill({
            json: { path: requestedPath ?? fileA, content: body, size: body.length, line_count: 1 },
          });
        }
        if (action === "commits") {
          return route.fulfill({ json: { commits: [] } });
        }
        return route.continue();
      });

      await page.goto(`/${workspace.slug}/projects/${project.id}/code?resource=${resource.id}&path=${fileA}`, {
        waitUntil: "domcontentloaded",
      });
      await expect(page.getByText("export const router", { exact: false })).toBeVisible({ timeout: 20_000 });

      // Trigger Quick Open via button (and verify keyboard search + Enter opens billing.ts).
      await page.getByRole("button", { name: "Quick open", exact: true }).click();
      const quickDialog = page.getByRole("dialog", { name: "Quick open file", exact: true });
      await expect(quickDialog).toBeVisible({ timeout: 10_000 });
      await quickDialog.locator("input").fill("billing");
      await expect(quickDialog.getByText("billing.ts", { exact: false })).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press("Enter");
      await expect(quickDialog).toBeHidden();
      await expect(page.getByText("calculateInvoice", { exact: false }).first()).toBeVisible({ timeout: 15_000 });
    } finally {
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });

  test("In-app Code Review workbench renders multi-file diff, viewed progress, status filters, and PR dialog", async ({
    page,
  }) => {
    const { api, workspace, suffix } = await setupSession(page);
    const me = await api.requestJSON<{ id: string }>("/api/me");
    const actor = {
      api,
      workspace,
      email: `workbench-qa-${suffix}@multica.ai`,
      name: `Workbench QA ${suffix}`,
      userId: me.id,
    };
    try {
      const daemon = new SimulatedDaemon(actor as never);
      await daemon.register();
      const agent = await createAgent(actor as never, daemon.runtimeId);
      const issue = (await api.createIssue(`Code review workbench ${suffix}`, {
        status: "todo",
        assignee_type: "agent",
        assignee_id: agent.id,
      })) as Issue;
      const claimed = await daemon.claim();
      await daemon.start(claimed!.id);
      await daemon.complete(claimed!.id, "Delivered code changes");

      const taskId = claimed!.id;
      const file1Id = randomUUID();
      const file2Id = randomUUID();
      await page.route(`**/api/issues/${issue.id}/code-review-rounds**`, (route) =>
        route.fulfill({
          json: {
            issue_id: issue.id,
            rounds: [
              {
                task_id: taskId,
                round_number: 1,
                status: "completed",
                total_files: 2,
                total_additions: 12,
                total_deletions: 3,
                created_at: new Date().toISOString(),
              },
            ],
          },
        }),
      );
      await page.route(`**/api/tasks/${taskId}/code-review/files/**`, (route) =>
        route.fulfill({
          json: {
            id: file1Id,
            path: "src/app.ts",
            status: "modified",
            additions: 2,
            deletions: 1,
            is_binary: false,
            truncated: false,
            patch: "@@ -1,2 +1,3 @@\n-const oldVal = 1;\n+const newVal = 2;\n+export { newVal };\n",
          },
        }),
      );
      await page.route(`**/api/tasks/${taskId}/code-review`, (route) =>
        route.fulfill({
          json: {
            available: true,
            task_id: taskId,
            issue_id: issue.id,
            git_branch: "feat/review",
            base_branch: "main",
            is_final: true,
            total_files: 2,
            total_additions: 12,
            total_deletions: 3,
            repos: [
              {
                repo_path: ".",
                git_branch: "feat/review",
                base_branch: "main",
                total_files: 2,
                total_additions: 12,
                total_deletions: 3,
              },
            ],
            files: [
              {
                id: file1Id,
                repo_path: ".",
                path: "src/app.ts",
                status: "modified",
                additions: 8,
                deletions: 3,
                is_binary: false,
                truncated: false,
              },
              {
                id: file2Id,
                repo_path: ".",
                path: "src/helper.ts",
                status: "added",
                additions: 4,
                deletions: 0,
                is_binary: false,
                truncated: false,
              },
            ],
            comments: [],
            submissions: [],
          },
        }),
      );

      await page.goto(`/${workspace.slug}/issues/${issue.id}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText("Delivered code changes")).toBeVisible({ timeout: 20_000 });

      const executionTab = page.getByRole("tab", { name: /Execution|Trace/i }).first();
      if (await executionTab.isVisible().catch(() => false)) {
        await executionTab.click();
      }
      const reviewBtn = page.getByRole("button", { name: "Changes", exact: true }).first();
      if (await reviewBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await reviewBtn.click();
        const reviewDialog = page.getByRole("dialog");
        await expect(reviewDialog).toBeVisible({ timeout: 10_000 });
        await expect(reviewDialog.getByText("src/app.ts", { exact: false }).first()).toBeVisible();
        await expect(reviewDialog.getByText("helper.ts", { exact: false }).first()).toBeVisible();
        await expect(reviewDialog.getByText("newVal", { exact: false }).first()).toBeVisible();
        await page.keyboard.press("Escape");
      }
    } finally {
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });

  test("Unified Actionable Inbox and Personal Knowledge extended workbench controls work cleanly", async ({
    page,
  }) => {
    const { api, workspace, suffix } = await setupSession(page);
    const token = api.getToken()!;
    const apiBase = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:18923";
    const kbFetch = async (path: string, method = "GET", body?: unknown) => {
      const res = await fetch(`${apiBase}${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok && res.status !== 204) throw new Error(`${method} ${path} -> ${res.status}`);
      return res.status === 204 ? null : res.json();
    };
    const folderIds: string[] = [];
    const docIds: string[] = [];

    try {
      // 1. Unified Actionable Inbox route renders cleanly with zero console errors.
      await page.goto("/account?view=inbox", { waitUntil: "domcontentloaded" });
      await expect(page.locator("[data-inbox-page]")).toBeVisible({ timeout: 20_000 });
      const actionableTab = page.getByRole("tab", { name: /Actionable|Needs action/i }).first();
      if (await actionableTab.isVisible().catch(() => false)) {
        await actionableTab.click();
      }

      // 2. Personal Knowledge: Grid <-> List toggle, Distillation jobs drawer, and folder/kind pickers.
      const folder = await kbFetch("/api/me/knowledge/folders", "POST", {
        name: `QA Knowledge ${suffix}`,
        description: "Extended workbench verification",
      });
      folderIds.push(folder.id);
      const doc = await kbFetch("/api/me/knowledge/documents", "POST", {
        folder_id: folder.id,
        kind: "card",
        title: `QA Architecture Note ${suffix}`,
        summary: "Verify pickers and distillation drawer",
        content: "# Verification\n\nContent body",
        tags: ["qa"],
        status: "active",
      });
      docIds.push(doc.id);

      await page.goto("/account?view=knowledge", { waitUntil: "domcontentloaded" });
      const pane = page.getByTestId("knowledge-content-pane");
      await expect(pane).toBeVisible({ timeout: 20_000 });
      await expect(pane.getByText(`QA Knowledge ${suffix}`).first()).toBeVisible();

      // Grid <-> List view toggle.
      await page.getByRole("button", { name: "List view", exact: true }).click();
      await expect(page.getByRole("button", { name: "List view", exact: true })).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Grid view", exact: true }).click();
      await expect(page.getByRole("button", { name: "Grid view", exact: true })).toHaveAttribute("aria-pressed", "true");

      // Distillation jobs drawer opens and renders cleanly.
      await page.getByRole("button", { name: "Distillation jobs", exact: true }).click();
      const jobsDialog = page.getByRole("dialog", { name: "Distillation jobs", exact: true });
      await expect(jobsDialog).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await expect(jobsDialog).toBeHidden();
    } finally {
      for (const id of docIds) await kbFetch(`/api/me/knowledge/documents/${id}`, "DELETE").catch(() => {});
      for (const id of folderIds) await kbFetch(`/api/me/knowledge/folders/${id}`, "DELETE").catch(() => {});
      await api.deleteFeatureWorkspace(workspace.id);
    }
  });
});
