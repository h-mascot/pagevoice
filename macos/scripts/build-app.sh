#!/usr/bin/env bash
# Build PageVoice.app (ad-hoc signed) from the Swift package.
# Usage: bash macos/scripts/build-app.sh [output-dir]   (default: macos/dist)
set -euo pipefail

MACOS_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_DIR="$(cd "$MACOS_DIR/.." && pwd)"
OUT_DIR="${1:-$MACOS_DIR/dist}"
APP="$OUT_DIR/PageVoice.app"

cd "$MACOS_DIR"
swift build -c release --product PageVoice
BIN_DIR="$(swift build -c release --show-bin-path)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN_DIR/PageVoice" "$APP/Contents/MacOS/PageVoice"
cp "$MACOS_DIR/Resources/Info.plist" "$APP/Contents/Info.plist"

ICONSET="$(mktemp -d)/AppIcon.iconset"
mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$REPO_DIR/icon-128.png" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$REPO_DIR/icon-128.png" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$(dirname "$ICONSET")"

plutil -lint "$APP/Contents/Info.plist" >/dev/null
codesign --force --sign - --identifier app.pagevoice.mac "$APP"
codesign --verify --strict "$APP"

echo "build-app: wrote $APP"
