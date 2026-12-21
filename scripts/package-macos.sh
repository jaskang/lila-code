#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/dist"
APP_BUNDLE="${OUT_DIR}/Lila Code.app"

echo "==> 1/4 Building release lila-cli binary..."
cargo build --release -p lila-cli --manifest-path "${ROOT_DIR}/Cargo.toml"

echo "==> 2/4 Packaging macOS app bundle with nsh..."
mkdir -p "${OUT_DIR}"
nsh package \
  --target macos \
  --icon "${ROOT_DIR}/apps/desktop/assets/icon.svg" \
  --sign - \
  -o "${OUT_DIR}" \
  "${ROOT_DIR}/apps/desktop"

if [[ ! -d "${APP_BUNDLE}" ]]; then
  APP_BUNDLE="$(find "${OUT_DIR}" -maxdepth 2 -name '*.app' -type d | head -n 1)"
fi

if [[ -z "${APP_BUNDLE}" || ! -d "${APP_BUNDLE}" ]]; then
  echo "ERROR: Could not locate packaged .app bundle under ${OUT_DIR}" >&2
  exit 1
fi

echo "==> 3/4 Embedding lila binary and built-in skills into ${APP_BUNDLE}..."
RESOURCES_DIR="${APP_BUNDLE}/Contents/Resources"
mkdir -p "${RESOURCES_DIR}"
mkdir -p "${RESOURCES_DIR}/Licenses"
cp "${ROOT_DIR}"/apps/desktop/assets/fonts/*-OFL.txt "${RESOURCES_DIR}/Licenses/"
cp "${ROOT_DIR}/target/release/lila" "${RESOURCES_DIR}/lila"
chmod +x "${RESOURCES_DIR}/lila"
rm -rf "${RESOURCES_DIR}/skills"
cp -R "${ROOT_DIR}/skills" "${RESOURCES_DIR}/skills"

echo "==> 4/4 Re-signing app bundle ad-hoc..."
codesign --force --deep --sign - "${APP_BUNDLE}"

echo ""
echo "Done! Standalone macOS app ready at:"
echo "  ${APP_BUNDLE}"
echo "Launch with: open \"${APP_BUNDLE}\""
