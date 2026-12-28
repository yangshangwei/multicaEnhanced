import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { scratch, scripts, seed, git, gitFixture } from "./changelog-test-helpers.mjs";
import { installImageBoundary, registerImage } from "./release-image-test-helpers.mjs";
import { createHash } from "node:crypto";
import test from "node:test";
import { normalizeImageConfig, compareImages, validateQualification, validateImageRef, resolvePlatformManifest, validateDetachedProvenance, validateArtifactOrigin } from "./release-images.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const repository = "yangshangwei/multicaEnhanced";
const commit = "a".repeat(40);
const ref = (kind, digit = "b") => `ghcr.io/yangshangwei/multica-${kind}@sha256:${digit.repeat(64)}`;
function image(kind = "backend") {
  return { ref: ref(kind), platform: "linux/amd64", feed_sha256: sha("feed"), version: "v0.9.2", commit,
    config: { created: "before", architecture: "amd64", os: "linux", config: { Env: ["A=1"], Labels: { "org.opencontainers.image.created": "before", "org.opencontainers.image.revision": commit }, Cmd: ["server"] },
      rootfs: { type: "layers", diff_ids: [`sha256:${"c".repeat(64)}`] }, history: [{ created: "before", created_by: "COPY app", empty_layer: false }] } };
}
const qualification = () => ({ schema_version: 1, repository, tag: "v0.9.2", commit, changelog_metadata_sha256: sha("metadata"), images: { backend: ref("backend"), web: ref("web") } });

test("only exact non-runtime creation metadata is normalized", () => {
  const before = image(); const after = structuredClone(before);
  after.ref = ref("backend", "d"); after.config.created = "after";
  after.config.config.Labels["org.opencontainers.image.created"] = "after";
  after.config.history[0].created = "after";
  assert.deepEqual(normalizeImageConfig(before.config), normalizeImageConfig(after.config));
  assert.equal(before.config.created, "before", "never mutate evidence");
  assert.equal(compareImages(before, after).identical_digest, false);
});

test("runtime, historical and embedded-content changes cannot use metadata exclusions", () => {
  const mutations = [
    (v) => v.config.config.Env.push("B=2"),
    (v) => v.config.config.Labels["created-by"] = "other",
    (v) => v.config.history[0].created_by = "COPY another app",
    (v) => v.config.history[0].empty_layer = true,
    (v) => v.config.history.push({ created_by: "extra" }),
    (v) => v.config.rootfs.diff_ids.reverse().push(`sha256:${"d".repeat(64)}`),
    (v) => v.platform = "linux/arm64",
    (v) => v.feed_sha256 = sha("different"),
    (v) => v.version = "v0.9.1",
    (v) => v.commit = "f".repeat(40),
  ];
  for (const mutate of mutations) { const after = image(); mutate(after); assert.throws(() => compareImages(image(), after), /differs/); }
});

test("qualified evidence is exact-byte locked and bound to repo/tag/source/feed", () => {
  const bytes = Buffer.from(JSON.stringify(qualification()) + "\n");
  const expected = { repository, tag: "v0.9.2", commit, metadataSha: sha("metadata"), pin: `v0.9.2:${sha(bytes)}` };
  assert.deepEqual(validateQualification(bytes, expected), qualification());
  for (const change of [{ pin: "" }, { pin: `v0.9.1:${sha(bytes)}` }, { repository: "other/repo" }, { commit: "f".repeat(40) }, { metadataSha: sha("changed") }]) {
    assert.throws(() => validateQualification(bytes, { ...expected, ...change }));
  }
  assert.throws(() => validateQualification(Buffer.concat([bytes, Buffer.from(" ")]), expected), /hash/);
  const partial = qualification(); delete partial.images.web;
  const invalid = Buffer.from(JSON.stringify(partial));
  assert.throws(() => validateQualification(invalid, { ...expected, pin: `v0.9.2:${sha(invalid)}` }), /image/);
});

test("immutable image refs reject mutable tags and shell-like values", () => {
  assert.equal(validateImageRef(ref("backend")), ref("backend"));
  for (const value of ["ghcr.io/x/y:latest", "-option", "x@y", ref("backend") + "\n", "x/y@sha256:" + "A".repeat(64)]) assert.throws(() => validateImageRef(value));
});

test("platform selection separates detached attestations from executable manifests", () => {
  const runtime = { digest: `sha256:${"a".repeat(64)}`, mediaType: "application/vnd.oci.image.manifest.v1+json", platform: { os: "linux", architecture: "amd64" } };
  const attestation = { digest: `sha256:${"b".repeat(64)}`, mediaType: runtime.mediaType, platform: { os: "unknown", architecture: "unknown" }, annotations: { "vnd.docker.reference.type": "attestation-manifest", "vnd.docker.reference.digest": runtime.digest } };
  const index = { mediaType: "application/vnd.oci.image.index.v1+json", manifests: [runtime, attestation] };
  assert.equal(resolvePlatformManifest(index, "linux/amd64").digest, runtime.digest);
  for (const manifests of [[attestation], [runtime, runtime], [runtime, { ...attestation, platform: runtime.platform }], [runtime, { ...attestation, annotations: {} }]]) assert.throws(() => resolvePlatformManifest({ ...index, manifests }, "linux/amd64"));
});

