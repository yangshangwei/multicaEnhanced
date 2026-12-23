#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = resolve(SCRIPT_DIR, "../out/renderer/assets");
const DEFAULT_MAX_ENTRY_BYTES = 3 * 1024 * 1024; // 3.0 MiB budget
const maxEntryBytes = Number(process.env.DESKTOP_ENTRY_BUDGET_BYTES) || DEFAULT_MAX_ENTRY_BYTES;

if (!existsSync(ASSETS_DIR)) {
  console.error(`[budget] renderer assets directory not found: ${ASSETS_DIR}`);
  console.error("[budget] run `pnpm --filter @multica/desktop build` first.");
  process.exit(1);
}

const files = readdirSync(ASSETS_DIR)
  .map((name) => ({ name, size: statSync(join(ASSETS_DIR, name)).size }))
  .sort((a, b) => b.size - a.size);

const entryJs = files.find((f) => /^index-.*\.js$/.test(f.name));
const entryCss = files.find((f) => /^index-.*\.css$/.test(f.name));
if (!entryJs) {
  console.error(`[budget] no index-*.js entry found in ${ASSETS_DIR}`);
  process.exit(1);
}

const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
const entryJsGz = gzipSync(readFileSync(join(ASSETS_DIR, entryJs.name)), { level: 1 }).length;
const entryCssGz = entryCss
  ? gzipSync(readFileSync(join(ASSETS_DIR, entryCss.name)), { level: 1 }).length
  : 0;

const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;

console.log(
  `[budget] entry JS:  ${entryJs.name}  raw=${entryJs.size} B (${mb(entryJs.size)})  gzip-1=${entryJsGz} B (${mb(entryJsGz)})  limit=${mb(maxEntryBytes)}`,
);
if (entryCss) {
  console.log(
    `[budget] entry CSS: ${entryCss.name}  raw=${entryCss.size} B (${mb(entryCss.size)})  gzip-1=${entryCssGz} B (${mb(entryCssGz)})`,
  );
}
console.log(`[budget] total assets: ${files.length} files, ${totalBytes} B (${mb(totalBytes)})`);
console.log("[budget] top 15 chunks:");
for (const file of files.slice(0, 15)) {
  console.log(`  ${kb(file.size).padStart(10)}  ${file.name}`);
}

if (entryJs.size > maxEntryBytes) {
  console.error(
    `[budget] FAILED: ${entryJs.name} (${mb(entryJs.size)}) exceeds ${mb(maxEntryBytes)} budget.`,
  );
  process.exit(1);
}

console.log("[budget] PASSED");
