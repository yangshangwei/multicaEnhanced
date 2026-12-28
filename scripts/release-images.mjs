#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { artifactRepository, atomicWrite, immutableGitEnvironment, isMain, parseArguments, readBounded, readFeed, REPOSITORY_PATTERN, runMain, VERSION_PATTERN } from "./changelog-lib.mjs";
import { parseVerifiedConfig, readPublicRegistryConfig } from "./release-registry.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const HASH = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const DOCKER_MANIFEST = "application/vnd.docker.distribution.manifest.v2+json";
const INDEX_TYPES = new Set(["application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"]);
const OCI_CONFIG = "application/vnd.oci.image.config.v1+json";
const OCI_EMPTY = "application/vnd.oci.empty.v1+json";
const ATTESTATION = "application/vnd.docker.attestation.manifest.v1+json";
const PRODUCER = ".github/workflows/release-image-qualification.yml";
const MAINTENANCE_PATHS = new Set([
  ".github/workflows/release.yml", ".github/RELEASING.md",
  "scripts/changelog-workflow.test.mjs", "scripts/offline-changelog.test.mjs",
  "scripts/build-offline-upgrade.sh", PRODUCER,
  "scripts/release-images.mjs", "scripts/release-images.test.mjs",
]);
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const json = (bytes) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
const run = (command, args, options = {}) => execFileSync(command, args, { maxBuffer: 16 * 1024 * 1024, timeout: 300_000, ...options });
const docker = (...args) => run("docker", args);
const writeJSON = (file, value) => atomicWrite(file, JSON.stringify(value, null, 2) + "\n");

export function validateImageRef(ref) {
  requireValue(typeof ref === "string" && !/[\r\n]/.test(ref) && /^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?\/[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}$/.test(ref) && !ref.includes("..") && !ref.includes("//"), "image requires an immutable registry/repository@sha256 digest");
  return ref;
}

export function normalizeImageConfig(value) {
  const result = structuredClone(value);
  delete result.created;
  if (result.config?.Labels) delete result.config.Labels["org.opencontainers.image.created"];
  if (Array.isArray(result.history)) for (const entry of result.history) delete entry.created;
  return result;
}

export function compareImages(qualified, rebuilt) {
  for (const key of ["platform", "version", "commit", "feed_sha256"]) requireValue(qualified[key] === rebuilt[key], `image ${key} differs from qualified image`);
  requireValue(isDeepStrictEqual(normalizeImageConfig(qualified.config), normalizeImageConfig(rebuilt.config)), "image runtime config or ordered rootfs differs from qualified image");
  return { equivalent: true, identical_digest: qualified.ref === rebuilt.ref, qualified, rebuilt,
    excluded_metadata: ["created", "config.Labels[org.opencontainers.image.created]", "history[*].created"],
    detached_provenance_compared: false };
}

export function validateQualification(bytes, expected) {
  requireValue(expected.pin === `${expected.tag}:${sha(bytes)}`, "qualified image manifest hash lock missing or differs");
  requireValue(bytes.length <= 16 * 1024, "qualified image manifest is too large");
  const value = json(bytes);
  requireValue(value.schema_version === 1 && REPOSITORY_PATTERN.test(value.repository ?? "") && VERSION_PATTERN.test(value.tag ?? "") && COMMIT.test(value.commit ?? "") && HASH.test(value.changelog_metadata_sha256 ?? ""), "invalid qualified image manifest");
  for (const key of ["repository", "tag", "commit"]) requireValue(value[key] === expected[key], `qualified image ${key} differs`);
  requireValue(value.changelog_metadata_sha256 === expected.metadataSha, "qualified image changelog metadata differs");
  requireValue(value.images && Object.keys(value.images).sort().join(",") === "backend,web", "qualified image manifest needs both images");
  for (const kind of ["backend", "web"]) {
    validateImageRef(value.images[kind]);
    requireValue(value.images[kind].startsWith(`ghcr.io/${value.repository.split("/")[0].toLowerCase()}/multica-${kind}@`), `qualified ${kind} image repository differs`);
  }
  return value;
}

