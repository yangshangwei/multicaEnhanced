import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { passwordActor } from "./fixtures/collaboration-offline-handoff";
import { p1Project, p1Session } from "./fixtures/project-p1";

async function sourceSession(page: Page) {
  if (process.env.MULTICA_AUTH_MODE !== "password") return p1Session(page);
  const slug = "source" + randomUUID().slice(0, 8);
  const actor = await passwordActor(process.env.NEXT_PUBLIC_API_URL!, slug, "Source browser");
  const workspace = await actor.client.ensureWorkspace("Source", slug);
  await actor.authenticateWeb(page);
  return { api: actor.client, workspace };
}

test("project source deep links and drawer preserve the issue sidebar on close", async ({ page }) => {
  const { api, workspace } = await sourceSession(page);
  try {
    const project = await p1Project(api, { title: "Order service" });
    const issue = await api.createIssue("Review order state", { project_id: project.id, status: "todo" });
    const codeUrl = `/${workspace.slug}/projects/${project.id}/code`;
    await page.goto(codeUrl);
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toHaveCount(0);
    const projectSidebarToggle = page.getByRole("button", { name: "Toggle right sidebar" });
    await expect(projectSidebarToggle).toHaveAttribute("aria-expanded", "true");
    await projectSidebarToggle.click();
    await expect(projectSidebarToggle).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Add code directory" }).click();
    await expect(projectSidebarToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("button", { name: "Add resource" })).toBeVisible();

    const resource = await api.requestJSON<{ id: string }>(`/api/projects/${project.id}/resources`, {
      method: "POST",
      body: { resource_type: "github_repo", resource_ref: { url: "https://github.com/example/orders.git" } },
    });
    // Keep the browser regression independent of upstream GitHub availability.
    const path = "order.ts";
    const content = "export function isPaid() { return true; }";
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const historical = "export const previousState = false;";
    const responses = new Map<string, unknown>([
      ["inspect", { kind: "github_repo", is_git_repo: true, resource_id: resource.id, root_name: "orders", availability: "accessible", default_branch: "main" }],
      ["tree", { path: "", entries: [{ name: path, path, kind: "file" }] }],
      ["file", { path, content, size: content.length, line_count: 1 }],
      ["commits", { commits: [{ sha, short_sha: sha.slice(0, 8), message: "Earlier order state" }] }],
    ]);
    await page.route(`**/resources/${resource.id}/code/**`, (route) => {
      const url = new URL(route.request().url());
      const action = url.pathname.split("/").at(-1)!;
      if (action === "file" && url.searchParams.get("ref") === sha) {
        return route.fulfill({ json: { path, content: historical, size: historical.length, line_count: 1, ref: sha } });
      }
      return route.fulfill({ json: responses.get(action) });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    const fileUrl = `${codeUrl}?resource=${resource.id}&path=${path}`;
    await page.goto(fileUrl);
    await expect(page.getByRole("button", { name: "Copy code", exact: true })).toBeVisible();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    await page.getByRole("menuitem", { name: /Earlier order state/ }).click();
    await expect(page.getByText("previousState")).toBeVisible();
    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Copy link", exact: true }).click();
    const shared = await page.evaluate(() => navigator.clipboard.readText());
    expect(shared).toBe(new URL(`${fileUrl}&ref=${sha}`, page.url()).href);
    await page.goto(shared);
    await expect(page.getByText("previousState")).toBeVisible();
    await page.goto(`/${workspace.slug}/issues/${issue.id}`);
    const open = page.getByRole("button", { name: "View source code" });
    const drawer = page.getByRole("complementary", { name: "View source code" });
    const close = drawer.getByRole("button", { name: "Close source code" });
    const properties = page.getByRole("button", { name: "Toggle right sidebar" });
    await open.click();
    await drawer.getByRole("button", { name: path, exact: true }).click();
    await expect(drawer.getByRole("link", { name: "Open in project" })).toHaveAttribute("href", fileUrl);
    await close.click();
    await expect(open).toBeFocused();
    await expect(properties).toHaveAttribute("aria-expanded", "true");
    await properties.click();
    await expect(properties).toHaveAttribute("aria-expanded", "false");
    await open.click();
    await expect(drawer.getByText("isPaid")).toBeVisible();
    await close.click();
    await expect(properties).toHaveAttribute("aria-expanded", "false");
    await page.setViewportSize({ width: 390, height: 844 });
    await open.click();
    await expect(drawer.getByText("isPaid")).toBeVisible();
    await close.click();
    await expect(drawer).toBeHidden();
  } finally {
    await api.deleteFeatureWorkspace(workspace.id);
  }
});
