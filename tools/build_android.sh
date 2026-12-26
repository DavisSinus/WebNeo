#!/usr/bin/env bash
# Build WebNeo Android APK without Gradle.
#
# Requirements (environment variables):
#   ANDROID_HOME         Android SDK root (build-tools/<ver> and platforms/android-XX/android.jar)
# optional:
#   JAVA_HOME            JDK 11+ (java + keytool must be on PATH). If `javac` is missing,
#                        ECJ_JAR=/path/to/ecj.jar is used as a substitute compiler.
#   WEBNEO_KS            (required) path to the signing keystore (.jks). It must live OUTSIDE this
#                        repository (e.g. ~/.webneo-secrets/webneo-release.jks) and never be committed
#                        or zipped into the source archive. Created on first run if missing.
#   WEBNEO_KS_PASS       (required) keystore/key password — no default, passed via environment only
#   WEBNEO_KS_ALIAS      optional key alias (default: webneo)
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
AAPT2="$BT/aapt2"; D8="$BT/d8"; ZIPALIGN="$BT/zipalign"; APKSIGNER="$BT/apksigner"
for f in "$AAPT2" "$D8" "$ZIPALIGN" "$APKSIGNER"; do
  [ -x "$f" ] || { echo "error: missing $f" >&2; exit 1; }
done
ANDROID_JAR="$(ls "$ANDROID_HOME"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$ANDROID_JAR" ] || { echo "error: no platforms/android-*/android.jar in SDK" >&2; exit 1; }

MANIFEST="$ROOT/app/src/main/AndroidManifest.xml"
VERSION_NAME="$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' "$MANIFEST" | head -1)"
VERSION_NAME="${VERSION_NAME:-1.1.0}"

B="${WEBNEO_BUILD_DIR:-$(mktemp -d /tmp/webneo-build.XXXXXX)}"
rm -rf "$B"; mkdir -p "$B/gen" "$B/classes" "$B/dex"
trap 'rm -rf "$B"' EXIT

# 原生工程布局（标准 Android/Gradle 目录）：
#   app/src/main/AndroidManifest.xml
#   app/src/main/java/io/sinus/webneo/...   原生宿主 Shell（文件系统/进程/终端/端口转发/权限/生命周期 + JSBridge）
#   app/src/main/res/                       资源（图标、主题、启动背景）
#   app/src/main/assets/www/                前端 IDE 核心（直接打进 APK，不再二次拷贝）
ASSETS="$ROOT/app/src/main/assets"
[ -d "$ASSETS/www" ] || { echo "error: missing $ASSETS/www" >&2; exit 1; }

echo "==> aapt2 compile + link ($(basename "$(dirname "$ANDROID_JAR")"), $(basename "$BT"))"
"$AAPT2" compile --dir "$ROOT/app/src/main/res" -o "$B/res.zip"
"$AAPT2" link -o "$B/base.apk" -I "$ANDROID_JAR" --manifest "$MANIFEST" "$B/res.zip" \
  -A "$ASSETS" --java "$B/gen" --min-sdk-version 24 --target-sdk-version 34 --auto-add-overlay

echo "==> compiling Java"
find "$B/gen" -name "*.java" > "$B/srcs.txt"
find "$ROOT/app/src/main/java" -name "*.java" >> "$B/srcs.txt"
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

KS="${WEBNEO_KS:-}"
PASS="${WEBNEO_KS_PASS:-}"
ALIAS="${WEBNEO_KS_ALIAS:-webneo}"
if [ -z "$KS" ] || [ -z "$PASS" ]; then
  echo "error: 签名证书与口令不再内置在仓库里。请先设置环境变量：WEBNEO_KS=/路径/签名.jks WEBNEO_KS_PASS=口令（详见 README.md「构建」与 docs/NATIVE_SHELL.md）" >&2
  exit 1
fi
case "$KS" in
  "$ROOT"/*) echo "error: WEBNEO_KS 不能放在源码仓库目录内（$ROOT），请移到仓库外，例如 ~/.webneo-secrets/ 或 ../.build-tools/secrets/" >&2; exit 1 ;;
esac
if [ ! -f "$KS" ]; then
  echo "==> generating keystore $KS"
  keytool -genkeypair -keystore "$KS" -storetype PKCS12 -storepass "$PASS" -keypass "$PASS" \
    -alias "$ALIAS" -dname "CN=WebNeo,OU=SBZY,O=Sinus,L=Chongzuo,C=CN" \
    -keyalg RSA -keysize 2048 -validity 10000 >/dev/null 2>&1
  chmod 600 "$KS" || true
fi

OUT="${1:-${OUT_APK:-$ROOT/../WebNeo-v$VERSION_NAME.apk}}"
echo "==> signing -> $OUT"
"$APKSIGNER" sign --ks "$KS" --ks-key-alias "$ALIAS" --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out "$OUT" "$B/aligned.apk"
"$APKSIGNER" verify --verbose "$OUT" | sed -n '1,6p'
"$AAPT2" dump badging "$OUT" | sed -n '1,4p'
ls -lh "$OUT"