export function resolvePlatformManifest(index, platform, { allowMultipleRuntimes = false } = {}) {
  requireValue(Array.isArray(index.manifests), "expected image index");
  const [os, architecture] = platform.split("/");
  const runtimes = index.manifests.filter((entry) => entry.platform?.os !== "unknown");
  requireValue(allowMultipleRuntimes || runtimes.length === 1, "application image must contain exactly one runtime");
  const matches = runtimes.filter((entry) => entry.platform?.os === os && entry.platform?.architecture === architecture);
  requireValue(matches.length === 1, "image must contain exactly one requested platform");
  for (const entry of index.manifests) {
    requireValue(/^sha256:[a-f0-9]{64}$/.test(entry.digest ?? ""), "invalid image manifest digest");
    const attestation = entry.annotations?.["vnd.docker.reference.type"];
    if (entry.platform?.os === "unknown" || attestation) {
      requireValue(entry.platform?.os === "unknown" && entry.platform?.architecture === "unknown" && attestation === "attestation-manifest" && runtimes.some((runtime) => runtime.digest === entry.annotations["vnd.docker.reference.digest"]), "invalid detached provenance descriptor");
    } else requireValue(entry.platform?.os && entry.platform?.architecture, "missing runtime platform");
  }
  return matches[0];
}

function validateDescriptor(value, mediaType) {
  requireValue(value?.mediaType === mediaType && /^sha256:[a-f0-9]{64}$/.test(value.digest ?? "") && Number.isSafeInteger(value.size) && value.size > 0 && value.urls === undefined, "invalid detached provenance content descriptor");
}

// Validate the actual manifest, not just the index's attestation annotation.
// In-toto layers are not executable filesystem layers. Their individual JSON
// blobs are not decoded here; preserve that distinction in the evidence.
export function validateDetachedProvenance(descriptor, bytes, configBytes) {
  validateDescriptor(descriptor, OCI_MANIFEST);
  requireValue(descriptor.platform?.os === "unknown" && descriptor.platform?.architecture === "unknown" && descriptor.annotations?.["vnd.docker.reference.type"] === "attestation-manifest", "invalid detached provenance descriptor");
  const target = descriptor.annotations["vnd.docker.reference.digest"];
  requireValue(/^sha256:[a-f0-9]{64}$/.test(target ?? ""), "invalid detached provenance target");
  requireValue(descriptor.digest === `sha256:${sha(bytes)}` && descriptor.size === bytes.length, "detached provenance manifest digest or size differs");
  const manifest = json(bytes);
  requireValue(manifest.schemaVersion === 2 && manifest.mediaType === OCI_MANIFEST && manifest.manifests === undefined, "detached provenance must be an OCI manifest");
  requireValue(Array.isArray(manifest.layers) && manifest.layers.length > 0, "detached provenance has no attestation layers");
  for (const layer of manifest.layers) {
    validateDescriptor(layer, "application/vnd.in-toto+json");
    requireValue(layer.data === undefined && typeof layer.annotations?.["in-toto.io/predicate-type"] === "string" && /^https:\/\/\S+$/.test(layer.annotations["in-toto.io/predicate-type"]), "invalid detached provenance layer metadata");
  }
  if (manifest.subject !== undefined) {
    validateDescriptor(manifest.subject, OCI_MANIFEST);
    requireValue(manifest.subject.digest === target, "detached provenance subject differs");
  }
  const config = parseVerifiedConfig(manifest.config, configBytes);
  if (manifest.config?.mediaType === OCI_EMPTY) {
    validateDescriptor(manifest.config, OCI_EMPTY);
    requireValue(manifest.artifactType === ATTESTATION && manifest.subject && manifest.config.digest === `sha256:${sha("{}")}` && manifest.config.size === 2 && (manifest.config.data === undefined || manifest.config.data === "e30="), "invalid detached provenance empty config");
  } else {
    validateDescriptor(manifest.config, OCI_CONFIG);
    requireValue(manifest.artifactType === undefined || manifest.artifactType === ATTESTATION, "invalid detached provenance artifact type");
    requireValue(config?.os === "unknown" && config.architecture === "unknown" && isDeepStrictEqual(config.config, {}) && (!config.history || isDeepStrictEqual(config.history, [])), "detached provenance config has runtime content");
    requireValue(Object.keys(config).every((key) => ["architecture", "os", "config", "rootfs", "history", "created"].includes(key)), "unsupported detached provenance config field");
    requireValue(config.rootfs?.type === "layers" && isDeepStrictEqual(config.rootfs.diff_ids, manifest.layers.map((layer) => layer.digest)), "detached provenance config contains other layers");
  }
  return { descriptor, manifest, config, config_bytes_verified: true, blobs_decoded: false };
}

