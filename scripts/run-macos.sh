#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

echo "→ Building Go lila-core..."
(cd "$ROOT_DIR/core" && go build -o "$ROOT_DIR/bin/lila-core" ./cmd/lila-core)

echo "→ Building native macOS SwiftUI + AppKit app..."
(cd "$ROOT_DIR/apps/macos" && swift build)

echo "→ Launching LilaCode..."
exec "$ROOT_DIR/apps/macos/.build/debug/LilaCode"
