#!/usr/bin/env bash
# Build WebNeo Android APK without Gradle.
#
# Requirements (environment variables):
#   ANDROID_HOME         Android SDK root (build-tools/<ver> and platforms/android-XX/android.jar)
# optional:
#   JAVA_HOME            JDK 11+ (java + keytool must be on PATH). If `javac` is missing,
#                        ECJ_JAR=/path/to/ecj.jar is used as a substitute compiler.
#   WEBNEO_KS            keystore path (default: android/webneo-release.jks, auto-created)
#   WEBNEO_KS_PASS       keystore/key password (default: webneo2026)
#   OUT_APK              output path (default: ../WebNeo-<versionName>.apk)
#
# Usage: tools/build_android.sh [output.apk]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$ANDROID_HOME" ] || [ ! -d "$ANDROID_HOME" ]; then
  echo "error: set ANDROID_HOME to your Android SDK directory" >&2; exit 1
fi

BT="$(ls -d "$ANDROID_HOME"/build-tools/* 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$BT" ] || { echo "error: no build-tools found under $ANDROID_HOME/build-tools" >&2; exit 1; }

# Every tool can be overridden from the environment. This matters on non-x86
# hosts: the official build-tools ship x86_64-only aapt2/zipalign, so an arm64
# machine must point AAPT2/ZIPALIGN at its distro packages instead.
AAPT2="${AAPT2:-$BT/aapt2}"
D8="${D8:-$BT/d8}"
ZIPALIGN="${ZIPALIGN:-$BT/zipalign}"
APKSIGNER="${APKSIGNER:-$BT/apksigner}"
for f in "$AAPT2" "$D8" "$ZIPALIGN" "$APKSIGNER"; do
  [ -x "$f" ] || { echo "error: missing $f" >&2; exit 1; }
done

# A file can still be non-executable (Exec format error) when host arch differs.
if ! "$AAPT2" version >/dev/null 2>&1; then
  echo "error: $AAPT2 cannot run on this host (arch mismatch?). Set AAPT2=/usr/bin/aapt2" >&2; exit 1
fi
ZIPALIGN_HELP="$("$ZIPALIGN" 2>&1 || true)"
case "$ZIPALIGN_HELP" in
  *lign*) ;;
  *) echo "error: $ZIPALIGN cannot run on this host (arch mismatch?). Set ZIPALIGN=/usr/bin/zipalign" >&2; exit 1 ;;
esac
ANDROID_JAR="$(ls "$ANDROID_HOME"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$ANDROID_JAR" ] || { echo "error: no platforms/android-*/android.jar in SDK" >&2; exit 1; }

MANIFEST="$ROOT/android/AndroidManifest.xml"
VERSION_NAME="$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' "$MANIFEST" | head -1)"
VERSION_NAME="${VERSION_NAME:-1.1.0}"

B="${WEBNEO_BUILD_DIR:-$(mktemp -d /tmp/webneo-build.XXXXXX)}"
rm -rf "$B"; mkdir -p "$B/assets/www" "$B/gen" "$B/classes" "$B/dex"
trap 'rm -rf "$B"' EXIT

echo "==> staging web assets"
cd "$ROOT"
cp index.html manifest.webmanifest sw.js "$B/assets/www/"
cp -r css js vendor icons plugins "$B/assets/www/"
[ -f docs/PLUGIN_API.md ] && cp docs/PLUGIN_API.md "$B/assets/www/"

echo "==> aapt2 compile + link ($(basename "$(dirname "$ANDROID_JAR")"), $(basename "$BT"))"
"$AAPT2" compile --dir "$ROOT/android/res" -o "$B/res.zip"
"$AAPT2" link -o "$B/base.apk" -I "$ANDROID_JAR" --manifest "$MANIFEST" "$B/res.zip" \
  -A "$B/assets" --java "$B/gen" --min-sdk-version 24 --target-sdk-version 34 --auto-add-overlay

echo "==> compiling Java"
find "$B/gen" -name "*.java" > "$B/srcs.txt"
echo "$ROOT/android/java/io/sinus/webneo/MainActivity.java" >> "$B/srcs.txt"
if command -v javac >/dev/null 2>&1; then
  javac -encoding UTF-8 -source 8 -target 8 -classpath "$ANDROID_JAR" -d "$B/classes" @"$B/srcs.txt" 2>&1 | grep -v "bootstrap class path" || true
elif [ -n "${ECJ_JAR:-}" ] && [ -f "$ECJ_JAR" ]; then
  java -jar "$ECJ_JAR" -1.8 -encoding UTF-8 -warn:none -classpath "$ANDROID_JAR" -d "$B/classes" @"$B/srcs.txt"
else
  echo "error: javac not found. Install a JDK or set ECJ_JAR=/path/to/ecj.jar" >&2; exit 1
fi

echo "==> d8 (dex)"
"$D8" --min-api 24 --lib "$ANDROID_JAR" --output "$B/dex" $(find "$B/classes" -name "*.class")

echo "==> packaging + zipalign"
python3 - "$B/base.apk" "$B/dex/classes.dex" "$B/unsigned.apk" <<'PY'
import sys, zipfile
base, dex, out = sys.argv[1:4]
with zipfile.ZipFile(base) as zi, zipfile.ZipFile(out, 'w') as zo:
    for it in zi.infolist():
        zo.writestr(it, zi.read(it.filename))
    zo.write(dex, 'classes.dex', compress_type=zipfile.ZIP_DEFLATED)
PY
"$ZIPALIGN" -f -p 4 "$B/unsigned.apk" "$B/aligned.apk"

KS="${WEBNEO_KS:-$ROOT/android/webneo-release.jks}"
PASS="${WEBNEO_KS_PASS:-webneo2026}"
if [ ! -f "$KS" ]; then
  echo "==> generating keystore $KS"
  keytool -genkeypair -keystore "$KS" -storetype PKCS12 -storepass "$PASS" -keypass "$PASS" \
    -alias webneo -dname "CN=WebNeo,OU=SBZY,O=Sinus,L=Chongzuo,C=CN" \
    -keyalg RSA -keysize 2048 -validity 10000 >/dev/null 2>&1
fi

OUT="${1:-${OUT_APK:-$ROOT/../WebNeo-v$VERSION_NAME.apk}}"
echo "==> signing -> $OUT"
"$APKSIGNER" sign --ks "$KS" --ks-key-alias webneo --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out "$OUT" "$B/aligned.apk"
"$APKSIGNER" verify --verbose "$OUT" | sed -n '1,6p'
"$AAPT2" dump badging "$OUT" | sed -n '1,4p'
ls -lh "$OUT"