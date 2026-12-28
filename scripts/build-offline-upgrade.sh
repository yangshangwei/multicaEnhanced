#!/usr/bin/env bash
# Build a versioned server upgrade archive from this checkout.
#
# The archive contains the three runtime images, the exact compose file used to
# run them, and the operator script/documentation needed on the offline host.
# Run this on a machine with network access; the target host only needs Docker.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

OUT_DIR="dist/offline-upgrade"
PLATFORM="linux/amd64"
CHANGELOG_ARGS=()
PREBUILT_ARGS=()
EXPLICIT_VERSION="${VERSION:-}"

usage() {
  cat <<'USAGE'
Usage: scripts/build-offline-upgrade.sh [--output DIR] [--platform PLAT] [--changelog JSON]

  --output DIR     Output directory (default: dist/offline-upgrade)
  --platform PLAT  Image target (default: linux/amd64; use linux/arm64 for ARM)
  --changelog JSON Cumulative feed to embed and install (defaults to seed)
  --backend-image REF  Prebuilt backend immutable digest
  --web-image REF      Prebuilt Web immutable digest
  --database-image REF Prebuilt database immutable digest
                       All three, explicit VERSION/full COMMIT and --changelog
                       are required; verifies linux/amd64 contents without building.
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --output)
      [ $# -ge 2 ] || { echo "--output needs a directory" >&2; exit 1; }
      OUT_DIR="$2"
      shift 2
      ;;
    --platform)
      [ $# -ge 2 ] || { echo "--platform needs a value" >&2; exit 1; }
      PLATFORM="$2"
      shift 2
      ;;
    --changelog)
      [ $# -ge 2 ] || { echo "--changelog needs a JSON file" >&2; exit 1; }
      CHANGELOG_ARGS=(--changelog "$2")
      shift 2
      ;;
    --backend-image|--web-image|--database-image)
      [ $# -ge 2 ] || { echo "$1 needs an immutable digest" >&2; exit 1; }
      PREBUILT_ARGS+=("$1" "$2")
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ "${#PREBUILT_ARGS[@]}" -gt 0 ]; then
  [ -n "$EXPLICIT_VERSION" ] || { echo "Prebuilt mode requires explicit VERSION" >&2; exit 1; }
  node scripts/release-images.mjs validate-inputs --version "$EXPLICIT_VERSION" --commit "${COMMIT:-}" \
    --platform "$PLATFORM" "${CHANGELOG_ARGS[@]+"${CHANGELOG_ARGS[@]}"}" "${PREBUILT_ARGS[@]}"
fi

VERSION="${VERSION:-$(git describe --tags --match 'v[0-9]*' --dirty 2>/dev/null || echo "v0.0.0-0-g$(git rev-parse --short HEAD 2>/dev/null || echo 0000000)")}"
SAFE_VERSION="$(printf '%s' "$VERSION" | tr '/ ' '__' | tr -cd '[:alnum:]._-')"
SAFE_PLATFORM="$(printf '%s' "$PLATFORM" | tr '/' '-')"
PACKAGE_NAME="multica-server-upgrade-${SAFE_VERSION}-${SAFE_PLATFORM}"
PACKAGE_DIR="$OUT_DIR/$PACKAGE_NAME"
ARCHIVE="$OUT_DIR/$PACKAGE_NAME.tar.gz"

mkdir -p "$OUT_DIR"
if [ -d "$PACKAGE_DIR" ]; then
  if ! private_files="$(find -H "$PACKAGE_DIR" \( -name 'admin-initial-password.txt' -o -name '.admin-initial-password.*' -o -name '.admin-initialization-compose.*' \) -print -quit)" || [ -n "$private_files" ]; then
    echo "ERROR: package directory contains private administrator initialization files; choose a clean output directory" >&2
    exit 1
  fi
fi
rm -rf "$PACKAGE_DIR"
mkdir -p "$PACKAGE_DIR"