function attestationFixture() {
  const target = `sha256:${"a".repeat(64)}`;
  const manifest = { schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: `sha256:${"b".repeat(64)}`, size: 200 },
    layers: [{ mediaType: "application/vnd.in-toto+json", digest: `sha256:${"c".repeat(64)}`, size: 100,
      annotations: { "in-toto.io/predicate-type": "https://slsa.dev/provenance/v0.2" } }] };
  const config = { architecture: "unknown", os: "unknown", config: {}, rootfs: { type: "layers", diff_ids: manifest.layers.map((layer) => layer.digest) } };
  const descriptor = { mediaType: manifest.mediaType, platform: { os: "unknown", architecture: "unknown" },
    annotations: { "vnd.docker.reference.type": "attestation-manifest", "vnd.docker.reference.digest": target } };
  const encode = () => {
    const configBytes = Buffer.from(JSON.stringify(manifest.config.mediaType === "application/vnd.oci.empty.v1+json" ? {} : config));
    manifest.config.digest = `sha256:${sha(configBytes)}`;
    manifest.config.size = configBytes.length;
    const bytes = Buffer.from(JSON.stringify(manifest));
    return { bytes, configBytes, descriptor: { ...descriptor, digest: `sha256:${sha(bytes)}`, size: bytes.length } };
  };
  return { manifest, config, descriptor, target, encode };
}

test("detached provenance inspects actual manifest and inert compatibility config", () => {
  const f = attestationFixture(); const encoded = f.encode();
  const result = validateDetachedProvenance(encoded.descriptor, encoded.bytes, encoded.configBytes);
  assert.deepEqual(result.manifest, f.manifest);
  assert.deepEqual(result.config, f.config);
  assert.equal(result.blobs_decoded, false, "structural evidence does not claim blob decoding");
  assert.throws(() => validateDetachedProvenance(encoded.descriptor, Buffer.concat([encoded.bytes, Buffer.from(" ")]), encoded.configBytes), /digest or size/);
  assert.throws(() => validateDetachedProvenance(encoded.descriptor, encoded.bytes, Buffer.concat([encoded.configBytes, Buffer.from(" ")])), /config digest or size/);
  assert.throws(() => validateDetachedProvenance(encoded.descriptor, encoded.bytes, Buffer.from(encoded.configBytes.toString().replace("unknown", "UNKNOWN"))), /config digest or size/);
});

test("attestation labels cannot hide executable manifests, layers or config", () => {
  const mutations = [
    (f) => f.descriptor.mediaType = "application/vnd.oci.image.index.v1+json",
    (f) => f.manifest.mediaType = "application/vnd.oci.image.index.v1+json",
    (f) => f.manifest.schemaVersion = 1,
    (f) => f.manifest.manifests = [],
    (f) => f.manifest.layers[0].mediaType = "application/vnd.oci.image.layer.v1.tar+gzip",
    (f) => f.manifest.layers.push({ ...f.manifest.layers[0], mediaType: "application/vnd.oci.image.layer.v1.tar" }),
    (f) => f.manifest.layers = [],
    (f) => f.manifest.layers[0].digest = "sha256:invalid",
    (f) => f.manifest.layers[0].size = -1,
    (f) => f.manifest.layers[0].urls = ["https://other.example/layer"],
    (f) => f.manifest.config.mediaType = "application/vnd.oci.image.layer.v1.tar",
    (f) => f.manifest.subject = { mediaType: f.manifest.mediaType, digest: `sha256:${"f".repeat(64)}`, size: 100 },
    (f) => f.config.os = "linux",
    (f) => f.config.config.Entrypoint = ["/app/server"],
    (f) => f.config.container_config = { Cmd: ["/app/server"] },
    (f) => f.config.history = [{ created_by: "COPY runtime" }],
    (f) => f.config.rootfs.diff_ids.push(`sha256:${"f".repeat(64)}`),
  ];
  for (const mutate of mutations) { const f = attestationFixture(); mutate(f); const encoded = f.encode(); assert.throws(() => validateDetachedProvenance(encoded.descriptor, encoded.bytes, encoded.configBytes)); }
});

test("OCI artifact attestations require the empty config and matching subject", () => {
  const f = attestationFixture();
  f.manifest.artifactType = "application/vnd.docker.attestation.manifest.v1+json";
  f.manifest.subject = { mediaType: f.manifest.mediaType, digest: f.target, size: 100 };
  f.manifest.config = { mediaType: "application/vnd.oci.empty.v1+json", digest: `sha256:${sha("{}")}`, size: 2, data: "e30=" };
  const encoded = f.encode();
  validateDetachedProvenance(encoded.descriptor, encoded.bytes, encoded.configBytes);
  f.manifest.config.data = "not-empty-config";
  const invalid = f.encode();
  assert.throws(() => validateDetachedProvenance(invalid.descriptor, invalid.bytes, invalid.configBytes), /empty/);
});


