import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { expect, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import pg from "pg";
import { CollaborationIssueSchema, CollaborationOperationSchema, CollaborationStatusOptionsSchema,
  type CollaborationIssue, type CollaborationStatusAction } from "../../packages/core/collaboration";
import { PasswordUsernameTakenError, TestApiClient } from "../fixtures";
import { openNewCollaborationIssue } from "./sidebar-navigation";
import { selectCollaborationSource } from "./collaboration-editing";
import { selectCollaborationRecipient } from "./collaboration-offline-handoff";
import { refreshDirectedIssue } from "./collaboration-handoff-chain";
import { revealCollaborationDisclosure } from "./collaboration-disclosures";
import { gapWorkflowObservations, selectWorkflowStatus } from "./collaboration-human-workflow";
import type { BizActor } from "./collaboration-business-scenarios";

export const fourRoleTask = ".trellis/tasks/12-01-collaboration-four-role-acceptance";
export const fourRoles = ["product", "dev", "project", "test"] as const;
export type FourRole = typeof fourRoles[number];
export interface FourRoleActor extends BizActor { role: FourRole }
export type FourRoleActors = Record<FourRole, FourRoleActor>;
interface PrivateAccount { id: string; username: string; password: string; name: string }
interface PrivateAccounts { version: 1; api_url: string; accounts: Partial<Record<FourRole, PrivateAccount>> }
export interface RetainedIssue { key: string; id: string; title: string; url: string; expected_state: string }
export interface FourRoleManifest {
  version: 1; task: string; api_url: string; web_url: string;
  workspace: { id: string; slug: string };
  accounts: { role: FourRole; id: string; username: string; name: string }[];
  issues: RetainedIssue[];
  runs: { name: string; at: string; outcome: string; evidence: string }[];
}

export function fourRoleDirectory(): string {
  const directory = process.env.FOUR_ROLE_CONTEXT_DIR;
  if (!directory || !isAbsolute(directory)) throw new Error("FOUR_ROLE_CONTEXT_DIR must be an explicit absolute retained directory");
  return directory;
}

export function fourRoleEnvironment() {
  if (process.env.E2E_FOUR_ROLE_ACCEPTANCE !== "1" || process.env.E2E_PASSWORD_AUTH !== "1") {
    throw new Error("Four-role retained acceptance requires explicit password opt-in");
  }
  const api = process.env.COLLABORATION_E2E_API_URL;
  const web = process.env.PLAYWRIGHT_BASE_URL;
  const database = process.env.DATABASE_URL;
  for (const value of [api, web, database]) {
    if (!value || !["127.0.0.1", "localhost"].includes(new URL(value).hostname)) throw new Error("Explicit loopback task services are required");
  }
  expect(api).toBe(process.env.NEXT_PUBLIC_API_URL);
  const databaseName = new URL(database!).pathname.slice(1);
  expect(databaseName).toBe(process.env.TASK_DATABASE_NAME);
  expect(["", "multica", "postgres", "template0", "template1"]).not.toContain(databaseName);
  return { api: api!, web: web!, database: database!, databaseName };
}

function privateWrite(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function readFourRoleManifest(): FourRoleManifest {
  const manifest: FourRoleManifest = JSON.parse(readFileSync(join(fourRoleDirectory(), "manifest.json"), "utf8"));
  const env = fourRoleEnvironment();
  expect(manifest).toMatchObject({ version: 1, task: fourRoleTask, api_url: env.api, web_url: env.web });
  return manifest;
}

export function writeFourRoleManifest(manifest: FourRoleManifest) {
  privateWrite(join(fourRoleDirectory(), "manifest.json"), manifest);
}

async function actorFromCredentials(role: FourRole, record: PrivateAccount): Promise<FourRoleActor> {
  const env = fourRoleEnvironment();
  const client = new TestApiClient();
  const user = await client.loginPassword(record.username, record.password);
  expect(user.id).toBe(record.id);
  return { role, id: record.id, name: record.name, username: record.username, client,
    authenticateInstalled: (login) => login({ username: record.username, password: record.password, userId: record.id }),
    async authenticateWeb(page: Page) {
      const response = await page.request.post(`${env.api}/auth/login`, { data: { username: record.username, password: record.password } });
      expect(response.status()).toBe(200);
      expect((await response.json()).user.id).toBe(record.id);
      expect((await page.context().cookies(env.api)).some(cookie => cookie.name === "multica_auth" && cookie.httpOnly)).toBe(true);
    },
  };
}

/** Login only: native acceptance reuses these exact four accounts. */
export async function loadFourRoleActors(): Promise<FourRoleActors> {
  const env = fourRoleEnvironment();
  const saved: PrivateAccounts = JSON.parse(readFileSync(join(fourRoleDirectory(), "accounts.private.json"), "utf8"));
  expect(saved.api_url).toBe(env.api);
  const actors = {} as FourRoleActors;
  for (const role of fourRoles) {
    const account = saved.accounts[role];
    if (!account) throw new Error(`Retained account is missing: ${role}`);
    actors[role] = await actorFromCredentials(role, account);
  }
  return actors;
}

export async function prepareFourRoleActors(): Promise<FourRoleActors> {
  const env = fourRoleEnvironment();
  mkdirSync(fourRoleDirectory(), { recursive: true, mode: 0o700 });
  const configuration = await fetch(`${env.api}/api/config`);
  expect(configuration.status).toBe(200);
  expect(await configuration.json()).toMatchObject({ auth_mode: "password" });
  const database = new pg.Client({ connectionString: env.database });
  await database.connect();
  try { expect((await database.query<{ database: string }>("SELECT current_database() AS database")).rows[0]?.database).toBe(env.databaseName); }
  finally { await database.end(); }
  const path = join(fourRoleDirectory(), "accounts.private.json");
  const saved: PrivateAccounts = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { version: 1, api_url: env.api, accounts: {} };
  expect(saved.api_url).toBe(env.api);
  const names = { product: "产品 · 四角色验收", dev: "研发 · 四角色验收", project: "项目 · 四角色验收", test: "测试 · 四角色验收" };
  for (const role of fourRoles) {
    if (saved.accounts[role]) continue;
    const client = new TestApiClient();
    const baseUsername = `qa1201${role}`, password = `FourRole-${randomUUID()}!`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const username = attempt === 0 ? baseUsername : `${baseUsername}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      let registered;
      try {
        registered = await client.registerPassword(username, password, names[role]);
      } catch (error) {
        if (error instanceof PasswordUsernameTakenError && attempt < 2) continue;
        throw error;
      }
      saved.accounts[role] = { id: registered.id, username, password, name: names[role] };
      privateWrite(path, saved);
      break;
    }
    await client.requestJSON("/api/me/onboarding/complete", { method: "POST", body: {} });
  }
  const actors = await loadFourRoleActors();
  for (const actor of Object.values(actors)) {
    await actor.client.requestJSON("/api/me/onboarding/complete", { method: "POST", body: {} });
  }
  const manifestPath = join(fourRoleDirectory(), "manifest.json");
  const previous = existsSync(manifestPath) ? readFourRoleManifest() : null;
  const source = previous?.workspace ?? await actors.product.client.ensureWorkspace(
    "四角色协作验收",
    `four-role-acceptance-${randomUUID().replaceAll("-", "").slice(0, 12)}`,
  );
  actors.product.client.setWorkspaceId(source.id);
  actors.product.client.setWorkspaceSlug(source.slug);
  const memberships = await actors.project.client.getWorkspaces();
  if (!memberships.some(item => item.id === source.id)) {
    const invitation = await actors.product.client.requestJSON<{ code: string }>(`/api/workspaces/${source.id}/share-links`, {
      method: "POST", body: { role: "member", max_uses: 1, expires_in: 1 },
    });
    await actors.project.client.requestJSON("/api/share-links/join", { method: "POST", body: { code: invitation.code } });
  }
  expect((await actors.project.client.getWorkspaces()).map(item => item.id)).toContain(source.id);
  for (const role of ["dev", "test"] as const) expect((await actors[role].client.getWorkspaces()).map(item => item.id)).not.toContain(source.id);
  writeFourRoleManifest(previous ?? { version: 1, task: fourRoleTask, api_url: env.api, web_url: env.web,
    workspace: source, accounts: fourRoles.map(role => ({ role, id: actors[role].id, username: actors[role].username, name: actors[role].name })), issues: [], runs: [] });
  return actors;
}

export async function openFourRolePages(browser: Browser, actors: FourRoleActors, contexts: BrowserContext[], errors: string[]) {
  const pages = {} as Record<FourRole, Page>;
  for (const role of fourRoles) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    contexts.push(context);
    await context.addInitScript(() => { localStorage.setItem("multica-locale", "en"); localStorage.setItem("multica:chat:isOpen", "false"); });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(`${role}: ${error.message}`));
    await actors[role].authenticateWeb(page);
    pages[role] = page;
  }
  return pages;
}

export function retainFourRoleIssue(key: string, issue: Pick<CollaborationIssue, "id" | "title">, state: string): RetainedIssue {
  const manifest = readFourRoleManifest();
  const retained = { key, id: issue.id, title: issue.title, url: `${manifest.web_url}/account?view=participating&issue=${issue.id}`, expected_state: state };
  const index = manifest.issues.findIndex(item => item.id === issue.id);
  if (index === -1) manifest.issues.push(retained); else manifest.issues[index] = retained;
  writeFourRoleManifest(manifest);
  return retained;
}

export async function createFourRoleIssue(page: Page, key: string, title: string, recipient: FourRoleActor, file?: { name: string; body: string }) {
  const manifest = readFourRoleManifest();
  await page.goto(`${manifest.web_url}/account`);
  await openNewCollaborationIssue(page);
  const form = page.getByRole("dialog", { name: "New collaboration issue", exact: true });
  await selectCollaborationSource(form, manifest.workspace);
  await form.getByLabel("Title", { exact: true }).fill(title);
  await form.getByLabel("Description", { exact: true }).fill("【合成验收样例】订单CSV导出：包含订单号、金额和日期；保持顺序与合计正确。四岗位按交接、测试、返工、交付和产品验收推进。所有附件仅为模拟业务材料。");
  await selectCollaborationRecipient(page, form, recipient);
  if (file) await attachFourRoleFile(page, form, file);
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === "/api/collaboration/issues" && response.request().method() === "POST");
  await form.getByRole("button", { name: "Create collaboration issue", exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(201);
  const issue = CollaborationIssueSchema.parse(await response.json());
  expect(issue.human_delivery_version).toBe(1);
  expect(issue.handler.user_id).toBe(recipient.id);
  retainFourRoleIssue(key, issue, "created");
  const replay = await page.request.post(response.url(), {
    headers: response.request().headers(), data: response.request().postDataJSON(),
  });
  expect(replay.status()).toBe(201);
  expect(CollaborationIssueSchema.parse(await replay.json()).id).toBe(issue.id);
  return issue;
}

export async function attachFourRoleFile(page: Page, form: Locator, file: { name: string; body: string }, inputLabel = "Attach files") {
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === "/api/collaboration/attachments/drafts" && response.request().method() === "POST");
  await form.getByLabel(inputLabel, { exact: true }).setInputFiles({ name: file.name, mimeType: "text/plain", buffer: Buffer.from(file.body) });
  const response = await pending;
  expect(response.status()).toBe(201);
  const uploaded: { id: string } = await response.json();
  await expect(form.getByRole("checkbox", { name: `Include ${file.name}`, exact: true })).toBeChecked();
  return uploaded.id;
}

export async function resultForm(page: Page, issueId: string, result: string, basis: string, self = false) {
  const issue = await refreshDirectedIssue(page, issueId);
  const label = self ? "Record result and complete" : "Submit result";
  const trigger = page.getByRole("button", { name: label, exact: true }).or(page.getByRole("menuitem", { name: label, exact: true }));
  if (!await trigger.isVisible()) await revealCollaborationDisclosure(page, "More actions");
  const optionsPending = page.waitForResponse(response => new URL(response.url()).pathname === `/api/collaboration/issues/${issueId}/status-options`
    && new URL(response.url()).searchParams.get("action") === (self ? "complete" : "submit_acceptance"));
  await trigger.click();
  const response = await optionsPending;
  expect(response.status()).toBe(200);
  const options = CollaborationStatusOptionsSchema.parse(await response.json());
  const form = page.getByRole("form", { name: label, exact: true });
  if (self) {
    await form.getByLabel("Completion note", { exact: true }).fill(result);
  } else {
    await form.getByLabel("Result", { exact: true }).fill(result);
    await form.getByLabel("Basis", { exact: true }).fill(basis);
  }
  if (!self || options.options.length > 1) await selectWorkflowStatus(page, form, options.default_status, options.options);
  return { form, issue, label: self ? "Complete task" : label, options, endpoint: `/api/collaboration/issues/${issueId}/${self ? "lifecycle" : "acceptance-submissions"}` };
}

export async function submitFourRoleResult(page: Page, issueId: string, result: string, basis: string, file?: { name: string; body: string }, self = false) {
  const opened = await resultForm(page, issueId, result, basis, self);
  if (self && file) await opened.form.getByText("Add attachments (optional)", { exact: true }).click();
  const attachmentId = file ? await attachFourRoleFile(page, opened.form, file, self ? "Upload from computer" : "Attach files") : null;
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === opened.endpoint && response.request().method() === "POST");
  await opened.form.getByRole("button", { name: opened.label, exact: true }).click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const receipt = CollaborationOperationSchema.parse(await response.json());
  expect(receipt.code).toBe(self ? "completed" : "acceptance_submitted");
  expect(receipt.delivery_confirmation?.attachment_ids).toEqual(attachmentId ? [attachmentId] : []);
  await expect(opened.form).toHaveCount(0);
  return { receipt, attachmentId, input: response.request().postDataJSON(), requestId: response.request().headers()["idempotency-key"]! };
}

export async function fourRoleOptions(actor: FourRoleActor, issueId: string, action: CollaborationStatusAction) {
  return CollaborationStatusOptionsSchema.parse(await actor.client.requestJSON(`/api/collaboration/issues/${issueId}/status-options?action=${action}`));
}

export async function fourRoleWrite(actor: FourRoleActor, path: string, body: unknown, key: string = randomUUID(), method = "POST") {
  const { api } = fourRoleEnvironment();
  const response = await fetch(`${api}${path}`, { method, headers: { Authorization: `Bearer ${actor.client.getToken()!}`,
    "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as Record<string, unknown>, key };
}

export async function apiFourRoleSubmission(actor: FourRoleActor, issueId: string, note: string) {
  const issue = CollaborationIssueSchema.parse(await actor.client.requestJSON(`/api/collaboration/issues/${issueId}`));
  const options = await fourRoleOptions(actor, issueId, "submit_acceptance");
  const response = await fourRoleWrite(actor, `/api/collaboration/issues/${issueId}/acceptance-submissions`, {
    ...gapWorkflowObservations(issue), expected_status: options.default_status, status_options_version: options.status_options_version,
    note, basis: "合成业务验收样例：材料已记录，等待发起人核验。", attachment_ids: [],
  });
  expect(response.status).toBe(200);
  return CollaborationOperationSchema.parse(response.body);
}

export class FourRoleEvidence {
  readonly steps: { at: string; step: string; facts: unknown }[] = [];
  readonly facts: Record<string, unknown> = {};
  constructor(readonly name: string, readonly info: TestInfo) {}
  record(step: string, facts: unknown = {}) { this.steps.push({ at: new Date().toISOString(), step, facts }); }
  async shot(page: Page, label: string) {
    await page.screenshot({ path: this.info.outputPath(`${label}.png`), fullPage: true, animations: "disabled" });
  }
  async finish(outcome: "passed" | "failed", error?: unknown) {
    const evidencePath = this.info.outputPath(`${this.name}-evidence.json`);
    privateWrite(evidencePath, { name: this.name, outcome, ...this.facts, steps: this.steps,
      error: error instanceof Error ? error.message : error });
    const manifest = readFourRoleManifest();
    manifest.runs.push({ name: this.name, at: new Date().toISOString(), outcome, evidence: evidencePath });
    writeFourRoleManifest(manifest);
    await this.info.attach(this.name, { path: evidencePath, contentType: "application/json" });
  }
}

export async function assertFourRoleNoExecution(issueIds: string[]) {
  const env = fourRoleEnvironment();
  const database = new pg.Client({ connectionString: env.database });
  await database.connect();
  try {
    const counts = (await database.query<{ commands: string; runs: string; dispatches: string }>(`
      SELECT
        (SELECT count(*) FROM collaboration_command c JOIN collaboration_session s ON s.id=c.session_id WHERE s.issue_id=ANY($1::uuid[]))::text AS commands,
        (SELECT count(*) FROM collaboration_run r JOIN collaboration_session s ON s.id=r.session_id WHERE s.issue_id=ANY($1::uuid[]))::text AS runs,
        (SELECT count(*) FROM agent_task_queue WHERE issue_id=ANY($1::uuid[]))::text AS dispatches`, [issueIds])).rows[0];
    expect(counts).toEqual({ commands: "0", runs: "0", dispatches: "0" });
    return counts;
  } finally { await database.end(); }
}
