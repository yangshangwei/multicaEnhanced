import { openNewIssue } from "./fixtures/sidebar-navigation";
import { randomUUID } from "node:crypto";
import { test, expect, type Page, type Locator, type Response } from "@playwright/test";
import { isolatedServicesMissing, sql } from "./fixtures/lane-guards";
import { TestApiClient } from "./fixtures";

// Canonical coverage for AI refinement and structured draft review.
// Run against the real API configured with the isolated deterministic AI provider.
// No browser routes replace optimization, creation, or persistence endpoints.
const refined = "Build a team weekly report feature.";
const questions = [
  "Who writes and reads the weekly report?",
  "Should reports be written manually or generated from task progress?",
];
const optimizePath = "/api/issues/optimize-description";

function responseFor(response: Response, path: string) {
  return new URL(response.url()).pathname.replace(/\/$/, "") === path
    && response.request().method() === "POST";
}

async function setup(page: Page, mode: "manual" | "agent" = "manual") {
  const missing = isolatedServicesMissing();
  if (missing) throw new Error(missing);
  const suffix = randomUUID().slice(0, 12);
  const api = new TestApiClient();
  await api.login(`e2e-assist-${suffix}@multica.ai`, "AI flow owner");
  const workspace = await api.ensureWorkspace("AI flow " + suffix, "assist-" + suffix);
  await api.markUserOnboarded();
  const token = api.getToken();
  if (!token) throw new Error("Missing fixture token");
  await page.addInitScript(({ token, mode }) => {
    localStorage.setItem("multica_token", token);
    localStorage.setItem("multica:chat:isOpen", "false");
    localStorage.setItem("multica_create_mode", JSON.stringify({ state: { lastMode: mode }, version: 0 }));
  }, { token, mode });
  return { api, workspace, suffix };
}

async function open(page: Page, slug: string, mode: "manual" | "agent" = "manual") {
  await page.goto(`/${slug}/issues`, { waitUntil: "domcontentloaded" });
  await openNewIssue(page);
  const dialog = page.getByRole("dialog", { name: mode === "manual" ? "New Issue" : "Quick create issue", exact: true });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  return { dialog, editor: dialog.locator('.ProseMirror.rich-text-editor[contenteditable="true"]') };
}

async function refine(page: Page, dialog: Locator, editor: Locator, sentinel: string) {
  await editor.fill(`I want a team weekly report feature. ${sentinel}`);
  const response = page.waitForResponse((res) => responseFor(res, optimizePath));
  await dialog.getByRole("button", { name: /^(Refine description|Help me refine)$/ }).click();
  expect((await response).status()).toBe(200);
  await expect(editor).toHaveText(refined);
}

const preparePath = "/api/issues/prepare-draft";
const draftSource = "Build a weekly report and show completed tasks.";
const draftTitle = "Build weekly team reports";
const draftCriterion = "Include completed tasks in the report";

async function creationCounts(workspaceId: string) {
  const [row] = await sql<{ issues: number; requests: number }>(
    `SELECT (SELECT count(*)::int FROM issue WHERE workspace_id = $1) AS issues,
            (SELECT count(*)::int FROM agent_task_queue q JOIN agent a ON a.id = q.agent_id
              WHERE a.workspace_id = $1 AND q.context->>'type' = 'quick_create') AS requests`,
    [workspaceId],
  );
  return row!;
}

async function prepare(page: Page, dialog: Locator, editor: Locator, mode: "manual" | "agent") {
  await editor.fill(draftSource);
  const start = dialog.getByRole("button", { name: "Prepare draft", exact: true });
  await expect(start).toBeVisible();
  await expect.poll(() => start.evaluate((button) => {
    const viewport = button.closest(".overflow-y-auto");
    return !!viewport && button.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom + 1;
  })).toBe(true);
  const prepared = page.waitForResponse((response) => responseFor(response, preparePath));
  await start.click();
  const response = await prepared;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ text: draftSource, mode });
  const review = page.getByTestId("issue-draft-review");
  await expect(review.getByTestId("draft-source-text")).toHaveText(draftSource);
  await expect(review.getByRole("button", { name: "Regenerate", exact: true })).toBeEnabled();
  return review;
}