echo "==> Building runtime bundle from commit $(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
VERSION="$VERSION" bash scripts/offline-bundle.sh --output "$PACKAGE_DIR" --platform "$PLATFORM" "${CHANGELOG_ARGS[@]+"${CHANGELOG_ARGS[@]}"}" "${PREBUILT_ARGS[@]+"${PREBUILT_ARGS[@]}"}"

# The generic offline bundle README describes first installation. An upgrade
# archive must be self-contained for the operator on the existing server, so
# replace it with the server-side upgrade guide.
cp docs/offline-upgrade.zh-CN.md "$PACKAGE_DIR/README.md"
cp docs/offline-upgrade.zh-CN.md "$PACKAGE_DIR/操作文档.md"
cp scripts/offline-upgrade.sh "$PACKAGE_DIR/offline-upgrade.sh"
chmod 0755 "$PACKAGE_DIR/offline-upgrade.sh"

# Preserve the release guide's source tree so its relative links stay valid.
# The archive-root manual uses a small entry page for the same version guide.
node --input-type=module - "$PACKAGE_DIR" <<'NODE'
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
const destination = resolve(process.argv[2]);
const manual = readFileSync("docs/offline-upgrade.zh-CN.md", "utf8");
const guides = new Set([...manual.matchAll(/\]\((releases\/[^)#]+)(?:#[^)]*)?\)/g)].map((match) => match[1]));
for (const guide of guides) {
  if (!/^releases\/v[0-9]+\.[0-9]+\.[0-9]+-upgrade\.zh-CN\.md$/.test(guide)) throw new Error("Invalid release guide path");
  const source = join("docs", guide);
  const content = readFileSync(source, "utf8");
  const inventory = /```text\r?\n([\s\S]*?)```/.exec(content)?.[1].trim().split(/\r?\n/);
  if (!inventory?.includes(source)) throw new Error("Release guide must declare its documentation inventory");
  for (const file of inventory) {
    if (!file || isAbsolute(file) || normalize(file) !== file || file.split(/[\\/]/).includes("..") || !lstatSync(file).isFile()) throw new Error("Invalid operator documentation file: " + file);
    const target = join(destination, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
  }
  const entry = join(destination, guide);
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, content.split(/\r?\n/)[0] + "\n\n[完整升级说明](../" + source + ")\n");
}
NODE

cat >>"$PACKAGE_DIR/MANIFEST.txt" <<MANIFEST

package:
  name:     $PACKAGE_NAME
  archive:  $(basename "$ARCHIVE")
  operator: offline-upgrade.sh
  guide:    操作文档.md
MANIFEST

if ! private_files="$(find -H "$PACKAGE_DIR" \( -name 'admin-initial-password.txt' -o -name '.admin-initial-password.*' -o -name '.admin-initialization-compose.*' \) -print -quit)" || [ -n "$private_files" ]; then
  echo "ERROR: refusing to archive private administrator initialization files" >&2
  exit 1
fi
rm -f "$ARCHIVE"
tar --exclude='admin-initial-password.txt' --exclude='.admin-initial-password.*' --exclude='.admin-initialization-compose.*' \
  -czf "$ARCHIVE" -C "$OUT_DIR" "$PACKAGE_NAME"

if command -v shasum >/dev/null 2>&1; then
  sha256="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"
elif command -v sha256sum >/dev/null 2>&1; then
  sha256="$(sha256sum "$ARCHIVE" | awk '{print $1}')"
else
  sha256="unavailable"
fi
printf '%s  %s\n' "$sha256" "$(basename "$ARCHIVE")" >"$ARCHIVE.sha256"

echo ""
echo "✓ Upgrade package ready"
echo "  directory: $PACKAGE_DIR"
echo "  archive:   $ARCHIVE"
echo "  sha256:    $sha256"
echo "  checksum:  $ARCHIVE.sha256"
