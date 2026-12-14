import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { inboxPath } from "@multica/core/paths";
import { legacyLaneMissing, loginLegacyOwner, openLegacySession, sql } from "./fixtures/lane-guards";

const execFileAsync = promisify(execFile);
test.use({ locale: "en-US", viewport: { width: 1440, height: 960 }, screenshot: "only-on-failure" });
test.setTimeout(180_000);
test.skip(legacyLaneMissing() !== null, legacyLaneMissing() ?? "");
test.skip(!process.env.TASK_DATABASE_NAME?.startsWith("diagnostics_browser_"), "Requires the explicitly allocated diagnostics browser environment");

// Synthetic CLI → real adapter → real daemon HTTP client → API transaction →
// source-authorized read → production Web. Adapter matrices remain in Go.
test("failed quick create retains its run snapshot across model edits and reload", async ({ page, baseURL }, info) => {
  page.setDefaultTimeout(15_000);
  if (!process.env.TASK_DATABASE_NAME?.startsWith("diagnostics_browser_")) throw new Error("Requires the explicitly owned diagnostics browser database");
  const f = await loginLegacyOwner("failure-diagnostics", "Failure diagnostics verifier");
  try {
    const runtime = await f.api.seedProjectRuntime();
    const agent = await f.api.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: {
      name: "Synthetic diagnostic agent", runtime_id: runtime.id, permission_mode: "private",
    } });
    await f.api.requestJSON(`/api/agents/${agent.id}`, { method: "PUT", body: { autonomy_level: "contributor" } });
    const queued = await f.api.requestJSON<{ task_id: string }>("/api/issues/quick-create", { method: "POST", body: {
      agent_id: agent.id, prompt: "Preserve this synthetic failure input.",
    } });
    // The fixture owns this queue row; no installed daemon or account is used.
    await sql("UPDATE agent_task_queue SET status='running', runtime_id=$2, started_at=now() WHERE id=$1", [queued.task_id, runtime.id]);
    await openLegacySession(page, baseURL!, f.token);
    const inboxDestination = inboxPath({ source: "workspace", workspaceId: f.workspace.id });
    await page.goto(inboxDestination, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(new RegExp(`[?&]source=workspace(?:&|$)`));
    const workspaceTab = page.getByRole("tab", { name: /^Workspace/ });
    await expect(workspaceTab).toBeEnabled();
    await expect(workspaceTab).toHaveAttribute("aria-selected", "true");
    const reporter = await execFileAsync("bash", ["scripts/go-test-with-agent-cli-guard.sh", "--", "go", "-C", "server", "test", "./internal/daemon", "-run", "^TestFailureDiagnosticBrowserReporter$", "-count=1", "-v"], {
      env: { ...process.env, MULTICA_DIAGNOSTIC_BROWSER_REPORTER: "1", DIAGNOSTIC_REPORTER_TOKEN: f.token, DIAGNOSTIC_REPORTER_TASK: queued.task_id },
      timeout: 120_000, maxBuffer: 1024 * 1024,
    });
    expect(reporter.stdout).toContain("--- PASS: TestFailureDiagnosticBrowserReporter");
    const path = `/api/tasks/${queued.task_id}/failure-diagnostic`;
    const first = await f.api.requestJSON<{ diagnostic: { reason: string; resolved_model: string }; task: { id: string }; status: string }>(path);
    expect(first).toMatchObject({ status: "failed", task: { id: queued.task_id }, diagnostic: {
      reason: "agent_error.missing_config", resolved_model: "synthetic-provider/model-at-failure", evidence_source: "configuration_probe",
    } });
    await f.api.requestJSON(`/api/agents/${agent.id}`, { method: "PUT", body: { model: "different/model-after-failure" } });
    expect((await f.api.requestJSON<typeof first>(path)).diagnostic).toEqual(first.diagnostic);
    const inbox = await f.api.requestJSON<{ id: string; type: string; title: string; details?: { task_id?: string } }[]>("/api/inbox");
    const notice = inbox.find(item => item.type === "quick_create_failed" && item.details?.task_id === queued.task_id);
    expect(notice).toBeDefined();
    // The already-open inbox receives its invalidation over the real WS.
    await page.getByText("Preserve this synthetic failure input.", { exact: true }).first().click();
    const agentRead = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === `/api/agents/${agent.id}`);
    await page.getByRole("button", { name: "Diagnostic details", exact: true }).click();
    const details = page.getByTestId("failure-diagnostic");
    await expect(page.getByText("The model provider is not configured", { exact: true }).last()).toBeVisible();
    await expect(details).toContainText("synthetic-provider/model-at-failure");
    await expect(details).not.toContainText("different/model-after-failure");
    const agentResponse = await agentRead;
    expect({ status: agentResponse.status(), workspace: agentResponse.request().headers()["x-workspace-id"] }).toEqual({ status: 200, workspace: f.workspace.id });
    await expect(details.getByRole("button", { name: "Open agent details", exact: true })).toBeVisible();
    await expect(page.getByText("Preserve this synthetic failure input.", { exact: true }).last()).toBeVisible();
    await page.screenshot({ path: info.outputPath("diagnostic-details.png"), animations: "disabled" });
    await page.reload({ waitUntil: "domcontentloaded" });
    const expand = page.getByRole("button", { name: "Diagnostic details", exact: true });
    if (!await expand.isVisible()) await page.getByText("Preserve this synthetic failure input.", { exact: true }).first().click();
    await expand.click();
    await expect(details).toContainText("synthetic-provider/model-at-failure");
    await details.getByRole("button", { name: "View execution record", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const renderer = process.env.DIAGNOSTIC_DESKTOP_RENDERER;
    if (!renderer) throw new Error("Requires the owned built Desktop renderer");
    const profile = await mkdtemp(join(tmpdir(), "multica-diagnostic-desktop-"));
    await f.api.requestJSON("/api/me", { method: "PATCH", body: { language: "zh-Hans" } });
    const desktop = await electron.launch({
      executablePath: resolve("apps/desktop/node_modules/electron/dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : process.platform === "win32" ? "electron.exe" : "electron"),
      args: [resolve("e2e/fixtures/changelog-electron.cjs")],
      env: { ...process.env, CHANGELOG_ELECTRON_PROFILE: profile, CHANGELOG_E2E_API_URL: process.env.NEXT_PUBLIC_API_URL!, CHANGELOG_ELECTRON_RENDERER_URL: renderer, CHANGELOG_ELECTRON_SYSTEM_LOCALE: "zh-CN" },
    });
    try {
      const native = await desktop.firstWindow();
      native.setDefaultTimeout(15_000);
      await native.addInitScript(token => {
        localStorage.setItem("multica_token", token);
        localStorage.setItem("multica-locale", "zh-Hans");
        localStorage.setItem("multica:chat:isOpen", "false");
      }, f.token);
      await native.reload();
      await native.getByRole("link", { name: "收件箱", exact: true }).first().click();
      await native.getByText("Preserve this synthetic failure input.", { exact: true }).first().click();
      await native.getByRole("button", { name: "诊断详情", exact: true }).click();
      const nativeDetails = native.getByTestId("failure-diagnostic");
      await expect(nativeDetails).toContainText("synthetic-provider/model-at-failure");
      await expect(nativeDetails).not.toContainText("different/model-after-failure");
      await native.screenshot({ path: info.outputPath("desktop-diagnostic-details-zh.png"), animations: "disabled" });
      expect(await desktop.evaluate(() => (globalThis as unknown as { changelogAcceptance: { daemonStarts: number } }).changelogAcceptance.daemonStarts)).toBe(0);
    } finally {
      await desktop.close();
      await rm(profile, { recursive: true, force: true });
    }
  } finally {
    await f.api.deleteFeatureWorkspace(f.workspace.id);
  }
});

test("Claude authentication failure appears in chat and revoked ownership removes the diagnostic", async ({ page, baseURL }) => {
  page.setDefaultTimeout(15_000);
  if (!process.env.TASK_DATABASE_NAME?.startsWith("diagnostics_browser_")) throw new Error("Requires the owned diagnostics browser database");
  const f = await loginLegacyOwner("claude-diagnostic", "Claude diagnostic verifier");
  try {
    const runtime = await f.api.seedProjectRuntime();
    const agent = await f.api.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: { name: "Synthetic Claude", runtime_id: runtime.id, permission_mode: "private" } });
    const session = await f.api.requestJSON<{ id: string }>("/api/chat/sessions", { method: "POST", body: { agent_id: agent.id, title: "Synthetic authentication failure" } });
    const task = await f.api.requestJSON<{ task_id: string }>(`/api/chat/sessions/${session.id}/messages`, { method: "POST", body: { content: "Synthetic authentication check" } });
    await sql("UPDATE agent_task_queue SET status='running', runtime_id=$2, started_at=now() WHERE id=$1", [task.task_id, runtime.id]);
    const reporter = await execFileAsync("bash", ["scripts/go-test-with-agent-cli-guard.sh", "--", "go", "-C", "server", "test", "./internal/daemon", "-run", "^TestFailureDiagnosticBrowserReporter$", "-count=1", "-v"], {
      env: { ...process.env, MULTICA_DIAGNOSTIC_BROWSER_REPORTER: "1", DIAGNOSTIC_REPORTER_KIND: "claude", DIAGNOSTIC_REPORTER_TOKEN: f.token, DIAGNOSTIC_REPORTER_TASK: task.task_id }, timeout: 120_000, maxBuffer: 1024 * 1024,
    });
    expect(reporter.stdout).toContain("--- PASS: TestFailureDiagnosticBrowserReporter");
    await openLegacySession(page, baseURL!, f.token);
    await page.goto(`/${f.slug}/chat?session=${session.id}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("The runtime needs authentication or access", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Diagnostic details", exact: true }).click();
    const details = page.getByTestId("failure-diagnostic");
    await expect(details).toContainText("synthetic-claude-model");
    // Source ownership changes in this task-owned fixture. Copy must recheck
    // server authority and erase the previously rendered diagnostic.
    const other = await loginLegacyOwner("diagnostic-revoked", "Synthetic new source owner");
    try {
      await sql("UPDATE chat_session SET creator_id=$2 WHERE id=$1", [session.id, other.userId]);
    } finally {
      await other.api.deleteFeatureWorkspace(other.workspace.id);
    }
    await details.getByRole("button", { name: "Copy diagnostic information", exact: true }).click();
    await expect(details.getByRole("alert")).toContainText("You no longer have access");
    await expect(details).not.toContainText("synthetic-claude-model");
    await expect(details.getByRole("button", { name: "Copy diagnostic information", exact: true })).toHaveCount(0);
  } finally {
    await f.api.deleteFeatureWorkspace(f.workspace.id);
  }
});

test("Codex internal retry success stays successful and final failure uses the final evidence", async ({ page, baseURL }) => {
  page.setDefaultTimeout(15_000);
  if (!process.env.TASK_DATABASE_NAME?.startsWith("diagnostics_browser_")) throw new Error("Requires the owned diagnostics browser database");
  const f = await loginLegacyOwner("codex-diagnostic", "Codex diagnostic verifier");
  try {
    const runtime = await f.api.seedProjectRuntime();
    const agent = await f.api.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: { name: "Synthetic Codex", runtime_id: runtime.id, permission_mode: "private" } });
    for (const succeeds of [true, false]) {
      const session = await f.api.requestJSON<{ id: string }>("/api/chat/sessions", { method: "POST", body: { agent_id: agent.id, title: "Synthetic Codex retry" } });
      const task = await f.api.requestJSON<{ task_id: string }>(`/api/chat/sessions/${session.id}/messages`, { method: "POST", body: { content: "Synthetic retry check" } });
      await sql("UPDATE agent_task_queue SET status='running', runtime_id=$2, started_at=now() WHERE id=$1", [task.task_id, runtime.id]);
      const reporter = await execFileAsync("bash", ["scripts/go-test-with-agent-cli-guard.sh", "--", "go", "-C", "server", "test", "./internal/daemon", "-run", "^TestFailureDiagnosticBrowserReporter$", "-count=1", "-v"], {
        env: { ...process.env, MULTICA_DIAGNOSTIC_BROWSER_REPORTER: "1", DIAGNOSTIC_REPORTER_KIND: succeeds ? "codex-success" : "codex-failed", DIAGNOSTIC_REPORTER_TOKEN: f.token, DIAGNOSTIC_REPORTER_TASK: task.task_id }, timeout: 120_000, maxBuffer: 1024 * 1024,
      });
      expect(reporter.stdout).toContain("--- PASS: TestFailureDiagnosticBrowserReporter");
      const result = await f.api.requestJSON<{ status: string; diagnostic: { reason: string; raw_message: string } | null }>(`/api/tasks/${task.task_id}/failure-diagnostic`);
      expect(result.status).toBe(succeeds ? "completed" : "failed");
      if (succeeds) expect(result.diagnostic).toBeNull();
      else expect(result.diagnostic).toMatchObject({ reason: "agent_error.model_not_found_or_unavailable", raw_message: "Model not found: synthetic-codex-model" });
      await openLegacySession(page, baseURL!, f.token);
      await page.goto(`/${f.slug}/chat?session=${session.id}`, { waitUntil: "domcontentloaded" });
      if (succeeds) {
        await expect(page.getByTestId("virtuoso-item-list").getByText("Synthetic retry recovered", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Diagnostic details", exact: true })).toHaveCount(0);
      } else {
        await expect(page.getByText("The model is unavailable", { exact: true }).first()).toBeVisible();
      }
    }
  } finally { await f.api.deleteFeatureWorkspace(f.workspace.id); }
});

test("generic adapter and CLI-completed business failure preserve distinct inbox outcomes", async ({ page, baseURL }) => {
  page.setDefaultTimeout(15_000);
  if (!process.env.TASK_DATABASE_NAME?.startsWith("diagnostics_browser_")) throw new Error("Requires the owned diagnostics browser database");
  const f = await loginLegacyOwner("base-diagnostic", "Base diagnostic verifier");
  try {
    const runtime = await f.api.seedProjectRuntime();
    const agent = await f.api.requestJSON<{ id: string }>("/api/agents", { method: "POST", body: { name: "Synthetic generic runtime", runtime_id: runtime.id, permission_mode: "private" } });
    await f.api.requestJSON(`/api/agents/${agent.id}`, { method: "PUT", body: { autonomy_level: "contributor" } });
    for (const kind of ["codebuddy", "codex-success"]) {
      const prompt = `Preserve ${kind} original input`;
      const task = await f.api.requestJSON<{ task_id: string }>("/api/issues/quick-create", { method: "POST", body: { agent_id: agent.id, prompt } });
      await sql("UPDATE agent_task_queue SET status='running', runtime_id=$2, started_at=now() WHERE id=$1", [task.task_id, runtime.id]);
      const reporter = await execFileAsync("bash", ["scripts/go-test-with-agent-cli-guard.sh", "--", "go", "-C", "server", "test", "./internal/daemon", "-run", "^TestFailureDiagnosticBrowserReporter$", "-count=1", "-v"], {
        env: { ...process.env, MULTICA_DIAGNOSTIC_BROWSER_REPORTER: "1", DIAGNOSTIC_REPORTER_KIND: kind, DIAGNOSTIC_REPORTER_TOKEN: f.token, DIAGNOSTIC_REPORTER_TASK: task.task_id }, timeout: 120_000, maxBuffer: 1024 * 1024,
      });
      expect(reporter.stdout).toContain("--- PASS: TestFailureDiagnosticBrowserReporter");
      const result = await f.api.requestJSON<{ status: string; diagnostic: unknown }>(`/api/tasks/${task.task_id}/failure-diagnostic`);
      if (kind === "codex-success") expect(result).toMatchObject({ status: "completed", diagnostic: null });
      else expect(result).toMatchObject({ status: "failed", diagnostic: { reason: "agent_error.unknown", runtime_tool: "codebuddy" } });
      const inbox = await f.api.requestJSON<{ type: string; body: string; details?: { task_id?: string } }[]>("/api/inbox");
      const notice = inbox.find(item => item.details?.task_id === task.task_id);
      expect(notice?.type).toBe("quick_create_failed");
      await openLegacySession(page, baseURL!, f.token);
      await page.goto(inboxPath({ source: "workspace", workspaceId: f.workspace.id }), { waitUntil: "domcontentloaded" });
      await page.getByText(prompt, { exact: true }).first().click();
      await expect(page.getByText(notice!.body, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Diagnostic details", exact: true }).click();
      if (kind === "codex-success") await expect(page.getByTestId("failure-diagnostic")).toContainText("No diagnostic snapshot was saved");
      else await expect(page.getByTestId("failure-diagnostic")).toContainText("runtime_tool: codebuddy");
    }
  } finally { await f.api.deleteFeatureWorkspace(f.workspace.id); }
});
