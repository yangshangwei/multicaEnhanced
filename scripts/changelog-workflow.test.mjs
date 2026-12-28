import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const tests = body.indexOf("bash scripts/test-go.sh --race");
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
  assert.doesNotMatch(producer, /push:|contents: write|packages: write|gh release upload|imagetools create/);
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

function verificationStep(name) {
  const body = jobs.get("verify");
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
  assert.doesNotMatch(workflow, /git tag |push.*refs\/tags|continue-on-error/);
});