test("qualification origin rejects other workflows, repositories, heads and unsuccessful runs", () => {
  const path = ".github/workflows/release-image-qualification.yml";
  const artifact = { id: 10, name: "release-qualified-images-v0.9.2", expired: false, workflow_run: { id: 20, head_sha: commit, repository_id: 30, head_repository_id: 30 } };
  const run = { id: 20, head_sha: commit, repository: { id: 30, full_name: repository }, head_repository: { id: 30, full_name: repository }, event: "workflow_dispatch", status: "completed", conclusion: "success", path, workflow_id: 40 };
  const workflow = { id: 40, path };
  const expected = { repository, tag: "v0.9.2", commit, artifactID: "10" };
  validateArtifactOrigin(artifact, run, workflow, expected);
  for (const changes of [{ head_sha: "f".repeat(40) }, { repository: { id: 30, full_name: "evil/repo" } }, { head_repository: { id: 30, full_name: "evil/repo" } }, { path: ".github/workflows/other.yml" }, { workflow_id: 50 }, { event: "pull_request" }, { status: "in_progress" }, { conclusion: "failure" }, { conclusion: "skipped" }]) assert.throws(() => validateArtifactOrigin(artifact, { ...run, ...changes }, workflow, expected));
  for (const changes of [{ id: 11 }, { name: "another" }, { expired: true }, { workflow_run: { ...artifact.workflow_run, id: 21 } }, { workflow_run: { ...artifact.workflow_run, head_repository_id: 31 } }]) assert.throws(() => validateArtifactOrigin({ ...artifact, ...changes }, run, workflow, expected));
});