function readRegistryManifest(ref, descriptor) {
  const bytes = docker("buildx", "imagetools", "inspect", ref, "--raw");
  requireValue(ref.split("@")[1] === `sha256:${sha(bytes)}`, "image manifest digest differs");
  const value = json(bytes);
  requireValue(value.schemaVersion === 2 && (INDEX_TYPES.has(value.mediaType) || [OCI_MANIFEST, DOCKER_MANIFEST].includes(value.mediaType)), "unsupported image manifest");
  if (descriptor) {
    validateDescriptor(descriptor, value.mediaType);
    requireValue(descriptor.size === bytes.length, "image manifest descriptor size differs");
  }
  return { bytes, value };
}

async function inspectRegistry(ref, platform, { allowMultipleRuntimes = false } = {}) {
  validateImageRef(ref);
  const { value: manifest } = readRegistryManifest(ref);
  const selected = INDEX_TYPES.has(manifest.mediaType) ? resolvePlatformManifest(manifest, platform, { allowMultipleRuntimes }) : undefined;
  const runtime = selected?.digest ?? ref.split("@")[1];
  const runtimeRef = `${ref.split("@")[0]}@${runtime}`;
  const runtimeManifest = selected ? readRegistryManifest(runtimeRef, selected).value : manifest;
  requireValue([OCI_MANIFEST, DOCKER_MANIFEST].includes(runtimeManifest.mediaType) && !runtimeManifest.manifests, "runtime image must be a manifest");
  const detachedProvenance = [];
  for (const descriptor of manifest.manifests ?? []) {
    if (descriptor.platform?.os !== "unknown") continue;
    const attestationRef = `${ref.split("@")[0]}@${descriptor.digest}`;
    const { bytes, value: attestation } = readRegistryManifest(attestationRef, descriptor);
    const configBytes = await readPublicRegistryConfig(attestationRef, attestation.config);
    detachedProvenance.push(validateDetachedProvenance(descriptor, bytes, configBytes));
  }
  // Buildx's .Image template reserializes an OCI Go struct, dropping Docker
  // extensions and unknown fields. Compare the hash-bound original JSON.
  const configBytes = await readPublicRegistryConfig(runtimeRef, runtimeManifest.config);
  const config = parseVerifiedConfig(runtimeManifest.config, configBytes);
  requireValue(`${config.os}/${config.architecture}` === platform, "image platform differs");
  requireValue(config.rootfs?.type === "layers" && Array.isArray(config.rootfs.diff_ids) && config.rootfs.diff_ids.length > 0 && config.rootfs.diff_ids.every((value) => /^sha256:[a-f0-9]{64}$/.test(value)), "image has invalid ordered rootfs");
  return { ref, runtime_ref: runtimeRef, platform, config, config_bytes_verified: true, manifest, runtime_manifest: runtimeManifest, detached_provenance: detachedProvenance };
}

function goIdentity(binary, expected) {
  const info = run("go", ["version", "-m", binary]).toString("utf8");
  const flags = /^\s*build\s+-ldflags=(.*)$/m.exec(info)?.[1];
  requireValue(flags, "image binary lacks Go linker build info");
  for (const [name, value] of [["version", expected.version], ["commit", expected.commit]]) {
    const values = [...flags.matchAll(new RegExp(`(?:^|[\\s"])main\\.${name}=([^\\s"]+)`, "g"))].map((match) => match[1]);
    requireValue(values.length === 1 && values[0] === value, `image binary ${name} differs`);
  }
  return sha(readFileSync(binary));
}

