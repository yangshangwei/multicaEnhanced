import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { URL } from "node:url";
import { compileFunction } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
function compile(relativePath) {
  const source = fs.readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  return compileFunction(outputText, ["exports", "require", "process", "fetch"]);
}
const loadClient = compile("../fixtures.ts");
const loadRoles = compile("./collaboration-four-role-acceptance.ts");
const conflict = () => globalThis.Response.json({ code: "username_taken", error: "Username is already taken" }, { status: 409 });

function fixture(context, registrationReply = () => null) {
  const directory = fs.mkdtempSync(join(tmpdir(), "four-role-accounts-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = { E2E_FOUR_ROLE_ACCEPTANCE: "1", E2E_PASSWORD_AUTH: "1", FOUR_ROLE_CONTEXT_DIR: directory,
    COLLABORATION_E2E_API_URL: "http://localhost:18880", NEXT_PUBLIC_API_URL: "http://localhost:18880",
    PLAYWRIGHT_BASE_URL: "http://localhost:13800", DATABASE_URL: "postgres://localhost/four_role_unit", TASK_DATABASE_NAME: "four_role_unit" };
  const credentialsPath = join(directory, "accounts.private.json");
  const readCredentials = () => JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
  const registrations = [], logins = [];
  let workspace;
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init?.body ? JSON.parse(init.body) : null;
    if (path === "/api/config") return globalThis.Response.json({ auth_mode: "password" });
    if (path === "/auth/register") {
      registrations.push(body);
      const reply = registrationReply(body, registrations.length);
      if (reply instanceof Error) throw reply;
      if (reply) return reply;
      return globalThis.Response.json({ token: body.username, user: { id: body.username } }, { status: 201 });
    }
    if (path === "/auth/login") {
      logins.push(body);
      const saved = Object.values(readCredentials().accounts).find(account => account.username === body.username);
      assert.equal(body.password, saved.password);
      return globalThis.Response.json({ token: body.username, user: { id: saved.id } });
    }
    const username = init?.headers.Authorization?.slice("Bearer ".length);
    if (path === "/api/me/onboarding/complete") {
      assert(Object.values(readCredentials().accounts).some(account => account.username === username), "credentials must be saved before onboarding");
      return globalThis.Response.json({});
    }
    if (path === "/api/workspaces" && init?.method === "POST") {
      workspace = { id: "source", ...body };
      return globalThis.Response.json(workspace, { status: 201 });
    }
    if (path === "/api/workspaces") return globalThis.Response.json(
      workspace && /^qa1201(product|project)/.test(username) ? [workspace] : [],
    );
    assert.fail(`Unexpected request: ${path}`);
  };
  const pg = { Client: class { async connect() {} async end() {} async query() { return { rows: [{ database: env.TASK_DATABASE_NAME }] }; } } };
  const client = {};
  loadClient(client, name => { assert(["./env", "pg"].includes(name)); return name === "pg" ? pg : {}; }, { env }, fetch);
  const roles = {};
  loadRoles(roles, name => {
    if (name === "../fixtures") return client;
    if (name === "pg") return pg;
    if (name.startsWith("node:") || name === "@playwright/test") return require(name);
    assert(name.startsWith("./") || name === "../../packages/core/collaboration");
    return {};
  }, { env }, fetch);
  return { prepare: roles.prepareFourRoleActors, registrations, logins, readCredentials, credentialsPath,
    readManifest: () => JSON.parse(fs.readFileSync(join(directory, "manifest.json"), "utf8")) };
}

test("available default names are retained without registration retries", async context => {
  const f = fixture(context);
  await f.prepare();
  assert.deepEqual(f.registrations.map(account => account.username), ["qa1201product", "qa1201dev", "qa1201project", "qa1201test"]);
  assert.match(f.readManifest().workspace.slug, /^four-role-acceptance-[a-f0-9]{12}$/);
});

test("taken names get independent valid suffixes, are saved immediately and reused on rerun", async context => {
  const f = fixture(context, body => body.username.includes("_") ? null : conflict());
  const actors = await f.prepare();
  assert.equal(f.registrations.length, 8);
  const saved = f.readCredentials();
  for (const [role, actor] of Object.entries(actors)) {
    const attempts = f.registrations.filter(account => account.name === actor.name);
    assert.equal(attempts.length, 2);
    assert.match(actor.username, new RegExp(`^qa1201${role}_[a-f0-9]+$`));
    assert(actor.username.length <= 32);
    assert.equal(attempts[0].password, attempts[1].password);
    assert.deepEqual(saved.accounts[role], { ...attempts[1], id: actor.id });
    assert.equal(f.readManifest().accounts.find(account => account.role === role).username, actor.username);
  }
  assert.equal(new Set(Object.values(actors).map(actor => actor.username.split("_")[1])).size, 4);
  assert.equal(fs.statSync(f.credentialsPath).mode & 0o777, 0o600);
  await f.prepare();
  assert.equal(f.registrations.length, 8, "saved identities must bypass registration");
  assert.equal(f.logins.length, 8);
  assert.deepEqual(f.readCredentials(), saved);
});

test("repeated username conflicts stop after three attempts without saving an account", async context => {
  const f = fixture(context, conflict);
  await assert.rejects(f.prepare(), { message: "password registration failed: 409" });
  assert.equal(f.registrations.length, 3);
  assert.equal(new Set(f.registrations.map(account => account.username)).size, 3);
  assert(!fs.existsSync(f.credentialsPath));
});

test("other denials, malformed replies and redirects never change the username or retry", async context => {
  for (const reply of [
    globalThis.Response.json({ code: "other_conflict" }, { status: 409 }),
    globalThis.Response.json(null, { status: 409 }),
    new globalThis.Response("invalid JSON", { status: 409 }),
    ...[400, 403, 429, 503].map(status => globalThis.Response.json({ code: "username_taken" }, { status })),
    Object.defineProperty(conflict(), "redirected", { value: true }),
    globalThis.Response.json({ user: { id: "ambiguous" } }, { status: 201 }),
  ]) {
    const f = fixture(context, () => reply);
    await assert.rejects(f.prepare(), /password registration failed|unusable test session/);
    assert.equal(f.registrations.length, 1);
    assert(!fs.existsSync(f.credentialsPath));
  }
  const dropped = new TypeError("connection lost");
  const f = fixture(context, () => dropped);
  await assert.rejects(f.prepare(), error => error === dropped);
  assert.equal(f.registrations.length, 1);
});
