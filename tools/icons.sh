#!/bin/sh
# Render the extension's PNG icons from extension/icons/logo.svg (needs rsvg-convert).
# At 16 and 32 px the orbit is drawn thicker so it stays visible.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ICONS="$ROOT/extension/icons"
for size in 16 32 48 96 128; do
  case "$size" in
    16) orbit=44 ;;
    32) orbit=30 ;;
    *) orbit=18.5 ;;
  esac
  sed "s/stroke-width=\"18.5\"/stroke-width=\"$orbit\"/g" "$ICONS/logo.svg" |
    rsvg-convert -w "$size" -h "$size" -o "$ICONS/icon-$size.png"
done
echo "Rendered icons in $ICONS"