// Never start the backend or connect a database. Inspect the actual image's
// binary/build info and embedded bytes in a stopped, networkless container.
export async function inspectImage(ref, kind, expected) {
  const evidence = await inspectRegistry(ref, expected.platform, { allowMultipleRuntimes: kind === "database" });
  docker("pull", "--platform", expected.platform, evidence.runtime_ref);
  const directory = mkdtempSync(join(tmpdir(), "multica-image-"));
  let container;
  try {
    container = docker("create", "--platform", expected.platform, "--network", "none", "--entrypoint", "/bin/true", evidence.runtime_ref).toString("utf8").trim();
    requireValue(/^[a-f0-9]{12,64}$/.test(container), "invalid inspection container identity");
    const copy = (source, destination) => docker("cp", `${container}:${source}`, join(directory, destination));
    if (kind === "backend") {
      copy("/app/server", "server");
      copy("/app/multica", "multica");
      evidence.binary_sha256 = { server: goIdentity(join(directory, "server"), expected), multica: goIdentity(join(directory, "multica"), expected) };
      requireValue(readFileSync(join(directory, "server")).includes(expected.feed), "backend embedded feed differs");
    } else if (kind === "web") {
      copy("/app/release-provenance.json", "provenance.json");
      copy("/app/changelog.json", "changelog.json");
      copy("/app/apps/web/.next/BUILD_ID", "BUILD_ID");
      const provenance = json(readBounded(join(directory, "provenance.json"), 16 * 1024));
      requireValue(provenance.version === expected.version && provenance.commit === expected.commit, "web source/version differs");
      requireValue(readFileSync(join(directory, "BUILD_ID"), "utf8").trim() === expected.commit, "web compiled build ID differs from source");
      requireValue(readBounded(join(directory, "changelog.json")).equals(expected.feed) && provenance.feed_sha256 === sha(expected.feed), "web embedded feed differs");
      copy("/app/apps/web/.next/static/chunks", "chunks");
      const compiledVersion = readdirSync(join(directory, "chunks"), { recursive: true }).filter((file) => file.endsWith(".js")).some((file) => readFileSync(join(directory, "chunks", file), "utf8").includes(JSON.stringify(expected.version)));
      requireValue(compiledVersion, "web compiled version differs");
      evidence.provenance = provenance;
    } else requireValue(kind === "database", "unknown image kind");
    if (kind !== "database") Object.assign(evidence, { version: expected.version, commit: expected.commit, feed_sha256: sha(expected.feed) });
    return evidence;
  } finally {
    try { if (container) docker("rm", container); } finally { rmSync(directory, { recursive: true, force: true }); }
  }
}

function expectedBuild(options) {
  requireValue(VERSION_PATTERN.test(options.version ?? "") && COMMIT.test(options.commit ?? ""), "prebuilt images require explicit VERSION and full COMMIT");
  requireValue(options.platform === "linux/amd64", "prebuilt qualification requires linux/amd64");
  const { bytes: feed } = readFeed(options.changelog);
  return { version: options.version, commit: options.commit, platform: options.platform, feed };
}

export async function bundleImages(options) {
  const expected = expectedBuild(options);
  const refs = {};
  for (const kind of ["backend", "web", "database"]) refs[kind] = validateImageRef(options[`${kind}-image`]);
  const images = {};
  for (const kind of Object.keys(refs)) images[kind] = await inspectImage(refs[kind], kind, expected);
  const aliases = { backend: `multica-backend:${expected.version}`, web: `multica-web:${expected.version}`, database: "pgvector/pgvector:pg17" };
  for (const kind of Object.keys(refs)) docker("tag", images[kind].runtime_ref, aliases[kind]);
  writeJSON(options.output, { schema_version: 1, version: expected.version, commit: expected.commit, platform: expected.platform, feed_sha256: sha(expected.feed), aliases, images });
}

// Actions archive downloads negotiate the GitHub API media type before gh
// follows the redirect to ZIP storage. octet-stream is for Release assets.
function gh(path) { return run("gh", ["api", path, "-H", "Accept: application/vnd.github+json"]); }
function ghJSON(path) { return json(gh(path)); }
function tagCommit(repository, tag) {
  let object = ghJSON(`repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`).object;
  for (let count = 0; count < 10 && object?.type === "tag"; count++) {
    requireValue(COMMIT.test(object.sha ?? ""), "invalid remote tag object");
    object = ghJSON(`repos/${repository}/git/tags/${object.sha}`).object;
  }
  requireValue(object?.type === "commit" && COMMIT.test(object.sha ?? ""), "remote tag is not immutable source");
  return object.sha;
}

