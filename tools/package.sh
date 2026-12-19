#!/bin/sh
# Build dist/guided-pr-tabs.xpi from extension/.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/dist"
rm -f "$ROOT/dist/guided-pr-tabs.xpi"
cd "$ROOT/extension"
zip -qr "$ROOT/dist/guided-pr-tabs.xpi" .
echo "Built $ROOT/dist/guided-pr-tabs.xpi"
