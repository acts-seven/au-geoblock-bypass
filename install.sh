#!/bin/sh
# AU Geoblock Bypass — macOS helper.
# Copies the extension next to your other apps, then loads it via
# chrome://extensions (Developer mode -> Load unpacked).
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/Applications/Chrome Extensions/au-geoblock-bypass"
mkdir -p "$DEST"
for f in manifest.json background.js status.html status.js domains.json proxies.json README.md LICENSE; do
  cp -f "$DIR/$f" "$DEST/"
done
echo "Copied to: $DEST"
echo ""
echo "Finish in Chrome:"
echo "  1. Open chrome://extensions"
echo "  2. Toggle Developer mode (top right)"
echo "  3. Load unpacked -> select: $DEST"