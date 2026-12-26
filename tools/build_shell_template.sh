#!/usr/bin/env bash
# Builds the generic WebApp shell APK used by WebNeo's in-browser "package as APK" feature.
# The output (vendor/apk-shell/shell.apk) is an UNSIGNED template: all entries are STORED
# (uncompressed) so the browser can inject assets/www/* and apply an APK Signature Scheme v2
# signature with WebCrypto.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$ANDROID_HOME" ] && [ -d "$ANDROID_HOME" ] || { echo "error: set ANDROID_HOME" >&2; exit 1; }
BT="$(ls -d "$ANDROID_HOME"/build-tools/* 2>/dev/null | sort -V | tail -1)"
ANDROID_JAR="$(ls "$ANDROID_HOME"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1)"
AAPT2="$BT/aapt2"; D8="$BT/d8"
OUT="${1:-$ROOT/app/src/main/assets/www/vendor/apk-shell/shell.apk}"
B="$(mktemp -d /tmp/webneo-shell.XXXXXX)"
trap 'rm -rf "$B"' EXIT
mkdir -p "$B/gen" "$B/classes" "$B/dex" "$(dirname "$OUT")"
cd "$ROOT"
"$AAPT2" compile --dir android-shell/res -o "$B/res.zip"
"$AAPT2" link -o "$B/base.apk" -I "$ANDROID_JAR" --manifest android-shell/AndroidManifest.xml "$B/res.zip" \
  -A android-shell/assets --java "$B/gen" --min-sdk-version 24 --target-sdk-version 34 --auto-add-overlay
find "$B/gen" -name "*.java" > "$B/srcs.txt"
echo "$ROOT/android-shell/java/sbzy/sinus/webneo/app/ShellActivity.java" >> "$B/srcs.txt"
if command -v javac >/dev/null 2>&1; then
  javac -encoding UTF-8 -source 8 -target 8 -classpath "$ANDROID_JAR" -d "$B/classes" @"$B/srcs.txt" 2>&1 | grep -v "bootstrap class path" || true
else
  java -jar "${ECJ_JAR:?set ECJ_JAR}" -1.8 -encoding UTF-8 -warn:none -classpath "$ANDROID_JAR" -d "$B/classes" @"$B/srcs.txt"
fi
"$D8" --release --lib "$ANDROID_JAR" --min-api 24 --output "$B/dex" $(find "$B/classes" -name "*.class")
python3 - "$B/base.apk" "$B/dex/classes.dex" "$OUT" <<'PY'
import sys, zipfile
src, dex, out = sys.argv[1:4]
zin = zipfile.ZipFile(src)
zout = zipfile.ZipFile(out, 'w', zipfile.ZIP_STORED)
for info in zin.infolist():
    if info.filename.startswith('META-INF/'):
        continue  # no JAR signature/manifest needed for a v2-signed APK
    data = zin.read(info.filename)
    if info.filename.endswith('/'):
        continue
    zi = zipfile.ZipInfo(info.filename, date_time=(2026, 1, 1, 0, 0, 0))
    zi.compress_type = zipfile.ZIP_STORED
    zout.writestr(zi, data)
zi = zipfile.ZipInfo('classes.dex', date_time=(2026, 1, 1, 0, 0, 0))
zi.compress_type = zipfile.ZIP_STORED
zout.writestr(zi, open(dex, 'rb').read())
zout.close()
PY
echo "shell template -> $OUT ($(stat -c%s "$OUT") bytes)"
