#!/bin/sh
# Headless end-to-end check against a live GitHub PR.
# Usage: tools/e2e.sh <owner/repo> <pr-number>
set -u
REPO="${1:?usage: tools/e2e.sh <owner/repo> <pr-number>}"
PR="${2:?usage: tools/e2e.sh <owner/repo> <pr-number>}"
EXT="$(cd "$(dirname "$0")/../extension" && pwd)"
PROFILE="$(mktemp -d /tmp/gpt-e2e-profile.XXXXXX)"
trap 'rm -rf "$PROFILE"' EXIT

run_dump() {
  chromium --headless=new --no-sandbox --disable-gpu \
    --user-data-dir="$PROFILE" \
    --disable-extensions-except="$EXT" --load-extension="$EXT" \
    --virtual-time-budget=20000 --dump-dom "$1" 2>/dev/null
}

fail=0
check() {
  if grep -q "$2" "$1"; then echo "ok - $3"; else echo "FAIL - $3"; fail=1; fi
}

CONV="$(mktemp /tmp/gpt-e2e-conv.XXXXXX.html)"
FILES="$(mktemp /tmp/gpt-e2e-files.XXXXXX.html)"
trap 'rm -rf "$PROFILE" "$CONV" "$FILES"' EXIT

run_dump "https://github.com/$REPO/pull/$PR" > "$CONV"
check "$CONV" 'data-gpt="guide"' "Guide tab injected on conversation page"
check "$CONV" 'data-gpt="assets"' "Assets tab injected on conversation page"
check "$CONV" 'gpt-placeholder' "source posts replaced by placeholders"

run_dump "https://github.com/$REPO/pull/$PR/files#gpt-guide" > "$FILES"
check "$FILES" 'data-gpt="guide"' "Guide tab injected on files page"
check "$FILES" 'gpt-guide-panel' "Guide panel renders on files page"
check "$FILES" 'gpt-excerpt' "Guide excerpts contain cloned diff rows"

run_dump "https://github.com/$REPO/pull/$PR#gpt-assets" > "$CONV"
check "$CONV" 'gpt-assets-panel' "Assets panel renders"
check "$CONV" 'gpt-rail-item' "Assets gallery lists files"

exit "$fail"
