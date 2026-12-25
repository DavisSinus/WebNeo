# WebNeo Android 壳工程

纯 `android.app.Activity` + `WebView` 实现，不依赖 AndroidX / Gradle，用 SDK 自带工具链即可构建。

- 应用名：**WebNeo**
- 包名：**`io.sinus.webneo`**
- 版本：Beta2（versionCode 7）
- minSdk：24（Android 7.0） / targetSdk：34
- 权限：仅 `INTERNET`（用于 WebView 加载及 AI 请求；APK 自带全部前端资源，日常离线可用）

## 工作原理

1. `MainActivity` 加载 `https://webneo.local/index.html`，`shouldInterceptRequest` 把该虚拟源下的请求映射到 APK 的 `assets/www/`（按扩展名匹配 MIME）。
   使用 `https://` 虚拟源是为了让 ES Modules、Monaco Worker、Service Worker、`navigator.clipboard` 等都处于安全上下文，且不暴露 `file://` 访问。
2. JS 桥 `window.WebNeoAndroid`：
   - `getPlatform()` → `"android"`（`js/app.js` 会把 `<html data-platform="android">`）
   - `getVersion()` → `"Beta2"`
   - `setTheme(theme)` → `"light"` / `"dark"`，切换系统状态栏与导航栏配色（浅色 `#F4F8FF` + 深色图标，深色 `#162A3D` + 浅色图标；API 24–25 导航栏保持深色），Web 端主题变化时由 `js/app.js` 自动调用
   - `toast(msg)` → 原生 Toast
   - `installApk(name)` → 用 `ACTION_VIEW` 打开「下载/WebNeo」里的 APK 调起系统安装器（需 `REQUEST_INSTALL_PACKAGES`）
   - `saveFile(name, base64, mime)` → 写入系统「下载/WebNeo」目录（API 29+ 走 MediaStore.Downloads；API 24–28 写入应用外部下载目录）。`js/ui.js` 的 `download()` 会自动检测并调用它。
3. 系统返回键：先调用 `window.__webneoBack()`（依次关闭 AI 面板 → 关闭最上层 Sheet → 回到项目页 → 回到入口文件），返回 `true` 表示已消费；否则回退 WebView 历史，无历史则退出。
4. `WebChromeClient.onShowFileChooser` 使用 `ACTION_GET_CONTENT` + `*/*` 选择文件（`.js` 插件、`.html`、`.json` 均可选，支持多选）。
5. 系统栏主题：默认浅色（`windowLightStatusBar=true`，状态栏 / 导航栏 `#F4F8FF`），页面深浅色切换时通过 `WebNeoAndroid.setTheme()` 同步；WebView 与根布局背景色 `#F4F8FF`，避免启动白/黑闪。
6. 应用图标：`res/mipmap-anydpi-v26/ic_launcher*.xml` 自适应图标（前景为 `icons/icon-source.png` 生成的 108dp 满幅图，背景色 `#001A52`），并保留各密度传统 `ic_launcher.png` / `ic_launcher_round.png`。

## 重新构建

```bash
# 需要：Android SDK（build-tools 34+、platforms/android-34 或 android-35）、java/keytool；
# 有 javac 直接用，否则指定 ECJ_JAR=/path/to/ecj.jar（Eclipse 批处理编译器，可在 Maven Central 下载）
ANDROID_HOME=/path/to/android-sdk tools/build_android.sh

# 可选环境变量：OUT_APK、WEBNEO_KS、WEBNEO_KS_PASS；也可用 ECJ_JAR 指定编译器 jar
ANDROID_HOME=/path/to/android-sdk ECJ_JAR=/path/to/ecj.jar tools/build_android.sh ../WebNeo-Beta2.apk

# 非 x86 主机（如 arm64 / Termux、proot Ubuntu）：
# 官方 build-tools 的 aapt2、zipalign 是 x86_64 二进制，无法在本机执行，
# 需改用发行版提供的 arm64 版本（Debian/Ubuntu：apt install aapt zipalign）：
ANDROID_HOME=/opt/asdk AAPT2=/usr/bin/aapt2 ZIPALIGN=/usr/bin/zipalign tools/build_android.sh
```

脚本流程：`aapt2 compile/link` → `javac/ecj` → `d8` → 把 `classes.dex` 并入 APK → `zipalign -p 4` → `apksigner`（v1/v2/v3，minSdk 24 下实际使用 v2/v3 签名）。

## 内置「打包项目为 APK」壳模板

WebNeo v1.3 起可以在浏览器 / App 内直接把当前项目打包成可安装的 APK，无需服务器：

- `android-shell/` 是一个极简的通用 WebView 壳工程（包名 `sbzy.sinus.webneo.app`，`ShellActivity` 通过虚拟源 `https://webneo.local/` 从 `assets/www/` 提供页面，应用名在 `resources.arsc` 中使用等长占位符 `WebNeoAppNamePlaceholder0000`）。
- `tools/build_shell_template.sh` 免 Gradle 编译该壳工程，产出 `vendor/apk-shell/shell.apk`（约 173 KB，全部 ZIP 条目为 STORED 且 4 字节对齐，方便浏览器内直接重写）。
- 打包时 `js/apk.js` 拉取 `vendor/apk-shell/shell.apk`，用 `js/apk-core.js` 读取 ZIP、注入 `assets/www/*`（项目文件）、替换应用名，再用内嵌的自签名 RSA-2048 密钥（`js/apk-key.js`）完成 **APK Signature Scheme v2** 签名并下载。产物包名固定为 `sbzy.sinus.webneo.app`、图标为 WebNeo 图标、v2-only 自签名（Android 7.0+ 可安装，需允许安装未知来源应用）；应用名取项目名（中文上限约 28 字节 / 9 个汉字，超出会截断）。
- 重新生成壳模板：

```bash
ANDROID_HOME=/path/to/android-sdk ECJ_JAR=/path/to/ecj.jar tools/build_shell_template.sh
```

> 说明：打包产物仅经过 `apksigner verify`、`zipalign -c 4`、`aapt2 dump badging` 静态校验，未在真机上安装验证。WebNeo 本体 APK 与项目打包 APK 使用不同包名，可同时安装。

> 签名证书：`android/webneo-release.jks`（PKCS12，alias `webneo`，storepass/keypass `webneo2026`）。
> 后续发布更新请继续使用同一证书，否则已安装用户无法覆盖升级。请勿把 `.jks` 提交到公开仓库。
## 项目壳模板（`../android-shell/`）

`tools/build_shell_template.sh` 生成的 `vendor/apk-shell/shell.apk` 是 WebNeo「打包为 APK」用的通用外壳（未签名、全部 STORED，浏览器端注入 `assets/www/*` 后再做 v2 签名）。

- `AndroidManifest.xml` 里的 Activity 使用**全限定类名** `sbzy.sinus.webneo.app.ShellActivity`，所以打包时把清单 `package` 改成任意值都不影响 dex 里的类解析。
- 入口文件由 `assets/www/.webneo-entry` 指定（UTF-8 第一行，相对 `assets/www`），支持 `native/index.html` 这样的子目录入口，读不到时回退 `index.html`。
- 同样内置 `window.WebNeoAndroid` 桥（`getPlatform` / `getVersion` / `toast` / `saveFile`），所以打包出来的 App 也能把文件导出到「下载/WebNeo」。
