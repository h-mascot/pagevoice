#!/usr/bin/env bash
# Run the device tests on the emulator that is running now, and collect screenshots.
# Usage: bash android/scripts/test-on-emulator.sh   (writes android/build/screenshots)
set -euo pipefail

cd "$(dirname "$0")/.."
RUNNER=app.pagevoice.test/androidx.test.runner.AndroidJUnitRunner
PHONE_FOLDER=/sdcard/Android/data/app.pagevoice/files/screenshots

./gradlew --console=plain assembleDebug assembleDebugAndroidTest
python3 -m http.server 8123 --directory ../ios/Tests/Site >/dev/null 2>&1 &
trap 'kill %1' EXIT

adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
# Open Chrome without its first-run questions.
adb shell 'echo "chrome --disable-fre --no-first-run --no-default-browser-check" > /data/local/tmp/chrome-command-line'
adb shell am set-debug-app --persistent com.android.chrome

# The raw output names every test: 0 passed, -2 failed, -4 skipped.
run() { adb shell am instrument -w -r "$RUNNER" | tee build/device-tests.txt; grep -q 'OK (' build/device-tests.txt; }
mkdir -p build
RESULT=0
run || RESULT=1
rm -rf build/screenshots
adb pull "$PHONE_FOLDER" build/screenshots || true
exit "$RESULT"
