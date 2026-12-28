import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { commit, git, gitFixture, repository, scripts } from "./changelog-test-helpers.mjs";

const workflow = readFileSync(resolve(scripts, "../.github/workflows/release.yml"), "utf8");
// The workflow uses two-space job keys and scalar/inline-list needs. Parse that
// actual graph, so a helper test cannot hide a skipped upstream-only dependency.
const jobs = new Map();
for (const match of workflow.matchAll(/^ {2}([a-z][a-z0-9-]*):\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:|$(?![\s\S]))/gm)) jobs.set(match[1], match[2]);
const needs = (name) => (/^ {4}needs: (.+)$/m.exec(jobs.get(name) ?? "")?.[1] ?? "").replace(/[[\]]/g, "").split(/[,\s]+/).filter(Boolean);

test("release verification prepares its declared database before running required tests", () => {
  const body = jobs.get("verify");
  assert.match(body, /image: pgvector\/pgvector:pg17/);
  const database = /^ {10}POSTGRES_DB: (\S+)$/m.exec(body)?.[1];
  assert.equal(database, "multica_release_test");
  const databaseURL = /^ {6}DATABASE_URL: (\S+)$/m.exec(body)?.[1];
  assert.ok(databaseURL, "release verification requires an explicit DATABASE_URL");
  assert.equal(new URL(databaseURL).pathname, `/${database}`);
  assert.ok(body.includes(`pg_isready -U multica -d ${database}`));
  assert.match(body, /image: redis:7-alpine/);
  assert.match(body, /REDIS_TEST_URL: redis:\/\/localhost:6379\/1/);
  const identityCheck = body.indexOf("SELECT current_database()");
  const migration = body.indexOf("go -C server run ./cmd/migrate up");
  const tests = body.indexOf("bash scripts/test-go.sh --race", body.indexOf("- name: Run tests"));
  assert.ok(identityCheck > 0 && identityCheck < migration && migration < tests,
    "the selected database must be verified and migrated before Go tests");
  assert.match(body, /TASK_DATABASE_NAME: multica_release_test/);
});

test("backend CI runs the offline database and release regressions when their inputs change", () => {
  const ci = readFileSync(resolve(scripts, "../.github/workflows/ci.yml"), "utf8");
  const filters = / {12}backend:\n([\s\S]*?) {12}sqlc:/.exec(ci)?.[1] ?? "";
  for (const path of [".github/workflows/release.yml", "scripts/changelog-workflow.test.mjs", "scripts/changelog-test-helpers.mjs", "scripts/go-test-database-preconditions.test.mjs"]) {
    assert.ok(filters.includes(`'${path}'`), `${path} must trigger backend verification`);
  }
  const backend = /^ {2}backend-tests:\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:)/m.exec(ci)?.[1] ?? "";
  assert.match(backend, /actions\/setup-node@\S+[\s\S]*?node-version: 22/);
  assert.match(backend, /node --test scripts\/changelog-workflow\.test\.mjs scripts\/go-test-database-preconditions\.test\.mjs/);
});