export function validateArtifactOrigin(artifact, runInfo, workflow, expected) {
  requireValue(artifact.name === `release-qualified-images-${expected.tag}` && artifact.expired === false && Number.isSafeInteger(artifact.id) && artifact.id === Number(expected.artifactID), "qualified artifact identity differs or expired");
  requireValue(Number.isSafeInteger(runInfo.id) && artifact.workflow_run?.id === runInfo.id && COMMIT.test(runInfo.head_sha ?? "") && artifact.workflow_run?.head_sha === runInfo.head_sha, "qualified artifact run/source differs");
  requireValue(runInfo.repository?.full_name === expected.repository && runInfo.head_repository?.full_name === expected.repository && artifact.workflow_run?.repository_id === runInfo.repository.id && artifact.workflow_run?.head_repository_id === runInfo.repository.id, "qualified artifact repository differs");
  requireValue(runInfo.event === "workflow_dispatch" && runInfo.status === "completed" && runInfo.conclusion === "success" && runInfo.path === PRODUCER && workflow.path === PRODUCER && runInfo.workflow_id === workflow.id, "qualified artifact workflow did not succeed");
  if (runInfo.head_sha !== expected.commit) {
    requireValue(runInfo.head_branch === "main" && COMMIT.test(expected.commit ?? ""), "qualified maintenance producer must run from main");
    const git = (...args) => run("git", args, { env: immutableGitEnvironment(), cwd: expected.cwd }).toString("utf8").trim();
    requireValue(git("rev-parse", "--verify", "HEAD") === expected.commit &&
      git("rev-parse", "--verify", "--end-of-options", `refs/tags/${expected.tag}^{commit}`) === expected.commit,
    "qualified maintenance checkout/tag differs from original source");
    git("merge-base", "--is-ancestor", expected.commit, runInfo.head_sha);
    git("merge-base", "--is-ancestor", runInfo.head_sha, "origin/main");
    const changed = git("diff", "--no-renames", "--name-only", expected.commit, runInfo.head_sha).split("\n").filter(Boolean);
    requireValue(changed.every(path => MAINTENANCE_PATHS.has(path)), "qualified maintenance changes product or undeclared inputs");
  }
}

