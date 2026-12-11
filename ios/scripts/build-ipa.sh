#!/usr/bin/env bash
# Build PageVoice for a real iPhone as an .ipa with no Apple signature. Needs Xcode.
# Installing it means re-signing it with an Apple ID: see ios/README.md.
# Usage: bash ios/scripts/build-ipa.sh   (writes ios/build/PageVoice-<version>-unsigned.ipa)
set -euo pipefail

cd "$(dirname "$0")/.."
OUT="$PWD/build"
rm -rf "$OUT/ipa"
mkdir -p "$OUT/ipa/Payload"

xcodebuild build -project PageVoice.xcodeproj -scheme PageVoicePhone -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$OUT/device" CODE_SIGNING_ALLOWED=NO -quiet
cp -R "$OUT/device/Build/Products/Release-iphoneos/PageVoicePhone.app" "$OUT/ipa/Payload/"

APP="$OUT/ipa/Payload/PageVoicePhone.app"
BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP/Info.plist")"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$APP/Info.plist")"

# Re-signing tools copy the app group from here; without it the share button has nowhere to save.
sed "s/\$(PV_BUNDLE_ID)/$BUNDLE_ID/" App/PageVoice.entitlements > "$OUT/group.entitlements"
codesign --force --sign - --entitlements "$OUT/group.entitlements" "$APP/PlugIns/PageVoiceShare.appex"
codesign --force --sign - --entitlements "$OUT/group.entitlements" "$APP"

IPA="$OUT/PageVoice-$VERSION-unsigned.ipa"
rm -f "$IPA"
(cd "$OUT/ipa" && zip -qry "$IPA" Payload)
echo "build-ipa: wrote $IPA"
shasum -a 256 "$IPA"