test("CI and release initialize a fresh private history signing key before Go tests", (t) => {
  const ci = readFileSync(resolve(scripts, "../.github/workflows/ci.yml"), "utf8");
  const backend = /^ {2}backend-tests:\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:)/m.exec(ci)?.[1] ?? "";
  const directory = mkdtempSync(join(tmpdir(), "multica-ci-signing-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const keys = new Set();
  for (const [name, body] of [["ci", backend], ["release", jobs.get("verify")]]) {
    const setup = body.indexOf("- name: Initialize test-only signing key");
    const tests = body.indexOf("bash scripts/go-test-with-agent-cli-guard.sh");
    assert.ok(setup >= 0 && setup < tests, `${name}: initialize before any Go test process can cache the default key`);
    const step = body.slice(setup).split(/\n {6}- name:/, 1)[0];
    const run = /\n {8}run: \|\n([\s\S]*)/.exec(step)?.[1];
    assert.ok(run, `${name}: missing signing-key initializer`);
    for (let attempt = 0; attempt < 2; attempt++) {
      const envFile = join(directory, `${name}-${attempt}.env`);
      const result = spawnSync("bash", ["-e", "-c", run.replace(/^ {10}/gm, "")], {
        env: { ...process.env, GITHUB_ENV: envFile }, encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      const setting = readFileSync(envFile, "utf8");
      assert.match(setting, /^JWT_SECRET=[a-f0-9]{64}\n$/);
      const key = setting.slice("JWT_SECRET=".length).trimEnd();
      assert.equal(result.stdout, `::add-mask::${key}\n`, "register only the runner masking command before later step environment logging");
      assert.equal(result.stderr, "");
      assert.equal(keys.has(setting), false, "each test job needs its own generated key");
      keys.add(setting);
    }
  }
});

test("repository-wide serialization starts before discovery and never cancels an active release", () => {
  assert.match(workflow.split("\njobs:")[0], /concurrency:\n {2}group: changelog-release-\$\{\{ github.repository \}\}\n {2}cancel-in-progress: false/);
});

test("fork publication requires verified backend/frontend manifests but no upstream-only job", () => {
  const visited = new Set();
  function walk(name) {
    assert.ok(jobs.has(name), `missing job ${name}`);
    if (visited.has(name)) return;
    visited.add(name);
    for (const dependency of needs(name)) walk(dependency);
  }
  walk("publish-changelog");
  for (const job of ["verify", "changelog", "docker-backend-build", "docker-backend-merge", "docker-web-build", "docker-web-merge"]) assert.ok(visited.has(job), `${job} must gate publication`);
  for (const job of ["release", "desktop", "helm-chart"]) assert.equal(visited.has(job), false, `fork publication must not wait for skipped ${job}`);
  assert.doesNotMatch(jobs.get("publish-changelog"), /if:.*always\(|HOMEBREW|repository_owner == 'multica-ai'/);
  assert.match(jobs.get("publish-changelog"), /--verify "\$VERIFY_RESULT"/);
  assert.match(jobs.get("publish-changelog"), /--backend "\$BACKEND_RESULT"/);
  assert.match(jobs.get("publish-changelog"), /--web "\$WEB_RESULT"/);
});

test("an exact tag hold stops both version/latest manifests and dependent fork publication", () => {
  for (const name of ["docker-backend-merge", "docker-web-merge"]) {
    const body = jobs.get(name);
    assert.match(body, /^ {4}if: \$\{\{ vars\.RELEASE_HOLD_FOR_TAG != \(inputs\.tag \|\| github\.ref_name\) \}\}$/m);
    assert.match(body, /type=raw,value=latest/);
    assert.match(body, /docker buildx imagetools create/);
  }
  assert.ok(needs("publish-changelog").includes("docker-backend-merge"));
  assert.ok(needs("publish-changelog").includes("docker-web-merge"));
  assert.doesNotMatch(jobs.get("publish-changelog"), /^ {4}if:/m,
    "default success dependency semantics must keep publication skipped while either merge is held");
  for (const name of ["verify", "changelog", "docker-backend-build", "docker-web-build"]) {
    assert.doesNotMatch(jobs.get(name), /RELEASE_HOLD_FOR_TAG/,
      `${name} must still produce verification and immutable candidate artifacts during a hold`);
  }
});

test("rerunning changelog rechecks the pin and every consuming build without rerunning its verified ancestor", () => {
  const descendants = new Set(["changelog"]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const name of jobs.keys()) {
      if (!descendants.has(name) && needs(name).some(dependency => descendants.has(dependency))) {
        descendants.add(name);
        changed = true;
      }
    }
  }
  for (const name of ["docker-backend-build", "docker-web-build", "docker-backend-merge", "docker-web-merge", "publish-changelog"]) {
    assert.ok(descendants.has(name), `${name} must rerun from the pinned preparation job`);
  }
  assert.equal(descendants.has("verify"), false, "the already successful immutable verification is an ancestor, not a dependent");
  assert.match(jobs.get("changelog"), /Verify qualified changelog identity/);
});

test("qualified metadata pin is checked before consumers and survives clearing the publication hold", (t) => {
  const body = jobs.get("changelog");
  const prepare = body.indexOf("release-changelog.mjs prepare");
  const gate = body.indexOf("- name: Verify qualified changelog identity");
  const upload = body.indexOf("- name: Preserve exact generated build and publication artifacts");
  assert.ok(prepare >= 0 && prepare < gate && gate < upload);
  const step = body.slice(gate, upload);
  assert.match(step, /QUALIFIED_CHANGELOG_PIN: \$\{\{ vars\.RELEASE_QUALIFIED_CHANGELOG \}\}/);
  assert.match(step, /TAG_NAME: \$\{\{ needs\.verify\.outputs\.tag_name \}\}/);
  assert.doesNotMatch(step, /RELEASE_HOLD_FOR_TAG|continue-on-error|if:/);
  for (const name of ["docker-backend-build", "docker-web-build"]) assert.ok(needs(name).includes("changelog"));
  const run = /\n {8}run: \|\n([\s\S]*)/.exec(step)?.[1];
  assert.ok(run, "missing executable qualified-feed check");
  const directory = mkdtempSync(join(tmpdir(), "multica-qualified-feed-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, ".release-changelog"));
  const metadata = JSON.stringify({ schema_version: 1, version: "v0.9.1", feed_sha256: "a".repeat(64), markdown_sha256: "b".repeat(64) }) + "\n";
  const filename = join(directory, ".release-changelog/changelog-metadata.json");
  writeFileSync(filename, metadata);
  const pin = "v0.9.1:" + createHash("sha256").update(metadata).digest("hex");
  const execute = (value, tag = "v0.9.1") => spawnSync("bash", ["-e", "-c", run.replace(/^ {10}/gm, "")], {
    cwd: directory, env: { ...process.env, QUALIFIED_CHANGELOG_PIN: value, TAG_NAME: tag, RELEASE_HOLD_FOR_TAG: "" }, encoding: "utf8",
  });
  assert.equal(execute("").status, 0, "an unconfigured pin retains normal release behavior");
  assert.equal(execute(pin, "v0.9.2").status, 0, "a valid old pin must not block a different tag");
  const matched = execute(pin);
  assert.equal(matched.status, 0, matched.stderr);
  assert.match(matched.stdout, /matches the qualified offline package/);
  for (const invalid of ["v0.9.1", "v0.9.1:bad", "v0.9.1:" + "A".repeat(64), pin + "\n"]) {
    assert.notEqual(execute(invalid).status, 0, "malformed configured pins fail closed");
  }
  writeFileSync(filename, metadata.replace("a".repeat(64), "c".repeat(64)));
  const changed = execute(pin);
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /differs from the qualified offline package/);
  assert.equal(readFileSync(filename, "utf8"), metadata.replace("a".repeat(64), "c".repeat(64)), "verification must not regenerate or mutate metadata");
  rmSync(filename);
  assert.notEqual(execute(pin).status, 0, "a missing qualified metadata file cannot publish");
});

test("preparation reuses a complete draft triplet byte-for-byte after the wall clock changes", async (t) => {
  const { prepareRelease } = await import("./release-changelog.mjs");
  const fixture = gitFixture(t);
  const target = commit(fixture.cwd, "feat: qualify the exact offline package");
  git(fixture.cwd, "tag", "v1.0.0", target);
  const assetNames = ["changelog.json", "changelog.md", "changelog-metadata.json"];
  let releases = [];
  const assets = new Map();
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    assert.equal(request.method, "GET", "preparation must not mutate a draft");
    const asset = /\/releases\/assets\/(\d+)$/.exec(url.pathname);
    let value;
    if (url.pathname === `/repos/${repository}/releases`) value = Number(url.searchParams.get("page")) > 1 ? [] : releases;
    else if (url.pathname === `/repos/${repository}/git/ref/tags/v1.0.0`) value = { object: { type: "commit", sha: target } };
    else if (asset) value = assets.get(Number(asset[1]));
    else { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const context = { apiURL: `http://127.0.0.1:${server.address().port}`, token: "fixture-token" };
  const options = { repository, tag: "v1.0.0", seed: fixture.history, "first-base": fixture.base, "output-dir": join(fixture.cwd, "first") };
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-09-14T00:00:00Z") });
  await prepareRelease(options, context, fixture.cwd);
  const originals = assetNames.map(name => readFileSync(join(options["output-dir"], name)));
  originals.forEach((bytes, index) => assets.set(index + 1, bytes));
  releases = [{ id: 1, tag_name: "v1.0.0", target_commitish: target, draft: true, prerelease: false,
    assets: assetNames.map((name, index) => ({ id: index + 1, name })) }];
  t.mock.timers.setTime(Date.parse("2026-09-15T00:00:00Z"));
  const retry = { ...options, "output-dir": join(fixture.cwd, "retry") };
  await prepareRelease(retry, context, fixture.cwd);
  for (const [index, name] of assetNames.entries()) {
    assert.deepEqual(readFileSync(join(retry["output-dir"], name)), originals[index], `${name} must preserve qualified bytes`);
  }
  assert.equal(JSON.parse(originals[0]).generated_at, "2026-09-14T00:00:00.000Z");
});

test("one generated artifact reaches every consuming build before compilation", () => {
  assert.match(jobs.get("changelog") ?? "", /release-changelog\.mjs prepare/);
  assert.equal((workflow.match(/release-changelog\.mjs prepare/g) ?? []).length, 1);
  for (const name of ["docker-backend-build", "docker-web-build"]) {
    assert.ok(needs(name).includes("changelog"), `${name} must await feed generation`);
    const body = jobs.get(name);
    assert.match(body, /actions\/download-artifact@v4/);
    assert.match(body, /name: release-changelog/);
    assert.match(body, /cp .release-changelog\/changelog.json server\/internal\/changelog\/content\/changelog.json/);
    const copied = body.indexOf("cp .release-changelog/changelog.json");
    const build = body.indexOf("Build and push by digest");
    assert.ok(copied > 0 && copied < build);
    assert.doesNotMatch(body, /generate-changelog\.mjs|release-changelog\.mjs prepare/);
  }
  assert.match(jobs.get("release"), /if: github.repository_owner == 'multica-ai'/);
  assert.deepEqual(needs("release"), ["verify"]);
  assert.doesNotMatch(jobs.get("release"), /cp .release-changelog|--skip=validate/);
  assert.deepEqual(needs("desktop"), ["verify", "release"]);
});

test("shared image comparison gates both promotions and publishes only the checked digests", () => {
  const gate = jobs.get("qualified-images");
  assert.ok(gate, "missing shared image comparison gate");
  assert.deepEqual(needs("qualified-images"), ["verify", "changelog", "docker-backend-build", "docker-web-build"]);
  assert.match(gate, /^ {4}if: \$\{\{ vars\.RELEASE_HOLD_FOR_TAG != \(inputs\.tag \|\| github\.ref_name\) \}\}$/m);
  for (const setting of ["RELEASE_QUALIFIED_IMAGES", "RELEASE_QUALIFIED_IMAGES_ARTIFACT", "RELEASE_QUALIFIED_CHANGELOG"]) assert.ok(gate.includes(`vars.${setting}`));
  assert.match(gate, /node scripts\/release-images\.mjs gate/);
  assert.doesNotMatch(gate, /continue-on-error|always\(/);
  for (const kind of ["backend", "web"]) {
    const body = jobs.get(`docker-${kind}-merge`);
    assert.ok(needs(`docker-${kind}-merge`).includes("qualified-images"));
    assert.ok(body.includes(`needs.qualified-images.outputs.${kind}`));
    assert.doesNotMatch(body, /actions\/download-artifact|pattern: digests-|printf.*sha256/);
    assert.match(body, /"\$\{checked_refs\[@\]\}"/);
    assert.doesNotMatch(body, /always\(|continue-on-error/);
  }
  assert.ok(needs("publish-changelog").includes("qualified-images"));
  assert.doesNotMatch(jobs.get("publish-changelog"), /always\(|continue-on-error/);
  // GitHub's implicit success() on every downstream job must not be removed.
  for (const result of ["failure", "skipped", "cancelled"]) {
    const states = new Map([["qualified-images", result]]);
    const canRun = (name) => needs(name).every((dependency) => (states.get(dependency) ?? "success") === "success");
    for (const name of ["docker-backend-merge", "docker-web-merge", "publish-changelog"]) assert.equal(canRun(name), false, `${result}: ${name}`);
  }
});

test("qualified-image producer only uploads a checked single manifest from an immutable checkout", () => {
  const producer = readFileSync(resolve(scripts, "../.github/workflows/release-image-qualification.yml"), "utf8");
  assert.match(producer, /workflow_dispatch:/);
  assert.doesNotMatch(producer, /push:|packages: write|gh release upload|imagetools create/);
  assert.match(producer, /^ {2}contents: write$/m, "draft metadata requires the producer to have write-scoped contents access");
  assert.match(producer, /node scripts\/release-images\.mjs qualify/);
  assert.match(producer, /RELEASE_QUALIFIED_CHANGELOG: \$\{\{ vars\.RELEASE_QUALIFIED_CHANGELOG \}\}/);
  assert.match(producer, /path: .qualification\/qualified-images\.json/);
  assert.match(producer, /fetch-depth: 0/);
  assert.match(producer, /gh release download "\$TAG_NAME".*--pattern changelog-metadata\.json/);
});

test("native rehearsal carries exact temporary feed across fresh runners without publishing tags", () => {
  const rehearsal = readFileSync(resolve(scripts, "../.github/workflows/release-image-rehearsal.yml"), "utf8");
  assert.match(rehearsal, /workflow_dispatch:/);
  assert.match(rehearsal, /needs: baseline/);
  assert.equal((rehearsal.match(/platforms: linux\/amd64/g) ?? []).length, 2);
  assert.equal((rehearsal.match(/CHANGELOG_ARTIFACT_PATH=.rehearsal\/changelog.json/g) ?? []).length, 2);
  assert.match(rehearsal, /publish-changelog.mjs --input server\/internal\/changelog\/content\/changelog.json --destination .rehearsal\/changelog.json/);
  assert.match(rehearsal, /sha256sum --check .rehearsal\/changelog.sha256/);
  assert.match(rehearsal, /release-images.mjs compare/);
  assert.doesNotMatch(rehearsal, /release-changelog.mjs prepare|gh release|imagetools create|tags:|contents: write/);
  for (const name of ["docker-backend-build", "docker-web-build"]) {
    const body = jobs.get(name);
    assert.match(body, /SOURCE_DATE_EPOCH=\$\{\{ steps.source.outputs.epoch \}\}/);
    assert.match(body, /rewrite-timestamp=true/);
  }
  assert.match(jobs.get("docker-backend-build"), /DATE=\$\{\{ steps.source.outputs.date \}\}/);
  assert.match(jobs.get("docker-web-build"), /MULTICA_BUILD_COMMIT=\$\{\{ needs.verify.outputs.source_commit \}\}/);
});

function verificationStep(name, job = "verify") {
  const body = jobs.get(job);
  const start = body.indexOf(`      - name: ${name}\n`);
  assert.ok(start >= 0, `missing verification step ${name}`);
  const step = body.slice(start).split(/\n {6}- (?:name|uses):/, 1)[0];
  const run = /\n {8}run: \|\n([\s\S]*)/.exec(step)?.[1];
  assert.ok(run, `missing executable verification step ${name}`);
  return run.replace(/^ {10}/gm, "");
}

test("maintenance retry accepts only strict existing fork tags from main", () => {
  const run = verificationStep("Validate requested release tag");
  const execute = (tag, overrides = {}) => spawnSync("bash", ["-e", "-c", run], {
    env: { ...process.env, RELEASE_TAG: tag, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY_OWNER: "example", ...overrides },
    encoding: "utf8",
  });
  for (const tag of ["v0.0.0", "v1.0.2", "v1.0.2-rc.1"]) assert.equal(execute(tag).status, 0, tag);
  for (const tag of ["main", "v01.0.2", "v1.0.2-dirty", "v1.0.2-rc.01", "v1.0.2+build", "v1.0.2-", "v1.0.2-rc..1"]) assert.notEqual(execute(tag).status, 0, tag);
  assert.notEqual(execute("v1.0.2", { GITHUB_REF: "refs/heads/unreviewed" }).status, 0);
  assert.notEqual(execute("v1.0.2", { GITHUB_REPOSITORY_OWNER: "multica-ai" }).status, 0);
  assert.equal(execute("v1.0.2", { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/v1.0.2", GITHUB_REPOSITORY_OWNER: "multica-ai" }).status, 0);
});

function maintenanceFixture(t, change = "allowed") {
  const fixture = gitFixture(t);
  git(fixture.cwd, "tag", "-a", "v1.0.2", "-m", "Immutable release", fixture.base);
  const allowed = join(fixture.cwd, ".github/RELEASING.md");
  mkdirSync(join(fixture.cwd, ".github"));
  if (change === "rename") {
    git(fixture.cwd, "mv", "tracked.txt", ".github/RELEASING.md");
  } else {
    writeFileSync(allowed, "Reviewed release maintenance\n");
    git(fixture.cwd, "add", ".github/RELEASING.md");
    if (change === "product") {
      writeFileSync(join(fixture.cwd, "tracked.txt"), "Unreviewed product change\n");
      git(fixture.cwd, "add", "tracked.txt");
    }
  }
  git(fixture.cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Release maintenance");
  const maintenance = git(fixture.cwd, "rev-parse", "HEAD");
  git(fixture.cwd, "init", "--bare", "origin.git");
  git(fixture.cwd, "remote", "add", "origin", join(fixture.cwd, "origin.git"));
  git(fixture.cwd, "push", "origin", "main", "--tags");
  git(fixture.cwd, "fetch", "--no-tags", "origin", "main");
  git(fixture.cwd, "checkout", "--detach", "v1.0.2");
  const bin = join(fixture.cwd, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!${process.execPath}\nconst { appendFileSync } = require('node:fs');\nappendFileSync(process.env.CI_CALLS, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.stdout.write(process.env.CI_PAGES);\n`, { mode: 0o755 });
  const calls = join(fixture.cwd, "ci-calls.txt");
  writeFileSync(calls, "");
  const run = verificationStep("Validate immutable release source");
  const passed = { id: 123, head_sha: fixture.base, head_branch: "main", event: "push", status: "completed", conclusion: "success", head_repository: { full_name: repository } };
  return {
    ...fixture, maintenance, calls, passed,
    execute(overrides = {}, ci = passed) {
      const output = join(fixture.cwd, "release-output.env");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-e", "-c", run], {
        cwd: fixture.cwd,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", RELEASE_TAG: "v1.0.2", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: repository, MAINTENANCE_COMMIT: maintenance, GITHUB_OUTPUT: output, CI_CALLS: calls, CI_PAGES: JSON.stringify([{ workflow_runs: ci ? [ci] : [] }]), ...overrides },
        encoding: "utf8",
      });
      return { ...result, output: readFileSync(output, "utf8") };
    },
  };
}

test("maintenance retry binds its checkout, remote tag, reviewed changes and successful original CI", async (t) => {
  await t.test("reviewed maintenance retains the original full and short source stamps", (t) => {
    const fixture = maintenanceFixture(t);
    const result = fixture.execute();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Verified original source CI run 123/);
    assert.ok(result.output.includes(`source_commit=${fixture.base}\n`));
    assert.ok(result.output.includes(`source_short_sha=${fixture.base.slice(0, 7)}\n`));
    const [args] = readFileSync(fixture.calls, "utf8").trim().split("\n").map(JSON.parse);
    assert.deepEqual(args.slice(0, 3), ["api", "--paginate", "--slurp"]);
    assert.ok(args[3].includes(`/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&head_sha=${fixture.base}`));
    assert.equal(git(fixture.cwd, "rev-parse", "HEAD"), fixture.base);
    assert.equal(git(fixture.cwd, "rev-parse", "v1.0.2^{commit}"), fixture.base);
  });
  for (const change of ["product", "rename"]) await t.test(`${change} changes fail before any CI read or source output`, (t) => {
    const fixture = maintenanceFixture(t, change);
    const result = fixture.execute();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Maintenance changes product or undeclared inputs/);
    assert.equal(result.output, "");
    assert.equal(readFileSync(fixture.calls, "utf8"), "");
  });
  await t.test("missing or mismatched main CI cannot qualify an original source", (t) => {
    const fixture = maintenanceFixture(t);
    for (const ci of [null, { ...fixture.passed, head_sha: fixture.maintenance }, { ...fixture.passed, conclusion: "failure" }, { ...fixture.passed, event: "pull_request" }, { ...fixture.passed, head_repository: { full_name: "untrusted/fork" } }]) {
      const result = fixture.execute({}, ci);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Successful main CI for the original tagged source required/);
      assert.equal(result.output, "");
    }
  });
  await t.test("checkout and remote tag drift fail without producing source stamps", (t) => {
    const fixture = maintenanceFixture(t);
    git(fixture.cwd, "checkout", "--detach", fixture.maintenance);
    const checkout = fixture.execute();
    assert.notEqual(checkout.status, 0);
    assert.match(checkout.stderr, /Checkout differs from immutable release tag/);
    assert.equal(checkout.output, "");
    git(fixture.cwd, "checkout", "--detach", fixture.base);
    git(fixture.cwd, "push", "--force", "origin", `${fixture.maintenance}:refs/tags/v1.0.2`);
    const remote = fixture.execute();
    assert.notEqual(remote.status, 0);
    assert.match(remote.stderr, /Remote release tag differs from checkout/);
    assert.equal(remote.output, "");
  });
  await t.test("normal tag pushes retain original-source verification without maintenance CI lookup", (t) => {
    const fixture = maintenanceFixture(t);
    const result = fixture.execute({ GITHUB_EVENT_NAME: "push" }, null);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.output.includes(`source_commit=${fixture.base}\n`));
    assert.equal(readFileSync(fixture.calls, "utf8"), "");
  });
});

test("maintenance Node verification runs the complete suite then removes its separate checkout", (t) => {
  const run = verificationStep("Verify changelog generation, publication and release graph");
  for (const status of [0, 42]) {
    const directory = mkdtempSync(join(tmpdir(), "multica-maintenance-tests-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    mkdirSync(join(directory, "bin"));
    mkdirSync(join(directory, "node_modules"));
    mkdirSync(join(directory, "apps/desktop/node_modules"), { recursive: true });
    mkdirSync(join(directory, ".release-maintenance/apps/desktop"), { recursive: true });
    const marker = join(directory, "node-call.txt");
    writeFileSync(join(directory, "bin/node"), `#!/bin/sh\nprintf '%s\\n' "$PWD" "$*" > "$NODE_MARKER"\ntest -L node_modules || exit 44\ntest -L apps/desktop/node_modules || exit 45\nexit "$NODE_STATUS"\n`, { mode: 0o755 });
    const result = spawnSync("bash", ["-e", "-c", run], { cwd: directory, env: { ...process.env, PATH: `${join(directory, "bin")}:${process.env.PATH}`, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_WORKSPACE: directory, NODE_MARKER: marker, NODE_STATUS: String(status) }, encoding: "utf8" });
    assert.equal(result.status, status, result.stderr);
    const [cwd, args] = readFileSync(marker, "utf8").trim().split("\n");
    assert.equal(cwd, join(directory, ".release-maintenance"));
    assert.equal(args, "--test scripts/*changelog*.test.mjs scripts/release-images.test.mjs scripts/release-registry.test.mjs");
    assert.equal(spawnSync("test", ["-e", join(directory, ".release-maintenance")]).status, 1, "maintenance files must not reach subsequent Go tests");
  }
});

test("every release source checkout and image stamp uses the verified tag during maintenance", () => {
  assert.match(jobs.get("verify"), /ref: \$\{\{ env.RELEASE_SOURCE_REF \}\}/);
  for (const name of ["changelog", "release", "docker-backend-build", "docker-web-build", "qualified-images", "publish-changelog", "helm-chart", "desktop"]) {
    assert.match(jobs.get(name), /ref: \$\{\{ needs.verify.outputs.source_commit \}\}/, name);
    assert.doesNotMatch(jobs.get(name), /ref: \$\{\{ env.RELEASE_SOURCE_REF \}\}/, `${name} must not resolve the tag again after verification`);
  }
  for (const name of ["docker-backend-build", "docker-web-build"]) {
    const body = jobs.get(name);
    assert.doesNotMatch(body, /github.sha|GITHUB_SHA/);
    assert.match(body, /COMMIT=\$\{\{ needs.verify.outputs.source_commit \}\}/);
    assert.match(body, /org.opencontainers.image.revision=\$\{\{ needs.verify.outputs.source_commit \}\}/);
    assert.match(body, /org.opencontainers.image.version=\$\{\{ needs.verify.outputs.tag_name \}\}/);
  }
  assert.match(jobs.get("qualified-images"), /SOURCE_COMMIT: \$\{\{ needs.verify.outputs.source_commit \}\}/);
  assert.match(jobs.get("qualified-images"), /--commit "\$SOURCE_COMMIT"/);
  for (const name of ["docker-backend-merge", "docker-web-merge"]) assert.match(jobs.get(name), /type=raw,value=sha-\$\{\{ needs.verify.outputs.source_short_sha \}\}/);
  assert.match(jobs.get("verify"), /ALLOW_VULN_BYPASS_FOR_TAG != \(inputs.tag \|\| github.ref_name\)/);
  assert.doesNotMatch(workflow, /git tag |git push .*refs\/tags|^\s+continue-on-error:/m);
});

function recordedVerificationStep(name) {
  const body = jobs.get("verify");
  const start = body.indexOf(`      - name: ${name}\n`);
  assert.ok(start >= 0, `missing original verification step ${name}`);
  const step = body.slice(start).split(/\n {6}- (?:name|uses):/, 1)[0];
  const command = /^ {8}run: (.+)$/m.exec(step)?.[1];
  assert.ok(command && command !== "|", `expected scalar original command for ${name}`);
  const continued = /^ {8}continue-on-error: (.+)$/m.exec(step)?.[1];
  return { name, run: command, ...(continued === undefined ? {} : { "continue-on-error": continued === "true" ? true : continued === "false" ? false : continued }) };
}

function verifiedGoFixture(t, options = {}) {
  const fixture = gitFixture(t);
  mkdirSync(join(fixture.cwd, ".github/workflows"), { recursive: true });
  mkdirSync(join(fixture.cwd, "scripts"));
  // Treat the external YAML parser as a boundary: JSON is valid YAML, and the
  // recorded commands/continue-on-error fields still come from the real workflow.
  const steps = ["Run tests", "Scan Go vulnerabilities"].map(recordedVerificationStep);
  if (options.command !== undefined) steps[0].run = options.command;
  if (options.continueOnError !== undefined) steps[0]["continue-on-error"] = options.continueOnError;
  writeFileSync(join(fixture.cwd, ".github/workflows/release.yml"), JSON.stringify({ jobs: { verify: { steps } } }));
  cpSync(join(scripts, "changelog-lib.mjs"), join(fixture.cwd, "scripts/changelog-lib.mjs"));
  git(fixture.cwd, "add", ".github/workflows/release.yml", "scripts/changelog-lib.mjs");
  git(fixture.cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Tagged release");
  const source = git(fixture.cwd, "rev-parse", "HEAD");
  git(fixture.cwd, "tag", "-a", "v1.0.2", "-m", "Immutable release", source);
  if (options.change === "rename") git(fixture.cwd, "mv", "tracked.txt", ".github/RELEASING.md");
  else {
    writeFileSync(join(fixture.cwd, ".github/RELEASING.md"), "Release maintenance\n");
    git(fixture.cwd, "add", ".github/RELEASING.md");
    if (options.change === "product") {
      writeFileSync(join(fixture.cwd, "tracked.txt"), "Product changed\n");
      git(fixture.cwd, "add", "tracked.txt");
    }
  }
  git(fixture.cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Reviewed maintenance");
  const maintenance = git(fixture.cwd, "rev-parse", "HEAD");
  git(fixture.cwd, "init", "--bare", "origin.git");
  git(fixture.cwd, "remote", "add", "origin", join(fixture.cwd, "origin.git"));
  git(fixture.cwd, "push", "origin", "main", "--tags");
  git(fixture.cwd, "fetch", "--no-tags", "origin", "main");
  git(fixture.cwd, "checkout", "--detach", source);
  const yaml = join(fixture.cwd, "node_modules/yaml");
  mkdirSync(yaml, { recursive: true });
  writeFileSync(join(yaml, "package.json"), JSON.stringify({ name: "yaml", main: "index.cjs" }));
  writeFileSync(join(yaml, "index.cjs"), "exports.parse = JSON.parse;\n");
  const bin = join(fixture.cwd, "bin");
  const artifactSource = join(fixture.cwd, "original-artifact");
  mkdirSync(bin);
  mkdirSync(artifactSource);
  const boundary = join(fixture.cwd, "boundary.json");
  const downloadMarker = join(fixture.cwd, "download-dir.txt");
  writeFileSync(join(bin, "gh"), `#!${process.execPath}
const { cpSync, readFileSync, readdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.GH_BOUNDARY));
if (args[0] === 'api') {
  const path = args.at(-1);
  let value;
  if (path.endsWith('/actions/runs/77')) value = state.run;
  else if (path.endsWith('/actions/workflows/release.yml')) value = state.workflow;
  else if (path.includes('/jobs?')) value = [{ jobs: state.jobs }];
  else if (path.includes('/artifacts?')) value = [{ artifacts: state.artifacts }];
  else throw new Error('Unexpected API request');
  process.stdout.write(JSON.stringify(value));
} else if (args[0] === 'run' && args[1] === 'download') {
  const directory = args[args.indexOf('--dir') + 1];
  writeFileSync(process.env.DOWNLOAD_MARKER, directory);
  for (const name of readdirSync(process.env.ARTIFACT_SOURCE)) cpSync(join(process.env.ARTIFACT_SOURCE, name), join(directory, name));
} else throw new Error('Unexpected gh invocation');
`, { mode: 0o755 });
  const entry = { id: `fork:${repository}:v1.0.2`, version: "v1.0.2", title: "Multica v1.0.2", source: "fork", status: "published", commit: source, base_commit: fixture.base, published_at: "2026-12-28T12:00:00Z", sections: [] };
  const feed = Buffer.from(JSON.stringify({ schema_version: 1, generated_at: entry.published_at, releases: [entry] }) + "\n");
  const markdown = Buffer.from("# Multica v1.0.2\n");
  const sha = bytes => createHash("sha256").update(bytes).digest("hex");
  const metadata = { schema_version: 1, repository, version: entry.version, status: entry.status, commit: source, base_commit: fixture.base, published_at: entry.published_at, release_sha256: sha(JSON.stringify(entry)), feed_sha256: sha(feed), markdown_sha256: sha(markdown) };
  const originalFiles = { "changelog-metadata.json": Buffer.from(JSON.stringify(metadata) + "\n"), "changelog.json": feed, "changelog.md": markdown };
  const state = {
    run: { id: 77, repository: { full_name: repository }, head_repository: { full_name: repository }, workflow_id: 42, path: ".github/workflows/release.yml", event: "workflow_dispatch", head_branch: "main", head_sha: maintenance, status: "completed", conclusion: "success" },
    workflow: { id: 42 },
    jobs: [{ id: 55, name: "verify", run_id: 77, head_sha: maintenance, status: "completed", conclusion: "success", steps: [
      { name: "Run tests", status: "completed", conclusion: "success" },
      { name: "Scan Go vulnerabilities", status: "completed", conclusion: "success" },
      { name: "Record emergency vulnerability-scan bypass", status: "completed", conclusion: "skipped" },
    ] }],
    artifacts: [{ id: 66, name: "release-changelog", expired: false, workflow_run: { id: 77, head_sha: maintenance } }],
  };
  return {
    ...fixture, source, maintenance, metadata, originalFiles,
    execute({ mutate = () => {}, files = {}, pin, runID = "77", sourceCommit = source } = {}) {
      const data = structuredClone(state);
      mutate(data);
      writeFileSync(boundary, JSON.stringify(data));
      for (const name of readdirSync(artifactSource)) rmSync(join(artifactSource, name));
      const content = { ...originalFiles, ...files };
      for (const [name, bytes] of Object.entries(content)) if (bytes !== null) writeFileSync(join(artifactSource, name), bytes);
      rmSync(downloadMarker, { force: true });
      const output = join(fixture.cwd, "reuse-output.env");
      writeFileSync(output, "");
      const actualPin = pin === "updated" ? `v1.0.2:${sha(content["changelog-metadata.json"])}` : pin ?? `v1.0.2:${sha(originalFiles["changelog-metadata.json"])}`;
      const result = spawnSync("bash", ["-e", "-c", verificationStep("Validate prior original-source Go verification")], {
        cwd: fixture.cwd, encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", VERIFIED_RUN: runID, SOURCE_COMMIT: sourceCommit, GITHUB_REPOSITORY: repository, RELEASE_TAG: "v1.0.2", QUALIFIED_CHANGELOG_PIN: actualPin, GITHUB_OUTPUT: output, GH_BOUNDARY: boundary, ARTIFACT_SOURCE: artifactSource, DOWNLOAD_MARKER: downloadMarker },
      });
      if (existsSync(downloadMarker)) assert.equal(existsSync(readFileSync(downloadMarker, "utf8")), false, "downloaded original evidence must be removed on success and failure");
      return { ...result, output: readFileSync(output, "utf8") };
    },
  };
}

test("original-source Go reuse requires executed race/vulnerability evidence and the independently pinned triplet", async (t) => {
  await t.test("full original verification from approved maintenance is reusable", (t) => {
    const fixture = verifiedGoFixture(t);
    const result = fixture.execute();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, "reuse_go_tests=true\nverified_run=77\nverified_job=55\n");
    assert.match(result.stdout, new RegExp(fixture.source));
    const originalTag = fixture.execute({ mutate(data) {
      data.run.head_sha = fixture.source;
      data.run.event = "push";
      data.run.head_branch = "v1.0.2";
      data.jobs[0].head_sha = fixture.source;
      data.artifacts[0].workflow_run.head_sha = fixture.source;
    } });
    assert.equal(originalTag.status, 0, originalTag.stderr);
  });
  await t.test("invalid origin, workflow, source and job evidence emits no reuse output", (t) => {
    const fixture = verifiedGoFixture(t);
    const mutations = [
      data => { data.run.repository.full_name = "other/repository"; },
      data => { data.run.head_repository.full_name = "other/repository"; },
      data => { data.run.workflow_id = 99; },
      data => { data.run.path = ".github/workflows/untrusted.yml"; },
      data => { data.run.status = "in_progress"; },
      data => { data.run.conclusion = "failure"; },
      data => { data.run.event = "pull_request"; },
      data => { data.run.head_branch = "unreviewed"; },
      data => { data.run.head_sha = "a".repeat(40); },
      data => { data.jobs[0].conclusion = "failure"; },
      data => { data.jobs[0].run_id = 99; },
      data => { data.jobs[0].head_sha = fixture.source; },
      data => { data.jobs[0].steps = data.jobs[0].steps.filter(step => step.name !== "Run tests"); },
      data => { data.jobs[0].steps[0].conclusion = "skipped"; },
      data => { data.jobs[0].steps[1].conclusion = "skipped"; },
      data => { data.jobs[0].steps[2].conclusion = "success"; },
      data => { data.artifacts[0].expired = true; },
      data => { data.artifacts.push(structuredClone(data.artifacts[0])); },
      data => { data.artifacts[0].workflow_run.id = 99; },
      data => { data.artifacts[0].workflow_run.head_sha = fixture.source; },
    ];
    for (const mutate of mutations) {
      const result = fixture.execute({ mutate });
      assert.notEqual(result.status, 0, result.stdout);
      assert.equal(result.output, "");
    }
    for (const runID of ["", "0", "77;echo bad", "9007199254740992"]) assert.notEqual(fixture.execute({ runID }).status, 0);
    assert.notEqual(fixture.execute({ sourceCommit: fixture.maintenance }).status, 0);
  });
  await t.test("missing files, independent pin and altered content cannot authorize reuse", (t) => {
    const fixture = verifiedGoFixture(t);
    const attempts = [
      { pin: "" }, { pin: "v1.0.2:" + "a".repeat(64) },
      { files: { "unexpected.json": "{}" } }, { files: { "changelog.md": null } },
      { files: { "changelog.json": "{}" } }, { files: { "changelog.md": "altered" } },
      ...[{ version: "v1.0.1" }, { commit: fixture.maintenance }, { repository: "other/repository" }, { release_sha256: "a".repeat(64) }].map(change => ({ files: { "changelog-metadata.json": JSON.stringify({ ...fixture.metadata, ...change }) + "\n" }, pin: "updated" })),
    ];
    for (const attempt of attempts) {
      const result = fixture.execute(attempt);
      assert.notEqual(result.status, 0, result.stdout);
      assert.equal(result.output, "");
    }
  });
  for (const change of ["product", "rename"]) await t.test(`original ${change} changes cannot be reused as release maintenance`, (t) => {
    const fixture = verifiedGoFixture(t, { change });
    const result = fixture.execute();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Verified run changes product or undeclared release inputs/);
    assert.equal(result.output, "");
  });
  await t.test("a success-labelled step must still contain the real race test command", (t) => {
    for (const options of [{ command: "echo unchecked" }, { continueOnError: true }]) {
      const fixture = verifiedGoFixture(t, options);
      const result = fixture.execute();
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Original workflow does not require Run tests/);
      assert.equal(result.output, "");
    }
  });
});

test("Go reuse leaves the original full-test path and a fresh vulnerability scan mandatory", () => {
  const body = jobs.get("verify");
  assert.match(workflow, /verified_run:\n {8}description:[\s\S]*?type: string\n {8}default: ""/);
  assert.match(body, /if: github.event_name == 'workflow_dispatch' && inputs.verified_run != ''/);
  assert.match(body, /- name: Run tests\n {8}if: steps.verified_go.outputs.reuse_go_tests != 'true'\n {8}run: bash scripts\/test-go.sh --race/);
  assert.match(body, /if: \$\{\{ steps.verified_go.outputs.reuse_go_tests == 'true' \|\| vars.ALLOW_VULN_BYPASS_FOR_TAG != \(inputs.tag \|\| github.ref_name\) \}\}/);
  assert.match(body, /if: \$\{\{ steps.verified_go.outputs.reuse_go_tests != 'true' && vars.ALLOW_VULN_BYPASS_FOR_TAG == \(inputs.tag \|\| github.ref_name\) \}\}/);
  assert.ok(body.indexOf("Validate immutable release source") < body.indexOf("Validate prior original-source Go verification"), "source and successful main CI must be checked before reuse");
  for (const name of ["Verify Go test wrapper", "Verify database test preconditions", "Verify test database identity and run migrations"]) {
    const section = body.slice(body.indexOf(`- name: ${name}`)).split(/\n {6}- name:/, 1)[0];
    assert.doesNotMatch(section, /reuse_go_tests|if:/, `${name} must still execute`);
  }
});

function qualificationMaintenanceFixture(t, change = "allowed") {
  const fixture = gitFixture(t);
  mkdirSync(join(fixture.cwd, "scripts"));
  const script = marker => `import {writeFileSync} from 'node:fs';\nwriteFileSync(process.env.GATE_MARKER, '${marker}');\nprocess.exit(Number(process.env.GATE_STATUS));\n`;
  const original = script("original");
  const maintenanceHelper = script("maintenance");
  writeFileSync(join(fixture.cwd, "scripts/release-images.mjs"), original);
  git(fixture.cwd, "add", "scripts/release-images.mjs");
  git(fixture.cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Original image gate");
  const source = git(fixture.cwd, "rev-parse", "HEAD");
  git(fixture.cwd, "tag", "-a", "v1.0.2", "-m", "Immutable release", source);
  writeFileSync(join(fixture.cwd, "scripts/release-images.mjs"), maintenanceHelper);
  git(fixture.cwd, "add", "scripts/release-images.mjs");
  if (change === "product") {
    writeFileSync(join(fixture.cwd, "tracked.txt"), "Product changed\n");
    git(fixture.cwd, "add", "tracked.txt");
  }
  git(fixture.cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Image gate maintenance");
  const maintenance = git(fixture.cwd, "rev-parse", "HEAD");
  git(fixture.cwd, "init", "--bare", "origin.git");
  git(fixture.cwd, "remote", "add", "origin", join(fixture.cwd, "origin.git"));
  git(fixture.cwd, "push", "origin", "main", "--tags");
  git(fixture.cwd, "fetch", "--no-tags", "origin", "main");
  git(fixture.cwd, "checkout", "--detach", source);
  const checkout = join(fixture.cwd, ".release-maintenance");
  const marker = join(fixture.cwd, "gate-marker.txt");
  return {
    ...fixture, source, maintenance, original, checkout, marker,
    execute({ event = "workflow_dispatch", status = 0, tampered = false } = {}) {
      if (event === "workflow_dispatch") {
        mkdirSync(join(checkout, "scripts"), { recursive: true });
        writeFileSync(join(checkout, "scripts/release-images.mjs"), maintenanceHelper + (tampered ? "// Unexpected change\n" : ""));
      }
      const result = spawnSync("bash", ["-e", "-c", verificationStep("Compare both rebuilt images with accepted archive inputs", "qualified-images")], {
        cwd: fixture.cwd, encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GITHUB_EVENT_NAME: event, SOURCE_COMMIT: source, MAINTENANCE_COMMIT: maintenance, TAG_NAME: "v1.0.2", GITHUB_REPOSITORY: repository, GATE_MARKER: marker, GATE_STATUS: String(status) },
      });
      assert.equal(readFileSync(join(fixture.cwd, "scripts/release-images.mjs"), "utf8"), original, "original helper must be restored after maintenance gate execution");
      assert.equal(existsSync(checkout), false, "the maintenance checkout must be removed");
      assert.equal(git(fixture.cwd, "rev-parse", "HEAD"), source);
      return result;
    },
  };
}

test("qualified-image maintenance overlays only its verified helper and restores the original tag checkout", async (t) => {
  for (const status of [0, 42]) await t.test(`gate exit ${status} preserves original helper and cleanup`, (t) => {
    const fixture = qualificationMaintenanceFixture(t);
    const result = fixture.execute({ status });
    assert.equal(result.status, status, result.stderr);
    assert.equal(readFileSync(fixture.marker, "utf8"), "maintenance");
  });
  await t.test("automatic releases run the original helper without any maintenance overlay", (t) => {
    const fixture = qualificationMaintenanceFixture(t);
    const result = fixture.execute({ event: "push" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(fixture.marker, "utf8"), "original");
  });
  await t.test("product maintenance and altered helper bytes cannot reach the image gate", (t) => {
    for (const [change, tampered] of [["product", false], ["allowed", true]]) {
      const fixture = qualificationMaintenanceFixture(t, change);
      const result = fixture.execute({ tampered });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /maintenance changes product|helper differs from reviewed maintenance/);
      assert.equal(existsSync(fixture.marker), false);
    }
  });
});

test("all maintenance guards share only the eight declared release/test/archive paths", () => {
  const allowed = [
    ".github/workflows/release.yml", ".github/RELEASING.md", "scripts/changelog-workflow.test.mjs",
    "scripts/offline-changelog.test.mjs", "scripts/build-offline-upgrade.sh",
    ".github/workflows/release-image-qualification.yml", "scripts/release-images.mjs", "scripts/release-images.test.mjs",
  ].sort();
  for (const [job, name] of [["verify", "Validate immutable release source"], ["verify", "Validate prior original-source Go verification"], ["qualified-images", "Compare both rebuilt images with accepted archive inputs"]]) {
    const run = verificationStep(name, job);
    const set = /const allowed = new Set\(\[([\s\S]*?)\]\)/.exec(run)?.[1];
    assert.ok(set, name);
    const paths = [...set.matchAll(/'([^']+)'/g)].map(match => match[1]).sort();
    assert.deepEqual(paths, allowed, name);
    assert.match(run, /'diff', '--no-renames', '--name-only'/, name);
  }
  const gate = jobs.get("qualified-images");
  assert.match(gate, /ref: \$\{\{ needs.verify.outputs.source_commit \}\}\n {10}fetch-depth: 0/);
  assert.match(gate, /Checkout reviewed image qualification maintenance[\s\S]*?ref: \$\{\{ github.sha \}\}/);
});