function downloadQualification(options) {
  requireValue(/^[1-9][0-9]*$/.test(options["artifact-id"] ?? ""), "qualified images artifact ID is required");
  const repository = options.repository;
  const artifact = ghJSON(`repos/${repository}/actions/artifacts/${options["artifact-id"]}`);
  requireValue(Number.isSafeInteger(artifact.workflow_run?.id), "qualified artifact has no originating run");
  const runInfo = ghJSON(`repos/${repository}/actions/runs/${artifact.workflow_run.id}`);
  const workflow = ghJSON(`repos/${repository}/actions/workflows/release-image-qualification.yml`);
  validateArtifactOrigin(artifact, runInfo, workflow, { repository, tag: options.tag, commit: options.commit, artifactID: options["artifact-id"] });
  const directory = mkdtempSync(join(tmpdir(), "multica-qualified-"));
  try {
    const archive = join(directory, "artifact.zip");
    atomicWrite(archive, gh(`repos/${repository}/actions/artifacts/${artifact.id}/zip`));
    const names = run("unzip", ["-Z1", archive]).toString("utf8").trim().split("\n");
    requireValue(isDeepStrictEqual(names, ["qualified-images.json"]), "qualified artifact must contain exactly qualified-images.json");
    const bytes = run("unzip", ["-p", archive, "qualified-images.json"], { maxBuffer: 16 * 1024 });
    return { bytes, origin: { artifact, run: runInfo, workflow } };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

function validateMetadata(options) {
  requireValue(REPOSITORY_PATTERN.test(options.repository ?? "") && VERSION_PATTERN.test(options.tag ?? "") && COMMIT.test(options.commit ?? ""), "repository, tag and full source commit required");
  const bytes = readBounded(options.metadata);
  const metadata = json(bytes);
  requireValue(metadata.repository === artifactRepository(options.repository) && metadata.version === options.tag && metadata.commit === options.commit, "changelog metadata source identity differs");
  requireValue(options["changelog-pin"] === `${options.tag}:${sha(bytes)}`, "qualified changelog hash lock required");
  return { metadata, metadataSha: sha(bytes) };
}

export function qualifyImages(options) {
  const { metadataSha } = validateMetadata(options);
  const gitOptions = { env: immutableGitEnvironment() };
  requireValue(run("git", ["rev-parse", "HEAD"], gitOptions).toString("utf8").trim() === options.commit && run("git", ["rev-parse", "--verify", "--end-of-options", `refs/tags/${options.tag}^{commit}`], gitOptions).toString("utf8").trim() === options.commit && tagCommit(options.repository, options.tag) === options.commit, "qualification checkout/remote tag differs");
  const bytes = readBounded(options.input, 16 * 1024);
  validateQualification(bytes, { repository: options.repository, tag: options.tag, commit: options.commit, metadataSha, pin: `${options.tag}:${sha(bytes)}` });
  atomicWrite(options.output, bytes);
}

export async function gateImages(options) {
  requireValue(REPOSITORY_PATTERN.test(options.repository ?? "") && VERSION_PATTERN.test(options.tag ?? "") && COMMIT.test(options.commit ?? ""), "gate requires immutable release identity");
  // Held initialization skips this entire job in release.yml. Every release
  // reaching the promotion gate requires its own evidence, including new tags.
  requireValue(typeof options.pin === "string" && options.pin.length === options.tag.length + 65 && options.pin.startsWith(`${options.tag}:`) && HASH.test(options.pin.slice(options.tag.length + 1)), "qualified image hash lock required for this release tag");
  const { bytes: feed } = readFeed(options.changelog);
  const { metadata, metadataSha } = validateMetadata(options);
  requireValue(metadata.feed_sha256 === sha(feed), "prepared feed differs from locked metadata");
  requireValue(tagCommit(options.repository, options.tag) === options.commit, "remote source tag differs");
  const downloaded = downloadQualification(options);
  const qualified = validateQualification(downloaded.bytes, { repository: options.repository, tag: options.tag, commit: options.commit, metadataSha, pin: options.pin });
  const origin = downloaded.origin;
  const checked = {};
  const comparisons = {};
  for (const kind of ["backend", "web"]) {
    checked[kind] = [];
    for (const arch of ["amd64", "arm64"]) {
      const files = readdirSync(join(options.digests, `digests-${kind}-linux-${arch}`), { withFileTypes: true });
      requireValue(files.length === 1 && files[0].isFile() && HASH.test(files[0].name), `expected exactly one ${kind}/${arch} build digest`);
      const ref = `ghcr.io/${options.repository.split("/")[0].toLowerCase()}/multica-${kind}@sha256:${files[0].name}`;
      if (arch === "amd64") {
        const expected = { platform: "linux/amd64", version: options.tag, commit: options.commit, feed };
        comparisons[kind] = compareImages(await inspectImage(qualified.images[kind], kind, expected), await inspectImage(ref, kind, expected));
      } else await inspectRegistry(ref, `linux/${arch}`);
      checked[kind].push(ref);
    }
  }
  // Emit nothing usable by promotion until both complete image matrices pass.
  writeJSON(options.output, { schema_version: 1, repository: options.repository, tag: options.tag, commit: options.commit, qualified, origin, comparisons, checked });
  if (process.env.GITHUB_OUTPUT) for (const kind of ["backend", "web"]) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${kind}=${JSON.stringify(checked[kind])}\n`);
  }
}

if (isMain(import.meta.url)) runMain(async () => {
  const [command, ...args] = process.argv.slice(2);
  const buildKeys = ["version", "commit", "platform", "changelog", "backend-image", "web-image", "database-image"];
  if (command === "bundle" || command === "validate-inputs") {
    const options = parseArguments(args, [...buildKeys, "output"], [...buildKeys, ...(command === "bundle" ? ["output"] : [])]);
    expectedBuild(options);
    for (const kind of ["backend", "web", "database"]) validateImageRef(options[`${kind}-image`]);
    if (command === "bundle") await bundleImages(options);
  } else if (command === "compare") {
    const keys = ["kind", "qualified-image", "rebuilt-image", "version", "commit", "platform", "changelog", "output"];
    const options = parseArguments(args, keys, keys);
    requireValue(["backend", "web"].includes(options.kind), "compare requires backend or web");
    const expected = expectedBuild(options);
    const result = compareImages(await inspectImage(options["qualified-image"], options.kind, expected), await inspectImage(options["rebuilt-image"], options.kind, expected));
    writeJSON(options.output, result);
  } else if (command === "qualify") {
    const keys = ["repository", "tag", "commit", "metadata", "input", "output"];
    qualifyImages({ ...parseArguments(args, keys, keys), "changelog-pin": process.env.RELEASE_QUALIFIED_CHANGELOG });
  } else if (command === "gate") {
    const keys = ["repository", "tag", "commit", "metadata", "changelog", "digests", "output"];
    await gateImages({ ...parseArguments(args, keys, keys), pin: process.env.RELEASE_QUALIFIED_IMAGES,
      "artifact-id": process.env.RELEASE_QUALIFIED_IMAGES_ARTIFACT, "changelog-pin": process.env.RELEASE_QUALIFIED_CHANGELOG });
  } else throw new Error("expected bundle, validate-inputs, compare, qualify or gate command");
});