function maintenanceOriginFixture(t, change) {
  const f = gitFixture(t);
  rmSync(f.history);
  const source = f.base;
  const tag = "v0.9.2";
  git(f.cwd, "tag", tag, source);
  mkdirSync(join(f.cwd, ".github"), { recursive: true });
  writeFileSync(join(f.cwd, ".github/RELEASING.md"), "reviewed release maintenance\n");
  change?.(f);
  git(f.cwd, "add", "--all");
  git(f.cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Maintain release qualification");
  const maintenance = git(f.cwd, "rev-parse", "HEAD");
  const origin = scratch(t);
  git(origin, "init", "--bare", "--initial-branch=main");
  git(f.cwd, "remote", "add", "origin", origin);
  git(f.cwd, "push", "origin", "main", `refs/tags/${tag}`);
  git(f.cwd, "checkout", "--detach", source);
  const path = ".github/workflows/release-image-qualification.yml";
  return { ...f, source, maintenance, tag,
    artifact: { id: 10, name: `release-qualified-images-${tag}`, expired: false,
      workflow_run: { id: 20, head_sha: maintenance, repository_id: 30, head_repository_id: 30 } },
    runInfo: { id: 20, head_sha: maintenance, head_branch: "main",
      repository: { id: 30, full_name: repository }, head_repository: { id: 30, full_name: repository },
      event: "workflow_dispatch", status: "completed", conclusion: "success", path, workflow_id: 40 },
    workflow: { id: 40, path },
    expected: { repository, tag, commit: source, artifactID: "10", cwd: f.cwd },
  };
}

test("qualification accepts reviewed main maintenance while keeping the original tagged source", (t) => {
  const f = maintenanceOriginFixture(t);
  validateArtifactOrigin(f.artifact, f.runInfo, f.workflow, f.expected);
  assert.notEqual(f.source, f.maintenance);
  assert.equal(git(f.cwd, "rev-parse", "HEAD"), f.source, "origin checks must not change the source checkout");
});

test("maintenance qualification rejects product edits and product renames", async (t) => {
  for (const rename of [false, true]) await t.test(rename ? "rename" : "edit", (t) => {
    const f = maintenanceOriginFixture(t, (f) => {
      if (rename) {
        mkdirSync(join(f.cwd, "scripts"));
        git(f.cwd, "mv", "tracked.txt", "scripts/release-images.mjs");
      } else writeFileSync(join(f.cwd, "tracked.txt"), "changed product\n");
    });
    assert.throws(() => validateArtifactOrigin(f.artifact, f.runInfo, f.workflow, f.expected), /product or undeclared/);
  });
});

test("maintenance origin requires matching artifact head, main and original checkout/tag", async (t) => {
  for (const mismatch of ["artifact-head", "branch", "checkout", "tag", "main-ancestry", "repository", "failed"]) await t.test(mismatch, (t) => {
    const f = maintenanceOriginFixture(t);
    if (mismatch === "artifact-head") f.artifact.workflow_run.head_sha = f.source;
    if (mismatch === "branch") f.runInfo.head_branch = "release-maintenance";
    if (mismatch === "checkout") git(f.cwd, "checkout", "--detach", f.maintenance);
    if (mismatch === "tag") git(f.cwd, "tag", "-f", f.tag, f.maintenance);
    if (mismatch === "main-ancestry") git(f.cwd, "update-ref", "refs/remotes/origin/main", f.source);
    if (mismatch === "repository") f.runInfo.head_repository.full_name = "other/repository";
    if (mismatch === "failed") f.runInfo.conclusion = "failure";
    assert.throws(() => validateArtifactOrigin(f.artifact, f.runInfo, f.workflow, f.expected));
  });
});

test("a legacy graft cannot make unrelated maintenance an original-source descendant", (t) => {
  const f = maintenanceOriginFixture(t);
  git(f.cwd, "checkout", "--orphan", "unrelated");
  mkdirSync(join(f.cwd, ".github"), { recursive: true });
  writeFileSync(join(f.cwd, ".github/RELEASING.md"), "same allowed maintenance\n");
  git(f.cwd, "add", "--all");
  git(f.cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Unrelated maintenance");
  const unrelated = git(f.cwd, "rev-parse", "HEAD");
  git(f.cwd, "update-ref", "refs/remotes/origin/main", unrelated);
  git(f.cwd, "checkout", "--detach", f.source);
  writeFileSync(join(f.cwd, ".git/info/grafts"), `${unrelated} ${f.source}\n`);
  f.runInfo.head_sha = unrelated;
  f.artifact.workflow_run.head_sha = unrelated;
  assert.throws(() => validateArtifactOrigin(f.artifact, f.runInfo, f.workflow, f.expected));
});


test("qualification workflow has draft access and stamps the original checkout", (t) => {
  const workflow = readFileSync(join(scripts, "../.github/workflows/release-image-qualification.yml"), "utf8");
  assert.match(workflow, /permissions:\n(?:[^\n]*\n)*?  contents: write/);
  assert.match(workflow, /ref: refs\/tags\/\$\{\{ inputs.tag \}\}/);
  assert.match(workflow, /SOURCE_COMMIT: \$\{\{ steps.source.outputs.commit \}\}/);
  assert.match(workflow, /--commit "\$SOURCE_COMMIT"/);
  assert.doesNotMatch(workflow, /--commit "\$GITHUB_SHA"/);
  const program = /node <<'JS'\n([\s\S]*?)\n {10}JS/.exec(workflow)?.[1].replace(/^ {10}/gm, "");
  assert.ok(program, "the producer must verify tag and maintenance before binding metadata");
  const f = maintenanceOriginFixture(t);
  const output = join(f.cwd, "producer-output");
  const run = spawnSync(process.execPath, ["-e", program], { cwd: f.cwd,
    env: { ...process.env, TAG_NAME: f.tag, MAINTENANCE_COMMIT: f.maintenance,
      GITHUB_REF: "refs/heads/main", GITHUB_OUTPUT: output }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(output, "utf8"), `commit=${f.source}\n`);
});

test("qualification workflow rejects product maintenance, non-main dispatch and moved remote tags", async (t) => {
  const workflow = readFileSync(join(scripts, "../.github/workflows/release-image-qualification.yml"), "utf8");
  const program = /node <<'JS'\n([\s\S]*?)\n {10}JS/.exec(workflow)[1].replace(/^ {10}/gm, "");
  for (const mismatch of ["product", "branch", "remote-tag"]) await t.test(mismatch, (t) => {
    const f = maintenanceOriginFixture(t, mismatch === "product" ? (f) => writeFileSync(join(f.cwd, "tracked.txt"), "changed product\n") : undefined);
    if (mismatch === "remote-tag") git(f.cwd, "push", "--force", "origin", `${f.maintenance}:refs/tags/${f.tag}`);
    const output = join(f.cwd, "producer-output");
    const run = spawnSync(process.execPath, ["-e", program], { cwd: f.cwd,
      env: { ...process.env, TAG_NAME: f.tag, MAINTENANCE_COMMIT: f.maintenance,
        GITHUB_REF: mismatch === "branch" ? "refs/heads/feature" : "refs/heads/main", GITHUB_OUTPUT: output }, encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.equal(existsSync(output), false, "unverified source must not become usable producer output");
  });
});


function gateFixture(t, tag = "v0.9.2") {
  const cwd = scratch(t);
  mkdirSync(join(cwd, "bin"));
  mkdirSync(join(cwd, "server/internal/changelog/content"), { recursive: true });
  writeFileSync(join(cwd, "server/internal/changelog/content/changelog.json"), JSON.stringify(seed()));
  writeFileSync(join(cwd, "bin/docker"), "unused");
  const f = { cwd, tag, env: { ...process.env, VERSION: tag, COMMIT: commit, DOCKER_LOG: join(cwd, "docker.log"), PATH: `${join(cwd, "bin")}:${process.env.PATH}`, GITHUB_OUTPUT: join(cwd, "outputs") } };
  const imageArgs = installImageBoundary(f);
  const metadata = JSON.stringify({ repository: "yangshangwei/multica-0.4.37", version: tag, commit, feed_sha256: sha(readFileSync(f.env.IMAGE_FEED)) });
  writeFileSync(join(cwd, "metadata.json"), metadata);
  const manifest = { ...qualification(), tag, changelog_metadata_sha256: sha(metadata), images: { backend: imageArgs[1], web: imageArgs[3] } };
  const bytes = JSON.stringify(manifest) + "\n";
  writeFileSync(join(cwd, "qualified-images.json"), bytes);
  const zipped = spawnSync("zip", ["-q", "artifact.zip", "qualified-images.json"], { cwd, encoding: "utf8" });
  assert.equal(zipped.status, 0, zipped.stderr);
  const path = ".github/workflows/release-image-qualification.yml";
  const artifact = { id: 10, name: `release-qualified-images-${tag}`, expired: false, workflow_run: { id: 20, head_sha: commit, repository_id: 30, head_repository_id: 30 } };
  const run = { id: 20, head_sha: commit, repository: { id: 30, full_name: repository }, head_repository: { id: 30, full_name: repository }, event: "workflow_dispatch", status: "completed", conclusion: "success", path, workflow_id: 40 };
  f.routes = {
    [`repos/${repository}/git/ref/tags/${tag}`]: { object: { type: "commit", sha: commit } },
    [`repos/${repository}/actions/artifacts/10`]: artifact,
    [`repos/${repository}/actions/runs/20`]: run,
    [`repos/${repository}/actions/workflows/release-image-qualification.yml`]: { id: 40, path },
  };
  f.env.GH_FIXTURE = join(cwd, "gh.json");
  f.env.GH_ZIP = join(cwd, "artifact.zip");
  f.env.GH_LOG = join(cwd, "gh.log");
  writeFileSync(join(cwd, "bin/gh"), `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
const args=process.argv.slice(2); appendFileSync(process.env.GH_LOG, JSON.stringify(args)+'\\n');
if(args[0] !== 'api' || args.includes('--method') || args.includes('-X')) process.exit(51);
if(args[1].endsWith('/zip')) {
  if(!args.includes('Accept: application/vnd.github+json')) {console.error("Unsupported 'Accept' header (HTTP 415)"); process.exit(53);}
  if(process.env.GH_ZIP_FAILURE) {console.error('artifact download failed (HTTP '+process.env.GH_ZIP_FAILURE+')'); process.exit(54);}
  process.stdout.write(readFileSync(process.env.GH_ZIP));
}
else {const routes=JSON.parse(readFileSync(process.env.GH_FIXTURE)); if(!routes[args[1]])process.exit(52); process.stdout.write(JSON.stringify(routes[args[1]]));}
`, { mode: 0o755 });
  Object.assign(f.env, { RELEASE_QUALIFIED_IMAGES: `${tag}:${sha(bytes)}`, RELEASE_QUALIFIED_CHANGELOG: `${tag}:${sha(metadata)}`, RELEASE_QUALIFIED_IMAGES_ARTIFACT: "10" });
  f.checked = {};
  for (const kind of ["backend", "web"]) {
    f.checked[kind] = [];
    for (const arch of ["amd64", "arm64"]) {
      const directory = join(cwd, "digests", `digests-${kind}-linux-${arch}`);
      mkdirSync(directory, { recursive: true });
      const rebuiltRef = registerImage(f, kind, { architecture: arch, created: "rebuilt" });
      writeFileSync(join(directory, rebuiltRef.split("@sha256:")[1]), "");
      f.checked[kind].push(rebuiltRef);
    }
  }
  f.replaceRebuilt = (kind, newRef, arch = "amd64") => {
    const index = arch === "amd64" ? 0 : 1;
    const directory = join(cwd, "digests", `digests-${kind}-linux-${arch}`);
    rmSync(join(directory, f.checked[kind][index].split("@sha256:")[1]));
    writeFileSync(join(directory, newRef.split("@sha256:")[1]), "");
    f.checked[kind][index] = newRef;
  };
  f.execute = () => {
    writeFileSync(f.env.GH_FIXTURE, JSON.stringify(f.routes));
    writeFileSync(f.env.IMAGE_REGISTRY_FIXTURE, JSON.stringify(f.registry));
    return spawnSync(process.execPath, [join(scripts, "release-images.mjs"), "gate", "--repository", repository, "--tag", tag, "--commit", commit, "--metadata", "metadata.json", "--changelog", f.env.IMAGE_FEED, "--digests", "digests", "--output", "checked.json"], { cwd, env: f.env, encoding: "utf8" });
  };
  return f;
}

function registerIndex(f, runtimeRefs, attestationTarget) {
  const manifests = runtimeRefs.map((ref) => {
    const { manifest, config } = f.registry[ref];
    return { mediaType: manifest.mediaType, digest: ref.split("@")[1], size: Buffer.byteLength(JSON.stringify(manifest)),
      platform: { os: config.os, architecture: config.architecture } };
  });
  if (attestationTarget) {
    const proof = attestationFixture();
    proof.descriptor.annotations["vnd.docker.reference.digest"] = attestationTarget.split("@")[1];
    const encoded = proof.encode();
    f.registry[`${runtimeRefs[0].split("@")[0]}@${encoded.descriptor.digest}`] = {
      manifest: proof.manifest, config: proof.config, configBytes: encoded.configBytes.toString(),
    };
    manifests.push(encoded.descriptor);
  }
  const manifest = { schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json", manifests };
  const ref = `${runtimeRefs[0].split("@")[0]}@sha256:${sha(JSON.stringify(manifest))}`;
  f.registry[ref] = { manifest };
  return ref;
}

test("gate rejects extra executable platforms in every application build digest before outputs", async (t) => {
  for (const kind of ["backend", "web"]) for (const arch of ["amd64", "arm64"]) {
    await t.test(`${kind}/${arch}`, (t) => {
      const f = gateFixture(t);
      const selected = f.checked[kind][arch === "amd64" ? 0 : 1];
      const extraConfig = structuredClone(f.registry[selected].config);
      extraConfig.os = "windows";
      const extra = registerImage(f, kind, { config: extraConfig });
      // A valid detached proof for the unchecked Windows image must not make
      // the entire mixed index eligible for promotion.
      f.replaceRebuilt(kind, registerIndex(f, [selected, extra], extra), arch);
      const result = f.execute();
      assert.notEqual(result.status, 0, "mixed executable index must fail closed");
      assert.match(result.stderr, /single runtime|exactly one runtime/);
      assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
      assert.equal(existsSync(join(f.cwd, "checked.json")), false);
      const calls = readFileSync(f.env.DOCKER_LOG, "utf8").trim().split("\n").map(JSON.parse);
      assert.equal(calls.some(({ args }) => args[0] === "tag" || args.includes("push") || args[0] === "buildx" && args.includes("create")), false);
    });
  }
});

test("gate rejects an extra architecture in a qualified application index", (t) => {
  const f = gateFixture(t);
  const file = join(f.cwd, "qualified-images.json");
  const qualification = JSON.parse(readFileSync(file));
  const extra = registerImage(f, "backend", { architecture: "arm64" });
  qualification.images.backend = registerIndex(f, [qualification.images.backend, extra]);
  const bytes = JSON.stringify(qualification) + "\n";
  writeFileSync(file, bytes);
  assert.equal(spawnSync("zip", ["-q", "artifact.zip", "qualified-images.json"], { cwd: f.cwd }).status, 0);
  f.env.RELEASE_QUALIFIED_IMAGES = `v0.9.2:${sha(bytes)}`;
  const result = f.execute();
  assert.notEqual(result.status, 0, "qualified mixed executable index must fail closed");
  assert.match(result.stderr, /single runtime|exactly one runtime/);
  assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
  assert.equal(existsSync(join(f.cwd, "checked.json")), false);
});

test("database bundling selects its requested runtime from a normal multi-platform index", (t) => {
  const f = gateFixture(t);
  const { images } = JSON.parse(readFileSync(join(f.cwd, "qualified-images.json")));
  const database = Object.keys(f.registry).find((ref) => ref.startsWith("docker.io/pgvector/pgvector@"));
  const other = registerImage(f, "database", { architecture: "arm64" });
  const index = registerIndex(f, [database, other]);
  writeFileSync(f.env.IMAGE_REGISTRY_FIXTURE, JSON.stringify(f.registry));
  const result = spawnSync(process.execPath, [join(scripts, "release-images.mjs"), "bundle",
    "--version", "v0.9.2", "--commit", commit, "--platform", "linux/amd64", "--changelog", f.env.IMAGE_FEED,
    "--backend-image", images.backend, "--web-image", images.web, "--database-image", index, "--output", "bundle.json"],
  { cwd: f.cwd, env: f.env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(readFileSync(join(f.cwd, "bundle.json")));
  assert.equal(evidence.images.database.ref, index);
  assert.equal(evidence.images.database.runtime_ref, database);
  assert.equal(evidence.images.database.platform, "linux/amd64");
  const calls = readFileSync(f.env.DOCKER_LOG, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(calls.find(({ args }) => args[0] === "tag" && args[2] === "pgvector/pgvector:pg17").args,
    ["tag", database, "pgvector/pgvector:pg17"]);
});

test("unheld gate requires locked evidence before any Docker access or promotion outputs", async (t) => {
  for (const variable of ["RELEASE_QUALIFIED_IMAGES", "RELEASE_QUALIFIED_CHANGELOG", "RELEASE_QUALIFIED_IMAGES_ARTIFACT"]) await t.test(variable, (t) => {
    const f = gateFixture(t); delete f.env[variable];
    const result = f.execute();
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(f.env.DOCKER_LOG), false);
    assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
    assert.equal(existsSync(join(f.cwd, "checked.json")), false);
  });
});

test("every release version rejects missing or another tag's qualification before Docker access", async (t) => {
  for (const tag of ["v0.9.3", "v0.10.0", "v1.0.0-rc.1"]) for (const pin of [undefined, `v0.9.2:${"a".repeat(64)}`]) {
    await t.test(`${tag}: ${pin ? "wrong tag" : "missing pin"}`, (t) => {
      const f = gateFixture(t, tag);
      if (pin) f.env.RELEASE_QUALIFIED_IMAGES = pin;
      else delete f.env.RELEASE_QUALIFIED_IMAGES;
      const result = f.execute();
      assert.notEqual(result.status, 0, "new versions must never bypass qualification");
      assert.match(result.stderr, /qualified image.*(?:lock|pin)/);
      assert.equal(existsSync(f.env.DOCKER_LOG), false);
      assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
      assert.equal(existsSync(join(f.cwd, "checked.json")), false);
    });
  }
});

test("Actions ZIP download negotiates the API response and validates the returned archive", (t) => {
  const f = gateFixture(t, "v0.9.3");
  const result = f.execute();
  assert.equal(result.status, 0, result.stderr);
  const requests = readFileSync(f.env.GH_LOG, "utf8").trim().split("\n").map(JSON.parse);
  const zip = requests.find((args) => args[1].endsWith("/zip"));
  assert.deepEqual(zip, ["api", `repos/${repository}/actions/artifacts/10/zip`, "-H", "Accept: application/vnd.github+json"]);
  assert.deepEqual(JSON.parse(readFileSync(join(f.cwd, "checked.json"))).checked, f.checked);
});

test("failed or non-ZIP artifact responses cannot emit promotion references", async (t) => {
  for (const response of ["401", "410", "415", "json", "truncated"]) await t.test(response, (t) => {
    const f = gateFixture(t, "v0.9.3");
    if (/^\d+$/.test(response)) f.env.GH_ZIP_FAILURE = response;
    else writeFileSync(f.env.GH_ZIP, response === "json" ? '{"message":"not an archive"}' : Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const result = f.execute();
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(f.env.DOCKER_LOG), false);
    assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
    assert.equal(existsSync(join(f.cwd, "checked.json")), false);
    if (/^\d+$/.test(response)) assert.match(result.stderr, new RegExp(`HTTP ${response}`));
  });
});

test("gate checks both image rebuilds before emitting promotion references", (t) => {
  const f = gateFixture(t);
  // The backend succeeds; the Web fails only on its rebuilt runtime config.
  const config = structuredClone(f.registry[f.checked.web[0]].config);
  config.config.Env = ["A=2"];
  f.replaceRebuilt("web", registerImage(f, "web", { config }));
  const result = f.execute();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /differs/);
  assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
  assert.equal(existsSync(join(f.cwd, "checked.json")), false);
});

test("gate preserves Docker extensions and unknown fields in the complete raw config", async (t) => {
  for (const field of ["Healthcheck", "OnBuild", "Shell", "FutureRuntimeSetting"]) await t.test(field, (t) => {
    const f = gateFixture(t);
    const config = structuredClone(f.registry[f.checked.web[0]].config);
    config.config[field] = { command: ["changed-runtime-behavior"] };
    f.replaceRebuilt("web", registerImage(f, "web", { config }));
    const result = f.execute();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /runtime config or ordered rootfs differs/);
    assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
  });
});

test("gate binds raw registry manifests and config bytes before image extraction", async (t) => {
  for (const field of ["manifest", "config"]) await t.test(field, (t) => {
    const f = gateFixture(t);
    const rebuilt = f.registry[f.checked.backend[0]];
    if (field === "manifest") rebuilt.manifest.config.size++;
    else rebuilt.configBytes += " ";
    const result = f.execute();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /manifest digest differs|config blob read failed|config digest or size differs/);
    assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
  });
});

test("gate emits only the exact checked digest lists after full successful comparison", (t) => {
  const f = gateFixture(t);
  const result = f.execute();
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(readFileSync(join(f.cwd, "checked.json")));
  assert.deepEqual(evidence.checked, f.checked);
  assert.equal(evidence.comparisons.backend.equivalent, true);
  assert.equal(evidence.comparisons.web.equivalent, true);
  assert.equal(evidence.comparisons.backend.identical_digest, false);
  assert.equal(readFileSync(f.env.GITHUB_OUTPUT, "utf8"), `backend=${JSON.stringify(f.checked.backend)}\nweb=${JSON.stringify(f.checked.web)}\n`);
});

test("gate reads detached manifests and rejects executable payload descriptors before promotion", async (t) => {
  for (const invalid of [false, true]) await t.test(invalid ? "runtime layer hidden behind attestation annotation" : "valid detached proof retained", (t) => {
    const f = gateFixture(t); const attestation = attestationFixture();
    if (invalid) attestation.manifest.layers[0].mediaType = "application/vnd.oci.image.layer.v1.tar+gzip";
    const runtimeRef = f.checked.backend[0];
    attestation.descriptor.annotations["vnd.docker.reference.digest"] = runtimeRef.split("@")[1];
    const encoded = attestation.encode();
    const attestationRef = `ghcr.io/yangshangwei/multica-backend@${encoded.descriptor.digest}`;
    const index = { schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json", manifests: [
      { mediaType: attestation.manifest.mediaType, digest: runtimeRef.split("@")[1], size: Buffer.byteLength(JSON.stringify(f.registry[runtimeRef].manifest)), platform: { os: "linux", architecture: "amd64" } }, encoded.descriptor,
    ] };
    const indexRef = `ghcr.io/yangshangwei/multica-backend@sha256:${sha(JSON.stringify(index))}`;
    f.registry[indexRef] = { manifest: index };
    f.registry[attestationRef] = { manifest: attestation.manifest, configBytes: encoded.configBytes.toString(), config: attestation.config };
    f.replaceRebuilt("backend", indexRef);
    const result = f.execute();
    assert.ok(readFileSync(f.env.DOCKER_LOG, "utf8").includes(attestationRef), "actual detached manifest must be inspected");
    if (invalid) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /detached provenance/);
      assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
      assert.equal(existsSync(join(f.cwd, "checked.json")), false);
    } else {
      assert.equal(result.status, 0, result.stderr);
      const evidence = JSON.parse(readFileSync(join(f.cwd, "checked.json")));
      assert.deepEqual(evidence.comparisons.backend.rebuilt.detached_provenance[0].manifest, attestation.manifest);
      assert.equal(evidence.comparisons.backend.rebuilt.detached_provenance[0].blobs_decoded, false);
    }
  });
});

test("gate rejects unqualified artifact identity and bytes before image access", async (t) => {
  for (const mismatch of ["workflow", "repository", "head", "tag", "expired", "failed-run", "hash", "extra-file", "moved-tag", "metadata-feed"]) await t.test(mismatch, (t) => {
    const f = gateFixture(t, "v0.9.3");
    if (mismatch === "workflow") f.routes[`repos/${repository}/actions/runs/20`].path = ".github/workflows/untrusted.yml";
    if (mismatch === "repository") f.routes[`repos/${repository}/actions/runs/20`].repository.full_name = "other/repository";
    if (mismatch === "head") f.routes[`repos/${repository}/actions/runs/20`].head_sha = "f".repeat(40);
    if (mismatch === "tag") f.routes[`repos/${repository}/actions/artifacts/10`].name = "release-qualified-images-v0.9.2";
    if (mismatch === "expired") f.routes[`repos/${repository}/actions/artifacts/10`].expired = true;
    if (mismatch === "failed-run") f.routes[`repos/${repository}/actions/runs/20`].conclusion = "failure";
    if (mismatch === "hash") f.env.RELEASE_QUALIFIED_IMAGES = `v0.9.3:${"f".repeat(64)}`;
    if (mismatch === "moved-tag") f.routes[`repos/${repository}/git/ref/tags/v0.9.3`].object.sha = "f".repeat(40);
    if (mismatch === "metadata-feed") writeFileSync(f.env.IMAGE_FEED, JSON.stringify(seed(), null, 2) + "\n");
    if (mismatch === "extra-file") {
      writeFileSync(join(f.cwd, "unexpected"), "extra");
      assert.equal(spawnSync("zip", ["-q", "artifact.zip", "unexpected"], { cwd: f.cwd }).status, 0);
    }
    const result = f.execute();
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(f.env.DOCKER_LOG), false);
    assert.equal(existsSync(f.env.GITHUB_OUTPUT), false);
    assert.equal(existsSync(join(f.cwd, "checked.json")), false);
  });
});

test("qualification checks local tag and checkout without inherited Git graph overrides", (t) => {
  const f = gateFixture(t);
  writeFileSync(join(f.cwd, "bin/git"), `#!${process.execPath}
import { appendFileSync } from 'node:fs';
if (process.env.GIT_GRAFT_FILE !== ${JSON.stringify(devNull)} || process.env.GIT_NO_REPLACE_OBJECTS !== '1' || 'GIT_SHALLOW_FILE' in process.env || 'GIT_REPLACE_REF_BASE' in process.env) process.exit(55);
appendFileSync(process.env.GIT_LOG, JSON.stringify(process.argv.slice(2))+'\\n');
console.log(process.env.COMMIT);
`, { mode: 0o755 });
  writeFileSync(f.env.GH_FIXTURE, JSON.stringify(f.routes));
  Object.assign(f.env, { GIT_GRAFT_FILE: "/inherited/grafts", GIT_NO_REPLACE_OBJECTS: "0", GIT_SHALLOW_FILE: "/inherited/shallow", GIT_REPLACE_REF_BASE: "refs/forged", GIT_LOG: join(f.cwd, "git.log") });
  const result = spawnSync(process.execPath, [join(scripts, "release-images.mjs"), "qualify", "--repository", repository, "--tag", "v0.9.2", "--commit", commit, "--metadata", "metadata.json", "--input", "qualified-images.json", "--output", "recorded.json"], { cwd: f.cwd, env: f.env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const commands = readFileSync(f.env.GIT_LOG, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(commands.length, 2);
  assert.ok(commands.some((command) => command.includes("HEAD")));
  assert.ok(commands.some((command) => command.includes("refs/tags/v0.9.2^{commit}")));
  assert.deepEqual(readFileSync(join(f.cwd, "recorded.json")), readFileSync(join(f.cwd, "qualified-images.json")));
});