async function seedCreator(api: TestApiClient, suffix: string) {
  const runtime = await api.seedProjectRuntime();
  const agent = await api.requestJSON<{ id: string; name: string }>("/api/agents", {
    method: "POST", body: { name: "Weekly reporter " + suffix, runtime_id: runtime.id, visibility: "workspace" },
  });
  await api.requestJSON(`/api/agents/${agent.id}`, { method: "PUT", body: { autonomy_level: "contributor" } });
  return agent;
}

async function selectCreator(page: Page, dialog: Locator, id: string) {
  await dialog.getByRole("button", { name: /^Send to (?!agent$)/ }).click();
  await page.locator(`[data-actor-key="agent:${id}"] button[data-picker-item]`).click();
}

async function queuedPrompt(taskId: string, agentId: string) {
  const rows = await sql<{ context: { prompt: string }; agent_id: string }>(
    "SELECT context, agent_id FROM agent_task_queue WHERE id = $1", [taskId],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]!.agent_id).toBe(agentId);
  return rows[0]!.context.prompt;
}

test.use({ locale: "en-US", screenshot: "only-on-failure", trace: "retain-on-failure" });
test.describe("AI refinement through real server and task creation", () => {
  test.setTimeout(120_000);
  test.skip(!process.env.E2E_ASSIST_PROVIDER_URL, "Requires the deterministic AI provider and isolated API configuration");

  test("refines a vague feature, preserves folded answers, merges and undoes, then persists exactly once", async ({ page }, info) => {
    const { api, workspace, suffix } = await setup(page);
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      const { dialog, editor } = await open(page, workspace.slug);
      const title = "Weekly report " + suffix;
      await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
      await refine(page, dialog, editor, "E2E_ASSIST_TWO");
      await expect(dialog.getByRole("button", { name: "Key details · 2", exact: true })).toHaveAttribute("aria-expanded", "true");
      await dialog.getByLabel(questions[0], { exact: true }).fill("Team members write it; their team lead reads it.");
      await dialog.getByRole("button", { name: "Key details · 2", exact: true }).click();
      await expect(dialog.getByLabel(questions[0], { exact: true })).toBeHidden();
      await dialog.getByRole("button", { name: /Key details · 2/ }).click();
      await expect(dialog.getByLabel(questions[0], { exact: true })).toHaveValue("Team members write it; their team lead reads it.");
      await dialog.getByRole("button", { name: "Let the assignee decide", exact: true }).nth(1).click();
      await expect(dialog.getByLabel(questions[1], { exact: true })).toHaveValue("Let the assignee decide");
      await dialog.getByRole("button", { name: "Add answers to draft", exact: true }).click();
      await expect(dialog.getByRole("status")).toHaveText("Added 2 details");
      await expect(editor).toContainText("Team members write it; their team lead reads it.");
      await dialog.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(editor).toHaveText(refined);
      await expect(dialog.getByLabel(questions[0], { exact: true })).toHaveValue("Team members write it; their team lead reads it.");
      await expect(dialog.getByLabel(questions[1], { exact: true })).toHaveValue("Let the assignee decide");
      await dialog.getByRole("button", { name: "Add answers to draft", exact: true }).click();
      await page.screenshot({ path: info.outputPath("manual-refined.png") });
      const createdResponse = page.waitForResponse((res) => responseFor(res, "/api/issues"));
      await dialog.getByRole("button", { name: "Create Issue", exact: true }).click();
      const response = await createdResponse;
      expect(response.status()).toBe(201);
      const issue: { id: string } = await response.json();
      const saved = await api.requestJSON<{ title: string; description: string }>(`/api/issues/${issue.id}`);
      expect(saved.title).toBe(title);
      expect(saved.description).toContain(refined);
      expect(saved.description.match(/Additional details/g)).toHaveLength(1);
      for (const question of questions) expect(saved.description).toContain(question);
      expect(saved.description).toContain("Let the assignee decide");
      await expect(dialog).toBeHidden();
      await page.goto(`/${workspace.slug}/issues/${issue.id}`);
      await expect(page.locator('.ProseMirror.rich-text-editor[contenteditable="true"]').filter({ hasText: refined })).toBeVisible();
    } finally { await api.deleteFeatureWorkspace(workspace.id); }
  });

  for (const count of [0, 1]) {
    test(`handles ${count} dynamic clarification questions and undo`, async ({ page }) => {
      const { api, workspace } = await setup(page);
      try {
        const { dialog, editor } = await open(page, workspace.slug);
        const sentinel = count === 0 ? "E2E_ASSIST_ZERO" : "E2E_ASSIST_ONE";
        await refine(page, dialog, editor, sentinel);
        await expect(dialog.getByPlaceholder("Add a short answer...", { exact: true })).toHaveCount(count);
        if (!count) await expect(dialog.getByRole("status")).toHaveText("Refined, ready to create");
        await dialog.getByRole("button", { name: "Undo", exact: true }).click();
        await expect(editor).toContainText(sentinel);
        await expect(dialog.getByPlaceholder("Add a short answer...", { exact: true })).toHaveCount(0);
      } finally { await api.deleteFeatureWorkspace(workspace.id); }
    });
  }

  test("preserves edits during generation, supports cancellation and real provider failure", async ({ page }) => {
    const { api, workspace } = await setup(page);
    try {
      const { dialog, editor } = await open(page, workspace.slug);
      await editor.fill("Weekly reports E2E_ASSIST_DELAY");
      const done = page.waitForResponse((res) => responseFor(res, optimizePath));
      await dialog.getByRole("button", { name: /^(Refine description|Help me refine)$/ }).click();
      await editor.fill("Keep my later edit about monthly reports.");
      await done;
      await expect(dialog.getByRole("status")).toHaveText("Content changed. Refine again to use your latest edits.");
      await expect(editor).toHaveText("Keep my later edit about monthly reports.");
      await dialog.getByRole("button", { name: "Discard", exact: true }).click();
      await editor.fill("Cancel this E2E_ASSIST_DELAY");
      await dialog.getByRole("button", { name: /^(Refine description|Help me refine)$/ }).click();
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog.getByRole("button", { name: /^(Refine description|Help me refine)$/ })).toBeEnabled();
      await expect(editor).toHaveText("Cancel this E2E_ASSIST_DELAY");
      await editor.fill("Preserve this draft E2E_ASSIST_FAIL");
      await dialog.getByRole("button", { name: /^(Refine description|Help me refine)$/ }).click();
      await expect(dialog.getByRole("alert")).toContainText("Refinement failed.");
      await expect(editor).toHaveText("Preserve this draft E2E_ASSIST_FAIL");
      await editor.fill("Retry with complete requirements E2E_ASSIST_ZERO");
      await dialog.getByRole("button", { name: "Try again", exact: true }).click();
      await expect(editor).toHaveText(refined);
    } finally { await api.deleteFeatureWorkspace(workspace.id); }
  });

  test("creates the unchanged manual draft after a refinement failure", async ({ page }) => {
    const { api, workspace, suffix } = await setup(page);
    try {
      const { dialog, editor } = await open(page, workspace.slug);
      const title = `Preserved report ${suffix}`;
      const failedDraft = "Preserve my original report requirements E2E_ASSIST_FAIL";
      await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
      await editor.fill(failedDraft);
      const optimized = page.waitForResponse((res) => responseFor(res, optimizePath));
      await dialog.getByRole("button", { name: /^(Refine description|Help me refine)$/ }).click();
      const draftMarkdown: string = (await optimized).request().postDataJSON().text;
      expect(draftMarkdown.replaceAll("\\_", "_")).toBe(failedDraft);
      await expect(dialog.getByRole("alert")).toContainText("Refinement failed.");
      await expect(editor).toHaveText(failedDraft);
      const submit = dialog.getByRole("button", { name: "Create Issue", exact: true });
      await expect(submit).toBeEnabled();
      const created = page.waitForResponse((res) => responseFor(res, "/api/issues"));
      await submit.click();
      const response = await created;
      expect(response.status()).toBe(201);
      const issue: { id: string } = await response.json();
      expect(await api.requestJSON(`/api/issues/${issue.id}`)).toMatchObject({
        title, description: draftMarkdown,
      });
      await expect(dialog).toBeHidden();
      await page.goto(`/${workspace.slug}/issues/${issue.id}`);
      await expect(page.locator('.ProseMirror.rich-text-editor[contenteditable="true"]')
        .filter({ hasText: failedDraft })).toBeVisible();
    } finally { await api.deleteFeatureWorkspace(workspace.id); }
  });

  for (const mode of ["manual", "agent"] as const) {
    test(`${mode} keeps creation reachable at desktop and phone widths with long content`, async ({ page }, info) => {
      const { api, workspace } = await setup(page, mode);
      try {
        const { dialog, editor } = await open(page, workspace.slug, mode);
        await refine(page, dialog, editor, "E2E_ASSIST_TWO");
        await editor.fill("Weekly reporting requirements.\n".repeat(80));
        for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 667, height: 375 }]) {
          await page.setViewportSize(viewport);
          const submit = dialog.getByRole("button", { name: mode === "manual" ? "Create Issue" : "Send to agent", exact: true });
          await expect(submit).toBeInViewport({ ratio: 1 });
          await dialog.getByLabel(questions[0], { exact: true }).fill("Team leads");
          await expect(dialog.getByRole("button", { name: "Add answers to draft", exact: true })).toBeEnabled();
          await expect(submit).toBeInViewport({ ratio: 1 });
          const box = await dialog.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.width).toBeLessThanOrEqual(viewport.width);
          await expect.poll(async () => (await dialog.boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(viewport.height * 0.85 + 1);
          const footer = await submit.evaluate(button => {
            const footerBox = button.parentElement!.getBoundingClientRect();
            const dialogBox = button.closest('[role="dialog"]')!.getBoundingClientRect();
            return { top: footerBox.top, bottom: footerBox.bottom, dialogTop: dialogBox.top, dialogBottom: dialogBox.bottom };
          });
          expect(footer.top).toBeGreaterThanOrEqual(footer.dialogTop);
          expect(footer.bottom).toBeLessThanOrEqual(footer.dialogBottom + 1);
          await page.screenshot({ path: info.outputPath(`${mode}-${viewport.width}.png`) });
        }
      } finally { await api.deleteFeatureWorkspace(workspace.id); }
    });
  }

  test("agent creation queues the refined prompt through the real API without executing a daemon", async ({ page }) => {
    const { api, workspace, suffix } = await setup(page, "agent");
    try {
      const agent = await seedCreator(api, suffix);
      const { dialog, editor } = await open(page, workspace.slug, "agent");
      await selectCreator(page, dialog, agent.id);
      await refine(page, dialog, editor, "E2E_ASSIST_ONE");
      // Unanswered clarifications must never block task creation.
      const accepted = page.waitForResponse((res) => responseFor(res, "/api/issues/quick-create"));
      await dialog.getByRole("button", { name: "Send to agent", exact: true }).click();
      const response = await accepted;
      expect(response.status()).toBe(202);
      const task: { task_id: string } = await response.json();
      await expect(dialog).toBeHidden();
      expect(await queuedPrompt(task.task_id, agent.id)).toBe(refined);
    } finally { await api.deleteFeatureWorkspace(workspace.id); }
  });

  test("manual smart draft keeps the source intact and saves the reviewed fields once", async ({ page }, info) => {
    const { api, workspace, suffix } = await setup(page);
    try {
      const { dialog, editor } = await open(page, workspace.slug);
      const title = dialog.getByRole("textbox", { name: "Title", exact: true });
      const original = "Report request " + suffix;
      await title.fill(original);
      const before = await creationCounts(workspace.id);
      const review = await prepare(page, dialog, editor, "manual");
      const draft = review.getByRole("textbox", { name: "Draft title", exact: true });
      await expect(draft).toHaveValue(draftTitle);
      const editedTitle = "Reviewed report " + suffix;
      const editedDescription = "Summarize completed work for the team.";
      const editedCriterion = "List completed items once";
      await draft.fill(editedTitle);
      await review.getByRole("textbox", { name: "Draft description", exact: true }).fill(editedDescription);
      await review.getByRole("textbox", { name: "Criterion 1", exact: true }).fill(editedCriterion);
      await page.getByRole("button", { name: "Back to writing", exact: true }).click();
      await expect(editor).toHaveText(draftSource);
      await expect(title).toHaveText(original);
      await dialog.getByRole("button", { name: "Prepare draft", exact: true }).click();
      await expect(draft).toHaveValue(editedTitle);
      await expect(review.getByRole("textbox", { name: "Criterion 1" })).toHaveValue(editedCriterion);
      const submit = page.getByRole("dialog").getByRole("button", { name: "Create Issue", exact: true });
      for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 667, height: 375 }]) {
        await page.setViewportSize(viewport);
        await expect(submit).toBeInViewport({ ratio: 1 });
        await expect.poll(() => review.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: info.outputPath(`review-manual-${viewport.width}.png`), animations: "disabled" });
      }
      expect(await creationCounts(workspace.id)).toEqual(before);
      const created = page.waitForResponse(res => responseFor(res, "/api/issues"));
      await submit.click();
      const response = await created;
      expect(response.status()).toBe(201);
      const issue: { id: string } = await response.json();
      const saved = await api.requestJSON<{ title: string; description: string }>(`/api/issues/${issue.id}`);
      expect(saved.title).toBe(editedTitle);
      expect(saved.description).toContain(editedDescription);
      expect(saved.description.split(editedCriterion)).toHaveLength(2);
      expect(saved.description).not.toContain(draftCriterion);
      await expect(review).toBeHidden();
      expect(await creationCounts(workspace.id)).toEqual({ ...before, issues: before.issues + 1 });
    } finally { await api.deleteFeatureWorkspace(workspace.id); }
  });

  for (const takeOver of [false, true]) {
    test(`agent smart draft links evidence and ${takeOver ? "creates directly after takeover" : "queues only the confirmed request"}`, async ({ page }, info) => {
      const { api, workspace, suffix } = await setup(page, "agent");
      try {
        const agent = await seedCreator(api, suffix);
        const { dialog, editor } = await open(page, workspace.slug, "agent");
        await selectCreator(page, dialog, agent.id);
        const before = await creationCounts(workspace.id);
        const review = await prepare(page, dialog, editor, "agent");
        const source = review.getByRole("button", { name: "show completed tasks", exact: true });
        const criterion = review.getByRole("button", { name: draftCriterion, exact: true });
        await source.hover();
        await expect(criterion).toHaveAttribute("data-highlighted", "true");
        await page.screenshot({ path: info.outputPath("review-agent.png"), animations: "disabled" });
        await review.getByRole("button", { name: "Edit manually", exact: true }).click();
        const title = review.getByRole("textbox", { name: "Draft title", exact: true });
        await expect(title).toHaveValue(draftTitle);
        if (takeOver) {
          const editedTitle = "Team digest " + suffix;
          await title.fill(editedTitle);
          expect(await creationCounts(workspace.id)).toEqual(before);
          const created = page.waitForResponse(res => responseFor(res, "/api/issues"));
          await page.getByRole("dialog").getByRole("button", { name: "Create Issue", exact: true }).click();
          const response = await created;
          expect(response.status()).toBe(201);
          const issue: { id: string } = await response.json();
          const saved = await api.requestJSON<{ title: string; description: string }>(`/api/issues/${issue.id}`);
          expect(saved.title).toBe(editedTitle);
          expect(saved.description.split(draftCriterion)).toHaveLength(2);
          await expect(review).toBeHidden();
          expect(await creationCounts(workspace.id)).toEqual({ ...before, issues: before.issues + 1 });
        } else {
          await review.getByRole("button", { name: "Back to agent", exact: true }).click();
          await expect(criterion).toBeVisible();
          expect(await creationCounts(workspace.id)).toEqual(before);
          const accepted = page.waitForResponse(res => responseFor(res, "/api/issues/quick-create"));
          await page.getByRole("dialog").getByRole("button", { name: "Send to agent", exact: true }).click();
          const response = await accepted;
          expect(response.status()).toBe(202);
          const task: { task_id: string } = await response.json();
          await expect(review).toBeHidden();
          const prompt = await queuedPrompt(task.task_id, agent.id);
          expect(prompt).toContain(draftTitle);
          expect(prompt).toContain("Create a weekly report for the team.");
          expect(prompt.split(draftCriterion)).toHaveLength(2);
          expect(await creationCounts(workspace.id)).toEqual({ ...before, requests: before.requests + 1 });
        }
      } finally { await api.deleteFeatureWorkspace(workspace.id); }
    });
  }

  test("smart draft cancellation and model failure preserve ordinary manual creation", async ({ page }) => {
    const { api, workspace, suffix } = await setup(page);
    try {
      const { dialog, editor } = await open(page, workspace.slug);
      const title = "Fallback report " + suffix;
      await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
      const before = await creationCounts(workspace.id);
      const start = dialog.getByRole("button", { name: "Prepare draft", exact: true });
      const review = page.getByTestId("issue-draft-review");
      const back = page.getByRole("button", { name: "Back to writing", exact: true });
      const delayed = "Do not apply this E2E_ASSIST_DELAY";
      await editor.fill(delayed);
      const requested = page.waitForRequest(req => new URL(req.url()).pathname === preparePath && req.method() === "POST");
      await start.click();
      await requested;
      await review.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(review).toBeHidden();
      await expect(editor).toHaveText(delayed);
      const failed = "Keep the original E2E_ASSIST_FAIL";
      await editor.fill(failed);
      let original = "";
      for (const trigger of [start, review.getByRole("button", { name: "Try again", exact: true })]) {
        const prepared = page.waitForResponse(res => responseFor(res, preparePath));
        await trigger.click();
        const response = await prepared;
        const contentType = response.headers()["content-type"] ?? "";
        if (contentType.includes("text/event-stream")) {
          expect(response.status()).toBe(200);
        } else {
          expect(response.status()).toBe(502);
        }
        original = response.request().postDataJSON().text;
        expect(original.replaceAll("\\_", "_")).toBe(failed);
        await expect(review.getByRole("alert")).toBeVisible();
      }
      await back.click();
      await expect(editor).toHaveText(failed);
      expect(await creationCounts(workspace.id)).toEqual(before);
      const created = page.waitForResponse(res => responseFor(res, "/api/issues"));
      await dialog.getByRole("button", { name: "Create Issue", exact: true }).click();
      const response = await created;
      expect(response.status()).toBe(201);
      const issue: { id: string } = await response.json();
      expect(await api.requestJSON(`/api/issues/${issue.id}`)).toMatchObject({ title, description: original });
      expect(await creationCounts(workspace.id)).toEqual({ ...before, issues: before.issues + 1 });
    } finally { await api.deleteFeatureWorkspace(workspace.id); }
  });
});
