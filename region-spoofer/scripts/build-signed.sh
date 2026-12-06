#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ANDROID_KEYSTORE_PATH:?Set existing keystore path}"
: "${ANDROID_STORE_PASSWORD:?Set existing keystore password}"
: "${ANDROID_KEY_PASSWORD:?Set existing key password}"
: "${ANDROID_KEY_ALIAS:?Set existing signing alias}"
test -s "$ANDROID_KEYSTORE_PATH"
gradle --no-daemon :app:assembleRelease
APK="app/build/outputs/apk/release/app-release.apk"
test -s "$APK"
: "${ANDROID_HOME:?Set Android SDK path}"
SIGNER=$(find "$ANDROID_HOME/build-tools" -type f -name apksigner | sort -V | tail -1)
test -x "$SIGNER"
"$SIGNER" verify --verbose --print-certs "$APK"
echo "Signed APK verified: $APK"
